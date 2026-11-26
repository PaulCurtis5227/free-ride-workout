/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The workout folder: Zwift keeps TrainingPeaks workouts in memory only (no file, nothing in Zwift's web API that
 * Sauce reads), so the rider downloads the workout's .zwo from TrainingPeaks into a folder of their choice. The rider
 * picks that folder once (Chromium's folder access: showDirectoryPicker); the handle is kept in IndexedDB, so the
 * mod lists the folder's .zwo files on every open (and every FOLDER_POLL_MS until the ride starts). The workout to
 * ride is the newest file saved today (newestToday): the rider downloads it minutes before, since the coach's plan
 * changes. The list shows each file under its day: the date TrainingPeaks puts in its file names
 * ("YYYY-MM-DD_NAME.zwo"), else the day it was saved (approximate).
 *
 * Reading a remembered folder may need the rider's OK again after a restart (Chromium asks only from a button
 * press): openFolder(false) never asks, openFolder(true) may.
 */
import {parseZwo} from './plan.mjs';
import {localDate} from './workout-list.mjs';

const DB = 'free-ride-workout';
const STORE = 'handles';
const KEY = 'workoutFolder';
export const FOLDER_POLL_MS = 15000;

/* The planned day in a TrainingPeaks file name ("2026-11-27_VO2MAXTABA.zwo"), else null. */
export function zwoDate(fileName) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[_\s-]/.exec(String(fileName || ''));
    return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

/*
 * Picker items from the folder's files: [{source: 'folder', key, id, fileName, name, date, approx, text}] oldest
 * first. files = [{name, lastModified, text}] (text: the file's content).
 */
export function folderItems(files) {
    const out = [];
    for (const f of files) {
        if (!/\.zwo$/i.test(f.name)) continue;
        let name = f.name.replace(/\.zwo$/i, '');
        try {
            const w = parseZwo(f.text);
            if (w && w.name && String(w.name).trim()) name = String(w.name).trim();
        } catch { /* a broken file still lists under its file name; loading it reports the problem */ }
        const planned = zwoDate(f.name);
        const saved = Number.isFinite(f.lastModified) ? localDate(f.lastModified) : null;
        const key = `folder:${f.name}@${f.lastModified ?? ''}`;   // a re-download under the same name is a new workout
        out.push({source: 'folder', key, id: key, fileName: f.name, name,
                  date: planned || saved, approx: !planned && !!saved, savedAt: f.lastModified ?? null, text: f.text});
    }
    return out.sort((a, b) => ((a.date || '0000') < (b.date || '0000') ? -1 : (a.date || '0000') > (b.date || '0000') ? 1 :
                               a.fileName < b.fileName ? -1 : 1));
}

/*
 * The workout to ride: the newest file saved today (the rider downloads it minutes before the ride; plans change, so a
 * week's downloads go stale). Its name doesn't matter ("a.zwo", "a (1).zwo", TrainingPeaks' own). Null if nothing
 * was saved today.
 */
export function newestToday(items, now = new Date()) {
    const today = localDate(now.getTime());
    let best = null;
    for (const it of items) {
        if (it.source !== 'folder' || !Number.isFinite(it.savedAt) || localDate(it.savedAt) !== today) continue;
        if (!best || it.savedAt > best.savedAt) best = it;
    }
    return best;
}

/* ----- the remembered folder (IndexedDB holds the handle; localStorage can't) ----- */

function idb() {
    return new Promise((resolve, reject) => {
        const req = indexedDB.open(DB, 1);
        req.onupgradeneeded = () => req.result.createObjectStore(STORE);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
    });
}

async function idbDo(mode, fn) {
    const db = await idb();
    try {
        return await new Promise((resolve, reject) => {
            const tx = db.transaction(STORE, mode);
            const req = fn(tx.objectStore(STORE));
            req.onsuccess = () => resolve(req.result);
            req.onerror = () => reject(req.error);
        });
    } finally {
        db.close();
    }
}

export const folderSupported = () => typeof globalThis.showDirectoryPicker === 'function' && typeof indexedDB !== 'undefined';

/* A step that may never answer inside Sauce (Electron): fails after ms with what it was doing. */
export function withTimeout(promise, ms, what) {
    let timer;
    return Promise.race([promise, new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${what}: no answer after ${Math.round(ms / 1000)} s`)), ms);
    })]).finally(() => clearTimeout(timer));
}

/*
 * Ask the rider for the folder (from a button press) and remember it. Returns the handle, or null if the picker came
 * back with nothing (cancelled, or a folder Chromium refuses, like Downloads itself). step(text): each step as it goes,
 * for the settings window to show (0.2.3: in Sauce, picking a folder showed nothing at all, so where it stopped is
 * unknown).
 */
export async function chooseFolder(step = () => {}) {
    let handle;
    step('picker open…');
    try {
        handle = await globalThis.showDirectoryPicker({id: 'free-ride-workout', mode: 'read', startIn: 'downloads'});
    } catch (e) {
        if (e && e.name === 'AbortError') {
            step('the picker came back with no folder (cancelled, or a folder that can\'t be opened, like Downloads itself)');
            return null;
        }
        throw e;
    }
    step(`picked "${handle && handle.name}"; saving…`);
    await withTimeout(idbDo('readwrite', s => s.put(handle, KEY)), 5000, 'saving the folder');
    step(`saved "${handle.name}"; reading it…`);
    return handle;
}

export async function forgetFolder() {
    await idbDo('readwrite', s => s.delete(KEY));
}

/*
 * The remembered folder's workouts: {state: 'none' | 'ask' | 'ok' | 'error', folder, items, error}. 'ask' = the
 * folder is remembered but needs the rider's OK (call again with ask = true from a button press).
 */
export async function openFolder(ask) {
    if (!folderSupported()) return {state: 'none', items: []};
    let handle;
    try {
        handle = await idbDo('readonly', s => s.get(KEY));
    } catch (e) {
        return {state: 'error', items: [], error: (e && e.message) || String(e)};
    }
    if (!handle) return {state: 'none', items: []};
    try {
        let perm = await withTimeout(handle.queryPermission({mode: 'read'}), 5000, 'checking the folder permission');
        if (perm !== 'granted' && ask) perm = await withTimeout(handle.requestPermission({mode: 'read'}), 60000, 'asking for the folder permission');
        if (perm !== 'granted') return {state: 'ask', folder: handle.name, items: []};
        const files = [];
        for await (const entry of handle.values()) {
            if (entry.kind !== 'file' || !/\.zwo$/i.test(entry.name)) continue;
            const file = await entry.getFile();
            if (file.size > 1e6) continue;   // not a workout
            files.push({name: entry.name, lastModified: file.lastModified, text: await file.text()});
        }
        return {state: 'ok', folder: handle.name, items: folderItems(files)};
    } catch (e) {
        return {state: 'error', folder: handle.name, items: [], error: (e && e.message) || String(e)};
    }
}
