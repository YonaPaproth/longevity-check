import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { repo, tmpRoot, write } from './helpers.mjs';

const GUARD = path.join(repo, 'scripts', 'check-baseline-regression.mjs');

function guard(head, base, args = []) {
  const r = spawnSync(process.execPath, [GUARD, '--root', head, '--base-root', base, ...args], { cwd: os.tmpdir(), encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

function baseline(root, name, fingerprints) {
  write(root, `data/validation/${name}`, { version: 1, tool: 'fixture', entries: fingerprints.map((fingerprint) => ({ fingerprint })) });
}

function pair(baseFps, headFps, name = 'kg-baseline.json') {
  const base = tmpRoot('guard-base-');
  const head = tmpRoot('guard-head-');
  baseline(base, name, baseFps);
  baseline(head, name, headFps);
  return { base, head };
}

test('guard: identical baselines pass', () => {
  const { base, head } = pair(['a', 'b'], ['a', 'b']);
  const r = guard(head, base);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /no additions \(2 known\)/);
});

test('guard: a shrinking baseline passes (fixing legacy findings is allowed)', () => {
  const { base, head } = pair(['a', 'b', 'c'], ['a']);
  const r = guard(head, base);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /2 removed/);
});

test('guard: a regenerated baseline that gained an entry fails, even though the validators would pass', () => {
  const { base, head } = pair(['a', 'b'], ['a', 'b', 'new-finding']);
  const r = guard(head, base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /1 entry added/);
  assert.match(r.out, /\+ new-finding/);
});

test('guard: an extra duplicate of a known fingerprint counts as an addition (multiset)', () => {
  const { base, head } = pair(['a', 'a'], ['a', 'a', 'a']);
  assert.equal(guard(head, base).code, 1);
});

test('guard: swapping one entry for another fails (no net shrink hides an addition)', () => {
  const { base, head } = pair(['a', 'b', 'c'], ['a', 'b', 'x']);
  const r = guard(head, base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /\+ x/);
});

test('guard: every baseline is checked, one regression among several fails', () => {
  const base = tmpRoot('guard-base-');
  const head = tmpRoot('guard-head-');
  baseline(base, 'kg-baseline.json', ['a']);
  baseline(head, 'kg-baseline.json', ['a']);
  baseline(base, 'drift-baseline.json', ['d']);
  baseline(head, 'drift-baseline.json', ['d', 'd2']);
  const r = guard(head, base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /drift-baseline\.json: 1 entry added/);
  assert.match(r.out, /kg-baseline\.json: no additions/);
});

test('guard: a baseline deleted in the PR fails', () => {
  const base = tmpRoot('guard-base-');
  const head = tmpRoot('guard-head-');
  baseline(base, 'kg-baseline.json', ['a']);
  baseline(base, 'claims-baseline.json', ['c']);
  baseline(head, 'kg-baseline.json', ['a']);
  const r = guard(head, base);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /claims-baseline\.json: exists in the base revision but was deleted/);
});

test('guard: initial creation of a baseline fails unless it is allowed explicitly', () => {
  const base = tmpRoot('guard-base-');
  const head = tmpRoot('guard-head-');
  baseline(base, 'kg-baseline.json', ['a']);
  baseline(head, 'kg-baseline.json', ['a']);
  baseline(head, 'new-baseline.json', ['n1', 'n2']);
  const denied = guard(head, base);
  assert.equal(denied.code, 1, denied.out);
  assert.match(denied.out, /new-baseline\.json: new baseline not present in the base revision/);

  const allowed = guard(head, base, ['--allow-initial', 'new-baseline.json']);
  assert.equal(allowed.code, 0, allowed.out);
  assert.match(allowed.out, /INITIAL ADOPTION of 2 entries/);
});

test('guard: --allow-initial cannot excuse additions to a baseline that already exists in the base', () => {
  const { base, head } = pair(['a'], ['a', 'b']);
  const r = guard(head, base, ['--allow-initial', 'kg-baseline.json']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /allow-initial-unused/);
});

test('guard: initial adoption of the whole set (first PR) is explicit and reported for each file', () => {
  const base = tmpRoot('guard-base-');
  const head = tmpRoot('guard-head-');
  write(base, 'README.md', 'no baselines yet');
  baseline(head, 'kg-baseline.json', ['a']);
  baseline(head, 'drift-baseline.json', ['d']);
  // Without any baseline in the base the guard must not pass silently ...
  assert.equal(guard(head, base).code, 1);
  // ... and with an explicit allow list it reports both adoptions.
  const r = guard(head, base, ['--allow-initial', 'kg-baseline.json,drift-baseline.json']);
  assert.equal(r.code, 0, r.out);
  assert.equal((r.out.match(/INITIAL ADOPTION/g) ?? []).length, 2);
});

test('guard: no baseline files anywhere is a usage error, not a pass', () => {
  const r = guard(tmpRoot('guard-head-'), tmpRoot('guard-base-'));
  assert.equal(r.code, 2, r.out);
});

test('guard: malformed baselines and unknown arguments are errors', () => {
  const { base, head } = pair(['a'], ['a']);
  write(head, 'data/validation/kg-baseline.json', '{ not json');
  assert.equal(guard(head, base).code, 2);

  const ok = pair(['a'], ['a']);
  write(ok.head, 'data/validation/kg-baseline.json', { version: 1, entries: [{ nofingerprint: true }] });
  assert.equal(guard(ok.head, ok.base).code, 2);
  assert.equal(guard(ok.head, ok.base, ['--force']).code, 2);
});

test('guard: --base-root is required and must differ from --root', () => {
  const root = tmpRoot('guard-head-');
  baseline(root, 'kg-baseline.json', ['a']);
  const missing = spawnSync(process.execPath, [GUARD, '--root', root], { encoding: 'utf8' });
  assert.equal(missing.status, 2);
  assert.equal(guard(root, root).code, 2);
});

test('guard: initial adoption can pin the expected entry count; a different count fails', () => {
  const base = tmpRoot('guard-base-');
  const head = tmpRoot('guard-head-');
  write(base, 'README.md', 'x');
  baseline(head, 'kg-baseline.json', ['a', 'b', 'c']);
  const ok = guard(head, base, ['--allow-initial', 'kg-baseline.json=3']);
  assert.equal(ok.code, 0, ok.out);
  const grew = guard(head, base, ['--allow-initial', 'kg-baseline.json=2']);
  assert.equal(grew.code, 1, grew.out);
  assert.match(grew.out, /pinned to 2 entries but the baseline has 3/);
  assert.equal(guard(head, base, ['--allow-initial', 'kg-baseline.json=abc']).code, 2);
});

