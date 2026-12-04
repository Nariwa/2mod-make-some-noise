(() => {
    "use strict";

    const panel = document.querySelector(".sequencer_panel");
    if (!panel) return;

    const synth = window.synthesizer;
    const angel = panel.querySelector('[name="angel"]');
    const root = panel.querySelector('[name="root-note"]');
    const octave = panel.querySelector('[name="octave"]');
    const steps = [...panel.querySelectorAll(".pattern_step")];
    const playButton = panel.querySelector(".pattern_play");
    const semitones = { A: 9, B: 11, C: 0, D: 2, E: 4, F: 5, G: 7 };
    const tracks = {};
    for (const option of angel.options) {
        tracks[option.value] = {
            root: root.value,
            octave: octave.value,
            steps: steps.map((step) => step.getAttribute("aria-pressed") === "true")
        };
    }

    let playback = null;
    let currentStep = -1;
    let frameId;

    function notesFor(track) {
        const note = 60 + semitones[track.root] + 12 * Number(track.octave);
        return track.steps.map((on) => on ? note : null);
    }

    function updateTrack() {
        if (!playback) return;
        playback[angel.value] = notesFor(tracks[angel.value]);
        synth.setPatterns({ ...playback });
    }

    angel.addEventListener("change", () => {
        const track = tracks[angel.value];
        root.value = track.root;
        octave.value = track.octave;
        steps.forEach((step, i) => step.setAttribute("aria-pressed", String(track.steps[i])));
    });

    for (const select of [root, octave]) {
        select.addEventListener("change", () => {
            const track = tracks[angel.value];
            track.root = root.value;
            track.octave = octave.value;
            updateTrack();
        });
    }

    steps.forEach((step, i) => {
        step.addEventListener("click", () => {
            const track = tracks[angel.value];
            track.steps[i] = !track.steps[i];
            step.setAttribute("aria-pressed", String(track.steps[i]));
            updateTrack();
        });
    });

    function showStep(index) {
        if (index === currentStep) return;
        steps[currentStep]?.removeAttribute("aria-current");
        steps[index]?.setAttribute("aria-current", "step");
        currentStep = index;
    }

    function followSound() {
        showStep(synth.getPatternStep());
        frameId = requestAnimationFrame(followSound);
    }

    function stop() {
        playback = null;
        synth.setPatterns(null);
        cancelAnimationFrame(frameId);
        showStep(-1);
        playButton.textContent = "Play pattern";
    }

    playButton.addEventListener("click", async () => {
        if (playback) {
            stop();
            return;
        }
        const notes = {};
        for (const [name, track] of Object.entries(tracks)) notes[name] = notesFor(track);
        playback = notes;
        synth.setPatterns({ ...notes });
        playButton.textContent = "Stop pattern";
        followSound();
        try {
            await synth.start();
        } catch (error) {
            if (playback === notes) stop();
            console.error("Could not play pattern:", error);
        }
    });
})();
