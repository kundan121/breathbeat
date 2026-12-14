// Player settings and the game parameters derived from them. Pure logic.

'use strict';

const DEFAULTS = Object.freeze({
    breathSec: 3.5,          // length of one in or out bar (tempo)
    difficulty: 'standard',  // relaxed | standard | precise
    mode: 'standard',        // standard | seated (seated / low-mobility)
    blinkLane: true,         // blink accents (bonus only)
    smileLane: false,        // smile accents (off until it passes the lane bar)
    pauseOnTalk: false,
    textScale: 1.25,         // 1, 1.25, 1.5, 1.75
    showCamera: false,       // false = landmark mask only
    reducedMotion: false,
    spokenCues: false,       // "breathe in" / "breathe out" read aloud (OS voice, local)
    volume: 0.7,
    blinkDelayMs: 500,       // centre of the blink window after the accent
});

const clamp = (x, lo, hi) => Math.min(hi, Math.max(lo, x));
const pick = (v, allowed, dflt) => (allowed.includes(v) ? v : dflt);
const bool = (v, dflt) => (typeof v === 'boolean' ? v : dflt);
const num = (v, dflt) => (Number.isFinite(Number(v)) && v !== null && v !== '' ? Number(v) : dflt);

/** Clean up untrusted settings (e.g. from localStorage). Always returns a full object. */
function normalize(input) {
    const s = input && typeof input === 'object' ? input : {};
    const d = DEFAULTS;
    return {
        breathSec: Math.round(clamp(num(s.breathSec, d.breathSec), 3, 6) * 2) / 2,
        difficulty: pick(s.difficulty, ['relaxed', 'standard', 'precise'], d.difficulty),
        mode: pick(s.mode, ['standard', 'seated'], d.mode),
        blinkLane: bool(s.blinkLane, d.blinkLane),
        smileLane: bool(s.smileLane, d.smileLane),
        pauseOnTalk: bool(s.pauseOnTalk, d.pauseOnTalk),
        textScale: pick(Number(s.textScale), [1, 1.25, 1.5, 1.75], d.textScale),
        showCamera: bool(s.showCamera, d.showCamera),
        reducedMotion: bool(s.reducedMotion, d.reducedMotion),
        spokenCues: bool(s.spokenCues, d.spokenCues),
        volume: clamp(num(s.volume, d.volume), 0, 1),
        blinkDelayMs: clamp(num(s.blinkDelayMs, d.blinkDelayMs), 0, 1200),
    };
}

/**
 * Seated / low-mobility mode: for players who breathe shallowly or can't
 * sit up straight. Smaller movements count, longer lead-in grace, slower
 * minimum tempo and the most forgiving grades. Accents stay as chosen.
 */
function effective(settings) {
    const s = normalize(settings);
    const seated = s.mode === 'seated';
    const breathSec = seated ? Math.max(s.breathSec, 4) : s.breathSec;
    const difficulty = seated ? 'relaxed' : s.difficulty;
    const graceMs = { relaxed: 1300, standard: 1000, precise: 700 }[difficulty] + (seated ? 300 : 0);
    return {
        breathMs: breathSec * 1000,
        difficulty,
        graceMs,
        tailMs: 400,
        deadband: seated ? 0.1 : difficulty === 'precise' ? 0.3 : 0.2,
        lanes: { blink: s.blinkLane, smile: s.smileLane },
        // Spike: blink detected ~650 ms after the beat with a wide spread.
        // Window is wide on purpose; accents are bonus-only.
        accentWindows: {
            blink: { earlyMs: Math.max(0, 800 - s.blinkDelayMs), lateMs: s.blinkDelayMs + 800 },
            smile: { earlyMs: 400, lateMs: 1500 },
        },
    };
}

module.exports = { DEFAULTS, normalize, effective };
