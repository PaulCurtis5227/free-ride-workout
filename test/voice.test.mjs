/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseZwo, buildPlan, positionAt} from '../pages/src/plan.mjs';
import {StepCaller, stepWords, sayable, spokenDuration} from '../pages/src/voice.mjs';

const ZWO = `<workout_file><name>Voice</name><workout>
<SteadyState Duration="180" Power="0.6" Cadence="90"><textevent timeoffset="0" message="Settle in"/></SteadyState>
<IntervalsT Repeat="3" OnDuration="15" OnPower="1.3" OffDuration="10" OffPower="0.5"/>
<SteadyState Duration="60" Power="0.5"/>
</workout></workout_file>`;

test('words read aloud', () => {
    assert.equal(sayable('Hard 3/9 · 293–342 W'), 'Hard 3 of 9, 293 to 342 watts');
    assert.equal(sayable('70–80%'), '70 to 80 percent');
    assert.equal(spokenDuration(180), '3 minutes');
    assert.equal(spokenDuration(90), '1 minute 30');
    assert.equal(spokenDuration(45), '45 seconds');
    const plan = buildPlan(parseZwo(ZWO));
    assert.equal(stepWords(plan.atoms[0], 200, 'both'), `${sayable(plan.atoms[0].label)}. 120 watts. 3 minutes. cadence 90.`);
    assert.doesNotMatch(stepWords(plan.atoms[1], 200, 'watts'), /seconds/, 'a short step: name and target only');
});

test('a step said once as it starts, the heads-up once, the note once, nothing while paused', () => {
    const plan = buildPlan(parseZwo(ZWO));
    const c = new StepCaller();
    const opts = {running: true, ftpW: 200, units: 'watts', headsUpS: 10};
    assert.equal(c.update(positionAt(plan, 0), {...opts, running: false}), null, 'paused before Start');
    const first = c.update(positionAt(plan, 0), opts);
    assert.match(first, /3 minutes/);
    assert.match(first, /Settle in/);
    assert.equal(c.update(positionAt(plan, 1), opts), null);
    assert.equal(c.update(positionAt(plan, 100), opts), null);
    assert.equal(c.update(positionAt(plan, 170.5), opts), '260 watts, 15 seconds.', 'the next step: its power and length');
    assert.equal(c.update(positionAt(plan, 172), opts), null);
    assert.match(c.update(positionAt(plan, 180.2), opts), /260 watts/);
    assert.equal(c.update(positionAt(plan, 186), opts), null, 'a 15 s step: no heads-up');
    assert.equal(c.update(positionAt(plan, 196), {...opts, running: false}), null, 'paused: quiet');
    assert.match(c.update(positionAt(plan, 196), opts), /100 watts/, 'resumed in a new step: said');
    assert.match(c.update(positionAt(plan, plan.totalS - 50), opts), /1 minute/, 'the last step');
    assert.match(c.update(positionAt(plan, plan.totalS - 9.5), opts), /^Workout ends in 10 seconds.$/);
    assert.equal(c.update(positionAt(plan, plan.totalS), opts), null, 'done: workout.mjs says it');
});

test('a short step\'s peak said as the next one starts; peaks kept per step', async () => {
    const {StepPower} = await import('../pages/src/clock.mjs');
    const sp = new StepPower();
    sp.add(0, 1, 300, 95);
    sp.add(1000, 1, 812, 124);
    sp.add(2000, 1, 640, 118);
    sp.add(3000, 1, null, 110);
    assert.deepEqual(sp.peak(1), {w: 812, c: 124});
    assert.equal(sp.avg(1), Math.round((812 + 640) / 2), 'the average as before');
    assert.equal(sp.peak(2), null);
    const restored = new StepPower(JSON.parse(JSON.stringify(sp.state())));
    assert.deepEqual(restored.peak(1), {w: 812, c: 124}, 'kept over a window reopen');

    const plan = buildPlan(parseZwo(ZWO));
    const c = new StepCaller();
    const opts = {running: true, ftpW: 200, units: 'watts', headsUpS: 10, peaks: true, peakOf: () => ({w: 812, c: 124})};
    c.update(positionAt(plan, 0), opts);
    assert.doesNotMatch(c.update(positionAt(plan, 180.2), opts), /812/, 'after a 3-minute step: no peak');
    assert.match(c.update(positionAt(plan, 195.2), opts), /^812 watts, cadence 124\. /, 'after a 15 s jump');
    assert.doesNotMatch(c.update(positionAt(plan, 205.2), {...opts, peaks: false}), /812/, 'the setting off');
});
