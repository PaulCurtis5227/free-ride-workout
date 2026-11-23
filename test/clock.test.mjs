/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {WorkoutClock, StepPower, skipTarget, backTarget, AUTO_PAUSE_S} from '../pages/src/clock.mjs';
import {buildPlan} from '../pages/src/plan.mjs';
import {loadWorkoutList, todays} from '../pages/src/workout-list.mjs';

const plan = buildPlan({workout: [
    {type: 'warmup', Duration: '300', PowerLow: '0.5', PowerHigh: '0.7'},
    {type: 'steadystate', Duration: '60', Power: '1.1'},
    {type: 'steadystate', Duration: '60', Power: '0.5'},
]});

test('start, pause, resume; a saved state carries on after a reopen', () => {
    const c = new WorkoutClock();
    assert.equal(c.elapsed(0), 0);
    c.start(1000);
    assert.equal(c.elapsed(11000), 10);
    c.pause(11000);
    assert.equal(c.elapsed(99000), 10);
    c.start(100000);
    assert.equal(c.elapsed(105000), 15);
    const again = new WorkoutClock(JSON.parse(JSON.stringify(c.state())));
    assert.equal(again.elapsed(105000), 15);
    assert.equal(again.running, true);
    assert.equal(again.elapsed(125000), 35);   // the window was closed, the workout (and the Garmin) ran on
});

test('auto pause when stopped, resumes only its own pause', () => {
    const c = new WorkoutClock();
    assert.equal(c.speed(0, 0), null);          // not started: nothing
    c.start(0);
    assert.equal(c.speed(10000, 30), null);
    assert.equal(c.speed(11000, 0), null);
    assert.equal(c.speed(11000 + AUTO_PAUSE_S * 1000, 0), 'paused');
    assert.equal(c.running, false);
    assert.equal(c.elapsed(20000), 13);
    assert.equal(c.speed(20000, 25), 'resumed');
    assert.equal(c.elapsed(22000), 15);
    c.pause(22000);                              // the rider's own pause stays
    assert.equal(c.speed(23000, 30), null);
    assert.equal(c.running, false);
});

test('seek, skip and back', () => {
    const c = new WorkoutClock();
    c.start(0);
    c.seek(5000, 100);
    assert.equal(c.elapsed(6000), 101);
    assert.equal(skipTarget(plan, 101), 300);
    assert.equal(skipTarget(plan, 300), 360);
    assert.equal(skipTarget(plan, 400), 420);    // past the last step: the end
    assert.equal(backTarget(plan, 330), 300);    // well into a step: its start
    assert.equal(backTarget(plan, 302), 0);      // just started: the step before
    assert.equal(backTarget(plan, 3), 0);
});

test('step average is time-weighted, gaps capped, a stop starts fresh', () => {
    const p = new StepPower();
    p.add(0, 1, 200);          // first sample: no time yet
    p.add(1000, 1, 300);       // 1 s at 300
    p.add(2000, 1, 100);       // 1 s at 100
    assert.equal(p.avg(1), 200);
    p.add(12000, 1, 400);      // 10 s gap counts 3 s
    assert.equal(p.avg(1), Math.round((300 + 100 + 1200) / 5));
    p.gap();
    p.add(50000, 1, 1000);     // after a gap: no time credited
    assert.equal(p.avg(1), Math.round((300 + 100 + 1200) / 5));
    assert.equal(p.avg(2), null);
    p.clearFrom(1);
    assert.equal(p.avg(1), null);
});

test('the workout list: the TrainingPeaks folder, today first, a broken rpc reported', async () => {
    const rpc = {
        getWorkoutSchedule: async () => { throw new Error('404'); },
        getWorkoutCollections: async () => [{id: 'c1', name: 'TrainingPeaks'}, {id: 'c2', name: 'Mine'}],
        getWorkoutCollection: async id => (id === 'c1' ? [
            {id: 'w1', name: '2026-11-22 Endurance'},
            {id: 'w2', name: 'Threshold 5x', scheduledDate: '2026-11-23'},
        ] : []),
        getWorkouts: async () => { throw new Error('should not be needed'); },
    };
    const got = await loadWorkoutList(rpc, new Date('2026-11-23T08:00:00'));
    assert.deepEqual(got.items.map(i => i.id), ['w1', 'w2']);
    assert.match(got.errors[0], /getWorkoutSchedule: 404/);
    assert.equal(todays(got.items, new Date('2026-11-23T08:00:00')).id, 'w2');
});

test('the workout list: no folder, custom workouts that mention TrainingPeaks', async () => {
    const rpc = {
        getWorkoutSchedule: async () => ({}),
        getWorkoutCollections: async () => null,
        getWorkouts: async () => ({workouts: [{id: 'a', name: 'Mine'}, {id: 'b', name: 'X', author: 'Coach (via TrainingPeaks)'}]}),
    };
    const got = await loadWorkoutList(rpc);
    assert.deepEqual(got.items.map(i => i.id), ['b']);
});
