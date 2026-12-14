// Breath direction from the SmartSpectra chest (upper) breathing trace.
//
// The game judges long notes by DIRECTION only (is the chest trace rising or
// falling?), never by exact timing. The spike on 14 Dec 2026 showed why:
//   - long in/out phases: direction right in 19 of 21 phases (90%), onset
//     about 0.2-0.8 s after the cue
//   - sharp inhales: half-rise 0.7-0.9 s after the beat, direction unreliable
// It also showed that the trace's polarity (does an inhale go up or down?)
// can flip between sessions, so every session starts with a calibration.
//
// Pure logic: no DOM, no SDK. Unit-tested in Docker.

'use strict';

const { slopeOf, analyzeHold, median } = require('./signal');

/**
 * Calibrate from a short "breathe in... breathe out..." warm-up.
 * samples: [{ t, v }] chest trace, t in ms.
 * phases:  [{ start, end, dir }], dir +1 = in, -1 = out.
 * Returns { ok, polarity, slopeScale, accuracy, judged, reason }.
 *   polarity   +1 if an inhale makes the trace go up, -1 if down.
 *   slopeScale typical |slope| (value units per ms) during a slow breath, used
 *              to normalise live slopes so a dead-band works for any person.
 */
function calibrate(samples, phases, opts = {}) {
    const minAccuracy = opts.minAccuracy ?? 0.75;
    const settleMs = opts.settleMs ?? 500;
    const res = analyzeHold(samples, phases, { settleMs });
    const judged = res.rows.filter((r) => r.correct !== null).length;
    const need = Math.ceil(phases.length / 2);
    if (judged < need) {
        return { ok: false, polarity: res.polarity, slopeScale: NaN, accuracy: res.accuracy, judged, reason: 'no-signal' };
    }
    const slopes = [];
    for (const ph of phases) {
        const s = slopeOf(samples.filter((p) => p.t >= ph.start + settleMs && p.t <= ph.end));
        if (Number.isFinite(s) && Math.sign(s) === ph.dir * res.polarity) slopes.push(Math.abs(s));
    }
    const slopeScale = median(slopes);
    if (!(slopeScale > 0)) {
        return { ok: false, polarity: res.polarity, slopeScale: NaN, accuracy: res.accuracy, judged, reason: 'flat' };
    }
    if (!(res.accuracy >= minAccuracy)) {
        return { ok: false, polarity: res.polarity, slopeScale, accuracy: res.accuracy, judged, reason: 'unclear' };
    }
    return { ok: true, polarity: res.polarity, slopeScale, accuracy: res.accuracy, judged, reason: 'ok' };
}

/**
 * Live tracker. Push chest-trace samples as they arrive; ask for the breath
 * direction at any time. Direction is the sign of the least-squares slope over
 * the last windowMs, corrected for polarity and normalised by slopeScale.
 * Slopes smaller than `deadband` x slopeScale count as 0 ("not sure").
 */
class BreathTracker {
    constructor(opts = {}) {
        this.windowMs = opts.windowMs ?? 600;
        this.deadband = opts.deadband ?? 0.2;
        this.keepMs = opts.keepMs ?? 20000;
        this.polarity = 1;
        this.slopeScale = NaN;
        this.points = [];
    }

    setCalibration({ polarity, slopeScale }) {
        this.polarity = polarity >= 0 ? 1 : -1;
        this.slopeScale = slopeScale;
    }

    get calibrated() { return this.slopeScale > 0; }

    push(t, v) {
        if (!Number.isFinite(t) || !Number.isFinite(v)) return;
        // The SDK sends samples in order; drop anything out of order.
        const last = this.points[this.points.length - 1];
        if (last && t <= last.t) return;
        this.points.push({ t, v });
        const cutoff = t - this.keepMs;
        while (this.points.length && this.points[0].t < cutoff) this.points.shift();
    }

    clear() { this.points.length = 0; }

    lastTime() {
        return this.points.length ? this.points[this.points.length - 1].t : NaN;
    }

    // Polarity-corrected, normalised slope at time t (1.0 = a typical slow breath).
    normSlopeAt(t = this.lastTime()) {
        const pts = [];
        for (let i = this.points.length - 1; i >= 0; i--) {
            const p = this.points[i];
            if (p.t > t) continue;
            if (p.t <= t - this.windowMs) break;
            pts.push(p);
        }
        const s = slopeOf(pts);
        if (!Number.isFinite(s)) return NaN;
        const scale = this.slopeScale > 0 ? this.slopeScale : Math.abs(s) || 1;
        return (s * this.polarity) / scale;
    }

    // +1 breathing in, -1 breathing out, 0 unsure or no data.
    directionAt(t = this.lastTime()) {
        const n = this.normSlopeAt(t);
        if (!Number.isFinite(n) || Math.abs(n) < this.deadband) return 0;
        return n > 0 ? 1 : -1;
    }

    // 0..1 position of the (polarity-corrected) trace within the last spanMs.
    // Drives the on-screen breath marker: up = more air in.
    levelAt(t = this.lastTime(), spanMs = 8000) {
        let lo = Infinity; let hi = -Infinity; let cur = NaN;
        for (let i = this.points.length - 1; i >= 0; i--) {
            const p = this.points[i];
            if (p.t > t) continue;
            if (p.t < t - spanMs) break;
            const v = p.v * this.polarity;
            if (Number.isNaN(cur)) cur = v;
            if (v < lo) lo = v;
            if (v > hi) hi = v;
        }
        if (Number.isNaN(cur)) return NaN;
        if (hi - lo <= 0) return 0.5;
        return (cur - lo) / (hi - lo);
    }
}

/**
 * Detects a sustained slow breath in, used for hands-free menu choices
 * ("take a long, slow breath in to choose"). Fires once when the direction
 * has been +1 for holdMs, allowing short gaps (gapMs) of 0/-1 readings.
 * Must see a breath out (or 2 s of not-in) before it can fire again.
 */
class SustainedInhale {
    constructor(opts = {}) {
        this.holdMs = opts.holdMs ?? 2500;
        this.gapMs = opts.gapMs ?? 300;
        this.reset();
    }
    reset() {
        this.runStart = null;
        this.lastIn = null;
        this.armed = true;
    }
    // Returns progress 0..1; `fired` is true on the update that completes it.
    update(t, dir) {
        let fired = false;
        if (dir === 1) {
            if (this.runStart === null || (this.lastIn !== null && t - this.lastIn > this.gapMs)) this.runStart = t;
            this.lastIn = t;
            if (this.armed && t - this.runStart >= this.holdMs) {
                fired = true;
                this.armed = false;
            }
        } else if (this.lastIn !== null && t - this.lastIn > this.gapMs) {
            this.runStart = null;
            if (dir === -1 || t - this.lastIn > 2000) this.armed = true;
        }
        const progress = this.runStart === null || !this.armed ? 0 : Math.min(1, (t - this.runStart) / this.holdMs);
        return { progress: fired ? 1 : progress, fired };
    }
}

module.exports = { calibrate, BreathTracker, SustainedInhale };
