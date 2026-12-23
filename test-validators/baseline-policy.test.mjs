// Progress-tolerant comparison for baselines whose fingerprints depend on text that changes when a finding is corrected.
// The tolerance is deliberately narrow: groups may not appear, grow or (drift) differ by more lines; the policy comes
// from the BASE baseline's tool and cannot be swapped.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { compareGrouped, policyFor } from '../scripts/lib/baseline-policy.mjs';
import { repo, tmpRoot, write } from './helpers.mjs';

const GUARD = path.join(repo, 'scripts', 'check-baseline-regression.mjs');
const guard = (head, base) => {
  const r = spawnSync(process.execPath, [GUARD, '--root', head, '--base-root', base], { cwd: os.tmpdir(), encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
};
const put = (root, name, tool, entries) => write(root, `data/validation/${name}`, { version: 1, tool, entries });
const claim = (fingerprint, o = {}) => ({ fingerprint, severity: 'high', rule: 'disease-treatment', file: 'src/content/en/x.mdx', match: 'Depression', excerpt: 'text', ...o });
const drift = (fingerprint, o = {}) => ({ fingerprint, kind: 'modified', file: 'data/index.json', changedLines: 100, ...o });
function pair(tool, baseEntries, headEntries, name = 'x-baseline.json') {
  const base = tmpRoot('pol-base-');
  const head = tmpRoot('pol-head-');
  put(base, name, tool, baseEntries);
  put(head, name, tool, headEntries);
  return { base, head };
}

// ── claims audit: group = rule + file + word + severity ──────────────────────────────────────────────────────────
test('claims: a corrected sentence (new fingerprint, same group) passes and is reported as relocated', () => {
  const { base, head } = pair('audit-health-claims', [claim('a1'), claim('b1', { match: 'burnout' })], [claim('a2'), claim('b1', { match: 'burnout' })]);
  const r = guard(head, base);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 relocated/);
  assert.match(r.out, /changed fingerprint \(corrected text\)/);
});

test('claims: the word is compared case-insensitively ("Depression" and "depression" are one group)', () => {
  const { base, head } = pair('audit-health-claims', [claim('a1', { match: 'Depression' })], [claim('a2', { match: 'depression' })]);
  assert.equal(guard(head, base).code, 0);
});

test('claims: one more finding in a known group fails, even with a corrected sentence next to it', () => {
  const { base, head } = pair('audit-health-claims', [claim('a1')], [claim('a2'), claim('a3')]);
  const r = guard(head, base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /more entries than in the base \(2 vs 1\)/);
});

test('claims: a new kind of finding fails (other word, other file, other severity or other rule)', () => {
  for (const changed of [{ match: 'cancer' }, { file: 'src/content/en/y.mdx' }, { severity: 'medium' }, { rule: 'other-rule' }]) {
    const { base, head } = pair('audit-health-claims', [claim('a1')], [claim('a1'), claim('z9', changed)]);
    const r = guard(head, base);
    assert.equal(r.code, 1, JSON.stringify(changed) + r.out);
    assert.match(r.out, /new group/);
  }
});

test('claims: fixing findings (removing entries) passes, also combined with a relocation', () => {
  const { base, head } = pair('audit-health-claims', [claim('a1'), claim('a2'), claim('b1', { match: 'stress', severity: 'medium' })], [claim('a9')]);
  const r = guard(head, base);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /2 removed/);
});

test('claims: the policy cannot be swapped: a different tool in the head, or a head without the required fields, fails', () => {
  const swapped = pair('audit-health-claims', [claim('a1')], [claim('a1')]);
  put(swapped.head, 'x-baseline.json', 'fixture', [claim('a1'), claim('a2')]);
  const r = guard(swapped.head, swapped.base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /tool changed from "audit-health-claims" to "fixture"/);

  const malformed = pair('audit-health-claims', [claim('a1')], [{ fingerprint: 'a2', severity: 'high', rule: 'r', file: 'f' }]);
  assert.equal(guard(malformed.head, malformed.base).code, 2, 'an entry without "match" is rejected, not skipped');
});

test('strict baselines are unchanged: other tools (for example the graph validator) still reject any new fingerprint', () => {
  const { base, head } = pair('validate-kg', [{ fingerprint: 'k1', code: 'A' }], [{ fingerprint: 'k2', code: 'A' }]);
  const r = guard(head, base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /\+ k2/);
  assert.equal(policyFor('validate-kg').mode, 'strict');
  assert.equal(policyFor('something-unknown').mode, 'strict');
});

// ── drift check: group = kind + file, differing lines may not grow ───────────────────────────────────────────────
test('drift: a file that still drifts but with fewer differing lines passes (partial progress)', () => {
  const { base, head } = pair('check-generated-drift', [drift('d1', { changedLines: 992 })], [drift('d2', { changedLines: 600 })]);
  const r = guard(head, base);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /1 relocated/);
});

test('drift: more differing lines than in the base fails (the change left a generated file more out of date)', () => {
  const { base, head } = pair('check-generated-drift', [drift('d1', { changedLines: 100 })], [drift('d2', { changedLines: 101 })]);
  const r = guard(head, base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /more differing lines than in the base \(1 vs 1; 101 vs 100\)/);
});

test('drift: a generated file that did not drift in the base may not start to drift; a kind change is a new group', () => {
  const a = pair('check-generated-drift', [drift('d1')], [drift('d1'), drift('d9', { file: 'data/study-index.json' })]);
  assert.equal(guard(a.head, a.base).code, 1);
  const b = pair('check-generated-drift', [drift('d1')], [drift('d1', { kind: 'new' })]);
  const r = guard(b.head, b.base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /new group/);
});

test('drift: more entries for the same file fails; removing drifting files passes', () => {
  const grew = pair('check-generated-drift', [drift('d1')], [drift('d1'), drift('d2')]);
  assert.equal(guard(grew.head, grew.base).code, 1);
  const shrank = pair('check-generated-drift', [drift('d1'), drift('e1', { file: 'data/study-index.csv' })], [drift('d1')]);
  assert.equal(guard(shrank.head, shrank.base).code, 0);
});

test('compareGrouped: relocated entries exclude groups that violate the policy', () => {
  const policy = policyFor('audit-health-claims');
  const r = compareGrouped([claim('n1'), claim('n2')], [claim('o1')], policy);
  assert.equal(r.violations.length, 1);
  assert.equal(r.relocated.length, 0, 'entries of a violating group are not reported as relocated');
});
