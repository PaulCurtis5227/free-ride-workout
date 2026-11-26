/*
 * Free Ride Workout — a Sauce for Zwift mod.
 * Copyright (C) 2026 Paul Curtis
 * SPDX-License-Identifier: GPL-3.0-or-later
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseZwo, buildPlan, positionAt, findRepeats, sectionNotes, decodeXml, targetText, targetShown, cadenceText, fmtTime,
        atomLine} from '../pages/src/plan.mjs';
import {targetShapes, zoneColor} from '../pages/src/graph.mjs';

// The shape TrainingPeaks sends to Zwift (2020 exports), with a 3-part repeat unrolled as Zwift has no such step.
const THREE_PART = `<workout_file>
    <author>Coach (via TrainingPeaks)</author>
    <name>Threshold 5x (2 / 1 / 2)</name>
    <description>Warm Up: 10 min easy, spin it up.
Main Set: 5 times: 2 min at 105%, 1 min at 90% high cadence, 2 min easy.
Keep the upper body quiet.

Cool Down: 5 min easy.

Don&apos;t skip the cool down &amp; eat after.</description>
    <sportType>bike</sportType>
    <tags/>
    <workout>
        <Warmup Duration="600" PowerLow="0.5" PowerHigh="0.75"/>
${[1, 2, 3, 4, 5].map(r => `        <SteadyState Duration="120" Power="1.05" Cadence="95">${r === 1 ? '\n            <textevent timeoffset="0" message="Seated, smooth"/>' : ''}
        </SteadyState>
        <SteadyState Duration="60" Power="0.9" Cadence="105">${r === 3 ? '\n            <textevent timeoffset="10" message="Spin it: 105 rpm"/>' : ''}
        </SteadyState>
        <SteadyState Duration="120" Power="0.55"/>`).join('\n')}
        <Cooldown Duration="300" PowerLow="0.6" PowerHigh="0.4"/>
    </workout>
</workout_file>`;

test('a 3-part repeat arrives unrolled and is found again: interval 3 of 5, part 2 of 3', () => {
    const plan = buildPlan(parseZwo(THREE_PART));
    assert.equal(plan.totalS, 600 + 5 * 300 + 300);
    assert.equal(plan.atoms.length, 1 + 15 + 1);
    const rep = plan.blocks.filter(b => b.kind === 'repeat');
    assert.equal(rep.length, 1);
    assert.equal(rep[0].reps, 5);
    assert.equal(rep[0].parts, 3);
    // 3rd rep starts at 600 + 2 × 300; part 2 starts 120 s in
    const t = 600 + 600 + 120 + 30;
    const pos = positionAt(plan, t);
    assert.equal(pos.atom.rep, 3);
    assert.equal(pos.atom.reps, 5);
    assert.equal(pos.atom.part, 2);
    assert.equal(pos.atom.label, 'Interval 3 of 5 · part 2 of 3');
    assert.equal(pos.leftS, 30);
    assert.equal(pos.block.title, 'Set 1: 5×');
    assert.deepEqual(pos.atom.cadence, {low: 105, high: 105});
    assert.equal(cadenceText(pos.atom.cadence), '105 rpm');
    assert.equal(positionAt(plan, 0).atom.label, 'Warm up');
    assert.equal(positionAt(plan, plan.totalS - 1).atom.label, 'Cool down');
});

test('step notes show from their time until the next one or the end of their set', () => {
    const plan = buildPlan(parseZwo(THREE_PART));
    assert.deepEqual(plan.notes.map(n => [n.atS, n.text]), [[600, 'Seated, smooth'], [600 + 600 + 120 + 10, 'Spin it: 105 rpm']]);
    assert.equal(positionAt(plan, 599).note, null);
    assert.equal(positionAt(plan, 600).note.text, 'Seated, smooth');
    assert.equal(positionAt(plan, 1000).note.text, 'Seated, smooth');
    assert.equal(positionAt(plan, 1330).note.text, 'Spin it: 105 rpm');
    assert.equal(positionAt(plan, 2099).note.text, 'Spin it: 105 rpm');
    assert.equal(positionAt(plan, 2100).note, null, 'not into the cool down');
    assert.equal(positionAt(plan, 1000).nextNote.text, 'Spin it: 105 rpm');
});

// The shape of a current TrainingPeaks export (2026-11): WU / MS / CD sections with "-----" rules, warm-up openers
// as plain steps with cadence and a note each, IntervalsT sets, easy steps between them.
const TABATA = `<workout_file>
	<author>Coach (via TrainingPeaks)</author>
	<name>VO2 micro intervals</name>
	<description>WU:
15-20 minutes warm up, progressing to Zone 2 with fast pedals
-----
MS:
20 seconds hard and 10 seconds easy, 8 times per set.
-----
CD:
Cool down 5-15 minutes</description>
	<sportType>bike</sportType>
	<tags/>
	<workout>
		<Warmup Duration="300" PowerHigh="0.55" PowerLow="0.35">
			<textevent timeoffset="0" message="Easy spinning"/>
		</Warmup>
		<SteadyState Duration="60" Power="0.95" Cadence="100">
			<textevent timeoffset="0" message="Fast pedal to open up"/>
		</SteadyState>
		<SteadyState Duration="720" Power="0.65">
		</SteadyState>
		<IntervalsT Repeat="9" OnDuration="20" OnPower="1.3" OffDuration="10" OffPower="0.35">
		</IntervalsT>
		<SteadyState Duration="480" Power="0.5">
		</SteadyState>
		<IntervalsT Repeat="9" OnDuration="20" OnPower="1.3" OffDuration="10" OffPower="0.35">
		</IntervalsT>
		<SteadyState Duration="480" Power="0.5">
		</SteadyState>
		<SteadyState Duration="330" Power="0.65">
		</SteadyState>
		<Cooldown Duration="600" PowerHigh="0.35" PowerLow="0.55">
		</Cooldown>
	</workout>
</workout_file>`;

test('a TrainingPeaks export: openers are warm up, sets numbered, easy steps not sets, notes end with their step', () => {
    const plan = buildPlan(parseZwo(TABATA));
    assert.deepEqual(plan.blocks.map(b => b.title),
        ['Warm up', 'Warm up', 'Warm up', 'Set 1: 9×', 'Recovery', 'Set 2: 9×', 'Recovery', 'Steady', 'Cool down']);
    const wu = '15-20 minutes warm up, progressing to Zone 2 with fast pedals';
    const ms = '20 seconds hard and 10 seconds easy, 8 times per set.';
    assert.deepEqual(plan.blocks.map(b => b.sectionNote ?? null), [wu, wu, wu, ms, null, ms, null, null, 'Cool down 5-15 minutes']);
    const opener = positionAt(plan, 330);
    assert.equal(opener.note.text, 'Fast pedal to open up');
    assert.equal(cadenceText(opener.atom.cadence), '100 rpm');
    assert.equal(positionAt(plan, 360).note, null, 'the opener note ends with the opener');
    assert.equal(positionAt(plan, 1080 + 65).atom.label, 'Interval 3 of 9 · on');
});

test('sections: an unnumbered main set is every set; with numbered ones it is set 1', () => {
    assert.deepEqual(sectionNotes('WU: easy\n---\nMS: hard\nCD: spin').map(s => [s.key, s.n, s.text]),
        [['warmup', null, 'easy'], ['set', null, 'hard'], ['cooldown', null, 'spin']]);
});

test('the description\'s sections land on their sets; entities decoded', () => {
    const plan = buildPlan(parseZwo(THREE_PART));
    const [warm, set1, cool] = plan.blocks;
    assert.equal(warm.sectionNote, '10 min easy, spin it up.');
    assert.equal(set1.sectionNote, '5 times: 2 min at 105%, 1 min at 90% high cadence, 2 min easy.\nKeep the upper body quiet.');
    assert.equal(cool.sectionNote, '5 min easy.');
    assert.match(plan.description, /Don't skip the cool down & eat after\./);
    assert.equal(positionAt(plan, 700).block.sectionNote, set1.sectionNote);
});

test('IntervalsT: on / recover, cadence and resting cadence, notes from the block start', () => {
    const zwo = `<workout_file><name>Sprints</name><description>Main Set: 8 sprints.
Main set 2: 30 min tempo.</description><workout>
<Warmup Duration="600" PowerHigh="0.8" PowerLow="0.6"></Warmup>
<IntervalsT Repeat="8" OnDuration="10" OnPower="3" OffDuration="440" OffPower="0.65" Cadence="110" CadenceResting="85">
<textevent timeoffset="0" message="Standing, launch at 18+ mph"/>
<textevent timeoffset="2260" message="Last three"/>
</IntervalsT>
<SteadyState Duration="1800" Power="0.85"></SteadyState>
<Cooldown Duration="300" PowerHigh="0.45" PowerLow="0.65"></Cooldown>
</workout></workout_file>`;
    const plan = buildPlan(parseZwo(zwo));
    assert.equal(plan.totalS, 600 + 8 * 450 + 1800 + 300);
    const p = positionAt(plan, 600 + 2 * 450 + 5);
    assert.equal(p.atom.label, 'Interval 3 of 8 · on');
    assert.deepEqual(p.atom.cadence, {low: 110, high: 110});
    assert.equal(p.leftS, 5);
    const r = positionAt(plan, 600 + 2 * 450 + 100);
    assert.equal(r.atom.label, 'Interval 3 of 8 · recover');
    assert.deepEqual(r.atom.cadence, {low: 85, high: 85});
    assert.equal(r.block.kind, 'intervals');
    assert.equal(positionAt(plan, 600 + 2260 + 1).note.text, 'Last three');
    assert.equal(positionAt(plan, 600 + 2260 + 1).atom.rep, 6);
    // sets: the sprints are set 1, the tempo set 2
    assert.equal(plan.blocks[1].sectionNote, '8 sprints.');
    assert.equal(plan.blocks[2].sectionNote, '30 min tempo.');
    assert.equal(plan.blocks[2].title, 'Set 2');
    // cooldown ramps from PowerLow to PowerHigh
    const cool = plan.atoms.at(-1);
    assert.equal(cool.fromFrac, 0.65);
    assert.equal(cool.toFrac, 0.45);
    assert.equal(targetText(cool, 240), '156 → 108 W');
    assert.equal(targetText(p.atom, 240), '720 W');
    assert.equal(targetText(p.atom, null), '300%');
});

test('targets in watts, percent of FTP or both; no FTP = percent', () => {
    const steady = {kind: 'steady', fromFrac: 0.95, toFrac: 0.95};
    const ramp = {kind: 'warmup', fromFrac: 0.35, toFrac: 0.55};
    assert.equal(targetText(steady, 240, 'watts'), '228 W');
    assert.equal(targetText(steady, 240, 'pct'), '95%');
    assert.equal(targetText(steady, 240, 'both'), '228 W (95%)');
    assert.equal(targetText(ramp, 240, 'pct'), '35% → 55%');
    assert.equal(targetText(ramp, 240, 'both'), '84 → 132 W (35% → 55%)');
    assert.equal(targetText(steady, null, 'both'), '95%', 'no FTP');
    assert.equal(targetText(steady, 240, 'junk'), '228 W', 'unknown units: watts');
    assert.equal(targetText({kind: 'free'}, 240, 'pct'), 'free ride');
    assert.deepEqual(targetShown(steady, 0.95, 240, 'watts'), {main: '228 W', sub: ''});
    assert.deepEqual(targetShown(steady, 0.95, 240, 'pct'), {main: '95%', sub: ''});
    assert.deepEqual(targetShown(steady, 0.95, 240, 'both'), {main: '228 W', sub: '95% FTP'});
    assert.deepEqual(targetShown(ramp, 0.45, 240, 'watts'), {main: '108 W', sub: '84 → 132 W'});
    assert.deepEqual(targetShown(ramp, 0.45, 240, 'pct'), {main: '45%', sub: '35% → 55%'});
    assert.deepEqual(targetShown(ramp, 0.45, 240, 'both'), {main: '108 W', sub: '84 → 132 W · 45%'});
    assert.deepEqual(targetShown(ramp, 0.45, null, 'watts'), {main: '45%', sub: '35% → 55%'});
    assert.equal(atomLine({durS: 60, ...steady, cadence: null}, 240, 'both'), '1:00 · 228 W (95%)');
});

test("Sauce's parsed shape (rpc.getWorkout) reads the same as a .zwo", () => {
    const sauce = {
        name: 'Over-unders', author: 'Coach (via TrainingPeaks)', description: 'It&apos;s hard',
        workout: [
            {type: 'warmup', Duration: '300', PowerLow: '0.5', PowerHigh: '0.7'},
            {type: 'steadystate', Duration: '60', Power: '0.95', CadenceLow: '85', CadenceHigh: '95',
             textEvents: [{type: 'textevent', timeoffset: '0', message: 'Under'}]},
            {type: 'steadystate', Duration: '30', Power: '1.1'},
            {type: 'steadystate', Duration: '60', Power: '0.95', CadenceLow: '85', CadenceHigh: '95'},
            {type: 'steadystate', Duration: '30', Power: '1.1', textEvents: [{type: 'textevent', timeoffset: '5', message: 'Over: stand'}]},
            {type: 'steadystate', Duration: '60', Power: '0.95', CadenceLow: '85', CadenceHigh: '95'},
            {type: 'steadystate', Duration: '30', Power: '1.1'},
            {type: 'freeride', Duration: '600'},
        ],
        totalDuration: 1170,
    };
    const plan = buildPlan(sauce);
    assert.equal(plan.description, "It's hard");
    const p = positionAt(plan, 300 + 90 + 70);
    assert.equal(p.atom.label, 'Interval 2 of 3 · over');
    assert.equal(positionAt(plan, 310).atom.label, 'Interval 1 of 3 · under');
    assert.equal(cadenceText(positionAt(plan, 310).atom.cadence), '85–95 rpm');
    assert.equal(positionAt(plan, 300 + 90 + 66).note.text, 'Over: stand');
    assert.equal(positionAt(plan, 1100).atom.label, 'Free ride');
    assert.equal(targetText(positionAt(plan, 1100).atom, 234), 'free ride');
});

test('findRepeats: no one-step repeats, nothing across a warmup, the widest cover wins', () => {
    const s = (d, p) => ({kind: 'steady', durS: d, fromFrac: p, toFrac: p, cadence: null});
    assert.deepEqual(findRepeats([s(60, 1), s(60, 1), s(60, 1)]), []);
    const A = s(60, 1), B = s(30, 0.5), C = s(90, 0.7);
    assert.deepEqual(findRepeats([A, B, A, B, A, B]), [{start: 0, k: 2, n: 3}]);
    assert.deepEqual(findRepeats([C, A, B, C, A, B, C]), [{start: 0, k: 3, n: 2}]);
    // ABAB + a different tail: 2 × 2 found, tail alone
    assert.deepEqual(findRepeats([A, B, A, B, C]), [{start: 0, k: 2, n: 2}]);
    const W = {kind: 'warmup', durS: 60, fromFrac: 1, toFrac: 1, cadence: null};
    assert.deepEqual(findRepeats([W, A, W, A]), []);
    // the same steps but another cadence are not the same step
    assert.deepEqual(findRepeats([A, B, {...A, cadence: {low: 90, high: 90}}, B]), []);
});

test('sectionNotes: labels in several spellings; unlabeled descriptions give none', () => {
    assert.deepEqual(sectionNotes('Not too much structure today.\nKeep it zone 2.'), []);
    const got = sectionNotes('Warm-up - 10 min\nSet 2: tempo\nCooldown: easy');
    assert.deepEqual(got.map(s => [s.key, s.n, s.text]), [['warmup', null, '10 min'], ['set', 2, 'tempo'], ['cooldown', null, 'easy']]);
});

test('decodeXml and the small formatters', () => {
    assert.equal(decodeXml('a &amp; b &lt;c&gt; &quot;d&quot; &#39;e&#x27;'), `a & b <c> "d" 'e'`);
    assert.equal(fmtTime(65), '1:05');
    assert.equal(fmtTime(3725), '1:02:05');
    assert.equal(fmtTime(0.2), '0:01');
    assert.equal(atomLine({durS: 60, kind: 'steady', fromFrac: 0.5, toFrac: 0.5, cadence: {low: 85, high: 85}}, 240), '1:00 · 120 W · 85 rpm');
});

test('the end of the workout and an empty one', () => {
    const plan = buildPlan(parseZwo(THREE_PART));
    const end = positionAt(plan, plan.totalS + 3);
    assert.equal(end.done, true);
    assert.equal(end.totalLeftS, 0);
    const empty = buildPlan(null);
    assert.equal(empty.totalS, 0);
    assert.equal(positionAt(empty, 0).atom, null);
    assert.equal(buildPlan(parseZwo('junk <not xml')).atoms.length, 0);
});

test('graph: target shapes clipped to the window, ramps sloped, zone colors', () => {
    const plan = buildPlan(parseZwo(THREE_PART));
    const shapes = targetShapes(plan, 540, 780);
    assert.equal(shapes[0].x0, 540);
    assert.equal(shapes[0].x1, 600);
    assert.ok(Math.abs(shapes[0].f0 - 0.725) < 1e-9);
    assert.equal(shapes[1].f0, 1.05);
    assert.equal(shapes.at(-1).x1, 780);
    assert.equal(zoneColor(1.05), zoneColor(1.1));
    assert.notEqual(zoneColor(0.5), zoneColor(1.2));
});
