// Breathbeat music and sound effects, generated live with Web Audio.
// No samples or recordings are used, so there is nothing to license.
//
// Each breath note plays a chord pad that swells and brightens while you
// breathe in and softens while you breathe out. A soft "shimmer" layer gets
// louder while your breath is going the right way, so the feedback is audible
// as well as visible.

'use strict';

const semis = (root, n) => root * Math.pow(2, n / 12);

class Music {
    constructor() {
        this.ctx = null;
        this.master = null;
        this.bus = null;
        this.volume = 0.7;
        this.scheduled = new Set();
        this.chart = null;
        this.song = null;
        this.shimmer = null;
    }

    ensure() {
        if (!this.ctx) {
            this.ctx = new AudioContext();
            this.master = this.ctx.createGain();
            this.master.gain.value = this.volume;
            this.master.connect(this.ctx.destination);
        }
        if (this.ctx.state === 'suspended') this.ctx.resume().catch(() => {});
        return this.ctx;
    }

    setVolume(v) {
        this.volume = v;
        if (this.master) this.master.gain.setTargetAtTime(v, this.ctx.currentTime, 0.05);
    }

    // Start (or resume) a song from song position posMs.
    startSong(song, chart) {
        this.stopSong();
        const ctx = this.ensure();
        this.song = song;
        this.chart = chart;
        this.scheduled = new Set();
        this.oscs = [];
        this.bus = ctx.createGain();
        this.bus.gain.value = 1;
        this.bus.connect(this.master);
        // Shimmer: two soft high sines, gain driven by setShimmer().
        const sh = ctx.createGain();
        sh.gain.value = 0;
        sh.connect(this.bus);
        for (const n of [24, 31]) {
            const o = ctx.createOscillator();
            o.type = 'sine';
            o.frequency.value = semis(song.rootHz, n);
            const lfo = ctx.createOscillator();
            const lg = ctx.createGain();
            lfo.frequency.value = 5 + n / 10;
            lg.gain.value = 3;
            lfo.connect(lg).connect(o.frequency);
            o.connect(sh);
            o.start(); lfo.start();
            this.oscs.push(o, lfo);
        }
        this.shimmer = sh;
    }

    setShimmer(level) {
        if (!this.shimmer) return;
        this.shimmer.gain.setTargetAtTime(0.025 * Math.max(0, Math.min(1, level)), this.ctx.currentTime, 0.15);
    }

    // Call every frame with the current song position. Schedules notes that
    // start within the next 300 ms.
    update(posMs) {
        if (!this.chart || !this.bus) return;
        const ctx = this.ctx;
        for (const n of this.chart.notes) {
            if (this.scheduled.has(n.index)) continue;
            const lead = n.start - posMs;
            if (lead > 300) break;
            this.scheduled.add(n.index);
            if (n.end <= posMs) continue; // already past (after a resume)
            const when = ctx.currentTime + Math.max(0, lead / 1000);
            const startOffset = Math.max(0, -lead) / 1000;
            this.pad(n, when, (n.end - n.start) / 1000 - startOffset);
            this.tick(when, n.dir > 0 ? 1.5 : 1.0);
        }
        // Count-in ticks before the first note.
        const first = this.chart.notes[0];
        if (first) {
            for (let k = 3; k >= 1; k--) {
                const key = `c${k}`;
                const at = first.start - k * 1000;
                if (this.scheduled.has(key) || at - posMs > 300) continue;
                this.scheduled.add(key);
                if (at >= posMs - 50) this.tick(ctx.currentTime + Math.max(0, (at - posMs) / 1000), 0.8);
            }
        }
    }

    pad(note, when, durS) {
        const ctx = this.ctx;
        const root = this.song.rootHz;
        const inhale = note.dir > 0;
        const filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.Q.value = 0.7;
        const g = ctx.createGain();
        const end = when + Math.max(0.3, durS);
        filter.frequency.setValueAtTime(inhale ? 350 : 2200, when);
        filter.frequency.exponentialRampToValueAtTime(inhale ? 2200 : 350, end);
        g.gain.setValueAtTime(0.0001, when);
        if (inhale) {
            g.gain.exponentialRampToValueAtTime(0.09, when + Math.max(0.2, durS * 0.85));
        } else {
            g.gain.exponentialRampToValueAtTime(0.09, when + 0.25);
            g.gain.exponentialRampToValueAtTime(0.02, end - 0.05);
        }
        g.gain.exponentialRampToValueAtTime(0.0001, end + 0.25);
        filter.connect(g).connect(this.bus);
        const tones = [...note.chord.map((n) => semis(root, n)), semis(root, note.chord[0] - 12)];
        for (const f of tones) {
            for (const det of [-6, 6]) {
                const o = ctx.createOscillator();
                o.type = 'triangle';
                o.frequency.value = f;
                o.detune.value = det;
                o.connect(filter);
                o.start(when);
                o.stop(end + 0.3);
            }
        }
    }

    tick(when, pitch = 1) {
        const ctx = this.ctx;
        const o = ctx.createOscillator();
        const g = ctx.createGain();
        o.type = 'sine';
        o.frequency.value = 660 * pitch;
        g.gain.setValueAtTime(0.0001, when);
        g.gain.exponentialRampToValueAtTime(0.08, when + 0.005);
        g.gain.exponentialRampToValueAtTime(0.0001, when + 0.12);
        o.connect(g).connect(this.bus || this.master);
        o.start(when);
        o.stop(when + 0.15);
    }

    // Short effects: 'perfect' | 'great' | 'good' | 'miss' | 'accent' | 'select' | 'calib-in' | 'calib-out'
    sfx(kind) {
        const ctx = this.ensure();
        const t = ctx.currentTime;
        const notes = {
            perfect: [[1046.5, 0], [1318.5, 0.07], [1568, 0.14]],
            great: [[987.8, 0], [1318.5, 0.08]],
            good: [[880, 0]],
            miss: [[220, 0]],
            accent: [[1760, 0], [2349, 0.05]],
            select: [[784, 0], [1046.5, 0.1]],
            'calib-in': [[523.3, 0], [659.3, 0.12], [784, 0.24]],
            'calib-out': [[784, 0], [659.3, 0.12], [523.3, 0.24]],
        }[kind] || [];
        for (const [f, dt] of notes) {
            const o = ctx.createOscillator();
            const g = ctx.createGain();
            o.type = kind === 'miss' ? 'triangle' : 'sine';
            o.frequency.value = f;
            g.gain.setValueAtTime(0.0001, t + dt);
            g.gain.exponentialRampToValueAtTime(kind === 'miss' ? 0.05 : 0.09, t + dt + 0.01);
            g.gain.exponentialRampToValueAtTime(0.0001, t + dt + 0.3);
            o.connect(g).connect(this.master);
            o.start(t + dt);
            o.stop(t + dt + 0.35);
        }
    }

    stopSong() {
        if (this.bus) {
            const bus = this.bus;
            bus.gain.setTargetAtTime(0, this.ctx.currentTime, 0.08);
            setTimeout(() => { try { bus.disconnect(); } catch { /* ignore */ } }, 600);
        }
        for (const o of this.oscs || []) { try { o.stop(this.ctx.currentTime + 0.5); } catch { /* ignore */ } }
        this.oscs = [];
        this.bus = null;
        this.shimmer = null;
        this.chart = null;
    }
}

// Spoken cues with the operating system's local voices (optional setting).
function say(text, enabled) {
    if (!enabled || !window.speechSynthesis) return;
    try {
        window.speechSynthesis.cancel();
        const u = new SpeechSynthesisUtterance(text);
        u.rate = 0.9;
        window.speechSynthesis.speak(u);
    } catch { /* ignore */ }
}

module.exports = { Music, say };
