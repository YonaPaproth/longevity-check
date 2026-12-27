import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EvidenceStore } from '../scripts/qa/evidence.mjs';
import { repository } from '../scripts/qa/git.mjs';
import { Ledger, publicSummary } from '../scripts/qa/ledger.mjs';
import { buildPacket, fileKind, parseSource, sidecarTemplate, verifyPacket, writePacket } from '../scripts/qa/packet.mjs';
import { loadPolicy } from '../scripts/qa/policy.mjs';
import rawPolicy from '../scripts/qa/policy.json' with { type: 'json' };
import { regressionMarkdown, regressionReport } from '../scripts/qa/regression.mjs';
import { checkSidecar } from '../scripts/qa/sidecar.mjs';

// A small synthetic repository: main, then one pull request with four heads. No real study or review data.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-orchestration-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const origin = path.join(tmp, 'origin');
const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: origin, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
const YAML = 'data/sources/ingredients/example.yaml';
const dossier = ({ first = 'Trial in adults', second = 'Mouse study', safety = 'safe' } = {}) => `---
id: example
meta:
  evidenceLevel: "3"
  safety_rating: ${safety}
key_studies:
  - ref: pmid-1
    finding: { de: "${first} DE", en: "${first}" }
  - ref: pmid-2
    finding: { de: "${second} DE", en: "${second}" }
locales:
  de: { summary: a, evidenceSummary: b, body: c }
  en: { summary: a, evidenceSummary: b, body: c }
relations: []
`;
function commit(files, message) {
  for (const [file, content] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(origin, file)), { recursive: true });
    fs.writeFileSync(path.join(origin, file), content);
  }
  git('add', '-A');
  git('commit', '-q', '-m', message);
  return git('rev-parse', 'HEAD');
}
fs.mkdirSync(origin);
git('init', '-q', '-b', 'main');
const base = commit({
  '.gitignore': 'reports/\n',
  [YAML]: dossier(),
  'data/sources/studies/pmid-1.yaml': '---\npmid: "1"\ntitle: One\n',
  'data/sources/studies/pmid-2.yaml': '---\npmid: "2"\ntitle: Two\n',
  'src/content/ingredients/example.mdx': 'old',
  'data/index.json': '{}',
}, 'base');
git('checkout', '-q', '-b', 'pr');
const head1 = commit({ [YAML]: dossier({ first: 'Trial in 20 adults' }), 'src/content/ingredients/example.mdx': 'generated 1', 'data/index.json': '{"n":1}' }, 'one');
const head2 = commit({ [YAML]: dossier({ first: 'Trial in 21 adults' }), 'src/content/ingredients/example.mdx': 'generated 2' }, 'two');
const head3 = commit({ [YAML]: dossier({ first: 'Trial in 22 adults' }) }, 'three');
const head4 = commit({ [YAML]: dossier({ first: 'Trial in 23 adults' }) }, 'four');
const indexOnly = (() => { git('checkout', '-q', '-b', 'side', head1); return commit({ 'data/index.json': '{"n":2}' }, 'index only'); })();
git('update-ref', 'refs/pull/7/head', head1);

const repo = repository(origin);
const policy = loadPolicy();
const owner = policy.owner;
const STUDY = 'example:study:pmid-1';
const reserve = { input: 1000, cached: 1000, output: 100, cents: 10, seconds: 60 };
const finding = {
  id: 'sample-size', category: 'accuracy', severity: 'major', claim: STUDY, file: YAML, line: 7, source: 'pmid:1', locator: 'abstract',
  provenance: 'synthetic', access: 'abstract', rationale: 'PRIVATE-RATIONALE', correction: 'restate', disposition: 'open',
};
const review = (packet, over = {}) => JSON.stringify({
  ...sidecarTemplate(packet), reviewer: 'Codex', model: 'mock', modelVersion: '1', outcome: 'pass',
  evidence: packet.claims.map((c) => ({ claim: c.id, source: 'pmid:1', provenance: 'synthetic', locator: 'abstract', access: 'abstract' })), ...over,
});
let stores = 0;
const newLedger = (p = policy, options = {}) => new Ledger(path.join(tmp, `store-${++stores}`), p, { repo, ...options });
const build = (ledger, head, { pr = 7, p = policy, evidence } = {}) => buildPacket({ repo, policy: p, issue: 44, pr, base, head, round: ledger.nextRound(pr), previous: ledger.previous(pr), evidence });
/** Registers and starts a review of `head`, then records `over` as its result. */
function round(ledger, head, over, pr = 7) {
  const built = build(ledger, head, { pr });
  ledger.register(built);
  ledger.start({ pr, packetId: built.packet.packet_id, mode: 'dry-run', reserve, currentHead: head });
  return ledger.record({ pr, text: over === null ? null : review(built.packet, over), currentHead: head });
}
const authorized = (...args) => { const l = newLedger(...args); l.authorize({ actor: owner, issue: 44, pr: 7 }); return l; };
const refused = (code) => (error) => { assert.equal(error.code, code, error.message); return true; };
const fail = { outcome: 'fail', findings: [finding] };
const resolved = { ...finding, disposition: 'resolved' };

test('packet: pinned, compact, reproducible, without generated files', () => {
  const ledger = authorized();
  const a = build(ledger, head1);
  assert.deepEqual(a, build(ledger, head1));
  assert.equal(a.packet.head, head1);
  assert.deepEqual(a.packet.files.source.map((f) => f.file), [YAML]);
  assert.deepEqual(a.packet.files.derived.map((f) => f.file), ['data/index.json', 'src/content/ingredients/example.mdx']);
  assert.ok(!a.diffs['changes.diff'].includes('generated 1'));
  assert.deepEqual(a.packet.claims.map((c) => c.id), [STUDY, 'example:study:pmid-2']);
  assert.equal(a.packet.claims[0].line, 7);
  assert.equal(a.packet.claims[1].statement_at_base, 'unchanged');
  assert.notEqual(a.packet.packet_id, build(ledger, head2).packet.packet_id);
  assert.throws(() => buildPacket({ repo, policy, issue: 44, pr: 7, base, head: 'main' }));
});

test('packet: files that drift from their generator and orphans stay in the diff', () => {
  assert.equal(fileKind('src/content/en/products/x.mdx', () => true), 'derived');
  assert.equal(fileKind('src/content/en/products/x.mdx', () => false), 'source');
  assert.equal(fileKind('src/content/en/products/x.mdx', () => true, new Set(['src/content/en/products/x.mdx'])), 'source');
  assert.equal(fileKind('data/validation/kg-baseline.json', () => true), 'guarded');
  assert.equal(fileKind('data/validation/claim-exceptions.json', () => true), 'source');
});

test('packet: executable front matter from a pull request is refused', () => {
  globalThis.pwned = false;
  assert.throws(() => parseSource('---js\n{ x: (globalThis.pwned = true) }\n---\n'));
  assert.equal(globalThis.pwned, false);
  delete globalThis.pwned;
});

test('packet: a written packet is never overwritten and tampering is visible', () => {
  const out = path.join(tmp, 'packet');
  const built = build(authorized(), head1);
  writePacket(out, built, { textCopies: true });
  assert.deepEqual(verifyPacket(out), []);
  assert.ok(fs.existsSync(path.join(out, 'review-packet.json.txt')));
  assert.throws(() => writePacket(out, built), /not empty/);
  fs.appendFileSync(path.join(out, 'changes.diff'), 'x');
  fs.writeFileSync(path.join(out, 'extra'), '');
  assert.deepEqual(verifyPacket(out), ['changes.diff', 'extra']);
});

test('sidecar: only a complete, current, independent review is valid', () => {
  const { packet } = build(authorized(), head1);
  const expected = { base, head: head1, author: 'claude', required: packet.claims.map((c) => c.id) };
  const status = (text, options) => checkSidecar(text, expected, { repo, ...options }).status;
  assert.equal(status(review(packet)), 'valid');
  assert.equal(status(null), 'missing');
  assert.equal(status('{'), 'malformed');
  assert.equal(status(JSON.stringify(sidecarTemplate(packet))), 'malformed');
  assert.equal(status(review(packet, { human_approval: { status: 'approved' } })), 'malformed');
  assert.equal(status(review(packet, { head: head2 })), 'stale');
  assert.equal(status(review(packet, { base: head2 })), 'stale');
  assert.equal(status(review(packet), { currentHead: head2 }), 'stale');
  assert.equal(status(review(packet, { reviewer: 'Claude-2' })), 'rejected');
  assert.equal(status(review(packet, { outcome: 'fail', findings: [{ ...finding, line: 999 }] })), 'rejected');
  assert.equal(status(review(packet, { outcome: 'fail', findings: [{ ...finding, file: 'nope' }] })), 'rejected');
  assert.equal(status(review(packet, { findings: [resolved] })), 'rejected');
});

test('sidecar: results are only ever lowered', () => {
  const { packet } = build(authorized(), head1);
  const expected = { base, head: head1, author: 'claude', required: packet.claims.map((c) => c.id) };
  const outcome = (over) => checkSidecar(review(packet, over), expected).outcome;
  const evidence = JSON.parse(review(packet)).evidence;
  assert.equal(outcome({ evidence: evidence.slice(1) }), 'unverifiable');
  assert.equal(outcome({ evidence: [{ ...evidence[0], access: 'metadata-only' }, evidence[1]] }), 'unverifiable');
  assert.equal(outcome({ outcome: 'unverifiable', findings: [finding] }), 'fail');
  assert.equal(outcome({ outcome: 'unverifiable', findings: [{ ...finding, severity: 'minor' }] }), 'unverifiable');
  assert.equal(outcome({ outcome: 'unverifiable', findings: [{ ...finding, access: 'unavailable' }] }), 'unverifiable');
  assert.equal(outcome({ outcome: 'skipped' }), 'skipped');
});

test('states: pass, fail and unverifiable stay apart, and none of them is an acceptance', () => {
  for (const [over, state] of [[{}, 'independent-pass'], [fail, 'independent-fail'], [{ outcome: 'unverifiable' }, 'independent-unverifiable'], [{ outcome: 'skipped' }, 'independent-skipped']]) {
    const ledger = authorized();
    round(ledger, head1, over);
    const view = ledger.view(7, { currentHead: head1 });
    assert.equal(view.state, state);
    assert.equal(view.human, null);
    assert.equal(view.simulated, true);
  }
});

test('missing report: the run fails closed and is charged in full', () => {
  const ledger = authorized();
  assert.equal(round(ledger, head1, null).status, 'missing');
  const view = ledger.view(7);
  assert.equal(view.state, 'review-failed');
  assert.equal(view.independent, null);
  assert.deepEqual(view.budget.spent, reserve);
  assert.equal(view.budget.estimated, true);
});

test('stale: a new commit invalidates packet, review and acceptance', () => {
  const ledger = authorized();
  const built = build(ledger, head1);
  ledger.register(built);
  const request = { pr: 7, packetId: built.packet.packet_id, mode: 'dry-run', reserve };
  assert.throws(() => ledger.start({ ...request, currentHead: head2 }), refused('stale'));
  ledger.start({ ...request, currentHead: head1 });
  const late = ledger.record({ pr: 7, text: review(built.packet), currentHead: head2 });
  assert.equal(late.status, 'stale');
  assert.ok(ledger.report(ledger.view(7).failure.report), 'the stale review is kept for a person to read');

  const second = authorized();
  round(second, head1, {});
  second.decide({ actor: owner, pr: 7, decision: 'accept', head: head1, currentHead: head1, reference: 'https://example.invalid/1' });
  assert.equal(second.view(7, { currentHead: head1 }).state, 'human-accepted');
  const moved = second.view(7, { currentHead: head2 });
  assert.equal(moved.state, 'stale');
  assert.equal(moved.independent.stale, true);
  assert.equal(moved.human.stale, true);
  assert.throws(() => second.decide({ actor: owner, pr: 7, decision: 'accept', head: head1, currentHead: head2, reference: 'https://example.invalid/1' }), refused('stale'));
});

test('unauthorized: only the owner authorizes and accepts, with a link and named findings', () => {
  assert.throws(() => newLedger().authorize({ actor: 'claude', issue: 44, pr: 7 }), refused('unauthorized'));
  assert.throws(() => newLedger().nextRound(7), refused('unauthorized'));
  assert.throws(() => newLedger(loadPolicy({ ...rawPolicy, enabled: false })).authorize({ actor: owner, issue: 44, pr: 7 }), refused('disabled'));
  const ledger = authorized();
  round(ledger, head1, fail);
  const before = fs.readFileSync(ledger.file, 'utf8');
  const accept = { actor: owner, pr: 7, decision: 'accept', head: head1, currentHead: head1, reference: 'https://example.invalid/1', findings: ['sample-size'] };
  for (const actor of ['claude', 'Codex', 'github-actions[bot]', '']) assert.throws(() => ledger.decide({ ...accept, actor }), refused('unauthorized'));
  assert.throws(() => ledger.decide({ ...accept, reference: undefined }), refused('rejected'));
  assert.throws(() => ledger.decide({ ...accept, findings: [] }), refused('open-findings'));
  assert.equal(fs.readFileSync(ledger.file, 'utf8'), before, 'refused requests write nothing');
  ledger.decide(accept);
  const view = ledger.view(7, { currentHead: head1 });
  assert.equal(view.state, 'human-accepted');
  assert.equal(view.independent.outcome, 'fail', 'acceptance does not turn a fail into a pass');
  assert.equal(view.human.independent_outcome_then, 'fail');
});

test('duplicate: one review per packet, one result per review, two reviews at a time', () => {
  const ledger = authorized();
  const built = build(ledger, head1);
  assert.equal(ledger.register(built), 'registered');
  assert.equal(ledger.register(built), 'unchanged');
  const request = { pr: 7, packetId: built.packet.packet_id, mode: 'dry-run', reserve, currentHead: head1 };
  ledger.start(request);
  assert.throws(() => ledger.start(request), refused('duplicate'));
  assert.throws(() => ledger.start({ ...request, retry: true }), refused('duplicate'));
  const start = (pr) => {
    ledger.authorize({ actor: owner, issue: 44, pr });
    const other = build(ledger, head1, { pr });
    ledger.register(other);
    return ledger.start({ ...request, pr, packetId: other.packet.packet_id });
  };
  start(8);
  assert.throws(() => start(9), refused('busy'));
  ledger.record({ pr: 7, text: review(built.packet), currentHead: head1 });
  assert.throws(() => ledger.record({ pr: 7, text: review(built.packet), currentHead: head1 }), refused('duplicate'));
  assert.throws(() => ledger.start(request), refused('duplicate'));
  ledger.fail({ pr: 8, reason: 'timeout' });
  const packetId = ledger.view(8).packet.id;
  assert.throws(() => ledger.start({ ...request, pr: 8, packetId }), refused('duplicate'));
  assert.equal(ledger.start({ ...request, pr: 8, packetId, retry: true }), '8-2');
});

test('duplicate: a held lock and an edited ledger stop everything', () => {
  const ledger = authorized();
  const lock = path.join(ledger.dir, 'ledger.lock');
  fs.writeFileSync(lock, '');
  assert.throws(() => ledger.authorize({ actor: owner, issue: 44, pr: 8 }), refused('locked'));
  fs.unlinkSync(lock);
  ledger.authorize({ actor: owner, issue: 44, pr: 8 });
  fs.writeFileSync(ledger.file, fs.readFileSync(ledger.file, 'utf8').replace('"issue":44', '"issue":45'));
  assert.throws(() => ledger.view(8), /was edited/);
});

test('budget: reserved before a run, cumulative per PR and per issue, paid mode locked', () => {
  const limits = { input: 2500, cached: 9000, output: 900, cents: 90, seconds: 900 };
  const p = loadPolicy({ ...rawPolicy, budget: { ...rawPolicy.budget, per_pr: limits, per_issue: { ...limits, input: 3500 } } });
  const ledger = authorized(p);
  const built = build(ledger, head1, { p });
  ledger.register(built);
  const request = { pr: 7, packetId: built.packet.packet_id, mode: 'dry-run', reserve, currentHead: head1 };
  assert.throws(() => ledger.start({ ...request, mode: 'api' }), refused('budget-not-approved'));
  assert.throws(() => ledger.start({ ...request, reserve: { input: 1 } }), refused('rejected'));
  assert.throws(() => ledger.start({ ...request, reserve: { ...reserve, seconds: 901 } }), refused('budget-exhausted'));
  ledger.start(request);
  ledger.fail({ pr: 7, reason: 'timeout' });
  ledger.start({ ...request, retry: true });
  ledger.fail({ pr: 7, reason: 'timeout' });
  assert.throws(() => ledger.start({ ...request, retry: true }), refused('budget-exhausted')); // 3000 > 2500 on the PR
  ledger.authorize({ actor: owner, issue: 44, pr: 8 });
  const other = build(ledger, head1, { pr: 8, p });
  ledger.register(other);
  ledger.start({ ...request, pr: 8, packetId: other.packet.packet_id });
  ledger.fail({ pr: 8, reason: 'timeout', actual: { ...reserve, input: 600 } });
  assert.throws(() => ledger.start({ ...request, pr: 8, packetId: other.packet.packet_id, retry: true }), refused('budget-exhausted')); // 3600 > 3500 on the issue
});

test('budget: going over a reservation stops further runs', () => {
  const ledger = authorized();
  const built = build(ledger, head1);
  ledger.register(built);
  const request = { pr: 7, packetId: built.packet.packet_id, mode: 'manual', reserve, currentHead: head1 };
  ledger.start(request);
  ledger.fail({ pr: 7, reason: 'timeout', actual: { ...reserve, seconds: 61 } });
  assert.equal(ledger.view(7).state, 'budget-exhausted');
  assert.throws(() => ledger.start({ ...request, retry: true }), refused('budget-exhausted'));
});

test('corrections: measured from the commits, at most two, then a person decides', () => {
  const ledger = authorized();
  round(ledger, head1, fail);
  round(ledger, head2, fail);
  assert.equal(ledger.view(7).state, 'independent-fail');
  round(ledger, head3, fail);
  assert.deepEqual(ledger.view(7).corrections, { used: 2, max: 2 });
  assert.equal(ledger.view(7).state, 'escalated');
  const events = ledger.events().length;
  assert.throws(() => ledger.register(build(ledger, head4)), refused('correction-limit'));
  assert.equal(ledger.events().length, events);
  ledger.decide({ actor: owner, pr: 7, decision: 'reject', head: head3, currentHead: head3, reference: 'https://example.invalid/1' });
  assert.equal(ledger.view(7, { currentHead: head3 }).state, 'human-rejected');
  assert.throws(() => loadPolicy({ ...rawPolicy, max_corrections: 3 }));
});

test('corrections: regenerated indexes do not count, reverting the finding\'s file does', () => {
  const ledger = authorized();
  round(ledger, head1, fail);
  ledger.register(build(ledger, indexOnly));
  assert.equal(ledger.view(7).corrections.used, 0);
  git('checkout', '-q', '-b', 'revert', head1);
  const reverted = commit({ [YAML]: dossier(), 'data/sources/studies/pmid-2.yaml': '---\npmid: "2"\ntitle: Two!\n' }, 'revert');
  ledger.register(build(ledger, reverted));
  assert.equal(ledger.view(7).corrections.used, 1);
});

test('second review: prior findings need a disposition, checked claims are carried over', () => {
  const ledger = authorized();
  round(ledger, head1, fail);
  const { packet, diffs } = build(ledger, head2);
  assert.equal(packet.round, 2);
  assert.deepEqual(packet.claims.map((c) => c.id), [STUDY]);
  assert.deepEqual(packet.carried_from_previous_review, ['example:study:pmid-2']);
  assert.deepEqual(packet.prior_findings.map((f) => f.id), ['sample-size']);
  assert.match(diffs['changes-since-review.diff'], /21 adults/);
  assert.equal(round(ledger, head2, {}).status, 'rejected');
  const other = loadPolicy({ ...rawPolicy, acceptance_criteria: ['stricter'] });
  assert.deepEqual(build(ledger, head2, { p: other }).packet.carried_from_previous_review, [], 'a new policy voids earlier checks');

  const good = authorized();
  round(good, head1, fail);
  round(good, head2, { findings: [resolved] });
  assert.equal(good.view(7).state, 'independent-pass');
});

test('a review of the published dossier is the starting point of its correction', () => {
  const ledger = authorized();
  const text = JSON.stringify({ version: 1, base, head: base, reviewer: 'Codex', model: 'mock', modelVersion: '1', outcome: 'fail', evidence: [], findings: [finding] });
  assert.throws(() => Ledger.priorReview(text.replace('Codex', 'Claude'), policy), refused('rejected'));
  assert.throws(() => Ledger.priorReview('{}', policy), refused('rejected'));
  const prior = Ledger.priorReview(text, policy);
  const from = (head) => buildPacket({ repo, policy, issue: 44, pr: 7, base, head, round: 1, previous: prior });
  const built = from(head1);
  assert.deepEqual(built.packet.prior_findings.map((f) => f.id), ['sample-size']);
  assert.deepEqual(built.packet.carried_from_previous_review, []);
  ledger.register(built, prior);
  assert.equal(ledger.view(7).findings.length, 1);
  assert.throws(() => ledger.register(build(ledger, head2)), refused('open-findings'), 'its findings cannot be dropped by a rebuild');
  const send = (over) => {
    ledger.start({ pr: 7, packetId: built.packet.packet_id, mode: 'dry-run', reserve, currentHead: head1, retry: true });
    return ledger.record({ pr: 7, text: review(built.packet, over), currentHead: head1 });
  };
  assert.equal(send({}).status, 'rejected');
  assert.equal(send({ findings: [resolved] }).outcome, 'pass');
  assert.equal(ledger.view(7).corrections.used, 0);
  assert.deepEqual(regressionReport(ledger.history(7), repo).totals, { resolved: 1 });
  assert.throws(() => ledger.register(from(head2), prior), refused('stale'));
});

test('regression report: resolved, still open, new, missing and regressed', () => {
  const at = (head, ...findings) => ({ base, head, outcome: 'fail', findings });
  const f = (id, disposition = 'open', over = {}) => ({ ...finding, id, disposition, ...over });
  const result = regressionReport([
    at(head1, f('fixed'), f('open'), f('lost'), f('back'), f('magic', 'open', { file: 'data/sources/studies/pmid-1.yaml' })),
    at(head2, f('fixed', 'resolved'), f('open'), f('lost'), f('back', 'resolved'), f('magic', 'open', { file: 'data/sources/studies/pmid-1.yaml' })),
    at(head3, f('fixed', 'resolved'), f('open', 'open', { source: 'pmid:2' }), f('back'), f('fresh'), f('magic', 'resolved', { file: 'data/sources/studies/pmid-1.yaml' })),
  ], repo);
  assert.deepEqual(Object.fromEntries(result.rows.map((r) => [r.id, r.status])), { fixed: 'resolved', open: 'still-open', lost: 'missing', back: 'regressed', magic: 'resolved', fresh: 'new' });
  assert.deepEqual(result.needs_attention, ['lost', 'back', 'magic']);
  assert.deepEqual(result.rows.find((r) => r.id === 'open').flags, ['source changed']);
  assert.match(regressionMarkdown(result), /\| back \| major \| open \| resolved \| open \| regressed \|/);
});

test('evidence store: one copy, recheck when old, never reuse retracted or damaged texts', () => {
  const dir = path.join(tmp, 'evidence');
  const file = path.join(tmp, 'PMC1.xml');
  fs.writeFileSync(file, '<article/>');
  const store = (today) => new EvidenceStore(dir, { maxAgeDays: 30, today });
  const meta = { source: 'pmid:1', access: 'full-text', origin: 'https://example.invalid/PMC1', license: 'CC BY', retrieved_at: '2026-01-01', status: 'current', status_checked_at: '2026-01-01' };
  assert.equal(store('2026-01-02').find('pmid:1').verdict, 'miss');
  const { sha256 } = store('2026-01-02').add(file, meta);
  assert.equal(store('2026-01-31').find('pmid:1').verdict, 'reuse');
  assert.equal(store('2026-02-01').find('pmid:1').verdict, 'recheck-status');

  const ledger = authorized();
  const evidence = store('2026-01-02');
  const built = build(ledger, head1, { evidence });
  assert.equal(built.packet.claims[0].source.stored_text.sha256, sha256);
  const out = path.join(tmp, 'with-source');
  writePacket(out, built, { evidence });
  assert.equal(fs.readFileSync(path.join(out, 'sources/pmid-1-PMC1.xml'), 'utf8'), '<article/>');

  store('2026-01-02').add(file, { ...meta, status: 'retracted' });
  assert.equal(fs.readdirSync(path.join(dir, 'objects')).length, 1);
  assert.equal(store('2026-01-02').find('pmid:1').verdict, 'retracted');
  assert.notEqual(build(ledger, head1, { evidence }).claimKeys[STUDY], built.claimKeys[STUDY], 'a retraction voids the earlier check');
  store('2026-01-02').add(file, meta);
  fs.writeFileSync(path.join(dir, 'objects', sha256), 'x');
  assert.equal(store('2026-01-02').find('pmid:1').verdict, 'corrupt');
});

test('public summary holds no finding ids, claims or review text', () => {
  const ledger = authorized();
  round(ledger, head1, fail);
  const text = JSON.stringify(publicSummary(ledger.view(7)));
  for (const secret of ['sample-size', STUDY, 'PRIVATE-RATIONALE', YAML]) assert.ok(!text.includes(secret));
  assert.match(text, /"simulated":true/);
  assert.match(text, /"merge":"human only"/);
});

test('command line: full offline run from a pull request ref', () => {
  const clone = path.join(tmp, 'clone');
  execFileSync('git', ['clone', '-q', '--branch', 'main', origin, clone], { stdio: 'ignore' });
  const cli = fileURLToPath(new URL('../scripts/qa/cli.mjs', import.meta.url));
  const qa = (...args) => { const r = spawnSync(process.execPath, [cli, ...args, '--root', clone], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  assert.equal(qa('nonsense').code, 2);
  assert.equal(JSON.parse(qa('schema').out).additionalProperties, false);
  assert.match(qa('authorize', '--pr', '7', '--issue', '44', '--actor', 'claude').err, /^unauthorized/);
  assert.equal(qa('authorize', '--pr', '7', '--issue', '44', '--actor', owner).code, 0);
  assert.match(qa('packet', '--pr', '7', '--out', 'docs/packet').err, /^not-private/);
  const made = qa('packet', '--pr', '7', '--out', 'reports/packet-1');
  assert.equal(made.code, 0, made.err);
  const { packet_id: id, head, base: found } = JSON.parse(made.out);
  assert.deepEqual([found, head], [base, head1]);
  assert.match(qa('packet', '--pr', '7', '--out', 'reports/packet-1').err, /^exists/);
  assert.equal(qa('start', '--pr', '7', '--packet', id, '--mode', 'dry-run', '--reserve', JSON.stringify(reserve)).code, 0);
  const packet = JSON.parse(fs.readFileSync(path.join(clone, 'reports/packet-1/review-packet.json'), 'utf8'));
  const file = path.join(tmp, 'review.json');
  fs.writeFileSync(file, review(packet, fail));
  assert.equal(qa('record', '--pr', '7', '--review', file).code, 0);
  assert.equal(JSON.parse(qa('status', '--pr', '7').out).state, 'independent-fail');
  assert.match(qa('regression', '--pr', '7').out, /sample-size/);
  git('update-ref', 'refs/pull/7/head', head2);
  assert.equal(JSON.parse(qa('status', '--pr', '7', '--public').out).state, 'stale');
  assert.equal(execFileSync('git', ['status', '--porcelain'], { cwd: clone, encoding: 'utf8' }), '');
});
