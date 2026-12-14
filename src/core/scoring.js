// Scoring for Breathbeat. Pure logic, unit-tested in Docker.
//
// Breath notes are long bars (3-5 s) judged on DIRECTION with partial credit:
//   - The first `graceMs` of a note is a lead-in grace period. Correct
//     readings there count for you; wrong or unsure readings are ignored.
//     (The spike measured the trace turning about 0.2-0.8 s after the cue.)
//   - The window runs `tailMs` past the end of the note to allow for lag.
//   - score = share of readings in the right direction (0..1).
//   - Too few readings (signal dropped) = 'NoData': not counted at all,
//     so the player is never punished for a tracking problem.
// Accents (blink, smile) are bonus-only. Missing one never costs points.

'use strict';

const GRADE_TABLE = {
    relaxed: [['Perfect', 0.6], ['Great', 0.4], ['Good', 0.15]],
    standard: [['Perfect', 0.75], ['Great', 0.5], ['Good', 0.25]],
    precise: [['Perfect', 0.85], ['Great', 0.65], ['Good', 0.4]],
};
const GRADE_POINTS = { Perfect: 100, Great: 70, Good: 40, Miss: 0 };
const ACCENT_POINTS = 50;

function gradeFor(score, difficulty = 'standard') {
    const table = GRADE_TABLE[difficulty] || GRADE_TABLE.standard;
    for (const [name, min] of table) if (score >= min) return name;
    return 'Miss';
}

/**
 * Judge one breath note.
 * readings: [{ t, d }] in song time (ms), d = +1 in, -1 out, 0 unsure.
 * note:     { start, end, dir }.
 */
function judgeBreathNote(readings, note, opts = {}) {
    const graceMs = opts.graceMs ?? 1000;
    const tailMs = opts.tailMs ?? 400;
    const minReadings = opts.minReadings ?? 8;
    const difficulty = opts.difficulty ?? 'standard';
    const graceEnd = Math.min(note.start + graceMs, note.end);

    let n = 0; let right = 0; let wrong = 0; let total = 0;
    for (const r of readings) {
        if (r.t < note.start || r.t > note.end + tailMs) continue;
        total++;
        const ok = r.d === note.dir;
        if (r.t < graceEnd) {
            // Lead-in grace: only correct readings are counted.
            if (ok) { n++; right++; }
            continue;
        }
        n++;
        if (ok) right++;
        else if (r.d === -note.dir) wrong++;
    }
    if (total < minReadings || n === 0) {
        return { grade: 'NoData', score: null, points: 0, readings: total };
    }
    const score = right / n;
    const grade = gradeFor(score, difficulty);
    // Partial credit: points scale with the score inside each grade.
    const points = grade === 'Miss' ? Math.round(score * 20) : Math.round(GRADE_POINTS[grade] * (0.8 + 0.2 * score));
    return { grade, score, points, readings: total, wrongShare: wrong / n };
}

/**
 * Live accent judge. Accents: [{ t, kind }] in song time. Feed detected
 * events (song time) with hit(); each accent can be hit once, each event
 * can hit one accent. Window is [t - earlyMs, t + lateMs].
 */
class AccentJudge {
    constructor(accents, windows) {
        this.accents = accents.map((a, i) => ({ ...a, id: i, hit: false, hitAt: null }));
        this.windows = windows; // { blink: { earlyMs, lateMs }, smile: {...} }
    }
    hit(kind, t) {
        const w = this.windows[kind];
        if (!w) return null;
        let best = null;
        for (const a of this.accents) {
            if (a.kind !== kind || a.hit) continue;
            if (t < a.t - w.earlyMs || t > a.t + w.lateMs) continue;
            if (!best || Math.abs(t - a.t) < Math.abs(t - best.t)) best = a;
        }
        if (best) { best.hit = true; best.hitAt = t; }
        return best;
    }
    // Drop accents in a voided stretch (e.g. a pause) so they are not counted.
    voidBetween(t0, t1) {
        for (const a of this.accents) if (a.t >= t0 && a.t <= t1 && !a.hit) a.void = true;
    }
    summary(kind) {
        const list = this.accents.filter((a) => a.kind === kind && !a.void);
        return { total: list.length, hit: list.filter((a) => a.hit).length };
    }
}

/** Running score, combo and stars for one song. */
class ScoreKeeper {
    constructor() {
        this.score = 0;
        this.combo = 0;
        this.maxCombo = 0;
        this.counts = { Perfect: 0, Great: 0, Good: 0, Miss: 0, NoData: 0 };
        this.breathPoints = 0;
        this.judgedNotes = 0;
        this.accentHits = 0;
    }
    addNote(result) {
        this.counts[result.grade] = (this.counts[result.grade] || 0) + 1;
        if (result.grade === 'NoData') return 0; // neither helps nor hurts
        this.judgedNotes++;
        if (result.grade === 'Miss') {
            this.combo = 0;
        } else {
            this.combo++;
            this.maxCombo = Math.max(this.maxCombo, this.combo);
        }
        const bonus = result.grade === 'Miss' ? 0 : Math.min(this.combo - 1, 10) * 5;
        this.breathPoints += result.points;
        this.score += result.points + bonus;
        return result.points + bonus;
    }
    addAccent() {
        this.accentHits++;
        this.score += ACCENT_POINTS;
        return ACCENT_POINTS;
    }
    // Share of the best possible breath points (0..1) over judged notes.
    accuracy() {
        return this.judgedNotes ? this.breathPoints / (this.judgedNotes * GRADE_POINTS.Perfect) : NaN;
    }
    stars() {
        const a = this.accuracy();
        if (!Number.isFinite(a)) return 0;
        if (a >= 0.85) return 3;
        if (a >= 0.6) return 2;
        if (a >= 0.3) return 1;
        return 0;
    }
}

module.exports = { GRADE_TABLE, GRADE_POINTS, ACCENT_POINTS, gradeFor, judgeBreathNote, AccentJudge, ScoreKeeper };
