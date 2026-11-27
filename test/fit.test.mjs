/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFitMessages, fitWorkout, combineWorkout} from '../pages/src/fit-workout.mjs';
import {parseZwo, buildPlan, targetText, targetShown, positionAt} from '../pages/src/plan.mjs';

/* A small workout .fit, written the way TrainingPeaks writes one (power in watts + 1000, cadence as a 2nd target). */
const NA = 0xffffffff;
function fitBytes(name, steps) {
    const out = [];
    const u8 = v => out.push(v & 0xff);
    const u16 = v => { u8(v); u8(v >> 8); };
    const u32 = v => { u16(v & 0xffff); u16((v >>> 16) & 0xffff); };
    const str = (s, n) => { for (let i = 0; i < n; i++) u8(i < s.length ? s.charCodeAt(i) : 0); };
    const def = (local, num, fields) => {
        u8(0x40 | local); u8(0); u8(0); u16(num); u8(fields.length);
        for (const [f, size, type] of fields) { u8(f); u8(size); u8(type); }
    };
    def(0, 0, [[0, 1, 0]]);
    u8(0); u8(5);   // file_id: a workout
    def(1, 26, [[8, 32, 7]]);
    u8(1); str(name, 32);
    def(2, 27, [[254, 2, 0x84], [0, 16, 7], [1, 1, 0], [2, 4, 0x86], [3, 1, 0], [4, 4, 0x86], [5, 4, 0x86], [6, 4, 0x86],
                [7, 1, 0], [19, 1, 0], [21, 4, 0x86], [22, 4, 0x86]]);
    for (const [i, s] of steps.entries()) {
        u8(2); u16(i); str(s.name ?? '', 16); u8(s.durType ?? 0); u32(s.dur ?? NA); u8(s.target ?? 4); u32(s.targetValue ?? 0);
        u32(s.low ?? NA); u32(s.high ?? NA); u8(s.intensity ?? 0); u8(s.cad ? 3 : 0xff); u32(s.cad ? s.cad[0] : NA);
        u32(s.cad ? s.cad[1] : NA);
    }
    const data = Uint8Array.from(out);
    const head = new Uint8Array(14);
    head[0] = 14; head[1] = 0x20;
    new DataView(head.buffer).setUint32(4, data.length, true);
    head.set([46, 70, 73, 84], 8);   // ".FIT"
    const all = new Uint8Array(14 + data.length + 2);
    all.set(head); all.set(data, 14);
    return all;
}

// 240 W FTP: warm up 40–50% flat, an opener at 100 rpm, 3 × (20 s hard / 10 s easy), cool down, open end
const STEPS = [
    {name: 'Warm up', dur: 300000, low: 1096, high: 1120, intensity: 2},
    {name: 'Warm up', dur: 60000, low: 1168, high: 1192, intensity: 2, cad: [95, 105]},
    {name: 'Hard', dur: 20000, low: 1288, high: 1336},
    {name: 'Easy', dur: 10000, low: 1048, high: 1120, intensity: 1},
    {durType: 6, dur: 2, target: 0xff, targetValue: 3},
    {name: 'Cool Down', dur: 300000, low: 1096, high: 1120, intensity: 3},
    {durType: 5, intensity: 3, target: 2},
];

const ZWO = `<workout_file><author>Coach (via TrainingPeaks)</author><name>Micro intervals</name>
<description>WU:
Easy, then one opener
-----
MS:
Hard 20 s, easy 10 s</description><workout>
<Warmup Duration="300" PowerLow="0.35" PowerHigh="0.55"><textevent timeoffset="0" message="Easy spinning"/></Warmup>
<SteadyState Duration="60" Power="0.75" Cadence="100"><textevent timeoffset="0" message="Fast pedal to open up"/></SteadyState>
<IntervalsT Repeat="3" OnDuration="20" OnPower="1.3" OffDuration="10" OffPower="0.35"/>
<Cooldown Duration="300" PowerLow="0.55" PowerHigh="0.35"/>
</workout></workout_file>`;

test('a workout .fit: steps in watts, names, cadence, repeats unrolled, the open end left out', () => {
    const fit = fitWorkout(fitBytes('Micro intervals', STEPS));
    assert.equal(fit.name, 'Micro intervals');
    assert.equal(fit.steps.length, 2 + 3 * 2 + 1);
    assert.deepEqual(fit.steps.map(s => s.Name), ['Warm up', 'Warm up', 'Hard', 'Easy', 'Hard', 'Easy', 'Hard', 'Easy', 'Cool Down']);
    assert.deepEqual([fit.steps[0].LowW, fit.steps[0].HighW, fit.steps[0].Kind], ['96', '120', 'warmup']);
    assert.deepEqual([fit.steps[1].CadenceLow, fit.steps[1].CadenceHigh], ['95', '105']);
    assert.equal(fit.skipped, 0);
});

test('the .fit alone: the Garmin\'s ranges as they are, percent of your FTP, no notes', () => {
    const {workout, from, warnings} = combineWorkout({fit: fitWorkout(fitBytes('Micro intervals', STEPS)), ftpW: 240});
    assert.equal(from, 'fit');
    assert.deepEqual(warnings, []);
    const plan = buildPlan(JSON.parse(JSON.stringify(workout)));   // as the session keeps it
    const [wu, opener, hard, easy] = plan.atoms;
    assert.equal(wu.kind, 'warmup');
    assert.equal(wu.fromFrac, wu.toFrac, 'a flat range, not a ramp');
    assert.equal(targetText(wu, 240, 'watts'), '96–120 W');
    assert.equal(targetText(wu, 240, 'pct'), '40–50%');
    assert.equal(targetText(hard, 300, 'watts'), '288–336 W', 'watts as the Garmin has them, whatever FTP is set');
    assert.deepEqual(targetShown(hard, hard.fromFrac, 240, 'both'), {main: '288–336 W', sub: '120–140% FTP'});
    assert.deepEqual(opener.cadence, {low: 95, high: 105});
    assert.deepEqual([hard.label, easy.label], ['Hard 1/3', 'Easy 1/3']);
    assert.equal(plan.blocks[hard.blockId].title, 'Set 1: 3×');
    assert.equal(plan.atoms.at(-1).label, 'Cool Down');
    assert.equal(plan.notes.length, 0);
    assert.equal(positionAt(plan, 310).atom.label, 'Warm up');
});

test('the .fit and the .zwo: the .fit\'s steps, the .zwo\'s notes and description, TrainingPeaks\' FTP from the two', () => {
    const fit = fitWorkout(fitBytes('Micro intervals', STEPS));
    const zwoPlan = buildPlan(parseZwo(ZWO));
    const {workout, from, warnings} = combineWorkout({fit, zwoPlan, ftpW: 230});
    assert.equal(from, 'both');
    assert.deepEqual(warnings, []);
    const plan = buildPlan(JSON.parse(JSON.stringify(workout)));
    assert.equal(plan.ftpW, 240, 'the .fit\'s watts over the .zwo\'s percent');
    assert.equal(plan.name, 'Micro intervals');
    assert.equal(plan.author, 'Coach (via TrainingPeaks)');
    assert.deepEqual(plan.notes.map(n => [n.atS, n.text]), [[0, 'Easy spinning'], [300, 'Fast pedal to open up']]);
    assert.equal(plan.blocks[plan.atoms[2].blockId].sectionNote, 'Hard 20 s, easy 10 s');
    assert.equal(targetText(plan.atoms[0], 230, 'pct'), '40–50%', 'percent of TrainingPeaks\' FTP, as the coach set it');
});

test('the .fit and the .zwo of different workouts: said, not refused', () => {
    const fit = fitWorkout(fitBytes('Sweet spot', STEPS.slice(0, 2)));
    const {warnings} = combineWorkout({fit, zwoPlan: buildPlan(parseZwo(ZWO))});
    assert.equal(warnings.length, 2);
    assert.match(warnings.join(' '), /differ/);
    assert.match(warnings.join(' '), /same workout/);
});

test('not a FIT workout: a clear error', () => {
    assert.throws(() => readFitMessages(new TextEncoder().encode('<workout_file/>')), /not a FIT file/);
    const activity = fitBytes('x', STEPS);
    activity[14 + 6 + 3 + 1] = 4;   // file_id type 4 = an activity
    assert.throws(() => fitWorkout(activity), /not a workout/);
});

test('out of range: a .fit range as it is; a .zwo target ± 5% of FTP; cadence ± 5 rpm when it is one number', async () => {
    const {powerRange, cadenceRange, outside} = await import('../pages/src/plan.mjs');
    const plan = buildPlan(JSON.parse(JSON.stringify(combineWorkout({fit: fitWorkout(fitBytes('M', STEPS)), ftpW: 240}).workout)));
    const hard = plan.atoms[2];
    assert.deepEqual(powerRange(hard, hard.fromFrac, 300), {low: 288, high: 336}, 'the Garmin\'s watts, whatever FTP');
    assert.equal(outside(280, powerRange(hard, null, 240)), 'low');
    assert.equal(outside(300, powerRange(hard, null, 240)), null);
    assert.equal(outside(340, powerRange(hard, null, 240)), 'high');
    assert.deepEqual(cadenceRange(plan.atoms[1]), {low: 95, high: 105});
    assert.equal(outside(93, cadenceRange(plan.atoms[1])), 'low');
    const zwo = buildPlan(parseZwo(ZWO));
    const r = powerRange(zwo.atoms[1], zwo.atoms[1].fromFrac, 240);   // 75% of 240 = 180, ± 12
    assert.deepEqual([Math.round(r.low), Math.round(r.high)], [168, 192]);
    assert.deepEqual(cadenceRange(zwo.atoms[1]), {low: 95, high: 105}, 'Cadence="100" ± 5');
    assert.equal(powerRange(zwo.atoms[1], null, null), null, 'no FTP: nothing to say');
    assert.equal(outside(null, r), null);
    assert.equal(powerRange({kind: 'free'}, null, 240), null);
});

test('two opens in a row: the .fit and the .zwo of the same workout are a pair', async () => {
    const {sameWorkoutFiles} = await import('../pages/src/fit-workout.mjs');
    assert.ok(sameWorkoutFiles('VO2MAX_Intervals.fit', 'VO2MAX_Intervals.zwo'));
    assert.ok(sameWorkoutFiles('VO2MAX_Intervals.fit', 'VO2MAX_Intervals (1).zwo'), 'a second download');
    assert.ok(sameWorkoutFiles('a.fit', 'b.zwo', 'Micro intervals', 'Micro Intervals'), 'the workouts\' names');
    assert.ok(!sameWorkoutFiles('Sweet_spot.fit', 'VO2MAX.zwo', 'Sweet spot', 'VO2MAX'));
    assert.ok(!sameWorkoutFiles('a.fit', 'b.zwo', 'Workout', 'Workout'), 'the fallback name is no match');
});
