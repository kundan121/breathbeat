// Breathbeat game (renderer). Screen flow:
//   consent -> light check -> getting ready -> warm-up (calibration)
//   -> song select (hands-free) -> play -> results -> song select ...
// The camera starts only after consent. Nothing is recorded or saved.

'use strict';

const { LiveSource, SimSource, nowMs } = require('./source');
const { Music, say } = require('./audio');
const draw = require('./draw');
const { BreathTracker, SustainedInhale, calibrate } = require('../core/breath');
const { judgeBreathNote, AccentJudge, ScoreKeeper } = require('../core/scoring');
const { EdgeDetector, SmileDetector, laneQuality } = require('../core/face');
const { Watchdog, assessLight, pauseReason, VALIDATION_TEXT } = require('../core/watchdog');
const settingsCore = require('../core/settings');
const { SONGS, buildChart, noteAt } = require('../core/chart');

const Q = new URLSearchParams(location.search);
const SIM = Q.get('simulate') === '1';
const SELFTEST = SIM && Q.get('selftest') === '1';
const SAVE_CHECKS = Q.get('saveChecks') === '1';
const PRIVACY_URL = 'https://presagetech.com/legal/privacy-policy';

const $ = (id) => document.getElementById(id);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (msg) => console.info(msg);

// ------------------------------------------------------------- settings
const SETTINGS_KEY = 'breathbeat.settings';
function loadSettings() {
    try { return settingsCore.normalize(JSON.parse(localStorage.getItem(SETTINGS_KEY) || 'null')); } catch { return settingsCore.normalize(null); }
}
let settings = loadSettings();
function saveSettings() { if (!SELFTEST) localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }

const music = new Music();
function applyLook() {
    document.documentElement.style.setProperty('--scale', String(settings.textScale));
    document.body.classList.toggle('reduced-motion', settings.reducedMotion);
    music.setVolume(settings.volume);
    const video = $('video');
    const live = sig.source && sig.source.kind === 'live' && sig.source.stream;
    video.hidden = !(settings.showCamera && live);
    video.srcObject = settings.showCamera && live ? sig.source.stream : null;
    $('cam-label').textContent = settings.showCamera && live
        ? 'Face (live camera image, not recorded)'
        : 'Face (dots only; camera image off)';
}

// --------------------------------------------------------------- screens
let screen = null;
let screenEnteredAt = 0;
function show(id) {
    for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== `screen-${id}`;
    screen = id;
    screenEnteredAt = nowMs();
    const first = $(`screen-${id}`).querySelector('button.primary:not([hidden]), button:not([hidden])');
    if (first && id !== 'play') first.focus();
    const title = $(`screen-${id}`).querySelector('h1');
    if (title) announce(title.textContent);
    log(`screen: ${id}`);
}
function announce(text) {
    const el = $('announce');
    el.textContent = '';
    setTimeout(() => { el.textContent = text; }, 40);
}
function setCamBadge(on) {
    const el = $('cam-badge');
    el.className = on ? (SIM ? 'cam sim' : 'cam on') : 'cam off';
    el.textContent = on ? (SIM ? 'Camera off (simulated signal)' : 'Camera ON: live only, not recorded') : 'Camera off';
    $('btn-end').hidden = !on;
}

// ---------------------------------------------------------- signal state
const sig = {
    source: null,
    active: false,
    tracker: new BreathTracker(),
    raw: [],
    landmarks: null,
    blinkOn: false,
    happy: NaN,
    talking: false,
    validation: null,
    validationHint: '',
    validationSince: 0,
    status: 'Idle',
    sdkError: null,
    sdkErrorKind: null,
    restarting: false,
    watchdog: new Watchdog({ stallMs: 2000, restartMs: 8000 }),
    camFps: NaN,
    lastTrace: 0,
    blinkEdge: new EdgeDetector(),
    smile: new SmileDetector(),
    events: [], // { t, kind } face events for the accent check
    level: NaN,
};

function wireSource(src) {
    src.on('data', (t) => sig.watchdog.feed(t));
    src.on('trace', (t, v) => {
        sig.tracker.push(t, v);
        sig.lastTrace = nowMs();
        sig.raw.push({ t, v });
        while (sig.raw.length && sig.raw[0].t < t - 15000) sig.raw.shift();
        if (game && !game.paused && !game.done) game.readings.push({ t: t - game.offset, d: sig.tracker.directionAt(t) });
    });
    src.on('blink', (t, d) => {
        sig.blinkOn = d;
        if (sig.blinkEdge.update(t, d)) onFaceEvent('blink', t);
    });
    src.on('happy', (t, h) => {
        sig.happy = h;
        if (sig.smile.update(t, h)) onFaceEvent('smile', t);
    });
    src.on('talking', (_t, d) => { sig.talking = d; });
    src.on('landmarks', (pts) => { sig.landmarks = pts; });
    src.on('validation', (name, hint) => {
        if (name !== sig.validation) { sig.validationSince = nowMs(); log(`validation: ${name}`); }
        sig.validation = name;
        sig.validationHint = hint;
    });
    src.on('status', (name) => { sig.status = name; log(`status: ${name}`); });
    src.on('error', onSdkError);
}

const FATAL = {
    NoApiKey: 'No Presage API key was found. Set PRESAGE_API_KEY in the environment before starting Breathbeat (see the README).',
    AuthenticationFailed: 'Presage did not accept the API key. Check PRESAGE_API_KEY (see the README).',
    CreditExhausted: 'The Presage account has run out of scanning credit.',
    MetricNotAuthorized: 'This Presage API key is not allowed to use breathing or face metrics.',
    ConfigurationFailed: 'The camera or the SDK could not be configured.',
    InputUnavailable: 'The camera stopped or was unplugged.',
};

function onSdkError(e) {
    log(`sdk error ${e.code} ${e.name}: ${e.message} (retryable ${e.retryable})`);
    if (FATAL[e.name] || (!e.retryable && e.name !== 'SustainedLowFrameRate')) {
        endSession(FATAL[e.name] || `The tracker stopped: ${e.message}`, 'Tracking stopped');
        return;
    }
    if (e.name === 'SustainedLowFrameRate') {
        sig.sdkError = 'It got too dark for the camera, so tracking stopped. Add light in front of you; it restarts by itself.';
        sig.sdkErrorKind = 'dark';
    } else if (e.name === 'NetworkError') {
        sig.sdkError = 'No internet connection. The Presage SDK needs internet. Retrying…';
        sig.sdkErrorKind = 'retry';
        sig.retryAt = nowMs() + 5000;
    } else {
        sig.sdkError = 'The tracker hit a problem and is restarting…';
        sig.sdkErrorKind = 'retry';
        sig.retryAt = nowMs() + 3000;
    }
}

async function restartTracking(why) {
    if (sig.restarting || !sig.active) return;
    sig.restarting = true;
    log(`restarting tracker: ${why}`);
    sig.watchdog.reset();
    const ok = await sig.source.restartTracking();
    sig.restarting = false;
    if (ok) { sig.sdkError = null; sig.sdkErrorKind = null; }
    else sig.retryAt = nowMs() + 5000;
}

// Health loop: watchdog, recovery, pause decisions, status chips.
let healthTimer = null;
let darkGood = 0;
function healthTick() {
    if (!sig.active) return;
    const t = nowMs();
    const f = sig.source.camFps();
    if (Number.isFinite(f)) sig.camFps = f;
    const wd = sig.watchdog.check(t);
    if (wd.restart && !sig.restarting && !sig.sdkError) {
        sig.sdkError = 'The signal stopped. Restarting the tracker…';
        sig.sdkErrorKind = 'retry';
        sig.retryAt = t;
    }
    if (sig.sdkErrorKind === 'dark') {
        darkGood = sig.camFps >= 27 ? darkGood + 1 : 0;
        if (darkGood >= 4) { darkGood = 0; restartTracking('light is back'); }
    } else if (sig.sdkErrorKind === 'retry' && t >= (sig.retryAt || 0)) {
        restartTracking('retry');
    }
    sig.reason = pauseReason({
        sdkError: sig.sdkError,
        stalled: wd.stalled,
        validation: sig.validation,
        validationSinceMs: t - sig.validationSince,
        talking: sig.talking,
        pauseOnTalk: settings.pauseOnTalk,
    });
    if (game) gameHealth(sig.reason);
    $('chip-fps').textContent = Number.isFinite(sig.camFps) ? sig.camFps.toFixed(0) : '-';
    $('chip-track').textContent = sig.reason ? 'paused' : wd.sinceMs < 1000 ? 'OK' : '…';
}

// --------------------------------------------------------- session start
async function beginSession() {
    music.ensure(); // user gesture: allow audio
    sig.source = SIM ? new SimSource() : new LiveSource();
    wireSource(sig.source);
    show('light');
    try {
        try {
            await sig.source.openCamera();
        } catch (e) {
            // Playtest: the first open failed with AbortError (camera still
            // busy) and a manual retry worked. Retry once by ourselves.
            if (e.name !== 'AbortError' && e.name !== 'NotReadableError') throw e;
            log(`camera open failed: ${e.name}, retrying once`);
            await sleep(1500);
            await sig.source.openCamera();
        }
    } catch (e) {
        log(`camera open failed: ${e.name}`);
        sig.source = null;
        showMessage('The camera could not be opened', `${e.name === 'NotFoundError' ? 'No camera was found. Plug in a webcam and try again.' : e.name === 'NotAllowedError' ? 'Camera access was blocked. Check Windows Settings > Privacy > Camera.' : `Error: ${e.name}.`}`);
        return;
    }
    sig.active = true;
    setCamBadge(true);
    applyLook();
    clearInterval(healthTimer);
    healthTimer = setInterval(healthTick, 250);
    lightCheck();
}

let lightToken = 0;
async function lightCheck() {
    const token = ++lightToken;
    $('btn-light-retry').hidden = true;
    $('btn-light-anyway').hidden = true;
    $('light-fps').textContent = '…';
    $('light-msg').textContent = 'Measuring the camera speed. It drops in dim light.';
    const fps = await sig.source.measureFps(SIM ? 1000 : 4000);
    if (token !== lightToken || screen !== 'light') return;
    $('light-fps').textContent = Number.isFinite(fps) ? fps.toFixed(0) : '?';
    const v = assessLight(fps);
    log(`light check: ${Number.isFinite(fps) ? fps.toFixed(1) : '?'} fps (${v.level})`);
    if (v.level === 'good') {
        $('light-msg').textContent = 'Good light. Starting…';
        await sleep(1200);
    } else if (v.level === 'dim') {
        $('light-msg').textContent = 'A little dim, but it should work. More light on your face will help.';
        await sleep(2500);
    } else {
        $('light-msg').textContent = Number.isFinite(fps)
            ? `Too dark: the camera only manages ${fps.toFixed(0)} frames per second, and tracking needs 25 or more. Turn on a light in front of you, or open the curtains. Checking again in 5 seconds…`
            : 'The camera speed could not be measured. Checking again in 5 seconds…';
        $('btn-light-retry').hidden = false;
        $('btn-light-anyway').hidden = false;
        announce($('light-msg').textContent);
        await sleep(5000);
        if (token === lightToken && screen === 'light') lightCheck();
        return;
    }
    if (token === lightToken && screen === 'light') startTracking();
}

async function startTracking() {
    lightToken++;
    show('ready');
    $('ready-msg').textContent = 'Starting the tracker. The first start takes about 10 seconds…';
    const ok = await sig.source.startTracking();
    if (!ok || !sig.active) return;
    // Wait for a steady signal: running, trace arriving, no positioning problem, for 2 s.
    let steadySince = null;
    while (sig.active && screen === 'ready') {
        const t = nowMs();
        const traceOk = t - sig.lastTrace < 1000;
        const posOk = sig.validation === 'Ok' || sig.validation === 'CameraTuning';
        if (sig.status === 'Running' && traceOk && posOk && !sig.sdkError) {
            steadySince = steadySince || t;
            $('ready-msg').textContent = 'Signal found. Hold still…';
            if (t - steadySince >= 2000) { startCalibration(); return; }
        } else {
            steadySince = null;
            $('ready-msg').textContent = sig.sdkError
                || (sig.validation && !posOk ? VALIDATION_TEXT[sig.validation] || sig.validationHint || sig.validation : 'Looking for your breathing…');
        }
        await sleep(250);
    }
}

// ---------------------------------------------------------- calibration
let calib = null;
async function startCalibration() {
    show('calib');
    const phaseMs = Math.max(4000, settingsCore.effective(settings).breathMs);
    const t0 = nowMs() + 2500;
    const phases = [1, -1, 1, -1].map((dir, i) => ({ start: t0 + i * phaseMs, end: t0 + (i + 1) * phaseMs, dir }));
    calib = { phases, phaseMs, t0, aborted: false, lastPhase: -1, attempt: (calib ? calib.attempt : 0) + 1 };
    $('calib-msg').textContent = calib.attempt > 1 ? 'Let\'s try that again.' : '';
    if (SIM) sig.source.cue(phases);
    const endAt = phases.at(-1).end + 900;
    while (nowMs() < endAt) {
        if (!sig.active || screen !== 'calib') return;
        if (sig.reason && nowMs() > t0) {
            // Tracking problem mid-warm-up: wait until it clears, then restart.
            calib.aborted = true;
            $('calib-word').textContent = 'Paused';
            $('calib-msg').textContent = sig.reason.text;
            while (sig.active && sig.reason) await sleep(250);
            await sleep(1500);
            if (sig.active && screen === 'calib') startCalibration();
            return;
        }
        await sleep(100);
    }
    const samples = sig.raw.filter((p) => p.t >= t0 - 500 && p.t <= endAt);
    const res = calibrate(samples, phases);
    log(`calibration: ok ${res.ok}, polarity ${res.polarity}, accuracy ${res.accuracy}, judged ${res.judged}, reason ${res.reason}`);
    if (res.ok) {
        sig.tracker.setCalibration(res);
        $('calib-word').textContent = 'Calibrated ✓';
        $('calib-msg').textContent = `Got it. Your breathing matched the circle in ${Math.round(res.accuracy * 100)}% of the warm-up.`;
        music.sfx('select');
        calib.done = true;
        await sleep(2500);
        if (sig.active && screen === 'calib') showSelect();
    } else {
        $('calib-word').textContent = 'Once more';
        $('calib-msg').textContent = {
            'no-signal': 'I couldn\'t read your breathing. Check that your shoulders and upper chest are in view.',
            flat: 'Your breaths were too small to read. Try slower, deeper breaths, or turn on Seated mode in Settings.',
            unclear: 'That wasn\'t quite clear. Breathe in only while the circle grows, and out while it shrinks.',
        }[res.reason] || 'Let\'s try again.';
        announce($('calib-msg').textContent);
        await sleep(4000);
        if (sig.active && screen === 'calib') startCalibration();
    }
}

function drawCalib() {
    if (!calib) return;
    const t = nowMs();
    const circle = $('calib-circle');
    const i = calib.phases.findIndex((p) => t >= p.start && t < p.end);
    if (calib.done || calib.aborted) return;
    if (i < 0) {
        if (t < calib.t0) $('calib-word').textContent = 'Get ready';
        return;
    }
    const p = calib.phases[i];
    const f = (t - p.start) / (p.end - p.start);
    const grow = p.dir > 0 ? f : 1 - f;
    circle.style.transform = `scale(${settings.reducedMotion ? 1 + Math.round(grow * 4) * 0.4 : 1 + grow * 1.6})`;
    circle.style.borderColor = p.dir > 0 ? 'var(--in)' : 'var(--out)';
    if (i !== calib.lastPhase) {
        calib.lastPhase = i;
        $('calib-word').textContent = p.dir > 0 ? 'Breathe in…' : 'Breathe out…';
        music.sfx(p.dir > 0 ? 'calib-in' : 'calib-out');
        say(p.dir > 0 ? 'in' : 'out', settings.spokenCues);
    }
}

// ---------------------------------------------------------- song select
const sel = { items: [], active: 0, lastMove: 0, inhale: new SustainedInhale({ holdMs: 2500 }), nextSong: 0 };
function showSelect() {
    sel.items = [
        ...SONGS.map((s) => ({ id: s.id, title: s.title, blurb: s.blurb, song: s })),
        { id: 'check', title: 'Accent check', blurb: 'About 1 minute: see how well blinks and smiles register for you.' },
        { id: 'recal', title: 'Warm up again', blurb: 'Redo the breathing warm-up.' },
        { id: 'settings', title: 'Settings', blurb: 'For a helper: tempo, difficulty, seated mode, text size.' },
        { id: 'end', title: 'End session', blurb: 'Turn the camera off.' },
    ];
    sel.active = sel.nextSong % SONGS.length;
    sel.lastMove = nowMs();
    sel.inhale.reset();
    const list = $('song-list');
    list.innerHTML = '';
    sel.items.forEach((it, i) => {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.tabIndex = -1;
        const t = document.createElement('span'); t.className = 't'; t.textContent = it.title;
        const b = document.createElement('span'); b.className = 'b'; b.textContent = it.blurb;
        li.append(t, b);
        li.addEventListener('click', () => choose(i));
        list.append(li);
    });
    show('select');
    renderSelect();
}
function renderSelect() {
    [...$('song-list').children].forEach((li, i) => {
        li.classList.toggle('active', i === sel.active);
        li.setAttribute('aria-selected', String(i === sel.active));
    });
    announce(sel.items[sel.active].title);
}
function tickSelect() {
    const t = nowMs();
    const scanMs = settings.mode === 'seated' ? 5000 : 4000;
    const dir = t - sig.lastTrace < 1000 ? sig.tracker.directionAt() : 0;
    const r = sel.inhale.update(t, dir);
    $('inhale-fill').style.width = `${Math.round(r.progress * 100)}%`;
    if (r.fired) { choose(sel.active); return; }
    if (r.progress < 0.15 && t - sel.lastMove >= scanMs) {
        sel.active = (sel.active + 1) % sel.items.length;
        sel.lastMove = t;
        renderSelect();
    }
    const autoIn = Math.ceil((30000 - (t - screenEnteredAt)) / 1000);
    const def = SONGS[sel.nextSong % SONGS.length];
    $('select-msg').textContent = autoIn <= 10 ? `"${def.title}" starts by itself in ${autoIn} s.` : '';
    if (autoIn <= 0) choose(sel.items.findIndex((x) => x.id === def.id));
}
function choose(i) {
    if (screen !== 'select') return;
    const it = sel.items[i];
    log(`chosen: ${it.id}`);
    music.sfx('select');
    say(it.title, settings.spokenCues);
    if (it.song) startSong(it.song);
    else if (it.id === 'check') runAccentCheck();
    else if (it.id === 'recal') { calib = null; startCalibration(); }
    else if (it.id === 'settings') openSettings('select');
    else if (it.id === 'end') endSession('The camera is off. Nothing was recorded or saved.', 'Session ended');
}

// ------------------------------------------------------------------ play
let game = null;
function startSong(song) {
    const eff = settingsCore.effective(settings);
    sig.tracker.deadband = eff.deadband;
    const chart = buildChart(song, eff);
    game = {
        song, eff, chart,
        offset: nowMs(),
        readings: [],
        results: new Map(),
        keeper: new ScoreKeeper(),
        accents: new AccentJudge(chart.accents, eff.accentWindows),
        paused: false,
        pausePos: 0,
        healthySince: null,
        countdownTarget: chart.notes[0].start,
        lastNote: -1,
        judgeUntil: 0,
        flash: 0,
        done: false,
    };
    $('hud-song').textContent = song.title;
    $('hud-score').textContent = '0';
    $('hud-combo').textContent = '0';
    $('judge').textContent = '';
    $('pause').hidden = true;
    music.startSong(song, chart);
    simCue();
    show('play');
}
function simCue() {
    if (!SIM || !game) return;
    sig.source.cue(
        game.chart.notes.map((n) => ({ start: n.start + game.offset, end: n.end + game.offset, dir: n.dir })),
        game.accents.accents.map((a) => ({ t: a.t + game.offset, kind: a.kind })),
    );
}
const songPos = () => (game.paused ? game.pausePos : nowMs() - game.offset);

function judgeNote(n) {
    const g = game;
    const res = judgeBreathNote(g.readings, n, { graceMs: g.eff.graceMs, tailMs: g.eff.tailMs, difficulty: g.eff.difficulty });
    g.results.set(n.index, res);
    g.keeper.addNote(res);
    log(`note ${n.index} ${n.dir > 0 ? 'in' : 'out'}: ${res.grade} ${res.score === null ? '' : res.score.toFixed(2)} (${res.readings} readings)`);
    if (res.grade !== 'NoData') {
        showJudge(res.grade === 'Miss' ? '✗ Miss' : `${draw.GRADE_STYLE[res.grade].mark} ${res.grade}`, draw.GRADE_STYLE[res.grade].color);
        music.sfx(res.grade.toLowerCase());
    }
}

// Game logic. Runs on a timer (not requestAnimationFrame), so judging and
// timing keep going even if the window is covered and drawing is throttled.
function logicPlay() {
    const g = game;
    if (g.paused || g.done) return;
    const pos = songPos();
    music.update(pos);
    for (const n of g.chart.notes) {
        if (n.void || g.results.has(n.index) || pos < n.end + g.eff.tailMs) continue;
        judgeNote(n);
    }
    cueAccents(g, pos);
    if (pos > g.chart.durationMs) finishSong();
}

// Accent cues during a song, the same as in the Accent check: a soft
// "get ready" tick about 0.5 s before, then the word and a chime on the beat.
// Playtest: with only the lane marker, 1 of 8 blink accents was caught in
// play, against 5 of 6 in the Accent check, which has these cues.
function cueAccents(g, pos) {
    for (const a of g.accents.accents) {
        if (a.void || a.cued === 2) continue;
        const lead = a.t - pos;
        if (lead > 600) break;
        if (!a.cued && lead > 0) {
            a.cued = 1;
            music.tick(music.ensure().currentTime + Math.max(0, (lead - 500) / 1000), 0.8);
        }
        if (lead <= 0) {
            a.cued = 2;
            if (-lead < 300) {
                music.sfx('select');
                showJudge(a.kind === 'blink' ? '◉ BLINK' : '☺ SMILE', a.kind === 'blink' ? '#fff' : '#ffe066');
            }
        }
    }
}

function tickPlay() {
    const g = game;
    const pos = songPos();
    const idx = noteAt(g.chart, pos);
    const note = idx >= 0 ? g.chart.notes[idx] : null;
    if (idx !== g.lastNote) {
        g.lastNote = idx;
        if (note && !g.paused) say(note.dir > 0 ? 'in' : 'out', settings.spokenCues);
    }
    const cue = $('cue-word');
    if (note) {
        cue.textContent = note.dir > 0 ? 'BREATHE IN ▲' : 'BREATHE OUT ▼';
        cue.className = `cue-word ${note.dir > 0 ? 'in' : 'out'}`;
        $('cue-fill').style.width = `${Math.round(((pos - note.start) / (note.end - note.start)) * 100)}%`;
    } else {
        cue.textContent = pos < g.chart.notes[0].start ? 'Get ready' : pos > g.chart.notes.at(-1).end ? 'Well done' : 'Rest';
        cue.className = 'cue-word';
        $('cue-fill').style.width = '0%';
    }
    const dir = nowMs() - sig.lastTrace < 1000 ? sig.tracker.directionAt() : 0;
    const lvl = sig.tracker.levelAt();
    if (Number.isFinite(lvl)) sig.level = Number.isFinite(sig.level) ? sig.level + (lvl - sig.level) * 0.25 : lvl;
    music.setShimmer(note && !g.paused && dir === note.dir ? 1 : 0);
    g.flash = Math.max(0, g.flash - 0.05);
    const cd = g.countdownTarget - pos;
    draw.drawLane($('lane'), {
        pos, chart: g.chart, results: g.results, level: sig.level, dir, currentDir: note ? note.dir : 0,
        accents: g.accents.accents, countdown: cd > 0 && cd <= 3000 ? Math.ceil(cd / 1000) : 0,
        reducedMotion: settings.reducedMotion, accentFlash: g.flash,
    });
    $('hud-score').textContent = String(g.keeper.score);
    $('hud-combo').textContent = String(g.keeper.combo);
}

let judgeTimer = null;
function showJudge(text, color) {
    const el = $('judge');
    el.textContent = text;
    el.style.color = color || '#fff';
    clearTimeout(judgeTimer);
    judgeTimer = setTimeout(() => { el.textContent = ''; }, 1100);
}

function onFaceEvent(kind, t) {
    sig.events.push({ t, kind });
    while (sig.events.length > 200) sig.events.shift();
    if (kind === 'blink') { $('chip-blink').textContent = '●'; setTimeout(() => { $('chip-blink').textContent = '○'; }, 300); }
    if (!game || game.paused || game.done || screen !== 'play') return;
    const a = game.accents.hit(kind, t - game.offset);
    if (a) {
        game.keeper.addAccent();
        game.flash = 1;
        music.sfx('accent');
        showJudge(kind === 'blink' ? '◉ Blink +50' : '☺ Smile +50', kind === 'blink' ? '#fff' : '#ffe066');
        log(`accent hit: ${kind} at ${Math.round(t - game.offset - a.t)} ms`);
    }
}

function gameHealth(reason) {
    const g = game;
    if (!g || g.done || screen !== 'play') return;
    if (reason) {
        g.healthySince = null;
        if (!g.paused) {
            const pos = nowMs() - g.offset;
            g.paused = true;
            g.pausePos = pos;
            // Notes that already finished are judged now; a note still in
            // progress is voided: a tracking problem never costs points.
            let voidFrom = pos;
            for (const n of g.chart.notes) {
                if (g.results.has(n.index) || n.start > pos) continue;
                if (n.end <= pos) judgeNote(n);
                else { n.void = true; voidFrom = Math.min(voidFrom, n.start); }
            }
            g.accents.voidBetween(voidFrom, pos + 500);
            music.stopSong();
            music.setShimmer(0);
            log(`paused: ${reason.code}`);
        }
        $('pause-msg').textContent = reason.text;
        if ($('pause').hidden) { $('pause').hidden = false; announce(`Paused. ${reason.text}`); }
        return;
    }
    if (g.paused) {
        g.healthySince = g.healthySince || nowMs();
        if (nowMs() - g.healthySince >= 1500) resumeSong();
    }
}

function resumeSong() {
    const g = game;
    const next = g.chart.notes.find((n) => !n.void && !g.results.has(n.index) && n.start >= g.pausePos);
    const resumePos = next ? Math.max(0, next.start - 3000) : g.pausePos;
    g.offset = nowMs() - resumePos;
    g.readings = [];
    g.paused = false;
    g.countdownTarget = next ? next.start : 0;
    $('pause').hidden = true;
    music.startSong(g.song, g.chart);
    for (const n of g.chart.notes) if (n.start < resumePos) music.scheduled.add(n.index);
    for (const k of [1, 2, 3]) music.scheduled.add(`c${k}`);
    simCue();
    announce('Tracking is back. Carry on.');
    log('resumed');
}

let resultsTimer = null;
function finishSong() {
    const g = game;
    g.done = true;
    music.stopSong();
    const k = g.keeper;
    const stars = k.stars();
    $('res-stars').textContent = '★'.repeat(stars) + '☆'.repeat(3 - stars);
    $('res-stars').setAttribute('aria-label', `${stars} of 3 stars`);
    $('res-score').textContent = String(k.score);
    $('res-perfect').textContent = k.counts.Perfect;
    $('res-great').textContent = k.counts.Great;
    $('res-good').textContent = k.counts.Good;
    $('res-miss').textContent = k.counts.Miss;
    $('res-combo').textContent = k.maxCombo;
    const b = g.accents.summary('blink'); const s = g.accents.summary('smile');
    const parts = [];
    if (b.total) parts.push(`blink ${b.hit}/${b.total}`);
    if (s.total) parts.push(`smile ${s.hit}/${s.total}`);
    $('res-accents').textContent = parts.join(', ') || 'off';
    const unscored = k.counts.NoData + g.chart.notes.filter((n) => n.void).length;
    $('res-note').textContent = k.judgedNotes === 0
        ? 'Tracking was paused for the whole song, so nothing was scored.'
        : unscored ? `${unscored} note${unscored > 1 ? 's weren\'t' : ' wasn\'t'} scored because tracking paused. That never counts against you.` : '';
    log(`song done: ${g.song.id} score ${k.score} stars ${stars} ${JSON.stringify(k.counts)} accents ${JSON.stringify({ b, s })}`);
    lastResult = { song: g.song.id, score: k.score, stars, counts: k.counts, maxCombo: k.maxCombo, accents: { blink: b, smile: s } };
    sel.nextSong = (SONGS.indexOf(g.song) + 1) % SONGS.length;
    game = null;
    show('results');
    let left = 20;
    $('res-next').textContent = `Back to the song list in ${left} s.`;
    clearInterval(resultsTimer);
    resultsTimer = setInterval(() => {
        left--;
        if (screen !== 'results') { clearInterval(resultsTimer); return; }
        $('res-next').textContent = `Back to the song list in ${left} s.`;
        if (left <= 0) { clearInterval(resultsTimer); showSelect(); }
    }, 1000);
}
let lastResult = null;

// ---------------------------------------------------------- accent check
// Measures the blink and smile lanes with the same bar (laneQuality):
// 6 cues each, hit if detected within -300..+1300 ms. Numbers only.
async function runAccentCheck() {
    show('check');
    const out = $('check-out');
    out.textContent = '';
    const results = {};
    for (const [kind, n, gap, word, lead] of [['blink', 6, 3500, 'BLINK', 'Blink once, clearly, each time you see BLINK.'], ['smile', 6, 4500, 'SMILE', 'Smile when you see SMILE, then relax your face straight away.']]) {
        $('check-lead').textContent = lead;
        $('check-word').textContent = 'Get ready';
        await sleep(2500);
        const t0 = nowMs() + 1500;
        const cues = Array.from({ length: n }, (_, i) => t0 + i * gap);
        if (SIM) sig.source.cue([], cues.map((t) => ({ t, kind })));
        for (const c of cues) {
            while (nowMs() < c - 900) { if (screen !== 'check' || !sig.active) return; await sleep(30); }
            $('check-word').textContent = '3 · 2 · 1';
            music.tick(music.ensure().currentTime + 0.4, 0.8);
            while (nowMs() < c) await sleep(10);
            $('check-word').textContent = word;
            music.sfx('select');
            await sleep(900);
            $('check-word').textContent = kind === 'smile' ? 'relax' : '·';
        }
        await sleep(2600);
        const trials = cues.map((cue) => {
            const ev = sig.events.find((e) => e.kind === kind && e.t >= cue - 300 && e.t <= cue + 2500);
            return { cue, detectedAt: ev ? ev.t : NaN };
        });
        const q = laneQuality(trials);
        results[kind] = { ...q, delaysMs: trials.map((x) => Math.round(x.detectedAt - x.cue)) };
        out.textContent += `${word.toLowerCase()}: caught ${q.hits}/${q.n} in the window, median delay ${Number.isFinite(q.medianDelayMs) ? Math.round(q.medianDelayMs) + ' ms' : '-'}: ${q.pass ? 'PASS' : 'below the bar'}\n`;
        log(`accent check ${kind}: ${JSON.stringify(results[kind])}`);
    }
    if (results.blink.pass && Number.isFinite(results.blink.medianDelayMs)) {
        settings.blinkDelayMs = Math.round(Math.min(1200, Math.max(0, results.blink.medianDelayMs)));
        saveSettings();
        out.textContent += `Blink window centred on your timing (${settings.blinkDelayMs} ms).\n`;
    }
    out.textContent += results.smile.pass
        ? 'Smiles register well for you. A helper can turn on Smile accents in Settings.\n'
        : 'Smiles didn\'t register reliably, so Smile accents stay off.\n';
    if (SAVE_CHECKS) await window.breathbeat.saveCheck('accent-check', { when: new Date().toISOString(), camFps: sig.camFps, results });
    $('check-word').textContent = 'Done';
    await sleep(8000);
    if (screen === 'check') showSelect();
}

// -------------------------------------------------------------- settings
let settingsReturn = 'consent';
function openSettings(from) {
    settingsReturn = from;
    const form = $('settings-form');
    for (const el of form.elements) {
        if (!el.name) continue;
        if (el.type === 'checkbox') el.checked = !!settings[el.name];
        else el.value = String(settings[el.name]);
    }
    show('settings');
}
function readSettingsForm() {
    const form = $('settings-form');
    const raw = { ...settings };
    for (const el of form.elements) {
        if (!el.name) continue;
        raw[el.name] = el.type === 'checkbox' ? el.checked : el.type === 'range' || el.tagName === 'SELECT' && /^[\d.]+$/.test(el.value) ? Number(el.value) : el.value;
    }
    settings = settingsCore.normalize(raw);
    saveSettings();
    applyLook();
}
function closeSettings() {
    if (settingsReturn === 'select' && sig.active) showSelect();
    else show('consent');
}

// ----------------------------------------------------------- end / quit
async function endSession(body, title = 'Session ended') {
    sig.active = false;
    lightToken++;
    clearInterval(healthTimer);
    clearInterval(resultsTimer);
    if (game) { music.stopSong(); game = null; }
    const src = sig.source;
    sig.source = null;
    if (src) await src.close();
    sig.raw = []; sig.tracker.clear(); sig.landmarks = null; sig.validation = null; sig.sdkError = null; sig.sdkErrorKind = null; sig.status = 'Idle';
    sig.watchdog.reset();
    calib = null;
    setCamBadge(false);
    applyLook();
    showMessage(title, body);
}
function showMessage(title, body) {
    $('msg-title').textContent = title;
    $('msg-body').textContent = body;
    show('message');
}

// ------------------------------------------------------------ main loop
function logicTick() {
    try {
        if (screen === 'calib') drawCalib();
        else if (screen === 'select') tickSelect();
        else if (screen === 'play' && game) logicPlay();
    } catch (e) {
        console.error(`logic: ${e && e.stack}`);
    }
}
setInterval(logicTick, 30);

function frame() {
    try {
        if (screen === 'ready') draw.drawMask($('ready-mask'), sig.landmarks, sig.blinkOn);
        else if (screen === 'play' && game) {
            tickPlay();
            draw.drawTrace($('trace'), sig.raw, Number.isFinite(sig.tracker.lastTime()) ? sig.tracker.lastTime() : nowMs(), { polarity: sig.tracker.polarity });
            if ($('video').hidden) draw.drawMask($('mask'), sig.landmarks, sig.blinkOn);
            $('chip-smile').textContent = Number.isFinite(sig.happy) ? `${Math.round(sig.happy)}%` : '-';
        }
    } catch (e) {
        console.error(`frame: ${e && e.stack}`);
    }
    requestAnimationFrame(frame);
}

// ------------------------------------------------------------- wiring
function wire() {
    $('btn-consent').addEventListener('click', beginSession);
    $('btn-settings-1').addEventListener('click', () => openSettings('consent'));
    $('btn-quit').addEventListener('click', () => window.breathbeat.quit());
    $('link-privacy').addEventListener('click', (e) => { e.preventDefault(); window.breathbeat.openPrivacy(); });
    $('btn-light-retry').addEventListener('click', lightCheck);
    $('btn-light-anyway').addEventListener('click', startTracking);
    $('btn-res-next').addEventListener('click', () => { clearInterval(resultsTimer); showSelect(); });
    $('btn-end').addEventListener('click', () => endSession('The camera is off. Nothing was recorded or saved.'));
    $('btn-settings-done').addEventListener('click', () => { readSettingsForm(); closeSettings(); });
    $('btn-settings-reset').addEventListener('click', () => {
        settings = settingsCore.normalize(null);
        if (!SELFTEST) localStorage.removeItem(SETTINGS_KEY);
        applyLook();
        openSettings(settingsReturn);
    });
    $('settings-form').addEventListener('change', readSettingsForm);
    $('btn-msg-again').addEventListener('click', () => show('consent'));
    $('btn-msg-quit').addEventListener('click', () => window.breathbeat.quit());
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            if (screen === 'settings') { readSettingsForm(); closeSettings(); } else if (sig.active) endSession('The camera is off. Nothing was recorded or saved.');
            return;
        }
        if (screen === 'select') {
            if (e.key === 'ArrowDown' || e.key === 'ArrowRight') { sel.active = (sel.active + 1) % sel.items.length; sel.lastMove = nowMs(); renderSelect(); e.preventDefault(); }
            if (e.key === 'ArrowUp' || e.key === 'ArrowLeft') { sel.active = (sel.active + sel.items.length - 1) % sel.items.length; sel.lastMove = nowMs(); renderSelect(); e.preventDefault(); }
            if (e.key === 'Enter' || e.key === ' ') { choose(sel.active); e.preventDefault(); }
        }
    });
    window.addEventListener('beforeunload', () => { if (sig.source) sig.source.close(); });
    window.addEventListener('unhandledrejection', (e) => console.error(`unhandled: ${e.reason && e.reason.stack ? e.reason.stack : e.reason}`));
    window.addEventListener('error', (e) => console.error(`error: ${e.error && e.error.stack ? e.error.stack : e.message}`));
}

// ------------------------------------------------------------- selftest
// Simulated signal only (no camera): walk every screen, take screenshots of
// the UI and save a short JSON summary. Used to check the build unattended.
async function selftest() {
    settings = settingsCore.normalize({ ...settings, breathSec: 3, blinkLane: true, smileLane: true, textScale: 1.25 });
    applyLook();
    const shot = async (name) => { try { const f = await window.breathbeat.screenshot(name); summary.shots.push(f ? name : `${name} (failed)`); } catch (e) { summary.shots.push(`${name} (error)`); } };
    const waitFor = async (id, ms = 60000) => { const t = nowMs(); while (screen !== id) { if (nowMs() - t > ms) throw new Error(`timeout waiting for ${id}`); await sleep(100); } };
    const summary = { when: new Date().toISOString(), steps: [], shots: [] };
    const step = (s) => { summary.steps.push({ s, ms: Math.round(performance.now()) }); log(`selftest: ${s}`); };
    try {
        await sleep(800); await shot('01-consent'); step('consent');
        $('btn-consent').click();
        await waitFor('light'); await sleep(600); await shot('02-light'); step('light');
        await waitFor('ready'); await sleep(300); await shot('03-ready'); step('ready');
        await waitFor('calib'); await sleep(6000); await shot('04-calibration'); step('calibration');
        await waitFor('select', 40000); await sleep(1000); await shot('05-select'); step('select');
        sel.active = 1; renderSelect(); choose(1);
        await waitFor('play'); await sleep(13000); await shot('06-play'); step('play');
        sig.source.stall(4500); await sleep(3200); await shot('07-paused'); step('paused');
        await waitFor('results', 120000); await sleep(800); await shot('08-results'); step('results');
        summary.result = lastResult;
        $('btn-res-next').click(); await waitFor('select');
        choose(sel.items.findIndex((x) => x.id === 'settings')); await sleep(500); await shot('09-settings'); step('settings');
        $('btn-settings-done').click(); await waitFor('select');
        choose(sel.items.findIndex((x) => x.id === 'end')); await waitFor('message'); await shot('10-ended'); step('ended');
        summary.ok = true;
    } catch (e) {
        summary.ok = false;
        summary.error = String(e && e.stack);
        await shot('99-error');
    }
    await window.breathbeat.saveSelftest(summary);
    setTimeout(() => window.breathbeat.quit(), 500);
}

// Live pipeline check (development): presses Start, runs the real camera and
// SDK for about 40 s, records status numbers only, ends the session and quits.
// No frames, images or screenshots are taken.
async function liveCheck() {
    const out = { when: new Date().toISOString(), screens: [], statuses: [], validations: [] };
    sig.source = null;
    const seen = (arr, v) => { if (arr.at(-1) !== v) arr.push(v); };
    const t0 = nowMs();
    $('btn-consent').click();
    let traceCount = 0; let dataCount = 0;
    const tick = setInterval(() => {
        seen(out.screens, screen);
        seen(out.statuses, sig.status);
        if (sig.validation) seen(out.validations, sig.validation);
    }, 200);
    await sleep(1000);
    if (sig.source) {
        sig.source.on('trace', () => { traceCount++; });
        sig.source.on('data', () => { dataCount++; });
    }
    await sleep(40000);
    clearInterval(tick);
    out.seconds = Math.round((nowMs() - t0) / 1000);
    out.camFps = sig.camFps;
    out.metricsPackets = dataCount;
    out.traceSamples = traceCount;
    out.sdkError = sig.sdkError;
    out.finalScreen = screen;
    await endSession('Live check finished.');
    await window.breathbeat.saveCheck('live-check', out);
    setTimeout(() => window.breathbeat.quit(), 500);
}

// ---------------------------------------------------------------- boot
wire();
applyLook();
$('sim-banner').hidden = !SIM;
show('consent');
requestAnimationFrame(frame);
if (SELFTEST) selftest();
else if (!SIM && Q.get('liveCheck') === '1') liveCheck();
