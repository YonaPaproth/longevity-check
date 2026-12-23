import assert from 'node:assert/strict';
import test from 'node:test';
import { compareToBaseline } from '../scripts/lib/baseline.mjs';
import { modifiedEntry, newEntry, significantDiffLines } from '../scripts/lib/drift.mjs';

const f = (fingerprint) => ({ fingerprint });

test('baseline: identical findings are known, nothing new or resolved', () => {
  const r = compareToBaseline([f('a'), f('b')], [f('a'), f('b')]);
  assert.equal(r.added.length, 0);
  assert.equal(r.resolved.length, 0);
  assert.equal(r.known, 2);
});

test('baseline: a finding that is not in the baseline is new', () => {
  const r = compareToBaseline([f('a'), f('x')], [f('a')]);
  assert.deepEqual(r.added.map((e) => e.fingerprint), ['x']);
});

test('baseline: duplicates are counted as a multiset (a second identical finding is new)', () => {
  const r = compareToBaseline([f('a'), f('a')], [f('a')]);
  assert.equal(r.added.length, 1);
  assert.equal(r.known, 1);
});

test('baseline: entries that no longer occur are reported as resolved', () => {
  const r = compareToBaseline([f('a')], [f('a'), f('gone')]);
  assert.deepEqual(r.resolved.map((e) => e.fingerprint), ['gone']);
});

const DIFF = (body) => `diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -1 +1 @@\n${body}\n`;

test('drift: a diff that only changes the date stamp is ignored', () => {
  assert.equal(modifiedEntry('x.json', DIFF('-  "updatedAt": "2026-07-21"\n+  "updatedAt": "2026-12-23"')), null);
  assert.equal(modifiedEntry('x.mdx', DIFF('-updatedAt: "2026-07-21"\n+updatedAt: "2026-12-23"')), null);
});

test('drift: a real content change is reported and its fingerprint ignores the date', () => {
  const a = modifiedEntry('x.json', DIFF('-  "updatedAt": "2026-07-21"\n+  "updatedAt": "2026-12-23"\n-  "name": "Old"\n+  "name": "New"'));
  const b = modifiedEntry('x.json', DIFF('-  "updatedAt": "2020-01-01"\n+  "updatedAt": "2030-01-01"\n-  "name": "Old"\n+  "name": "New"'));
  assert.ok(a);
  assert.equal(a.fingerprint, b.fingerprint);
  assert.deepEqual(significantDiffLines(DIFF('-  "name": "Old"\n+  "name": "New"')).length, 2);
});

test('drift: a different content change has a different fingerprint', () => {
  const a = modifiedEntry('x.json', DIFF('-  "name": "Old"\n+  "name": "New"'));
  const b = modifiedEntry('x.json', DIFF('-  "name": "Old"\n+  "name": "Other"'));
  assert.notEqual(a.fingerprint, b.fingerprint);
});

test('drift: new generated files are fingerprinted without their date stamp', () => {
  assert.equal(newEntry('n.json', '{\n  "id": "n",\n  "updatedAt": "2026-01-01"\n}').fingerprint, newEntry('n.json', '{\n  "id": "n",\n  "updatedAt": "2030-05-05"\n}').fingerprint);
});
