(() => {
    "use strict";

    const mixer = document.querySelector(".mixer_panel");
    if (!mixer) return;

    const master = mixer.querySelector('[name="master-volume"]');
    const strips = [...mixer.querySelectorAll(".mixer_channel")].map((element) => ({
        name: element.dataset.channel,
        level: element.querySelector('[name="level"]'),
        pan: element.querySelector('[name="pan"]'),
        mute: element.querySelector('[data-action="mute"]'),
        solo: element.querySelector('[data-action="solo"]'),
        gainNode: null,
        panNode: null
    }));

    let soloStrip = null;
    let enabledForSolo = null;

    function updateMix() {
        for (const strip of strips) {
            strip.solo.setAttribute("aria-pressed", String(strip === soloStrip));
            if (!strip.gainNode) continue;

            const muted = strip.mute.getAttribute("aria-pressed") === "true";
            const audible = !muted && (!soloStrip || soloStrip === strip);
            const level = audible ? strip.level.valueAsNumber / 100 : 0;
            const now = strip.gainNode.context.currentTime;
            strip.gainNode.gain.setTargetAtTime(level, now, 0.015);
            strip.panNode.pan.setTargetAtTime(strip.pan.valueAsNumber / 100, now, 0.015);
        }
    }

    function setSolo(strip) {
        soloStrip = strip;
        if (enabledForSolo) {
            window.soundChannels.setEnabled(enabledForSolo, false);
            enabledForSolo = null;
        }
        if (strip && !window.soundChannels.isEnabled(strip.name)) {
            enabledForSolo = strip.name;
            window.soundChannels.setEnabled(strip.name, true);
        }
        updateMix();
    }

    for (const strip of strips) {
        strip.mute.addEventListener("click", () => {
            const muted = strip.mute.getAttribute("aria-pressed") === "true";
            strip.mute.setAttribute("aria-pressed", String(!muted));
            updateMix();
        });
        strip.solo.addEventListener("click", () => setSolo(soloStrip === strip ? null : strip));
    }

    document.addEventListener("sound:channelchange", ({ detail }) => {
        if (!detail.enabled && soloStrip?.name === detail.channel) {
            enabledForSolo = null;
            setSolo(null);
        }
    });

    mixer.querySelectorAll('input[type="range"]').forEach((input) => {
        function paintSlider() {
            const min = Number(input.min);
            const percent = 100 * (input.valueAsNumber - min) / (Number(input.max) - min);
            input.style.setProperty("--fill", `${percent}%`);
        }
        paintSlider();
        input.addEventListener("input", () => {
            paintSlider();
            if (input === master) window.synthesizer.setVolume(master.valueAsNumber / 100);
            else updateMix();
        });
    });

    window.liveMixer = {
        get masterLevel() { return master.valueAsNumber / 100; },

        connectChannel(name, output, destination) {
            const strip = strips.find((item) => item.name === name);
            if (!strip) {
                output.connect(destination);
                return;
            }
            strip.gainNode = output.context.createGain();
            strip.panNode = output.context.createStereoPanner();
            strip.gainNode.gain.value = 0;
            strip.panNode.pan.value = strip.pan.valueAsNumber / 100;
            output.connect(strip.panNode).connect(strip.gainNode).connect(destination);
            updateMix();
        }
    };
})();
