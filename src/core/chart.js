// Songs and charts. All music is generated in the app (Web Audio), so there
// is nothing to license. Pure logic, unit-tested in Docker.
//
// Pattern tokens (space separated):
//   I      breathe-in bar        O      breathe-out bar
//   r      half-bar rest (not judged)
//   suffix !b = blink accent in the middle of the bar
//   suffix !s = smile accent at the end of the bar

'use strict';

const SONGS = [
    {
        id: 'warmup',
        title: 'First Breath',
        blurb: 'Warm-up. Three slow breaths, no accents.',
        rootHz: 220.0,  // A3
        chords: [[0, 7, 12, 16], [5, 9, 12, 17], [7, 11, 14, 19], [0, 4, 7, 12]],
        pattern: 'I O I O I O',
    },
    {
        id: 'tide',
        title: 'Slow Tide',
        blurb: 'Gentle. Eight breaths with a few blink accents.',
        rootHz: 196.0,  // G3
        chords: [[0, 4, 7, 11], [9, 12, 16, 19], [5, 9, 12, 16], [7, 11, 14, 17]],
        pattern: 'I O I O!b r I O I O!b r I O!s I O!b r I O!s',
    },
    {
        id: 'nightbus',
        title: 'Night Bus',
        blurb: 'Longer. Ten breaths, more accents, short rests.',
        rootHz: 174.6,  // F3
        chords: [[0, 3, 7, 10], [5, 8, 12, 15], [10, 14, 17, 21], [3, 7, 10, 14]],
        pattern: 'I O!b I O r I!s O I O!b r I O!b I O!s r I O!b I O r I!s O!b',
    },
];

function parseToken(tok) {
    const m = /^([IOr])((?:![bs])*)$/.exec(tok);
    if (!m) throw new Error(`bad chart token: ${tok}`);
    return { kind: m[1], blink: m[2].includes('!b'), smile: m[2].includes('!s') };
}

/**
 * Build a playable chart.
 * eff: from settings.effective() -> { breathMs, lanes: { blink, smile } }.
 * Returns { notes: [{ start, end, dir, chord, index }], accents: [{ t, kind }],
 *           durationMs, leadInMs }. All times are song time in ms.
 */
function buildChart(song, eff, opts = {}) {
    const leadInMs = opts.leadInMs ?? 4000;
    const bar = eff.breathMs;
    const notes = [];
    const accents = [];
    let t = leadInMs;
    for (const tok of song.pattern.trim().split(/\s+/)) {
        const p = parseToken(tok);
        if (p.kind === 'r') { t += bar / 2; continue; }
        const note = {
            start: t,
            end: t + bar,
            dir: p.kind === 'I' ? 1 : -1,
            chord: song.chords[notes.length % song.chords.length],
            index: notes.length,
        };
        notes.push(note);
        if (p.blink && eff.lanes.blink) accents.push({ t: t + bar / 2, kind: 'blink' });
        if (p.smile && eff.lanes.smile) accents.push({ t: t + bar - 200, kind: 'smile' });
        t += bar;
    }
    return { songId: song.id, notes, accents, leadInMs, durationMs: t + 2000 };
}

// Index of the note playing at song time t, or -1.
function noteAt(chart, t) {
    for (const n of chart.notes) if (t >= n.start && t < n.end) return n.index;
    return -1;
}

// First note starting at or after t, or null.
function nextNote(chart, t) {
    for (const n of chart.notes) if (n.start >= t) return n;
    return null;
}

module.exports = { SONGS, parseToken, buildChart, noteAt, nextNote };
