/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {walkWorkouts, listOf, namesAnywhere} from '../pages/src/workout-walk.mjs';

// A made-up Zwift: a TrainingPeaks folder holding a sub-folder (by object and by id), a loop back to the top,
// a failing folder, and custom workouts carrying a folder field.
function fakeRpc() {
    const folders = {
        1: [{id: 11, name: 'Base Camp plan', type: 'COLLECTION'}, {id: 'w1', name: 'Old one', workoutAssetUrl: 'u'}],
        11: {workouts: [{id: 'w2', name: 'Threshold 3x10'}, 12]},
        12: [{id: 'w3', name: 'Tempo over-unders'}, {id: 1, name: 'TrainingPeaks', collections: []}],
        2: [],
    };
    return {
        getWorkoutCollections: async () => [{id: 1, name: 'TrainingPeaks'}, {id: 12, name: 'Week 47'}, {id: 2, name: 'Empty'},
                                            {id: 3, name: 'Broken'}],
        getWorkoutCollection: async id => { if (!(id in folders)) throw new Error('404'); return folders[id]; },
        getWorkouts: async () => [{id: 'w2', name: 'Threshold 3x10', collectionId: 11}, {id: 'w9', name: 'Mine'}],
        getWorkoutSchedule: async () => ({workouts: []}),
    };
}

test('every folder, at any depth, once; every workout name logged; errors logged, not thrown', async () => {
    const {text, counts} = await walkWorkouts(fakeRpc(), new Date('2026-11-23T12:00:00Z'));
    for (const n of ['Old one', 'Threshold 3x10', 'Tempo over-unders', 'Mine']) assert.ok(text.includes(n), n);
    assert.ok(text.includes('[folder] TrainingPeaks / Base Camp plan / Week 47'), 'nested by id');
    assert.equal(text.match(/\[folder\] .*Week 47/g).length, 1, 'Week 47 walked once');
    assert.ok(text.includes('getWorkoutCollection(3) failed: 404'));
    assert.ok(text.includes('[collectionId=11] 1'));
    assert.ok(text.includes('[(no folder field)] 1'));
    assert.equal(counts.folders, 5);
    assert.equal(counts.workoutsInFolders, 3);
    assert.equal(counts.allWorkouts, 2);
    assert.ok(text.includes('=== Raw replies ==='));
});

test('every rpc failing still gives a log', async () => {
    const bad = new Proxy({}, {get: () => async () => { throw new Error('no Zwift login'); }});
    const {text, counts} = await walkWorkouts(bad);
    assert.ok(text.includes('getWorkoutCollections() failed: no Zwift login'));
    assert.equal(counts.folders + counts.allWorkouts, 0);
});

test('listOf and namesAnywhere take any shape', () => {
    assert.deepEqual(listOf({page: 1, things: [1]}), [1]);
    assert.deepEqual(listOf('x'), []);
    const names = namesAnywhere({a: {b: [{title: 'Deep', id: 7}]}}, 'r');
    assert.deepEqual(names, [{path: 'r.a.b[0]', name: 'Deep', id: 7}]);
});
