/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 *
 * Voice cues (0.7.0; the user: "we need to have voice queues with an enable setting"; PLAN §7 had step-change beeps):
 * a two-tone chime, then the words, in Chromium's built-in speech (window.speechSynthesis), as the Director Sportif
 * speaks. Said while the workout runs:
 *   - each step as it starts: "Hard 3 of 9. 293 to 342 watts. 3 minutes. Cadence 95 to 105."
 *     (a step under SHORT_STEP_S: its name and target only);
 *   - a heads-up before the change, when the step is long enough: the next step's power and length, "158 watts, 50
 *     seconds" (0.8.0; the user: no name, no range: "how much power it is going to need, and how long it will be");
 *   - the coach's note as it shows (a setting);
 *   - after a step under PEAK_STEP_S, its peak: "812 watts, cadence 124" (0.11.0, a setting), before the next step;
 *   - "Workout done" at the end.
 * StepCaller is pure (positions in, words out) so it is tested headless; Speaker does the sound.
 */
import {targetShown, cadenceText, watts} from './plan.mjs';

export const SHORT_STEP_S = 20;        // shorter steps: just the name and the target (a 20 s / 10 s set would never stop talking)
export const HEADS_UP_ROOM_S = 10;
export const PEAK_STEP_S = 30;         // a step shorter than this (a sprint jump): its peak said as the next one starts     // a heads-up only when the step runs this much longer than the heads-up
export const CHIME = {tones: [880, 1320], toneMs: 140, gapMs: 30, gain: 0.8, speakAfterMs: 380};

/* A duration read aloud: "3 minutes", "1 minute 30", "45 seconds". */
export function spokenDuration(s) {
    const x = Math.round(s);
    if (x < 60) return `${x} seconds`;
    const m = Math.floor(x / 60), sec = x % 60;
    const mins = `${m} minute${m === 1 ? '' : 's'}`;
    return sec ? `${mins} ${sec}` : mins;
}

/* A screen line read aloud: "3/9" -> "3 of 9", "293–342 W" -> "293 to 342 watts", "70–80%" -> "70 to 80 percent". */
export function sayable(text) {
    return String(text || '')
        .replace(/(\d+)\/(\d+)/g, '$1 of $2')
        .replace(/(\d+)\s*[–-]\s*(\d+)/g, '$1 to $2')
        .replace(/(\d+) W\b/g, '$1 watts')
        .replace(/(\d+(?:\.\d+)?)%/g, '$1 percent')
        .replace(/\brpm\b/g, '')
        .replace(/\s*·\s*/g, ', ')
        .replace(/\s+([,.])/g, '$1')
        .replace(/\s+/g, ' ')
        .trim();
}

const spokenUnits = units => (units === 'pct' ? 'pct' : 'watts');

/* The heads-up: the next step's one number (the middle of its range) and its length: "158 watts, 50 seconds". */
export function headsUpWords(atom, ftpW, units) {
    const dur = spokenDuration(atom.durS);
    if (atom.kind === 'free') return `Free ride, ${dur}.`;
    if (atom.kind === 'max') return `All out, ${dur}.`;
    const w = atom.lowW != null && atom.highW != null ? Math.round((atom.lowW + atom.highW) / 2) : watts(atom.fromFrac, ftpW);
    if (units !== 'pct' && w != null) return `${w} watts, ${dur}.`;
    if (atom.fromFrac != null) return `${Math.round(atom.fromFrac * 100)} percent, ${dur}.`;
    return `${dur}.`;
}

/* What a step is, aloud. */
export function stepWords(atom, ftpW, units) {
    if (!atom) return '';
    const target = sayable(targetShown(atom, atom.fromFrac, ftpW, spokenUnits(units)).main);
    const parts = [sayable(atom.label), target];
    if (atom.durS >= SHORT_STEP_S) {
        parts.push(spokenDuration(atom.durS));
        if (atom.cadence) parts.push(`cadence ${sayable(cadenceText(atom.cadence))}`);
    }
    return parts.filter(Boolean).join('. ') + '.';
}

/* A short step's peak, aloud: "812 watts, cadence 124." */
export function peakWords(peak) {
    if (!peak) return '';
    const parts = [peak.w != null ? `${peak.w} watts` : '', peak.c != null ? `cadence ${peak.c}` : ''].filter(Boolean);
    return parts.length ? `${parts.join(', ')}.` : '';
}

/*
 * Words to say for a position (positionAt) while the workout runs. update() returns one line (several cues at once
 * are joined, so none cuts off another) or null. Paused: nothing said, but what it has seen is kept, so Resume
 * doesn't repeat the step.
 */
export class StepCaller {
    constructor() {
        this.atomI = null;
        this.atomDurS = null;
        this.headsUpFor = null;
        this.noteKey = null;
    }

    update(pos, {running, ftpW, units, headsUpS = 10, notes = true, peaks = false, peakOf = null} = {}) {
        if (!pos || pos.done || !pos.atom) return null;
        const a = pos.atom;
        const said = [];
        const noteKey = pos.note ? `${pos.note.atS}|${pos.note.text}` : null;
        if (!running) {
            return null;
        }
        if (a.i !== this.atomI) {
            // a short step just ridden through (not a jump back or ahead): how it went, first
            if (peaks && peakOf && this.atomI != null && a.i === this.atomI + 1 && this.atomDurS < PEAK_STEP_S) {
                const w = peakWords(peakOf(this.atomI));
                if (w) said.push(w);
            }
            this.atomI = a.i;
            this.atomDurS = a.durS;
            said.push(stepWords(a, ftpW, units));
            // a heads-up never comes after the change it announced
            this.headsUpFor = pos.leftS <= headsUpS ? a.i : null;
        } else if (headsUpS > 0 && this.headsUpFor !== a.i && pos.leftS <= headsUpS &&
                   a.durS >= headsUpS + HEADS_UP_ROOM_S) {
            this.headsUpFor = a.i;
            const nx = pos.next;
            const left = spokenDuration(Math.ceil(pos.leftS));
            said.push(nx ? headsUpWords(nx, ftpW, units) : `Workout ends in ${left}.`);
        }
        if (noteKey && noteKey !== this.noteKey && notes) said.push(pos.note.text);
        this.noteKey = noteKey;
        return said.length ? said.join(' ') : null;
    }

    /* Forget what was said (a new workout, Restart): the step running next is said again. */
    reset() {
        this.atomI = null;
        this.atomDurS = null;
        this.headsUpFor = null;
        this.noteKey = null;
    }
}

/* The chime and the words. Missing speech or audio (tests, an odd build): silently nothing. */
export class Speaker {
    constructor({synth = globalThis.speechSynthesis, Utterance = globalThis.SpeechSynthesisUtterance,
                 AudioCtx = globalThis.AudioContext} = {}) {
        this.synth = synth;
        this.Utterance = Utterance;
        this.AudioCtx = AudioCtx;
        this.ctx = null;
    }

    ding() {
        if (!this.AudioCtx) return false;
        try {
            this.ctx ||= new this.AudioCtx();
            if (this.ctx.state === 'suspended' && this.ctx.resume) this.ctx.resume();
            const t0 = this.ctx.currentTime + 0.01;
            CHIME.tones.forEach((hz, i) => {
                const osc = this.ctx.createOscillator();
                const g = this.ctx.createGain();
                osc.type = 'sine';
                osc.frequency.value = hz;
                const start = t0 + i * (CHIME.toneMs + CHIME.gapMs) / 1000, end = start + CHIME.toneMs / 1000;
                g.gain.setValueAtTime(0, start);
                g.gain.linearRampToValueAtTime(CHIME.gain, start + 0.01);
                g.gain.exponentialRampToValueAtTime(0.001, end);
                osc.connect(g).connect(this.ctx.destination);
                osc.start(start);
                osc.stop(end + 0.02);
            });
            return true;
        } catch (e) {
            console.warn('chime failed', e);
            return false;
        }
    }

    say(text, {chime = true, rate = 1.05} = {}) {
        if (!text || !this.synth || !this.Utterance) return;
        const speak = () => {
            try {
                this.synth.cancel();
                const u = new this.Utterance(text);
                u.rate = rate;
                this.synth.speak(u);
            } catch (e) {
                console.warn('speech failed', e);
            }
        };
        if (chime && this.ding()) setTimeout(speak, CHIME.speakAfterMs);
        else speak();
    }
}
