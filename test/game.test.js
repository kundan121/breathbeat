'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

const { calibrate, BreathTracker, SustainedInhale } = require('../src/core/breath');
const { judgeBreathNote, gradeFor, AccentJudge, ScoreKeeper } = require('../src/core/scoring');
const { EdgeDetector, SmileDetector, laneQuality } = require('../src/core/face');
const { Watchdog, assessLight, pauseReason } = require('../src/core/watchdog');
const { normalize, effective, DEFAULTS } = require('../src/core/settings');
const { SONGS, buildChart, parseToken, noteAt, nextNote } = require('../src/core/chart');
const { makeTrace } = require('../src/core/sim');

const calPhases = (t0 = 1000, len = 4000) => [1, -1, 1, -1].map((dir, i) => ({ start: t0 + i * len, end: t0 + (i + 1) * len, dir }));

// Run a trace through a tracker and collect direction readings in song time.
function readings(trace, cal, opts = {}) {
    const tr = new BreathTracker({ deadband: opts.deadband ?? 0.2 });
    tr.setCalibration(cal);
    return trace.map((p) => { tr.push(p.t, p.v); return { t: p.t, d: tr.directionAt(p.t) }; });
}

// ------------------------------------------------------------ calibration
test('calibrate: learns normal polarity', () => {
    const ph = calPhases();
    const r = calibrate(makeTrace(ph, 0, 17500), ph);
    assert.equal(r.ok, true);
    assert.equal(r.polarity, 1);
    assert.ok(r.slopeScale > 0);
    assert.equal(r.accuracy, 1);
});

test('calibrate: learns inverted polarity (trace falls on inhale)', () => {
    const ph = calPhases();
    const r = calibrate(makeTrace(ph, 0, 17500, { polarity: -1 }), ph);
    assert.equal(r.ok, true);
    assert.equal(r.polarity, -1);
});

test('calibrate: fails with no data', () => {
    const r = calibrate([], calPhases());
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'no-signal');
});

test('calibrate: fails on a flat trace', () => {
    const ph = calPhases();
    const flat = makeTrace(ph, 0, 17500, { amp: 0, noise: 0 });
    const r = calibrate(flat, ph);
    assert.equal(r.ok, false);
});

test('calibrate: unclear when breathing ignores the cues', () => {
    // Two of four phases breathed the wrong way -> 50% -> not ok.
    // Piecewise-linear trace: up, down, down, up (cues are up, down, up, down).
    const ph = calPhases();
    const actual = [1, -1, -1, 1];
    const trace = [];
    let v = 0;
    for (let t = 0; t <= 17000; t += 33) {
        const i = ph.findIndex((p) => t >= p.start && t < p.end);
        if (i >= 0) v += actual[i] * 0.01;
        trace.push({ t, v });
    }
    const r = calibrate(trace, ph);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'unclear');
});

// ------------------------------------------------------------ tracker
test('tracker: direction follows the breath, both polarities', () => {
    for (const polarity of [1, -1]) {
        const ph = calPhases(0, 4000);
        const trace = makeTrace(ph, 0, 16000, { polarity, lagMs: 0 });
        const tr = new BreathTracker();
        tr.setCalibration({ polarity, slopeScale: calibrate(trace, ph).slopeScale });
        for (const p of trace) tr.push(p.t, p.v);
        assert.equal(tr.directionAt(2000), 1, `mid-inhale, polarity ${polarity}`);
        assert.equal(tr.directionAt(6000), -1, `mid-exhale, polarity ${polarity}`);
        assert.ok(tr.levelAt(3900) > 0.8, 'level high after inhale');
        assert.ok(tr.levelAt(7900) < 0.2, 'level low after exhale');
    }
});

test('tracker: unsure (0) when the trace is flat or missing', () => {
    const tr = new BreathTracker();
    tr.setCalibration({ polarity: 1, slopeScale: 0.0005 });
    assert.equal(tr.directionAt(1000), 0);
    for (let t = 0; t < 2000; t += 33) tr.push(t, 1);
    assert.equal(tr.directionAt(1900), 0);
});

test('tracker: ignores out-of-order and non-finite samples', () => {
    const tr = new BreathTracker();
    tr.push(100, 1); tr.push(50, 2); tr.push(200, NaN); tr.push(300, 3);
    assert.equal(tr.points.length, 2);
});

test('sustained inhale fires once per long breath in', () => {
    const s = new SustainedInhale({ holdMs: 2500 });
    let fired = 0;
    for (let t = 0; t <= 3000; t += 100) if (s.update(t, 1).fired) fired++;
    assert.equal(fired, 1);
    for (let t = 3100; t <= 6000; t += 100) if (s.update(t, 1).fired) fired++;
    assert.equal(fired, 1, 'held breath does not fire again');
    for (let t = 6100; t <= 7000; t += 100) s.update(t, -1);
    for (let t = 7100; t <= 10000; t += 100) if (s.update(t, 1).fired) fired++;
    assert.equal(fired, 2, 'fires again after breathing out');
});

test('sustained inhale: a normal 1.5 s inhale does not fire', () => {
    const s = new SustainedInhale({ holdMs: 2500 });
    let fired = false;
    for (let cycle = 0; cycle < 5; cycle++) {
        const base = cycle * 4000;
        for (let t = 0; t < 1500; t += 100) fired = s.update(base + t, 1).fired || fired;
        for (let t = 1500; t < 4000; t += 100) fired = s.update(base + t, -1).fired || fired;
    }
    assert.equal(fired, false);
});

// ------------------------------------------------------------ note judging
test('judge: correct breathing scores Perfect, wrong scores Miss', () => {
    const ph = calPhases(0, 4000);
    const trace = makeTrace(ph, 0, 16500, { lagMs: 300 });
    const cal = calibrate(trace, ph);
    const rd = readings(trace, cal);
    const good = judgeBreathNote(rd, ph[1]);
    assert.equal(good.grade, 'Perfect');
    const flipped = judgeBreathNote(rd, { ...ph[1], dir: -ph[1].dir });
    assert.equal(flipped.grade, 'Miss');
});

test('judge: lead-in grace forgives a late start', () => {
    // Player is 900 ms late: first 900 ms of the note still goes the old way.
    const note = { start: 0, end: 3500, dir: 1 };
    const rd = [];
    for (let t = 0; t <= 3900; t += 33) rd.push({ t, d: t < 900 ? -1 : 1 });
    const withGrace = judgeBreathNote(rd, note, { graceMs: 1000 });
    const noGrace = judgeBreathNote(rd, note, { graceMs: 0 });
    assert.equal(withGrace.grade, 'Perfect');
    assert.ok(noGrace.score < withGrace.score);
});

test('judge: partial credit gives partial points', () => {
    const note = { start: 0, end: 4000, dir: -1 };
    const rd = [];
    for (let t = 0; t <= 4400; t += 33) rd.push({ t, d: t % 1000 < 600 ? -1 : 0 });
    const r = judgeBreathNote(rd, note);
    assert.ok(r.score > 0.4 && r.score < 0.8, `score ${r.score}`);
    assert.ok(r.points > 0 && r.points < 100);
});

test('judge: too few readings = NoData, never a Miss', () => {
    const r = judgeBreathNote([{ t: 100, d: -1 }, { t: 200, d: -1 }], { start: 0, end: 3500, dir: 1 });
    assert.equal(r.grade, 'NoData');
    assert.equal(r.points, 0);
});

test('judge: noisy 90%-accurate player gets mostly good grades', () => {
    const notes = [];
    for (let i = 0; i < 20; i++) notes.push({ start: 4000 + i * 3500, end: 4000 + (i + 1) * 3500, dir: i % 2 ? -1 : 1 });
    const calTrace = makeTrace(calPhases(), 0, 17500, { noise: 0.03 });
    const cal = calibrate(calTrace, calPhases());
    const trace = makeTrace(notes, 0, 80000, { noise: 0.03, lagMs: 500, accuracy: 0.9, seed: 11 });
    const rd = readings(trace, cal);
    const keeper = new ScoreKeeper();
    for (const n of notes) keeper.addNote(judgeBreathNote(rd, n));
    assert.ok(keeper.counts.Perfect + keeper.counts.Great >= 15, JSON.stringify(keeper.counts));
    assert.ok(keeper.stars() >= 2);
});

test('grades depend on difficulty', () => {
    assert.equal(gradeFor(0.62, 'relaxed'), 'Perfect');
    assert.equal(gradeFor(0.62, 'standard'), 'Great');
    assert.equal(gradeFor(0.62, 'precise'), 'Good');
    assert.equal(gradeFor(0.1, 'standard'), 'Miss');
});

// ------------------------------------------------------------ score keeper
test('score keeper: combo, NoData is neutral, stars', () => {
    const k = new ScoreKeeper();
    k.addNote({ grade: 'Perfect', points: 100 });
    k.addNote({ grade: 'NoData', points: 0 });
    k.addNote({ grade: 'Perfect', points: 100 });
    assert.equal(k.combo, 2, 'NoData does not break the combo');
    k.addNote({ grade: 'Miss', points: 0 });
    assert.equal(k.combo, 0);
    assert.equal(k.maxCombo, 2);
    assert.equal(k.judgedNotes, 3);
    assert.equal(k.score, 205); // 100 + (100 + 5 combo bonus)
    k.addAccent();
    assert.equal(k.score, 255);
    assert.equal(k.stars(), 2); // 200/300 = 67%
});

// ------------------------------------------------------------ accents
test('accent judge: window, one hit per accent, voiding', () => {
    const j = new AccentJudge([{ t: 1000, kind: 'blink' }, { t: 4000, kind: 'blink' }, { t: 7000, kind: 'smile' }],
        { blink: { earlyMs: 300, lateMs: 1300 }, smile: { earlyMs: 400, lateMs: 1500 } });
    assert.equal(j.hit('blink', 600), null, 'too early');
    assert.ok(j.hit('blink', 1650));
    assert.equal(j.hit('blink', 1700), null, 'already hit');
    assert.equal(j.hit('smile', 4100), null, 'wrong kind');
    j.voidBetween(3500, 4500);
    assert.deepEqual(j.summary('blink'), { total: 1, hit: 1 });
    assert.ok(j.hit('smile', 8000));
});

test('edge detector: rising edges with refractory time', () => {
    const e = new EdgeDetector({ refractoryMs: 250 });
    const seq = [[0, false], [33, true], [66, true], [99, false], [132, true], [400, false], [433, true]];
    const edges = seq.filter(([t, d]) => e.update(t, d)).map(([t]) => t);
    assert.deepEqual(edges, [33, 433]);
});

test('smile detector: held smile counts once, needs relax to re-arm', () => {
    const s = new SmileDetector();
    const fires = [];
    const feed = (from, to, v) => { for (let t = from; t < to; t += 33) if (s.update(t, v)) fires.push(t); };
    feed(0, 2000, 10);      // resting
    feed(2000, 5000, 90);   // smile and hold
    feed(5000, 6000, 60);   // still fairly happy: no re-arm
    feed(6000, 7000, 90);
    assert.equal(fires.length, 1);
    feed(7000, 8000, 10);   // relax
    feed(8000, 9000, 90);   // smile again
    assert.equal(fires.length, 2);
});

test('smile detector: always-happy resting face does not fire constantly', () => {
    const s = new SmileDetector();
    let n = 0;
    for (let t = 0; t < 20000; t += 33) if (s.update(t, 70)) n++;
    assert.ok(n <= 1, `fired ${n} times`);
});

test('lane quality bar', () => {
    const good = laneQuality([0, 1, 2, 3, 4, 5].map((i) => ({ cue: i * 3000, detectedAt: i * 3000 + 600 })));
    assert.equal(good.pass, true);
    assert.equal(good.medianDelayMs, 600);
    const bad = laneQuality([0, 1, 2, 3, 4, 5].map((i) => ({ cue: i * 3000, detectedAt: i < 3 ? i * 3000 + 600 : NaN })));
    assert.equal(bad.pass, false);
});

test('lane quality bar: real playtest delays (ms, null = not seen)', () => {
    const q = (delays) => laneQuality(delays.map((d, i) => ({ cue: i * 4000, detectedAt: d === null ? NaN : i * 4000 + d })));
    // Blink, first try: a 2409 ms delay is outside the window -> 4/6, below the bar.
    assert.equal(q([2409, 781, null, 885, 616, 636]).pass, false);
    // Blink, second try: 5/6, median 567 ms -> passes.
    const b2 = q([567, 475, 671, 675, null, 507]);
    assert.equal(b2.pass, true);
    assert.equal(b2.medianDelayMs, 567);
    // Smile, first try 1/6 fails; second try 5/6 (median 1118 ms) passes.
    assert.equal(q([817, null, null, null, null, null]).pass, false);
    const s2 = q([1210, 710, 1186, 1118, 618, null]);
    assert.equal(s2.pass, true);
    assert.equal(s2.medianDelayMs, 1118);
});

// ------------------------------------------------------------ watchdog
test('watchdog: stall and restart thresholds', () => {
    const w = new Watchdog({ stallMs: 2000, restartMs: 8000 });
    assert.equal(w.check(1000).stalled, false, 'no data yet is not a stall');
    w.feed(1000);
    assert.equal(w.check(2500).stalled, false);
    assert.equal(w.check(3100).stalled, true);
    assert.equal(w.check(3100).restart, false);
    assert.equal(w.check(9100).restart, true);
    w.feed(9200);
    assert.equal(w.check(9300).stalled, false);
});

test('light check thresholds match the spike (17 fps in dim light fails)', () => {
    assert.equal(assessLight(30).level, 'good');
    assert.equal(assessLight(25).level, 'dim');
    assert.equal(assessLight(25).ok, true);
    assert.equal(assessLight(16.7).ok, false);
    assert.equal(assessLight(NaN).ok, false);
});

test('pause reasons and priorities', () => {
    assert.equal(pauseReason({}), null);
    assert.equal(pauseReason({ validation: 'CameraTuning', validationSinceMs: 5000 }), null);
    assert.equal(pauseReason({ validation: 'NoFaceFound', validationSinceMs: 200 }), null, 'brief blips ignored');
    assert.equal(pauseReason({ validation: 'NoFaceFound', validationSinceMs: 1500 }).code, 'validation');
    assert.equal(pauseReason({ stalled: true, validation: 'NoFaceFound', validationSinceMs: 5000 }).code, 'stalled');
    assert.equal(pauseReason({ sdkError: 'x', stalled: true }).code, 'sdk-error');
    assert.equal(pauseReason({ talking: true }), null, 'talking ignored unless enabled');
    assert.equal(pauseReason({ talking: true, pauseOnTalk: true }).code, 'talking');
});

// ------------------------------------------------------------ settings
test('settings: normalize cleans bad input', () => {
    assert.deepEqual(normalize(null), { ...DEFAULTS });
    const s = normalize({ breathSec: 99, difficulty: 'hard', textScale: 3, volume: -1, blinkLane: 'yes' });
    assert.equal(s.breathSec, 6);
    assert.equal(s.difficulty, 'standard');
    assert.equal(s.textScale, 1.25);
    assert.equal(s.volume, 0);
    assert.equal(s.blinkLane, true);
    assert.equal(normalize({ breathSec: 3.3 }).breathSec, 3.5);
});

test('settings: seated mode is slower and more forgiving', () => {
    const std = effective({ breathSec: 3 });
    const seated = effective({ breathSec: 3, mode: 'seated', difficulty: 'precise' });
    assert.equal(std.breathMs, 3000);
    assert.equal(seated.breathMs, 4000);
    assert.equal(seated.difficulty, 'relaxed');
    assert.ok(seated.graceMs > std.graceMs);
    assert.ok(seated.deadband < std.deadband);
});

// ------------------------------------------------------------ charts
test('charts: every song parses and builds', () => {
    for (const song of SONGS) {
        const c = buildChart(song, effective({}));
        assert.ok(c.notes.length >= 6, song.id);
        for (let i = 1; i < c.notes.length; i++) assert.ok(c.notes[i].start >= c.notes[i - 1].end, 'no overlap');
        assert.ok(c.durationMs > c.notes.at(-1).end);
    }
});

test('charts: lanes switch accents on and off; tempo scales bars', () => {
    const tide = SONGS.find((s) => s.id === 'tide');
    const on = buildChart(tide, effective({ blinkLane: true, smileLane: true }));
    const off = buildChart(tide, effective({ blinkLane: false, smileLane: false }));
    assert.ok(on.accents.some((a) => a.kind === 'blink'));
    assert.ok(on.accents.some((a) => a.kind === 'smile'));
    assert.equal(off.accents.length, 0);
    const slow = buildChart(tide, effective({ breathSec: 5 }));
    assert.equal(slow.notes[0].end - slow.notes[0].start, 5000);
    assert.equal(noteAt(slow, slow.notes[1].start + 10), 1);
    assert.equal(nextNote(slow, slow.notes[1].start + 10).index, 2);
    assert.throws(() => parseToken('X'));
});
