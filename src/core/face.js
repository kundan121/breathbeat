// Face-signal helpers: blink edges and smile detection. Pure logic.

'use strict';

/** Turns a stream of boolean readings into rising-edge events. */
class EdgeDetector {
    constructor(opts = {}) {
        this.refractoryMs = opts.refractoryMs ?? 250; // ignore flicker
        this.on = false;
        this.lastEdge = -Infinity;
    }
    update(t, detected) {
        const rising = !!detected && !this.on && t - this.lastEdge >= this.refractoryMs;
        this.on = !!detected;
        if (rising) this.lastEdge = t;
        return rising;
    }
}

/**
 * Smile detector on the SDK's "happy" expression confidence (0..100).
 * - Learns a resting baseline (slow average while not smiling).
 * - Fires when happy rises above max(onAbove, baseline + gap).
 * - Re-arms only after happy falls below the off level (hysteresis), so a
 *   smile that is held does not count again. In the spike, a held smile
 *   looked "already detected" before the cue, which this prevents.
 */
class SmileDetector {
    constructor(opts = {}) {
        this.onAbove = opts.onAbove ?? 55;
        this.gap = opts.gap ?? 25;
        this.offDrop = opts.offDrop ?? 20;
        this.alpha = opts.alpha ?? 0.02;
        this.baseline = null;
        this.smiling = false;
    }
    threshold() {
        return Math.max(this.onAbove, (this.baseline ?? 0) + this.gap);
    }
    update(_t, happy) {
        if (!Number.isFinite(happy)) return false;
        if (this.baseline === null) this.baseline = Math.min(happy, this.onAbove - this.gap);
        const on = this.threshold();
        if (!this.smiling) {
            if (happy >= on) {
                this.smiling = true;
                return true;
            }
            this.baseline += this.alpha * (happy - this.baseline);
        } else if (happy <= on - this.offDrop) {
            this.smiling = false;
        }
        return false;
    }
}

/**
 * Accent-lane quality bar (the same bar for blink and smile).
 * trials: [{ cue, detectedAt }] with detectedAt = NaN when nothing was seen.
 * A lane passes if it caught at least `minHitRate` of cues inside the window
 * and the median delay is inside the window.
 */
function laneQuality(trials, opts = {}) {
    const earlyMs = opts.earlyMs ?? 300;
    const lateMs = opts.lateMs ?? 1300;
    const minHitRate = opts.minHitRate ?? 0.8;
    const delays = trials.map((x) => x.detectedAt - x.cue).filter(Number.isFinite);
    const inWindow = delays.filter((d) => d >= -earlyMs && d <= lateMs);
    const sorted = inWindow.slice().sort((a, b) => a - b);
    const med = sorted.length ? sorted[Math.floor((sorted.length - 1) / 2)] : NaN;
    const hitRate = trials.length ? inWindow.length / trials.length : 0;
    return { n: trials.length, hits: inWindow.length, hitRate, medianDelayMs: med, pass: hitRate >= minHitRate };
}

module.exports = { EdgeDetector, SmileDetector, laneQuality };
