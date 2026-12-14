// Pure signal helpers for Breathbeat. No DOM, no Electron, no SDK imports,
// so they can be unit-tested in Docker with `node --test`.

'use strict';

const EXPRESSION_NAMES = ['unspecified', 'angry', 'contempt', 'disgust', 'fear', 'happy', 'neutral', 'sad', 'surprise'];

function toNumber(ts) {
    if (ts == null) return NaN;
    if (typeof ts === 'number') return ts;
    if (typeof ts === 'bigint') return Number(ts);
    if (typeof ts.toNumber === 'function') return ts.toNumber();
    return Number(ts);
}

function percentile(values, p) {
    const v = values.filter(Number.isFinite).slice().sort((a, b) => a - b);
    if (v.length === 0) return NaN;
    const idx = (v.length - 1) * p;
    const lo = Math.floor(idx);
    const hi = Math.ceil(idx);
    return v[lo] + (v[hi] - v[lo]) * (idx - lo);
}

const median = (values) => percentile(values, 0.5);

function summarize(values) {
    const v = values.filter(Number.isFinite);
    return {
        n: v.length,
        median: median(v),
        p10: percentile(v, 0.1),
        p90: percentile(v, 0.9),
        min: v.length ? Math.min(...v) : NaN,
        max: v.length ? Math.max(...v) : NaN,
    };
}

// Counts events in a sliding time window and reports events per second.
class RateMeter {
    constructor(windowMs = 2000) {
        this.windowMs = windowMs;
        this.times = [];
    }
    tick(tMs) {
        this.times.push(tMs);
        this._trim(tMs);
    }
    rate(nowMs) {
        this._trim(nowMs);
        const n = this.times.length;
        if (n < 2) return 0;
        const span = this.times[n - 1] - this.times[0];
        return span > 0 ? ((n - 1) * 1000) / span : 0;
    }
    _trim(nowMs) {
        const cutoff = nowMs - this.windowMs;
        while (this.times.length && this.times[0] < cutoff) this.times.shift();
    }
}

// Keeps the most recent samples within maxAgeMs (by sample time t).
class Series {
    constructor(maxAgeMs = 15000) {
        this.maxAgeMs = maxAgeMs;
        this.points = [];
    }
    push(t, v, extra) {
        const p = extra ? { t, v, ...extra } : { t, v };
        this.points.push(p);
        const cutoff = t - this.maxAgeMs;
        while (this.points.length && this.points[0].t < cutoff) this.points.shift();
    }
    between(t0, t1) {
        return this.points.filter((p) => p.t >= t0 && p.t <= t1);
    }
    clear() { this.points.length = 0; }
}

/**
 * Finds the response to a cue (e.g. a deliberate sharp inhale) in a trace.
 * samples: [{ t, v }] with t in ms on the same clock as cueMs.
 * Returns times relative to the cue:
 *   peakMs     - time of the largest deviation from the pre-cue baseline
 *   halfRiseMs - first time the deviation crosses half of the peak deviation
 *   sign       - +1 if the response goes up, -1 if down
 *   snr        - peak deviation divided by baseline noise (std dev)
 * Returns null when there is not enough data.
 */
function analyzeTrial(samples, cueMs, opts = {}) {
    const baseFrom = opts.baseFromMs ?? 1200;
    const baseTo = opts.baseToMs ?? 250;
    const searchFrom = opts.searchFromMs ?? 250;
    const searchTo = opts.searchToMs ?? 2500;

    const base = samples.filter((s) => s.t >= cueMs - baseFrom && s.t <= cueMs - baseTo);
    const win = samples.filter((s) => s.t >= cueMs - searchFrom && s.t <= cueMs + searchTo);
    if (base.length < 3 || win.length < 3) return null;

    const b = median(base.map((s) => s.v));
    const mean = base.reduce((a, s) => a + s.v, 0) / base.length;
    const sd = Math.sqrt(base.reduce((a, s) => a + (s.v - mean) ** 2, 0) / base.length);

    let peak = win[0];
    for (const s of win) if (Math.abs(s.v - b) > Math.abs(peak.v - b)) peak = s;
    const dev = peak.v - b;
    if (dev === 0) return null;
    const sign = dev > 0 ? 1 : -1;
    const half = Math.abs(dev) / 2;

    let halfRise = null;
    for (let i = 0; i < win.length; i++) {
        const s = win[i];
        if (s.t > peak.t) break;
        if (sign * (s.v - b) >= half) {
            const prev = win[i - 1];
            if (prev && sign * (prev.v - b) < half) {
                // linear interpolation between the two samples
                const f = (half - sign * (prev.v - b)) / (sign * (s.v - prev.v));
                halfRise = prev.t + f * (s.t - prev.t);
            } else {
                halfRise = s.t;
            }
            break;
        }
    }

    return {
        peakMs: peak.t - cueMs,
        halfRiseMs: halfRise == null ? NaN : halfRise - cueMs,
        sign,
        amplitude: Math.abs(dev),
        snr: sd > 0 ? Math.abs(dev) / sd : Infinity,
    };
}

// First time a boolean detection turns on at or after (cue - leadMs).
// events: [{ t, detected }]
function firstDetectionAfter(events, cueMs, opts = {}) {
    const lead = opts.leadMs ?? 250;
    const within = opts.withinMs ?? 2500;
    for (const e of events) {
        if (e.t < cueMs - lead) continue;
        if (e.t > cueMs + within) break;
        if (e.detected) return e.t - cueMs;
    }
    return NaN;
}

// Expression message -> { name, confidence, happy } (confidence in 0..100).
function readExpression(expr) {
    const scores = (expr && expr.scores) || [];
    let best = null;
    let happy = 0;
    for (const s of scores) {
        const type = s.type | 0;
        const c = Number(s.confidence) || 0;
        if (type === 5) happy = c;
        if (!best || c > best.confidence) best = { type, confidence: c };
    }
    return {
        name: best ? (EXPRESSION_NAMES[best.type] || `type${best.type}`) : 'none',
        confidence: best ? best.confidence : 0,
        happy,
        stable: !!(expr && expr.stable),
    };
}

// Long-note (hold) analysis. The player breathes in for one phase and out for
// the next. phases: [{ start, end, dir }] with dir +1 = inhale, -1 = exhale.
// samples: [{ t, v }] on the same clock as the phases.
// Calibration: the trace polarity (does inhale go up or down?) is learned from
// the data itself, as the game would do in a short calibration step.
// Per phase:
//   slopeSign - sign of the least-squares slope over [start + settleMs, end]
//   correct   - slopeSign matches dir after polarity calibration
//   onsetMs   - first time after the cue at which the local slope (over
//               slopeWinMs) points the right way and stays so for holdMs
function slopeOf(pts) {
    if (pts.length < 3) return NaN;
    const n = pts.length;
    const mt = pts.reduce((a, p) => a + p.t, 0) / n;
    const mv = pts.reduce((a, p) => a + p.v, 0) / n;
    let num = 0, den = 0;
    for (const p of pts) { num += (p.t - mt) * (p.v - mv); den += (p.t - mt) ** 2; }
    return den > 0 ? num / den : NaN;
}

function analyzeHold(samples, phases, opts = {}) {
    const settle = opts.settleMs ?? 500;
    const slopeWin = opts.slopeWinMs ?? 400;
    const hold = opts.holdMs ?? 300;
    const step = opts.stepMs ?? 33;
    const lead = opts.leadMs ?? 250;

    const raw = phases.map((ph) => slopeOf(samples.filter((s) => s.t >= ph.start + settle && s.t <= ph.end)));
    let vote = 0;
    raw.forEach((sl, i) => { if (Number.isFinite(sl)) vote += Math.sign(sl) * phases[i].dir; });
    const polarity = vote >= 0 ? 1 : -1;

    const rows = phases.map((ph, i) => {
        const want = ph.dir * polarity;
        const sl = raw[i];
        const correct = Number.isFinite(sl) ? Math.sign(sl) === want : null;
        let onset = NaN;
        let runStart = null;
        for (let t = ph.start - lead; t <= ph.end; t += step) {
            const local = slopeOf(samples.filter((s) => s.t > t - slopeWin && s.t <= t));
            const ok = Number.isFinite(local) && Math.sign(local) === want;
            if (ok) {
                if (runStart === null) runStart = t;
                if (t - runStart >= hold) { onset = runStart - ph.start; break; }
            } else {
                runStart = null;
            }
        }
        return { phase: i + 1, dir: ph.dir, slopeSign: Number.isFinite(sl) ? Math.sign(sl) : null, correct, onsetMs: onset };
    });
    const judged = rows.filter((r) => r.correct !== null);
    return {
        polarity,
        accuracy: judged.length ? judged.filter((r) => r.correct).length / judged.length : NaN,
        onsetMs: summarize(rows.map((r) => r.onsetMs)),
        rows,
    };
}

module.exports = {
    EXPRESSION_NAMES,
    toNumber,
    percentile,
    median,
    summarize,
    RateMeter,
    Series,
    analyzeTrial,
    analyzeHold,
    slopeOf,
    firstDetectionAfter,
    readExpression,
};
