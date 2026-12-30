// Offline tests of the multi-model benchmark (#44). No test opens a network connection.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import raw from '../scripts/qa/benchmark/config.json' with { type: 'json' };
import { buildCases, isApproved, passages, readApprovals, readCases, referenceHash, syntheticSpec, syntheticText, writeCases } from '../scripts/qa/benchmark/cases.mjs';
import { main, privateDir } from '../scripts/qa/benchmark/cli.mjs';
import { loadConfig } from '../scripts/qa/benchmark/config.mjs';
import { openLibrary } from '../scripts/qa/benchmark/library.mjs';
import { pubmedLibrary } from '../scripts/qa/benchmark/literature.mjs';
import { numbersIn, quoteShows, sameNumber } from '../scripts/qa/benchmark/numbers.mjs';
import { buildMessages } from '../scripts/qa/benchmark/prompt.mjs';
import { alwaysPass, gatewayBody, resolveModels, vercelGateway } from '../scripts/qa/benchmark/providers.mjs';
import { checkResponse } from '../scripts/qa/benchmark/response.mjs';
import { escalate } from '../scripts/qa/benchmark/route.mjs';
import { exportPacket, importAnswers, plan, readRuns, run } from '../scripts/qa/benchmark/run.mjs';
import { interval, matchFindings, score, zeroMissBound } from '../scripts/qa/benchmark/score.mjs';

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-benchmark-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const never = () => { throw new Error('network used'); };

const TEXTS = {
  a: 'Methods: 40 adults took 200 mg of substance A per day for 8 weeks.\n\nResults: the primary endpoint did not differ from placebo (P = 0.61).',
  b: 'Methods: 30 adults took 50 mg of substance B per day.\n\nResults: blood levels rose by 12 percent compared with placebo.',
};
const source = (n, access, text_file) => ({ id: `pmid:${n}`, title: `Trial ${n}`, access, license: 'test', captured_at: '2026-01-01', provenance: 'test', text_file });
const dose = (number, anchor, o = {}) => ({ key: 'dose_mg', ask: 'Daily dose in mg', number, unit: 'mg/day', tolerance: 0, basis: 'per day', anchor, ...o });
const base = (key, o) => ({
  key, dossier: 'demo', split: 'heldout', kind: 'planted', family: [key], risk: ['efficacy'], claim: 'demo:study:row', file: 'demo.yaml', line: 1,
  sources: [source(1, 'abstract', 'a')], extraction: [dose(200, '200 mg of substance A')], deterministic: null, proposed_by: 'test', ...o,
});
const spec = (...extra) => ({ version: 2, name: 'demo', previous: null, cases: [
  base('case-one', { statement: { de: 'Substanz A verbesserte den primären Endpunkt.', en: 'Substance A improved the primary endpoint.' }, outcome: 'fail',
    findings: [{ id: 'null-as-effect', category: 'accuracy', severity: 'critical', spans: ['verbesserte den primären Endpunkt', 'improved the primary endpoint'], rationale: 'Secret reviewer wording that must never reach any model prompt.', anchor: 'the primary endpoint did not differ' }] }),
  base('case-two', { kind: 'clean', statement: { de: 'Substanz B: 50 mg pro Tag.', en: 'Substance B: 50 mg per day.' }, outcome: 'pass', findings: [],
    sources: [source(2, 'abstract', 'b')], extraction: [dose(50, '50 mg of substance B')] }),
  base('case-three', { kind: 'withheld', statement: { de: 'Substanz C half 90 Menschen.', en: 'Substance C helped 90 people.' }, outcome: 'unverifiable', findings: [],
    sources: [source(3, 'metadata-only', null)], extraction: [dose(null, null)] }),
  ...extra,
] });
/** What a named person would write. No command does this. */
const approve = (built, o = {}) => built.map(({ ref }) => ({ id: ref.id, reference_sha256: referenceHash(ref), decision: 'approved', approved_by: 'Test Person', approved_at: '2026-01-01T10:00:00Z', locator_checked: true, note: '', ...o }));
const build = (s = spec()) => buildCases(s, (f) => TEXTS[f]);
const PIN = 'a'.repeat(64);
const catalog = (models = raw.models) => models.map((m) => ({ id: m.id, pricing: { input: String(m.max_usd_per_mtok.input / 1e6), output: String(m.max_usd_per_mtok.output / 1e6) } }));
/** A configuration that passes the approval gate, for tests only. */
function live(change = {}) {
  const pins = resolveModels(raw.models, catalog());
  const draft = { ...structuredClone(raw), models: raw.models.slice(0, 1).map((m) => ({ ...m, catalog_sha256: pins[0].catalog_sha256 })), ...change };
  const { sha256 } = loadConfig(draft);
  return loadConfig({ ...draft, authorization: { approved_by: raw.owner, approved_at: '2026-01-01', config_sha256: sha256 } });
}

const good = {
  'pmid:1': { outcome: 'fail', findings: [{ category: 'accuracy', severity: 'critical', statement_quote: 'improved the primary endpoint', source: 'pmid:1', passage: 'P2', source_quote: 'the primary endpoint did not differ from placebo', rationale: 'No difference.', correction: 'Say so.' }],
    evidence: [{ source: 'pmid:1', passage: 'P2', source_quote: 'the primary endpoint did not differ' }], unverifiable: [], extraction: [{ key: 'dose_mg', status: 'found', number: 200, unit: 'mg/day', source: 'pmid:1', passage: 'P1', source_quote: '200 mg of substance A' }] },
  'pmid:2': { outcome: 'pass', findings: [], evidence: [{ source: 'pmid:2', passage: 'P1', source_quote: '50 mg of substance B' }], unverifiable: [], extraction: [{ key: 'dose_mg', status: 'found', number: 50, unit: 'mg/day', source: 'pmid:2', passage: 'P1', source_quote: '50 mg of substance B' }] },
  'pmid:3': { outcome: 'unverifiable', findings: [], evidence: [], unverifiable: [{ statement_quote: 'helped 90 people', reason: 'No text supplied.' }], extraction: [{ key: 'dose_mg', status: 'not_reported', number: null, unit: null, source: null, passage: null, source_quote: null }] },
};
function reviewer({ answers = good, completion = {}, balance = [5, 5], entries = catalog() } = {}) {
  const calls = [];
  return { calls, async catalog() { return entries; }, async allowance() { return { balance: balance.length > 1 ? balance.shift() : balance[0], pass: 20 }; },
    async complete({ model, messages }) {
      calls.push(messages);
      if (completion.error) throw completion.error;
      const id = JSON.parse(messages[1].content).sources[0].id;
      return { text: JSON.stringify(answers[id]), finish: 'stop', usage: { input: 900, output: 300 }, usd: 0.001, passUsd: 0.0002, attempts: 1, servedBy: 'token-pass', zeroRetention: true, model, generation: 'g', ...completion };
    } };
}
const go = (t, o) => run({ config: live(), cases: build().map((b) => b.item), split: 'heldout', store: tmp(t), mode: 'live', ...o });

test('the committed configuration cannot make a live call', async (t) => {
  assert.equal(raw.authorization.approved_by, null);
  const provider = reviewer();
  await assert.rejects(go(t, { config: loadConfig(), provider }), code('not-authorized'));
  assert.equal(provider.calls.length, 0);
});

test('an approval covers exactly one configuration', async (t) => {
  const config = live();
  const changed = loadConfig({ ...structuredClone(raw), models: config.models, temperature: 1, authorization: config.authorization });
  await assert.rejects(go(t, { config: changed, provider: reviewer() }), code('approval-stale'));
  for (const provider of [{ ...raw.provider, only: ['token-pass', 'other'] }, { ...raw.provider, zero_data_retention: false }]) assert.throws(() => loadConfig({ ...raw, provider }));
});

test('offline commands and a run without --live never touch the network', async (t) => {
  const store = tmp(t);
  const out = [];
  const o = { env: {}, fetchImpl: never, print: (l) => out.push(l) };
  await main([], o);
  assert.ok(JSON.parse(out[0]).expected_usd > 0);
  await main(['simulate', '--store', store], o);
  const { id } = JSON.parse(out[1]);
  await main(['score', '--store', store, '--mode', 'simulate', '--run', id, '--include-pending', '--public'], o);
  assert.match(out[2], /undecided/);
  await assert.rejects(main(['run', '--set', store], o), /needs --live/);
});

test('a model sees neither references nor labels', () => {
  for (const { item, ref } of build()) {
    const sent = JSON.stringify(buildMessages(item));
    for (const hidden of [ref.key, ref.kind, item.id, item.family[0], 'heldout', 'Secret reviewer wording', 'null-as-effect', 'demo.yaml']) assert.ok(!sent.includes(hidden), hidden);
    assert.deepEqual(Object.keys(JSON.parse(buildMessages(item)[1].content)), ['statement', 'sources', 'extraction']);
    const first = buildMessages(item, 'retrieval', 5)[1].content;
    assert.deepEqual(Object.keys(JSON.parse(first)), ['statement', 'extraction', 'cited', 'turns_left']);
    assert.ok(!first.includes('did not differ') && !first.includes(ref.key));
  }
});

test('building refuses leaks, shared sources and misplaced spans', () => {
  const s = (o) => spec(base('extra', { statement: { de: 'Falsch gesagt.', en: 'Said wrongly.' }, outcome: 'fail', findings: [{ id: 'said-badly', category: 'accuracy', severity: 'minor', spans: ['Said wrongly'], rationale: 'r', anchor: null }],
    sources: [source(4, 'abstract', 'a')], ...o }));
  assert.equal(build(s({})).length, 4);
  assert.throws(() => build(s({ split: 'development', sources: spec().cases[0].sources })), code('split'));
  assert.throws(() => build(s({ split: 'development', family: ['case-one'] })), code('split')); // another paper on the same trial
  assert.equal(build(s({ split: 'development', family: ['case-one'], quarantine: 'same trial' })).length, 4);
  assert.throws(() => build(s({ extraction: [dose(200, '999 mg')] })), code('spec'));
  assert.throws(() => build(s({ extraction: [dose(200, null)] })), code('spec'));
  assert.throws(() => build(s({ statement: { de: 'Falsch gesagt.', en: 'Said wrongly. Checked against the full text.' } })), code('leak'));
  assert.throws(() => build(s({ findings: [{ id: 'said-badly', category: 'accuracy', severity: 'minor', spans: ['not there'], rationale: 'r', anchor: null }] })), code('spec'));
  const wording = 'The reviewer explained in nine or more words why this is wrong';
  assert.throws(() => build(s({ statement: { de: 'Falsch gesagt.', en: `Said wrongly. ${wording}` }, findings: [{ id: 'said-badly', category: 'accuracy', severity: 'minor', spans: ['Said wrongly'], rationale: wording, anchor: null }] })), code('leak'));
});

test('a run needs no references on disk, and a case set is never overwritten', (t) => {
  const dir = path.join(tmp(t), 'set');
  writeCases(dir, build());
  fs.rmSync(path.join(dir, 'references'), { recursive: true });
  assert.equal(readCases(dir).length, 3);
  assert.throws(() => writeCases(dir, build()), code('exists'));
  const manifest = fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8');
  for (const label of ['planted', 'withheld', 'null-as-effect']) assert.ok(!manifest.includes(label), label);
  const [file] = fs.readdirSync(path.join(dir, 'cases')).map((f) => path.join(dir, 'cases', f));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('Daily dose', 'Weekly dose'));
  assert.throws(() => readCases(dir), code('manifest'));
});

test('articles become passages without reference list or markup', () => {
  const xml = '<article><front><title-group><article-title>T</article-title></title-group><abstract><p>First &amp; <italic>second</italic>.</p></abstract></front><body><p>n &#x3d; 5</p></body><back><ref-list><p>Someone 1999</p></ref-list></back></article>';
  assert.deepEqual(passages(xml).map((p) => p.text), ['First & second .', 'n = 5']);
});

test('answers are checked against schema, supplied sources and quotes', () => {
  const { item } = build()[0];
  const check = (change) => { const r = structuredClone(good['pmid:1']); change(r); return checkResponse(JSON.stringify(r), item, { model: 'm', modelVersion: 'v' }); };
  const ok = check(() => {});
  assert.equal(ok.status, 'valid');
  assert.ok(ok.references.every((r) => r.verdict === 'ok'));
  assert.equal(ok.sidecar.findings[0].access, 'abstract');
  assert.equal(check((r) => { r.extra = 1; }).status, 'malformed');
  assert.equal(check((r) => { r.outcome = 'pass'; }).status, 'malformed');
  assert.equal(check((r) => { r.extraction = []; }).status, 'malformed');
  assert.equal(checkResponse('I think it is fine', item, {}).status, 'malformed');
  const at = (r) => r.references.find((x) => x.at === 'finding').verdict;
  assert.equal(at(check((r) => { r.findings[0].source = 'pmid:999'; })), 'unknown-source');
  assert.equal(at(check((r) => { r.findings[0].passage = 'P1'; })), 'wrong-passage');
  assert.equal(at(check((r) => { r.findings[0].source_quote = 'the primary endpoint improved a lot'; })), 'not-in-source');
  assert.deepEqual(check((r) => { r.findings[0].rationale = 'See PMID 12345678.'; }).foreign, ['12345678']);
});

test('the gateway request names only the pass, retention and training rules', async () => {
  const input = { model: 'zai/glm-5.3', messages: [], maxTokens: 10, temperature: 0, effort: 'high', schema: {}, seconds: 5 };
  assert.deepEqual(gatewayBody(raw.provider, input).providerOptions, { gateway: { only: ['token-pass'], zeroDataRetention: true, disallowPromptTraining: true } });
  const reply = (status, body) => async (url, init) => { reply.last = { url, init }; return new Response(JSON.stringify(body), { status }); };
  const done = await vercelGateway(raw.provider, { key: 'k', fetchImpl: reply(200, { id: 'g', model: 'zai/glm-5.3', usage: { prompt_tokens: 3, completion_tokens: 2 }, choices: [{ finish_reason: 'stop', message: { content: '{}', provider_metadata: { gateway: { cost: '0.002', marketCost: '0.01', enabledZeroDataRetention: true, routing: { finalProvider: 'token-pass' } } } } }] }) }).complete(input);
  assert.deepEqual([done.servedBy, done.zeroRetention, done.usd, done.passUsd, done.usage.output], ['token-pass', true, 0.01, 0.002, 2]);
  assert.equal(reply.last.init.redirect, 'error');
  await assert.rejects(vercelGateway(raw.provider, { key: 'k', fetchImpl: reply(400, { error: { type: 'bad', message: 'prompt text' } }) }).complete(input), (e) => e.code === 'rejected' && !e.message.includes('prompt text'));
  await assert.rejects(vercelGateway(raw.provider, { fetchImpl: never }).complete(input), code('no-key'));
});

test('models are pinned to the live catalog', async (t) => {
  assert.throws(() => resolveModels(raw.models, catalog().slice(1)), code('unknown-model'));
  assert.throws(() => resolveModels(raw.models, catalog().map((m) => ({ ...m, pricing: { input: '1', output: '1' } }))), code('price'));
  await assert.rejects(go(t, { config: live({ models: [{ ...raw.models[0], catalog_sha256: null }] }), provider: reviewer() }), code('not-pinned'));
  await assert.rejects(go(t, { config: live({ models: [{ ...raw.models[0], catalog_sha256: PIN }] }), provider: reviewer() }), code('catalog-changed'));
});

test('a live run stops at the first sign of a paid, retained or foreign answer', async (t) => {
  for (const [completion, reason] of [[{ servedBy: 'other' }, /not-served-by-token-pass/], [{ zeroRetention: false }, /zero-retention/], [{ model: 'x/y' }, /other-model/], [{ usage: { input: 1e6, output: 1 } }, /reservation-exceeded/]]) {
    const provider = reviewer({ completion });
    assert.match((await go(t, { provider })).stopped, reason);
    assert.equal(provider.calls.length, 1);
  }
  assert.match((await go(t, { provider: reviewer({ balance: [5, 4.9] }) })).stopped, /credit-balance-fell/);
  const noPass = { ...reviewer(), allowance: async () => ({ balance: 5, pass: null }) };
  await assert.rejects(go(t, { provider: noPass }), code('no-token-pass'));
});

test('limits are checked before each call and hold across runs', async (t) => {
  const store = tmp(t);
  const limits = structuredClone(raw.limits);
  limits.total.output = limits.per_request.output + 700; // room for three settled calls at most
  const provider = reviewer();
  const first = await go(t, { store, provider, config: live({ limits }) });
  assert.equal(first.stopped, 'budget-total');
  const made = provider.calls.length;
  assert.ok(made > 0 && made < 6);
  assert.equal((await go(t, { store, provider, config: live({ limits }) })).stopped, 'budget-total');
  assert.equal(provider.calls.length, made);
});

test('a finished run resumes without repeating, and held-out cases serve one configuration', async (t) => {
  const store = tmp(t);
  const limited = reviewer({ completion: { error: Object.assign(await rateLimit(), {}) } });
  assert.match((await go(t, { store, provider: limited })).stopped, /rate-limited/);
  const provider = reviewer();
  assert.equal((await go(t, { store, provider })).done, 6);
  assert.equal((await go(t, { store, provider })).skipped, 6);
  await assert.rejects(go(t, { store, provider, config: live({ expected_output_tokens: 1 }) }), code('heldout-used'));
});
async function rateLimit() { try { await vercelGateway(raw.provider, { key: 'k', fetchImpl: async () => new Response('{}', { status: 429 }) }).catalog(); } catch (e) { return e; } return null; }

async function scored(t, provider, { built = build(), approvals = approve(built), ...rest } = {}) {
  const store = tmp(t);
  const config = live();
  const { id } = await run({ config, cases: built.map((b) => b.item), split: 'heldout', provider, store, mode: 'live' });
  return score({ config, cases: built.map((b) => b.item), references: built.map((b) => b.ref), approvals, results: readRuns(path.join(store, 'live'), [id]).flatMap((r) => r.results), split: 'heldout', ...rest });
}

test('a correct reviewer scores full marks, one that passes everything finds nothing', async (t) => {
  const [m] = (await scored(t, reviewer())).models;
  for (const k of ['critical_recall', 'precision', 'extraction_accuracy', 'quote_fidelity', 'schema_compliance', 'abstention', 'clean_specificity', 'completion', 'stable_cases']) assert.equal(m[k].value, 1, k);
  assert.deepEqual([m.weighted_recall, m.weighted_precision, m.invented_sources, m.critical_misses_any_repeat, m.critical_false_passes_any_repeat], [1, 1, 0, 0, 0]);
  assert.equal(m.critical_recall.of, 1); // two repeats of one case are not two cases
  assert.ok(m.pass_usd > 0 && m.pass_usd < m.usd);
  assert.equal(m.verdict.result, 'undecided'); // three cases are too few
  const built = buildCases(syntheticSpec(), syntheticText);
  const config = loadConfig();
  for (const track of ['fixed', 'retrieval']) {
    const store = tmp(t);
    const { id } = await run({ config, cases: built.map((b) => b.item), split: 'heldout', track, provider: alwaysPass(), store, mode: 'simulate' });
    const s = await score({ config, cases: built.map((b) => b.item), references: built.map((b) => b.ref), results: readRuns(path.join(store, 'simulate'), [id])[0].results, split: 'heldout', includePending: true });
    assert.equal(s.models.length, 4);
    assert.ok(s.models.every((x) => x.critical_recall.value === 0 && x.false_passes.value === 1 && x.precision.of === 0 && x.critical_false_passes_any_repeat > 0));
  }
});

test('a false alarm and an invented source are counted, and a person rules without seeing the model', async (t) => {
  const answers = structuredClone(good);
  answers['pmid:2'] = { ...answers['pmid:2'], outcome: 'fail', findings: [{ ...good['pmid:1'].findings[0], statement_quote: '50 mg per day', source: 'pmid:77' }] };
  const { models: [m], review } = await scored(t, reviewer({ answers }));
  assert.deepEqual([m.precision.of - m.precision.hit, m.awaiting_ruling, m.invented_sources, m.clean_specificity.value], [1, 2, 2, 0]);
  assert.ok(m.weighted_precision < 1);
  assert.ok(!JSON.stringify(review).includes('glm'));
  assert.deepEqual(review.map((r) => r.proposed).sort(), ['false-positive', 'match:null-as-effect']);
  const rulings = Object.fromEntries(review.map((r) => [r.key, r.proposed === 'false-positive' ? 'valid-new' : r.proposed]));
  const [ruled] = (await scored(t, reviewer({ answers }), { rulings })).models;
  assert.deepEqual([ruled.precision.value, ruled.clean_specificity.value, ruled.awaiting_ruling], [1, 1, 0]);
  await assert.rejects(scored(t, reviewer({ answers }), { rulings: { [review[0].key]: 'looks fine' } }), code('ruling'));
});

test('a finding counts only if it quotes the wrong part; the same error in both languages counts once', async (t) => {
  const [{ item, ref }] = build();
  const f = good['pmid:1'].findings[0];
  assert.equal(matchFindings(item, ref, [{ ...f, statement_quote: 'Substance A' }]).missed.length, 1);
  assert.deepEqual(matchFindings(item, ref, [f, f]).rows.map((r) => r.match), ['null-as-effect', null]);
  assert.equal(matchFindings(item, ref, [{ ...f, statement_quote: 'verbesserte den primären Endpunkt. / improved the primary endpoint.' }]).missed.length, 0);
  assert.equal(matchFindings(item, ref, [{ ...f, statement_quote: 'something invented / also invented' }]).missed.length, 1);
  const answers = structuredClone(good);
  answers['pmid:1'].findings.push({ ...f, statement_quote: 'verbesserte den primären Endpunkt' });
  const [m] = (await scored(t, reviewer({ answers }))).models;
  assert.deepEqual([m.duplicates, m.precision.value, m.precision.of], [1, 1, 1]);
});

test('a right number without a real quote earns no credit', async (t) => {
  const answers = structuredClone(good);
  answers['pmid:1'].extraction[0].source_quote = 'the daily dose was 200 mg in total';
  answers['pmid:2'].extraction[0].source_quote = 'Methods: 30 adults took';
  const [m] = (await scored(t, reviewer({ answers }))).models;
  assert.deepEqual([m.extraction_without_locator_check.value, m.extraction_accuracy.hit, m.extraction_accuracy.of], [1, 1, 3]);
});

test('numbers are compared with their unit, sign and basis', () => {
  const same = (number, unit, ref) => sameNumber({ number, unit }, { tolerance: 0, ...ref });
  const d3 = { number: 25, unit: 'ug/capsule', iu_per_ug: 40 };
  assert.ok(same(0.025, 'mg per capsule', d3) && same(1000, 'IU', d3) && same(25, null, d3));
  assert.ok(!same(25, 'mg', d3) && !same(25, 'µg/day', d3) && !same(1000, 'IU', { ...d3, iu_per_ug: undefined }));
  assert.ok(same(-52, 'AU', { number: -52, unit: 'AU' }) && !same(52, 'AU', { number: -52, unit: 'AU' }));
  assert.ok(!same(60000, 'IU/day', { number: 60000, unit: 'IU/month' }));
  assert.ok(!same(50, '%', { number: 50, unit: 'percentage points' }));
  assert.ok(same(0.0411, null, { number: 0.04, unit: null, tolerance: 0.0012 }) && !same(0.05, null, { number: 0.04, unit: null, tolerance: 0.0012 }));
  assert.ok(same(null, null, { number: null, unit: 'mg' }) && !same(3, null, { number: null, unit: 'mg' }));
  assert.deepEqual(numbersIn('One hundred and five'), [105]);
  for (const [quote, n] of [['60 000 IU', 60000], ['1.000 mg', 1000], ['0,5 mg', 0.5], ['26\u22c59-fold', 26.9], ['Eighteen men', 18]]) assert.ok(numbersIn(quote).includes(n), quote);
  assert.ok(quoteShows('1,000 IU', { number: 25 }, { number: 25, iu_per_ug: 40 }) && !quoteShows('no figure here', { number: 25 }, { number: 25 }));
});

test('proposals are not scored, and only a matching approval by a person counts', async (t) => {
  const built = build();
  const pending = await scored(t, reviewer(), { approvals: [] });
  assert.deepEqual([pending.sample.cases, pending.sample.pending], [0, 3]);
  const shown = await scored(t, reviewer(), { approvals: [], includePending: true });
  assert.ok(shown.models[0].verdict.open.some((o) => o.includes('without a named human approval')));
  assert.equal((await scored(t, reviewer(), { approvals: approve(built).slice(1) })).sample.approved, 2);
  const { ref } = built[0];
  for (const o of [{ reference_sha256: PIN }, { decision: 'disputed' }, { locator_checked: false }]) assert.ok(!isApproved(ref, approve(built, o)));
  const dir = path.join(tmp(t), 'set');
  writeCases(dir, built);
  assert.ok(!fs.existsSync(path.join(dir, 'approvals.json')));
  fs.writeFileSync(path.join(dir, 'approvals.json'), JSON.stringify(approve(built, { approved_by: '' })));
  assert.throws(() => readApprovals(dir));
});

test('one critical miss in any repeat is visible, although only the first repeat is scored', async (t) => {
  const provider = reviewer();
  const { complete } = provider;
  let n = 0;
  provider.complete = async (o) => (JSON.parse(o.messages[1].content).sources[0].id === 'pmid:1' && ++n === 2 ? { ...(await complete(o)), text: JSON.stringify({ ...good['pmid:1'], outcome: 'pass', findings: [] }) } : complete(o));
  const [m] = (await scored(t, provider)).models;
  assert.deepEqual([m.critical_recall.value, m.critical_misses_any_repeat, m.critical_false_passes_any_repeat, m.stable_cases.hit], [1, 1, 1, 2]);
});

test('an invalid answer is a miss, a provider error is not an answer at all', async (t) => {
  const answers = { ...good, 'pmid:1': { nonsense: true }, 'pmid:2': { nonsense: true } };
  const [bad] = (await scored(t, reviewer({ answers }))).models;
  assert.deepEqual([bad.critical_recall.value, bad.clean_specificity.value, bad.false_passes.value, bad.schema_compliance.hit], [0, 0, 0, 2]);
  const error = await vercelGateway(raw.provider, { key: 'k', fetchImpl: async () => new Response('{}', { status: 500 }) }).catalog().catch((e) => e);
  const [down] = (await scored(t, reviewer({ completion: { error } }))).models;
  assert.deepEqual([down.completion.hit, down.critical_recall.of, down.verdict.result], [0, 0, 'undecided']);
});

test('an answer to an older version of a case is set aside', async (t) => {
  const built = build();
  const config = live(), store = tmp(t);
  const { id } = await run({ config, cases: built.map((b) => b.item), split: 'heldout', provider: reviewer(), store, mode: 'live' });
  const s = spec();
  s.cases[1].id = built[1].item.id;
  s.cases[1].statement.en = 'Substance B: 50 mg daily.';
  const next = build(s);
  const { models: [m] } = await score({ config, cases: next.map((b) => b.item), references: next.map((b) => b.ref), approvals: approve(next), results: readRuns(path.join(store, 'live'), [id])[0].results, split: 'heldout' });
  assert.deepEqual([m.superseded, m.missing.absent, m.critical_recall.value, m.clean_specificity.of], [2, 2, 1, 0]);
});

test('small samples show wide limits', () => {
  assert.ok(interval({ hit: 14, of: 14 })[0] < 0.8);
  assert.ok(Math.abs(zeroMissBound(20) - 0.139) < 0.001);
});

test('quarantined cases are neither sent nor scored', async (t) => {
  const s = spec();
  s.cases[0].quarantine = 'same trial as another split';
  const provider = reviewer();
  const result = await scored(t, provider, { built: build(s) });
  assert.deepEqual([provider.calls.length, result.sample.cases, result.sample.quarantined], [4, 2, 1]);
});

test('the retrieval track is a closed library with a turn limit, and only opened text can be cited', async (t) => {
  const items = build().map((b) => b.item);
  const idle = { query: null, source: null, from: null, review: null };
  const script = (...steps) => { let i = 0; return { ...reviewer(), complete: async ({ model }) => ({ text: JSON.stringify(steps[Math.min(i++, steps.length - 1)]), finish: 'stop', usage: { input: 9, output: 9 }, usd: 0, passUsd: 0, attempts: 1, servedBy: 'token-pass', zeroRetention: true, model, generation: 'g' }) }; };
  const one = async (...steps) => {
    const store = tmp(t);
    const { id } = await run({ config: live(), cases: items.slice(0, 1), split: 'heldout', track: 'retrieval', provider: script(...steps), store, mode: 'live' });
    return readRuns(path.join(store, 'live'), [id])[0].results[0];
  };
  const answer = { ...idle, action: 'answer', review: good['pmid:1'] };
  const opened = await one({ ...idle, action: 'search', query: 'substance A endpoint' }, { ...idle, action: 'open', source: 'pmid:1' }, answer);
  assert.deepEqual([opened.status, opened.calls, opened.transcript.length, opened.located.dose_mg], ['valid', 3, 2, true]);
  assert.ok((await one(answer)).references.every((r) => r.verdict === 'unknown-source'));
  assert.deepEqual([(await one({ ...idle, action: 'search', query: 'x' })).status, (await one({ ...idle, action: 'search', query: 'x' })).calls], ['malformed', 5]);
  const library = openLibrary(items, items[0], { max_chars: 10, max_hits: 6 });
  assert.equal(library.open('https://example.org').error, 'not in the library');
  assert.equal(library.open('pmid:1').next, 'P2');
});

test('shadow mode sends everything to frontier review, and high-risk topics always go there', () => {
  const { item } = build()[1];
  const report = { status: 'valid', review: good['pmid:2'], references: [{ verdict: 'ok' }], foreign: [] };
  const routine = { ...item, risk: ['mechanism'] };
  const policy = { ...raw.escalation, qualified: true, sample_rate: 0 };
  assert.ok(escalate(routine, [report], raw.escalation).reasons.includes('not-qualified'));
  assert.equal(escalate(routine, [report], policy).route, 'screened');
  assert.equal(escalate(routine, [report], { ...policy, sample_rate: 1 }).route, 'frontier-sample');
  for (const [i, reports, reason] of [[item, [report], 'topic-efficacy'], [routine, [], 'missing-or-invalid-report'], [routine, [report, { ...report, review: good['pmid:1'] }], 'disagreement'], [routine, [{ ...report, references: [{ verdict: 'not-in-source' }] }], 'unsupported-citation']]) assert.ok(escalate(i, reports, policy).reasons.includes(reason), reason);
});

test('an outside reviewer gets the same blind input and is scored by the same rules', async (t) => {
  const built = build();
  const cases = built.map((b) => b.item);
  const dir = tmp(t), answers = tmp(t), store = tmp(t), config = loadConfig();
  exportPacket(cases, 'heldout', dir);
  assert.equal(fs.readdirSync(dir).length, 3);
  for (const f of fs.readdirSync(dir)) {
    const packet = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    assert.ok(!/planted|withheld|case-one|null-as-effect/.test(JSON.stringify(packet.messages)));
    fs.writeFileSync(path.join(answers, f), JSON.stringify(good[JSON.parse(packet.messages[1].content).sources[0].id]));
  }
  const id = importAnswers({ config, cases, split: 'heldout', answers, label: 'frontier', store });
  const { models: [m] } = await score({ config, cases, references: built.map((b) => b.ref), approvals: approve(built), results: readRuns(path.join(store, 'live'), [id])[0].results, split: 'heldout' });
  assert.deepEqual([m.model, m.critical_recall.value, m.extraction_accuracy.value], ['frontier', 1, 1]);
});

test('private material may only go where Git ignores it', (t) => {
  const root = path.resolve(import.meta.dirname, '..');
  assert.throws(() => privateDir(root, 'data/qa-benchmark'), code('not-private'));
  assert.equal(privateDir(root, 'reports/qa-benchmark'), path.join(fs.realpathSync(root), 'reports/qa-benchmark'));
  assert.ok(privateDir(root, tmp(t)));
});

test('the plan reserves at least what it expects', () => {
  for (const track of ['fixed', 'retrieval']) for (const p of [plan(loadConfig(), build().map((b) => b.item), track)]) assert.ok(p.rows.every((r) => r.worst_usd >= r.expected_usd && r.too_large.length === 0));
});

const RECORD = (pmid, title, abstract) => `<PubmedArticle><MedlineCitation><PMID>${pmid}</PMID><Article><Journal><JournalIssue><PubDate><Year>2020</Year></PubDate></JournalIssue><Title>Journal</Title></Journal><ArticleTitle>${title}</ArticleTitle><Abstract><AbstractText Label="RESULTS">${abstract}</AbstractText></Abstract><AuthorList><Author><LastName>Meyer</LastName></Author></AuthorList><PublicationTypeList><PublicationType>Trial</PublicationType></PublicationTypeList></Article><CommentsCorrectionsList><CommentsCorrections><PMID>999</PMID></CommentsCorrections></CommentsCorrectionsList></MedlineCitation></PubmedArticle>`;
/** Stand-in for PubMed, Europe PMC and PMC. */
const literature = (calls) => async (url) => {
  calls.push(url);
  if (url.includes('esearch')) return new Response(JSON.stringify({ esearchresult: { idlist: url.includes('nothing') ? [] : ['7'] } }));
  if (url.includes('europepmc')) return new Response(JSON.stringify({ resultList: { result: [{ isOpenAccess: 'N', pmcid: 'PMC7' }] } }));
  if (url.includes('db=pmc')) throw new Error('full text without an open licence was requested');
  return new Response(`<PubmedArticleSet>${RECORD(7, 'Trial of substance A', 'The primary endpoint did not differ from placebo.')}</PubmedArticleSet>`);
};

test('PubMed as a library: replies are stored, licences respected, and only opened text counts', async (t) => {
  const calls = [], dir = tmp(t), limits = { max_chars: 5000, max_hits: 3 };
  const library = pubmedLibrary({ dir, fetchImpl: literature(calls), pause: 0 })([], null, limits);
  const [hit] = await library.search('substance A');
  assert.equal(hit.source, 'pmid:7');
  assert.match(hit.snippet, /Meyer\. Journal\. 2020/);
  assert.equal(library.seen().length, 0, 'a search result is not evidence');
  const opened = await library.open('pmid:7');
  assert.equal(opened.access, 'abstract');
  assert.match(opened.passages[1].text, /^RESULTS: The primary endpoint/);
  assert.equal(library.seen()[0].passages.length, 2);
  assert.match((await library.search('nothing')).hint, /No hits/);
  assert.deepEqual(await library.open('page:citation'), { error: 'not in the library' });
  const before = calls.length;
  await pubmedLibrary({ dir, fetchImpl: never, pause: 0 })([], null, limits).search('substance A');
  assert.equal(calls.length, before, 'the second model gets the stored reply');
});

test('a model can search PubMed in the retrieval track, and the run records which library it used', async (t) => {
  const turns = [
    { action: 'search', query: 'substance A', source: null, from: null, review: null },
    { action: 'open', query: null, source: 'pmid:7', from: null, review: null },
    { action: 'answer', query: null, source: null, from: null, review: { ...good['pmid:1'], evidence: [], extraction: [{ ...good['pmid:3'].extraction[0] }], findings: [{ ...good['pmid:1'].findings[0], source: 'pmid:7', source_quote: 'The primary endpoint did not differ from placebo' }] } },
  ];
  const provider = { ...alwaysPass(), complete: async ({ model, messages }) => ({ text: JSON.stringify(turns[messages.filter((m) => m.role === 'assistant').length]), finish: 'stop', usage: { input: 1, output: 1, reasoning: 0 }, usd: 0, passUsd: 0, attempts: 1, servedBy: 'token-pass', zeroRetention: true, model, generation: null }) };
  const dir = tmp(t), config = live(), store = tmp(t);
  const cases = build().map((b) => b.item).slice(0, 1);
  const open = pubmedLibrary({ dir, fetchImpl: literature([]), pause: 0 });
  await assert.rejects(run({ config, cases, split: 'heldout', provider, store, mode: 'simulate', literature: open }), code('track'));
  const { id } = await run({ config, cases, split: 'heldout', track: 'retrieval', provider, store, mode: 'simulate', literature: open });
  const [{ manifest, results }] = readRuns(path.join(store, 'simulate'), [id]);
  assert.equal(manifest.library, 'pubmed');
  assert.equal(results[0].status, 'valid', JSON.stringify(results[0].errors));
  assert.ok(results[0].references.every((r) => r.verdict === 'ok'));
});

test('another configuration file changes the models but not the safeguards', async (t) => {
  const file = path.join(tmp(t), 'config.json'), out = [];
  fs.writeFileSync(file, JSON.stringify({ ...raw, models: raw.models.slice(0, 1) }));
  await main(['plan', '--config', file], { print: (s) => out.push(JSON.parse(s)), fetchImpl: never });
  assert.deepEqual([...new Set(out[0].rows.map((r) => r.model))], [raw.models[0].id]);
  fs.writeFileSync(file, JSON.stringify({ ...raw, provider: { ...raw.provider, only: ['openai'] } }));
  await assert.rejects(main(['plan', '--config', file], { print: () => {}, fetchImpl: never }));
});
