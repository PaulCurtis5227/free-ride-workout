/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Zwift's workouts as a tree of folders to walk down (0.13.0; the user: "Descend the tree of the workouts"), read
 * through Sauce with its own Zwift login (no Zwift password here): rpc getWorkoutCollections (the folders),
 * getWorkoutCollection(id) (one folder's workouts, the first 100), getWorkouts (every workout Zwift lists for you) and
 * getWorkout(id) (one workout's .zwo, parsed by Sauce into the shape parseZwo gives: plan.mjs buildPlan reads it).
 *
 * Zwift's workout API is private and these replies are undocumented (Sauce marks them "subject to change"), so every
 * reader here is defensive: a list is the reply itself or the first list inside it; a folder may hold its folders and
 * workouts inline, or name its parent; anything holding a list is a folder. Every reply is kept (log) for Save raw.
 * The coach's TrainingPeaks workouts are NOT here: Zwift keeps them in the game's memory (see CLAUDE.md).
 *
 * Seen 2026-12-15 (0.13.1, the user's first Save raw): 42 folders, flat, {collectionId, collectionName,
 * numberOfWorkouts, sports: [{sportName}], position}; 15 of them RUNNING; a folder with 0 workouts answers 404
 * "no.workouts.in.collection"; workouts {workoutId, name, duration (seconds), sport, workoutAssetUrl, difficulty, …};
 * getWorkouts 954 (187 RUNNING). Shown: cycling only, empty folders left out, Zwift's order (position).
 */

const LIST_KEYS = ['collections', 'workouts', 'items', 'data', 'results', 'content'];
const FOLDER_KEYS = ['collections', 'subCollections', 'subcollections', 'children', 'folders', 'categories', 'plans'];
const WORKOUT_KEYS = ['workouts', 'items'];
const ID_KEYS = ['id', 'collectionId', 'workoutId'];
const NAME_KEYS = ['name', 'collectionName', 'workoutName', 'title', 'displayName', 'label'];
const PARENT_KEYS = ['parentId', 'parentCollectionId', 'parentCollection'];
// Zwift's "duration" is seconds (2 by 2: 1800, a 30-minute workout)
const SECONDS_KEYS = ['durationInSeconds', 'durationSeconds', 'durationSec', 'duration', 'totalDuration', 'totalDurationInSeconds'];
const COUNT_KEYS = ['numberOfWorkouts', 'workoutCount', 'numWorkouts'];

const pick = (o, keys) => {
    for (const k of keys) if (o && o[k] != null && o[k] !== '') return o[k];
    return null;
};
const isObj = x => !!x && typeof x === 'object' && !Array.isArray(x);
const objects = a => (Array.isArray(a) ? a.filter(isObj) : []);

/* The list in a reply: the reply itself, else the first list under a known key, else the first list at all. */
export function listOf(reply) {
    if (Array.isArray(reply)) return objects(reply);
    if (!isObj(reply)) return [];
    for (const k of LIST_KEYS) if (Array.isArray(reply[k])) return objects(reply[k]);
    return objects(Object.values(reply).find(Array.isArray));
}

const idOf = raw => {
    const v = pick(raw, ID_KEYS);
    return v == null || typeof v === 'object' ? null : String(v);
};
const nameOf = (raw, fallback) => String(pick(raw, NAME_KEYS) ?? fallback).trim() || fallback;
const parentOf = raw => {
    const v = pick(raw, PARENT_KEYS);
    return v == null ? null : String(isObj(v) ? pick(v, ID_KEYS) ?? '' : v) || null;
};

/* Lists held inside a folder's own record (its folders, its workouts), if Zwift sends them inline. */
function inlineOf(raw) {
    const folders = FOLDER_KEYS.flatMap(k => objects(raw[k]));
    const workouts = WORKOUT_KEYS.flatMap(k => objects(raw[k]));
    return folders.length || workouts.length ? {folders, workouts} : null;
}

/* The minutes a workout lasts, if its record says in seconds. */
function minutesOf(raw) {
    const s = Number(pick(raw, SECONDS_KEYS));
    return Number.isFinite(s) && s > 0 ? Math.round(s / 60) : null;
}

/* How many workouts a folder says it holds, or null. */
function countOf(raw) {
    const v = pick(raw, COUNT_KEYS);
    const n = v == null ? NaN : Number(v);
    return Number.isFinite(n) && n >= 0 ? n : null;
}

/* A run: its sport, or every one of its sports, says RUNNING (this mod is for the bike). Unknown = kept. */
export function isRunning(raw) {
    const names = [];
    if (raw.sport != null) names.push(String(isObj(raw.sport) ? raw.sport.sportName ?? '' : raw.sport));
    for (const x of Array.isArray(raw.sports) ? raw.sports : []) names.push(String(isObj(x) ? x.sportName ?? '' : x));
    return names.length > 0 && names.every(n => /run/i.test(n));
}

/* What's shown: no runs, no folder that says it's empty, in Zwift's order (position) where it gives one. */
export function shown(items) {
    const keep = items.filter(n => !isRunning(n.raw || {}) && !(n.kind === 'folder' && n.count === 0));
    const pos = n => Number(n.raw?.position);
    return keep.every(n => Number.isFinite(pos(n))) ? [...keep].sort((a, b) => pos(a) - pos(b)) : keep;
}

export const folderNode = (raw, fallback = 'Folder') => ({kind: 'folder', id: idOf(raw), name: nameOf(raw, fallback),
                                                          count: countOf(raw), inline: inlineOf(raw), sub: [], raw});
export const workoutNode = raw => ({kind: 'workout', id: idOf(raw), name: nameOf(raw, 'Workout'), minutes: minutesOf(raw), raw});

/* An item inside a folder: a folder if it holds a list or calls itself one, else a workout. */
export function nodeOf(raw) {
    const kind = String(raw.type ?? raw.kind ?? raw.objectType ?? '');
    if (inlineOf(raw) || (/collection|folder|category|plan/i.test(kind) && !/workout/i.test(kind))) return folderNode(raw);
    return workoutNode(raw);
}

/*
 * The top of the tree from the collections reply: every collection a folder; one that names a parent we have goes
 * inside that parent (sub), the rest at the top, in Zwift's order.
 */
export function topFolders(reply) {
    const all = listOf(reply).map(raw => folderNode(raw));
    const byId = new Map(all.filter(f => f.id != null).map(f => [f.id, f]));
    const top = [];
    for (const f of all) {
        const p = parentOf(f.raw);
        const parent = p != null && p !== f.id ? byId.get(p) : null;
        if (parent) parent.sub.push(f);
        else top.push(f);
    }
    return top;
}

export const ALL_WORKOUTS = 'All workouts';

/* Text for a node in the list ("Threshold 3x10 · 62 min", "Sweet Spot · 26"). */
export const nodeText = n => (n.kind === 'workout' ? (n.minutes ? `${n.name} · ${n.minutes} min` : n.name) :
                              n.count ? `${n.name} · ${n.count}` : n.name);

/* Zwift's answer for a folder with no workouts in it. */
const isEmptyFolder = e => /no\.workouts\.in\.collection|\[404\]/i.test(String((e && e.message) || e));

/*
 * The tree, walked a folder at a time and kept (each folder asked once). rpc = Common.rpc (a stand-in in tests).
 * log = every call and its reply or error, for Save raw.
 */
export class ZwiftTree {
    constructor(rpc, {now = () => Date.now()} = {}) {
        this.rpc = rpc;
        this.now = now;
        this.log = [];
        this.kids = new Map();
        this.top = null;
    }

    async _call(name, ...args) {
        const entry = {call: name, args, at: new Date(this.now()).toISOString()};
        this.log.push(entry);
        try {
            entry.reply = await this.rpc[name](...args);
            return entry.reply;
        } catch (e) {
            entry.error = String((e && e.message) || e);
            throw e;
        }
    }

    /* The top: Zwift's folders, then "All workouts" (every workout Zwift lists for you). */
    async root() {
        if (this.top) return this.top;
        let folders = [];
        let error = null;
        try {
            folders = topFolders(await this._call('getWorkoutCollections'));
        } catch (e) {
            error = e;
        }
        const all = {kind: 'folder', id: null, name: ALL_WORKOUTS, inline: null, sub: [], all: true, raw: null};
        if (error && !folders.length) {
            // nothing at all: say why (Sauce not logged in to Zwift, Zwift's API down) rather than an empty list
            try {
                await this.children(all);
            } catch {
                throw error;
            }
        }
        this.top = [...shown(folders), all];
        return this.top;
    }

    /* A folder's folders and workouts: inline ones, folders nested by parent, else asked of Zwift. */
    async children(folder) {
        const key = folder.all ? '*all' : `${folder.id}|${folder.name}`;
        if (this.kids.has(key)) return this.kids.get(key);
        let items;
        if (folder.all) {
            items = listOf(await this._call('getWorkouts')).map(workoutNode);
        } else if (folder.inline) {
            items = [...folder.sub, ...folder.inline.folders.map(raw => folderNode(raw)), ...folder.inline.workouts.map(nodeOf)];
        } else if (folder.id != null) {
            let list = [];
            try {
                list = listOf(await this._call('getWorkoutCollection', folder.id));
            } catch (e) {
                if (!isEmptyFolder(e)) throw e;   // 404 "no.workouts.in.collection" = an empty folder
            }
            items = [...folder.sub, ...list.map(nodeOf)];
        } else {
            items = [...folder.sub];
        }
        items = shown(items);
        this.kids.set(key, items);
        return items;
    }

    /* One workout, as Sauce parses it ({name, description, workout: [steps], totalDuration}). */
    async workout(node) {
        if (node.id == null) throw new Error(`Zwift gave "${node.name}" no id`);
        const w = await this._call('getWorkout', node.id);
        if (!w || !Array.isArray(w.workout) || !w.workout.length) throw new Error(`Zwift sent no steps for "${node.name}"`);
        if (!String(w.name ?? '').trim()) w.name = node.name;
        return w;
    }
}
