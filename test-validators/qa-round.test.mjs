// Offline tests for one shadow review round (#44). All statements, sources and answers are invented, no network is used.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import raw from '../scripts/qa/benchmark/config.json' with { type: 'json' };
import { loadConfig, Refused, sha256 } from '../scripts/qa/benchmark/config.mjs';
import { resolveModels } from '../scripts/qa/benchmark/providers.mjs';
import { writeCases } from '../scripts/qa/benchmark/cases.mjs';
import { prepare } from '../scripts/qa/claims.mjs';
import { CANDIDATES, publishedAt, round, workflowHash } from '../scripts/qa/round/cli.mjs';
import { afterTest, ENTRY, freezeFile, freezeSchema, freezeValues, pickedForPerson, reference, RULES, score } from '../scripts/qa/round/heldout.mjs';
import { agreement, compare, group, metrics, sameError } from '../scripts/qa/round/compare.mjs';
import { nextStep } from '../scripts/qa/round/correction.mjs';
import { likelyOther, studySignals } from '../scripts/qa/round/study.mjs';
import { buildPackets, checkReview, checkVerification, numbers, packetFile, PROMPTS, reviewAnswer, shown, verifyAnswer } from '../scripts/qa/round/frontier.mjs';

const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const tmp = (t) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-round-test-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };
const write = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, typeof value === 'string' ? value : JSON.stringify(value)); };
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const never = () => { throw new Error('a model was called'); };

const PASSAGES = [{ id: 'P1', text: 'Trial of substance A. Meyer. 2020.' }, { id: 'P2', text: 'Forty healthy adults received 200 mg substance A or placebo for 8 weeks.' }, { id: 'P3', text: 'The primary endpoint, sleep quality, did not differ between the groups (p = 0.41).' }];
const document = async (id) => ({ id, title: 'Trial of substance A', access: 'abstract', license: 'test', passages: PASSAGES });
const page = (findings, pmids = findings.map((_, i) => i + 1)) => `---\ntitle: Demo\nkey_studies:\n${findings.map((f, i) => `  - title: Trial ${pmids[i]}\n    authors: Meyer A\n    year: 2020\n    pmid: "${pmids[i]}"\n    finding: "${f}"\n`).join('')}---\n`;
const git = (root, ...args) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args], { encoding: 'utf8' }).trim();
const DE = ['Substanz A verbesserte die Schlafqualität bei 40 Erwachsenen.', 'Substanz A wurde 8 Wochen lang untersucht.'], EN = ['Substance A improved sleep quality in 40 adults.', 'Substance A was studied for 8 weeks.'];
function publish(root, de = DE, en = EN, pmids = undefined) {
  write(path.join(root, 'src/content/ingredients/demo.mdx'), page(de, pmids)); write(path.join(root, 'src/content/en/ingredients/demo.mdx'), page(en, pmids));
  git(root, 'add', '-A'); git(root, 'commit', '-qm', 'content'); return git(root, 'rev-parse', 'HEAD');
}

const catalog = raw.models.map((m) => ({ id: m.id, pricing: { input: String(m.max_usd_per_mtok.input / 1e6), output: String(m.max_usd_per_mtok.output / 1e6) } }));
const config = (() => {
  const models = resolveModels(raw.models.map((m) => ({ ...m, catalog_sha256: null })), catalog).map((r, i) => ({ ...raw.models[i], catalog_sha256: r.catalog_sha256 }));
  const draft = { ...structuredClone(raw), models }, { sha256: hash } = loadConfig(draft);
  return loadConfig({ ...draft, authorization: { approved_by: raw.owner, approved_at: '2026-01-01', config_sha256: hash } });
})();
const FOUND = { category: 'accuracy', severity: 'major', statement_quote: 'improved sleep quality', source: 'pmid:1', passage: 'P3', source_quote: 'did not differ between the groups', rationale: 'Null result.', correction: 'No difference.' };
function gateway(calls, { fail = () => false, servedBy = 'token-pass', change = () => ({}) } = {}) {
  return {
    catalog: async () => catalog, allowance: async () => ({ balance: 5, pass: 50 }),
    async complete({ model, messages }) {
      const { statement, sources } = JSON.parse(messages[1].content);
      calls.push(`${model}|${statement.en.slice(0, 30)}`);
      if (fail(calls.length)) throw new Error('process killed');
      const faulty = statement.en.includes('improved');
      const review = { outcome: faulty ? 'fail' : 'pass', findings: faulty ? [{ ...FOUND, severity: model.startsWith('zai') ? 'critical' : 'major' }] : [], unverifiable: [], extraction: [], evidence: [{ source: sources[0].id, passage: 'P2', source_quote: 'Forty healthy adults received' }] };
      return { text: JSON.stringify(review), finish: 'stop', usage: { input: 1000, output: 100, reasoning: 50 }, usd: 0.001, passUsd: 0.0001, attempts: 1, servedBy, zeroRetention: true, model, generation: 'g', ...change(calls.length) };
    },
  };
}
function setup(t) {
  const root = tmp(t); git(root, 'init', '-q'); const commit = publish(root), base = path.join(tmp(t), 'rounds'), store = tmp(t), lines = [];
  const go = (o = {}) => round({ root, name: 'demo', config, store, base, document, audit: () => [], provider: { catalog: never, complete: never }, now: () => new Date('2026-01-01T00:00:00Z'), print: (l) => lines.push(l), ...o });
  return { root, commit, base, store, lines, go, dir: path.join(base, 'demo') };
}
const START = { scope: { dossiers: ['demo'] } };

const entry = (aspect, relation, o = {}) => ({ aspect, relation, statement_quote: null, source: null, passage: null, source_quote: null, note: '', ...o });
const reading = (n, change = {}) => Object.entries({
  population: entry('population', 'not_in_statement'), intervention: entry('intervention', 'match', { statement_quote: 'Substance A', source: `pmid:${n}`, passage: 'P2', source_quote: 'received 200 mg substance A or placebo' }),
  comparator: entry('comparator', 'not_in_statement'), endpoint: entry('endpoint', 'not_in_statement'), statistics: entry('statistics', 'not_in_statement'), ...change,
}).map(([, v]) => v);
const RIGHT = { answer: 'yes', reason: '' };
const DIFFERS = { statistics: entry('statistics', 'differs', { statement_quote: 'improved sleep quality', source: 'pmid:1', passage: 'P3', source_quote: 'did not differ between the groups (p = 0.41)' }) };
const defect = (o = {}) => ({ category: 'accuracy', severity: 'critical', aspects: ['statistics'], statement_quote: 'improved sleep quality', source: 'pmid:1', passage: 'P3', source_quote: 'did not differ between the groups (p = 0.41)', rationale: 'The primary endpoint showed no difference.', correction_de: 'Kein Unterschied.', correction_en: 'No difference.', confidence: 'high', ...o });
const envelope = (kind, packet, answers, o = {}) => ({ version: 1, prompt: PROMPTS[kind].version, packet, reviewer: { provider: 'Anthropic', model: 'frontier-a', reasoning: null }, seen_before: false, minutes: 4, usage: null, answers, ...o });
const answerAll = (packet) => packet.statements.map((s) => (s.statement.en.includes('improved') ? { id: s.id, right_study: RIGHT, outcome: 'fail', reading: reading(1, DIFFERS), findings: [defect()], unverifiable: [] } : { id: s.id, right_study: RIGHT, outcome: 'pass', reading: reading(2), findings: [], unverifiable: [] }));
const checkAll = (packet) => packet.statements.flatMap((s) => s.findings.map((f) => ({ finding: f.finding, verdict: 'confirmed', severity: 'critical', aspects: { population: 'not_relevant', intervention: 'supports', comparator: 'supports', endpoint: 'supports', statistics: 'supports' }, source: 'pmid:1', passage: 'P3', source_quote: 'did not differ between the groups (p = 0.41)', rationale: 'Between groups, not significant.', same_as: null })));
const OPENAI = { reviewer: { provider: 'OpenAI', model: 'frontier-b', reasoning: null }, minutes: null };
const packetOf = (r, kind) => r.packets.find((p) => p.kind === kind);

test('the example in each prompt fits the schema that checks the answers', () => {
  for (const [kind, schema] of [['review', reviewAnswer], ['verify', verifyAnswer]]) {
    const example = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(PROMPTS[kind].text)[1]);
    assert.equal(example.prompt, PROMPTS[kind].version);
    for (const a of example.answers) schema.parse(a);
  }
});

test('starting a round is offline, binds it to commit, claim and evidence, and gives frontier packets for every statement', async (t) => {
  const { go, commit, dir } = setup(t), r = await go(START);
  assert.equal(r.round.commit, commit);
  assert.equal(r.round.statements.length, 2);
  assert.ok(r.round.statements.every((s) => /^[a-f0-9]{64}$/.test(s.claim_sha256) && /^[a-f0-9]{64}$/.test(s.evidence_sha256)));
  assert.equal(r.missing.length, 4);
  assert.deepEqual(packetOf(r, 'review').statements.map((s) => s.id).sort(), r.round.statements.map((s) => s.case).sort());
  const text = fs.readFileSync(path.join(dir, 'packets', `review-${packetOf(r, 'review').id}.md`), 'utf8');
  assert.ok(text.startsWith(PROMPTS.review.text));
  assert.doesNotMatch(text.slice(PROMPTS.review.text.length), /demo#|signals|critical/, 'no dossier key, audit signal or earlier judgement');
  await assert.rejects(go({ name: 'other' }), code('scope'));
  await assert.rejects(go(START), code('exists'));
});

test('a resumed round repeats no completed call, and an unchanged round gives identical files', async (t) => {
  const { go, dir, store } = setup(t), calls = [];
  await go(START);
  await assert.rejects(go({ live: true, provider: gateway(calls, { fail: (n) => n === 3 }) }), /process killed/);
  assert.equal(calls.length, 3);
  const r = await go({ live: true, provider: gateway(calls) });
  assert.equal(new Set(calls).size, calls.length, 'each model saw each statement at most once');
  assert.equal(calls.length, 4);
  assert.deepEqual(r.missing.map((m) => m.state), ['lost'], 'a call that was started without a stored answer stays open and is not paid twice');
  const snapshot = () => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath, e.name)).sort().map((f) => [f, sha256(fs.readFileSync(f))]);
  const before = snapshot(), runs = fs.readdirSync(path.join(store, 'live/runs')).length;
  await go({ live: true, provider: gateway(calls) });
  assert.deepEqual(snapshot(), before);
  assert.equal(calls.length, 4);
  assert.equal(fs.readdirSync(path.join(store, 'live/runs')).length, runs, 'no empty run is started');
});

test('a run stops when anything but the Token Pass served an answer', async (t) => {
  const { go } = setup(t), calls = [];
  await go(START);
  await assert.rejects(go({ live: true, provider: gateway(calls, { servedBy: 'other' }) }), code('stopped'));
  assert.equal(calls.length, 1);
});

async function complete(t) {
  const s = setup(t), calls = [];
  await s.go(START);
  let r = await s.go({ live: true, provider: gateway(calls) });
  assert.equal(packetOf(r, 'verify'), undefined, 'nothing is checked before the blind frontier review is in');
  write(path.join(s.dir, 'answers/a.json'), envelope('review', packetOf(r, 'review').id, answerAll(packetOf(r, 'review'))));
  r = await s.go();
  return { ...s, r };
}

test('findings are compared one by one, with severity, and only a person makes them verified', async (t) => {
  const { go, dir, r: first } = await complete(t), packet = packetOf(first, 'verify');
  assert.equal(packet.statements[0].findings.length, 3);
  assert.doesNotMatch(JSON.stringify(packet.statements), /severity|major|critical|zai|deepseek|frontier-a|anthropic/i, 'the checker sees neither author nor severity');
  const row = first.state.rows.find((x) => x.id === 'demo#1');
  assert.equal(row.findings.length, 1);
  assert.deepEqual(row.findings[0].severities, { [CANDIDATES[0]]: 'critical', [CANDIDATES[1]]: 'major', 'Anthropic/frontier-a': 'critical' });
  assert.ok(row.reasons.includes('severities-differ'));
  write(path.join(dir, 'answers/b.json'), envelope('verify', packet.id, checkAll(packet), OPENAI));
  let r = await go();
  assert.deepEqual(r.state.problems, []);
  assert.equal(r.state.rows[0].findings[0].check, 'confirmed');
  assert.equal(r.state.rows[0].findings[0].severity, null, 'four models that agree set no severity');
  assert.equal(r.metrics.findings.person_confirmed, 0);
  assert.equal(r.metrics.cost.list_price_per_verified_finding, null);
  assert.deepEqual(read(path.join(dir, 'corrections.json')).tasks, []);

  const entries = row.findings[0].keys.map((finding) => ({ finding, decision: 'confirmed', severity: 'major', minutes: 2, decided_at: '2026-01-02T10:00:00Z' }));
  write(path.join(dir, 'decisions.json'), { version: 1, decided_by: 'Claude', entries });
  await assert.rejects(go(), /only a named person decides/);
  write(path.join(dir, 'decisions.json'), { version: 1, decided_by: 'Test Person', entries });
  r = await go();
  assert.equal(r.metrics.findings.person_confirmed, 1);
  assert.equal(r.metrics.human.minutes, 6);
  assert.ok(Math.abs(r.metrics.cost.list_price_per_verified_finding - r.metrics.cost.list_price_usd) < 1e-12);
  const [task] = read(path.join(dir, 'corrections.json')).tasks;
  assert.equal(task.approved_by, null);
  assert.equal(nextStep(task), 'correct');
});

test('every stored review names commit, claim, evidence, prompt and model', async (t) => {
  const { dir, commit } = await complete(t), { reviews } = read(path.join(dir, 'reviews.json'));
  assert.equal(reviews.length, 6);
  for (const { binding: b } of reviews) {
    assert.equal(b.commit, commit);
    for (const k of ['claim_sha256', 'evidence_sha256', 'prompt_sha256']) assert.match(b[k], /^[a-f0-9]{64}$/);
    assert.ok(b.prompt && b.model);
  }
});

test('a changed claim invalidates its reviews and no others; a moved claim stays valid', async (t) => {
  const { root, go } = await complete(t);
  publish(root, [DE[0], 'Substanz A wurde 9 Wochen lang untersucht.'], [EN[0], 'Substance A was studied for 9 weeks.']);
  let r = await go();
  assert.deepEqual([...r.stale], ['demo#2']);
  assert.deepEqual(r.state.rows.map((x) => x.id), ['demo#1']);
  assert.ok(r.state.rows[0].outcomes['Anthropic/frontier-a']);
  const calls = [];
  await go({ live: true, provider: gateway(calls) });
  assert.deepEqual(calls, []);
  write(path.join(root, 'README.md'), 'other change'); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'other');
  r = await go();
  assert.deepEqual([...r.stale], ['demo#2'], 'a commit that leaves the claim alone invalidates nothing');
  publish(root, [DE[1], DE[0]], [EN[1], EN[0]], [2, 1]);
  assert.deepEqual([...(await go()).stale], [], 'both texts are published again, at another position');
  publish(root, DE, EN, [1, 9]);
  assert.deepEqual([...(await go()).stale], ['demo#2'], 'the same words with another source are another claim');
});

test('changed evidence, a changed workflow and uncommitted content are refused', async (t) => {
  const { root, go, dir } = setup(t);
  write(path.join(root, 'src/content/ingredients/demo.mdx'), page([DE[0], 'geändert']));
  await assert.rejects(go(START), code('dirty'));
  git(root, 'checkout', '-q', '--', '.');
  await go(START);
  const other = loadConfig({ ...structuredClone(raw), temperature: 1 });
  await assert.rejects(go({ config: other }), code('workflow-changed'));
  const f = path.join(dir, 'round.json'), r = read(f); r.statements[0].evidence_sha256 = '0'.repeat(64); write(f, r);
  await assert.rejects(go(), code('binding'));
});

test('a sealed statement never enters a round, and a round refuses to start if it cannot tell', async (t) => {
  const { root, go, store, commit, lines } = setup(t), draw = JSON.stringify({ ids: ['demo#1'] });
  write(path.join(root, 'data/quality/heldout/h.json'), { id: 'h', commit, draw_sha256: sha256(draw) }); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'sealed');
  await assert.rejects(go(START), code('sealed'));
  write(path.join(store, 'h-sealed/draw.json'), draw);
  const r = await go(START);
  assert.deepEqual(r.round.statements.map((s) => s.id), ['demo#2']);
  assert.match(lines[0], /1 left out/);
  assert.doesNotMatch(lines.join('\n'), /demo#1/);
  const set = path.join(tmp(t), 'set'); write(path.join(set, 'manifest.json'), { cases: [{ split: 'prospective' }] });
  await assert.rejects(go({ name: 'held', scope: { set, commit } }), code('sealed'));
});

const item = { id: 'c-1', statement: { de: DE[0], en: EN[0] }, sources: [{ id: 'pmid:1', title: 'T', access: 'abstract', passages: PASSAGES }] };
const answer = (o = {}) => ({ id: 'c-1', right_study: RIGHT, outcome: 'fail', reading: reading(1, DIFFERS), findings: [defect()], unverifiable: [], ...o });
const errors = (a) => checkReview(a, item).errors.join('; ');

test('a real quote is not enough: the reading of all five aspects has to be complete and consistent', () => {
  assert.equal(errors(answer()), '');
  assert.match(errors(answer({ reading: reading(1, DIFFERS).slice(1) })), /reading/);
  assert.match(errors(answer({ reading: [...reading(1, DIFFERS).slice(1), reading(1, DIFFERS)[1]] })), /exactly once/);
  assert.match(errors(answer({ findings: [defect({ aspects: ['endpoint'] })] })), /statistics: differs, but no finding names it/);
  const both = checkReview(answer({ findings: [defect({ aspects: ['statistics', 'intervention'] })] }), item);
  assert.deepEqual(both.errors, [], 'a located finding is never lost because one aspect is right in part');
  assert.match(both.warnings.join(), /intervention is called a match/);
  const none = { ...item, sources: [{ id: 'page:citation', title: 'T', access: 'metadata-only', passages: [] }] }, only = (relation, o = {}) => entry('endpoint', relation, { statement_quote: 'sleep quality', source: 'page:citation', ...o });
  const open = (e) => checkReview(answer({ outcome: 'unverifiable', findings: [], unverifiable: [{ statement_quote: 'sleep quality', reason: 'No text.' }], reading: reading(1, { intervention: entry('intervention', 'not_in_statement'), endpoint: e }) }), none);
  assert.deepEqual(open(only('not_in_source')).errors, []);
  assert.deepEqual([open(only('match')).errors, open(only('match')).warnings.length], [[], 1]);
  assert.match(open(only('match', { passage: 'P1', source_quote: 'an invented passage of text' })).errors.join(), /not in the named passage/);
  assert.match(errors(answer({ findings: [defect({ source_quote: 'was much better than placebo' })] })), /not in the named passage/);
  assert.match(errors(answer({ findings: [defect({ passage: 'P2' })] })), /not in the named passage/);
  const absent = (o) => errors(answer({ reading: reading(1, { ...DIFFERS, endpoint: entry('endpoint', 'not_in_source', { statement_quote: 'sleep quality', ...o }) }) }));
  const near = { source: 'pmid:1', passage: 'P2', source_quote: 'placebo for 8 weeks' };
  assert.equal(absent({}), ''); assert.equal(absent(near), '', '"not_in_source" may show what the source says instead');
  assert.match(absent({ ...near, passage: 'P1' }), /not in the named passage/); assert.match(absent({ ...near, passage: null }), /does not fit the source quote/);
  assert.match(errors(answer({ outcome: 'pass', findings: [], reading: reading(1, { endpoint: entry('endpoint', 'not_in_source', { statement_quote: 'sleep quality' }) }) })), /could not be checked/);
  assert.match(errors(answer({ outcome: 'pass' })), /outcome does not fit/);
  const invented = checkReview(answer({ reading: reading(1, { ...DIFFERS, population: entry('population', 'match', { statement_quote: 'in 40 adults', source: 'pmid:1', passage: 'P2', source_quote: 'Forty healthy adults received' }) }) }), item);
  assert.deepEqual(invented.errors, []);
  assert.match(invented.warnings[0], /40 is called a match/, 'a number that the quote does not show goes to a person');
  assert.deepEqual(numbers('1,37 kg, 1.37, 12,500 und 1.000'), [1.37, 1.37, 12500, 1000]);
});

const paper = (title, authors, year, body, access = 'abstract') => ({ id: 'pmid:1', title, access, passages: [{ id: 'P1', text: `${title}. ${authors}. Journal. ${year}. Publication type: Journal Article.` }, { id: 'P2', text: body }] });
const shownAs = (o = {}) => ({ ingredient: { de: 'Zink', en: 'Zinc', aliases: ['Zinkgluconat'] }, de: 'RCT (n=40): Zink (25 mg) verkürzte die Dauer um 3,5 Tage.', en: 'RCT (n=40): zinc (25 mg) shortened the duration by 3.5 days.', study: { title: 'Zinc lozenges for the common cold in adults', authors: 'Meyer A et al.', year: 2020 }, ...o });
const RIGHT_PAPER = paper('Zinc lozenges for the common cold in adults', 'Meyer, Schmidt', 2020, 'Adults (n=40) took 25 mg zinc or placebo. Duration was 3.5 days shorter.');
const marks = (...a) => studySignals(...a).map((m) => m.code);

test('the right study raises no mark; a different paper, author, year, topic, species or result does', () => {
  assert.deepEqual(marks(shownAs(), RIGHT_PAPER), []);
  assert.deepEqual(marks(shownAs({ study: { ...shownAs().study, year: 2021 } }), RIGHT_PAPER), [], 'print and online year may differ by one');
  const other = studySignals(shownAs(), paper('Hindlimb anatomy of the running cheetah', 'Hudson, Corr', 2011, 'Muscle mass of eight cheetahs was measured.'));
  for (const c of ['title-differs', 'author-differs', 'year-differs', 'topic-missing', 'numbers-from-elsewhere']) assert.ok(other.some((m) => m.code === c), c);
  assert.ok(likelyOther(other));
  // The registry took over the title of the linked paper, but the author and the text still describe the paper that was meant.
  const retitled = studySignals(shownAs({ study: { title: RIGHT_PAPER.title, authors: 'Prasad AS', year: 2000 } }), RIGHT_PAPER);
  assert.deepEqual(retitled.map((m) => m.code), ['author-differs', 'year-differs']); assert.ok(likelyOther(retitled));
  assert.deepEqual(marks(shownAs(), paper(RIGHT_PAPER.title, 'Meyer', 2020, 'Mice (n=40) took 25 mg zinc for 3.5 days.')), []);
  assert.deepEqual(marks(shownAs({ en: 'RCT in 40 patients: 25 mg zinc for 3.5 days.' }), paper('Zinc lozenges for the common cold', 'Meyer', 2020, 'Mice (n=40) took 25 mg zinc for 3.5 days.')), ['species-differs']);
  assert.deepEqual(marks(shownAs({ en: 'Meta-analysis (n=40): 25 mg zinc, 3.5 days.' }), RIGHT_PAPER), ['design-differs']);
  assert.deepEqual(marks(shownAs({ en: 'As Prasad et al. (2000) showed, 25 mg zinc (n=40) for 3.5 days.' }), RIGHT_PAPER), ['names-another-study']);
  assert.deepEqual(marks(shownAs({ en: 'Zinc (25 mg) reduced sleep latency.', de: 'Zink (25 mg).' }), paper(RIGHT_PAPER.title, 'Meyer', 2020, 'There is no evidence that 25 mg zinc had an effect on sleep onset latency.')), ['result-contradicts']);
  assert.ok(!likelyOther([{ code: 'topic-missing' }]), 'one mark is only a reason to look');
});

test('spelling of a substance differs between languages, and one missing number is no sign of another study', () => {
  assert.deepEqual(marks(shownAs({ ingredient: { de: 'Vitamin D3', en: 'Vitamin D3', aliases: ['Cholecalciferol'] }, study: { title: 'Vitamin D and falls', authors: 'Meyer A', year: 2020 } }), paper('Vitamin D and falls', 'Meyer', 2020, 'n=40, 25 mg, 3.5 days')), []);
  assert.deepEqual(marks(shownAs(), paper(RIGHT_PAPER.title, 'Meyer', 2020, 'Adults (n=40) took 25 mg zinc.')), []);
  assert.deepEqual(marks(shownAs(), { id: 'page:citation', title: 'T', access: 'metadata-only', passages: [] }), []);
});

test('a reviewer who doubts the study has to say why, and the wrong study is a finding', async (t) => {
  assert.match(errors(answer({ right_study: undefined })), /right_study/);
  assert.match(errors(answer({ right_study: { answer: 'doubtful', reason: '' } })), /needs a reason/);
  assert.match(errors(answer({ right_study: { answer: 'no', reason: 'Another substance.' } })), /no metadata or relevance finding/);
  assert.equal(errors(answer({ right_study: { answer: 'no', reason: 'Another substance.' }, findings: [defect({ category: 'metadata' })] })), '');
  const { go, dir } = setup(t), r = await go(START), p = packetOf(r, 'review');
  assert.doesNotMatch(JSON.stringify(p.statements), /differs|contradicts|marks/, 'the reviewer does not see the marks of the code');
  assert.ok(r.round.study['demo#1'].some((m) => m.code === 'result-contradicts' || m.code === 'topic-missing'));
  write(path.join(dir, 'answers/a.json'), envelope('review', p.id, answerAll(p).map((a) => ({ ...a, right_study: { answer: 'doubtful', reason: 'Other number of participants.' } }))));
  const after = await go();
  assert.deepEqual(after.state.problems, []);
  assert.ok(after.state.rows.every((x) => x.study.doubts.length === 1 && x.reasons.includes('study-questioned')));
  assert.match(fs.readFileSync(path.join(dir, 'decision-packet.md'), 'utf8'), /Right study\?[\s\S]*Other number of participants/);
});

test('a check must be independent, and a confirmed finding cannot misread the source', () => {
  const [good] = checkAll({ statements: [{ findings: [{ finding: 'f-000000000001' }] }] }), f = { item, provider: 'Anthropic' };
  const check = (o, provider = 'OpenAI') => checkVerification({ ...good, ...o }, f, provider, ['f-000000000001', 'f-000000000002']).errors.join('; ');
  assert.equal(check({}), '');
  assert.match(check({}, 'Claude'), /not independent/);
  assert.match(check({ aspects: { ...good.aspects, comparator: 'conflicts' } }), /conflicts/);
  assert.match(check({ source_quote: 'an invented passage of text' }), /not in the named passage/);
  assert.match(check({ verdict: 'refuted' }), /severity/);
  assert.match(check({ same_as: 'f-000000000009' }), /same_as/);
});

test('answers for another packet, a second answer and a reviewer who knew the statements do not count', async (t) => {
  const { go, dir } = setup(t), p = packetOf(await go(START), 'review'), good = answerAll(p);
  write(path.join(dir, 'answers/1.json'), envelope('review', '0'.repeat(16), good));
  write(path.join(dir, 'answers/2.json'), envelope('review', p.id, good, { seen_before: true }));
  write(path.join(dir, 'answers/3.json'), envelope('review', p.id, [{ ...good[0], outcome: good[0].outcome === 'fail' ? 'pass' : 'fail' }, good[1]]));
  write(path.join(dir, 'answers/4.json'), envelope('review', p.id, good));
  write(path.join(dir, 'answers/5.json'), 'no json');
  const r = await go();
  for (const e of [/1\.json: the packet is unknown/, /2\.json: .*not blind/, /3\.json, c-.*outcome/, /4\.json: .*already answered/, /5\.json: not valid JSON/]) assert.ok(r.state.problems.some((x) => e.test(x)), String(e));
  const bad = r.state.rows.find((x) => x.outcomes['Anthropic/frontier-a'] === null);
  assert.ok(bad.reasons.includes('frontier-review-missing'), 'an invalid answer is no review');
});

test('two findings are the same error only if two of three signs agree; severity and misses are counted per finding', () => {
  const a = defect(), b = defect({ statement_quote: 'verbesserte die Schlafqualität' }), c = defect({ statement_quote: 'in 40 adults', category: 'limitations', passage: 'P2', source_quote: 'Forty healthy adults received' });
  assert.ok(sameError(item, a, b), 'one reviewer quotes German, the other English');
  assert.ok(!sameError(item, a, c));
  const review = (reviewer, findings, outcome = 'fail') => ({ reviewer, tier: 'x', status: 'valid', outcome, findings: findings.map((f, i) => ({ ...f, reviewer, key: `${reviewer}${i}` })) });
  const row = compare({ id: 's', item, reviews: [review('m1', [a, c]), review('m2', [{ ...b, severity: 'minor' }])] }, [], new Map());
  assert.equal(row.outcome_differs, false);
  assert.equal(row.findings.length, 2);
  assert.deepEqual(row.findings[1].missed_by, ['m2'], 'equal outcomes hide a finding that one reviewer missed');
  assert.deepEqual(agreement([row]), [{ a: 'm1', b: 'm2', statements: 1, same_outcome: 1, both: 1, only_a: 1, only_b: 0, same_severity: 0 }]);
});

test('a German and an English quote with the same numbers are one error, even if the source is quoted elsewhere', () => {
  const two = { ...item, statement: { de: 'Substanz A: Dauer –22,5 min vs. Placebo, n=40.', en: 'Substance A: duration –22.5 min vs. placebo, n=40.' } };
  const de = defect({ statement_quote: 'Dauer –22,5 min vs. Placebo' }), at = (o) => defect({ passage: 'P2', source_quote: 'Forty healthy adults received', ...o });
  assert.ok(sameError(two, de, at({ statement_quote: 'duration –22.5 min' })));
  assert.ok(!sameError(two, de, at({ statement_quote: 'n=40' })), 'another number is another error');
  assert.ok(!sameError(two, de, at({ statement_quote: 'duration –22.5 min', category: 'limitations' })), 'one sign is not enough');
  assert.ok(!sameError(two, defect({ statement_quote: 'Substanz A' }), at({ statement_quote: 'Substance A' })), 'no number, no match');
});

test('what was not measured is null and never zero', () => {
  const m = metrics({ rows: [], calls: [{ model: 'm', status: 'valid', seconds: null, usage: null, usd: null, pass_usd: null }], files: [{ reviewer: { provider: 'p', model: 'm' }, kind: 'review', answers: [], minutes: null, usage: null }], evidence: ['abstract', 'metadata-only'], decisions: [{ minutes: null }], paid: null });
  assert.equal(m.evidence.retrieved, 0.5);
  const timed = (...seconds) => metrics({ rows: [], calls: seconds.map((x) => ({ model: 'm', status: 'valid', seconds: x })), files: [], evidence: [], decisions: [], paid: null }).models.m.seconds_p95;
  assert.deepEqual([timed(10, 20), timed(10, null), timed(10, NaN)], [20, null, null], 'one unknown time is enough');
  for (const v of [m.human.minutes, m.cost.list_price_usd, m.cost.paid_usd, m.cost.frontier_usd, m.cost.list_price_per_verified_finding, m.models.m.tokens.input, m.models.m.seconds_median, m.frontier[0].minutes]) assert.equal(v, null);
});

test('packets depend on content only and carry no field of the case beyond statement and sources', () => {
  const secret = { ...item, risk: ['dose'], family: ['x'], file: 'secret.mdx', claim: 'demo:study:1' }, [p] = buildPackets('review', [shown(secret)]);
  assert.equal(p.id, buildPackets('review', [shown(secret)])[0].id);
  assert.doesNotMatch(packetFile(p).slice(PROMPTS.review.text.length), /secret|demo:study|"risk"|family/);
  assert.equal(buildPackets('review', Array.from({ length: 17 }, (_, i) => ({ id: `c-${i}` }))).length, 3);
});

test('the interface for corrections allows two rounds, each with an independent regression review', () => {
  const h = (c) => c.repeat(64), by = { provider: 'OpenAI', model: 'b' };
  const reg = (claim, o = {}) => ({ reviewer: { provider: 'Anthropic', model: 'a' }, binding: { commit: 'a'.repeat(40), claim_sha256: claim, evidence_sha256: h('e'), prompt: PROMPTS.review.version, prompt_sha256: h('f'), model: 'a' }, outcome: 'pass', resolved: ['f-1'], new_findings: [], ...o });
  const task = (...iterations) => ({ version: 1, statement: 'demo#1', claim_sha256: h('0'), evidence_sha256: h('e'), commit: 'a'.repeat(40), findings: [{ key: 'f-1', severity: 'major', confirmed_by: 'Test Person' }], proposals: [], max_iterations: 2, regression_review: { required: true, scope: 'whole-statement', other_provider_than_correction: true }, iterations, approved_by: null });
  const it = (claim, regression) => ({ corrected_by: by, claim_sha256: claim, regression });
  assert.equal(nextStep(task()), 'correct');
  assert.equal(nextStep(task(it(h('1'), null))), 'regression-review');
  assert.equal(nextStep(task(it(h('1'), reg(h('1'))))), 'person-approves');
  const failed = it(h('1'), reg(h('1'), { outcome: 'fail', new_findings: ['f-2'] }));
  assert.equal(nextStep(task(failed)), 'correct');
  assert.equal(nextStep(task(failed, it(h('2'), reg(h('2'), { resolved: [] })))), 'person-takes-over');
  assert.throws(() => nextStep(task(failed, failed, failed)));
  assert.throws(() => nextStep(task(it(h('1'), reg(h('2'))))), code('stale'));
  assert.throws(() => nextStep(task(it(h('1'), reg(h('1'), { reviewer: { provider: 'Codex', model: 'c' } })))), code('not-independent'));
  assert.throws(() => nextStep(task(it(h('1'), null), it(h('2'), null))), code('regression-missing'));
  assert.throws(() => nextStep({ ...task(), approved_by: 'Somebody' }));
});

// ---- The sealed test ----
const RULE = 'Rules.', freezeText = (o) => JSON.stringify({ version: 1, sample: 'h', status: 'frozen', prepared_at: '2026-01-01', note: '', ...o });
async function sealedSetup(t) {
  const s = setup(t), { root, store } = s;
  const { fixed } = await prepare([...publishedAt(root, s.commit)].map(([id, x]) => ({ id, ...x })), { document, split: 'prospective', name: 'h', day: '2026-01-01', origin: 'test' });
  writeCases(path.join(store, 'h-sealed/fixed'), fixed, { name: 'h' });
  const draw = JSON.stringify({ ids: ['demo#1', 'demo#2'] }), sum = (f) => sha256(fs.readFileSync(path.join(store, f)));
  write(path.join(store, 'h-sealed/draw.json'), draw); write(path.join(store, 'h-exclusions.json'), { version: 1, sample: 'h', decided_by: 'Test Person', decisions: ['2026-01-01T00:00:00Z'], publications: [{ dossier: 'demo', pmid: '9' }] });
  write(path.join(root, 'data/quality/heldout/h.json'), { id: 'h', commit: s.commit, draw_sha256: sha256(draw), fixed_manifest_sha256: sum('h-sealed/fixed/manifest.json') });
  write(path.join(root, ENTRY), "import './part.mjs';\n"); write(path.join(root, 'scripts/qa/round/part.mjs'), 'export const LIMIT = 1;\n'); write(path.join(root, RULES), RULE);
  const values = freezeValues({ root, store, sample: 'h', workflow: workflowHash(config), config, candidates: CANDIDATES }), file = path.join(root, freezeFile('h'));
  write(file, freezeText(values)); git(root, 'add', '-A'); git(root, 'commit', '-qm', 'freeze');
  const merged = () => ({ commit: 'f'.repeat(40), read: (f) => fs.readFileSync(path.join(root, f), 'utf8') });
  return { ...s, values, file, merged, go: (o = {}) => s.go({ merged, ...o }) };
}
const SEALED = { scope: { sealed: 'h' } };
const refused = (o) => (e) => { assert.match(`${e.code} ${e.message}`, o); return true; };

test('a sealed sample opens only with a merged freeze that still fits prompts, code, rules and exclusions', async (t) => {
  const { root, store, file, values, go, dir } = await sealedSetup(t);
  await assert.rejects(go({ ...SEALED, merged: () => ({ commit: 'f', read: () => null }) }), refused(/not-frozen .*merge/));
  await assert.rejects(go({ ...SEALED, merged: () => ({ commit: 'f', read: (f) => (f.includes('heldout') ? 'another draw' : fs.readFileSync(path.join(root, f), 'utf8')) }) }), code('not-frozen'));
  await assert.rejects(go({ ...SEALED, config: loadConfig({ ...structuredClone(raw), temperature: 1 }) }), refused(/freeze-broken .*workflow_sha256, config_sha256/));
  for (const [f, key] of [['scripts/qa/round/part.mjs', 'code_sha256'], [RULES, 'rules_sha256']]) {
    const full = path.join(root, f), old = fs.readFileSync(full, 'utf8');
    write(full, `${old}// changed`); await assert.rejects(go(SEALED), refused(new RegExp(`freeze-broken .*${key}`))); write(full, old);
  }
  const ex = path.join(store, 'h-exclusions.json'), old = fs.readFileSync(ex, 'utf8');
  write(ex, `${old} `); await assert.rejects(go(SEALED), refused(/exclusions_sha256/)); write(ex, old);
  write(file, freezeText({ ...values, status: 'used' })); await assert.rejects(go(SEALED), code('heldout-used')); write(file, freezeText(values));
  assert.equal(fs.existsSync(dir), false);
  const manifest = path.join(store, 'h-sealed/fixed/manifest.json'), was = fs.readFileSync(manifest, 'utf8');
  write(manifest, `${was} `); await assert.rejects(go(SEALED), code('sealed')); write(manifest, was);
  assert.equal((await go(SEALED)).round.statements.length, 2);
  await assert.rejects(go({ ...SEALED, name: 'again' }), code('heldout-used'));
});

test('a statement on the exclusion list is left out and only counted, another changed one stays in its frozen version', async (t) => {
  const { root, store, file, values, go, lines } = await sealedSetup(t), ex = path.join(store, 'h-exclusions.json'), list = read(ex);
  list.publications = [{ dossier: 'demo', pmid: '2' }]; write(ex, list); write(file, freezeText({ ...values, exclusions_sha256: sha256(fs.readFileSync(ex)) }));
  publish(root, ['Neuer Text.', DE[1]], ['New text.', EN[1]]);
  const r = await go(SEALED);
  assert.deepEqual([r.round.sealed.left_out, r.round.sealed.kept_although_changed_since], [{ corrected_by_decision: 1, too_long_for_a_request: 0 }, 1]);
  assert.match([...r.state.cases.values()].find((c) => c.claim === 'demo:study:1').statement.en, /improved sleep quality/);
  assert.doesNotMatch(lines.join('\n'), /demo#/);
});

/** Both reviews, both checks and a person's decisions: everything that has to exist before a tested model is asked. */
async function settle(s, { outcomes = [{ statement: 'demo#2', outcome: 'pass' }], answers = answerAll } = {}) {
  const { go, dir } = s, both = { anthropic: {}, openai: OPENAI }, file = (n) => path.join(dir, n), at = '2026-01-01T00:00:00Z';
  const give = (r, kind, make) => { for (const p of r.packets.filter((x) => x.kind === kind)) for (const [v, o] of Object.entries(both)) if (!fs.existsSync(file(`answers/${p.id}-${v}.json`))) write(file(`answers/${p.id}-${v}.json`), envelope(kind, p.id, make(p), o)); };
  const decide = (keys, change = () => ({})) => write(file('decisions.json'), { version: 1, decided_by: 'Test Person', entries: keys.map((finding) => ({ finding, decision: 'confirmed', severity: 'critical', minutes: 1, decided_at: at, ...change(finding) })), outcomes: outcomes.map((o) => ({ ...o, decided_at: at })) });
  give(await go(SEALED), 'review', answers); give(await go(), 'verify', checkAll);
  const r = await go(), keys = [...r.state.findings.keys()]; decide(keys);
  return { r, keys, decide, give, file, calls: [] };
}
const changed = (file, edit) => { const old = fs.readFileSync(file, 'utf8'), v = JSON.parse(old); edit(v); write(file, v); return () => fs.writeFileSync(file, old); };

test('no tested model is asked before both blind reviews, the checks and the references exist, whatever the decision file says', async (t) => {
  const s = await sealedSetup(t), { go, dir } = s, live = { live: true, provider: gateway([]) }, at = '2026-01-01T00:00:00Z';
  let r = await go(SEALED);
  write(path.join(dir, 'decisions.json'), { version: 1, decided_by: 'Test Person', entries: [], outcomes: ['demo#1', 'demo#2'].map((statement) => ({ statement, outcome: 'pass', decided_at: at })) });
  await assert.rejects(go(live), refused(/references-open .*2 blind reviews are missing/));
  const p = packetOf(r, 'review'), file = (v) => path.join(dir, 'answers', `${p.id}-${v}.json`);
  write(file('anthropic'), envelope('review', p.id, answerAll(p)));
  r = await go(); assert.equal(packetOf(r, 'verify'), undefined, 'no check before the second provider');
  await assert.rejects(go(live), refused(/1 blind reviews are missing, 1 findings have no independent check/));
  write(file('openai'), envelope('review', p.id, answerAll(p), OPENAI));
  r = await go(); assert.ok(packetOf(r, 'verify'));
  await assert.rejects(go(live), refused(/references-open .*2 findings have no independent check/));
  assert.equal(fs.existsSync(path.join(dir, 'references.lock.json')), false);
});

test('the first submission of a provider keeps its place, even if it is unusable', async (t) => {
  const { go, dir } = await sealedSetup(t), p = packetOf(await go(SEALED), 'review'), at = (n) => path.join(dir, 'answers', n), good = envelope('review', p.id, answerAll(p), OPENAI);
  write(at(`${p.id}-openai.json`), 'no JSON at all'); write(at(`${p.id}-anthropic.json`), `\`\`\`json\n${JSON.stringify(envelope('review', p.id, answerAll(p)))}\n\`\`\``);
  let r = await go();
  assert.match(r.state.problems.join(), /openai\.json: not valid JSON/);
  assert.equal(r.state.reviews.get('demo#1').length, 1, 'a code fence is no error');
  write(at(`${p.id}-openai-2.json`), good); write(at('new.json'), good);
  r = await go(); assert.equal(r.state.reviews.get('demo#1').length, 1); assert.match(r.state.problems.join(), /openai-2\.json: not accepted/);
  write(at(`${p.id}-openai.json`), good); await assert.rejects(go(), code('submission-changed'));
  fs.rmSync(at(`${p.id}-openai.json`)); await assert.rejects(go(), code('submission-changed'));
});

test('a complete sealed test asks each model twice, credits what it found and keeps the references', async (t) => {
  const s = await sealedSetup(t), { go, store } = s, { r: before, keys, give, file, calls } = await settle(s), live = { live: true, provider: gateway(calls) };
  let r = await go(live);
  assert.equal(calls.length, 8, 'two statements, two models, two answers each');
  assert.deepEqual([r.result.verdict, r.result.missing.checks], ['undecided', 2], 'findings of the tested models need a check too');
  give(r, 'verify', checkAll); r = await go(live);
  assert.equal(calls.length, 8, 'nothing is asked twice');
  assert.deepEqual([r.result.pair.measures.critical, r.result.pair.measures.clean_passed, r.result.pair.measures.released], [{ n: 1, of: 1, rate: 1 }, { n: 1, of: 1, rate: 1 }, 0]);
  assert.deepEqual([r.result.verdict, r.result.qualified], ['not rejected, sample too small to say more', false]);
  assert.deepEqual(r.state.base, (await go()).state.base);

  for (const [name, edit] of [
    ['decisions.json', (d) => { d.entries[0].severity = 'minor'; }], ['decisions.json', (d) => { d.entries.pop(); }], ['decisions.json', (d) => { d.outcomes[0].outcome = 'unverifiable'; }],
    ['decisions.json', (d) => { d.outcomes.push({ statement: 'demo#1', outcome: 'fail', severity: 'major', decided_at: '2026-01-02T00:00:00Z' }); }], ['decisions.json', (d) => { d.decided_by = 'Another Person'; }],
  ]) { const undo = changed(file(name), edit); await assert.rejects(go(), code('references-changed'), String(edit)); undo(); }
  const check = `answers/${packetOf(before, 'verify').id}-openai.json`, undo = changed(file(check), (a) => { a.answers[0].same_as = keys[1]; });
  await assert.rejects(go(), code('submission-changed')); undo();
  const lock = fs.readFileSync(file('references.lock.json'), 'utf8'); fs.rmSync(file('references.lock.json'));
  await assert.rejects(go(live), code('lock-missing')); fs.writeFileSync(file('references.lock.json'), lock);
  assert.equal((await go()).result.verdict, r.result.verdict); assert.ok(fs.existsSync(path.join(store, 'live/ledger.jsonl')));
});

test('agreement of the reviewers is part of the lock although nobody wrote it down as a decision', async (t) => {
  const s = await sealedSetup(t), { file, calls } = await settle(s); // demo#2 needs its outcome only if it was picked for a look
  const r = await s.go({ live: true, provider: gateway(calls) }), lock = read(file('references.lock.json'));
  assert.deepEqual(Object.fromEntries(Object.entries(lock.baseline).map(([k, v]) => [k, v.outcome])), { 'demo#1': 'fail', 'demo#2': 'pass' });
  lock.baseline['demo#2'].outcome = 'unverifiable'; write(file('references.lock.json'), lock);
  await assert.rejects(s.go(), code('references-changed')); assert.ok(r.result);
});

test('a lost call leaves the test undecided and is asked again only on request', async (t) => {
  const s = await sealedSetup(t), { give, calls } = await settle(s), go = (o) => s.go({ live: true, ...o });
  await assert.rejects(go({ provider: gateway(calls, { fail: (n) => n === 3 }) }), /process killed/);
  let r = await go({ provider: gateway(calls) }); give(r, 'verify', checkAll); r = await go({ provider: gateway(calls) });
  assert.deepEqual([calls.length, r.result.verdict, r.result.missing.answers, r.result.missing.lost_calls], [8, 'undecided', 1, 1]);
  await assert.rejects(go({ provider: gateway(calls), retryLost: ' ' }), code('scope')); assert.equal(calls.length, 8);
  r = await go({ provider: gateway(calls), retryLost: 'Test Person, 2026-01-02, the process was killed' });
  if (r.result.missing.checks) { give(r, 'verify', checkAll); r = await go({ provider: gateway(calls) }); }
  assert.deepEqual([calls.length, r.result.verdict], [9, 'not rejected, sample too small to say more']);
  const [record] = read(path.join(s.dir, 'retries.json'));
  assert.deepEqual([record.approval, record.calls.length, r.result.retried.calls], ['Test Person, 2026-01-02, the process was killed', 1, 1]);
  assert.ok(r.result.retried.usd > 0); assert.match(fs.readFileSync(path.join(s.dir, 'heldout.md'), 'utf8'), /1 lost calls were asked again/);
});

test('a crash while an answer is saved stops nothing: a complete answer counts, a torn one is set aside unread', async (t) => {
  const s = await sealedSetup(t), { calls } = await settle(s), go = (o) => s.go({ live: true, provider: gateway(calls), ...o }); await go();
  const runs = path.join(s.store, 'live/runs'), stored = fs.readdirSync(runs, { recursive: true }).filter((f) => /results\/\w+\.json$/.test(f)).map((f) => path.join(runs, f)), [whole, torn, old] = stored;
  fs.renameSync(whole, `${whole}.tmp`); fs.writeFileSync(`${torn}.tmp`, fs.readFileSync(torn, 'utf8').slice(0, 40)); fs.rmSync(torn); fs.writeFileSync(old, '{"case": ');
  const r = await s.go();
  assert.deepEqual([fs.existsSync(whole), r.result.missing.answers, r.result.missing.lost_calls, r.result.verdict], [true, 2, 2, 'undecided']);
  const ledger = path.join(s.store, 'live/ledger.jsonl'); fs.appendFileSync(ledger, '{"type":"set'); // the last line can be cut off as well
  const after = await go({ retryLost: 'Test Person, 2026-01-02, crash' });
  assert.deepEqual([calls.length, after.result.missing.answers, after.result.retried.calls], [10, 0, 2]);
  assert.equal(fs.readdirSync(runs, { recursive: true }).filter((f) => /unfinished\/\w+\.json/.test(f)).length, 2); assert.match(fs.readFileSync(`${ledger}.torn`, 'utf8'), /set/);
  assert.doesNotThrow(() => fs.readFileSync(ledger, 'utf8').trim().split('\n').forEach((l) => JSON.parse(l)));
});

test('a call without a reported use has a price range, whether it timed out or answered', async (t) => {
  const s = await sealedSetup(t), { give, calls } = await settle(s), slow = { change: (n) => { if (n === 1) throw new Refused('timeout', 'request timed out'); return n === 3 ? { usage: null, usd: null } : {}; } };
  const r = await s.go({ live: true, provider: gateway(calls, slow) }), price = r.result.price_per_statement;
  assert.deepEqual([calls.length, price.unknown, r.result.missing.answers], [8, 2, 0]); assert.ok(price.high > price.low && price.low > 0);
  give(r, 'verify', checkAll); await s.go(); assert.match(fs.readFileSync(path.join(s.dir, 'heldout.md'), 'utf8'), /between \$0\.\d+ and \$0\.\d+, because 2 calls reported no use/);
});

test('an answer without proof of its model counts for nothing, also when it was the last one and after a reload', async (t) => {
  for (const [change, why] of [[{ model: null }, /other-model/], [{ model: 'other/model' }, /other-model/], [{ zeroRetention: false }, /zero-retention/]]) {
    const s = await sealedSetup(t), { calls } = await settle(s), last = CANDIDATES[1];
    await assert.rejects(s.go({ live: true, provider: gateway(calls, { change: (n) => (n === 1 || n === 8 ? change : {}) }) }), code('stopped'));
    await assert.rejects(s.go({ live: true, provider: gateway(calls, { change: (n) => (n === 8 ? change : {}) }) }), refused(why)); assert.equal(calls.length, 8);
    const r = await s.go(), of = (id, repeat) => r.state.calls.filter((c) => c.model === id && c.repeat === repeat).map((c) => c.result.status);
    assert.deepEqual([of(CANDIDATES[0], 1).filter((x) => x === 'unproven').length, of(last, 2).filter((x) => x === 'unproven').length, r.result.missing.answers], [1, 1, 0]);
    assert.deepEqual(r.result.pair.measures.valid_answers, { n: 6, of: 8, rate: 0.75 });
    await s.go({ live: true, provider: gateway(calls) }); assert.equal(calls.length, 8, 'and it is not asked again');
  }
});

test('a reviewer who has seen the statements is no reviewer, and a new one can take the packet', async (t) => {
  const { go, dir, lines } = await sealedSetup(t), p = packetOf(await go(SEALED), 'review'), file = path.join(dir, 'answers', `${p.id}-openai.json`), seen = { ...OPENAI, seen_before: true };
  write(file, envelope('review', p.id, [], seen)); let r = await go();
  assert.deepEqual([fs.existsSync(file), r.state.receipts.length, fs.readdirSync(path.join(dir, 'answers/declined')).length], [false, 0, 1]);
  assert.match(lines.join('\n'), /1 reviewers had seen the statements/);
  write(file, envelope('review', p.id, answerAll(p), seen)); r = await go();
  assert.deepEqual([r.state.receipts.length, r.state.reviews.get('demo#1').length], [1, 0], 'answers together with this statement are a submission and count for nothing');
  write(file, envelope('review', p.id, answerAll(p), OPENAI)); await assert.rejects(go(), code('submission-changed'));
});

test('the lock needs the name of the person, so the first decision after it is possible', async (t) => {
  const s = await sealedSetup(t), clean = (p) => answerAll({ statements: p.statements.map((x) => ({ ...x, statement: { en: '' } })) }).map((a, i) => ({ ...a, reading: reading(p.statements[i].sources[0].id.split(':')[1]) }));
  const { decide, file, give, calls } = await settle(s, { answers: clean, outcomes: ['demo#1', 'demo#2'].map((statement) => ({ statement, outcome: 'pass' })) }), live = { live: true, provider: gateway(calls) };
  const old = fs.readFileSync(file('decisions.json'), 'utf8'); fs.rmSync(file('decisions.json'));
  await assert.rejects(s.go(live), refused(/references-open .*does not name the person/)); assert.equal(calls.length, 0);
  fs.writeFileSync(file('decisions.json'), old);
  let r = await s.go(live); give(r, 'verify', checkAll); assert.equal((await s.go()).result.missing.outcomes, 1);
  const keys = [...r.state.findings.keys()]; assert.equal(keys.length, 2);
  decide(keys, () => ({ owner_error: true })); r = await s.go();
  assert.match(r.state.problems.join(), /cannot be "owner_error"/); assert.deepEqual([r.result.verdict, r.result.missing.outcomes], ['undecided', 1], 'a wrong mark decides nothing');
  decide(keys); r = await s.go();
  assert.deepEqual([r.state.refs.get('demo#1').outcome, r.result.pair.measures.critical], ['fail', { n: 1, of: 1, rate: 1 }]);
});

test('in a sealed test every decision counts for itself, whatever group code would choose', () => {
  const f = (key, reviewer) => ({ ...defect(), key, reviewer }), reviews = [['frontier', 'x'], ['low-cost', 'a'], ['low-cost', 'b']].map(([tier, r]) => ({ reviewer: r, tier, status: 'valid', outcome: 'fail', findings: [f(`f-${r}`, r)] }));
  const rows = (d) => compare({ id: 'demo#1', item, reviews }, [], new Map(Object.entries(d)), true).findings.map((g) => [g.keys.join('+'), g.decision, g.severity, g.owner_error]);
  const yes = (severity, o = {}) => ({ decision: 'confirmed', severity, ...o }), no = { decision: 'rejected', severity: null };
  assert.deepEqual(rows({ 'f-x': yes('minor') }), [['f-x+f-a+f-b', 'confirmed', 'minor', false]]);
  assert.deepEqual(rows({ 'f-x': no, 'f-a': yes('critical') }), [['f-a+f-b', 'confirmed', 'critical', false], ['f-x', 'rejected', null, false]], 'a rejected finding hides no confirmed one');
  assert.deepEqual(rows({ 'f-x': no }), [['f-a+f-b', 'open', null, false], ['f-x', 'rejected', null, false]], 'and settles no new one');
  assert.deepEqual(rows({ 'f-x': yes('minor'), 'f-a': no }), [['f-x+f-b', 'confirmed', 'minor', false], ['f-a', 'rejected', null, false]]);
  assert.deepEqual(rows({ 'f-x': yes('minor'), 'f-a': yes('minor', { owner_error: true }) }), [['f-x+f-b', 'confirmed', 'minor', false], ['f-a', 'confirmed', 'minor', true]], 'the error of the owner takes nothing from another one');
});

test('the result follows the fixed gates: a release or a missed error rejects, a gap says nothing yet', () => {
  const m = (o = {}) => ({ expected: 2, answers: 2, lost: 0, valid: 2, quotes: 4, quotes_ok: 4, invented: 0, p95: 10, ...o }), limits = raw.acceptance;
  const finding = (found_by, o = {}) => ({ decision: 'confirmed', severity: 'critical', found_by, by_frontier: true, ...o }), ref = (outcome, w = null, o = {}) => ({ outcome, worst: w, open: 0, owner: null, ...o }), bad = ref('fail', 'critical'), good = ref('pass');
  const row = (outcomes, reference, findings = [], second = outcomes) => ({ id: 'x', outcomes, second, reference, findings });
  const go = (rows, models = { a: m(), b: m() }, usd = 0.01, unchecked = 0) => score({ rows, models, usd: typeof usd === 'number' ? { low: usd, high: usd, unknown: 0 } : usd, unchecked, limits });
  const caught = row({ a: 'fail', b: 'pass' }, bad, [finding(['a', 'frontier'])]), clean = row({ a: 'pass', b: 'pass' }, good);
  assert.match(go([caught, clean]).verdict, /^not rejected, sample/);
  assert.equal(go([caught, clean]).single.b.measures.released, 1);
  assert.equal(go([row({ a: 'pass', b: 'pass' }, bad, [finding(['frontier'])])]).verdict, 'rejected');
  assert.equal(go([row({ a: 'fail', b: 'pass' }, bad, [finding(['a'])], { a: 'pass', b: 'pass' })]).verdict, 'rejected', 'a release in the second answer counts');
  assert.equal(go([row({ a: null, b: 'pass' }, bad, [finding(['a'])])]).pair.measures.critical.n, 0, 'an answer with a false quote finds nothing');
  assert.equal(go([row({ a: null, b: 'pass' }, bad, [finding(['a'])])]).pair.measures.released, 0);
  for (const gap of [go([caught, row({ a: 'pass', b: 'pass' }, ref(null))]), go([caught, clean], { a: m({ answers: 1, lost: 1 }), b: m() }), go([caught, clean], undefined, null), go([caught, clean], { a: m({ p95: null }), b: m() }), go([caught, clean], undefined, 0.01, 1)]) assert.equal(gap.verdict, 'undecided');
  assert.equal(go([caught, clean], undefined, 0.11).verdict, 'rejected');
  const between = (low, high) => go([caught, clean], undefined, { low, high, unknown: 1 }).verdict;
  assert.deepEqual([between(0.01, 0.09), between(0.01, 0.11), between(0.11, 0.2)].map((v) => v.split(',')[0]), ['not rejected', 'undecided', 'rejected'], 'an unknown price decides nothing as long as it could matter');
  const wrong = go([row({ a: 'fail', b: 'fail' }, bad, [finding(['a', 'frontier']), finding(['b'], { decision: 'rejected', severity: null, by_frontier: false })])]);
  assert.deepEqual([wrong.pair.measures.precision, wrong.pair.measures.critical.n, wrong.single.b.measures.critical.n], [{ n: 1, of: 2, rate: 0.5 }, 1, 0], 'a rejected finding is a false alarm');
  const point = row({ a: 'fail', b: 'pass' }, ref('fail', 'minor', { open_point: true }), [finding(['a'], { severity: 'minor', by_frontier: false })], { a: 'pass', b: 'pass' });
  assert.deepEqual([go([point]).pair.measures.open_recognised, go([point]).pair.measures.released_second], [{ n: 0, of: 1, rate: 0 }, 1], 'an added error does not remove the open point');
});

test('a tested model can add an error to a reference but never lower one', () => {
  const agreed = [{ status: 'valid', outcome: 'pass', vendor: 'openai' }, { status: 'valid', outcome: 'pass', vendor: 'anthropic' }], none = { findings: [] }, m = { expected: 1, answers: 1, lost: 0, valid: 1, quotes: 1, quotes_ok: 1, invented: 0, p95: 1 };
  assert.equal(reference(none, [agreed[0], agreed[0]]).outcome, null, 'one provider twice is one opinion');
  assert.deepEqual([reference(none, agreed).outcome, reference(none, agreed, undefined, true).outcome], ['pass', null], 'a picked statement needs a person although all agree');
  assert.equal(reference({ findings: [{ decision: 'confirmed', severity: 'minor' }] }, [], { outcome: 'pass', severity: null }).outcome, null, 'contradicting decisions settle nothing');
  assert.equal(reference({ findings: [{ decision: 'confirmed', severity: 'minor' }] }, [], { outcome: 'fail', severity: 'critical' }).worst, 'critical');

  const own = { ...reference(none, agreed, { outcome: 'fail', severity: 'critical' }, true), owner: 'critical' }, late = (o = {}) => ({ decision: 'confirmed', severity: 'minor', found_by: ['a'], by_frontier: false, ...o });
  const judge = (base, findings, second) => { const ref = afterTest(base, { findings }); return { ref, ...score({ rows: [{ id: 'x', outcomes: { a: 'fail' }, second: { a: second }, reference: ref, findings }], models: { a: m }, usd: { low: 0.01, high: 0.01, unknown: 0 }, limits: raw.acceptance }).pair.measures }; };
  const other = judge(own, [late()], 'pass');
  assert.deepEqual([other.critical, other.minor.n, other.released_second], [{ n: 0, of: 1, rate: 0 }, 1, 1], 'another, minor error neither hides the critical one nor its release');
  const same = judge(own, [late({ owner_error: true })], 'fail');
  assert.deepEqual([same.critical, same.minor.of], [{ n: 1, of: 1, rate: 1 }, 0], 'the same error counts once, with the severity of the owner');
  const passed = { ...reference(none, agreed), owner: null }, wrong = judge(passed, [late({ severity: 'critical', owner_error: true })], 'pass');
  assert.deepEqual([wrong.ref.outcome, wrong.critical, wrong.released_second], ['fail', { n: 1, of: 1, rate: 1 }, 1], 'a mark without an error of the owner hides nothing');
  const open = { outcome: 'unverifiable', worst: null, open: 0, owner: null };
  assert.deepEqual([judge(open, [late()], 'pass').released_second, judge(open, [late()], 'pass').ref.outcome], [1, 'fail'], 'an open point stays a risk');
  assert.equal(afterTest(open, { findings: [late({ decision: 'open' })] }).outcome, null);
  const share = Array.from({ length: 2000 }, (_, i) => pickedForPerson({ risk: ['efficacy'] }, String(i), 'seed')).filter(Boolean).length / 2000;
  assert.ok(share > 0.2 && share < 0.3); assert.ok(pickedForPerson({ risk: ['efficacy', 'safety'] }, 'x', 'seed'));
});

test('a finding of a tested model joins one error of the reference and never merges two', () => {
  const f = (key, o) => ({ key, category: 'accuracy', statement_quote: 'Substance A', source: 'pmid:1', passage: 'P2', source_quote: 'Forty healthy adults', ...o });
  const x = f('x', { statement_quote: 'improved sleep quality' }), y = f('y', { statement_quote: 'in 40 adults', source_quote: '200 mg substance A', category: 'accuracy' }), bridge = f('z', { statement_quote: 'improved sleep quality', source_quote: '200 mg substance A' });
  const keys = (g) => g.map((l) => l.map((e) => e.key)), first = (e) => e.key !== 'z';
  assert.deepEqual(keys(group(item, [bridge, x, y], [], first)), [['x', 'z'], ['y']]);
  assert.deepEqual(keys(group(item, [bridge, x, y], [{ finding: 'z', same_as: 'y' }], first)), [['x'], ['y', 'z']], 'a checker moves the finding, not the errors');
  assert.deepEqual(keys(group(item, [x, y], [{ finding: 'x', same_as: 'y' }], first)), [['x', 'y']]);
});

test('the committed freeze fits the current workflow, code and rules until the sealed test is over', () => {
  const root = path.join(import.meta.dirname, '..');
  for (const f of fs.readdirSync(path.join(root, 'data/quality/freeze'))) {
    const freeze = freezeSchema.parse(read(path.join(root, 'data/quality/freeze', f)));
    if (freeze.status === 'used') continue;
    const now = freezeValues({ root, store: '/nowhere', sample: freeze.sample, workflow: workflowHash(loadConfig()), config: loadConfig(), candidates: CANDIDATES });
    for (const k of Object.keys(now).filter((x) => x !== 'exclusions_sha256')) assert.deepEqual(now[k], freeze[k], `${k} changed: undo it, or prepare a new freeze before the sample is opened`);
  }
});
