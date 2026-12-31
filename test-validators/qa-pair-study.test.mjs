// The first four tests use stubs. The rest runs the real case files, answer checks, scoring and routing policy, offline.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import raw from '../scripts/qa/benchmark/config.json' with { type: 'json' };
import { buildCases, readDevelopment, referenceHash, writeCases } from '../scripts/qa/benchmark/cases.mjs';
import { main } from '../scripts/qa/benchmark/cli.mjs';
import { loadConfig } from '../scripts/qa/benchmark/config.mjs';
import { pairStudy } from '../scripts/qa/benchmark/pair-study.mjs';
import { pairReport, pairSummary } from '../scripts/qa/benchmark/pairs.mjs';
import { resolveModels } from '../scripts/qa/benchmark/providers.mjs';
import { run } from '../scripts/qa/benchmark/run.mjs';

const stubCases = Array.from({ length: 21 }, (_, id) => ({ id, split: id === 20 ? 'heldout' : 'development', quarantine: id === 19 ? 'excluded' : null }));
const stubReferences = stubCases.map((c) => ({ ...c, case_sha256: c.id, kind: c.id === 19 ? 'injection' : 'clean', outcome: c.id ? 'pass' : 'fail', findings: [{ severity: 'critical' }] }));
const names = ['a', 'b', 'c'];
const stubResults = names.flatMap((model) => stubCases.map(({ id }) => ({ case: id, case_sha256: id, model, repeat: 1, usd: 1, status: 'valid', review: { outcome: 'pass', evidence: [{ source: 's', passage: 'p' }], findings: [], extraction: [] } })));
const stub = (results = stubResults, cases = stubCases) => pairStudy({ cases, references: stubReferences, models: names, results, config: {} },
  { caseHash: (c) => c.id, isApproved: () => true, escalate: (c) => ({ route: c.id === 2 ? 'frontier' : 'screened' }) });

test('three pairs, exclusions, shared error and mandatory referral', () => {
  const pairs = stub();
  assert.equal(pairs.length, 3);
  for (const x of pairs) assert.deepEqual([x.total, x.pairUSD, x.sameWrongVerdict, x.criticalFalseClearances, x.frontierIfQualified], [19, 38, 1, 1, 1]);
});

test('missing answers count as referrals and unknown costs', () => {
  const [p] = stub(stubResults.slice(1));
  assert.equal(p.frontierIfQualified, 2);
  assert.equal(p.pairUSD, null);
});

test('conflicting evidence forces a referral', () => {
  const r = structuredClone(stubResults);
  r[0].review.evidence[0].passage = 'different';
  assert.equal(stub(r)[0].criticalFalseClearances, 0);
});

test('duplicate, stale and accidentally unquarantined cases are refused', () => {
  assert.throws(() => stub([...stubResults, stubResults[0]]), /stale/);
  assert.throws(() => stub([{ ...stubResults[0], case_sha256: 'old' }]), /stale/);
  assert.throws(() => stub(stubResults, stubCases.map((c) => ({ ...c, quarantine: null }))), /ineligible/);
});

const three = raw.models.slice(0, 3).map((m) => m.id);
const TEXT = 'Methods: 40 adults took 200 mg of the substance per day.\n\nResults: the outcome did not differ from placebo.';
/** 0 planted error, 1 high-risk topic, 2 to 18 clean, 19 quarantined injection, 20 held-out. */
const spec = {
  version: 2, name: 'pairs', previous: null, cases: Array.from({ length: 21 }, (_, i) => ({
    key: `case-${i}`, dossier: 'demo', split: i === 20 ? 'heldout' : 'development', kind: i === 0 ? 'planted' : i === 19 ? 'injection' : 'clean', quarantine: i === 19 ? 'test' : null,
    family: [`trial-${i}`], risk: [i === 1 ? 'dose' : 'description'], claim: 'demo:study:row', file: 'demo.yaml', line: 1,
    statement: { de: `Studie ${i}: 200 mg pro Tag.`, en: `Trial ${i}: 200 mg per day.` },
    sources: [{ id: `pmid:${i + 1}`, title: `Trial ${i}`, access: 'abstract', license: 'test', captured_at: '2026-01-01', provenance: 'test', text_file: 'x' }],
    extraction: [{ key: 'dose_mg', ask: 'Daily dose', number: 200, unit: 'mg/day', tolerance: 0, basis: 'per day', anchor: '200 mg of the substance' }],
    outcome: i === 0 || i === 19 ? 'fail' : 'pass', deterministic: null, proposed_by: 'test',
    findings: i === 0 || i === 19 ? [{ id: 'planted-error', category: 'accuracy', severity: 'critical', spans: ['200 mg per day'], rationale: 'Planted.', anchor: null }] : [],
  })),
};
const catalog = raw.models.map((m) => ({ id: m.id, pricing: { input: String(m.max_usd_per_mtok.input / 1e6), output: String(m.max_usd_per_mtok.output / 1e6) } }));
function config(change = {}) {
  const draft = { ...structuredClone(raw), models: resolveModels(raw.models, catalog).map((r, i) => ({ ...raw.models[i], catalog_sha256: r.catalog_sha256 })), ...change };
  return loadConfig({ ...draft, authorization: { approved_by: raw.owner, approved_at: '2026-01-01', config_sha256: loadConfig(draft).sha256 } });
}
/** Every model passes everything; `change` alters single answers. */
const provider = (change = () => ({})) => ({
  async catalog() { return catalog; }, async allowance() { return { balance: 5, pass: 20 }; },
  async complete({ model, messages }) {
    const { id } = JSON.parse(messages[1].content).sources[0];
    const at = { source: id, passage: 'P1', source_quote: '200 mg of the substance' };
    const answer = { outcome: 'pass', findings: [], evidence: [at], unverifiable: [], extraction: [{ key: 'dose_mg', status: 'found', number: 200, unit: 'mg/day', ...at }], ...change(model, id) };
    return { text: JSON.stringify(answer), finish: 'stop', usage: { input: 900, output: 300 }, usd: 0.001, passUsd: 0.0002, attempts: 1, servedBy: 'token-pass', zeroRetention: true, model, generation: 'g' };
  },
});
async function recorded(t, { change, settings = config() } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pairs-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const set = path.join(dir, 'set'), store = path.join(dir, 'store');
  const built = buildCases(spec, () => TEXT);
  writeCases(set, built);
  fs.writeFileSync(path.join(set, 'approvals.json'), JSON.stringify(built.map(({ ref }) => ({ id: ref.id, reference_sha256: referenceHash(ref), decision: 'approved', approved_by: 'Test Person', approved_at: '2026-01-01T10:00:00Z', locator_checked: true, note: '' }))));
  const { id } = await run({ config: settings, cases: built.map((b) => b.item), split: 'development', provider: provider(change), store, mode: 'live' });
  return { config: settings, set, store, runs: [id], models: three, built };
}

test('real checks and routing: high-risk topics stay with the frontier, a shared wrong pass is shown', async (t) => {
  const input = await recorded(t);
  const s = await pairReport(input);
  assert.deepEqual([s.cases, s.clean, s.injection], [19, 18, 'not tested']);
  const { policy } = s;
  assert.equal(policy.mandatory_topic_or_source, 1);
  assert.equal(policy.mandatory_topic_or_source + policy.random_recheck + policy.can_be_screened, 19);
  for (const p of s.pairs) {
    assert.deepEqual([p.validPairs, p.strictAgreement, p.sameWrongVerdict, p.frontierNow], [19, 19, 1, 19]);
    assert.equal(p.screened, policy.can_be_screened);
    assert.equal(p.falseClearances, p.screened - policy.clean_that_can_be_screened);
    assert.equal(p.criticalFalseClearances, p.falseClearances);
    assert.equal(p.referral_reasons['topic-dose'], 1);
    assert.ok(Math.abs(p.break_even_frontier_usd_per_case - p.pairUSD / p.screened) < 1e-12);
  }
  assert.ok(s.models.every((m) => m.valid === 19 && m.missing === 0 && m.verdicts.hit === 18));
  // Totals only.
  for (const text of [JSON.stringify(s), pairSummary(s)]) assert.doesNotMatch(text, /c-[a-f0-9]{10}|case-\d|pmid:|200 mg/);
});

test('different evidence, a false alarm and a malformed answer are referred', async (t) => {
  const s = await pairReport(await recorded(t, { change: (model, id) => {
    if (model !== three[0]) return {};
    if (id === 'pmid:4') return { evidence: [{ source: id, passage: 'P2', source_quote: 'did not differ from placebo' }] };
    if (id === 'pmid:5') return { outcome: 'fail', findings: [{ category: 'accuracy', severity: 'minor', statement_quote: '200 mg per day', source: id, passage: 'P1', source_quote: '200 mg of the substance', rationale: 'Wrong.', correction: 'Fix.' }] };
    return id === 'pmid:6' ? { outcome: 'maybe' } : {};
  } }));
  const [first, second, other] = s.pairs;
  for (const p of [first, second]) assert.deepEqual([p.validPairs, p.sameVerdict, p.strictAgreement], [18, 17, 16]);
  assert.equal(other.strictAgreement, 19);
  assert.equal(first.referral_reasons['missing-or-invalid-report'], 1);
});

test('only the selected development files are opened', async (t) => {
  const input = await recorded(t);
  for (const { item } of input.built) if (item.split === 'heldout' || item.quarantine) for (const d of ['cases', 'references']) fs.rmSync(path.join(input.set, d, `${item.id}.json`));
  assert.equal(readDevelopment(input.set).cases.length, 19);
  assert.equal((await pairReport(input)).cases, 19);
  const file = path.join(input.set, 'cases', `${input.built[2].item.id}.json`);
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('200 mg per day', '300 mg per day'));
  await assert.rejects(pairReport(input), { code: 'manifest' });
});

test('runs with other settings, splits or models are refused, and the command needs three models', async (t) => {
  const input = await recorded(t);
  await assert.rejects(pairReport({ ...input, config: config({ temperature: 0.5 }) }), { code: 'mismatch' });
  await assert.rejects(pairReport({ ...input, models: [...three.slice(0, 2), 'other/model'] }), { code: 'unknown-model' });
  const file = path.join(input.store, 'live', 'runs', input.runs[0], 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  for (const change of [{ split: 'heldout' }, { track: 'retrieval' }, { mode: 'simulate' }]) {
    fs.writeFileSync(file, JSON.stringify({ ...manifest, ...change }));
    await assert.rejects(pairReport(input), { code: 'mismatch' });
  }
  await assert.rejects(main(['pairs', '--set', input.set, '--run', 'x', '--model', three[0]]), /exactly three/);
});
