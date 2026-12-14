// Signal sources for the game.
//
// LiveSource: our own camera stream + the SmartSpectra SDK (the real game).
// SimSource:  a synthetic "virtual player" for UI testing without a camera.
//             The UI shows a large SIMULATED banner whenever it is used.
//
// Both emit the same events:
//   data(t)                 any metrics packet arrived (watchdog)
//   trace(t, v, stable)     chest breathing trace sample, t = wall-clock ms
//   blink(t, detected)      happy(t, 0..100)      talking(t, detected)
//   landmarks(points)       validation(name, hint)
//   status(name)            error({ code, name, message, retryable })

'use strict';

const nowMs = () => performance.timeOrigin + performance.now();
const toNum = (ts) => (typeof ts === 'number' ? ts : typeof ts === 'bigint' ? Number(ts) : ts && ts.toNumber ? ts.toNumber() : Number(ts));
const redact = (s) => String(s).replace(/[A-Za-z0-9_-]{32,}/g, '[redacted]');

class Emitter {
    constructor() { this.handlers = {}; }
    on(ev, fn) { (this.handlers[ev] = this.handlers[ev] || []).push(fn); return this; }
    emit(ev, ...args) { for (const fn of this.handlers[ev] || []) { try { fn(...args); } catch (e) { console.error(`handler ${ev}: ${e && e.stack}`); } } }
}

// Delivered camera fps from the track's own frame counter.
function makeFpsProbe(track) {
    let last = track && track.stats ? { n: track.stats.deliveredFrames, t: nowMs() } : null;
    return () => {
        if (!track || !track.stats || !last) return NaN;
        const cur = { n: track.stats.deliveredFrames, t: nowMs() };
        const dt = cur.t - last.t;
        if (dt < 500) return NaN;
        const fps = ((cur.n - last.n) * 1000) / dt;
        last = cur;
        return fps;
    };
}

// ------------------------------------------------------------------ live
class LiveSource extends Emitter {
    constructor() {
        super();
        this.kind = 'live';
        this.stream = null;
        this.sdk = null;
        this.sdkMod = null;
    }

    // Opens the camera at 640x360/30 (the setting that held 30 fps in the
    // spike) and tries to fix exposure under one frame time. No SDK yet.
    async openCamera() {
        if (this.stream) return this.stream;
        const stream = await navigator.mediaDevices.getUserMedia({
            audio: false,
            video: { width: { ideal: 640 }, height: { ideal: 360 }, frameRate: { ideal: 30, min: 15 } },
        });
        this.stream = stream;
        const track = stream.getVideoTracks()[0];
        try {
            const caps = track.getCapabilities ? track.getCapabilities() : {};
            if ((caps.exposureMode || []).includes('manual') && caps.exposureTime) {
                // Chrome units are 100 us: 300 = 30 ms, just under 33 ms per frame.
                const want = Math.min(caps.exposureTime.max, Math.max(caps.exposureTime.min, 300));
                await track.applyConstraints({ advanced: [{ exposureMode: 'manual', exposureTime: want }] });
            }
        } catch (e) {
            console.warn(`manual exposure not applied: ${e.name}`);
        }
        this.fpsProbe = makeFpsProbe(track);
        return stream;
    }

    // Measure delivered fps for ms milliseconds (light check).
    async measureFps(ms = 4000) {
        const track = this.stream && this.stream.getVideoTracks()[0];
        if (!track || !track.stats) return NaN;
        await new Promise((r) => setTimeout(r, 800));
        const n0 = track.stats.deliveredFrames; const t0 = nowMs();
        await new Promise((r) => setTimeout(r, ms));
        return ((track.stats.deliveredFrames - n0) * 1000) / (nowMs() - t0);
    }

    camFps() { return this.fpsProbe ? this.fpsProbe() : NaN; }

    async startTracking() {
        const apiKey = await window.breathbeat.getApiKey();
        if (!apiKey) {
            this.emit('error', { code: -1, name: 'NoApiKey', message: 'No Presage API key found. Set PRESAGE_API_KEY in the environment before launching.', retryable: false });
            return false;
        }
        const mod = this.sdkMod || (this.sdkMod = require('@smartspectra/node-sdk/renderer'));
        const { decodeMetrics } = require('@smartspectra/node-sdk/messages');
        const { SmartSpectraSDK, ProcessingStatus, ValidationCode, SmartSpectraErrorCode: ErrorCode, breathingMetrics, faceMetrics } = mod;
        const statusName = Object.fromEntries(Object.entries(ProcessingStatus).map(([k, v]) => [v, k.slice(1)]));
        const validName = Object.fromEntries(Object.entries(ValidationCode).map(([k, v]) => [v, k.slice(1)]));
        const errName = ErrorCode ? Object.fromEntries(Object.entries(ErrorCode).map(([k, v]) => [v, k.slice(1)])) : {};

        const sdk = new SmartSpectraSDK({
            apiKey,
            requestedMetrics: [...breathingMetrics, ...faceMetrics],
            enableAccumulatedOutput: false,
            enableTelemetry: false, // telemetry off
        });
        this.sdk = sdk;
        sdk.on('processingStatus', (s) => this.emit('status', statusName[s] || `Status${s}`));
        sdk.on('validationStatus', (code, _ts, hint) => this.emit('validation', validName[code] || `Code${code}`, hint || ''));
        sdk.on('error', (code, message, retryable) => this.emit('error', { code, name: errName[code] || `Error${code}`, message: redact(message), retryable: !!retryable }));
        sdk.on('metrics', (buf) => {
            let m;
            try { m = decodeMetrics(buf); } catch (e) { console.error(`decode failed: ${e.message}`); return; }
            this.emit('data', nowMs());
            const br = m.breathing;
            if (br) for (const s of br.upperTrace || []) this.emit('trace', toNum(s.timestamp) / 1000, s.value, !!s.stable);
            const face = m.face;
            if (face) {
                for (const b of face.blinking || []) this.emit('blink', toNum(b.timestamp) / 1000, !!b.detected);
                for (const t of face.talking || []) this.emit('talking', toNum(t.timestamp) / 1000, !!t.detected);
                for (const e of face.expression || []) {
                    let happy = 0;
                    for (const sc of e.scores || []) if ((sc.type | 0) === 5) happy = Number(sc.confidence) || 0;
                    this.emit('happy', toNum(e.timestamp) / 1000, happy);
                }
                const lm = (face.landmarks || []).at(-1);
                if (lm) this.emit('landmarks', lm.value);
            }
        });
        if (this.stream) sdk.useMediaStream(this.stream);
        try {
            await sdk.start();
            return true;
        } catch (e) {
            this.emit('error', { code: e.code ?? -2, name: 'StartFailed', message: redact(e.message), retryable: true });
            await this.stopTracking();
            return false;
        }
    }

    async stopTracking() {
        const sdk = this.sdk;
        this.sdk = null;
        if (!sdk) return;
        try { await sdk.stop(); } catch { /* ignore */ }
        try { sdk.destroy(); } catch { /* ignore */ }
    }

    async restartTracking() {
        await this.stopTracking();
        return this.startTracking();
    }

    async close() {
        await this.stopTracking();
        if (this.stream) for (const t of this.stream.getTracks()) t.stop();
        this.stream = null;
        this.fpsProbe = null;
    }
}

// ------------------------------------------------------------------- sim
// A virtual player who follows the cues the game publishes with cue(),
// breathing the right way ~90% of the time with a 300-600 ms lag (like the
// spike), blinking near blink accents and now and then on their own.
class SimSource extends Emitter {
    constructor(opts = {}) {
        super();
        this.kind = 'sim';
        this.accuracy = opts.accuracy ?? 0.9;
        this.phases = [];
        this.accents = [];
        this.level = 0.5;
        this.timer = null;
        this.stallUntil = 0;
        this.stream = null;
        let s = 12345;
        this.rand = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
    }
    async openCamera() { this.stream = { fake: true }; return this.stream; }
    async measureFps() { await new Promise((r) => setTimeout(r, 1500)); return 30; }
    camFps() { return 30; }
    // phases: [{ start, end, dir }] and accents [{ t, kind }] in wall-clock ms.
    cue(phases, accents = []) {
        this.phases = phases.map((p) => ({ ...p, actual: this.rand() < this.accuracy ? p.dir : -p.dir, lag: 300 + this.rand() * 300 }));
        this.accents = accents.map((a) => ({ ...a, done: false, will: this.rand() < 0.85 }));
    }
    stall(ms) { this.stallUntil = nowMs() + ms; }
    async startTracking() {
        this.emit('status', 'Starting');
        setTimeout(() => { this.emit('status', 'Running'); this.emit('validation', 'Ok', ''); }, 600);
        let last = nowMs();
        let nextNaturalBlink = last + 4000;
        let blinkOffAt = 0;
        let happyUntil = 0;
        this.timer = setInterval(() => {
            const t = nowMs();
            const dt = t - last; last = t;
            if (t < this.stallUntil) return; // silent stall, like the real SDK
            const ph = this.phases.find((p) => t - p.lag >= p.start && t - p.lag < p.end);
            if (ph) {
                const target = ph.actual > 0 ? 1 : 0;
                this.level += (target - this.level) * Math.min(1, dt / ((ph.end - ph.start) * 0.3));
            } else {
                this.level += (0.5 - this.level) * Math.min(1, dt / 6000);
            }
            const v = this.level + (this.rand() - 0.5) * 0.03;
            this.emit('data', t);
            this.emit('trace', t, -v, true); // inverted polarity on purpose
            for (const a of this.accents) {
                if (a.done || t < a.t + 550) continue;
                a.done = true;
                if (!a.will) continue;
                if (a.kind === 'blink') blinkOffAt = t + 150;
                if (a.kind === 'smile') happyUntil = t + 900;
            }
            if (t > nextNaturalBlink) { blinkOffAt = t + 150; nextNaturalBlink = t + 3500 + this.rand() * 4000; }
            this.emit('blink', t, t < blinkOffAt);
            this.emit('happy', t, t < happyUntil ? 85 : 12);
            this.emit('talking', t, false);
            this.emit('landmarks', simFace(t, this.level, t < blinkOffAt, t < happyUntil));
        }, 33);
        return true;
    }
    async stopTracking() { clearInterval(this.timer); this.timer = null; }
    async restartTracking() { await this.stopTracking(); return this.startTracking(); }
    async close() { await this.stopTracking(); this.stream = null; }
}

// A simple dot face for the simulated mask view (no camera involved).
function simFace(t, level, blink, smile) {
    const pts = [];
    const cx = 0.5; const cy = 0.45 - level * 0.01;
    for (let i = 0; i < 48; i++) {
        const a = (i / 48) * Math.PI * 2;
        pts.push({ x: cx + Math.cos(a) * 0.16, y: cy + Math.sin(a) * 0.21 });
    }
    for (const ex of [-0.06, 0.06]) {
        for (let i = 0; i < 10; i++) {
            const a = (i / 10) * Math.PI * 2;
            pts.push({ x: cx + ex + Math.cos(a) * 0.025, y: cy - 0.05 + Math.sin(a) * (blink ? 0.002 : 0.012) });
        }
    }
    for (let i = 0; i <= 12; i++) {
        const f = i / 12 - 0.5;
        pts.push({ x: cx + f * 0.12, y: cy + 0.1 + (smile ? -1 : 0.2) * (0.25 - f * f) * 0.08 });
    }
    return pts;
}

module.exports = { LiveSource, SimSource, nowMs };
