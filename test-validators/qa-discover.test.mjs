// Offline tests for the search for defects (#44). All pages, sources and answers are invented, no network is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import raw from '../scripts/qa/benchmark/config.json' with { type: 'json' };
import { loadConfig, Refused } from '../scripts/qa/benchmark/config.mjs';
import { resolveModels } from '../scripts/qa/benchmark/providers.mjs';
import { check, messages, shownUnit } from '../scripts/qa/discover/answer.mjs';
import { priority } from '../scripts/qa/discover/backlog.mjs';
import { discover, FINDERS, limitsFor, packets, regressionUnits, requestKey } from '../scripts/qa/discover/cli.mjs';
import { inlineLinks, linkMarks, textLinks } from '../scripts/qa/discover/text-links.mjs';
import { blocks, buildUnits, chunk, claim, LIMITS, topicOf } from '../scripts/qa/discover/units.mjs';

const refused = (code) => (error) => { assert.ok(error instanceof Refused, error.stack); assert.equal(error.code, code, error.message); return true; };
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-discover-test-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' }).trim();

const PAPER = [{ id: 'P1', text: 'Demo substance for sleep. Meyer. 2020.' }, { id: 'P2', text: 'Forty adults received 200 mg demo substance or placebo for 8 weeks. Sleep quality did not differ between the groups.' }];
const document = async (id) => ({ id, title: id === 'pmid:1' ? 'Demo substance for sleep' : 'Opinion on demo substance', access: 'abstract', passages: PAPER, retrieved_at: String(Math.random()) });
const page = (en) => `---
title: ${en ? 'Demo substance' : 'Demosubstanz'}
summary: ${en ? 'A demo.' : 'Eine Demo.'}
safety_rating: 2
typical_dose_mg: 200
key_studies:
  - title: Demo substance for sleep
    authors: Meyer A
    year: 2020
    pmid: "1"
    finding: "${en ? 'Demo substance improved sleep quality.' : 'Demosubstanz verbesserte die Schlafqualität.'}"
---
## ${en ? 'Effect' : 'Wirkung'}

${en ? 'Meyer found better sleep quality in adults.' : 'Meyer fand eine bessere Schlafqualität bei Erwachsenen.'}

${en ? 'The substance occurs in plants.' : 'Der Stoff kommt in Pflanzen vor.'}

## ${en ? 'Safety' : 'Sicherheit'}

- ${en ? 'Not during pregnancy.' : 'Nicht in der Schwangerschaft.'}
`;
const product = (id, main, contained = []) => `id: ${id}\nmeta:\n  title: ${id}\n  ingredient: ${main}\n  doseMg: 200\n  containedIngredients: [${contained.map((c) => `{slug: ${c}}`).join(', ')}]\nratings:\n  evidenceForIngredient:\n    score: 8\n    explanation: {de: Gut belegt., en: Well supported.}\nlocales:\n  de: {summary: Kurz., body: {pros: [Rein.], usage: Eine Kapsel.}}\n  en: {summary: Short., body: {pros: [Pure.], usage: One capsule.}}\n`;

const catalog = raw.models.map((m) => ({ id: m.id, pricing: { input: String(m.max_usd_per_mtok.input / 1e6), output: String(m.max_usd_per_mtok.output / 1e6) } }));
const config = (() => { const pins = resolveModels(raw.models.map((m) => ({ ...m, catalog_sha256: null })), catalog); return loadConfig({ ...structuredClone(raw), models: raw.models.map((m, i) => ({ ...m, catalog_sha256: pins[i].catalog_sha256 })) }); })();
const FOUND = { claim: 'c1', kind: 'contradicts', severity: 'major', statement_quote: 'improved sleep quality', source: 'pmid:1', passage: 'P2', source_quote: 'did not differ between the groups', rationale: 'Null result.', correction_de: null, correction_en: 'No difference.' };
const STUDY = { right_paper: 'yes', design: 'randomised trial', species: 'human', control: 'placebo', population: 'forty adults' };
const reply = ({ claims, cited }, findings = []) => ({ study: cited ? STUDY : null, claims: claims.map((c) => ({ claim: c.id, status: findings.some((f) => f.claim === c.id) ? 'finding' : 'no_finding', note: null })), findings });

function gateway(calls, change = () => ({})) {
  return {
    catalog: async () => catalog, allowance: async () => ({ balance: 5, pass: 50 }),
    async complete({ model, messages: m }) {
      const unit = JSON.parse(m[1].content); calls.push(model);
      return { text: JSON.stringify(reply(unit, unit.cited ? [FOUND] : [])), finish: 'stop', usage: { input: 1000, output: 100, reasoning: 0 }, usd: 0.001, passUsd: 0.0001, attempts: 1, servedBy: 'token-pass', zeroRetention: true, model, generation: 'g', ...change(calls.length) };
    },
  };
}
function setup(t) {
  const root = tmp(t), base = tmp(t), store = tmp(t), lines = []; git(root, 'init', '-q');
  write(path.join(root, 'AGENTS.md'), '### evidenceForIngredient\n| Score | Criterion |\n|---|---|\n| 7–8 | Several trials |\n\n### other\n');
  write(path.join(root, 'src/content/ingredients/demo.mdx'), page(false)); write(path.join(root, 'src/content/en/ingredients/demo.mdx'), page(true));
  write(path.join(root, 'data/sources/products/own.yaml'), product('own', 'demo')); write(path.join(root, 'data/sources/products/mix.yaml'), product('mix', 'other', ['demo']));
  write(path.join(root, 'data/relations/by-entity/demo.json'), { relations: [{ relation: 'hat_nebenwirkung', target: 'uebelkeit', note: 'selten' }, { relation: 'wird_eingesetzt_fuer', target: 'schlaf' }] });
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'content');
  const go = (o = {}) => discover({ root, name: 'demo', config, base, store, document, extra: { demo: ['pmid:9'] }, now: () => new Date('2026-01-01T00:00:00Z'), print: (l) => lines.push(l), ...o });
  const dir = path.join(base, 'batches/demo');
  const approve = (plan, o = {}) => write(path.join(dir, 'approval.json'), { approved_by: config.owner, approved_at: '2026-01-01T00:00:00Z', words: 'Yes, run it.', plan_sha256: plan.plan_sha256, max_usd: 5, ...o });
  const review = (batch, findings = [FOUND], o = {}, file = 'a.json') => { const [k] = packets(batch.units); write(path.join(dir, 'answers', file), { packet: k.id, prompt: 'discover-1', reviewer: { provider: 'openai', model: 'frontier' }, seen_before: false, minutes: null, answers: batch.units.map((u) => ({ unit: u.id, ...reply(shownUnit(u), u.kind === 'study' ? findings : []) })), ...o }); };
  return { root, base, store, dir, lines, go, approve, review };
}
const START = { dossiers: ['demo'] };
const unit = { id: 'demo:study:1', dossier: 'demo', kind: 'study', study: { title: 'Demo substance for sleep', authors: 'Meyer A', year: 2020, pmid: '1' }, sources: [{ id: 'pmid:1', title: 'Demo substance for sleep', access: 'abstract', passages: PAPER }], claims: [claim('demo:study:1', 'efficacy', { de: 'Besser.', en: 'Demo substance improved sleep quality.' }), claim('demo:en:x', 'efficacy', { en: 'Adults slept better.' })] };

test('a page is split without losing text, and topics follow heading and words', () => {
  assert.deepEqual(blocks('## A\none\ntwo\n\n- x item\n- y item\n\n| head | col |\n|---|---|\n| cell | val |\n').map((b) => b.text), ['one two', 'x item', 'y item', '| head | col |', '| cell | val |']);
  assert.equal(topicOf('Safety', 'Anything.'), 'safety'); assert.equal(topicOf('', '200 mg per day'), 'dose'); assert.equal(topicOf('', 'Sleep improved.'), 'efficacy');
  const many = Array.from({ length: 45 }, (_, i) => claim(`c:${i}`, 'efficacy', i % 2 ? { de: 'x' } : { en: 'x' })), parts = chunk(many);
  assert.deepEqual(parts.flat().map((c) => c.id).sort(), many.map((c) => c.id).sort()); assert.ok(parts.every((p) => p.length <= LIMITS.claims + 1));
});

test('units cover study, safety, dose, efficacy and products, each claim once', async (t) => {
  const { root } = setup(t), { units, skipped } = await buildUnits({ root, dossiers: ['demo'], document, extra: { demo: ['pmid:9'] } }), of = (k) => units.find((u) => u.kind === k), ids = units.flatMap((u) => u.claims.map((c) => c.id));
  assert.equal(new Set(ids).size, ids.length); assert.deepEqual(units.map((u) => u.kind), ['study', 'safety', 'efficacy', 'product']);
  assert.equal(of('study').claims.length, 3, 'summary plus the German and English paragraph that name the author');
  assert.ok(of('safety').claims.some((c) => c.id === 'demo:graph:hat_nebenwirkung:uebelkeit' && c.en.includes('selten'))); assert.equal(of('safety').sources[0].id, 'pmid:9');
  assert.ok(of('product').claims.some((c) => c.id === 'product:own:evidence')); assert.ok(of('product').sources.some((s) => s.id === 'rule:evidence-score' && s.access === 'own-text'));
  assert.deepEqual(skipped, ['mix']);
});

test('silence about a claim makes an answer invalid', () => {
  const full = reply(shownUnit(unit)); assert.equal(check(full, unit).status, 'valid');
  assert.match(check({ ...full, claims: full.claims.slice(1) }, unit).errors[0], /demo:study:1: 0 answers/);
  assert.equal(check({ ...full, claims: [...full.claims, full.claims[0]] }, unit).status, 'malformed'); assert.equal(check('no json', unit).status, 'malformed');
});

test('a bad quote marks its own finding only', () => {
  const r = check(reply(shownUnit(unit), [{ ...FOUND, source_quote: 'this sentence was made up' }, FOUND]), unit);
  assert.equal(r.status, 'valid'); assert.ok(r.answer.findings[0].problems.length); assert.deepEqual(r.answer.findings[1].problems, []);
});

test('another paper and a missing result need no passage, a contradiction does', () => {
  const bare = { passage: null, source_quote: null }, problems = (kind) => check(reply(shownUnit(unit), [{ ...FOUND, ...bare, kind }]), unit).answer.findings[0].problems;
  assert.deepEqual(problems('other_paper'), []); assert.deepEqual(problems('not_in_source'), []); assert.deepEqual(problems('contradicts'), ['no-locator']);
  const silent = check({ ...reply(shownUnit(unit)), study: { ...STUDY, right_paper: 'no' } }, unit).answer.findings;
  assert.equal(silent.length, 1); assert.equal(silent[0].kind, 'other_paper');
});

test('a request depends only on what the model receives', () => {
  const m = config.models.find((x) => x.id === FINDERS[0]), key = requestKey(config, m, unit);
  assert.equal(requestKey(config, m, { ...unit, id: 'other', retrieved_at: 'tomorrow' }), key); assert.notEqual(requestKey(config, m, { ...unit, claims: unit.claims.slice(1) }), key);
  assert.doesNotMatch(messages(unit)[1].content, /demo:study|sha256/);
});

test('without approval nothing is sent, and an approval holds for one plan and one person', async (t) => {
  const { go, approve } = setup(t), calls = [], provider = gateway(calls), { plan } = await go(START);
  assert.equal(plan.open, 8);
  await assert.rejects(go({ live: true, provider }), refused('not-authorized'));
  approve(plan, { plan_sha256: 'x' }); await assert.rejects(go({ live: true, provider }), refused('approval-stale'));
  approve(plan, { approved_by: 'someone' }); await assert.rejects(go({ live: true, provider }), refused('approval-stale'));
  approve(plan, { max_usd: 0.0001 }); await assert.rejects(go({ live: true, provider }), (e) => /approved-amount-reached/.test(e.message));
  assert.deepEqual(calls, []);
});

test('no request is repeated, also in another batch', async (t) => {
  const { go, approve, base } = setup(t), calls = [], provider = gateway(calls);
  approve((await go(START)).plan); await go({ live: true, provider }); assert.equal(calls.length, 8);
  await go({ live: true, provider }); assert.equal(calls.length, 8);
  const again = await go({ ...START, name: 'second' }); assert.equal(again.plan.open, 0); assert.equal(again.plan.reused, 8);
  assert.deepEqual(Object.keys(read(path.join(base, 'backlog.json'))), ['demo', 'second']);
});

test('a run stops when paid credit falls', async (t) => {
  const { go, approve } = setup(t), calls = []; let left = 5; approve((await go(START)).plan);
  await assert.rejects(go({ live: true, provider: { ...gateway(calls), allowance: async () => ({ balance: left--, pass: 50 }) } }), (e) => /credit-balance-fell/.test(e.message));
});

test('a finder at its own limit sits out and the other one goes on', async (t) => {
  const { go, approve, store } = setup(t), calls = []; approve((await go(START)).plan);
  write(path.join(store, 'live/ledger.jsonl'), `${JSON.stringify({ at: '2026-01-01T00:00:00Z', type: 'settle', id: 'old', model: FINDERS[0], amount: { input: 0, output: 0, seconds: 0, usd: config.limits.per_model.usd } })}\n`);
  await assert.rejects(go({ live: true, provider: gateway(calls) }), (e) => e.message.includes(`budget-model: ${FINDERS[0]}`));
  assert.equal(calls.length, 4);
});

test('low-cost findings stay hidden until the independent review is in', async (t) => {
  const { go, approve, review, lines, dir } = setup(t), { batch, plan } = await go(START); approve(plan);
  const before = await go({ live: true, provider: gateway([]) });
  assert.equal(before.held, 2); assert.ok(before.items.every((i) => !i.scope.tiers.includes('low-cost'))); assert.ok(lines.some((l) => l.includes('2 low-cost findings about them are held back')));
  const packet = fs.readFileSync(path.join(dir, 'packets', fs.readdirSync(path.join(dir, 'packets'))[0]), 'utf8'); assert.doesNotMatch(packet, /glm|deepseek|Null result|Marks of another/i);
  review(batch); const after = await go(), [item] = after.items.filter((i) => i.kind === 'contradicts');
  assert.equal(after.held, 0); assert.equal(after.waiting.length, 0); assert.deepEqual(item.scope.tiers, ['frontier', 'low-cost']); assert.equal(item.scope.found_by.length, 3); assert.equal(item.status, 'open');
  assert.equal(item.sources[0].located, true); assert.equal(after.m.coverage.passed, null);
});

test('only a first, blind answer of another provider counts', async (t) => {
  const { go, review } = setup(t), { batch } = await go(START);
  review(batch, [FOUND], { seen_before: true }); assert.equal((await go()).waiting.length, 4);
  review(batch, [FOUND], { reviewer: { provider: 'zai', model: 'x' } }); assert.match((await go()).problems[0], /finder cannot be/);
  review(batch); review(batch, [], {}, 'b.json'); const r = await go(); assert.match(r.problems[0], /b\.json: the packet already has an answer/); assert.equal(r.waiting.length, 0);
});

test('a person decides, and cost and time count only what is known', async (t) => {
  const { go, review, dir } = setup(t), { batch } = await go(START); review(batch);
  const item = (await go()).items.find((i) => i.kind === 'contradicts'), base = { finding: item.keys[0], decision: 'confirmed', severity: 'critical', minutes: 4, decided_by: 'A. Person', decided_at: '2026-01-02T00:00:00Z' }, decide = (o) => write(path.join(dir, 'decisions.json'), [{ ...base, ...o }]);
  for (const bad of [{ decided_by: 'Claude' }, { severity: null }, { verified_at: '2026-01-03T00:00:00Z' }]) { decide(bad); await assert.rejects(go()); }
  decide({ corrected_in: 'PR 1', verified_at: '2026-01-03T00:00:00Z' }); const { m, items } = await go();
  assert.equal(items.find((i) => i.id === item.id).status, 'corrected'); assert.equal(m.items.corrected, 1); assert.equal(m.human.minutes_per_decision, 4);
  decide({ minutes: null }); assert.equal((await go()).m.human.minutes, null);
});

test('a finding about a text that has changed since is marked', async (t) => {
  const { go, review, root } = setup(t), { batch } = await go(START); review(batch);
  write(path.join(root, 'src/content/en/ingredients/demo.mdx'), page(true).replace('improved sleep', 'did not change sleep')); git(root, 'commit', '-qam', 'fix');
  assert.equal((await go()).items.find((i) => i.kind === 'contradicts').status, 'text-changed');
});

test('a provider does not check its own finding', async (t) => {
  const { go, review, dir } = setup(t), { batch } = await go(START); review(batch); const { items } = await go(), finding = items.find((i) => i.kind === 'contradicts').keys[0], entries = [{ finding, verdict: 'confirmed', severity: 'major', note: '' }];
  write(path.join(dir, 'checks/a.json'), { by: { provider: 'openai', model: 'x' }, entries }); assert.match((await go()).problems[0], /same provider/);
  write(path.join(dir, 'checks/a.json'), { by: { provider: 'anthropic', model: 'x' }, entries }); assert.equal((await go()).items.find((i) => i.keys.includes(finding)).check, 'confirmed');
});

test('a sample that is not used up cannot be opened', (t) => {
  const root = tmp(t), dir = path.join(tmp(t), 'set/cases'), freeze = path.join(root, 'data/quality/freeze/s.json');
  write(path.join(dir, 'c.json'), { id: 'c', claim: 'demo:study:1', statement: { de: 'x', en: 'Better sleep. [Source shown: Meyer A (2020). Demo substance for sleep]' }, sources: [{ id: 'pmid:1', title: 'Another title', access: 'title-only', passages: [] }] });
  assert.throws(() => regressionUnits(root, dir, 's'), refused('sealed')); write(freeze, { status: 'frozen' }); assert.throws(() => regressionUnits(root, dir, 's'), refused('sealed'));
  write(freeze, { status: 'used' }); const [u] = regressionUnits(root, dir, 's'); assert.equal(u.study.title, 'Demo substance for sleep'); assert.deepEqual(u.sources[0].passages, [{ id: 'P1', text: 'Another title' }]);
});

test('priorities put safety, references and doses first, and money limits stay as they were', () => {
  assert.equal(priority('critical', 'product'), 'P1'); assert.equal(priority('major', 'safety'), 'P1'); assert.equal(priority('major', 'efficacy'), 'P2'); assert.equal(priority('minor', 'safety'), 'P3');
  const l = limitsFor(config.limits); for (const k of ['per_request', 'per_model', 'total']) assert.equal(l[k].usd, config.limits[k].usd);
});

test('numbers in running text are found, and a wrong paper is marked', async (t) => {
  assert.deepEqual(inlineLinks('A (PMID: 1234567, 2345678) and [b](https://pubmed.ncbi.nlm.nih.gov/3456789/).').map((l) => l.pmid), ['1234567', '2345678', '3456789']);
  const paper = { title: 'Demo substance for sleep', passages: PAPER }, terms = ['Demo substance'];
  assert.deepEqual(linkMarks({ before: 'Meyer et al. (', terms }, paper), []);
  assert.deepEqual(linkMarks({ before: 'Schmidt & Weber 2020 (', terms }, paper), ['author-missing']);
  assert.deepEqual(linkMarks({ before: 'Schmidt et al. (PMID 7654321) and a second trial (', terms }, paper), [], 'a name belongs to its own number');
  assert.deepEqual(linkMarks({ before: '', terms: ['Other substance'] }, paper), ['subject-missing']);
  assert.deepEqual(linkMarks({ before: '', terms }, null), ['not-found']);
  assert.deepEqual(linkMarks({ before: '', terms }, { ...paper, passages: [{ id: 'P1', text: 'Demo substance. Publication type: Journal Article, Retracted Publication.' }] }), ['retracted']);
  const root = tmp(t); write(path.join(root, 'src/content/en/ingredients/other.mdx'), '---\ntitle: Other\n---\nIt works (PMID 1234567).\n');
  const [row] = await textLinks({ root, document: async () => paper });
  assert.equal(row.page, 'en/ingredients/other.mdx'); assert.deepEqual(row.marks, ['subject-missing']);
});
