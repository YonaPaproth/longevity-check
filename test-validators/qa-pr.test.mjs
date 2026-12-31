import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { loadConfig } from '../scripts/qa/benchmark/config.mjs';
import { repository } from '../scripts/qa/git.mjs';
import { Ledger, publicSummary } from '../scripts/qa/pr/ledger.mjs';
import { buildPacket, fileKind, parseSource, sidecarTemplate, verifyPacket, writePacket } from '../scripts/qa/pr/packet.mjs';
import { regressionMarkdown, regressionReport } from '../scripts/qa/pr/regression.mjs';
import { checkSidecar } from '../scripts/qa/pr/sidecar.mjs';

// A small synthetic repository: main, then one pull request with four heads. No real study or review data.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-pr-'));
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
const { owner } = loadConfig();
const STUDY = 'example:study:pmid-1';
const finding = {
  id: 'sample-size', category: 'accuracy', severity: 'major', claim: STUDY, file: YAML, line: 7, source: 'pmid:1', locator: 'abstract',
  provenance: 'synthetic', access: 'abstract', rationale: 'PRIVATE-RATIONALE', correction: 'restate', disposition: 'open',
};
const review = (packet, over = {}) => JSON.stringify({
  ...sidecarTemplate(packet), reviewer: 'Codex', model: 'mock', modelVersion: '1', outcome: 'pass',
  evidence: packet.claims.map((c) => ({ claim: c.id, source: 'pmid:1', provenance: 'synthetic', locator: 'abstract', access: 'abstract' })), ...over,
});
let stores = 0;
const newLedger = () => new Ledger(path.join(tmp, `store-${++stores}`), { owner, repo });
const build = (ledger, head, { pr = 7, ...rest } = {}) => buildPacket({ repo, issue: 44, pr, base, head, round: ledger.nextRound(pr), previous: ledger.previous(pr), ...rest });
/** Registers a packet for `head` and records `over` as its review. */
function round(ledger, head, over) {
  const built = build(ledger, head);
  ledger.register(built);
  return ledger.record({ pr: 7, text: over === null ? null : review(built.packet, over), currentHead: head });
}
const refused = (code) => (error) => { assert.equal(error.code, code, error.message); return true; };
const fail = { outcome: 'fail', findings: [finding] };
const resolved = { ...finding, disposition: 'resolved' };

test('packet: pinned, compact, reproducible, without generated files', () => {
  const ledger = newLedger();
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
  assert.throws(() => buildPacket({ repo, issue: 44, pr: 7, base, head: 'main' }));
});

test('packet: an untouched statement of a sealed sample stays out, a changed one is counted', () => {
  const built = build(newLedger(), head1, { sealed: new Set(['example|1', 'example|2']) });
  assert.deepEqual(built.packet.claims.map((c) => c.id), [STUDY]);
  assert.deepEqual(built.sealed, { unchanged: 1, changed: 1 });
  assert.ok(!JSON.stringify(built.packet).includes('sealed'));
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
  const built = build(newLedger(), head1);
  writePacket(out, built, { textCopies: true, texts: [{ id: 'pmid:1', access: 'abstract', passages: [{ id: 'P1', text: 'x' }] }] });
  assert.ok(fs.existsSync(path.join(out, 'sources/pmid-1.json')));
  assert.deepEqual(verifyPacket(out), []);
  assert.ok(fs.existsSync(path.join(out, 'review-packet.json.txt')));
  assert.throws(() => writePacket(out, built), /not empty/);
  fs.appendFileSync(path.join(out, 'changes.diff'), 'x');
  fs.writeFileSync(path.join(out, 'extra'), '');
  assert.deepEqual(verifyPacket(out), ['changes.diff', 'extra']);
});

test('sidecar: only a complete, current, independent review is valid', () => {
  const { packet } = build(newLedger(), head1);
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
  for (const reviewer of ['Claude-2', 'Anthropic']) assert.equal(status(review(packet, { reviewer })), 'rejected');
  assert.equal(status(review(packet, { outcome: 'fail', findings: [{ ...finding, line: 999 }] })), 'rejected');
  assert.equal(status(review(packet, { outcome: 'fail', findings: [{ ...finding, file: 'nope' }] })), 'rejected');
  assert.equal(status(review(packet, { findings: [resolved] })), 'rejected');
});

test('sidecar: results are only ever lowered', () => {
  const { packet } = build(newLedger(), head1);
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
    const ledger = newLedger();
    round(ledger, head1, over);
    const view = ledger.view(7, { currentHead: head1 });
    assert.equal(view.state, state);
    assert.equal(view.human, null);
  }
});

test('missing or stale review: kept, not counted, and the packet can be answered again', () => {
  const ledger = newLedger();
  assert.equal(round(ledger, head1, null).status, 'missing');
  assert.equal(ledger.view(7).state, 'review-refused');
  assert.equal(ledger.view(7).independent, null);
  const text = review(build(ledger, head1).packet);
  assert.equal(ledger.record({ pr: 7, text, currentHead: head2 }).status, 'stale');
  assert.ok(ledger.report(ledger.view(7).refused.report), 'the stale review is kept for a person to read');
  assert.equal(ledger.record({ pr: 7, text, currentHead: head1 }).status, 'valid');
  assert.equal(ledger.view(7).state, 'independent-pass');
});

test('stale: a new commit invalidates packet, review and acceptance', () => {
  const ledger = newLedger();
  round(ledger, head1, {});
  const accept = { actor: owner, pr: 7, decision: 'accept', head: head1, reference: 'https://example.invalid/1' };
  ledger.decide({ ...accept, currentHead: head1 });
  assert.equal(ledger.view(7, { currentHead: head1 }).state, 'human-accepted');
  const moved = ledger.view(7, { currentHead: head2 });
  assert.equal(moved.state, 'stale');
  assert.equal(moved.independent.stale, true);
  assert.equal(moved.human.stale, true);
  assert.throws(() => ledger.decide({ ...accept, currentHead: head2 }), refused('stale'));
});

test('unauthorized: only the owner accepts, with a link and named findings', () => {
  const ledger = newLedger();
  assert.throws(() => ledger.record({ pr: 7, text: '{}', currentHead: head1 }), refused('no-packet'));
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

test('duplicate: one valid review per packet; a held lock and an edited ledger stop everything', () => {
  const ledger = newLedger();
  const built = build(ledger, head1);
  assert.equal(ledger.register(built), 'registered');
  assert.equal(ledger.register(built), 'unchanged');
  const result = { pr: 7, text: review(built.packet), currentHead: head1 };
  ledger.record(result);
  assert.throws(() => ledger.record(result), refused('duplicate'));
  const lock = path.join(ledger.dir, 'ledger.lock');
  fs.writeFileSync(lock, '');
  assert.throws(() => ledger.register(build(ledger, head2)), refused('locked'));
  fs.unlinkSync(lock);
  fs.writeFileSync(ledger.file, fs.readFileSync(ledger.file, 'utf8').replace('"issue":44', '"issue":45'));
  assert.throws(() => ledger.view(7), /was edited/);
});

test('corrections: measured from the commits, at most two, then a person decides', () => {
  const ledger = newLedger();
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
});

test('corrections: regenerated indexes do not count, reverting the finding\'s file does', () => {
  const ledger = newLedger();
  round(ledger, head1, fail);
  ledger.register(build(ledger, indexOnly));
  assert.equal(ledger.view(7).corrections.used, 0);
  git('checkout', '-q', '-b', 'revert', head1);
  const reverted = commit({ [YAML]: dossier(), 'data/sources/studies/pmid-2.yaml': '---\npmid: "2"\ntitle: Two!\n' }, 'revert');
  ledger.register(build(ledger, reverted));
  assert.equal(ledger.view(7).corrections.used, 1);
});

test('second review: prior findings need a disposition, checked claims are carried over', () => {
  const ledger = newLedger();
  round(ledger, head1, fail);
  const { packet, diffs } = build(ledger, head2);
  assert.equal(packet.round, 2);
  assert.deepEqual(packet.claims.map((c) => c.id), [STUDY]);
  assert.deepEqual(packet.carried_from_previous_review, ['example:study:pmid-2']);
  assert.deepEqual(packet.prior_findings.map((f) => f.id), ['sample-size']);
  assert.match(diffs['changes-since-review.diff'], /21 adults/);
  assert.equal(round(ledger, head2, {}).status, 'rejected');
  assert.deepEqual(build(ledger, head2, { criteria: ['stricter'] }).packet.carried_from_previous_review, [], 'new criteria void earlier checks');

  const good = newLedger();
  round(good, head1, fail);
  round(good, head2, { findings: [resolved] });
  assert.equal(good.view(7).state, 'independent-pass');
});

test('a review of the published dossier is the starting point of its correction', () => {
  const ledger = newLedger();
  const text = JSON.stringify({ version: 1, base, head: base, reviewer: 'Codex', model: 'mock', modelVersion: '1', outcome: 'fail', evidence: [], findings: [finding] });
  assert.throws(() => Ledger.priorReview(text.replace('Codex', 'Claude')), refused('rejected'));
  assert.throws(() => Ledger.priorReview('{}'), refused('rejected'));
  const prior = Ledger.priorReview(text);
  const from = (head) => build(ledger, head, { round: 1, previous: prior });
  const built = from(head1);
  assert.deepEqual(built.packet.prior_findings.map((f) => f.id), ['sample-size']);
  assert.deepEqual(built.packet.carried_from_previous_review, []);
  ledger.register(built, prior);
  assert.equal(ledger.view(7).findings.length, 1);
  assert.throws(() => ledger.register(build(ledger, head2)), refused('open-findings'), 'its findings cannot be dropped by a rebuild');
  const send = (over) => ledger.record({ pr: 7, text: review(built.packet, over), currentHead: head1 });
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

test('public summary holds no finding ids, claims or review text', () => {
  const ledger = newLedger();
  round(ledger, head1, fail);
  const text = JSON.stringify(publicSummary(ledger.view(7)));
  for (const secret of ['sample-size', STUDY, 'PRIVATE-RATIONALE', YAML]) assert.ok(!text.includes(secret));
  assert.match(text, /"merge":"human only"/);
});

test('command line: full offline run from a pull request ref', () => {
  const clone = path.join(tmp, 'clone');
  execFileSync('git', ['clone', '-q', '--branch', 'main', origin, clone], { stdio: 'ignore' });
  const cli = fileURLToPath(new URL('../scripts/qa/pr/cli.mjs', import.meta.url));
  const qa = (...args) => { const r = spawnSync(process.execPath, [cli, ...args, '--root', clone], { encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  assert.equal(qa('nonsense').code, 2);
  assert.match(qa('packet', '--pr', '7', '--issue', '44', '--out', 'docs/packet').err, /^not-private/);
  const made = qa('packet', '--pr', '7', '--issue', '44', '--out', 'reports/packet-1');
  assert.equal(made.code, 0, made.err);
  const { head, base: found } = JSON.parse(made.out);
  assert.deepEqual([found, head], [base, head1]);
  assert.match(qa('packet', '--pr', '7', '--issue', '44', '--out', 'reports/packet-1').err, /^exists/);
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
