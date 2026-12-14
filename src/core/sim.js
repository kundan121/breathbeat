// Synthetic breathing trace for unit tests and the on-screen "SIMULATED"
// mode (UI testing without a camera). Never used when the camera is live.

'use strict';

// Small seeded PRNG so tests are repeatable.
function rng(seed = 1) {
    let s = seed >>> 0;
    return () => {
        s = (s * 1664525 + 1013904223) >>> 0;
        return s / 4294967296;
    };
}

/**
 * Breathing level 0..1 that follows a list of phases with a lag:
 * rises during in-phases, falls during out-phases, holds otherwise.
 * phases: [{ start, end, dir }]. Returns f(t) -> level.
 */
function levelFollower(phases, opts = {}) {
    const lagMs = opts.lagMs ?? 300;
    const accuracy = opts.accuracy ?? 1; // share of phases breathed the right way
    const rand = rng(opts.seed ?? 7);
    const plan = phases.map((p) => ({ ...p, actual: rand() < accuracy ? p.dir : -p.dir }));
    return (t) => {
        let level = 0.5;
        const tt = t - lagMs;
        for (const p of plan) {
            if (tt < p.start) break;
            const len = p.end - p.start;
            const f = Math.min(1, (tt - p.start) / len);
            // ease in-out over the phase
            const e = 0.5 - 0.5 * Math.cos(Math.PI * f);
            const target = p.actual > 0 ? 1 : 0;
            const from = level;
            level = from + (target - from) * e;
        }
        return level;
    };
}

/**
 * Sample a trace at `hz` between t0 and t1.
 * polarity -1 makes the trace go DOWN on an inhale (as seen in the spike).
 */
function makeTrace(phases, t0, t1, opts = {}) {
    const hz = opts.hz ?? 30;
    const polarity = opts.polarity ?? 1;
    const noise = opts.noise ?? 0.02;
    const amp = opts.amp ?? 1;
    const offset = opts.offset ?? 0;
    const rand = rng(opts.seed ?? 3);
    const f = levelFollower(phases, opts);
    const out = [];
    for (let t = t0; t <= t1; t += 1000 / hz) {
        out.push({ t, v: offset + polarity * amp * f(t) + (rand() - 0.5) * 2 * noise });
    }
    return out;
}

module.exports = { rng, levelFollower, makeTrace };
