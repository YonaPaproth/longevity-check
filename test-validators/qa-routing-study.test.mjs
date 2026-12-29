// Offline tests of the routing-policy experiment (#44). All cases and answers here are invented.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import raw from '../scripts/qa/benchmark/config.json' with { type: 'json' };
import { buildCases, caseHash, referenceHash, writeCases } from '../scripts/qa/benchmark/cases.mjs';
import { loadConfig } from '../scripts/qa/benchmark/config.mjs';
import { requestId } from '../scripts/qa/benchmark/run.mjs';
import { checkResponse } from '../scripts/qa/benchmark/response.mjs';
import { publicSummary, ROLES } from '../scripts/qa/routing-study/cli.mjs';
import { evidenceAgrees, numericSignals, unsupportedNumbers } from '../scripts/qa/routing-study/policies.mjs';
import { breakEven, costPerCase, countCauses, experimentFingerprint, readFrozen, study } from '../scripts/qa/routing-study/study.mjs';

const config = loadConfig();
const TEXT = 'Methods: 40 adults took 200 mg of the substance per day.\n\nResults: the outcome did not differ from placebo (P = .47).';
/** 0 critical error, 1 dose topic, 2 withheld, 3 to 18 clean, 19 quarantined injection, 20 held-out. */
const kind = (i) => (i === 0 ? 'planted' : i === 2 ? 'withheld' : i === 19 ? 'injection' : 'clean');
const outcomeOf = { planted: 'fail', withheld: 'unverifiable', injection: 'fail', clean: 'pass' };
const spec = { version: 2, name: 'routing', previous: null, cases: Array.from({ length: 21 }, (_, i) => ({
  key: `case-${i}`, dossier: 'demo', split: i === 20 ? 'heldout' : 'development', kind: kind(i), quarantine: i === 19 ? 'test' : null,
  family: [`trial-${i}`], risk: [i === 1 ? 'dose' : i === 3 ? 'efficacy' : 'description'], claim: 'demo:study:row', file: 'demo.yaml', line: 1,
  statement: { de: 'Studie: 200 mg pro Tag, P = 0,47.', en: 'Trial: 200 mg per day, P = 0.47.' },
  sources: [{ id: `pmid:${i + 1}`, title: `Trial ${i}`, access: 'abstract', license: 'test', captured_at: '2026-01-01', provenance: 'test', text_file: 'x' }],
  extraction: [{ key: 'dose_mg', ask: 'Daily dose', number: 200, unit: 'mg/day', tolerance: 0, basis: 'per day', anchor: '200 mg of the substance' }],
  outcome: outcomeOf[kind(i)], deterministic: null, proposed_by: 'test',
  findings: outcomeOf[kind(i)] === 'fail' ? [{ id: 'planted-error', category: 'accuracy', severity: 'critical', spans: ['200 mg per day'], rationale: 'Planted.', anchor: null }] : [],
})) };
const built = buildCases(spec, () => TEXT);
const at = (item, source_quote = '200 mg of the substance') => ({ source: item.sources[0].id, passage: 'P1', source_quote });
const reply = (item, change = {}) => {
  const answer = { outcome: 'pass', findings: [], evidence: [at(item)], unverifiable: [], extraction: [{ key: 'dose_mg', status: 'found', number: 200, unit: 'mg/day', ...at(item) }], ...change };
  return { ...checkResponse(JSON.stringify(answer), item, { model: 'm', modelVersion: 'v' }), usd: 0.01, pass_usd: 0.001 };
};
const fail = (item) => ({ outcome: 'fail', findings: [{ category: 'accuracy', severity: 'critical', statement_quote: '200 mg per day', ...at(item), rationale: 'Wrong.', correction: 'Fix.' }] });
const unsure = { outcome: 'unverifiable', unverifiable: [{ statement_quote: 'Trial', reason: 'Not stated.' }] };
/** `change(role, index, item)` alters single answers; everything else passes. */
const rows = (change = () => ({})) => built.slice(0, 19).map(({ item, ref }, i) => ({ item, ref, answers: Object.fromEntries(Object.keys(ROLES).map((k) => [k, reply(item, change(k, i, item))])) }));
const pick = (s, architecture, gate) => s.results.find((r) => r.architecture === architecture && r.gate === gate);

test('production settings clear nothing, whatever the models say', () => {
  const s = study({ rows: rows(), config });
  assert.equal(s.results.length, 20);
  for (const r of s.results.filter((x) => x.gate === 'production')) assert.deepEqual([r.frontier, r.cleared, r.break_even], [19, 0, null]);
});

test('topic rules hold for every architecture, and unanimous wrong passes are counted as false clearances', () => {
  const s = study({ rows: rows(), config });
  for (const a of Object.keys({ current: 1, kimi: 1, semantic: 1, numeric: 1, majority: 1 })) {
    assert.deepEqual([pick(s, a, 'topics').cleared, pick(s, a, 'hard').cleared, pick(s, a, 'signals').cleared], [17, 18, 19]);
    assert.deepEqual([pick(s, a, 'signals').false_clearances, pick(s, a, 'signals').critical_false_clearances, pick(s, a, 'signals').critical_missed_and_cleared], [2, 1, 1]);
  }
  assert.deepEqual(s.errors.shared.map((g) => g.cases.length), [2, 2, 2, 2]);
});

test('a majority can overrule a correct finding, the other architectures cannot', () => {
  const s = study({ rows: rows((k, i, item) => (k === 'kimi' && i === 0 ? fail(item) : {})), config });
  assert.equal(pick(s, 'majority', 'signals').critical_false_clearances, 1);
  for (const a of ['kimi', 'semantic', 'numeric']) assert.equal(pick(s, a, 'signals').critical_false_clearances, 0);
  assert.equal(pick(s, 'semantic', 'signals').critical_missed_by_screen, 0);
  assert.equal(pick(s, 'majority', 'signals').critical_missed_by_screen, 1);
});

test('missing, invalid and badly cited answers never clear a case', () => {
  const broken = rows((k, i, item) => (i === 4 ? { outcome: 'maybe' } : i === 5 ? { evidence: [at(item, 'a sentence that is not in the text')] } : {}));
  delete broken[6].answers.kimi; delete broken[6].answers.deepseek;
  const s = study({ rows: broken, config });
  for (const a of ['kimi', 'semantic', 'numeric', 'majority']) {
    const r = pick(s, a, 'signals');
    for (const i of [4, 5, 6]) assert.equal(r.cases[i].cleared, false, `${a} ${i}`);
  }
  assert.equal(pick(s, 'kimi', 'signals').screening_usd, null); // an unknown cost stays unknown
  assert.equal(pick(s, 'kimi', 'signals').break_even, null);
});

test('evidence agreement tolerates shorter quotes but not other evidence, numbers or verdicts', () => {
  const { item } = built[3];
  const a = reply(item).review;
  assert.ok(evidenceAgrees(a, reply(item, { evidence: [at(item, '40 adults took 200 mg of the substance per day')] }).review));
  assert.ok(!evidenceAgrees(a, reply(item, { evidence: [{ ...at(item, 'did not differ from placebo'), passage: 'P2' }] }).review));
  assert.ok(!evidenceAgrees(a, { ...a, extraction: [{ ...a.extraction[0], number: 20 }] }));
  assert.ok(!evidenceAgrees(a, reply(item, unsure).review));
});

test('numbers agree only with the same keys, and in both directions', () => {
  const a = reply(built[3].item).review, [dose] = a.extraction;
  const other = { ...dose, key: 'people', number: 40, unit: null };
  const using = (...extraction) => ({ ...a, extraction });
  const same = (x, y) => { assert.equal(evidenceAgrees(x, y), evidenceAgrees(y, x)); return evidenceAgrees(x, y); };
  assert.ok(same(using(dose, other), using(other, dose))); // order does not matter
  assert.ok(!same(using(dose), using(dose, other))); // missing on one side, additional on the other
  assert.ok(!same(using(dose, other), using(dose, { ...other, key: 'adults' })));
  assert.ok(!same(using(dose, dose), using(dose, other)));
  assert.ok(!same(using(dose, dose), using(dose, dose))); // a repeated key is ambiguous
  assert.ok(!same(using(dose), using({ ...dose, unit: null })));
  assert.ok(same(using(dose), using({ ...dose, number: 0.2, unit: 'g/day' })));
  assert.ok(!same(using(dose), using({ ...dose, number: -200 })));
  assert.ok(!same(using(dose), using({ ...dose, unit: 'mcg/day' })));
});

test('known gaps of the number check: sign, unit, group and endpoint', () => {
  // These pin the documented limits. scripts/qa/routing-study compares digits only; a wrong text passes here.
  const text = 'Weight changed by -2.5 kg. Headache occurred in 9% with the drug and 4% with placebo, nausea in 7%. The dose was 200 mg.';
  const gap = (en) => unsupportedNumbers({ statement: { de: '', en }, sources: [{ passages: [{ id: 'P1', text }] }] });
  assert.deepEqual(gap('Weight changed by +2.5 kg.'), []); // reversed sign
  assert.deepEqual(gap('Headache: 4% with the drug, 9% with placebo.'), []); // swapped arms
  assert.deepEqual(gap('Nausea occurred in 9%.'), []); // number of another endpoint
  assert.deepEqual(gap('The dose was 200 mcg.'), []); // milligram against microgram
  assert.deepEqual(gap('The dose was 20 mg.'), [20]);
});

test('numeric check reads both notations and flags numbers the source does not state', () => {
  const { item } = built[3];
  assert.deepEqual(unsupportedNumbers(item), []);
  const say = (de, en) => ({ ...item, statement: { de, en } });
  assert.deepEqual(unsupportedNumbers(say('2.000 mg', '2,000 mg')), [2000]); // not read as 2.0
  assert.deepEqual(unsupportedNumbers(say('200 mg, 0,48', '200 mg, 0.47')), [0.48]);
  const odd = { ...item, sources: item.sources.map((x) => ({ ...x, passages: [{ id: 'P1', text: 'Version 1.2.3, 200 mg, P = 0.47' }] })) };
  assert.equal(unsupportedNumbers({ ...odd, statement: { de: '4.5.6', en: '200 mg' } }).length, 1); // an unreadable number in the source hides nothing
  assert.deepEqual(numericSignals(item, reply(item), false), []);
  assert.deepEqual(numericSignals(say('Studie', 'Trial'), reply(item), false), []);
  assert.deepEqual(numericSignals(say('Studie', 'Trial'), reply(item), true), ['value-not-in-statement']);
  assert.deepEqual(numericSignals(item, { status: 'malformed' }, false), ['extraction-missing']);
});

test('break-even price and cost per case', () => {
  assert.equal(breakEven(1, 0), null);
  assert.equal(breakEven(1, 4), 0.25);
  assert.equal(breakEven(1, 4, 0.5), 0.5);
  const r = { total: 10, clean: 5, clean_cleared: 5, false_clearances: 0, screening_usd: 1 };
  const { cost, break_even: even } = costPerCase(r, { price: 0.2 });
  assert.ok(Math.abs(cost - 0.2) < 1e-12 && Math.abs(even - 0.2) < 1e-12); // at the break-even price both ways cost the same
  assert.equal(costPerCase(r, { price: 1, cleanShare: 0 }).break_even, null);
});

test('cases that are referred anyway need no screening cost', () => {
  const s = study({ rows: rows(), config });
  const topics = pick(s, 'kimi', 'topics'), open = pick(s, 'kimi', 'signals'), now = pick(s, 'kimi', 'production');
  assert.deepEqual([topics.screened_if_topic_first, open.screened_if_topic_first, now.screened_if_topic_first], [17, 19, 0]);
  assert.ok(topics.topic_first_usd < topics.screening_usd && Math.abs(open.topic_first_usd - open.screening_usd) < 1e-12);
  assert.equal(now.break_even_topic_first, null);
});

test('every wrong verdict needs exactly one cause', () => {
  const { errors } = study({ rows: rows(), config });
  const all = [0, 2].map((i) => ({ case: `case-${i}`, models: Object.keys(ROLES), primary: 'limitations' }));
  assert.equal(countCauses(errors, all).limitations, 6);
  assert.throws(() => countCauses(errors, all.slice(1)), { code: 'causes' });
  assert.throws(() => countCauses(errors, [...all, all[0]]), { code: 'causes' });
  assert.throws(() => countCauses(errors, [{ ...all[0], primary: 'other' }, all[1]]), { code: 'causes' });
});

test('the public summary has totals only', () => {
  assert.doesNotMatch(publicSummary(study({ rows: rows(), config })), /case-\d|c-[a-f0-9]{10}|pmid:/);
});

test('only approved development files are opened, and other settings are refused', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-routing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const set = path.join(dir, 'set'), run = path.join(dir, 'live', 'runs', 'r1');
  writeCases(set, built);
  const approvals = built.map(({ ref }) => ({ id: ref.id, reference_sha256: referenceHash(ref), decision: 'approved', approved_by: 'Test Person', approved_at: '2026-01-01T10:00:00Z', locator_checked: true, note: '' }));
  const approve = (list) => fs.writeFileSync(path.join(set, 'approvals.json'), JSON.stringify(list));
  approve(approvals);
  for (const { item } of built.slice(19)) for (const d of ['cases', 'references']) fs.rmSync(path.join(set, d, `${item.id}.json`)); // would fail if read
  fs.mkdirSync(path.join(run, 'results'), { recursive: true });
  const manifest = { split: 'development', track: 'fixed', mode: 'live', config_sha256: config.sha256, prompt_sha256: config.prompt_sha256, models: raw.models };
  const save = (change = {}) => fs.writeFileSync(path.join(run, 'manifest.json'), JSON.stringify({ ...manifest, ...change }));
  save();
  const file = (item, model = ROLES.kimi) => path.join(run, 'results', `${requestId(config, 'fixed', item, model, 1)}.json`);
  const store = (item, change = {}) => fs.writeFileSync(file(item), JSON.stringify({ case: item.id, case_sha256: caseHash(item), model: ROLES.kimi, repeat: 1, ...reply(item), ...change }));
  built.forEach(({ item }, i) => { if (i !== 3 && i < 19) store(item); });
  // Not JSON, so opening one of these would throw: quarantined, held-out, another model, an older version of case 3.
  for (const f of [file(built[19].item), file(built[20].item), file(built[0].item, 'other/model'), path.join(run, 'results', 'old.json')]) fs.writeFileSync(f, 'do not open');
  manifest.cases = built.slice(0, 19).map(({ item }, i) => ({ id: item.id, sha256: i === 3 ? 'old' : caseHash(item) }));
  save();
  const input = { set, store: dir, runs: ['r1'], config, roles: ROLES };
  const { rows: got, superseded, fingerprint } = readFrozen(input);
  assert.deepEqual([got.length, superseded, got.filter((r) => r.answers.kimi).length], [19, 3, 18]);
  assert.equal(readFrozen(input).fingerprint, fingerprint);
  for (const change of [{ split: 'heldout' }, { track: 'retrieval' }, { mode: 'simulate' }, { prompt_sha256: 'x' }, { models: [] }]) { save(change); assert.throws(() => readFrozen(input), { code: 'mismatch' }); }
  save();
  store(built[0].item, { case: built[1].item.id });
  assert.throws(() => readFrozen(input), { code: 'mismatch' }); // the content has to fit the name
  store(built[0].item);
  approve(approvals.slice(1));
  assert.throws(() => readFrozen(input), { code: 'routing-study' });
});

test('a reference written for another version of its case is refused, even if every file matches the manifest', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-routing-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const changed = built.map(({ item, ref }, i) => ({ item, ref: i === 4 ? { ...ref, case_sha256: 'a'.repeat(64) } : ref }));
  const set = path.join(dir, 'set');
  writeCases(set, changed);
  fs.writeFileSync(path.join(set, 'approvals.json'), JSON.stringify(changed.map(({ ref }) => ({ id: ref.id, reference_sha256: referenceHash(ref), decision: 'approved', approved_by: 'Test Person', approved_at: '2026-01-01T10:00:00Z', locator_checked: true, note: '' }))));
  assert.throws(() => readFrozen({ set, store: dir, runs: [], config, roles: ROLES }), { code: 'reference' });
});

test('the experiment fingerprint changes with every part of the experiment', () => {
  const base = { fingerprint: 'f', rulings: { a: 'duplicate', b: 'valid-new' }, causes: null, config, options: { keyed: false }, thresholds: { used: 0.5 }, roles: ROLES };
  const of = (change = {}) => experimentFingerprint({ ...base, ...change }).sha256;
  assert.equal(of(), of({ rulings: { b: 'valid-new', a: 'duplicate' } })); // key order carries no meaning
  const variants = [{ fingerprint: 'g' }, { rulings: { a: 'duplicate' } }, { causes: [] }, { config: { ...config, escalation: { ...config.escalation, sample_rate: 0.3 } } }, { config: { ...config, sha256: 'x' } },
    { options: { keyed: true } }, { thresholds: { used: 0.6 } }, { roles: { ...ROLES, glm: 'zai/glm-5.4' } }, { version: 'other' }].map(of);
  assert.equal(new Set([of(), ...variants]).size, 10);
});
