// Random audit of published statements (docs/quality/baseline-audit.md).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import * as a from '../scripts/quality/audit.mjs';

const root = path.resolve(import.meta.dirname, '..');
const p = { version: 1, id: 'x', decided_at: '2027-01-01', requested_by: 'A', seed: 'a'.repeat(40), seed_rule: 'x', frame: 'statements', size: 4, taxonomy: '1.0.0', reviewers: ['A', 'B'], frame_size: 9, frame_sha256: 'b'.repeat(64), sample_sha256: 'c'.repeat(64), limits: ['x'] };
const items = Array.from({ length: 4 }, (_, i) => ({ id: `item#${i}`, ingredient: { de: 'x', en: 'x' }, de: `de ${i}`, en: `en ${i}`, study: { title: 't', authors: 'a', year: 2020, pmid: '1', doi: null, url: null } }));
const ok = { right_publication: 'yes', statement_correct: 'yes', languages_agree: 'yes', severity: 'none', code: null, more_codes: null, problem: null, source_passage: null, read: 'abstract', sure: 'sure', seen_before: 'no', minutes: 5, note: null };
const bad = { ...ok, statement_correct: 'no', severity: 'major', code: 'EVD-1', problem: 'x' }, codes = new Set(['EVD-1']);
const made = a.worksheets(items, p), keys = Object.fromEntries(made.map((m) => [m.sheet.reviewer, m.key]));
const fill = (reviewer, answer) => ({ audit: 'x', reviewer, rows: Object.entries(keys[reviewer]).map(([no, id]) => ({ no: Number(no), ...answer(id) })) });

test('stored plans are valid', () => {
  const dir = path.join(root, 'data/quality/audits');
  for (const f of fs.readdirSync(dir)) assert.equal(`${a.plan.parse(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))).id}.json`, f);
});

test('worksheets hold the same items in their own order and no internal id', () => {
  const [x, y] = made.map((m) => m.sheet);
  assert.deepEqual(x.rows.map((r) => r.de).sort(), y.rows.map((r) => r.de).sort());
  assert.notDeepEqual(x.rows.map((r) => r.de), y.rows.map((r) => r.de));
  assert.ok(!JSON.stringify([x, y]).includes('item#'));
  assert.deepEqual(Object.keys(x.rows[0]), ['no', 'ingredient', 'de', 'en', 'study']);
});

test('changed pages stop the draw', () => assert.throws(() => a.sample(root, p), /differs from the plan/));

test('contradicting or missing answers are refused', () => {
  const line = (change) => a.judgement.safeParse({ no: 1, ...ok, ...change }).success;
  assert.ok(line({}) && line({ statement_correct: 'cannot tell' }) && a.judgement.safeParse({ no: 1, ...bad }).success);
  for (const change of [{ statement_correct: 'no' }, { severity: 'minor' }, { code: 'EVD-1' }, { minutes: 0 }, { read: null }]) assert.ok(!line(change));
  const full = fill('A', () => ok);
  assert.equal(a.complete(full, p, codes).length, 4);
  assert.throws(() => a.complete({ ...full, rows: full.rows.slice(1) }, p, codes), /every line/);
  assert.throws(() => a.complete(fill('A', () => ({ ...bad, code: 'NEW-1' })), p, codes), /unknown defect code/);
  assert.throws(() => a.complete({ ...full, reviewer: 'C' }, p, codes));
});

test('verdicts follow the rubric', () => {
  assert.deepEqual([ok, bad, { ...ok, languages_agree: 'cannot tell' }, { ...bad, languages_agree: 'cannot tell' }].map(a.verdict), ['pass', 'fail', 'unverifiable', 'fail']);
});

test('the comparison joins by item, not by line, and publishes counts only', () => {
  const by = (list) => (id) => (list.includes(id) ? bad : ok);
  const r = a.compare(p, keys, fill('A', by(['item#0', 'item#1'])), fill('B', by(['item#0'])), codes);
  assert.deepEqual([r.public.verdicts.agreement.hit, r.public.failed_by_both.hit, r.public.to_settle, r.private.map((x) => x.id)], [3, 1, 1, ['item#1']]);
  assert.ok(!JSON.stringify(r.public).includes('item#'));
  assert.throws(() => a.compare(p, keys, fill('A', () => ok), fill('A', () => ok), codes), /two different/);
});
