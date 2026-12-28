// Offline tests of the multi-model benchmark (#44). No test opens a network connection.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import raw from '../scripts/qa/benchmark/config.json' with { type: 'json' };
import { buildCases, passages, readCases, syntheticSpec, syntheticText, writeCases } from '../scripts/qa/benchmark/cases.mjs';
import { main, privateDir } from '../scripts/qa/benchmark/cli.mjs';
import { loadConfig } from '../scripts/qa/benchmark/config.mjs';
import { buildMessages } from '../scripts/qa/benchmark/prompt.mjs';
import { alwaysPass, gatewayBody, resolveModels, vercelGateway } from '../scripts/qa/benchmark/providers.mjs';
import { checkResponse } from '../scripts/qa/benchmark/response.mjs';
import { plan, readRuns, run } from '../scripts/qa/benchmark/run.mjs';
import { interval, matchFindings, score } from '../scripts/qa/benchmark/score.mjs';

const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-benchmark-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const never = () => { throw new Error('network used'); };

const TEXTS = {
  a: 'Methods: 40 adults took 200 mg of substance A per day for 8 weeks.\n\nResults: the primary endpoint did not differ from placebo (P = 0.61).',
  b: 'Methods: 30 adults took 50 mg of substance B per day.\n\nResults: blood levels rose by 12 percent compared with placebo.',
};
const approved = { proposed_by: 'test', approved_by: 'Test Person', approved_at: '2026-01-01' };
const base = (key, o) => ({
  key, dossier: 'demo', split: 'heldout', kind: 'planted', claim: 'demo:study:row', file: 'demo.yaml', line: 1,
  sources: [{ id: 'pmid:1', title: 'Trial A', access: 'abstract', license: 'test', text_file: 'a' }],
  extraction: [{ key: 'dose_mg', ask: 'Daily dose in mg', number: 200 }], deterministic: null, adjudication: approved, ...o,
});
const spec = (...extra) => ({ version: 1, cases: [
  base('case-one', { statement: { de: 'Substanz A verbesserte den primären Endpunkt.', en: 'Substance A improved the primary endpoint.' }, outcome: 'fail',
    findings: [{ id: 'null-as-effect', category: 'accuracy', severity: 'critical', spans: ['verbesserte den primären Endpunkt', 'improved the primary endpoint'], rationale: 'Secret reviewer wording that must never reach any model prompt.' }] }),
  base('case-two', { kind: 'clean', statement: { de: 'Substanz B: 50 mg pro Tag.', en: 'Substance B: 50 mg per day.' }, outcome: 'pass', findings: [],
    sources: [{ id: 'pmid:2', title: 'Trial B', access: 'abstract', license: 'test', text_file: 'b' }], extraction: [{ key: 'dose_mg', ask: 'Daily dose in mg', number: 50 }] }),
  base('case-three', { kind: 'withheld', statement: { de: 'Substanz C half 90 Menschen.', en: 'Substance C helped 90 people.' }, outcome: 'unverifiable', findings: [],
    sources: [{ id: 'pmid:3', title: 'Trial C', access: 'metadata-only', license: 'test', text_file: null }], extraction: [{ key: 'dose_mg', ask: 'Daily dose in mg', number: null }] }),
  ...extra,
] });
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
    evidence: [{ source: 'pmid:1', passage: 'P2', source_quote: 'the primary endpoint did not differ' }], unverifiable: [], extraction: [{ key: 'dose_mg', status: 'found', number: 200, source: 'pmid:1', passage: 'P1', source_quote: '200 mg of substance A' }] },
  'pmid:2': { outcome: 'pass', findings: [], evidence: [{ source: 'pmid:2', passage: 'P1', source_quote: '50 mg of substance B' }], unverifiable: [], extraction: [{ key: 'dose_mg', status: 'found', number: 50, source: 'pmid:2', passage: 'P1', source_quote: '50 mg of substance B' }] },
  'pmid:3': { outcome: 'unverifiable', findings: [], evidence: [], unverifiable: [{ statement_quote: 'helped 90 people', reason: 'No text supplied.' }], extraction: [{ key: 'dose_mg', status: 'not_reported', number: null, source: null, passage: null, source_quote: null }] },
};
function reviewer({ answers = good, completion = {}, balance = [5, 5], entries = catalog() } = {}) {
  const calls = [];
  return { calls, async catalog() { return entries; }, async allowance() { return { balance: balance.length > 1 ? balance.shift() : balance[0], pass: 20 }; },
    async complete({ model, messages }) {
      calls.push(messages);
      if (completion.error) throw completion.error;
      const id = JSON.parse(messages[1].content).sources[0].id;
      return { text: JSON.stringify(answers[id]), finish: 'stop', usage: { input: 900, output: 300 }, usd: 0.001, servedBy: 'token-pass', zeroRetention: true, model, generation: 'g', ...completion };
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
  await main(['score', '--store', store, '--mode', 'simulate', '--run', id, '--public'], o);
  assert.match(out[2], /undecided/);
  await assert.rejects(main(['run', '--set', store], o), /needs --live/);
});

test('a model sees neither references nor labels', () => {
  for (const { item, ref } of build()) {
    const sent = JSON.stringify(buildMessages(item));
    for (const hidden of [ref.key, ref.kind, 'heldout', 'Secret reviewer wording', 'null-as-effect', 'demo.yaml']) assert.ok(!sent.includes(hidden), hidden);
    assert.deepEqual(Object.keys(JSON.parse(buildMessages(item)[1].content)), ['statement', 'sources', 'extraction']);
  }
});

test('building refuses leaks, shared sources and misplaced spans', () => {
  const s = (o) => spec(base('extra', { statement: { de: 'Falsch gesagt.', en: 'Said wrongly.' }, outcome: 'fail', findings: [{ id: 'said-badly', category: 'accuracy', severity: 'minor', spans: ['Said wrongly'], rationale: 'r' }],
    sources: [{ id: 'pmid:4', title: 'T', access: 'abstract', license: 'test', text_file: 'a' }], ...o }));
  assert.equal(build(s({})).length, 4);
  assert.throws(() => build(s({ split: 'development', sources: spec().cases[0].sources })), code('split'));
  assert.throws(() => build(s({ statement: { de: 'Falsch gesagt.', en: 'Said wrongly. Checked against the full text.' } })), code('leak'));
  assert.throws(() => build(s({ findings: [{ id: 'said-badly', category: 'accuracy', severity: 'minor', spans: ['not there'], rationale: 'r' }] })), code('spec'));
  const wording = 'The reviewer explained in nine or more words why this is wrong';
  assert.throws(() => build(s({ statement: { de: 'Falsch gesagt.', en: `Said wrongly. ${wording}` }, findings: [{ id: 'said-badly', category: 'accuracy', severity: 'minor', spans: ['Said wrongly'], rationale: wording }] })), code('leak'));
});

test('a run needs no references on disk, and a case set is never overwritten', (t) => {
  const dir = path.join(tmp(t), 'set');
  writeCases(dir, build());
  fs.rmSync(path.join(dir, 'references'), { recursive: true });
  assert.equal(readCases(dir).length, 3);
  assert.throws(() => writeCases(dir, build()), code('exists'));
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
  const input = { model: 'zai/glm-5.3', messages: [], maxTokens: 10, temperature: 0, schema: {}, seconds: 5 };
  assert.deepEqual(gatewayBody(raw.provider, input).providerOptions, { gateway: { only: ['token-pass'], zeroDataRetention: true, disallowPromptTraining: true } });
  const reply = (status, body) => async (url, init) => { reply.last = { url, init }; return new Response(JSON.stringify(body), { status }); };
  const done = await vercelGateway(raw.provider, { key: 'k', fetchImpl: reply(200, { id: 'g', model: 'zai/glm-5.3', usage: { prompt_tokens: 3, completion_tokens: 2 }, choices: [{ finish_reason: 'stop', message: { content: '{}', provider_metadata: { gateway: { marketCost: '0.01', enabledZeroDataRetention: true, routing: { finalProvider: 'token-pass' } } } } }] }) }).complete(input);
  assert.deepEqual([done.servedBy, done.zeroRetention, done.usd, done.usage.output], ['token-pass', true, 0.01, 2]);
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

async function scored(t, provider, { built = build(), rulings } = {}) {
  const store = tmp(t);
  const config = live();
  const { id } = await run({ config, cases: built.map((b) => b.item), split: 'heldout', provider, store, mode: 'live' });
  return score({ config, cases: built.map((b) => b.item), references: built.map((b) => b.ref), results: readRuns(path.join(store, 'live'), [id]).flatMap((r) => r.results), split: 'heldout', rulings });
}

test('a correct reviewer scores full marks, one that passes everything finds nothing', async (t) => {
  const [m] = (await scored(t, reviewer())).models;
  for (const k of ['critical_recall', 'overall_recall', 'precision', 'extraction_accuracy', 'quote_fidelity', 'schema_compliance', 'unverifiable_recognised', 'stable_cases']) assert.equal(m[k].value, 1, k);
  assert.deepEqual([m.false_positives, m.invented_sources, m.missing], [0, 0, 0]);
  assert.equal(m.verdict.result, 'undecided'); // three cases are too few
  const store = tmp(t);
  const built = buildCases(syntheticSpec(), syntheticText);
  const config = loadConfig();
  const { id } = await run({ config, cases: built.map((b) => b.item), split: 'heldout', provider: alwaysPass(), store, mode: 'simulate' });
  const s = await score({ config, cases: built.map((b) => b.item), references: built.map((b) => b.ref), results: readRuns(path.join(store, 'simulate'), [id])[0].results, split: 'heldout' });
  assert.equal(s.models.length, 4);
  assert.ok(s.models.every((x) => x.critical_recall.value === 0 && x.false_positives === 0));
});

test('a false alarm and an invented source are counted, and a person can rule on them', async (t) => {
  const answers = structuredClone(good);
  answers['pmid:2'] = { ...answers['pmid:2'], outcome: 'fail', findings: [{ ...good['pmid:1'].findings[0], statement_quote: '50 mg per day', source: 'pmid:77' }] };
  const { models: [m], review } = await scored(t, reviewer({ answers }));
  assert.deepEqual([m.false_positives, m.awaiting_ruling, m.invented_sources, m.clean_false_positive_rate.value], [2, 2, 2, 1]);
  const rulings = Object.fromEntries(review.filter((r) => r.proposed === 'false-positive').map((r) => [r.key, 'valid-new']));
  assert.equal((await scored(t, reviewer({ answers }), { rulings })).models[0].false_positives, 0);
});

test('a finding counts only if it quotes the wrong part, and only once', () => {
  const [{ item, ref }] = build();
  const f = good['pmid:1'].findings[0];
  assert.equal(matchFindings(item, ref, [{ ...f, statement_quote: 'Substance A' }]).missed.length, 1);
  assert.deepEqual(matchFindings(item, ref, [f, f]).rows.map((r) => r.match), ['null-as-effect', null]);
});

test('missing human approval keeps the verdict open; intervals show small samples', async (t) => {
  const s = spec();
  s.cases[0].adjudication = { proposed_by: 'planted', approved_by: null, approved_at: null };
  const [m] = (await scored(t, reviewer(), { built: build(s) })).models;
  assert.ok(m.verdict.open.some((o) => o.includes('without a named human approval')));
  assert.ok(interval({ hit: 14, of: 14 })[0] < 0.8);
});

test('private material may only go where Git ignores it', (t) => {
  const root = path.resolve(import.meta.dirname, '..');
  assert.throws(() => privateDir(root, 'data/qa-benchmark'), code('not-private'));
  assert.equal(privateDir(root, 'reports/qa-benchmark'), path.join(fs.realpathSync(root), 'reports/qa-benchmark'));
  assert.ok(privateDir(root, tmp(t)));
});

test('the plan reserves at least what it expects', () => {
  const p = plan(loadConfig(), build().map((b) => b.item));
  assert.ok(p.rows.every((r) => r.worst_usd >= r.expected_usd && r.too_large.length === 0));
});
