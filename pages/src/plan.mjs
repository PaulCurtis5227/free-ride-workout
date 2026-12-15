/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * A workout as a timeline. Input: Sauce's parsed workout (rpc.getWorkout: {name, author, description, workout:
 * [{type, ...attributes, textEvents}]}) or parseZwo() of a .zwo file, which gives the same shape.
 *
 * What the coach writes in TrainingPeaks and how it reaches Zwift (.zwo, TrainingPeaks exports from 2020):
 *   - a 2-part repeat ("8× 10 s on / 440 s off") is one IntervalsT (Repeat, OnDuration/OnPower, OffDuration/OffPower);
 *   - a .zwo has no repeat of 3+ parts, so "x, y, z, repeat n times" arrives UNROLLED as n × 3 plain steps. The plan
 *     finds runs of 2–8 steps repeated 2+ times (same kind, length, power, cadence) and labels them
 *     "3/5 · part 2/3", like an IntervalsT;
 *   - cadence targets are step attributes: Cadence (or CadenceLow / CadenceHigh); IntervalsT Cadence = the on part,
 *     CadenceResting = the off part;
 *   - notes for a step are <textevent timeoffset message/> inside it (offset from the step's start; for an IntervalsT
 *     from the whole block's start), and the description often has a paragraph per section ("Warm Up: …",
 *     "Main Set: …", "Main set 2: …", "Cool Down: …"): those are matched to the sections (sectionNotes).
 * Power is a fraction of FTP (a few files use percent). Warmup / Cooldown / Ramp go from PowerLow to PowerHigh
 * (a cooldown always ramps down: TrainingPeaks has Low > High, Zwift's own files Low < High). Strings are XML-decoded here (Sauce leaves &apos; etc. as is).
 *
 * A step from a .fit (fit-workout.mjs, type 'fitstep') is a flat RANGE, as the Garmin rides it: lowW / highW in watts
 * (shown as they are, whatever FTP is set) and lowFrac / highFrac (of the workout's ftpW: TrainingPeaks' FTP when the
 * .zwo came with it); fromFrac = toFrac = the middle, for the graph and the repeat finder. Its name ("Hard", "Easy",
 * "Endurance") is the step's label, as on the Garmin.
 */

const ENTITIES = {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '};

export function decodeXml(s) {
    if (s == null) return '';
    return String(s).replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => {
        if (e[0] === '#') {
            const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : m;
        }
        return ENTITIES[e.toLowerCase()] ?? m;
    });
}

const attrsOf = s => {
    const o = {};
    for (const m of String(s || '').matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) o[m[1]] = m[2] ?? m[3];
    return o;
};

/*
 * A .zwo file -> Sauce's getWorkout shape. A real XML walk (Sauce's own reader goes line by line): steps may be
 * self-closing or hold text events; a text event outside any step is kept on the workout (absolute time).
 */
export function parseZwo(text) {
    const src = String(text || '');
    const out = {workout: [], textEvents: []};
    const head = src.split(/<workout>/i)[0];
    for (const tag of ['name', 'author', 'description', 'sportType', 'category']) {
        const m = new RegExp(`<${tag}(?:\\s[^>]*)?>([\\s\\S]*?)</${tag}>`, 'i').exec(head);
        if (m) out[tag] = m[1].trim();
    }
    out.tags = [...head.matchAll(/<tag\s+name\s*=\s*"([^"]*)"\s*\/?>/gi)].map(m => m[1]);
    const body = /<workout>([\s\S]*?)<\/workout>/i.exec(src);
    let cur = null;
    let total = 0;
    for (const m of (body ? body[1] : '').replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([\w-]+)([^>]*?)(\/?)>/g)) {
        const [, close, name, rest, selfClose] = m;
        const type = name.toLowerCase();
        const isText = type === 'textevent' || type === 'textnotification';
        if (close) {
            if (!isText) cur = null;
            continue;
        }
        const step = {type, ...attrsOf(rest)};
        if (isText) {
            (cur ? (cur.textEvents ||= []) : out.textEvents).push(step);
            continue;
        }
        if (type === 'intervalst') {
            step.Duration = String((parseInt(step.OnDuration) + parseInt(step.OffDuration)) * parseInt(step.Repeat));
        }
        out.workout.push(step);
        const d = parseInt(step.Duration);
        if (Number.isFinite(d)) total += d;
        cur = selfClose ? null : step;
    }
    out.totalDuration = total;
    if (!out.textEvents.length) delete out.textEvents;
    return out;
}

const num = v => {
    if (v == null || v === '') return null;
    const x = Number(v);
    return Number.isFinite(x) ? x : null;
};
const frac = v => {
    const x = num(v);
    return x == null ? null : x > 3 ? x / 100 : x;
};
/* Attributes looked up without regard to case (CadenceResting, cadenceResting, ...). */
const lower = o => Object.fromEntries(Object.entries(o || {}).map(([k, v]) => [k.toLowerCase(), v]));

const cadenceOf = (a, which = 'cadence') => {
    const one = num(a[which]);
    const lo = num(a[`${which}low`]), hi = num(a[`${which}high`]);
    if (lo != null || hi != null) return {low: lo ?? hi, high: hi ?? lo};
    return one != null && one > 0 ? {low: one, high: one} : null;
};

const textEventsOf = s => (s.textEvents || []).map(t => {
    const a = lower(t);
    return {offS: num(a.timeoffset) ?? 0, text: decodeXml(a.message ?? a.text ?? '').trim()};
}).filter(n => n.text);

/* One step of the file -> its atoms (an IntervalsT gives Repeat × 2). Notes stay as offsets from the step's start. */
function atomsOfStep(s, srcIdx, ftpW = null) {
    const a = lower(s);
    const type = String(a.type || '').toLowerCase();
    const notes = textEventsOf(s);
    if (type === 'fitstep') {
        const ref = num(ftpW) > 0 ? num(ftpW) : null;
        const lowW = num(a.loww), highW = num(a.highw);
        const fracOf = (w, pct) => (pct != null ? pct / 100 : w != null && ref ? w / ref : null);
        const lowFrac = fracOf(lowW, num(a.lowpct)), highFrac = fracOf(highW, num(a.highpct));
        const mid = lowFrac != null && highFrac != null ? (lowFrac + highFrac) / 2 : lowFrac ?? highFrac;
        const kind = ['warmup', 'cooldown', 'free'].includes(a.kind) ? a.kind : 'steady';
        const dur = num(a.duration) ?? 0;
        return {atoms: dur > 0 ? [{kind, durS: dur, fromFrac: kind === 'free' ? null : mid, toFrac: kind === 'free' ? null : mid,
                                   lowFrac, highFrac, lowW, highW, cadence: cadenceOf(a), srcIdx,
                                   stepName: String(a.name || '').trim() || null}] : [], notes};
    }
    if (type === 'intervalst' || type === 'intervals') {
        const reps = Math.max(1, num(a.repeat) ?? 1);
        const on = num(a.onduration) ?? 0, off = num(a.offduration) ?? 0;
        const onP = frac(a.onpower), offP = frac(a.offpower);
        const onLo = frac(a.poweronlow), onHi = frac(a.poweronhigh);
        const atoms = [];
        for (let r = 0; r < reps; r++) {
            atoms.push({kind: 'on', durS: on, fromFrac: onP ?? onLo, toFrac: onP ?? onHi ?? onLo,
                        cadence: cadenceOf(a), srcIdx, rep: r + 1, reps, part: 1, parts: 2, partName: 'on'});
            atoms.push({kind: 'off', durS: off, fromFrac: offP, toFrac: offP,
                        cadence: cadenceOf(a, 'cadenceresting'), srcIdx, rep: r + 1, reps, part: 2, parts: 2,
                        partName: 'recover'});
        }
        return {atoms: atoms.filter(x => x.durS > 0), notes, intervals: true};
    }
    const dur = num(a.duration) ?? 0;
    let kind, fromFrac, toFrac;
    if (type === 'warmup' || type === 'cooldown' || type === 'ramp') {
        kind = type;
        fromFrac = frac(a.powerlow);
        toFrac = frac(a.powerhigh) ?? fromFrac;
        fromFrac ??= toFrac;
        // a cool-down always goes down, whichever way the file lists them (0.13.2; the user, 2026-12-15: Zwift's
        // "Cadence in Control [Lite]" has PowerLow 0.5 PowerHigh 0.7 and "goes down from 70 to 50" in Zwift;
        // TrainingPeaks writes the high one first)
        if (type === 'cooldown' && fromFrac != null && toFrac != null && fromFrac < toFrac) [fromFrac, toFrac] = [toFrac, fromFrac];
    } else if (type === 'freeride' || type === 'free') {
        kind = 'free';
        fromFrac = toFrac = null;
    } else if (type === 'maxeffort') {
        kind = 'max';
        fromFrac = toFrac = null;
    } else {
        kind = 'steady';
        fromFrac = toFrac = frac(a.power) ?? frac(a.powerlow) ?? null;
        const hi = frac(a.powerhigh);
        if (a.power == null && hi != null) toFrac = hi;
    }
    return {atoms: dur > 0 ? [{kind, durS: dur, fromFrac, toFrac, cadence: cadenceOf(a), srcIdx}] : [], notes};
}

const r3 = x => (x == null ? 'n' : Math.round(x * 1000));
const sameStep = (x, y) => x.kind === y.kind && x.durS === y.durS && r3(x.fromFrac) === r3(y.fromFrac) &&
    (x.lowW ?? null) === (y.lowW ?? null) && (x.highW ?? null) === (y.highW ?? null) && (x.stepName ?? '') === (y.stepName ?? '') &&
    r3(x.toFrac) === r3(y.toFrac) && (x.cadence?.low ?? 0) === (y.cadence?.low ?? 0) &&
    (x.cadence?.high ?? 0) === (y.cadence?.high ?? 0);

const MAX_PARTS = 8;

/*
 * Unrolled repeats: from each free atom, the run of k parts (2..8) repeated n ≥ 2 times covering the most atoms
 * (fewer parts on a tie). Warmup / cooldown never repeat; one step repeated (k = 1) is not a repeat.
 */
export function findRepeats(atoms) {
    const free = i => atoms[i] && atoms[i].rep == null && atoms[i].kind !== 'warmup' && atoms[i].kind !== 'cooldown';
    const found = [];
    let i = 0;
    while (i < atoms.length) {
        let best = null;
        for (let k = 2; k <= MAX_PARTS && i + 2 * k <= atoms.length; k++) {
            let ok = true;
            for (let j = 0; j < k; j++) if (!free(i + j)) ok = false;
            if (!ok) break;
            let n = 1;
            for (;;) {
                const at = i + n * k;
                if (at + k > atoms.length) break;
                let same = true;
                for (let j = 0; j < k && same; j++) same = free(at + j) && sameStep(atoms[i + j], atoms[at + j]);
                if (!same) break;
                n++;
            }
            if (n >= 2 && (!best || n * k > best.n * best.k)) best = {k, n};
        }
        if (best) {
            found.push({start: i, ...best});
            i += best.n * best.k;
        } else {
            i++;
        }
    }
    return found;
}

/*
 * A 2-part repeat names its parts by power: on / recover, or over / under when both are at OVER_UNDER_FRAC of FTP
 * or more (over-unders have no recovery); 3+ parts are "part 2 of 3".
 */
export const OVER_UNDER_FRAC = 0.8;
export const EASY_FRAC = 0.75;   // a single step at or under this (fraction of FTP) is recovery / steady, not a set

function nameParts(group) {
    if (group.length !== 2) return;
    const [a, b] = group;
    const pa = a.fromFrac ?? 0, pb = b.fromFrac ?? 0;
    if (pa === pb) return;
    const [hi, lo] = pa > pb ? [a, b] : [b, a];
    const ou = Math.min(pa, pb) >= OVER_UNDER_FRAC;
    hi.partName = ou ? 'over' : 'on';
    lo.partName = ou ? 'under' : 'recover';
}

// Section labels as coaches write them: "Warm Up:", "WU:", "Main Set 2:", "MS:", "Set 3 -", "Cool Down:", "CD:".
const SECTION_RE = /^\s*(warm[\s-]*up|wu|cool[\s-]*down|cd|(?:main\s*set|ms)(?:\s*#?\s*(\d+))?|set\s*#?\s*(\d+))\s*[:\-–—]\s*([\s\S]*)$/i;
const RULE_RE = /^\s*[-=_*~]{3,}\s*$/;   // a "-----" line between sections

/*
 * The description's section paragraphs: [{key: 'warmup' | 'cooldown' | 'set', n, text}] (n null = a main set with no
 * number). A line without a label continues the section above it; a blank or "-----" line ends it; text before the
 * first label (and every unlabeled description) stays general.
 */
export function sectionNotes(description) {
    const out = [];
    let cur = null;
    for (const line of decodeXml(description).split(/\r?\n/)) {
        const m = SECTION_RE.exec(line);
        if (m) {
            const label = m[1].toLowerCase().replace(/[\s-]+/g, '');
            const key = label.startsWith('warm') || label === 'wu' ? 'warmup' :
                label.startsWith('cool') || label === 'cd' ? 'cooldown' : 'set';
            const n = m[2] || m[3];
            cur = {key, n: key === 'set' && n ? Number(n) : null, text: m[4].trim()};
            out.push(cur);
        } else if (RULE_RE.test(line)) {
            cur = null;
        } else if (cur && line.trim()) {
            cur.text = cur.text ? `${cur.text}\n${line.trim()}` : line.trim();
        } else if (!line.trim()) {
            cur = null;
        }
    }
    return out.filter(s => s.text);
}

/*
 * The plan: {name, author, description, totalS, atoms, blocks, notes}.
 *   atom  {i, kind, startS, durS, fromFrac, toFrac, cadence {low, high} | null, blockId, rep, reps, part, parts,
 *          partName, label}
 *   block {id, kind: 'intervals' | 'repeat' | 'single', title, startS, endS, first, last (atom indexes), reps, parts,
 *          sectionNote}
 *   notes [{atS, text, atom}] in time order (the coach's step notes, absolute seconds).
 */
export function buildPlan(workout) {
    const w = workout || {};
    const atoms = [];
    const rawNotes = [];
    const intervalAtoms = [];
    for (const [si, s] of (w.workout || []).entries()) {
        const {atoms: got, notes, intervals} = atomsOfStep(s, si, w.ftpW);
        const first = atoms.length;
        atoms.push(...got);
        if (intervals && got.length) intervalAtoms.push([first, atoms.length - 1]);
        for (const n of notes) rawNotes.push({...n, firstAtom: first, srcIdx: si});
    }
    let t = 0;
    for (const [i, a] of atoms.entries()) {
        a.i = i;
        a.startS = t;
        t += a.durS;
    }
    const totalS = t;

    // blocks: IntervalsT as they came, unrolled repeats found, every other atom on its own
    const blockOf = new Array(atoms.length).fill(null);
    const blocks = [];
    for (const [first, last] of intervalAtoms) {
        const b = {kind: 'intervals', first, last, reps: atoms[first].reps, parts: 2};
        blocks.push(b);
        for (let i = first; i <= last; i++) blockOf[i] = b;
        for (let i = first; i < last; i += 2) nameParts([atoms[i], atoms[i + 1]]);
    }
    for (const {start, k, n} of findRepeats(atoms)) {
        const b = {kind: 'repeat', first: start, last: start + k * n - 1, reps: n, parts: k};
        blocks.push(b);
        for (let r = 0; r < n; r++) {
            const group = [];
            for (let p = 0; p < k; p++) {
                const a = atoms[start + r * k + p];
                Object.assign(a, {rep: r + 1, reps: n, part: p + 1, parts: k});
                group.push(a);
                blockOf[start + r * k + p] = b;
            }
            nameParts(group);
        }
    }
    for (const [i, a] of atoms.entries()) {
        if (!blockOf[i]) {
            const b = {kind: 'single', first: i, last: i, reps: null, parts: null};
            blocks.push(b);
            blockOf[i] = b;
        }
    }
    blocks.sort((x, y) => x.first - y.first);
    /*
     * Sections. A set = a repeat (IntervalsT or found) or a single step above EASY_FRAC. TrainingPeaks sends its
     * warm-up openers ("fast pedal" minutes) as plain steps after the Warmup ramp: when the workout starts with a
     * ramp, every step before the first repeat that stays under FTP is warm up too. Easy steps are "Recovery" right
     * after a set, else "Steady"; never numbered.
     */
    const firstRepeat = blocks.findIndex(b => b.kind !== 'single');
    const startsWarm = atoms.length && atoms[0].kind === 'warmup';
    const peak = a => Math.max(a.fromFrac ?? 0, a.toFrac ?? a.fromFrac ?? 0);
    let setN = 0;
    for (const [id, b] of blocks.entries()) {
        b.id = id;
        b.startS = atoms[b.first].startS;
        b.endS = atoms[b.last].startS + atoms[b.last].durS;
        const a = atoms[b.first];
        const k = a.kind;
        const prev = blocks[id - 1];
        if (b.kind === 'single' && (k === 'warmup' || k === 'cooldown')) b.section = k;
        else if (b.kind === 'single' && startsWarm && firstRepeat > id && peak(a) < 1) b.section = 'warmup';
        else if (b.kind === 'single' && (k === 'free' || (k !== 'max' && peak(a) <= EASY_FRAC))) b.section = 'easy';
        else b.section = 'set';
        if (b.section === 'set') b.setN = ++setN;
        b.title = b.section === 'warmup' ? 'Warm up' : b.section === 'cooldown' ? 'Cool down' :
            b.section === 'easy' ? (k === 'free' ? 'Free ride' : prev && prev.section === 'set' ? 'Recovery' : 'Steady') :
            b.kind === 'single' ? `Set ${b.setN}` : `Set ${b.setN}: ${b.reps}×`;
        for (let i = b.first; i <= b.last; i++) atoms[i].blockId = id;
    }
    for (const a of atoms) a.label = atomLabel(a);

    // the description's sections onto the blocks; unmatched ones stay in the description only. An unnumbered main
    // set ("MS:") is every set, unless the coach numbered sets too ("Main Set: …", "Main set 2: …"): then set 1.
    const sections = sectionNotes(w.description);
    const numbered = sections.some(s => s.key === 'set' && s.n != null);
    for (const s of sections) {
        const hits = s.key !== 'set' ? blocks.filter(b => b.section === s.key) :
            s.n != null || numbered ? blocks.filter(b => b.setN === (s.n ?? 1)) : blocks.filter(b => b.section === 'set');
        for (const b of hits) b.sectionNote = b.sectionNote ? `${b.sectionNote}\n${s.text}` : s.text;
    }

    // step notes: offsets from the step's start (an IntervalsT's from the block's start); top-level ones absolute
    const notes = [];
    for (const n of rawNotes) {
        const base = atoms[n.firstAtom] ? atoms[n.firstAtom].startS : null;
        if (base == null) continue;
        notes.push({atS: Math.min(base + n.offS, Math.max(0, totalS - 1)), text: n.text});
    }
    for (const n of (w.textEvents || [])) {
        const a = lower(n);
        const text = decodeXml(a.message ?? '').trim();
        if (text) notes.push({atS: num(a.timeoffset) ?? 0, text});
    }
    notes.sort((x, y) => x.atS - y.atS);
    for (const n of notes) {
        n.atom = atomAt(atoms, n.atS);
        // shown until its step ends (a repeat: the whole set) or the next note, whichever comes first
        n.untilS = n.atom >= 0 ? blocks[atoms[n.atom].blockId].endS : totalS;
    }

    return {
        name: decodeXml(w.name).trim() || 'Workout',
        author: decodeXml(w.author).trim(),
        description: decodeXml(w.description).trim(),
        totalS, atoms, blocks, notes,
        ftpW: num(w.ftpW) > 0 ? num(w.ftpW) : null,   // the FTP a .fit's percent is of (TrainingPeaks'), else null
        source: w.source || null,
    };
}

const KIND_NAMES = {warmup: 'Warm up', cooldown: 'Cool down', ramp: 'Ramp', steady: 'Steady', free: 'Free ride',
                    max: 'All out', on: 'On', off: 'Recover'};

/* A repeat's step: "On 3/9", "Recover 3/9" (named parts), "3/5 · part 2/3" (0.2.2, the user: "The progress in the
   sets of intervals should display 3/9"; was "Interval 3 of 9 · on"). */
function atomLabel(a) {
    const named = a.stepName ? a.stepName[0].toUpperCase() + a.stepName.slice(1) : null;   // the .fit's, as on the Garmin
    if (a.rep == null) return named || KIND_NAMES[a.kind] || 'Step';
    const n = `${a.rep}/${a.reps}`;
    if (named) return `${named} ${n}`;
    if (a.partName) return `${a.partName[0].toUpperCase()}${a.partName.slice(1)} ${n}`;
    return a.parts > 1 ? `${n} · part ${a.part}/${a.parts}` : n;
}

/* The atom index at time t (s from the start); the last atom past the end, -1 before the start. */
export function atomAt(atoms, t) {
    if (!atoms.length || t < 0) return -1;
    let lo = 0, hi = atoms.length - 1;
    while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (atoms[mid].startS <= t) lo = mid;
        else hi = mid - 1;
    }
    return lo;
}

/* Target as a fraction of FTP at `into` seconds into an atom (ramps straight from fromFrac to toFrac). */
export function fracAt(atom, into) {
    if (!atom || atom.fromFrac == null) return null;
    if (atom.toFrac == null || atom.toFrac === atom.fromFrac || !atom.durS) return atom.fromFrac;
    const x = Math.max(0, Math.min(1, into / atom.durS));
    return atom.fromFrac + (atom.toFrac - atom.fromFrac) * x;
}

/*
 * Where the workout is at t seconds: {done, atom, block, next, intoS, leftS, blockLeftS, frac, note, noteAtS,
 * nextNote}. The coach's note is shown from its time until the next note or the end of its step (a repeat: its set),
 * so it stays up longer than on the Garmin but never runs into steps it isn't about.
 */
export function positionAt(plan, t) {
    const {atoms, blocks, notes, totalS} = plan;
    const done = t >= totalS;
    const idx = atomAt(atoms, Math.min(t, Math.max(0, totalS - 1e-6)));
    const atom = idx >= 0 ? atoms[idx] : null;
    const block = atom ? blocks[atom.blockId] : null;
    const intoS = atom ? Math.max(0, t - atom.startS) : 0;
    let note = null;
    for (const n of notes) {
        if (n.atS <= t) note = n;
        else break;
    }
    if (note && t >= note.untilS) note = null;
    const nextNote = notes.find(n => n.atS > t) || null;
    return {
        done,
        atom, block,
        next: atom ? atoms[idx + 1] || null : atoms[0] || null,
        intoS,
        leftS: atom ? Math.max(0, atom.startS + atom.durS - t) : 0,
        blockLeftS: block ? Math.max(0, block.endS - t) : 0,
        totalLeftS: Math.max(0, totalS - t),
        frac: fracAt(atom, intoS),
        note,
        nextNote,
    };
}

export const watts = (f, ftpW) => (f != null && Number.isFinite(ftpW) && ftpW > 0 ? Math.round(f * ftpW) : null);

/*
 * In range? (0.5.0; the user: "color the average/power/cadence values if they are outside the range"). A .fit step
 * has its range (watts as the Garmin's, or percent of ftpW); a .zwo step has one number (or a ramp's number now), so
 * its range is that number ± SINGLE_POWER_FRAC of FTP. Cadence: the step's range; one number ± SINGLE_CADENCE_RPM.
 */
export const SINGLE_POWER_FRAC = 0.05;
export const SINGLE_CADENCE_RPM = 5;

/* The step's power range now: {low, high} in watts, or null (free ride, all out, no FTP to work from). */
export function powerRange(atom, frac, ftpW) {
    if (!atom || atom.kind === 'free' || atom.kind === 'max') return null;
    if (atom.lowW != null && atom.highW != null) return {low: atom.lowW, high: atom.highW};
    if (!(Number.isFinite(ftpW) && ftpW > 0)) return null;
    if (atom.lowFrac != null && atom.highFrac != null) return {low: atom.lowFrac * ftpW, high: atom.highFrac * ftpW};
    const f = frac ?? atom.fromFrac;
    return f == null ? null : {low: (f - SINGLE_POWER_FRAC) * ftpW, high: (f + SINGLE_POWER_FRAC) * ftpW};
}

/* The step's cadence range: {low, high} rpm, or null. */
export function cadenceRange(atom) {
    const c = atom && atom.cadence;
    if (!c) return null;
    return c.low === c.high ? {low: c.low - SINGLE_CADENCE_RPM, high: c.high + SINGLE_CADENCE_RPM} : {low: c.low, high: c.high};
}

/* 'low' / 'high' when value is outside range, else null (no value or no range: nothing to say). */
export function outside(value, range) {
    if (value == null || !Number.isFinite(value) || !range) return null;
    return value < range.low ? 'low' : value > range.high ? 'high' : null;
}

/*
 * How targets are shown (setting targetUnits): a .zwo gives power as a fraction of FTP, so watts need an FTP.
 * 'watts' = "245 W", 'pct' = "95%", 'both' = "245 W (95%)". With no FTP known, watts fall back to percent.
 */
export const TARGET_UNITS = ['watts', 'pct', 'both'];
const unitsOf = (units, ftpW) => {
    const u = TARGET_UNITS.includes(units) ? units : 'watts';
    return Number.isFinite(ftpW) && ftpW > 0 ? u : 'pct';
};
export const pctText = f => `${Math.round(f * 100)}%`;

/* "245 W" / "180 → 220 W" / "95%" / "245 W (95%)" / "free ride" / "all out", by units. */
/* A .fit step's range: "171–195 W" / "70–80%" / "171–195 W (70–80%)"; null when the step has none. */
function rangeText(atom, units) {
    const hasW = atom.lowW != null && atom.highW != null;
    const hasP = atom.lowFrac != null && atom.highFrac != null;
    if (!hasW && !hasP) return null;
    const span = (a, b, f) => (a === b ? f(a) : `${f(a)}–${f(b)}`);
    const w = hasW ? `${span(atom.lowW, atom.highW, x => x)} W` : null;
    const p = hasP ? span(Math.round(atom.lowFrac * 100), Math.round(atom.highFrac * 100), x => x) + '%' : null;
    if (units === 'pct') return p || w;
    if (units === 'both') return w && p ? `${w} (${p})` : w || p;
    return w || p;
}

export function targetText(atom, ftpW, units = 'watts') {
    if (!atom) return '';
    if (atom.kind === 'free') return 'free ride';
    if (atom.kind === 'max') return 'all out';
    const range = rangeText(atom, TARGET_UNITS.includes(units) ? units : 'watts');
    if (range) return range;
    if (atom.fromFrac == null) return '';
    const u = unitsOf(units, ftpW);
    const ramp = atom.toFrac != null && atom.toFrac !== atom.fromFrac;
    const w = ramp ? `${watts(atom.fromFrac, ftpW)} → ${watts(atom.toFrac, ftpW)} W` : `${watts(atom.fromFrac, ftpW)} W`;
    const p = ramp ? `${pctText(atom.fromFrac)} → ${pctText(atom.toFrac)}` : pctText(atom.fromFrac);
    return u === 'pct' ? p : u === 'both' ? `${w} (${p})` : w;
}

/*
 * The Target box: {main, sub}. A ramp shows where it is now big and the whole ramp small; a steady step its target
 * big and, for 'both', the percent small (watts big: what the Garmin and the power number say).
 */
export function targetShown(atom, frac, ftpW, units = 'watts') {
    if (!atom) return {main: '', sub: ''};
    const u0 = TARGET_UNITS.includes(units) ? units : 'watts';
    if (rangeText(atom, u0)) {   // a .fit range: as the Garmin shows it; both = the percent small
        if (u0 !== 'both' || atom.lowW == null || atom.lowFrac == null) return {main: rangeText(atom, u0), sub: ''};
        return {main: rangeText(atom, 'watts'), sub: `${rangeText(atom, 'pct')} FTP`};
    }
    const u = unitsOf(units, ftpW);
    const ramp = atom.fromFrac != null && atom.toFrac != null && atom.toFrac !== atom.fromFrac && frac != null;
    if (!ramp) {
        if (u !== 'both' || atom.fromFrac == null || atom.kind === 'free' || atom.kind === 'max') {
            return {main: targetText(atom, ftpW, u), sub: ''};
        }
        return {main: targetText(atom, ftpW, 'watts'), sub: `${pctText(atom.fromFrac)} FTP`};
    }
    const now = u === 'pct' ? pctText(frac) : `${watts(frac, ftpW)} W`;
    const sub = u === 'both' ? `${targetText(atom, ftpW, 'watts')} · ${pctText(frac)}` : targetText(atom, ftpW, u);
    return {main: now, sub};
}

export const cadenceText = c => (!c ? '' : c.low === c.high ? `${c.low} rpm` : `${c.low}–${c.high} rpm`);

export function fmtTime(s) {
    if (!Number.isFinite(s)) return '–';
    const x = Math.max(0, Math.ceil(s - 1e-9));
    const h = Math.floor(x / 3600), m = Math.floor((x % 3600) / 60), sec = x % 60;
    const p = n => String(n).padStart(2, '0');
    return h ? `${h}:${p(m)}:${p(sec)}` : `${m}:${p(sec)}`;
}

/* One line for an atom ("1:00 · 150 W · 85 rpm"), for "next" and the step list. */
export function atomLine(atom, ftpW, units = 'watts') {
    if (!atom) return '';
    return [fmtTime(atom.durS), targetText(atom, ftpW, units), cadenceText(atom.cadence)].filter(Boolean).join(' · ');
}
