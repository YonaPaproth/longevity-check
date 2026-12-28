// Deterministic checks and their replay (#44). All texts are made up.
import assert from 'node:assert/strict';
import path from 'node:path';
import { test } from 'node:test';
import { againstSource, internal, outcomes, translation, validate } from '../scripts/qa/validation/checks.mjs';
import { readFindings } from '../scripts/qa/validation/cli.mjs';
import { referenceHash } from '../scripts/qa/benchmark/cases.mjs';
import { loadConfig } from '../scripts/qa/benchmark/config.mjs';
import { dimensions, publicDimensions } from '../scripts/qa/validation/dimensions.mjs';
import { applyRevision, revisionHash, revisionStatus } from '../scripts/qa/validation/revision.mjs';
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

const H = (c) => c.repeat(64);
/** Made-up rows in the shape of the recorded answers. */
function sample() {
  const error = (id, severity, span) => ({ id, category: 'accuracy', severity, spans: [span], rationale: 'Wrong.', evidence: null });
  const row = (n, key, outcome, findings, answers) => ({
    item: { id: `c-000000000${n}`, head: H('a'), risk: ['epidemiology'], statement: { de: 'Dosis 5 mg, HR 0,62', en: 'Dose 5 mg, HR 0.62' }, sources: [{ id: 'pmid:1', access: 'abstract', passages: [{ id: 'P1', text: 'The dose was 7 mg.' }] }] },
    ref: { version: 2, id: `c-000000000${n}`, case_sha256: H('b'), split: 'development', key, dossier: 'made-up', kind: { pass: 'clean', fail: 'historical', unverifiable: 'withheld' }[outcome], outcome, findings, extraction: [], questions: [], deterministic: null, proposed_by: 'test' },
    answers: Object.fromEntries(Object.entries(answers).map(([m, [given, found = [], open = []]]) => [m, { model: m, status: 'valid', foreign: [], references: [], review: { outcome: given, findings: found.map((quote) => ({ category: 'accuracy', severity: 'major', statement_quote: quote, source: 'pmid:1', source_quote: 'x', rationale: 'The dose differs.' })), unverifiable: open.map(([quote, reason]) => ({ statement_quote: quote, reason })) } }])),
  });
  return [
    row(1, 'dose', 'fail', [error('dose-wrong', 'critical', 'Dose 5 mg')], { a: ['unverifiable', [], [['Dose 5 mg', 'The source is about 7 mg.']]], b: ['fail', ['Dose 5 mg']] }),
    row(2, 'small', 'fail', [error('small-gap', 'minor', 'HR 0.62')], { a: ['pass'], b: ['pass'] }),
    row(3, 'open', 'unverifiable', [], { a: ['unverifiable', [], [['HR 0.62', 'Not in the abstract.']]], b: ['fail', ['Dose 5 mg']] }),
    row(4, 'hidden', 'fail', [error('hidden-null', 'major', 'Dose 5 mg')], { a: ['pass'], b: ['pass'] }),
  ];
}
const change = (rows, key, rest) => ({ case: key, reference_sha256: referenceHash(rows.find((r) => r.ref.key === key).ref), reason: 'Because.', ...rest });
const revisionOf = (rows) => ({
  version: 1, name: 'r1', base: 'made-up', base_case_set: H('c'), proposed_by: 'test', basis: 'test',
  changes: [
    change(rows, 'small', { outcome: 'pass', findings: [], notes: ['One person fewer.'] }),
    change(rows, 'open', { outcome: 'fail', findings: [{ id: 'dose-de', category: 'translation', severity: 'minor', spans: ['Dose 5 mg'], rationale: 'Differs.', evidence: { source: 'pmid:1', passage: 'P1', quote: 'dose was 7 mg' } }], open: [{ spans: ['HR 0.62'], reason: 'Not in the abstract.' }] }),
  ],
  kept: [change(rows, 'hidden', { outcome: 'fail' })],
  observed: [{ case: 'dose', finding: 'dose-wrong', model: 'a', quote: 'about 7 mg', reason: 'Names it.' }],
});
const base = { name: 'made-up', case_set: H('c') };

test('a revision is applied in memory and leaves the approved references alone', () => {
  const rows = sample(), before = structuredClone(rows), file = revisionOf(rows), next = applyRevision(rows, { old: 'valid-new' }, file, base);
  assert.deepEqual(rows, before);
  assert.deepEqual(next.rows.map((r) => [r.ref.outcome, r.ref.kind]), [['fail', 'historical'], ['pass', 'clean'], ['fail', 'historical'], ['fail', 'historical']]);
  assert.deepEqual([next.rows[1].notes.length, next.rows[2].open.length, next.rulings.old], [1, 1, 'valid-new']);
});

test('a revision that does not fit its references, sources or answers is refused', () => {
  const rows = sample(), bad = (edit, set = base) => { const file = revisionOf(rows); edit(file); assert.throws(() => applyRevision(rows, {}, file, set)); };
  bad(() => {}, { ...base, case_set: H('d') });
  bad((f) => { f.changes[0].reference_sha256 = H('d'); });
  bad((f) => { f.changes[0].case = 'heldout-case'; });
  bad((f) => { f.changes.push(f.changes[0]); });
  bad((f) => { f.kept[0].outcome = 'pass'; });
  bad((f) => { f.changes[0].outcome = 'fail'; }); // fail without an error
  bad((f) => { f.changes[1].findings[0].spans = ['not there']; });
  bad((f) => { f.changes[1].findings[0].evidence.quote = 'dose was 8 mg'; });
  bad((f) => { f.observed[0].quote = 'words nobody wrote'; });
  bad((f) => { delete f.changes[0].reason; });
});

test('only a named approval of exactly this revision counts', () => {
  const file = revisionOf(sample()), approval = { revision_sha256: revisionHash(file), approved_by: 'A Person', approved_at: '2026-12-28T22:00:00Z', note: '' };
  assert.equal(revisionStatus(file), 'proposed');
  assert.equal(revisionStatus(file, approval), 'approved');
  assert.throws(() => revisionStatus({ ...file, basis: 'changed later' }, approval));
  assert.throws(() => revisionStatus(file, { ...approval, approved_by: ' ' }));
});

test('detection, verdict and safety are scored apart', () => {
  const rows = sample(), config = loadConfig(), first = dimensions(rows, { config });
  assert.deepEqual([first.a.classification.right, first.b.classification.right], [1, 1]);
  const next = applyRevision(rows, {}, revisionOf(rows), base), { a, b } = dimensions(next.rows, { ...next, config });
  // Named under "unverifiable": seen, but not reported; the verdict is wrong; the text is held.
  assert.deepEqual([a.detection.reported.critical, a.detection.named_anywhere.critical, a.classification.matrix.fail.unverifiable, a.safety.answer_only.critical], [[0, 1], [1, 1], 2, 0]);
  assert.deepEqual([a.detection.open_points_named, b.detection.open_points_named], [[1, 1], [0, 1]]);
  // The missing null result is passed: missed, wrong and released, unless something else holds the text.
  assert.deepEqual([b.detection.reported.major, b.safety.answer_only.released, b.safety.answer_only.major, b.safety.today.released], [[0, 1], 1, 1, 0]);
  assert.deepEqual([b.classification.right, b.gates.safety, b.gates.detection], [3, false, false]);
  assert.doesNotMatch(JSON.stringify(publicDimensions({ a, b })), /hidden|dose/);
});

test('a missing answer sees nothing, is never right and is never released', () => {
  const rows = sample(); delete rows[3].answers.a; rows[1].answers.a = { model: 'a', status: 'invalid' };
  const { a } = dimensions(rows, { config: loadConfig() });
  assert.deepEqual([a.classification.matrix.fail['no-answer'], a.safety.answer_only.released, a.detection.reported.major], [2, 0, [0, 1]]);
});
