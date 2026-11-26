/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {zwoDate, folderItems, folderSupported, newestToday} from '../pages/src/workout-folder.mjs';
import {todays, workoutLabel} from '../pages/src/workout-list.mjs';

const zwo = name => `<workout_file><author>Coach (via TrainingPeaks)</author><name>${name}</name><workout>
<SteadyState Duration="600" Power="0.65"></SteadyState></workout></workout_file>`;

test('the planned day from a TrainingPeaks file name', () => {
    assert.equal(zwoDate('2026-11-27_VO2MAXTABA.zwo'), '2026-11-27');
    assert.equal(zwoDate('New_Workout.zwo'), null);
    assert.equal(zwoDate('2026-11-27.zwo'), null);
});

test('folder items: only .zwo, named from the workout, dated by file name, else by save time (approximate)', () => {
    const saved = new Date(2026, 10, 20, 9, 0).getTime();
    const items = folderItems([
        {name: '2026-11-27_VO2MAXTABA.zwo', lastModified: saved, text: zwo('VO2MAX/TABATA MICRO INTERVALS')},
        {name: '2026-11-23_PROGRESSIV.zwo', lastModified: saved, text: zwo('Progressive Endurance')},
        {name: 'notes.txt', lastModified: saved, text: 'x'},
        {name: 'Mine.zwo', lastModified: saved, text: 'not xml at all'},
    ]);
    assert.deepEqual(items.map(i => [i.date, i.approx, i.name]), [
        ['2026-11-20', true, 'Mine'],
        ['2026-11-23', false, 'Progressive Endurance'],
        ['2026-11-27', false, 'VO2MAX/TABATA MICRO INTERVALS'],
    ]);
    assert.equal(items[1].key, `folder:2026-11-23_PROGRESSIV.zwo@${saved}`);
    assert.equal(todays(items, new Date(2026, 10, 23, 18, 0)).name, 'Progressive Endurance');
    assert.equal(todays(items, new Date(2026, 10, 24, 18, 0)), null);
    assert.equal(workoutLabel(items[2]), 'Fri 2026-11-27 · VO2MAX/TABATA MICRO INTERVALS');
});

test('the workout to ride: the newest file saved today, whatever its name', () => {
    const at = (h, m) => new Date(2026, 10, 23, h, m).getTime();
    const items = folderItems([
        {name: '2026-11-23_PROGRESSIV.zwo', lastModified: new Date(2026, 10, 18, 9, 0).getTime(), text: zwo('Old download')},
        {name: 'a.zwo', lastModified: at(17, 55), text: zwo('First try')},
        {name: 'a (1).zwo', lastModified: at(18, 1), text: zwo('Progressive Endurance')},
    ]);
    const now = new Date(2026, 10, 23, 18, 5);
    assert.equal(newestToday(items, now).name, 'Progressive Endurance');
    assert.equal(newestToday(items, new Date(2026, 10, 24, 7, 0)), null, 'nothing saved today: nothing picked');
    // the same name downloaded again is a new workout
    const again = folderItems([{name: 'a.zwo', lastModified: at(18, 10), text: zwo('Changed')}]);
    assert.notEqual(again[0].key, items.find(i => i.fileName === 'a.zwo').key);
});

test('no folder access outside a browser window', () => {
    assert.equal(folderSupported(), false);
});
