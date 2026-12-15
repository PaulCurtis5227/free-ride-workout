/*
 * Free Ride Workout — tests: Zwift's workouts as a tree (zwift-tree.mjs) and a workout in Sauce's getWorkout shape.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {ZwiftTree, listOf, nodeOf, topFolders, nodeText, ALL_WORKOUTS} from '../pages/src/zwift-tree.mjs';
import {buildPlan} from '../pages/src/plan.mjs';

const fakeRpc = (replies, calls = []) => new Proxy({}, {
    get: (_, name) => async (...args) => {
        calls.push([name, ...args]);
        const r = replies[name];
        if (r instanceof Error) throw r;
        return typeof r === 'function' ? r(...args) : r;
    },
});

test('a list is the reply, or the first list in it', () => {
    assert.deepEqual(listOf([{id: 1}, null, 3]), [{id: 1}]);
    assert.deepEqual(listOf({collections: [{id: 2}]}), [{id: 2}]);
    assert.deepEqual(listOf({total: 1, page: [{id: 3}]}), [{id: 3}]);
    for (const junk of [null, undefined, 'x', 7, {}, {a: 1}]) assert.deepEqual(listOf(junk), []);
});

test('a folder holds a list or says so; anything else is a workout', () => {
    assert.equal(nodeOf({id: 1, name: 'FTP Builder', workouts: [{id: 9}]}).kind, 'folder');
    assert.equal(nodeOf({id: 1, name: 'Plans', type: 'COLLECTION'}).kind, 'folder');
    const w = nodeOf({id: 7, name: 'The Gorby', durationInSeconds: 3900, type: 'WORKOUT'});
    assert.equal(w.kind, 'workout');
    assert.equal(nodeText(w), 'The Gorby · 65 min');
    assert.equal(nodeText(nodeOf({workoutId: 'w8', name: '2 by 2', duration: 1800})), '2 by 2 · 30 min', 'Zwift\'s duration is seconds');
    assert.equal(nodeOf({}).name, 'Workout');
});

test('folders that name a parent go inside it', () => {
    const top = topFolders([{id: 'a', name: 'Training plans'}, {id: 'b', name: 'Build Me Up', parentId: 'a'},
                            {id: 'c', name: 'Custom', parentId: 'nope'}, {id: 'd', name: 'Self', parentId: 'd'}]);
    assert.deepEqual(top.map(f => f.name), ['Training plans', 'Custom', 'Self']);
    assert.deepEqual(top[0].sub.map(f => f.name), ['Build Me Up']);
});

test('the tree: the top, a folder asked once, inline folders, All workouts', async () => {
    const calls = [];
    const rpc = fakeRpc({
        getWorkoutCollections: [{id: 10, name: 'Zwift 101'}, {id: 11, name: 'Gran Fondo', collections: [{id: 12, name: 'Week 1', workouts: [{id: 5, name: 'Openers'}]}]}],
        getWorkoutCollection: id => (id === '10' ? {workouts: [{id: 1, name: 'Intro'}, {id: 2, name: 'More', type: 'collection'}]} : []),
        getWorkouts: [{id: 1, name: 'Intro'}, {id: 3, name: 'Mine'}],
    }, calls);
    const tree = new ZwiftTree(rpc, {now: () => 0});
    const top = await tree.root();
    assert.deepEqual(top.map(f => f.name), ['Zwift 101', 'Gran Fondo', ALL_WORKOUTS]);
    const kids = await tree.children(top[0]);
    assert.deepEqual(kids.map(k => [k.kind, k.name]), [['workout', 'Intro'], ['folder', 'More']]);
    await tree.children(top[0]);
    assert.equal(calls.filter(c => c[0] === 'getWorkoutCollection').length, 1, 'asked once');
    const fondo = await tree.children(top[1]);
    assert.deepEqual(fondo.map(k => [k.kind, k.name]), [['folder', 'Week 1']]);
    assert.deepEqual((await tree.children(fondo[0])).map(k => k.name), ['Openers'], 'inline: no call');
    assert.deepEqual((await tree.children(top[2])).map(k => k.name), ['Intro', 'Mine']);
    assert.ok(!calls.some(c => c[0] === 'getWorkoutCollection' && c[1] !== '10'));
    assert.equal(tree.log.length, 3, 'every reply kept for Save raw');
});

test('no folders from Zwift: All workouts alone, or the error when nothing answers', async () => {
    const one = new ZwiftTree(fakeRpc({getWorkoutCollections: new Error('404'), getWorkouts: [{id: 1, name: 'Mine'}]}));
    assert.deepEqual((await one.root()).map(f => f.name), [ALL_WORKOUTS]);
    const none = new ZwiftTree(fakeRpc({getWorkoutCollections: new Error('not logged in'), getWorkouts: new Error('no')}));
    await assert.rejects(none.root(), /not logged in/);
    assert.equal(none.log[0].error, 'not logged in');
});

test('a workout from Sauce: its name from the list when the file has none; no steps is an error', async () => {
    const sauce = {   // the shape Sauce's stats.mjs getWorkout returns: lower-case types, string attributes
        name: '', description: 'Openers &amp; spins', tags: [],
        workout: [
            {type: 'warmup', Duration: '300', PowerLow: '0.5', PowerHigh: '0.75'},
            {type: 'intervalst', Repeat: '3', OnDuration: '30', OffDuration: '30', OnPower: '1.2', OffPower: '0.5', Duration: 180,
             textEvents: [{type: 'textevent', timeoffset: '0', message: 'Spin it up'}]},
            {type: 'steadystate', Duration: '600', Power: '0.65', Cadence: '90'},
            {type: 'cooldown', Duration: '300', PowerLow: '0.6', PowerHigh: '0.4'},
        ],
        totalDuration: 1380,
    };
    const tree = new ZwiftTree(fakeRpc({getWorkout: () => structuredClone(sauce)}));
    const w = await tree.workout({id: '7', name: 'Openers'});
    assert.equal(w.name, 'Openers');
    const plan = buildPlan(w);
    assert.equal(plan.name, 'Openers');
    assert.equal(plan.totalS, 1380);
    assert.deepEqual(plan.notes.map(n => [n.atS, n.text]), [[300, 'Spin it up']], 'the note at its set\'s start');
    assert.equal(plan.description, 'Openers & spins', 'Sauce leaves entities: decoded here');
    const cd = plan.atoms.at(-1);
    assert.deepEqual([cd.kind, cd.fromFrac, cd.toFrac], ['cooldown', 0.6, 0.4], 'TrainingPeaks order: high first');
    const zw = buildPlan({name: 'z', workout: [{type: 'cooldown', Duration: '420', PowerLow: '0.5', PowerHigh: '0.7'},
                                               {type: 'warmup', Duration: '420', PowerLow: '0.5', PowerHigh: '0.7'}]});
    assert.deepEqual(zw.atoms.map(x => [x.kind, x.fromFrac, x.toFrac]), [['cooldown', 0.7, 0.5], ['warmup', 0.5, 0.7]],
                     'Zwift\'s own files list a cool-down low first: it still goes down (the user, in Zwift: 70 -> 50)');
    await assert.rejects(new ZwiftTree(fakeRpc({getWorkout: {name: 'x', workout: []}})).workout({id: '1', name: 'x'}), /no steps/);
    await assert.rejects(tree.workout({id: null, name: 'x'}), /no id/);
});

test('Zwift\'s real shapes (2026-12-15): names, counts, runs and empty folders left out, 404 = empty, in position order', async () => {
    const calls = [];
    const sports = n => [{sportId: 0, sportName: n}];
    const rpc = fakeRpc({
        getWorkoutCollections: [
            {collectionId: 'c3', collectionName: 'Threshold', numberOfWorkouts: 2, sports: sports('CYCLING'), position: 3},
            {collectionId: 'c1', collectionName: 'Custom Workouts', numberOfWorkouts: 0, sports: sports('CYCLING'), position: 1},
            {collectionId: 'c2', collectionName: 'Sprinting', numberOfWorkouts: 1, sports: sports('CYCLING'), position: 2},
            {collectionId: 'c9', collectionName: 'Return to Running', numberOfWorkouts: 52, sports: sports('RUNNING'), position: 9},
        ],
        getWorkoutCollection: id => {
            if (id === 'c2') throw new Error('Zwift HTTP Error: [404]: {"message":"no.workouts.in.collection"}');
            if (id === 'c3') return [{workoutId: 'w1', name: 'Over Unders', duration: 3600, sport: 'CYCLING'},
                                     {workoutId: 'w2', name: 'Tempo Run', duration: 1800, sport: 'RUNNING'}];
            throw new Error('Zwift HTTP Error: [500]');
        },
        getWorkouts: [{workoutId: 'w1', name: 'Over Unders', duration: 3600, sport: 'CYCLING'}, {workoutId: 'w2', name: 'Tempo Run', sport: 'RUNNING'}],
    }, calls);
    const tree = new ZwiftTree(rpc);
    const top = await tree.root();
    assert.deepEqual(top.map(nodeText), ['Sprinting · 1', 'Threshold · 2', ALL_WORKOUTS]);
    assert.deepEqual((await tree.children(top[1])).map(nodeText), ['Over Unders · 60 min']);
    assert.equal(top[1].kind, 'folder');
    assert.equal((await tree.children(top[1]))[0].id, 'w1');
    assert.deepEqual(await tree.children(top[0]), [], '404 no.workouts.in.collection: an empty folder');
    assert.deepEqual((await tree.children(top[2])).map(n => n.name), ['Over Unders']);
    await assert.rejects(tree.children({kind: 'folder', id: 'c7', name: 'x', sub: [], inline: null, raw: {}}), /500/, 'other errors still said');
});
