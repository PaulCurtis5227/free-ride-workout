/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * The workout clock and each step's average power. Pure (time is passed in), so a window reopen can restore it:
 * state() -> plain object -> new WorkoutClock(saved).
 *
 * The Garmin runs the same workout: Start on both together; Back / Skip / ±5 s line the two up again. Auto-pause
 * like the Garmin's: stopped (under AUTO_PAUSE_KMH for AUTO_PAUSE_S) pauses, moving again resumes (only a pause it
 * made itself; a pause pressed by the rider stays until Start).
 */

export const AUTO_PAUSE_KMH = 1;
export const AUTO_PAUSE_S = 2;
export const BACK_RESTART_S = 5;   // Back within 5 s of a step's start = the step before; later = this step again

export class WorkoutClock {
    constructor(saved = {}) {
        this.accumS = saved.accumS || 0;     // elapsed seconds banked before the current run
        this.runFrom = saved.runFrom ?? null; // ms when the current run began (null = not running)
        this.started = !!saved.started;
        this.autoPaused = !!saved.autoPaused;
        this._slowSince = null;
    }

    state() {
        return {accumS: this.accumS, runFrom: this.runFrom, started: this.started, autoPaused: this.autoPaused};
    }

    get running() {
        return this.runFrom != null;
    }

    elapsed(nowMs) {
        return this.accumS + (this.runFrom != null ? Math.max(0, nowMs - this.runFrom) / 1000 : 0);
    }

    start(nowMs) {
        if (this.runFrom == null) this.runFrom = nowMs;
        this.started = true;
        this.autoPaused = false;
    }

    pause(nowMs, auto = false) {
        if (this.runFrom == null) return;
        this.accumS = this.elapsed(nowMs);
        this.runFrom = null;
        this.autoPaused = auto;
    }

    /* Jump to t seconds (Skip, Back, ±5 s), running or not. */
    seek(nowMs, t) {
        this.accumS = Math.max(0, t);
        if (this.runFrom != null) this.runFrom = nowMs;
    }

    reset() {
        this.accumS = 0;
        this.runFrom = null;
        this.started = false;
        this.autoPaused = false;
        this._slowSince = null;
    }

    /* A speed sample (km/h): pauses when stopped, resumes an auto pause when moving. Returns 'paused' / 'resumed'. */
    speed(nowMs, kmh) {
        if (!this.started || !Number.isFinite(kmh)) return null;
        if (kmh < AUTO_PAUSE_KMH) {
            this._slowSince ??= nowMs;
            if (this.running && nowMs - this._slowSince >= AUTO_PAUSE_S * 1000) {
                this.pause(nowMs, true);
                return 'paused';
            }
        } else {
            this._slowSince = null;
            if (!this.running && this.autoPaused) {
                this.start(nowMs);
                return 'resumed';
            }
        }
        return null;
    }
}

/* Skip: to the next step's start. Back: this step's start, or the one before within BACK_RESTART_S. */
export function skipTarget(plan, t) {
    const next = plan.atoms.find(a => a.startS > t + 1e-6);
    return next ? next.startS : plan.totalS;
}

export function backTarget(plan, t) {
    let cur = null;
    for (const a of plan.atoms) if (a.startS <= t + 1e-6) cur = a;
    if (!cur) return 0;
    if (t - cur.startS > BACK_RESTART_S || cur.i === 0) return cur.startS;
    return plan.atoms[cur.i - 1].startS;
}

/*
 * Average power per step (by atom index), time-weighted: each power sample counts for the seconds since the last
 * one, at most MAX_GAP_S (a stall in the data is not an interval's power). Also each step's peak power and cadence
 * (0.11.0; the user: "With short steps for sprint jumps I never know how I did"): the highest single sample, about
 * one a second from Zwift, the Garmin's max.
 */
export const MAX_GAP_S = 3;

export class StepPower {
    constructor(saved = {}) {
        this.steps = saved.steps || {};
        this._lastMs = null;
    }

    state() {
        return {steps: this.steps};
    }

    /* A sample while the clock runs, credited to the step the clock is in. */
    add(nowMs, atomIdx, watts, cadence = null) {
        const dt = this._lastMs == null ? 0 : Math.min(MAX_GAP_S, (nowMs - this._lastMs) / 1000);
        this._lastMs = nowMs;
        if (atomIdx < 0) return;
        const okW = Number.isFinite(watts), okC = Number.isFinite(cadence);
        if (!okW && !okC) return;
        const s = this.steps[atomIdx] ||= {j: 0, s: 0};
        if (okW && (s.pw == null || watts > s.pw)) s.pw = Math.round(watts);
        if (okC && (s.pc == null || cadence > s.pc)) s.pc = Math.round(cadence);
        if (!okW || dt <= 0) return;
        s.j += watts * dt;
        s.s += dt;
    }

    /* A step's peaks so far: {w, c} (either may be null), or null before any sample. */
    peak(atomIdx) {
        const s = this.steps[atomIdx];
        return s && (s.pw != null || s.pc != null) ? {w: s.pw ?? null, c: s.pc ?? null} : null;
    }

    /* The clock stopped: the next sample starts a fresh interval of time. */
    gap() {
        this._lastMs = null;
    }

    avg(atomIdx) {
        const s = this.steps[atomIdx];
        return s && s.s >= 1 ? Math.round(s.j / s.s) : null;
    }

    clearFrom(atomIdx) {
        for (const k of Object.keys(this.steps)) if (Number(k) >= atomIdx) delete this.steps[k];
    }

    reset() {
        this.steps = {};
        this._lastMs = null;
    }
}

/*
 * Your power over the last windowS seconds (0.5.0; the user: "Make the power that is used to color things a 3 second
 * average. Still show the live power"): the mean of the samples in the window (Zwift sends about one a second).
 */
export const COLOR_POWER_S = 3;

export class RollingPower {
    constructor(windowS = COLOR_POWER_S) {
        this.windowMs = windowS * 1000;
        this.samples = [];
    }

    add(atMs, w) {
        if (!Number.isFinite(w)) return;
        this.samples.push({at: atMs, w});
        this.trim(atMs);
    }

    trim(nowMs) {
        while (this.samples.length && this.samples[0].at <= nowMs - this.windowMs) this.samples.shift();
    }

    /* The average now, or null with no sample in the window. */
    avg(nowMs) {
        this.trim(nowMs);
        if (!this.samples.length) return null;
        return Math.round(this.samples.reduce((x, s) => x + s.w, 0) / this.samples.length);
    }
}
