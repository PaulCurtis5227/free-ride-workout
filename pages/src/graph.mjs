/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The graph: SPAN_S into the past and the future around now. The workout's targets as blocks in Zwift's zone
 * colors (ramps sloped), your power as a line over the past, a line at now, a mark where each coach's note shows.
 * A .fit step's range (0.4.0): the block up to the range's bottom, the range itself as a brighter band on top, as
 * TrainingPeaks and the Garmin draw it.
 */

export const SPAN_S = 120;

/* Zwift's workout zone colors by fraction of FTP. */
export function zoneColor(f) {
    if (f == null) return 'rgb(150 150 150 / 0.55)';
    if (f < 0.60) return 'rgb(127 127 127)';
    if (f < 0.76) return 'rgb(51 140 255)';
    if (f < 0.90) return 'rgb(89 191 89)';
    if (f < 1.05) return 'rgb(255 204 63)';
    if (f < 1.19) return 'rgb(255 102 57)';
    return 'rgb(255 51 12)';
}

/* The target's polygons inside [t0, t1]: [{x0, x1, f0, f1, lo, hi, color}] in seconds and FTP fractions (lo / hi: a range). */
export function targetShapes(plan, t0, t1) {
    const out = [];
    for (const a of plan.atoms) {
        const s = a.startS, e = a.startS + a.durS;
        if (e <= t0 || s >= t1) continue;
        const x0 = Math.max(s, t0), x1 = Math.min(e, t1);
        const at = x => (a.fromFrac == null ? null :
            a.toFrac == null || !a.durS ? a.fromFrac : a.fromFrac + (a.toFrac - a.fromFrac) * (x - s) / a.durS);
        const f0 = at(x0), f1 = at(x1);
        const range = a.lowFrac != null && a.highFrac != null && a.highFrac > a.lowFrac;
        out.push({x0, x1, f0, f1, kind: a.kind, lo: range ? a.lowFrac : null, hi: range ? a.highFrac : null,
                  color: zoneColor(Math.max(f0 ?? 0, f1 ?? 0) || null)});
    }
    return out;
}

/*
 * Draw on a 2D context of w × h css pixels. t = elapsed s; history = [{t, w}] (elapsed s, watts); ftpW for the
 * scale (fractions shown as watts); free / all-out steps drawn as a low gray bar.
 */
export function drawGraph(ctx, {w, h, plan, t, history, ftpW}) {
    ctx.clearRect(0, 0, w, h);
    if (!plan || !plan.atoms.length) return;
    const ftp = Number.isFinite(ftpW) && ftpW > 0 ? ftpW : 100;
    const t0 = t - SPAN_S, t1 = t + SPAN_S;
    const shapes = targetShapes(plan, t0, t1);
    const past = (history || []).filter(p => p.t >= t0 && p.t <= t);
    const maxF = Math.max(1.2, ...shapes.flatMap(s => [s.f0 ?? 0, s.f1 ?? 0, s.hi ?? 0]), ...past.map(p => p.w / ftp));
    const pad = 2;
    const X = x => ((x - t0) / (t1 - t0)) * w;
    const Y = f => h - pad - (Math.max(0, f) / (maxF * 1.08)) * (h - 2 * pad);

    // FTP line
    ctx.strokeStyle = 'rgb(255 255 255 / 0.18)';
    ctx.lineWidth = 1;
    ctx.setLineDash([3, 4]);
    ctx.beginPath();
    ctx.moveTo(0, Y(1));
    ctx.lineTo(w, Y(1));
    ctx.stroke();
    ctx.setLineDash([]);

    for (const s of shapes) {
        const past = s.x1 <= t;
        const f0 = s.lo ?? s.f0 ?? 0.3, f1 = s.lo ?? s.f1 ?? 0.3;
        ctx.fillStyle = s.color;
        ctx.globalAlpha = past ? 0.45 : 0.85;
        ctx.beginPath();
        ctx.moveTo(X(s.x0) + 0.5, h);
        ctx.lineTo(X(s.x0) + 0.5, Y(f0));
        ctx.lineTo(X(s.x1) - 0.5, Y(f1));
        ctx.lineTo(X(s.x1) - 0.5, h);
        ctx.closePath();
        ctx.fill();
        if (s.hi != null) {   // the range: a brighter band from its bottom to its top
            ctx.globalAlpha = past ? 0.6 : 1;
            ctx.fillRect(X(s.x0) + 0.5, Y(s.hi), Math.max(0, X(s.x1) - X(s.x0) - 1), Math.max(1, Y(s.lo) - Y(s.hi)));
            ctx.fillStyle = 'rgb(255 255 255 / 0.35)';
            ctx.fillRect(X(s.x0) + 0.5, Y(s.hi), Math.max(0, X(s.x1) - X(s.x0) - 1), Math.max(1, Y(s.lo) - Y(s.hi)));
        }
    }
    ctx.globalAlpha = 1;

    // the coach's notes
    ctx.fillStyle = 'rgb(255 255 255 / 0.85)';
    for (const n of plan.notes) {
        if (n.atS < t0 || n.atS > t1) continue;
        const x = X(n.atS);
        ctx.beginPath();
        ctx.moveTo(x - 4, 0);
        ctx.lineTo(x + 4, 0);
        ctx.lineTo(x, 7);
        ctx.closePath();
        ctx.fill();
    }

    // your power
    if (past.length > 1) {
        ctx.strokeStyle = 'rgb(255 255 255 / 0.95)';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        for (const [i, p] of past.entries()) {
            const x = X(p.t), y = Y(p.w / ftp);
            if (i) ctx.lineTo(x, y);
            else ctx.moveTo(x, y);
        }
        ctx.stroke();
    }

    // now
    ctx.strokeStyle = 'rgb(255 255 255 / 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(X(t), 0);
    ctx.lineTo(X(t), h);
    ctx.stroke();
}
