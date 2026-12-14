// Canvas drawing for Breathbeat: the breath lane, the live trace panel and
// the landmark mask. High contrast by design: black background, white text,
// cyan for breathing in, amber for breathing out. Grades are shown with words
// and symbols as well as colour, so colour is never the only cue.

'use strict';

const COLORS = {
    bg: '#000000',
    grid: '#2a2a2a',
    text: '#ffffff',
    dim: '#9a9a9a',
    inhale: '#00e5ff',
    exhale: '#ffb000',
    right: '#7dff7a',
    wrong: '#ff5ad1',
    unsure: '#9a9a9a',
    blink: '#ffffff',
    smile: '#ffe066',
};
const GRADE_STYLE = {
    Perfect: { color: '#ffffff', mark: '★' },
    Great: { color: COLORS.right, mark: '✓' },
    Good: { color: '#c8ff9e', mark: '✓' },
    Miss: { color: COLORS.wrong, mark: '✗' },
    NoData: { color: '#666666', mark: '–' },
};

function fit(canvas) {
    const dpr = window.devicePixelRatio || 1;
    const w = canvas.clientWidth; const h = canvas.clientHeight;
    if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
        canvas.width = Math.round(w * dpr);
        canvas.height = Math.round(h * dpr);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    return { ctx, w, h };
}

/**
 * The breath lane. Notes scroll from right to left towards the "now" line.
 * Breathing in is a ramp up, breathing out a ramp down; the marker on the now
 * line shows your live breath level, and turns green with a tick when your
 * breath is going the right way.
 * st: { pos, chart, results: Map(index -> result), level, dir, accents,
 *       countdown, reducedMotion, accentFlash }
 */
function drawLane(canvas, st) {
    const { ctx, w, h } = fit(canvas);
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, w, h);
    const nowX = w * 0.22;
    const ahead = 8000; const behind = 2500;
    const pxPerMs = (w - nowX) / ahead;
    const x = (t) => nowX + (t - st.pos) * pxPerMs;
    const top = h * 0.2; const bot = h * 0.8;
    const y = (lvl) => bot - lvl * (bot - top);

    // guide lines
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 2;
    for (const lv of [0, 0.5, 1]) { ctx.beginPath(); ctx.moveTo(0, y(lv)); ctx.lineTo(w, y(lv)); ctx.stroke(); }
    ctx.fillStyle = COLORS.dim;
    ctx.font = `600 ${Math.round(h * 0.045)}px system-ui, sans-serif`;
    ctx.textAlign = 'left';
    ctx.fillText('full', 8, y(1) - 8);
    ctx.fillText('empty', 8, y(0) + Math.round(h * 0.06));

    const notes = st.chart ? st.chart.notes : [];
    const thick = Math.max(18, h * 0.07);
    for (const n of notes) {
        if (n.end < st.pos - behind || n.start > st.pos + ahead) continue;
        const res = st.results.get(n.index);
        const inhale = n.dir > 0;
        let color = inhale ? COLORS.inhale : COLORS.exhale;
        if (res) color = GRADE_STYLE[res.grade].color;
        if (n.void) color = '#444444';
        const x0 = x(n.start); const x1 = x(n.end);
        const y0 = y(inhale ? 0 : 1); const y1 = y(inhale ? 1 : 0);
        ctx.strokeStyle = color;
        ctx.globalAlpha = n.end < st.pos && !res ? 0.5 : 1;
        ctx.lineWidth = thick;
        ctx.lineCap = 'round';
        ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
        ctx.globalAlpha = 1;
        // label inside the bar
        const mx = (x0 + x1) / 2; const my = (y0 + y1) / 2;
        ctx.fillStyle = '#000';
        ctx.font = `800 ${Math.round(thick * 0.7)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const label = res ? `${GRADE_STYLE[res.grade].mark} ${res.grade === 'NoData' ? '' : res.grade}` : inhale ? 'IN ▲' : 'OUT ▼';
        ctx.save();
        ctx.translate(mx, my);
        ctx.rotate(Math.atan2(y1 - y0, x1 - x0) * 0.35);
        ctx.fillText(label, 0, 0);
        ctx.restore();
        ctx.textBaseline = 'alphabetic';
    }

    // accents
    for (const a of st.accents || []) {
        if (a.t < st.pos - behind || a.t > st.pos + ahead || a.void) continue;
        const ax = x(a.t);
        const ay = top - h * 0.09;
        const r = Math.max(16, h * 0.05);
        ctx.lineWidth = 4;
        ctx.strokeStyle = a.kind === 'blink' ? COLORS.blink : COLORS.smile;
        ctx.fillStyle = a.hit ? ctx.strokeStyle : '#000';
        ctx.beginPath(); ctx.arc(ax, ay, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = a.hit ? '#000' : ctx.strokeStyle;
        ctx.font = `800 ${Math.round(r * 1.1)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(a.kind === 'blink' ? '◉' : '☺', ax, ay + 1);
        ctx.font = `700 ${Math.round(r * 0.6)}px system-ui, sans-serif`;
        ctx.fillStyle = ctx.strokeStyle === '#000' ? '#fff' : (a.kind === 'blink' ? COLORS.blink : COLORS.smile);
        ctx.fillText(a.kind === 'blink' ? 'BLINK' : 'SMILE', ax, ay - r * 1.6);
        ctx.textBaseline = 'alphabetic';
    }

    // now line
    ctx.strokeStyle = '#ffffff';
    ctx.lineWidth = 3;
    ctx.setLineDash([10, 8]);
    ctx.beginPath(); ctx.moveTo(nowX, top - h * 0.16); ctx.lineTo(nowX, bot + h * 0.08); ctx.stroke();
    ctx.setLineDash([]);

    // breath marker
    if (Number.isFinite(st.level)) {
        const my = y(Math.max(0, Math.min(1, st.level)));
        const r = Math.max(20, h * 0.065);
        const want = st.currentDir;
        const state = !want || !st.dir ? 'unsure' : st.dir === want ? 'right' : 'wrong';
        ctx.fillStyle = COLORS[state];
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 5;
        ctx.beginPath(); ctx.arc(nowX, my, r, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
        ctx.fillStyle = '#000';
        ctx.font = `900 ${Math.round(r * 1.1)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(state === 'right' ? '✓' : state === 'wrong' ? '✗' : st.dir > 0 ? '▲' : st.dir < 0 ? '▼' : '•', nowX, my + 2);
        ctx.textBaseline = 'alphabetic';
    }

    // flash for accents
    if (st.accentFlash && !st.reducedMotion) {
        ctx.fillStyle = `rgba(255,255,255,${0.25 * st.accentFlash})`;
        ctx.fillRect(0, 0, w, h);
    }

    // count-in
    if (st.countdown) {
        ctx.fillStyle = '#ffffff';
        ctx.font = `900 ${Math.round(h * 0.3)}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(String(st.countdown), w * 0.6, h * 0.5);
        ctx.textBaseline = 'alphabetic';
    }
}

/** Live chest trace from the SDK, last spanMs, autoscaled. Raw values. */
function drawTrace(canvas, points, nowT, opts = {}) {
    const { ctx, w, h } = fit(canvas);
    const span = opts.spanMs ?? 10000;
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    for (let s = 0; s <= 10; s += 2) { const gx = (s / 10) * w; ctx.beginPath(); ctx.moveTo(gx, 0); ctx.lineTo(gx, h); ctx.stroke(); }
    const t0 = nowT - span;
    const pts = points.filter((p) => p.t >= t0);
    if (pts.length < 2) {
        ctx.fillStyle = COLORS.dim;
        ctx.font = '600 16px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('waiting for signal…', w / 2, h / 2);
        return;
    }
    let lo = Infinity; let hi = -Infinity;
    for (const p of pts) { const v = p.v * (opts.polarity || 1); if (v < lo) lo = v; if (v > hi) hi = v; }
    const rng = hi - lo || 1;
    ctx.strokeStyle = opts.color || COLORS.inhale;
    ctx.lineWidth = 3;
    ctx.beginPath();
    pts.forEach((p, i) => {
        const px = ((p.t - t0) / span) * w;
        const py = h - 8 - (((p.v * (opts.polarity || 1)) - lo) / rng) * (h - 16);
        if (i === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
    });
    ctx.stroke();
}

/** Landmark mask: dots only, never the camera image. */
function drawMask(canvas, pts, blinkOn) {
    const { ctx, w, h } = fit(canvas);
    ctx.fillStyle = '#000';
    ctx.fillRect(0, 0, w, h);
    if (!pts || !pts.length) return;
    let minX = Infinity; let minY = Infinity; let maxX = -Infinity; let maxY = -Infinity;
    for (const p of pts) { if (p.x < minX) minX = p.x; if (p.x > maxX) maxX = p.x; if (p.y < minY) minY = p.y; if (p.y > maxY) maxY = p.y; }
    const scale = Math.min(w / (maxX - minX || 1), h / (maxY - minY || 1)) * 0.8;
    const ox = (w - (maxX - minX) * scale) / 2;
    const oy = (h - (maxY - minY) * scale) / 2;
    ctx.fillStyle = blinkOn ? '#ffffff' : COLORS.inhale;
    const size = pts.length > 200 ? 2 : 4;
    for (const p of pts) ctx.fillRect(w - (ox + (p.x - minX) * scale), oy + (p.y - minY) * scale, size, size); // mirrored
}

module.exports = { COLORS, GRADE_STYLE, drawLane, drawTrace, drawMask };
