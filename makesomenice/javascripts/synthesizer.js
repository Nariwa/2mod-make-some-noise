(() => {
    "use strict";

    if (window.synthesizer) return;

    if (window.backgroundMusic) {
        window.backgroundMusic.muted = true;
    }

    const beat = 60 / 108;

    const parts = [
        {
            notes: [
                69, 72, 76, 72, 69, 64, 67, 64,
                69, 72, 77, 72, 69, 65, 64, 65,
                67, 72, 76, 79, 76, 72, 67, 64,
                67, 71, 74, 71, 69, 67, 62, 67
            ],
            gate: beat,
            volume: 0.16
        },
        {
            notes: [
                45, 45, 52, 45, 41, 41, 48, 41,
                48, 48, 43, 48, 43, 43, 50, 43
            ],
            gate: beat * 0.9,
            volume: 0.22
        },
        {
             notes: [
                60, 63, 67, 72,
                67, 63, 58, 63,
                60, 65, 68, 72,
                68, 65, 63, 58
            ],
            gate: beat * 0.8,
            volume: 0.14
        }
    ];

    const channels = new Map();
    const clamp = (value) => Math.max(0, Math.min(1, value));

    let context, master, impulse, ready;
    let volume = window.liveMixer?.masterLevel ?? 0.55;
    let patterns = null;
    let patternStart = null;
    let patternDuration = 0;
    const pendingChannels = new Set();
    let renderRevision = 0;
    let renderTimer;

    function change(param, value) {
        param.setTargetAtTime(value, context.currentTime, 0.02);
    }

    function makeEffect(input, effectInput, effectOutput = effectInput) {
        const dry = context.createGain();
        const wet = context.createGain();
        const output = context.createGain();

        wet.gain.value = 0;

        input.connect(dry).connect(output);
        input.connect(effectInput);
        effectOutput.connect(wet).connect(output);

        return { dry, wet, output };
    }

    function setEffect(effect, amount) {
        const wet = clamp(amount);

        change(effect.dry.gain, 1 - wet);
        change(effect.wet.gain, wet);
    }

    function makeChorus(input) {
        const send = context.createGain();
        const output = context.createGain();

        output.gain.value = 0.7;

        [-0.8, 0.8].forEach((pan, i) => {
            const delay = context.createDelay(0.1);
            const panner = context.createStereoPanner();
            const wobble = context.createOscillator();
            const width = context.createGain();

            delay.delayTime.value = 0.015 + i * 0.008;
            panner.pan.value = pan;
            wobble.frequency.value = 0.8 + i * 0.3;
            width.gain.value = 0.006;

            send.connect(delay).connect(panner).connect(output);
            wobble.connect(width).connect(delay.delayTime);

            wobble.start();
        });

        return makeEffect(input, send, output);
    }

    function makeDelay(input) {
        const left = context.createDelay(1);
        const right = context.createDelay(1);
        const leftPan = context.createStereoPanner();
        const rightPan = context.createStereoPanner();
        const feedback = context.createGain();
        const output = context.createGain();

        left.delayTime.value = right.delayTime.value = beat * 0.75;

        leftPan.pan.value = -1;
        rightPan.pan.value = 1;
        feedback.gain.value = 0.55;

        left.connect(leftPan).connect(output);
        left.connect(right).connect(rightPan).connect(output);
        right.connect(feedback).connect(left);

        return makeEffect(input, left, output);
    }

    // Reverb
    function makeImpulse() {
        const buffer = context.createBuffer(
            2,
            Math.round(context.sampleRate * 3.5),
            context.sampleRate
        );

        for (let channel = 0; channel < 2; channel++) {
            const samples = buffer.getChannelData(channel);

            for (let i = 0; i < samples.length; i++) {
                samples[i] =
                    (Math.random() * 2 - 1) *
                    (1 - i / samples.length) ** 2;
            }
        }

        return buffer;
    }

    function makeChannel(panel, part, channelName) {
        const input = context.createGain();

        const chorus = makeChorus(input);
        const delay = makeDelay(chorus.output);

        const room = context.createConvolver();
        room.buffer = impulse;

        const reverb = makeEffect(delay.output, room);
        if (window.liveMixer) {
            window.liveMixer.connectChannel(channelName, reverb.output, master);
        } else {
            reverb.output.connect(master);
        }

        const channel = {
            name: channelName,
            panel,
            part,
            input,
            chorus,
            delay,
            reverb
        };

        panel.querySelectorAll(".effect input").forEach((control, i) => {
            const effectName = ["chorus", "delay", "reverb"][i];

            if (channel[effectName]) {
                setEffect(channel[effectName], knobValue(control));
            }
        });

        window.soundChannels?.registerGain(channelName, input);

        return channel;
    }

    function readEnvelope(panel) {
        if (panel.classList.contains("noise_03")) {
            const [sustain, release] = panel.querySelectorAll(
                ".aux_envelope .slider input"
            );

            return [
                0.5,
                0.5,
                clamp(Number(sustain?.value ?? 50) / 100),
                Math.max(0.005, Number(release?.value ?? 1.25))
            ];
        }

        const [attack, decay, sustain, release] =
            panel.querySelectorAll(".envelope .slider input");

        return [
            Math.max(0.005, Number(attack.value)),
            Math.max(0.005, Number(decay.value)),
            clamp(Number(sustain.value) / 100),
            Math.max(0.005, Number(release.value))
        ];
    }

    function envelope(param, time, gate, settings, peak) {
        const [attack, decay, sustain, release] = settings;

        let level = Math.min(1, gate / attack);

        param.setValueAtTime(0, time);

        param.linearRampToValueAtTime(
            level * peak,
            time + Math.min(attack, gate)
        );

        if (gate > attack) {
            const end = Math.min(attack + decay, gate);

            level = 1 - (1 - sustain) * (end - attack) / decay;

            param.linearRampToValueAtTime(
                level * peak,
                time + end
            );

            if (gate > attack + decay) {
                param.setValueAtTime(level * peak, time + gate);
            }
        }

        param.linearRampToValueAtTime(
            0,
            time + gate + release
        );
    }

    async function buildLoop(channel) {
        const pattern = patterns?.[channel.name];
        const notes = pattern ?? channel.part.notes;
        const settings = readEnvelope(channel.panel);

        const selected = channel.panel.querySelector(
            "[data-wave].active"
        )?.dataset.wave || "sine";

        const type = selected === "pulse" ? "square" : selected;

        const frames = Math.round(beat * (pattern ? 4 : 16) * context.sampleRate);
        const duration = frames / context.sampleRate;
        let gate = channel.part.gate;

        if (pattern) {
            const step = duration / notes.length;
            gate = step * 0.8;
            const scale = Math.min(1, gate / (settings[0] + settings[1]));
            settings[0] *= scale;
            settings[1] *= scale;
            settings[3] = Math.min(settings[3], step - gate);
        }

        const OfflineContext =
            window.OfflineAudioContext ||
            window.webkitOfflineAudioContext;

        const offline = new OfflineContext(
            1,
            frames * 2,
            context.sampleRate
        );

        for (let cycle = 0; cycle < 2; cycle++) {
            notes.forEach((note, i) => {
                if (note === null) return;
                const time = duration * (cycle + i / notes.length);

                const oscillator = offline.createOscillator();
                const gain = offline.createGain();

                oscillator.type = type;

                oscillator.frequency.value =
                    440 * 2 ** ((note - 69) / 12);

                gain.gain.value = 0;

                envelope(
                    gain.gain,
                    time,
                    gate,
                    settings,
                    channel.part.volume
                );

                oscillator.connect(gain).connect(offline.destination);

                oscillator.start(time);
                oscillator.stop(time + gate + settings[3]);
            });
        }

        const rendered = await offline.startRendering();

        const buffer = context.createBuffer(
            1,
            frames,
            context.sampleRate
        );

        buffer.getChannelData(0).set(
            rendered.getChannelData(0).subarray(frames)
        );

        return buffer;
    }

    function playLoop(channel, buffer, when) {
        const source = context.createBufferSource();
        const fade = context.createGain();

        source.buffer = buffer;
        source.loop = true;
        fade.gain.value = 0;

        source.connect(fade).connect(channel.input);
        const offset = (when - (patternStart ?? 0)) % buffer.duration;
        source.start(when, offset);
        fade.gain.setTargetAtTime(1, when, 0.01);

        const previous = channel.playing;

        if (previous) {
            previous.fade.gain.setTargetAtTime(0, when, 0.01);

            previous.source.onended = () => {
                previous.source.disconnect();
                previous.fade.disconnect();
            };

            previous.source.stop(when + 0.08);
        }

        channel.playing = { source, fade };
    }

    async function renderPending() {
        const batch = [...pendingChannels];
        if (!batch.length) return;
        const revision = renderRevision;
        const buffers = await Promise.all(batch.map(buildLoop));
        if (revision !== renderRevision) return;

        const when = context.currentTime + 0.02;
        if (patterns && patternStart === null) {
            patternStart = when;
            patternDuration = buffers[0].duration;
        }
        batch.forEach((channel, i) => playLoop(channel, buffers[i], when));
        pendingChannels.clear();
    }

    function updateSound(channel) {
        pendingChannels.add(channel);
        renderRevision++;
        clearTimeout(renderTimer);
        renderTimer = setTimeout(() => renderPending().catch(reportError), 40);
    }

    function setPatterns(next) {
        const previous = patterns;
        if (!previous || !next) patternStart = null;
        patterns = next;
        for (const channel of channels.values()) {
            if (previous?.[channel.name] !== next?.[channel.name]) updateSound(channel);
        }
    }

    function getPatternStep() {
        if (patternStart === null || context.currentTime < patternStart) return -1;
        const phase = ((context.currentTime - patternStart) % patternDuration) / patternDuration;
        return Math.floor(phase * 16);
    }

    async function start() {
        if (!context) {
            context = new (
                window.AudioContext || window.webkitAudioContext
            )();
        }

        const resumed = context.state === "running"
            ? Promise.resolve()
            : context.resume();

        if (!master) {
            master = context.createGain();
            master.gain.value = volume;

            const compressor = context.createDynamicsCompressor();

            compressor.threshold.value = -12;
            compressor.knee.value = 6;
            compressor.ratio.value = 12;
            compressor.attack.value = 0.003;
            compressor.release.value = 0.2;

            master.connect(compressor).connect(context.destination);

            impulse = makeImpulse();

            const configuration = [
                {
                    selector: ".noise_01",
                    name: "left",
                    part: parts[0]
                },
                {
                    selector: ".noise_03",
                    name: "center",
                    part: parts[2]
                },
                {
                    selector: ".noise_02",
                    name: "right",
                    part: parts[1]
                }
            ];

            configuration.forEach(({ selector, name, part }) => {
                const panel = document.querySelector(selector);

                if (panel) {
                    channels.set(
                        panel,
                        makeChannel(panel, part, name)
                    );
                }
            });
        }

        await resumed;

        if (context.state !== "running") return;

        if (!ready) {
            clearTimeout(renderTimer);
            renderRevision++;
            for (const channel of channels.values()) pendingChannels.add(channel);
            ready = renderPending().catch((error) => {
                ready = null;
                throw error;
            });
        }

        return ready;
    }

    function setVolume(value) {
        volume = clamp(Number(value));

        if (master) {
            change(master.gain, volume);
        }
    }

    function reportError(error) {
        if (error.name !== "NotAllowedError") {
            console.error("Could not start synthesizer:", error);
        }
    }

    function knobValue(input) {
        return clamp(
            (Number(input.value) - Number(input.min)) /
            (Number(input.max) - Number(input.min))
        );
    }

    function bindSoundPanel(panel) {
        panel.addEventListener("input", (event) => {
            const channel = channels.get(panel);

            if (!channel) return;

            const control = event.target;

            if (control.matches(".slider input")) {
                updateSound(channel);
            } else if (control.matches(".effect input")) {
                const controls = [
                    ...panel.querySelectorAll(".effect input")
                ];

                const effectName = [
                    "chorus",
                    "delay",
                    "reverb"
                ][controls.indexOf(control)];

                if (channel[effectName]) {
                    setEffect(channel[effectName], knobValue(control));
                }
            }
        });

        panel.addEventListener("click", (event) => {
            if (!event.target.closest("[data-wave]")) return;

            const channel = channels.get(panel);

            if (channel) {
                updateSound(channel);
            }
        });
    }

    function bindControls() {
        document.querySelectorAll(
            ".noise_01, .noise_02, .noise_03"
        ).forEach(bindSoundPanel);

        const activate = () => start().catch(reportError);

        ["click", "keydown", "pointerdown", "pointerup"].forEach((event) => {
            document.addEventListener(event, activate, true);
        });

        activate();
    }

    window.synthesizer = {
        start,
        setVolume,
        setPatterns,
        getPatternStep
    };

    if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", bindControls, {
            once: true
        });
    } else {
        bindControls();
    }
})();