/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The workout window: today's workout from the coach (TrainingPeaks -> Zwift -> Sauce), ridden on any route while the
 * Garmin runs the same workout. It shows what the Garmin shows and more: time left in the step, where you are in
 * a repeat ("On 3/9", "3/5 · part 2/3"), the target from FTP, the step's average power, the cadence target,
 * the coach's notes (kept for their whole step; they vanish on the Garmin), the section's paragraph from the description (off by default: often stale),
 * a graph 2 min back and ahead, and what's next. Big buttons only (no keyboard mid-ride).
 *
 * The session (workout, clock, averages) is kept in localStorage, so a window reopen carries on where it was.
 * Publishes a small data object on BroadcastChannel CHANNEL for other windows (the DS Grid, later).
 */
import * as Common from '/pages/src/common.mjs';
import {buildPlan, parseZwo, positionAt, targetShown, cadenceText, atomLine, fmtTime, watts} from './plan.mjs';
import {WorkoutClock, StepPower, skipTarget, backTarget} from './clock.mjs';
import {drawGraph, SPAN_S} from './graph.mjs';
import {loadWorkoutList, todays, workoutLabel} from './workout-list.mjs';
import {walkWorkouts} from './workout-walk.mjs';
import {openFolder, chooseFolder, folderSupported, newestToday, withTimeout, FOLDER_POLL_MS} from './workout-folder.mjs';

/* the settings window says the workout folder changed: a setting, so the main window's 'set' event hears it */
export const FOLDER_CHANGED_KEY = 'folderChangedAt';

export const CHANNEL = 'free-ride-workout/v1';
const SESSION_KEY = 'free-ride-workout-session-v1';
const HISTORY_S = SPAN_S + 10;

export const SETTING_DEFAULTS = {
    ftpW: '',            // empty = Zwift's FTP (Sauce's athlete data)
    autoPause: true,
    showGraph: true,
    showDescriptionNotes: false,   // the description is often stale (copied from an older workout): the steps rule
    targetUnits: 'both', // targets in 'watts', 'pct' (of FTP: what the .zwo holds) or 'both' (watts big, percent small)
    // the look, as the Director Sportif's: see-through like Sauce's grid (mouse over shows the window), or a solid color
    themeOverride: 'transparent-dark',
    solidBackground: false,
    backgroundColor: '#00ff00',
    textScale: 100,      // percent (0.1.x kept a factor: 1 = 100%)
};

/* Text size in percent; a 0.1.x factor (0.6–2) read as one. */
export const textPercent = v => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 100;
    return n <= 3 ? Math.round(n * 100) : n;
};

/* Fill in missing settings one key at a time (never setDefault: it writes only into an empty store). */
function applyDefaults() {
    for (const [k, v] of Object.entries(SETTING_DEFAULTS)) Common.settingsStore.get(k, v);
    const s = Common.settingsStore.get();
    if (Number(s.textScale) > 0 && Number(s.textScale) <= 3) Common.settingsStore.set('textScale', textPercent(s.textScale));
    // Sauce read the theme before the default above was written
    if (s.themeOverride) document.documentElement.dataset.theme = s.themeOverride;
}

const $ = sel => document.querySelector(sel);

function loadSession() {
    try {
        return JSON.parse(localStorage.getItem(SESSION_KEY)) || null;
    } catch {
        return null;
    }
}

function saveSession(s) {
    try {
        localStorage.setItem(SESSION_KEY, JSON.stringify(s));
    } catch { /* a full or blocked store: the session just won't survive a reopen */ }
}

function download(name, text, type = 'application/json') {
    const url = URL.createObjectURL(new Blob([text], {type}));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
}

const stamp = () => new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);

export async function main() {
    Common.initInteractionListeners();
    applyDefaults();
    let settings = Common.settingsStore.get();

    const live = {power: null, cadence: null, speed: null, zwiftFtp: null, lastAt: 0};
    const list = {items: [], raw: null, errors: []};
    let session = loadSession();     // {key, label, workout, source, clock, power, history}
    let plan = null;
    let clock = new WorkoutClock();
    let stepPower = new StepPower();
    let history = [];
    let showDesc = false;
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;

    const ftp = () => {
        const own = Number(settings.ftpW);
        return own > 0 ? own : live.zwiftFtp;
    };

    function applyLook() {
        Common.setBackground(settings);
        document.documentElement.style.setProperty('--workout-scale', String(textPercent(settings.textScale) / 100));
        $('#graph').hidden = !settings.showGraph;
    }

    function useWorkout(workout, meta, restore = null) {
        plan = buildPlan(workout);
        clock = new WorkoutClock(restore?.clock);
        stepPower = new StepPower(restore?.power);
        history = restore?.history || [];
        session = {...meta, workout, clock: clock.state(), power: stepPower.state(), history};
        saveSession(session);
        showDesc = !clock.started && !!plan.description;
        render();
    }

    function persist() {
        if (!session) return;
        session.clock = clock.state();
        session.power = stepPower.state();
        session.history = history;
        saveSession(session);
    }

    /* ----- the workout list ----- */

    /*
     * The picker: the workout folder's .zwo files (TrainingPeaks downloads) first, then anything Zwift's web API
     * gives Sauce (today: nothing from TrainingPeaks; kept in case Zwift changes that). ask = may ask the rider to
     * OK the folder again (only from a button press).
     */
    async function reloadList(autoPick, ask = false) {
        $('#info').textContent = 'Reading your workouts…';
        const folder = await openFolder(ask);
        const got = await loadWorkoutList(Common.rpc);
        Object.assign(list, got, {folder, items: [...folder.items, ...got.items]});
        // no list to pick from (0.2.2, the user: "Do we need the No workouts found drop down"): the newest file saved
        // today loads by itself, Open .zwo opens any other; the folder is picked in settings
        const zwiftN = got.items.length;
        const fromZwift = zwiftN ? ` (${zwiftN} from Zwift)` : '';
        $('#info').textContent =
            folder.state === 'ok' ? (newestToday(folder.items) ? '' :
                `Nothing saved in ${folder.folder} today: download the workout's .zwo from TrainingPeaks into it${fromZwift}.`) :
            folder.state === 'ask' ? `Press Reload to open your workout folder (${folder.folder})${fromZwift}.` :
            folder.state === 'error' ? `Couldn't read your workout folder: ${folder.error}${fromZwift}.` :
            folderSupported() ? `Pick your workout folder in settings (right-click the top line, then the gear), then download the workout's .zwo from TrainingPeaks into it${fromZwift}.` :
            `This window can't open folders: use Open .zwo${fromZwift}.`;
        list.folderSig = folderSig(folder);
        if (autoPick && !(session && clock.started)) {
            // the newest download of today; Zwift's own list by its dates (never a folder file by its name's date:
            // downloaded days ahead, it may be stale)
            const today = newestToday(folder.items) || todays(got.items);
            if (today && String(today.id) !== String(session?.key)) await pickItem(today);
        }
    }

    const folderSig = f => (f.state === 'ok' ? f.items.map(i => i.key).join('|') : f.state);

    /* Until the ride starts, look in the folder now and then: a workout downloaded after the window opened loads. */
    let polling = false;
    setInterval(async () => {
        if (polling || (session && clock.started) || !list.folder || list.folder.state !== 'ok') return;
        polling = true;
        try {
            const f = await openFolder(false);
            if (f.state === 'ok' && folderSig(f) !== list.folderSig) await reloadList(true);
        } finally {
            polling = false;
        }
    }, FOLDER_POLL_MS);

    async function pickItem(item) {
        if (item && item.source === 'folder') {
            try {
                useWorkout(parseZwo(item.text), {key: item.key, label: workoutLabel(item), source: 'folder'});
                $('#info').textContent = '';
            } catch (e) {
                $('#info').textContent = `Couldn't read ${item.fileName}: ${(e && e.message) || e}`;
            }
            return;
        }
        if (!item || item.id == null) {
            $('#info').textContent = 'This entry has no workout id. Save raw data and send it to Claude.';
            return;
        }
        $('#info').textContent = `Loading ${item.name}…`;
        try {
            const workout = await Common.rpc.getWorkout(item.id);
            list.lastWorkout = workout;
            useWorkout(workout, {key: String(item.id), label: workoutLabel(item), source: 'zwift'});
            $('#info').textContent = '';
        } catch (e) {
            $('#info').textContent = `Sauce couldn't load workout ${item.id}: ${(e && e.message) || e}. Save raw data and send it to Claude.`;
        }
    }

    /* ----- buttons ----- */

    const now = () => Date.now();

    function seekTo(t, clearAvg) {
        const n = now();
        if (clearAvg) {
            const idx = plan.atoms.findIndex(a => a.startS >= t - 1e-6);
            if (idx >= 0) stepPower.clearFrom(idx);
        }
        clock.seek(n, t);
        stepPower.gap();
        history = history.filter(p => p.t < t);
        persist();
        render();
    }

    $('#start').addEventListener('click', () => {
        if (!plan) return;
        const n = now();
        if (clock.running) clock.pause(n);
        else clock.start(n);
        stepPower.gap();
        if (clock.running) showDesc = false;
        persist();
        render();
    });
    $('#skip').addEventListener('click', () => plan && seekTo(skipTarget(plan, clock.elapsed(now())), false));
    $('#back').addEventListener('click', () => plan && seekTo(backTarget(plan, clock.elapsed(now())), true));
    $('#minus5').addEventListener('click', () => plan && seekTo(Math.max(0, clock.elapsed(now()) - 5), false));
    $('#plus5').addEventListener('click', () => plan && seekTo(Math.min(plan.totalS, clock.elapsed(now()) + 5), false));
    $('#notes').addEventListener('click', () => {
        showDesc = !showDesc;
        render();
    });
    $('#restart').addEventListener('click', () => {
        if (!plan || clock.running) return;
        clock.reset();
        stepPower.reset();
        history = [];
        persist();
        render();
    });
    $('#reload').addEventListener('click', () => reloadList(!(session && clock.started), true));
    // a real button opens the hidden file input (0.2.1: a label drawn as a button showed as plain text in Sauce)
    $('#openZwo').addEventListener('click', () => $('#zwo').click());
    $('#zwo').addEventListener('change', async e => {
        // says what happened either way (0.2.3: picking the workout already shown looked like nothing happened)
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        if (clock.running) {
            $('#info').textContent = 'Pause first: a workout is running.';
            return;
        }
        try {
            const workout = parseZwo(await file.text());
            useWorkout(workout, {key: `file:${file.name}`, label: file.name, source: 'file'});
            $('#info').textContent = `Loaded ${plan ? plan.name : file.name} from ${file.name}.`;
        } catch (err) {
            $('#info').textContent = `Couldn't read ${file.name}: ${(err && err.message) || err}`;
        }
    });
    $('#walkLog').addEventListener('click', async () => {
        const btn = $('#walkLog');
        btn.disabled = true;
        $('#info').textContent = 'Looking in every workout folder…';
        try {
            const {text, counts} = await walkWorkouts(Common.rpc);
            download(`free-ride-workout-log-${stamp()}.txt`, text, 'text/plain');
            $('#info').textContent = `Saved the workout log: ${counts.folders} folder(s), ${counts.workoutsInFolders} workout(s) in them, ` +
                `${counts.allWorkouts} custom workout(s) in all. Send it to Claude.`;
        } finally {
            btn.disabled = false;
        }
    });
    $('#saveRaw').addEventListener('click', () => {
        download(`free-ride-workout-raw-${stamp()}.json`, JSON.stringify({
            saved: new Date().toISOString(), list: list.raw, errors: list.errors, items: list.items,
            workout: session?.workout ?? null, plan,
        }, null, 1));
    });

    /* ----- live data ----- */

    // Your Zwift FTP without riding (0.2.1; the user: "I am not seeing the target watts"): your profile from Sauce
    // (rpc getAthlete('self'), fetched from Zwift if Sauce hasn't got it yet). Live data only flows while you ride, and
    // with no FTP the targets fall back to percent. Asked again every 30 s until known.
    const askFtp = async () => {
        if (live.zwiftFtp) return;
        try {
            const a = await Common.rpc.getAthlete('self', {allowFetch: true});
            if (a && a.ftp > 0 && !live.zwiftFtp) {
                live.zwiftFtp = a.ftp;
                render();
            }
        } catch (e) {
            console.warn('FTP from your Zwift profile', e);
        }
    };
    askFtp();
    setInterval(askFtp, 30000);

    Common.subscribe('athlete/self', d => {
        const st = d && d.state;
        if (!st) return;
        const n = now();
        live.power = Number.isFinite(st.power) ? st.power : null;
        live.cadence = Number.isFinite(st.cadence) ? st.cadence : null;
        live.speed = Number.isFinite(st.speed) ? st.speed : null;
        live.lastAt = n;
        if (d.athlete && d.athlete.ftp > 0) live.zwiftFtp = d.athlete.ftp;
        if (!plan) return;
        if (settings.autoPause) {
            const did = clock.speed(n, live.speed);
            if (did) stepPower.gap();
        }
        if (clock.running) {
            const t = clock.elapsed(n);
            const pos = positionAt(plan, t);
            if (!pos.done && pos.atom) stepPower.add(n, pos.atom.i, live.power);
            if (live.power != null) history.push({t, w: live.power});
            while (history.length && history[0].t < t - HISTORY_S) history.shift();
        }
    });

    Common.settingsStore.addEventListener('set', ev => {
        settings = Common.settingsStore.get();
        // a new workout folder picked in the settings window
        if (ev && ev.data && ev.data.key === FOLDER_CHANGED_KEY) reloadList(!(session && clock.started));
        applyLook();
        render();
    });

    /* ----- drawing ----- */

    const canvas = $('#graph');
    function paintGraph(t) {
        if (!settings.showGraph || !plan) return;
        const r = canvas.getBoundingClientRect();
        const dpr = window.devicePixelRatio || 1;
        const w = Math.max(1, Math.round(r.width)), h = Math.max(1, Math.round(r.height));
        if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
            canvas.width = w * dpr;
            canvas.height = h * dpr;
        }
        const ctx = canvas.getContext('2d');
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawGraph(ctx, {w, h, plan, t, history, ftpW: ftp()});
    }

    let lastPublish = 0;
    function render() {
        const root = document.documentElement;
        root.classList.toggle('has-plan', !!plan);
        root.classList.toggle('running', clock.running);
        root.classList.toggle('auto-paused', !clock.running && clock.autoPaused);
        $('#start').textContent = clock.running ? 'Pause' : clock.started ? 'Resume' : 'Start';
        $('#desc').hidden = !(showDesc && plan && plan.description);
        $('#descText').textContent = plan ? plan.description : '';
        if (!plan) {
            $('#name').textContent = 'No workout loaded';
            return;
        }
        const n = now();
        const t = clock.elapsed(n);
        const pos = positionAt(plan, t);
        const f = ftp();
        $('#name').textContent = `${plan.name}${session?.source === 'file' ? ' (file)' : ''}`;
        $('#total').textContent = pos.done ? 'Done' : `${fmtTime(pos.totalLeftS)} left of ${fmtTime(plan.totalS)}`;
        if (pos.done) {
            $('#label').textContent = 'Workout done';
            $('#left').textContent = '0:00';
            $('#section').textContent = '';
            for (const id of ['#target', '#avg', '#cad', '#cadNow', '#next']) $(id).textContent = '';
        } else {
            const a = pos.atom;
            $('#label').textContent = a.label;
            $('#left').textContent = fmtTime(pos.leftS);
            $('#left').classList.toggle('soon', clock.running && pos.leftS <= 5);
            const b = pos.block;
            $('#section').textContent = b.kind === 'single' ? b.title :
                `${b.title} ${b.parts > 2 ? `(${b.parts} parts)` : ''} · ${fmtTime(pos.blockLeftS)} left in the set`;
            const shown = targetShown(a, pos.frac, f, settings.targetUnits);
            $('#target').textContent = shown.main;
            // watts asked for but no FTP known yet: say so rather than show percent without a word
            const wantW = settings.targetUnits !== 'pct' && !(f > 0) && a.fromFrac != null && a.kind !== 'free' && a.kind !== 'max';
            $('#targetSub').textContent = wantW ? 'no FTP: set it in settings' : shown.sub;
            const avg = stepPower.avg(a.i);
            $('#avg').textContent = avg != null ? `${avg}` : '–';
            const prev = a.i > 0 ? stepPower.avg(a.i - 1) : null;
            $('#avgSub').textContent = prev != null ? `last ${prev}` : '';
            $('#cad').textContent = cadenceText(a.cadence) || '–';
            $('#cadBox').classList.toggle('none', !a.cadence);
            const off = a.cadence && live.cadence != null &&
                (live.cadence < a.cadence.low - 5 || live.cadence > a.cadence.high + 5);
            $('#cadNow').textContent = live.cadence != null ? `you ${live.cadence}` : '';
            $('#cadBox').classList.toggle('off', !!off && clock.running);
            const nx = pos.next;
            $('#next').textContent = nx ? `Next: ${nx.label} · ${atomLine(nx, f, settings.targetUnits)}` : 'Next: the end';
        }
        $('#power').textContent = live.power != null && n - live.lastAt < 5000 ? `${Math.round(live.power)}` : '–';
        $('#note').textContent = pos.note ? pos.note.text : '';
        $('#note').hidden = !pos.note;
        const sn = !pos.done && settings.showDescriptionNotes && pos.block && pos.block.sectionNote;
        $('#sectionNote').textContent = sn || '';
        $('#sectionNote').hidden = !sn;
        paintGraph(t);

        if (channel && n - lastPublish >= 1000) {
            lastPublish = n;
            const a = pos.atom;
            channel.postMessage({
                v: 1, t: n, running: clock.running, started: clock.started, done: pos.done, workout: plan.name,
                label: a ? a.label : null, kind: a ? a.kind : null, set: pos.block ? pos.block.title : null,
                rep: a?.rep ?? null, reps: a?.reps ?? null, part: a?.part ?? null, parts: a?.parts ?? null,
                leftS: pos.leftS, targetW: watts(pos.frac, f), targetFrac: pos.frac, cadence: a?.cadence ?? null,
                avgW: a ? stepPower.avg(a.i) : null, note: pos.note ? pos.note.text : null,
                next: pos.next ? pos.next.label : null,
            });
        }
    }

    applyLook();
    if (session && session.workout) {
        useWorkout(session.workout, {key: session.key, label: session.label, source: session.source}, session);
    } else {
        render();
    }
    setInterval(render, 250);
    setInterval(persist, 2000);
    window.addEventListener('beforeunload', persist);
    reloadList(true);
}

export async function settingsMain() {
    Common.initInteractionListeners();
    applyDefaults();
    await Common.initSettingsForm('#configForm')();
    // the workout folder: picked once (the window's Folder… button until 0.2.2)
    const name = document.querySelector('#folderName');
    // what the folder holds, or the step it stopped at (0.2.3: in Sauce a pick showed nothing at all)
    const showFolder = async () => {
        if (!folderSupported()) {
            name.textContent = "this window can't open folders: use Open .zwo";
            return;
        }
        let f;
        try {
            f = await withTimeout(openFolder(false), 10000, 'reading the folder');
        } catch (e) {
            name.textContent = `couldn't read the folder: ${(e && e.message) || e}`;
            return;
        }
        const today = f.state === 'ok' ? newestToday(f.items) : null;
        name.textContent =
            f.state === 'none' ? 'none yet' :
            f.state === 'ask' ? `${f.folder} (the workout window asks for it: press Reload there)` :
            f.state === 'error' ? `${f.folder || 'the folder'}: ${f.error}` :
            `${f.folder}: ${f.items.length} .zwo file(s)${today ? `, today's: ${today.name}` : ', none saved today'}`;
    };
    // One picker at a time: a second press while one is open fails "File picker already active". Downloads itself is
    // refused by Chromium: a folder inside it is fine.
    let picking = false;
    const OPEN_NOTE = "the folder picker is still open: finish or cancel it first";
    document.querySelector('#chooseFolder').addEventListener('click', async ev => {
        ev.preventDefault();
        if (picking) {
            name.textContent = OPEN_NOTE;
            return;
        }
        picking = true;
        try {
            const got = await chooseFolder(text => { name.textContent = text; });
            if (got) {
                Common.settingsStore.set(FOLDER_CHANGED_KEY, Date.now());
                await showFolder();
            }
        } catch (e) {
            const msg = (e && e.message) || String(e);
            name.textContent = /already active/i.test(msg) ? OPEN_NOTE :
                /system files|not allowed|security/i.test(msg) ? "that folder can't be opened (Downloads itself can't): pick or make a folder inside it" :
                `couldn't open a folder: ${msg}`;
        } finally {
            picking = false;
        }
    });
    await showFolder();
}
