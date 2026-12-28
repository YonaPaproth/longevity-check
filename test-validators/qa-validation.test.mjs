// Deterministic checks and their replay (#44). All texts are made up.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { againstSource, internal, outcomes, translation, validate } from '../scripts/qa/validation/checks.mjs';
import { readFindings } from '../scripts/qa/validation/cli.mjs';
import { intervals, pairs, quantities, relate, sentences } from '../scripts/qa/validation/quantities.mjs';
import { consistency, mutations, publicReplay, replay } from '../scripts/qa/validation/replay.mjs';
import { publicSensitivity, sensitivity } from '../scripts/qa/validation/sensitivity.mjs';

const root = path.resolve(import.meta.dirname, '..');
const read = (text, locale = 'en') => quantities(text, locale).map((q) => [q.value, q.unit]);
const names = (list) => list.map((s) => s.check);
const source = (...text) => [{ passages: text.map((t, i) => ({ id: `P${i + 1}`, text: t })) }];
const both = (text) => ({ de: text, en: text });

test('numbers are read in both notations, with unit and basis', () => {
  assert.deepEqual(read('n=1.250, 1.000 mg/kg, 0,5 g pro Tag, P = 0,048', 'de'), [[1250, null], [1000, 'mg/kg'], [0.5, 'g/day'], [0.048, null]]);
  assert.deepEqual(read('13 078 people, 1,000 mg, 150 mg.kg-1, 4 g/d, P = .47'), [[13078, null], [1000, 'mg'], [150, 'mg/kg'], [4, 'g/day'], [0.47, null]]);
  assert.deepEqual(read('6–40 months, a 12-week trial, 60–240-second bouts'), [[6, 'month'], [40, 'month'], [12, 'week'], [60, 's'], [240, 's']]);
  assert.deepEqual(read('0.75 mg', 'de'), [[0.75, 'mg']]); // English decimals in German text
});

test('digits in names and dates are not quantities', () => {
  assert.deepEqual(read('eIF5A, IL-6, B12, omega-3, the 3-back task, type 2 diabetes, on 21 November 2025'), []);
  assert.deepEqual(read('Typ-2-Diabetes, am 5. und 7.12.2025', 'de'), []);
});

test('units convert within a dimension and a missing unit is no contradiction', () => {
  const q = (value, unit) => ({ value, unit });
  assert.equal(relate(q(1, 'g'), q(1000, 'mg')), 'same');
  assert.equal(relate(q(12, 'month'), q(1, 'year')), 'same');
  assert.equal(relate(q(5, 'mg/kg'), q(5, 'mg/kg/day')), 'same');
  assert.equal(relate(q(5, 'mg/kg'), q(5, 'mg/day')), 'unit');
  assert.equal(relate(q(5, 'mg'), q(5, 'mcg')), 'unit');
  assert.equal(relate(q(5, null), q(5, 'mg')), 'same');
  assert.equal(relate(q(5, 'mg'), q(6, 'mg')), null);
});

test('intervals and pairs are read with sign and notation', () => {
  const [a] = intervals('hazard ratio, 0.83 [95% CI, 0.70-0.98]; P = .03', 'en');
  assert.deepEqual([a.estimate, a.low, a.high, a.ratio, a.p], [0.83, 0.7, 0.98, true, { sign: '=', value: 0.03 }]);
  const [b] = intervals('Differenz −0,03; 95%-KI −0,11 bis 0,05', 'de');
  assert.deepEqual([b.estimate, b.low, b.high, b.ratio], [-0.03, -0.11, 0.05, false]);
  assert.deepEqual(intervals('SMD 0.04 [-0.10, 0.18]', 'en').map((i) => [i.estimate, i.low, i.high]), [[0.04, -0.1, 0.18]]);
  assert.deepEqual(pairs('(12,5 vs. 15,0 %)', 'de').map((p) => [p.first, p.second]), [[12.5, 15]]);
  assert.equal(sentences('It was 3.1 vs. 2.1%. Then it ended.').length, 2);
});

test('an impossible interval or direction is noticed without a source', () => {
  assert.deepEqual(internal('HR 0.83 (95% CI 0.98 to 0.70)', 'en').map((s) => s.check), ['interval-order']);
  assert.deepEqual(names(internal('HR 1.83 (95% CI 0.70 to 0.98)', 'en')), ['estimate-outside-interval']);
  assert.deepEqual(names(internal('HR 0.90 (95% CI 0.70 to 1.15; P = 0.01)', 'en')), ['interval-against-p']);
  assert.deepEqual(names(internal('Nausea was less frequent (9.0 vs. 4.0%)', 'en')), ['direction-against-pair']);
  assert.deepEqual(names(internal('Das Risiko war höher (HR 0,83; 95%-KI 0,70–0,98)', 'de')), ['direction-against-ratio']);
  assert.deepEqual(internal('The risk was lower (HR 0.83; 95% CI 0.70–0.98; P = 0.03). Nausea was more frequent (9.0 vs. 4.0%).', 'en'), []);
});

test('numbers and units are compared with the source', () => {
  const text = source('Forty adults took 100 mg/kg for 3 h. The dose was 2 g daily.');
  assert.deepEqual(againstSource(both('100 mg/kg for 3 hours in 40 adults, 2,000 mg per day'), text).filter((s) => s.locale === 'en'), []);
  const [ten] = againstSource({ de: '', en: '1,000 mg/kg' }, text);
  assert.ok(ten.check === 'number-not-in-source' && ten.detail.includes('source: 100 mg/kg'));
  assert.deepEqual(names(againstSource({ de: '', en: '100 mcg/kg' }, text)), ['unit-not-in-source']);
  assert.deepEqual(againstSource(both('5 mg'), source()), []); // nothing supplied, nothing to compare
});

test('swapped groups, a changed interval and a turned effect are noticed', () => {
  const text = source('Events occurred in 12.5% with the drug and 15.0% with placebo (HR, 0.83 [95% CI, 0.70-0.98]).', 'More patients on the drug had nausea (9.0% vs. 4.0%). No effect on mood was found.');
  const check = (en) => names(againstSource({ de: '', en }, text));
  assert.deepEqual(check('Fewer events (12.5 vs. 15.0%; HR 0.83; 95% CI 0.70–0.98). Nausea was more frequent (9.0 vs. 4.0%). Mood did not change.'), []);
  assert.ok(check('Fewer events (12.5 vs. 15.0%). Nausea: 4.0 vs. 9.0%.').includes('groups-swapped'));
  assert.ok(check('HR 0.83; 95% CI 0.70–0.90').includes('interval-differs-from-source'));
  assert.deepEqual(check('Mood improved.'), ['effect-against-source']);
  assert.deepEqual(outcomes('Mood did not change. Pain improved, but pain was unchanged later.'), { mood: 'null', pain: 'mixed' });
});

test('the gaps of the earlier number check: sign, unit and groups are now noticed, a wrong endpoint is not', () => {
  const text = source('Weight changed by -2.5 kg (difference -2.5; 95% CI -4.0 to -1.0). Headache occurred in 9% with the drug vs. 4% with placebo, nausea in 7%. Pain: 30% vs. 20%. The dose was 200 mg.');
  const check = (en) => names(againstSource({ de: '', en }, text));
  assert.deepEqual(check('Weight changed by +2.5 kg.'), ['sign-differs-from-source']);
  assert.deepEqual(check('Weight fell by 2.5 kg.'), []);
  assert.ok(check('difference 2.5; 95% CI 1.0 to 4.0').includes('sign-differs-from-source'));
  assert.ok(check('Headache: 4 vs. 9%. Pain: 30 vs. 20%.').includes('groups-swapped'));
  assert.deepEqual(check('The dose was 200 mcg.'), ['unit-not-in-source']);
  assert.deepEqual(check('Headache: 4 vs. 9%.'), []); // gap: one pair alone, without a direction word
  assert.deepEqual(check('Nausea occurred in 9%.'), []); // gap: number of another endpoint
});

test('German and English have to agree', () => {
  assert.deepEqual(translation({ de: '1.250 Personen, 2× täglich 300 mg über 12 Wochen. Die Stimmung änderte sich nicht.', en: '1,250 people, 300 mg twice daily for 12 weeks. Mood did not change.' }), []);
  assert.deepEqual(names(translation({ de: '300 mg', en: '300 mcg' })), ['unit-differs', 'unit-differs']);
  assert.deepEqual(names(translation({ de: 'nach mehreren Wochen', en: 'after 12 weeks' })), ['number-only-in-en']);
  assert.deepEqual(names(translation({ de: 'Die Stimmung änderte sich nicht.', en: 'Mood improved markedly.' })), ['effect-differs']);
});

test('published findings can be read and planted errors are counted', () => {
  assert.ok(readFindings(root).length > 300);
  const item = { id: 'a', statement: { de: '30 Personen, 200 mg', en: '30 people, 200 mg' } };
  assert.ok(mutations(item.statement).some((m) => m.kind === 'unit' && m.both.de.includes('200 g')));
  const c = consistency([item, { id: 'b', statement: { de: '3 mg', en: '4 mg' } }]);
  assert.deepEqual([c.findings, c.flagged_findings], [2, 1]);
  assert.ok(Object.values(c.planted).every((p) => p.noticed === p.planted && p.planted > 0));
});

test('alternative scores never touch the originals and need a complete, explained audit', () => {
  const answer = (outcome, ...ids) => ({ outcome, found: new Set(ids) });
  const per = [
    { key: 'one', outcome: 'fail', findings: [{ id: 'x', severity: 'critical' }], models: { m: answer('unverifiable'), n: answer('fail', 'x') } },
    { key: 'two', outcome: 'pass', findings: [], models: { m: answer('pass'), n: answer('pass') } },
  ];
  const before = structuredClone(per), limits = { weights: { critical: 5, major: 2, minor: 1 }, threshold: 0.9 };
  const file = { errors: [{ case: 'one', model: 'm', primary: 'right-observation-wrong-verdict', secondary: null, why: 'Names it.' }],
    adjustments: [{ id: 'seen', case: 'one', accept: ['fail', 'unverifiable'], for_models: ['m'], credit: ['x'], reason: 'Names it.' }, { id: 'drop', case: 'one', exclude: true, reason: 'Disputed.' }, { id: 'less', case: 'one', severity: { x: 'minor' }, reason: 'Small.' }], scenarios: { lenient: ['seen'] } };
  const s = sensitivity(per, file, limits);
  assert.deepEqual([s.original.m.right, s.original.m.critical, s.original.n.right], [1, [0, 1], 2]);
  assert.deepEqual([s.scenarios.lenient.m.right, s.scenarios.lenient.m.critical, s.scenarios.lenient.n.right], [2, [1, 1], 2]);
  assert.deepEqual([s.single.drop.m.of, s.single.less.m.critical], [1, [0, 0]]);
  assert.deepEqual(per, before);
  assert.doesNotMatch(publicSensitivity(s), /"one"|seen|Names it/);
  const bad = (change) => assert.throws(() => sensitivity(per, { ...file, ...change }, limits));
  bad({ errors: [] }); // a wrong verdict without a category
  bad({ errors: [...file.errors, file.errors[0]] });
  bad({ adjustments: [{ id: 'seen', case: 'one', accept: ['pass'] }] }); // no reason
  bad({ adjustments: [{ ...file.adjustments[0], credit: ['y'] }] });
  bad({ scenarios: { odd: ['missing'] } });
});

test('signals add referrals and never remove one', () => {
  const row = (key, outcome, en) => ({ item: { statement: { de: en, en }, sources: source('The dose was 200 mg.') }, ref: { key, outcome, findings: outcome === 'fail' ? [{ id: 'x', severity: 'critical' }] : [] }, answers: { kimi: { status: 'valid', usd: 0.01, review: { outcome: 'pass' } } } });
  const rows = [row('good', 'pass', '200 mg'), row('bad', 'fail', '300 mg')];
  const s = { errors: { missed: [{ case: 'bad', severity: 'critical', by: ['kimi'] }] }, results: [{ architecture: 'kimi', gate: 'signals', frontier: 0, false_clearances: 1, cases: [{ case: 'good', cleared: true, expected: 'pass' }, { case: 'bad', cleared: true, expected: 'fail' }] }] };
  const r = replay(rows, s, { escalation: { sample_rate: 0.2 } });
  assert.deepEqual(r.routing, [{ architecture: 'kimi', gate: 'signals', frontier: 0, frontier_with_checks: 1, false_clearances: 1, false_clearances_with_checks: 0, clean_held_back: 0 }]);
  assert.equal(r.incremental[0].critical_missed_and_flagged, 1);
  assert.ok(!publicReplay(r).includes('good') && validate(rows[0].item).length === 0);
});
