'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
    median, summarize, RateMeter, Series, analyzeTrial, analyzeHold, firstDetectionAfter, readExpression, toNumber,
} = require('../src/core/signal');

// Synthetic 30 Hz trace: flat noise, then a smooth rise starting at riseAt.
function makeTrace({ cue = 10000, riseAt = 10200, riseMs = 400, amp = 1, sign = 1, noise = 0.01 } = {}) {
    const out = [];
    let seed = 1;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * noise;
    for (let t = cue - 2000; t <= cue + 3000; t += 1000 / 30) {
        let v = 0;
        if (t >= riseAt) v = sign * amp * Math.min(1, (t - riseAt) / riseMs);
        if (t >= riseAt + riseMs + 600) v = sign * amp * Math.max(0, 1 - (t - riseAt - riseMs - 600) / 800);
        out.push({ t, v: v + rnd() });
    }
    return out;
}

test('median and summarize', () => {
    assert.equal(median([3, 1, 2]), 2);
    assert.equal(median([1, 2, 3, 4]), 2.5);
    const s = summarize([1, 2, 3, NaN]);
    assert.equal(s.n, 3);
    assert.equal(s.min, 1);
    assert.equal(s.max, 3);
});

test('RateMeter reports ~30 fps for 30 Hz ticks', () => {
    const m = new RateMeter(2000);
    for (let i = 0; i <= 90; i++) m.tick(i * (1000 / 30));
    assert.ok(Math.abs(m.rate(3000) - 30) < 0.5);
});

test('Series drops old points', () => {
    const s = new Series(1000);
    for (let t = 0; t <= 3000; t += 100) s.push(t, t);
    assert.equal(s.points[0].t, 2000);
    assert.equal(s.between(2500, 2700).length, 3);
});

test('analyzeTrial finds rise timing and sign', () => {
    const r = analyzeTrial(makeTrace({ riseAt: 10200, riseMs: 400 }), 10000);
    assert.equal(r.sign, 1);
    assert.ok(Math.abs(r.halfRiseMs - 400) < 40, `halfRise ${r.halfRiseMs}`);
    assert.ok(r.peakMs >= 550 && r.peakMs <= 1250, `peak ${r.peakMs}`);
    assert.ok(r.snr > 10);
});

test('analyzeTrial handles a downward response', () => {
    const r = analyzeTrial(makeTrace({ sign: -1, riseAt: 10100 }), 10000);
    assert.equal(r.sign, -1);
    assert.ok(Math.abs(r.halfRiseMs - 300) < 40);
});

test('analyzeTrial returns null without data', () => {
    assert.equal(analyzeTrial([], 1000), null);
});

test('firstDetectionAfter', () => {
    const ev = [{ t: 900, detected: true }, { t: 1100, detected: false }, { t: 1350, detected: true }];
    assert.equal(firstDetectionAfter(ev, 1200, { leadMs: 100 }), 150);
    assert.ok(Number.isNaN(firstDetectionAfter(ev, 5000)));
});

test('readExpression picks the top score and happy score', () => {
    const r = readExpression({ stable: true, scores: [{ type: 6, confidence: 30 }, { type: 5, confidence: 60 }] });
    assert.equal(r.name, 'happy');
    assert.equal(r.happy, 60);
    assert.equal(r.stable, true);
    assert.equal(readExpression(null).name, 'none');
});

test('toNumber handles Long-like values', () => {
    assert.equal(toNumber({ toNumber: () => 42 }), 42);
    assert.equal(toNumber(5n), 5);
});

// Synthetic hold trace: triangle wave, inhale phases ramp, exhale phases fall,
// delayed by lagMs, optionally inverted (polarity -1).
function makeHold({ period = 3000, n = 6, lagMs = 400, polarity = 1, noise = 0.005 } = {}) {
    const phases = Array.from({ length: n }, (_, i) => ({ start: 10000 + i * period, end: 10000 + (i + 1) * period, dir: i % 2 === 0 ? 1 : -1 }));
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 2 * noise;
    const samples = [];
    for (let t = 8000; t <= 10000 + n * period + 1000; t += 1000 / 30) {
        const u = t - lagMs - 10000;
        let v = 0;
        if (u > 0) {
            const k = Math.min(n - 1, Math.floor(u / period));
            const frac = Math.min(1, (u - k * period) / period);
            v = k % 2 === 0 ? frac : 1 - frac;
        }
        samples.push({ t, v: polarity * v + rnd() });
    }
    return { samples, phases };
}

test('analyzeHold finds direction and onset delay', () => {
    const { samples, phases } = makeHold({ lagMs: 400 });
    const r = analyzeHold(samples, phases);
    assert.equal(r.polarity, 1);
    assert.equal(r.accuracy, 1);
    assert.ok(r.onsetMs.median > 250 && r.onsetMs.median < 750, `onset ${r.onsetMs.median}`);
});

test('analyzeHold calibrates an inverted trace', () => {
    const { samples, phases } = makeHold({ lagMs: 200, polarity: -1 });
    const r = analyzeHold(samples, phases);
    assert.equal(r.polarity, -1);
    assert.equal(r.accuracy, 1);
});