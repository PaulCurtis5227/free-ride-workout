/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * A workout .fit (what TrainingPeaks sends to the Garmin) -> the workout shape plan.mjs reads, and the .fit put
 * together with the .zwo of the same workout (0.4.0; the user: "User selects either fit, or zwo").
 *
 * Why both: TrainingPeaks' .zwo turns every target range into its middle (and the first and last steps into Zwift's
 * warm-up / cool-down ramps, wider than the real range), while the .fit keeps what the Garmin rides: each step a
 * flat range in watts (98–122 W), step names, cadence ranges (95–105) and native repeats. The .fit has no coach's
 * notes: those come from the .zwo, placed by time.
 *
 * FIT workout steps (FIT SDK profile, message 27): 254 message_index, 0 name, 1 duration_type (0 time in ms,
 * 5 open, 6 repeat until steps complete: duration_value = the first step, target_value = the times in all),
 * 2 duration_value, 3 target_type (4 power, 3 cadence, 2 open), 4 target_value (0 = custom low / high), 5 / 6 custom
 * low / high (power: over 1000 = watts + 1000, else percent of FTP), 7 intensity (2 warm-up, 3 cool-down),
 * 8 notes, 19 / 21 / 22 a second target (TrainingPeaks: cadence). Message 26 field 8 = the workout's name.
 */

const BASE = {   // base type number -> [size, reader, invalid]
    0: [1, 'u8', 0xff], 1: [1, 's8', 0x7f], 2: [1, 'u8', 0xff], 3: [2, 's16', 0x7fff], 4: [2, 'u16', 0xffff],
    5: [4, 's32', 0x7fffffff], 6: [4, 'u32', 0xffffffff], 7: [1, 'str', null], 8: [4, 'f32', null],
    9: [8, 'f64', null], 10: [1, 'u8', 0], 11: [2, 'u16', 0], 12: [4, 'u32', 0], 13: [1, 'u8', 0xff],
};

/* Every data message of a FIT file: [{num, fields: {fieldNum: value}}]. Throws on a file that isn't FIT. */
export function readFitMessages(bytes) {
    const buf = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    if (buf.length < 12) throw new Error('not a FIT file (too short)');
    const hdr = buf[0];
    if (String.fromCharCode(buf[8], buf[9], buf[10], buf[11]) !== '.FIT') throw new Error('not a FIT file');
    const end = Math.min(buf.length, hdr + view.getUint32(4, true));
    const defs = {};
    const out = [];
    let p = hdr;
    while (p < end) {
        const h = buf[p++];
        if (h & 0x80) throw new Error('compressed FIT records are not read here');
        const local = h & 0x0f;
        if (h & 0x40) {
            p++;   // reserved
            const little = buf[p++] === 0;
            const num = little ? view.getUint16(p, true) : view.getUint16(p, false);
            p += 2;
            const n = buf[p++];
            const fields = [];
            for (let i = 0; i < n; i++, p += 3) fields.push({num: buf[p], size: buf[p + 1], type: buf[p + 2] & 0x1f});
            let devSize = 0;
            if (h & 0x20) {
                const dn = buf[p++];
                for (let i = 0; i < dn; i++, p += 3) devSize += buf[p + 1];
            }
            defs[local] = {num, little, fields, devSize};
            continue;
        }
        const d = defs[local];
        if (!d) throw new Error('FIT record with no definition');
        const fields = {};
        for (const f of d.fields) {
            fields[f.num] = readField(view, buf, p, f, d.little);
            p += f.size;
        }
        p += d.devSize;
        out.push({num: d.num, fields});
    }
    return out;
}

function readField(view, buf, p, f, little) {
    const base = BASE[f.type];
    if (!base) return null;
    const [size, kind, invalid] = base;
    if (kind === 'str') {
        let s = '';
        for (let i = 0; i < f.size && buf[p + i]; i++) s += String.fromCharCode(buf[p + i]);
        try {
            return decodeURIComponent(escape(s)).trim();   // UTF-8 bytes
        } catch {
            return s.trim();
        }
    }
    if (f.size < size) return null;
    const v = kind === 'u8' ? view.getUint8(p) : kind === 's8' ? view.getInt8(p) :
        kind === 'u16' ? view.getUint16(p, little) : kind === 's16' ? view.getInt16(p, little) :
        kind === 'u32' ? view.getUint32(p, little) : kind === 's32' ? view.getInt32(p, little) :
        kind === 'f32' ? view.getFloat32(p, little) : view.getFloat64(p, little);
    return invalid != null && v === invalid ? null : v;
}

/* A power value of a step: {w} (watts) or {pct} (of FTP), or null. */
const powerOf = v => (v == null ? null : v > 1000 ? {w: v - 1000} : {pct: v});

/*
 * The .fit's steps, repeats unrolled, as plan steps: [{type: 'fitstep', Duration, Kind, Name, LowW, HighW, LowPct,
 * HighPct, CadenceLow, CadenceHigh, textEvents?}] (watts as the Garmin has them; percent when the file gives percent).
 * Also {name, skipped}: steps with a duration this can't time (distance, heart rate…), counted.
 */
export function fitWorkout(bytes) {
    const msgs = readFitMessages(bytes);
    const fileId = msgs.find(m => m.num === 0);
    if (fileId && fileId.fields[0] != null && fileId.fields[0] !== 5) throw new Error('this .fit is not a workout (an activity or a course?)');
    const name = (msgs.find(m => m.num === 26) || {fields: {}}).fields[8] || '';
    const raw = msgs.filter(m => m.num === 27).map((m, i) => ({idx: m.fields[254] ?? i, ...m.fields}));
    if (!raw.length) throw new Error('no workout steps in this .fit');
    const steps = [];
    const firstOut = new Map();   // step index -> where its latest pass begins in steps
    let skipped = 0;
    for (const s of raw) {
        const durType = s[1];
        if (durType === 6) {   // repeat the steps from s[2] up to here, s[4] times in all
            const from = firstOut.get(s[2]);
            const times = s[4] ?? 1;
            if (from == null || times < 2) continue;
            const group = steps.slice(from);
            for (let r = 1; r < times; r++) steps.push(...group.map(x => ({...x})));
            continue;
        }
        if (durType !== 0 || !(s[2] > 0)) {
            if (durType !== 5) skipped++;   // open (the last "cool down until you stop"): nothing to time
            continue;
        }
        firstOut.set(s.idx, steps.length);
        const step = {type: 'fitstep', Duration: String(Math.round(s[2] / 1000)), Name: s[0] || '',
                      Kind: s[7] === 2 ? 'warmup' : s[7] === 3 ? 'cooldown' : 'steady'};
        if (s[3] === 4) {
            const lo = s[4] === 0 || s[4] == null ? powerOf(s[5]) : null;
            const hi = s[4] === 0 || s[4] == null ? powerOf(s[6]) : null;
            if (lo && lo.w != null) step.LowW = String(lo.w);
            if (hi && hi.w != null) step.HighW = String(hi.w);
            if (lo && lo.pct != null) step.LowPct = String(lo.pct);
            if (hi && hi.pct != null) step.HighPct = String(hi.pct);
        } else if (s[3] === 2 || s[3] == null) {
            step.Kind = step.Kind === 'steady' ? 'free' : step.Kind;
        }
        const cad = s[3] === 3 ? [s[5], s[6]] : s[19] === 3 ? [s[21], s[22]] : null;
        if (cad && (cad[0] != null || cad[1] != null)) {
            step.CadenceLow = String(cad[0] ?? cad[1]);
            step.CadenceHigh = String(cad[1] ?? cad[0]);
        }
        if (s[8]) step.textEvents = [{timeoffset: '0', message: s[8]}];
        steps.push(step);
    }
    return {name, steps, skipped};
}

const midW = s => (s.LowW != null && s.HighW != null ? (Number(s.LowW) + Number(s.HighW)) / 2 : null);
const median = xs => {
    const v = xs.filter(Number.isFinite).sort((a, b) => a - b);
    return v.length ? v[Math.floor(v.length / 2)] : null;
};

/*
 * The workout to ride from a .fit and / or a .zwo (either may be null): {workout, from: 'both' | 'fit' | 'zwo',
 * warnings: [..]}. zwoPlan = buildPlan(parseZwo(text)) of the .zwo. Both: the .fit's steps, the .zwo's name,
 * description and step notes (by time); TrainingPeaks' FTP worked out from the two (the .fit's watts over the .zwo's
 * percent), so percent shows as the coach set it. ftpW: your FTP, for a .fit alone.
 */
export function combineWorkout({fit = null, zwo = null, zwoPlan = null, ftpW = null} = {}) {
    const warnings = [];
    if (!fit) return {workout: zwo, from: 'zwo', warnings};
    if (fit.skipped) warnings.push(`${fit.skipped} step(s) of the .fit go by distance or heart rate and were left out`);
    let refFtp = null;
    if (zwoPlan) {
        // the .fit's watts over the .zwo's fraction at the same moment: TrainingPeaks' FTP
        const ratios = [];
        let t = 0;
        for (const s of fit.steps) {
            const a = zwoPlan.atoms.find(x => Math.abs(x.startS - t) < 1 && x.fromFrac === x.toFrac && x.fromFrac > 0);
            const w = midW(s);
            if (a && w != null) ratios.push(w / a.fromFrac);
            t += Number(s.Duration);
        }
        refFtp = median(ratios);
        if (refFtp != null) refFtp = Math.round(refFtp);
        const fitS = fit.steps.reduce((x, s) => x + Number(s.Duration), 0);
        if (Math.abs(fitS - zwoPlan.totalS) > 5) {
            warnings.push(`the .fit (${Math.round(fitS / 60)} min) and the .zwo (${Math.round(zwoPlan.totalS / 60)} min) differ: steps from the .fit, notes placed by time`);
        }
        const norm = x => String(x || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        if (fit.name && zwoPlan.name && norm(fit.name) !== norm(zwoPlan.name)) {
            warnings.push(`the .fit is "${fit.name}" but the .zwo is "${zwoPlan.name}": are they the same workout?`);
        }
    }
    const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const workout = {
        name: esc((zwoPlan && zwoPlan.name !== 'Workout' && zwoPlan.name) || fit.name || 'Workout'),
        author: esc(zwoPlan ? zwoPlan.author : ''),
        description: esc(zwoPlan ? zwoPlan.description : ''),
        ftpW: refFtp || ftpW || null,
        source: zwoPlan ? 'fit+zwo' : 'fit',
        workout: fit.steps,
        textEvents: zwoPlan ? zwoPlan.notes.map(n => ({timeoffset: String(n.atS), message: esc(n.text)})) : [],
    };
    return {workout, from: zwoPlan ? 'both' : 'fit', warnings};
}

/*
 * 0.6.0 (the user: "two sequential loads of the different formats of the same file is the same as loading them both
 * at once"; no keyboard for Shift+click): is a file opened now the other half of the one opened before? Yes when the
 * file names match without their extension (TrainingPeaks names both alike) or the workouts' names match.
 */
const normName = x => String(x || '').toLowerCase().replace(/\.[a-z0-9]+$/, '').replace(/\(\d+\)$/, '').replace(/[^a-z0-9]/g, '');

export function sameWorkoutFiles(fileA, fileB, titleA, titleB) {
    if (normName(fileA) && normName(fileA) === normName(fileB)) return true;
    const ta = String(titleA || '').toLowerCase().replace(/[^a-z0-9]/g, '');
    return !!ta && ta !== 'workout' && ta === String(titleB || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}
