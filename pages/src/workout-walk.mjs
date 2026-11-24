/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Walk every place Zwift keeps workouts and log every workout name, so we can find where TrainingPeaks puts them.
 * The coach's workout wasn't in the "TrainingPeaks" folder we looked in, so it's probably in a folder (or a folder
 * inside a folder) whose name we don't know. Nothing is assumed about the reply shapes:
 *  - every collection (folder) from getWorkoutCollections, its fields, and what getWorkoutCollection(id) gives back;
 *    anything in there that looks like a folder (its own list of workouts or folders, or an id that is a known
 *    folder's id) is walked too, to any depth (MAX_DEPTH), each folder once;
 *  - every custom workout from getWorkouts, grouped by whatever folder field it carries;
 *  - the partner schedule (getWorkoutSchedule);
 *  - and, as a net, every name found anywhere in any reply, with its path.
 * The log ends with the raw replies. walkWorkouts never throws: errors go in the log.
 */

const NAME_KEYS = ['name', 'title', 'workoutName', 'collectionName'];
const ID_KEYS = ['id', 'collectionId', 'collectionID', 'workoutId', 'workout_id'];
const CHILD_KEYS = ['collections', 'subCollections', 'subcollections', 'children', 'folders', 'items', 'workouts', 'entries'];
const FOLDER_FIELD = /collection|folder|parent|category|source|partner|provider|plan/i;
export const MAX_DEPTH = 6;
export const PAGE_SIZE = 100;   // Sauce asks for 100 per folder and doesn't page (zwift.mjs getWorkoutCollection)

const pick = (o, keys) => { for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k]; return null; };
const nameOf = o => (o && typeof o === 'object' ? pick(o, NAME_KEYS) : null);
const idOf = o => (o && typeof o === 'object' ? pick(o, ID_KEYS) : null);

/* The list in a reply: the reply itself if an array, else its first array (the shapes are undocumented). */
export function listOf(reply) {
    if (Array.isArray(reply)) return reply;
    if (!reply || typeof reply !== 'object') return [];
    for (const k of CHILD_KEYS.concat(['data', 'results'])) if (Array.isArray(reply[k])) return reply[k];
    return Object.values(reply).find(Array.isArray) || [];
}

/* A short one-line view of an object's fields (arrays as their length, long text cut). */
export function fieldsLine(o) {
    if (!o || typeof o !== 'object') return JSON.stringify(o);
    return Object.entries(o).map(([k, v]) => {
        if (Array.isArray(v)) return `${k}=[${v.length}]`;
        if (v && typeof v === 'object') return `${k}={${Object.keys(v).join(',')}}`;
        const s = String(v);
        return `${k}=${s.length > 60 ? `${s.slice(0, 57)}...` : s}`;
    }).join('  ');
}

/* Every {path, name} anywhere in a reply (any object with a name-like field). */
export function namesAnywhere(value, path = '', out = [], depth = 0) {
    if (depth > 20 || !value || typeof value !== 'object') return out;
    const n = nameOf(value);
    if (n != null && !Array.isArray(value)) out.push({path: path || '(top)', name: String(n), id: idOf(value)});
    for (const [k, v] of Object.entries(value)) {
        if (v && typeof v === 'object') namesAnywhere(v, Array.isArray(value) ? `${path}[${k}]` : `${path}.${k}`, out, depth + 1);
    }
    return out;
}

/* Does an entry inside a folder look like a folder itself? */
function looksLikeFolder(o, folderIds) {
    if (!o || typeof o !== 'object') return false;
    if (CHILD_KEYS.some(k => Array.isArray(o[k]))) return true;
    if (/collection|folder/i.test(String(o.type ?? o.kind ?? o.objectType ?? ''))) return true;
    const id = idOf(o);
    return id != null && folderIds.has(String(id)) && !o.workoutAssetUrl;
}

/*
 * rpc = Common.rpc (or a stand-in). Returns {text, lines, counts}. now: a Date for the header.
 */
export async function walkWorkouts(rpc, now = new Date()) {
    const lines = [];
    const raw = {};
    const log = (s = '') => lines.push(s);
    const tryRpc = async (name, ...args) => {
        try {
            return {ok: true, value: await rpc[name](...args)};
        } catch (e) {
            log(`  ! ${name}(${args.map(a => JSON.stringify(a)).join(', ')}) failed: ${(e && e.message) || e}`);
            return {ok: false, value: null};
        }
    };
    const counts = {folders: 0, workoutsInFolders: 0, allWorkouts: 0, scheduled: 0};

    log(`Free Ride Workout: every workout Zwift has for this login`);
    log(`Written ${now.toISOString()}`);
    log('');

    /* 1. Folders, walked to any depth. */
    log('=== Folders (getWorkoutCollections, then getWorkoutCollection(id) for each) ===');
    const top = await tryRpc('getWorkoutCollections');
    raw.collections = top.value;
    const topList = listOf(top.value);
    log(`${topList.length} top-level folder(s)${topList.length >= PAGE_SIZE ? ` (${PAGE_SIZE} = Sauce's page size: there may be more)` : ''}`);
    if (top.value && !Array.isArray(top.value)) log(`  reply fields: ${fieldsLine(top.value)}`);
    const folderIds = new Set(topList.map(idOf).filter(x => x != null).map(String));
    const walked = new Set();
    raw.folders = [];

    const walkFolder = async (folder, trail, depth) => {
        const name = nameOf(folder) ?? '(no name)';
        const id = idOf(folder);
        const here = [...trail, String(name)];
        const pad = '  '.repeat(depth);
        if (id != null && walked.has(String(id))) return;   // each folder once (a child also listed at the top)
        counts.folders++;
        log('');
        log(`${pad}[folder] ${here.join(' / ')}   id=${id ?? '(none)'}`);
        log(`${pad}  fields: ${fieldsLine(folder)}`);
        /* Lists the folder object carries itself. */
        const inline = [];
        for (const k of CHILD_KEYS) if (Array.isArray(folder[k]) && folder[k].length) inline.push(...folder[k]);
        let entries = inline;
        if (id != null) {
            walked.add(String(id));
            const r = await tryRpc('getWorkoutCollection', id);
            raw.folders.push({path: here.join(' / '), id, reply: r.value});
            if (r.value && !Array.isArray(r.value)) log(`${pad}  reply fields: ${fieldsLine(r.value)}`);
            const fetched = listOf(r.value);
            if (fetched.length >= PAGE_SIZE) log(`${pad}  ${fetched.length} entries = Sauce's page size: there may be more`);
            entries = fetched.concat(inline.filter(x => !fetched.includes(x)));
        }
        if (!entries.length) log(`${pad}  (empty)`);
        let shownShape = false;
        for (const e of entries) {
            if (looksLikeFolder(e, folderIds)) {
                if (depth + 1 > MAX_DEPTH) { log(`${pad}  [folder] ${nameOf(e)} (deeper than ${MAX_DEPTH}: not walked)`); continue; }
                await walkFolder(e, here, depth + 1);
                continue;
            }
            if (e && typeof e !== 'object') {
                /* A bare id: a folder if we know it, else a workout id. */
                if (folderIds.has(String(e))) {
                    const f = topList.find(x => String(idOf(x)) === String(e));
                    if (f) { await walkFolder(f, here, depth + 1); continue; }
                }
                log(`${pad}  - (id only) ${e}`);
                counts.workoutsInFolders++;
                continue;
            }
            if (!shownShape) { log(`${pad}  workout fields: ${fieldsLine(e)}`); shownShape = true; }
            log(`${pad}  - ${nameOf(e) ?? '(no name)'}   id=${idOf(e) ?? '(none)'}`);
            counts.workoutsInFolders++;
        }
    };
    for (const f of topList) await walkFolder(f, [], 0);

    /* 2. Every custom workout, whatever folder. */
    log('');
    log('=== All custom workouts (getWorkouts) ===');
    const all = await tryRpc('getWorkouts');
    raw.allWorkouts = all.value;
    const allList = listOf(all.value);
    counts.allWorkouts = allList.length;
    log(`${allList.length} workout(s)`);
    if (allList.length) log(`  workout fields: ${fieldsLine(allList[0])}`);
    const groupKeys = [...new Set(allList.flatMap(w => (w && typeof w === 'object' ? Object.keys(w) : [])))]
        .filter(k => FOLDER_FIELD.test(k));
    log(`  folder-like fields: ${groupKeys.length ? groupKeys.join(', ') : '(none)'}`);
    const groupOf = w => {
        const parts = groupKeys.map(k => {
            const v = w && w[k];
            if (v == null || v === '') return null;
            return `${k}=${typeof v === 'object' ? (nameOf(v) ?? idOf(v) ?? JSON.stringify(v)) : v}`;
        }).filter(Boolean);
        return parts.length ? parts.join(', ') : '(no folder field)';
    };
    const groups = new Map();
    for (const w of allList) {
        const g = groupOf(w);
        if (!groups.has(g)) groups.set(g, []);
        groups.get(g).push(w);
    }
    for (const [g, ws] of [...groups].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
        log('');
        log(`  [${g}] ${ws.length}`);
        for (const w of ws) log(`    - ${nameOf(w) ?? (typeof w === 'object' ? '(no name)' : w)}   id=${idOf(w) ?? '(none)'}`);
    }

    /* 3. The partner schedule. */
    log('');
    log('=== Schedule (getWorkoutSchedule) ===');
    const sched = await tryRpc('getWorkoutSchedule');
    raw.schedule = sched.value;
    const schedList = listOf(sched.value);
    counts.scheduled = schedList.length;
    if (sched.value && !Array.isArray(sched.value)) log(`  reply fields: ${fieldsLine(sched.value)}`);
    log(`${schedList.length} scheduled item(s)`);
    for (const s of schedList) log(`  - ${nameOf(s) ?? nameOf(s && s.workout) ?? '(no name)'}   ${fieldsLine(s)}`);

    /* 4. The net: every name anywhere. */
    log('');
    log('=== Every name found anywhere in the replies ===');
    for (const [k, v] of Object.entries(raw)) {
        for (const x of namesAnywhere(v, k)) log(`  ${x.path}: ${x.name}${x.id != null ? `   id=${x.id}` : ''}`);
    }

    log('');
    log(`Totals: ${counts.folders} folder(s) walked, ${counts.workoutsInFolders} workout(s) in folders, ` +
        `${counts.allWorkouts} from getWorkouts, ${counts.scheduled} scheduled`);
    log('');
    log('=== Raw replies ===');
    log(JSON.stringify(raw, null, 1));
    return {text: lines.join('\n') + '\n', lines, counts};
}
