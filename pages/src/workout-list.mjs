/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The coach's workouts in Zwift, read through Sauce with its own Zwift login (no TrainingPeaks or Zwift password
 * here). TrainingPeaks syncs them to Zwift as CUSTOM workouts in a "TrainingPeaks" folder (Zwift: Custom >
 * TrainingPeaks), not onto the partner schedule; both are read, and as a backup any custom workout that mentions
 * TrainingPeaks. The reply shapes are undocumented, so reading is defensive; "Save raw data" keeps every reply.
 * The readers below come from the Efficiency Meter's Data Tap spike (pages/workouts.mjs, v0.53.1).
 */


const DATE_KEYS = ['date', 'scheduledDate', 'scheduledFor', 'scheduledAt', 'plannedDate', 'workoutDate', 'startDate', 'day', 'start', 'dateTime'];
const ID_KEYS = ['workoutId', 'workout_id', 'zwiftWorkoutId', 'id'];
const NAME_KEYS = ['name', 'title', 'workoutName'];

/* The list of scheduled items in whatever shape the schedule reply has (an array, or the first array inside it). */
export function scheduleItems(reply) {
    if (Array.isArray(reply)) return reply;
    if (!reply || typeof reply !== 'object') return [];
    for (const k of ['workouts', 'scheduledWorkouts', 'schedule', 'items', 'data', 'results']) {
        if (Array.isArray(reply[k])) return reply[k];
    }
    const arr = Object.values(reply).find(Array.isArray);
    return arr || [];
}

const pick = (o, keys) => { for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k]; return null; };

/* A local calendar date 'YYYY-MM-DD' from an ISO string, epoch ms/s or a 'YYYY-MM-DD' string; null if unreadable. */
export function localDate(v) {
    if (v == null) return null;
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    let ms = typeof v === 'number' ? (v < 1e12 ? v * 1000 : v) : Date.parse(v);
    if (!Number.isFinite(ms)) return null;
    const d = new Date(ms);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/* Scheduled items as {date, id, name, raw}, sorted by date (undated last). */
export function normalizeSchedule(reply) {
    return scheduleItems(reply).map(raw => {
        const nested = raw && typeof raw.workout === 'object' ? raw.workout : null;
        return {
            date: localDate(pick(raw, DATE_KEYS) ?? pick(nested, DATE_KEYS)),
            id: pick(raw, ID_KEYS) ?? pick(nested, ID_KEYS),
            name: String(pick(raw, NAME_KEYS) ?? pick(nested, NAME_KEYS) ?? 'Workout'),
            raw,
        };
    }).sort((a, b) => (a.date || '9999') < (b.date || '9999') ? -1 : (a.date || '9999') > (b.date || '9999') ? 1 : 0);
}

/*
 * v0.53.1: in Zwift the coach's workouts are CUSTOM workouts in a "TrainingPeaks" folder (a collection), not on the
 * schedule list. A date in the name (2026-10-10, 10/10/2026, 10/10, Oct 10) beats when Zwift received it.
 */
const CREATED_KEYS = ['createdOn', 'createdDate', 'created', 'creationDate', 'createdAt', 'updatedOn', 'updatedDate', 'updated', 'updatedAt'];
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
export function dateFromName(name, now = new Date()) {
    const s = String(name || '');
    let m = /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    m = /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/.exec(s);
    if (m) {
        const y = m[3] ? (m[3].length === 2 ? `20${m[3]}` : m[3]) : String(now.getFullYear());
        return `${y}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    }
    m = new RegExp(`\\b(${MONTHS.join('|')})[a-z]*\\.?\\s+(\\d{1,2})\\b`, 'i').exec(s);
    if (m) return `${now.getFullYear()}-${String(MONTHS.indexOf(m[1].toLowerCase()) + 1).padStart(2, '0')}-${m[2].padStart(2, '0')}`;
    return null;
}

/* Custom workouts (a collection's list or getWorkouts) as {date, approx, id, name, raw}, newest first when undated. */
export function normalizeWorkouts(reply, now = new Date()) {
    return scheduleItems(reply).map(raw => {
        const name = String(pick(raw, NAME_KEYS) ?? 'Workout');
        const planned = localDate(pick(raw, DATE_KEYS));
        const named = planned ? null : dateFromName(name, now);
        const created = planned || named ? null : localDate(pick(raw, CREATED_KEYS));
        return {date: planned || named || created, approx: !planned && !named && !!created, id: pick(raw, ID_KEYS), name, raw};
    }).sort((a, b) => (a.date || '0000') < (b.date || '0000') ? -1 : (a.date || '0000') > (b.date || '0000') ? 1 : 0);
}

/* The TrainingPeaks folder(s) among the collections reply. */
export function trainingPeaksCollections(reply) {
    return scheduleItems(reply).filter(c => /training\s*peaks/i.test(`${pick(c, NAME_KEYS) ?? ''} ${c && (c.source || c.partner || c.provider || '')}`));
}

/* The label in the picker: the date first ("Sat 2026-10-10 · Threshold 3x10"); "~" = the date Zwift received it. */
export function workoutLabel(item) {
    if (!item.date) return `(no date) · ${item.name}`;
    const day = new Date(`${item.date}T12:00:00`).toLocaleDateString('en-US', {weekday: 'short'});
    return `${item.approx ? '~' : ''}${day} ${item.date} · ${item.name}`;
}

/* Today's item (local date; a real date before an approximate one), else null. */
export function todays(items, now = new Date()) {
    const today = localDate(now.getTime());
    return items.find(x => x.date === today && !x.approx) || items.find(x => x.date === today) || null;
}

const byDate = (a, b) => ((a.date || '0000') < (b.date || '0000') ? -1 : (a.date || '0000') > (b.date || '0000') ? 1 : 0);

/*
 * Every place the coach's workouts can be: {items: [{date, approx, id, name, raw}] oldest first, raw: the replies,
 * errors: [text]}. rpc = Common.rpc (or a stand-in in tests).
 */
export async function loadWorkoutList(rpc, now = new Date()) {
    const errors = [];
    const tryRpc = async (name, ...args) => {
        try {
            return await rpc[name](...args);
        } catch (e) {
            errors.push(`${name}: ${(e && e.message) || e}`);
            return null;
        }
    };
    const raw = {schedule: await tryRpc('getWorkoutSchedule'), collections: await tryRpc('getWorkoutCollections'),
                 folders: [], allWorkouts: null};
    const tp = [];
    for (const f of trainingPeaksCollections(raw.collections)) {
        const list = await tryRpc('getWorkoutCollection', f.id ?? f.collectionId);
        raw.folders.push({folder: f, list});
        tp.push(...scheduleItems(list));
    }
    if (!tp.length) {
        raw.allWorkouts = await tryRpc('getWorkouts');
        tp.push(...scheduleItems(raw.allWorkouts).filter(w => /training\s*peaks/i.test(JSON.stringify(w))));
    }
    const seen = new Set();
    const items = [...normalizeSchedule(raw.schedule), ...normalizeWorkouts(tp, now)]
        .filter(x => (x.id == null || !seen.has(String(x.id))) && seen.add(String(x.id)))
        .sort(byDate);
    return {items, raw, errors};
}
