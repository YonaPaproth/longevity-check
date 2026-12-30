// Offline tests for the review of published statements by several reviewers (#44). No test opens a network connection.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { auditSignals, checkAdjudication, measure, needsPerson, packets, prepare, proposeReferences, queue, sealed, topics, worklist } from '../scripts/qa/claims.mjs';
import { caseHash, reference as referenceSchema } from '../scripts/qa/benchmark/cases.mjs';
import { loadConfig } from '../scripts/qa/benchmark/config.mjs';

const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const STUDY = { pmid: 7, authors: 'Meyer A et al.', year: 2020, title: 'Trial of substance A' };
const document = async (id) => ({ id, title: 'Trial of substance A', access: 'abstract', license: 'test', passages: [{ id: 'P1', text: 'Trial of substance A. Meyer. 2020.' }, { id: 'P2', text: 'The primary endpoint did not differ from placebo.' }] });
const ITEM = { id: 'demo#1', de: 'Substanz A verbesserte den Endpunkt. Geprüft am Abstract.', en: 'Substance A improved the endpoint (abstract only).', study: STUDY };
const made = (items = [ITEM]) => prepare(items, { document, split: 'development', name: 'demo', day: '2026-01-01', origin: 'test' });
const finding = (o = {}) => ({ id: 'null-result', code: 'EVD-2', category: 'accuracy', severity: 'critical', spans: ['improved the endpoint'], rationale: 'The result was null.', evidence: { source: 'pmid:7', passage: 'P2', quote: 'primary endpoint did not differ from placebo' }, ...o });
const checked = (o = {}) => ({ version: 1, checked_by: 'test', checked_at: '2026-01-01T00:00:00Z', approved_by: null, claims: [{ id: 'demo#1', why: 'disagreement', supplied: 'fail', publication: 'fail', read: 'abstract', uncertainty: 'low', open: [], findings: [finding()], correction: { de: 'Kein Unterschied.', en: 'No difference.' }, question: null, ...o }] });

test('both case sets carry the same statement without review notes, and only one carries the publication', async () => {
  const { fixed: [a], search: [b] } = await made();
  assert.deepEqual(a.item.statement, b.item.statement);
  assert.doesNotMatch(JSON.stringify(a.item.statement), /Geprüft|abstract only/);
  assert.match(a.item.statement.en, /\[Source shown: Meyer A et al\. \(2020\)/);
  assert.equal(a.item.sources[0].id, 'pmid:7');
  assert.deepEqual(b.item.sources.map((s) => [s.id, s.access]), [['page:citation', 'metadata-only']]);
  assert.doesNotMatch(JSON.stringify(b.item), /pmid:7|did not differ/, 'the search track must not reveal the linked study');
  assert.deepEqual(topics('200 mg senkte das Risiko'), ['efficacy', 'dose', 'safety']);
});

test('a held-out draw respects every exclusion and takes each publication once', () => {
  const all = new Map([['a#1', 1], ['a#2', 1], ['b#1', 2], ['c#1', 3], ['d#1', 4], ['e#1', null]].map(([id, pmid]) => [id, { study: { pmid } }]));
  const { ids } = sealed(all, { salt: 's', size: 2, excludeDossiers: ['b'], excludePmids: [3] });
  assert.equal(new Set(ids.map((id) => all.get(id).study.pmid)).size, 2);
  assert.ok(ids.every((id) => /^[ad]#/.test(id)));
  assert.throws(() => sealed(all, { salt: 's', size: 5 }), code('sample'));
});

test('an adjudication needs a quote that is in the source, and can never carry an approval', async () => {
  const cases = (await made()).fixed.map((x) => x.item);
  assert.equal(checkAdjudication(checked(), cases).claims.length, 1);
  assert.throws(() => checkAdjudication(checked({ findings: [finding({ evidence: { source: 'pmid:7', passage: 'P2', quote: 'was much better than placebo' } })] }), cases), code('adjudication'));
  assert.throws(() => checkAdjudication(checked({ findings: [finding({ spans: ['words we never wrote'] })] }), cases), code('adjudication'));
  assert.throws(() => checkAdjudication(checked({ findings: [] }), cases), code('adjudication'));
  assert.throws(() => checkAdjudication(checked({ publication: 'pass' }), cases), code('adjudication'));
  assert.throws(() => checkAdjudication(checked({ findings: [finding({ evidence: { source: 'pmid:7', passage: null, quote: 'from the full text' } })] }), cases), code('adjudication'));
  assert.throws(() => checkAdjudication({ ...checked(), approved_by: 'Somebody' }, cases));
});

test('what only the full text shows is not held against a reviewer who had the abstract', async () => {
  const cases = (await made()).fixed.map((x) => x.item);
  const a = checkAdjudication(checked({ supplied: 'pass', findings: [finding({ beyond_supplied: true, evidence: { source: 'pmid:7', passage: null, quote: 'seen in the full text', url: 'https://example.org/7' } })] }), cases);
  const [{ ref }] = proposeReferences(cases, a, { referenceSchema, caseHash });
  assert.equal(ref.outcome, 'pass');
  assert.deepEqual(ref.findings, []);
  assert.throws(() => proposeReferences(cases, { ...a, claims: [] }, { referenceSchema, caseHash }), code('adjudication'));
});

test('agreement is sampled, disagreement and every reported defect are always checked', () => {
  const ids = Array.from({ length: 10 }, (_, i) => `x#${i}`);
  const rows = worklist(new Map([...ids.map((id) => [id, { a: 'pass', b: 'pass' }]), ['y#1', { a: 'pass', b: 'fail' }], ['y#2', { a: 'fail', b: 'fail' }], ['y#3', { a: 'pass', b: null }]]), { seed: 's', share: 0.3 });
  assert.equal(rows.filter((r) => r.why === 'sample-of-agreed' && r.check).length, 3);
  assert.deepEqual(rows.filter((r) => r.id.startsWith('y')).map((r) => [r.why, r.check]), [['disagreement', true], ['agreed-defect', true], ['disagreement', true]]);
});

test('an abstention on a wrong statement is neither found nor approved', () => {
  const truth = new Map([['a', { outcome: 'fail', severity: 'critical' }], ['b', { outcome: 'fail', severity: 'critical' }], ['c', { outcome: 'pass' }], ['d', { outcome: 'pass' }]]);
  const m = measure(truth, new Map([['a', 'unverifiable'], ['b', 'pass'], ['c', 'fail']]));
  assert.deepEqual([m.critical_recall.hit, m.critical_false_approvals.hit, m.abstention.hit, m.invalid.hit, m.precision.hit, m.precision.of], [0, 1, 1, 1, 0, 1]);
});

test('audit signals are tied to the study, lead the queue, and nothing leaves it before qualification', async () => {
  const cases = (await made([ITEM, { ...ITEM, id: 'demo#2', en: 'Substance A clearly improved the endpoint.', study: { ...STUDY, pmid: 8 } }])).fixed.map((x) => x.item);
  const signals = auditSignals({ findings: [{ code: 'A8-source-cites-off-topic-paper', dossier: 'demo', pmid: '8' }, { code: 'A9-x', dossier: 'demo' }, { code: 'A1-x', dossier: 'other', pmid: '7' }] }, [ITEM, { id: 'demo#2', study: { pmid: 8 } }]);
  assert.deepEqual([...signals], [['demo#1', []], ['demo#2', ['A8-source-cites-off-topic-paper']]]);
  const answer = { status: 'valid', review: { outcome: 'pass', findings: [], unverifiable: [] }, references: [], foreign: [] };
  const reports = new Map([['demo#1', [answer]], ['demo#2', [answer]]]), policy = loadConfig().escalation;
  const rows = queue(cases, reports, signals, policy);
  assert.deepEqual(rows.map((r) => [r.id, r.step, r.route]), [['demo#2', 'wrong-publication-signal', 'frontier'], ['demo#1', 'no-finding', 'frontier']]);
  const open = queue(cases, reports, signals, { qualified: true, high_risk: [], sample_rate: 0 });
  assert.deepEqual(open.map((r) => r.route), ['frontier', 'screened'], 'a signal keeps its frontier review even then');
});

test('a packet states finding, place, proposal and one question; clear statements get none', async () => {
  const cases = (await made()).fixed.map((x) => x.item), a = checkAdjudication(checked(), cases);
  const [text] = packets(cases, a);
  for (const part of ['pubmed.ncbi.nlm.nih.gov/7/', 'Source P2', 'Proposed English', 'Your decision']) assert.ok(text.includes(part), part);
  assert.equal(needsPerson({ question: null, uncertainty: 'low', publication: 'pass', findings: [] }), false);
});

test('the published commitment shows hashes only', () => {
  const dir = path.join(import.meta.dirname, '../data/quality/heldout');
  for (const f of fs.readdirSync(dir)) {
    const c = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    for (const k of ['draw_sha256', 'fixed_manifest_sha256', 'search_manifest_sha256']) assert.match(c[k], /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(c).filter((k) => /salt|ids|dossier|pmid/.test(k)), []);
  }
});
