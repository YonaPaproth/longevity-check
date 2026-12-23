// CLI tests for scripts/check-generated-drift.mjs: it must never lose local changes, must report generator
// failures, and must clean up after itself. The fixture is a real git repository with tiny generators.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { repo, tmpRoot, write } from './helpers.mjs';

const DRIFT = path.join(repo, 'scripts', 'check-generated-drift.mjs');

function sh(cwd, ...args) {
  const r = spawnSync('git', ['-c', 'user.email=t@t', '-c', 'user.name=t', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout;
}

/** Git fixture: data/out/a.json is committed; gen/drift.mjs "regenerates" it differently and adds new.json. */
function fixture() {
  const root = tmpRoot('drift-fx-');
  sh(root, 'init', '-q');
  write(root, '.gitignore', 'ignored.txt\n');
  write(root, 'data/out/a.json', '{\n  "v": 1,\n  "updatedAt": "2020-01-01"\n}\n');
  write(root, 'gen/drift.mjs', [
    "import fs from 'node:fs';",
    "fs.writeFileSync('data/out/a.json', '{\\n  \"v\": 2,\\n  \"updatedAt\": \"2030-05-05\"\\n}\\n');",
    "fs.writeFileSync('data/out/new.json', '{\\n  \"n\": 1\\n}\\n');",
  ].join('\n'));
  write(root, 'gen/noop.mjs', [
    "import fs from 'node:fs';",
    "fs.writeFileSync('data/out/a.json', '{\\n  \"v\": 1,\\n  \"updatedAt\": \"2099-12-31\"\\n}\\n');", // date stamp only
  ].join('\n'));
  write(root, 'gen/fail.mjs', [
    "import fs from 'node:fs';",
    "fs.writeFileSync('data/out/a.json', 'half written');",
    "console.error('boom from generator');",
    'process.exit(3);',
  ].join('\n'));
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'init');
  return root;
}

/** Content of every file under root (excluding .git) so tests can prove nothing changed. */
function snapshot(root) {
  const out = {};
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[path.relative(root, p)] = fs.readFileSync(p, 'utf8');
    }
  };
  walk(root);
  return out;
}

function drift(root, args, sandbox) {
  const r = spawnSync(process.execPath, [DRIFT, '--root', root, '--paths', 'data/out', ...args], {
    cwd: os.tmpdir(),
    encoding: 'utf8',
    env: { ...process.env, TMPDIR: sandbox },
  });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const sandboxDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'drift-sandbox-'));
/** Leftover check directories in the sandbox (tsx keeps its own cache dir there, which is not ours). */
const leftovers = (sandbox) => fs.readdirSync(sandbox).filter((n) => n.startsWith('drift-check-'));

test('drift: real drift is reported and uncommitted local work survives byte for byte', () => {
  const root = fixture();
  // Uncommitted work of the developer: a modified generated file, an untracked file, an ignored file.
  write(root, 'data/out/a.json', '{\n  "v": 1,\n  "updatedAt": "2020-01-01",\n  "wip": true\n}\n');
  write(root, 'data/out/wip-notes.txt', 'unsaved thoughts\n');
  write(root, 'ignored.txt', 'ignored but precious\n');
  const statusBefore = sh(root, 'status', '--porcelain');
  const filesBefore = snapshot(root);

  const sandbox = sandboxDir();
  const r = drift(root, ['--generators', 'gen/drift.mjs'], sandbox);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /differs\s+data\/out\/a\.json/);
  assert.match(r.out, /would add\s+data\/out\/new\.json/);
  assert.match(r.out, /Working tree: untouched/);

  assert.deepEqual(snapshot(root), filesBefore, 'working tree content changed');
  assert.equal(sh(root, 'status', '--porcelain'), statusBefore, 'git status changed');
  assert.deepEqual(leftovers(sandbox), [], 'temporary directory was not removed');
});

test('drift: a generator that fails is reported, exits 2 and leaves the tree and temp dir clean', () => {
  const root = fixture();
  write(root, 'data/out/a.json', '{\n  "v": 1,\n  "updatedAt": "2020-01-01",\n  "wip": true\n}\n');
  const before = snapshot(root);

  const sandbox = sandboxDir();
  const r = drift(root, ['--generators', 'gen/fail.mjs'], sandbox);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /Generator gen\/fail\.mjs failed \(exit 3\)/);
  assert.match(r.out, /boom from generator/);
  assert.match(r.out, /working tree was not modified/);

  assert.deepEqual(snapshot(root), before, 'a failing generator must not touch the working tree');
  assert.deepEqual(leftovers(sandbox), [], 'temporary directory was not removed after failure');
});

test('drift: a missing generator is a failure, never a pass', () => {
  const root = fixture();
  const sandbox = sandboxDir();
  const r = drift(root, ['--generators', 'gen/does-not-exist.mjs'], sandbox);
  assert.equal(r.code, 2, r.out);
  assert.deepEqual(leftovers(sandbox), []);
});

test('drift: date-stamp-only changes are not drift and the check passes', () => {
  const root = fixture();
  const sandbox = sandboxDir();
  const r = drift(root, ['--generators', 'gen/noop.mjs'], sandbox);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /0 modified file\(s\)/);
  assert.match(r.out, /Ignored: 1 file\(s\) differ only by date stamps/);
  assert.deepEqual(leftovers(sandbox), []);
});

test('drift: known drift passes via baseline, new drift fails, and the baseline file is the only thing written', () => {
  const root = fixture();
  const sandbox = sandboxDir();
  const b = ['--baseline', 'data/validation/generated-drift-baseline.json'];
  const upd = drift(root, ['--generators', 'gen/drift.mjs', ...b, '--update-baseline'], sandbox);
  assert.equal(upd.code, 0, upd.out);
  assert.ok(fs.existsSync(path.join(root, 'data/validation/generated-drift-baseline.json')));

  assert.equal(drift(root, ['--generators', 'gen/drift.mjs', ...b, '--strict-baseline'], sandbox).code, 0);

  // The drift disappears -> a strict run flags the stale baseline entries.
  const stale = drift(root, ['--generators', 'gen/noop.mjs', ...b, '--strict-baseline'], sandbox);
  assert.equal(stale.code, 1, stale.out);
  assert.match(stale.out, /baseline is stale/);

  // A different generator output is NEW drift relative to the baseline.
  write(root, 'gen/other.mjs', "import fs from 'node:fs'; fs.writeFileSync('data/out/a.json', '{ \"v\": 9 }\\n');");
  sh(root, 'add', '-A');
  sh(root, 'commit', '-q', '-m', 'other generator');
  const regression = drift(root, ['--generators', 'gen/other.mjs', ...b], sandbox);
  assert.equal(regression.code, 1, regression.out);
});

test('drift: --allow-dirty and other unknown options are rejected before anything runs', () => {
  const root = fixture();
  const sandbox = sandboxDir();
  const before = snapshot(root);
  const r = drift(root, ['--generators', 'gen/drift.mjs', '--allow-dirty'], sandbox);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /Unknown argument: --allow-dirty/);
  assert.deepEqual(snapshot(root), before);
  assert.deepEqual(leftovers(sandbox), []);
});

test('drift: a directory that is not a git repository is an error and nothing is created', () => {
  const root = tmpRoot('drift-nogit-');
  write(root, 'data/out/a.json', '{}\n');
  const sandbox = sandboxDir();
  const r = drift(root, ['--generators', 'gen/x.mjs'], sandbox);
  assert.equal(r.code, 2, r.out);
  assert.deepEqual(leftovers(sandbox), []);
});
