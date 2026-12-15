/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The workout window: today's workout from the coach (a .zwo downloaded from TrainingPeaks, Open .zwo), ridden on any route while the
 * Garmin runs the same workout. It shows what the Garmin shows and more: time left in the step, where you are in
 * a repeat ("On 3/9", "3/5 · part 2/3"), the target from FTP, the step's average power, the cadence target,
 * the coach's notes (kept for their whole step; they vanish on the Garmin), the section's paragraph from the description (off by default: often stale),
 * a graph 2 min back and ahead, and what's next. Big buttons only (no keyboard mid-ride).
 *
 * The session (workout, clock, averages) is kept in localStorage, so a window reopen carries on where it was.
 * Publishes a small data object on BroadcastChannel CHANNEL for other windows (the DS Grid, later).
 */
import * as Common from '/pages/src/common.mjs';
import {buildPlan, parseZwo, positionAt, targetShown, cadenceText, atomLine, fmtTime, watts, powerRange, cadenceRange,
        outside} from './plan.mjs';
import {WorkoutClock, StepPower, RollingPower, skipTarget, backTarget} from './clock.mjs';
import {drawGraph, SPAN_S} from './graph.mjs';
import {fitWorkout, combineWorkout, sameWorkoutFiles} from './fit-workout.mjs';
import {StepCaller, Speaker} from './voice.mjs';
import {ZwiftTree, nodeText, ALL_WORKOUTS} from './zwift-tree.mjs';

export const CHANNEL = 'free-ride-workout/v1';
const SESSION_KEY = 'free-ride-workout-session-v1';
const HISTORY_S = SPAN_S + 10;
const NO_DATA_PAUSE_S = 5;
const PAIR_WITHIN_MIN = 30;   // the .fit and .zwo opened one after the other: within this long

export const SETTING_DEFAULTS = {
    // 0.13.0 (the user: "Make the ftp a selection. Use zwift, or use mod. Put it in settings"): the targets' FTP from
    // your Zwift profile (Sauce's athlete data) or the mod's own number (ftpW)
    ftpSource: 'zwift',
    ftpW: '',
    autoPause: false,    // 0.12.0 (the user, 2026-12-10: "The garmin keeps going no matter what"): off, so the two stay together
    showGraph: true,
    showDescriptionNotes: false,   // the description is often stale (copied from an older workout): the steps rule
    colorAvg: true,      // the step average red under the range, yellow over it (0.5.0)
    colorPower: true,    // your power the same
    colorCadence: true,  // your cadence the same (was: the box orange 5 rpm off)
    voiceCues: true,     // 0.7.0: each step said as it starts, a heads-up before the change, the end
    voiceHeadsUpS: 10,   // seconds before a change for the heads-up; 0 = none
    voiceNotes: true,    // the coach's notes read out as they show
    voiceChime: true,
    voicePeaks: true,    // 0.11.0: after a step under 30 s (a sprint jump), its peak power and cadence said    // a chime first: it cuts through music where a voice doesn't
    targetUnits: 'both', // targets in 'watts', 'pct' (of FTP: what the .zwo holds) or 'both' (watts big, percent small)
    // the look, as the Director Sportif's: see-through like Sauce's grid (mouse over shows the window), or a solid color
    themeOverride: 'transparent-dark',
    solidBackground: false,
    backgroundColor: '#00ff00',
    textScale: 100,      // percent (0.1.x kept a factor: 1 = 100%)
    fitHeight: true,     // 0.9.0: the window's height follows what's shown (the buttons at the top go when riding)
};

/* Text size in percent; a 0.1.x factor (0.6–2) read as one. */
export const textPercent = v => {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return 100;
    return n <= 3 ? Math.round(n * 100) : n;
};

/* Fill in missing settings one key at a time (never setDefault: it writes only into an empty store). */
function applyDefaults() {
    // 0.13.0: an FTP typed in before the choice existed was the mod's FTP in use: keep using it
    const before = Common.settingsStore.get();
    if (before && before.ftpSource == null) Common.settingsStore.set('ftpSource', Number(before.ftpW) > 0 ? 'mod' : 'zwift');
    for (const [k, v] of Object.entries(SETTING_DEFAULTS)) Common.settingsStore.get(k, v);
    const s = Common.settingsStore.get();
    if (Number(s.textScale) > 0 && Number(s.textScale) <= 3) Common.settingsStore.set('textScale', textPercent(s.textScale));
    // 0.12.0: auto pause off once for everyone (it was on by default; a stored true would keep it on), yours to turn on again
    if (!s.autoPauseOff012) {
        Common.settingsStore.set('autoPause', false);
        Common.settingsStore.set('autoPauseOff012', true);
    }
    // Sauce read the theme before the default above was written
    if (s.themeOverride) document.documentElement.dataset.theme = s.themeOverride;
}

const $ = sel => document.querySelector(sel);

/* A number's box marked 'low' (under the range) or 'high' (over it), or neither. */
function mark(sel, level) {
    const el = $(sel);
    if (!el) return;
    el.classList.toggle('low', level === 'low');
    el.classList.toggle('high', level === 'high');
}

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
    const power3s = new RollingPower();   // what Power is colored by; the number shown stays live
    const cadence3s = new RollingPower();   // the same for Cadence (0.6.0)
    let session = loadSession();     // {key, label, workout, source, clock, power, history}
    let plan = null;
    let clock = new WorkoutClock();
    let stepPower = new StepPower();
    let history = [];
    let showDesc = false;
    const caller = new StepCaller();
    const speaker = new Speaker();
    const say = text => settings.voiceCues && speaker.say(text, {chime: settings.voiceChime !== false});
    const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(CHANNEL) : null;

    const ftp = () => {
        if (settings.ftpSource === 'mod') {
            const own = Number(settings.ftpW);
            return own > 0 ? own : null;
        }
        return live.zwiftFtp;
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
        caller.reset();
        render();
    }

    function persist() {
        if (!session) return;
        session.clock = clock.state();
        session.power = stepPower.state();
        session.history = history;
        saveSession(session);
    }

    /* ----- the workout: a .fit and / or .zwo you open ----- */

    /*
     * 0.3.0 (the user: "go with 2"): the rider downloads the coach's .zwo from TrainingPeaks into Downloads as usual,
     * then Open .zwo (one click and a double-click; no drag and drop: the user). The workout folder is gone: inside
     * Sauce the folder picker hung on Downloads (Chromium protects it, and Sauce has no answer for that request), and a
     * folder of its own would move the browser's save location. Zwift's own list is gone too: Zwift keeps the coach's
     * workouts in memory, where Sauce can't read them.
     */
    /*
     * 0.4.0 (the user: "User selects either fit, or zwo"): pick the .fit, the .zwo, or both (Shift+click: TrainingPeaks
     * names them alike, so they sit together). A page can't look for the other file itself. Both = the .fit's steps (the
     * Garmin's ranges, names, cadence) with the .zwo's notes; one alone says what the other would add.
     */
    const HINT = "Zwift workouts: pick one from Zwift's folders. A coach's workout from TrainingPeaks: download it as a .fit and a .zwo, then press Open workout and pick one, then Open workout again for the other (or both at once).";

    async function loadFiles(files) {
        const list = [...(files || [])];
        if (!list.length) return;
        if (clock.running) {
            $('#info').textContent = 'Pause first: a workout is running.';
            return;
        }
        const fitFile = list.find(f => /\.fit$/i.test(f.name));
        const zwoFile = list.find(f => /\.(zwo|xml)$/i.test(f.name));
        const names = [fitFile, zwoFile].filter(Boolean).map(f => f.name);
        if (!names.length) {
            $('#info').textContent = `${list[0].name} isn't a workout: pick the .fit and / or the .zwo from TrainingPeaks.`;
            return;
        }
        try {
            let zwo = zwoFile ? parseZwo(await zwoFile.text()) : null;
            let fit = fitFile ? fitWorkout(new Uint8Array(await fitFile.arrayBuffer())) : null;
            let fitName = fitFile?.name ?? null, zwoName = zwoFile?.name ?? null;
            // one file now and the other half opened before (0.6.0): the two together, as if picked at once
            // only a half opened within PAIR_WITHIN_MIN (0.11.1: yesterday's .zwo paired with today's .fit of the same name)
            const p = session?.parts && Date.now() - (session.parts.at || 0) < PAIR_WITHIN_MIN * 60000 ? session.parts : null;
            let paired = false;
            if (p && !fit && zwo && p.fit && sameWorkoutFiles(p.fitName, zwoName, p.fit.name, zwo.name)) {
                fit = p.fit;
                fitName = p.fitName;
                paired = true;
            } else if (p && fit && !zwo && p.zwo && sameWorkoutFiles(p.zwoName, fitName, p.zwo.name, fit.name)) {
                zwo = p.zwo;
                zwoName = p.zwoName;
                paired = true;
            }
            const zwoPlan = zwo ? buildPlan(zwo) : null;
            const {workout, from, warnings} = combineWorkout({fit, zwo, zwoPlan, ftpW: ftp()});
            const both = [fitName, zwoName].filter(Boolean);
            const parts = {fit, fitName, zwo, zwoName, at: Date.now()};
            const meta = {key: `file:${both.join('+')}`, label: both.join(' + '), source: 'file', parts};
            // a file opened = the workout from its start (0.11.1; the user: "Reloading file should automatically start at
            // the beginning"): the clock carried over from the other half kept yesterday's finished ride
            useWorkout(workout, meta);
            const what = from === 'both' ? "from the .fit (targets as on your Garmin) and the .zwo (the coach's notes)" :
                from === 'fit' ? `from ${fitName}: no coach's notes yet (open the .zwo too to add them)` :
                `from ${zwoName}: targets are TrainingPeaks' middle values, no ranges yet (open the .fit too for your Garmin's)`;
            $('#info').textContent = `Loaded ${plan ? plan.name : both[0]} ${what}.` +
                (warnings.length ? ` Note: ${warnings.join('; ')}.` : '');
        } catch (err) {
            $('#info').textContent = `Couldn't read ${names.join(' + ')}: ${(err && err.message) || err}`;
        }
    }

    /* ----- Zwift's workouts, a folder at a time (0.13.0; the user: "Descend the tree of the workouts") ----- */

    const tree = new ZwiftTree(Common.rpc);
    let treePath = [];   // the folders walked down; [] = the top
    let treeBusy = false;

    function treeMessage(text) {
        const list = $('#treeList');
        list.replaceChildren();
        const m = document.createElement('div');
        m.className = 'tree-msg';
        m.textContent = text;
        list.append(m);
        fitHeight();
    }

    function treeShow(items) {
        const list = $('#treeList');
        list.replaceChildren();
        for (const n of items) {
            const b = document.createElement('button');
            const icon = document.createElement('ms');
            icon.textContent = n.kind === 'folder' ? 'folder' : 'directions_bike';
            const name = document.createElement('span');
            name.className = 'tree-name';
            name.textContent = nodeText(n);
            b.append(icon, name);
            if (n.kind === 'folder') {
                const go = document.createElement('ms');
                go.textContent = 'chevron_right';
                b.append(go);
            }
            b.title = n.kind === 'folder' ? `Open ${n.name}` : `Load ${n.name}`;
            b.addEventListener('click', () => (n.kind === 'folder' ? treeOpen([...treePath, n]) : treeLoad(n)));
            list.append(b);
        }
        if (!items.length) treeMessage('Nothing in this folder.');
        fitHeight();
    }

    async function treeOpen(path) {
        if (treeBusy) return;
        treeBusy = true;
        treePath = path;
        $('#treeUp').disabled = !path.length;
        $('#treePath').textContent = ['Zwift workouts', ...path.map(f => f.name)].join(' › ');
        treeMessage('Asking Zwift…');
        try {
            treeShow(path.length ? await tree.children(path.at(-1)) : await tree.root());
        } catch (e) {
            treeMessage(`Zwift didn't answer: ${(e && e.message) || e}. Sauce needs its Zwift login (Sauce's settings).`);
        } finally {
            treeBusy = false;
        }
    }

    async function treeLoad(node) {
        if (clock.running) {
            $('#info').textContent = 'Pause first: a workout is running.';
            return;
        }
        if (treeBusy) return;
        treeBusy = true;
        $('#info').textContent = `Loading ${node.name}…`;
        try {
            const w = await tree.workout(node);
            const where = treePath.map(f => f.name).filter(n => n !== ALL_WORKOUTS).join(' › ');
            useWorkout(w, {key: `zwift:${node.id}`, label: where ? `${where} › ${node.name}` : node.name, source: 'zwift'});
            $('#tree').hidden = true;
            $('#info').textContent = `Loaded ${plan ? plan.name : node.name} from Zwift.`;
        } catch (e) {
            $('#info').textContent = `Couldn't load ${node.name}: ${(e && e.message) || e}`;
        } finally {
            treeBusy = false;
            render();
        }
    }

    $('#zwiftOpen').addEventListener('click', () => {
        const open = $('#tree').hidden;
        $('#tree').hidden = !open;
        if (open) treeOpen(treePath);
        else fitHeight();
    });
    $('#treeUp').addEventListener('click', () => treePath.length && treeOpen(treePath.slice(0, -1)));
    $('#treeClose').addEventListener('click', () => {
        $('#tree').hidden = true;
        fitHeight();
    });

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
        if (!plan || clock.elapsed(now()) >= plan.totalS) return;   // done: Back or Restart first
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
    $('#descToggle').addEventListener('click', () => {
        showDesc = !showDesc;
        render();
    });
    $('#restart').addEventListener('click', () => {
        if (!plan || clock.running) return;
        clock.reset();
        stepPower.reset();
        caller.reset();
        history = [];
        persist();
        render();
    });
    // a real button opens the hidden file input (0.2.1: a label drawn as a button showed as plain text in Sauce);
    // says what happened either way (0.2.3: picking the workout already shown looked like nothing happened)
    $('#openZwo').addEventListener('click', () => $('#zwo').click());
    $('#zwo').addEventListener('change', e => {
        const files = [...(e.target.files || [])];
        e.target.value = '';
        loadFiles(files);
    });
    $('#saveRaw').addEventListener('click', () => {
        download(`free-ride-workout-raw-${stamp()}.json`, JSON.stringify({
            saved: new Date().toISOString(), label: session?.label ?? null, workout: session?.workout ?? null, plan,
            // every reply from Zwift's workout list this window got (0.13.0): their shapes are undocumented
            zwift: tree.log,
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
        power3s.add(n, live.power);
        live.cadence = Number.isFinite(st.cadence) ? st.cadence : null;
        cadence3s.add(n, live.cadence);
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
            if (!pos.done && pos.atom) stepPower.add(n, pos.atom.i, live.power, live.cadence);
            if (live.power != null) history.push({t, w: live.power});
            while (history.length && history[0].t < t - HISTORY_S) history.shift();
        }
    }, {persistent: true});   // 0.11.2: Sauce suspends a hidden window's subscriptions (Hide all windows, minimize), so
                              // no data for 5 s auto-paused the clock and the hidden time was lost (the user, 2026-12-10)

    Common.settingsStore.addEventListener('set', () => {
        settings = Common.settingsStore.get();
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
        // a .fit's fractions are of TrainingPeaks' FTP: your power is drawn against the same
        drawGraph(ctx, {w, h, plan, t, history, ftpW: plan.ftpW || ftp()});
    }

    /*
     * The window's height fitted to what it shows (0.9.0; the user: Start hid the buttons at the top "but does not
     * reclaim the space"): fitted when the layout changes (Start / Pause, the description, a note, the graph, the
     * width), only taller while riding (a note that goes doesn't make the window jump), your width kept. Not while the
     * title bar is down.
     */
    let fitKey = null, fitH = null, fitRunning = null;
    function fitHeight() {
        if (settings.fitHeight === false || !window.isElectron) return;
        const doc = document.documentElement;
        if (doc.classList.contains('settings-mode')) return;
        const key = [clock.running, !!plan, showDesc, !$('#desc').hidden, !$('#note').hidden, !$('#sectionNote').hidden,
                     $('#info').textContent !== '', !$('#tree').hidden, $('#treeList').childElementCount, settings.showGraph, settings.textScale, Math.round(window.innerWidth / 8)].join('|');
        if (key === fitKey) return;
        fitKey = key;
        doc.classList.add('measuring');
        const app = $('#app');
        const h = app.getBoundingClientRect().bottom + parseFloat(getComputedStyle(doc).paddingBottom || 0);
        doc.classList.remove('measuring');
        const zoom = window.innerWidth > 0 && window.outerWidth > 0 ? window.outerWidth / window.innerWidth : 1;
        let want = Math.ceil(h * zoom);
        // riding on (not just started): only taller
        if (clock.running && fitRunning === true && fitH && want < fitH) want = fitH;
        fitRunning = clock.running;
        if (fitH && Math.abs(want - window.outerHeight) < 2) return;
        fitH = want;
        Promise.resolve().then(() => Common.rpc.resizeOwnWindow(window.outerWidth, want, {constrainToDisplay: true}))
            .catch(e => console.warn('window resize failed', e));
    }

    let lastPublish = 0;
    function render() {
        const root = document.documentElement;
        // the end of the workout stops the clock (0.7.0; the user: "when the workout end things should auto stop")
        if (plan && clock.running && clock.elapsed(now()) >= plan.totalS) {
            const n = now();
            clock.pause(n);
            clock.seek(n, plan.totalS);
            stepPower.gap();
            persist();
            say('Workout done.');
        }
        // auto pause with no data (0.10.0; the user: "Why wouldn't it pause when I am not connected to zwift?"): no
        // state from Zwift for NO_DATA_PAUSE_S = stopped, paused back at the last state; riding again resumes it
        if (plan && clock.running && settings.autoPause && now() - live.lastAt > NO_DATA_PAUSE_S * 1000) {
            clock.pause(Math.max(live.lastAt, 0), true);
            stepPower.gap();
            persist();
        }
        const finished = !!plan && clock.started && clock.elapsed(now()) >= plan.totalS;
        root.classList.toggle('has-plan', !!plan);
        root.classList.toggle('running', clock.running);
        root.classList.toggle('auto-paused', !clock.running && clock.autoPaused);
        $('#start').textContent = finished ? 'Done' : clock.running ? 'Pause' : clock.started ? 'Resume' : 'Start';
        $('#start').disabled = finished;
        $('#desc').hidden = !(plan && plan.description);
        $('#descText').hidden = !showDesc;
        $('#desc').classList.toggle('open', showDesc);
        $('#descCaret').textContent = showDesc ? 'expand_less' : 'expand_more';
        $('#descText').textContent = plan ? plan.description : '';
        if (!plan) {
            $('#name').textContent = 'No workout loaded';
            return;
        }
        const n = now();
        const t = clock.elapsed(n);
        const pos = positionAt(plan, t);
        const f = ftp();
        $('#name').textContent = `${plan.name}${session?.source === 'file' ? ' (file)' : session?.source === 'zwift' ? ' (Zwift)' : ''}`;
        $('#total').textContent = pos.done ? 'Done' : `${fmtTime(pos.totalLeftS)} left of ${fmtTime(plan.totalS)}`;
        if (pos.done) {
            $('#label').textContent = 'Workout done';
            $('#left').textContent = '0:00';
            $('#section').textContent = '';
            for (const id of ['#target', '#avg', '#avgSub', '#cadNow', '#powerMax', '#cadMax', '#next']) $(id).textContent = '';
            for (const id of ['#avgBox', '#powerBox', '#cadBox']) mark(id, null);
        } else {
            const a = pos.atom;
            $('#label').textContent = a.label;
            $('#left').textContent = fmtTime(pos.leftS);
            $('#left').classList.toggle('soon', clock.running && pos.leftS <= 5);
            const b = pos.block;
            $('#section').textContent = b.kind === 'single' ? b.title :
                `${b.title} ${b.parts > 2 ? `(${b.parts} parts)` : ''} · ${fmtTime(pos.blockLeftS)} left in the set`;
            const shown = targetShown(a, pos.frac, f, settings.targetUnits);
            // the target under your power (0.8.0; the user: "the target range should go under the power meter")
            // watts asked for but no FTP known yet: say so rather than show percent without a word
            const wantW = settings.targetUnits !== 'pct' && !(f > 0) && a.lowW == null && a.fromFrac != null && a.kind !== 'free' && a.kind !== 'max';
            $('#target').textContent = wantW ? (settings.ftpSource === 'mod' ? 'no FTP: type yours in settings' : 'no FTP from Zwift yet') :
                shown.main ? `target ${shown.main}${shown.sub ? ` · ${shown.sub.replace(/ FTP$/, '')}` : ''}` : 'no target';
            const avg = stepPower.avg(a.i);
            $('#avg').textContent = avg != null ? `${avg}` : '–';
            const prev = a.i > 0 ? stepPower.avg(a.i - 1) : null;
            $('#avgSub').textContent = prev != null ? `last ${prev}` : '';
            // your cadence big, the step's target under it (0.6.0; the user: the field was blank with no target)
            $('#cadNow').textContent = a.cadence ? `target ${cadenceText(a.cadence)}` : 'no target';
            // peaks, this step's so far and the last step's (0.11.0)
            const pk = stepPower.peak(a.i), pkLast = a.i > 0 ? stepPower.peak(a.i - 1) : null;
            const maxLine = k => {
                const parts = [pk?.[k] != null ? `${pk[k]} now` : '', pkLast?.[k] != null ? `${pkLast[k]} last` : ''].filter(Boolean);
                return parts.length ? `max ${parts.join(' · ')}` : '';
            };
            $('#powerMax').textContent = maxLine('w');
            $('#cadMax').textContent = maxLine('c');
            // out of range (0.5.0, a setting each): red under, yellow over; only while the workout runs
            const pr = powerRange(a, pos.frac, plan.ftpW || f);
            const fresh = n - live.lastAt < 5000;
            mark('#avgBox', settings.colorAvg && clock.running ? outside(avg, pr) : null);
            mark('#powerBox', settings.colorPower && clock.running && fresh ? outside(power3s.avg(n), pr) : null);
            mark('#cadBox', settings.colorCadence && clock.running && fresh ? outside(cadence3s.avg(n), cadenceRange(a)) : null);
            const nx = pos.next;
            $('#next').textContent = nx ? `Next: ${nx.label} · ${atomLine(nx, f, settings.targetUnits)}` : 'Next: the end';
        }
        $('#power').textContent = live.power != null && n - live.lastAt < 5000 ? `${Math.round(live.power)}` : '–';
        $('#cad').textContent = live.cadence != null && n - live.lastAt < 5000 ? `${Math.round(live.cadence)}` : '–';
        $('#note').textContent = pos.note ? pos.note.text : '';
        $('#note').hidden = !pos.note;
        const sn = !pos.done && settings.showDescriptionNotes && pos.block && pos.block.sectionNote;
        $('#sectionNote').textContent = sn || '';
        $('#sectionNote').hidden = !sn;
        paintGraph(t);
        fitHeight();
        const line = caller.update(pos, {running: clock.running, ftpW: f, units: settings.targetUnits,
                                         headsUpS: Number(settings.voiceHeadsUpS) || 0, notes: settings.voiceNotes !== false,
                                         peaks: settings.voicePeaks !== false, peakOf: i => stepPower.peak(i)});
        if (line) say(line);

        if (channel && n - lastPublish >= 1000) {
            lastPublish = n;
            const a = pos.atom;
            channel.postMessage({
                v: 1, t: n, running: clock.running, started: clock.started, done: pos.done, workout: plan.name,
                label: a ? a.label : null, kind: a ? a.kind : null, set: pos.block ? pos.block.title : null,
                rep: a?.rep ?? null, reps: a?.reps ?? null, part: a?.part ?? null, parts: a?.parts ?? null,
                leftS: pos.leftS, targetW: a && a.lowW != null && a.highW != null ? Math.round((a.lowW + a.highW) / 2) : watts(pos.frac, f), targetFrac: pos.frac, cadence: a?.cadence ?? null,
                avgW: a ? stepPower.avg(a.i) : null, note: pos.note ? pos.note.text : null,
                next: pos.next ? pos.next.label : null,
            });
        }
    }

    applyLook();
    if (session && session.workout) {
        useWorkout(session.workout, {key: session.key, label: session.label, source: session.source, parts: session.parts}, session);
    } else {
        render();
    }
    setInterval(render, 250);
    setInterval(persist, 2000);
    window.addEventListener('beforeunload', persist);
    if (!plan) $('#info').textContent = HINT;
}

export async function settingsMain() {
    Common.initInteractionListeners();
    applyDefaults();
    await Common.initSettingsForm('#configForm')();
}
