// Generated-output drift check.
//
// Runs every generator and compares the result with the committed files: drift is a file whose content differs
// from what the YAML sources generate today. Date stamps (updatedAt, lastUpdated, ...) are intentional metadata
// and are ignored.
//
// SAFETY: the generators never run in your working tree. The check copies the files git knows about (tracked and
// untracked, minus ignored) into a temporary directory, runs the generators there, diffs there and deletes the
// directory. Your working tree is only read, so uncommitted local changes cannot be lost. As a safeguard the
// working tree is fingerprinted before and after the run; any difference, or a temp directory that cannot be
// removed, is reported as an error.
//
// Usage: node scripts/check-generated-drift.mjs [--root <dir>] [--baseline <file>] [--strict-baseline]
//                                               [--update-baseline] [--report-only] [--json]
//                                               [--generators a.ts,b.ts] [--paths dirA,fileB]
//   --baseline <file>     known drift (explicit baseline); only NEW drift fails
//   --strict-baseline     also fail when baseline entries no longer drift (keeps the baseline honest)
//   --update-baseline     rewrite the baseline from the current drift (explicit, never used by CI)
//   --report-only         never fail on drift (generator failures still fail)
//   --generators/--paths  override the defaults (used by the tests)
// There is deliberately no --allow-dirty option: it is not needed and unknown options are rejected.
// Exit codes: 0 ok, 1 new drift (or stale baseline with --strict-baseline), 2 usage, generator or safety failure.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
import { compareToBaseline, readBaseline, writeBaseline } from './lib/baseline.mjs';
import { modifiedEntry, newEntry } from './lib/drift.mjs';

const ARGV = process.argv.slice(2);
const FLAGS = new Set(['--strict-baseline', '--update-baseline', '--report-only', '--json']);
const VALUE_OPTIONS = new Set(['--root', '--baseline', '--generators', '--paths']);

function fail(message, code = 2) {
  console.error(`  ✗ ${message}`);
  process.exit(code);
}

for (let i = 0; i < ARGV.length; i++) {
  const a = ARGV[i];
  if (VALUE_OPTIONS.has(a)) {
    if (!ARGV[i + 1] || ARGV[i + 1].startsWith('--')) fail(`Option ${a} requires a value`);
    i += 1;
  } else if (!FLAGS.has(a)) {
    fail(`Unknown argument: ${a}`);
  }
}

const root = resolveRoot(ARGV);
const baselineArg = optionValue(ARGV, '--baseline');
const updateBaseline = ARGV.includes('--update-baseline');
const strictBaseline = ARGV.includes('--strict-baseline');
const reportOnly = ARGV.includes('--report-only');
const asJson = ARGV.includes('--json');
const log = (...a) => { if (!asJson) console.log(...a); };
const list = (name, fallback) => {
  const parsed = (optionValue(ARGV, name) ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  return parsed.length > 0 ? parsed : fallback;
};

const GENERATED = list('--paths', [
  'data/entities',
  'data/relations',
  'data/index.json',
  'data/study-index.json',
  'data/study-index.csv',
  'src/content/ingredients',
  'src/content/en/ingredients',
  'src/content/products',
  'src/content/en/products',
]);
const GENERATORS = list('--generators', [
  'data/scripts/generate-from-source.ts',
  'data/scripts/generate-products.ts',
  'data/scripts/build-index.ts',
  'data/scripts/build-study-index.ts',
]);

// tsx is loaded by absolute URL from this repository so the generators can run from any directory.
const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

function git(cwd, args, input) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', input, maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

/** Files git knows about in the real tree: tracked + untracked, ignored files excluded. Read-only. */
function snapshotFiles() {
  return git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
    .split('\0').filter(Boolean).filter((f) => fs.lstatSync(path.join(root, f), { throwIfNoEntry: false }));
}

/** Fingerprint of the real working tree (path, type, size, mtime) used to prove it was not touched. */
function treeSignature(files) {
  const h = crypto.createHash('sha1');
  for (const f of [...files].sort()) {
    const st = fs.lstatSync(path.join(root, f), { throwIfNoEntry: false });
    h.update(`${f}|${st ? `${st.isSymbolicLink() ? 'l' : 'f'}|${st.size}|${st.mtimeMs}` : 'missing'}\n`);
  }
  h.update(git(root, ['status', '--porcelain=v1', '-z']));
  return h.digest('hex');
}

function copyTree(files, dest) {
  for (const f of files) {
    const from = path.join(root, f);
    const to = path.join(dest, f);
    const st = fs.lstatSync(from, { throwIfNoEntry: false });
    if (!st) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    if (st.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to);
    else if (st.isFile()) fs.copyFileSync(from, to);
  }
}

log('\n─────────────────────────────────────────────────────');
log('  Generated output drift check (isolated copy)');
log('─────────────────────────────────────────────────────\n');

let files;
let before;
try {
  files = snapshotFiles();
  before = treeSignature(files);
} catch (error) {
  fail(`Cannot read the working tree (is ${root} a git repository?): ${error.message}`);
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'drift-check-'));
const entries = [];
let dateOnly = 0;
let failure = null;

try {
  copyTree(files, tmp);
  git(tmp, ['init', '-q']);
  git(tmp, ['add', '-A', '--', '.']);
  const nm = path.join(root, 'node_modules');
  if (fs.existsSync(nm)) {
    fs.symlinkSync(fs.realpathSync(nm), path.join(tmp, 'node_modules'), 'dir');
    fs.appendFileSync(path.join(tmp, '.git', 'info', 'exclude'), 'node_modules\n');
  }

  for (const generator of GENERATORS) {
    const t0 = Date.now();
    const run = spawnSync(process.execPath, ['--import', TSX, generator], { cwd: tmp, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (run.status !== 0) {
      throw new Error(`Generator ${generator} failed (exit ${run.status}); the working tree was not modified.\n${(run.stderr || run.stdout || '').trim().split('\n').slice(-12).join('\n')}`);
    }
    log(`  ran ${generator} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }

  const modified = git(tmp, ['diff', '--name-only', '--', ...GENERATED]).split('\n').filter(Boolean).sort();
  for (const file of modified) {
    const entry = modifiedEntry(file, git(tmp, ['diff', '-U0', '--no-color', '--', file]));
    if (entry) entries.push(entry);
    else dateOnly += 1;
  }
  const created = git(tmp, ['ls-files', '--others', '--exclude-standard', '--', ...GENERATED]).split('\n').filter(Boolean).sort();
  for (const file of created) entries.push(newEntry(file, fs.readFileSync(path.join(tmp, file), 'utf8')));
} catch (error) {
  failure = error;
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

if (fs.existsSync(tmp)) fail(`Temporary directory could not be removed: ${tmp} (your working tree is untouched; delete it manually)`);
let after;
try {
  after = treeSignature(snapshotFiles());
} catch (error) {
  fail(`Cannot re-read the working tree: ${error.message}`);
}
if (after !== before) fail('The working tree changed while the check ran. This check must never modify it; please report this.');
if (failure) fail(failure.message);

const modifiedCount = entries.filter((e) => e.kind === 'modified').length;
const newCount = entries.filter((e) => e.kind === 'new').length;
log(`\n  Drift: ${modifiedCount} modified file(s), ${newCount} file(s) the generators would add`);
log(`  Ignored: ${dateOnly} file(s) differ only by date stamps`);
log('  Working tree: untouched (verified)\n');

if (updateBaseline) {
  if (!baselineArg) fail('--update-baseline requires --baseline <file>');
  writeBaseline(path.join(root, baselineArg), {
    tool: 'check-generated-drift',
    note: 'Known drift between committed generated files and what the generators produce from the YAML sources. Known, not approved: regenerate and commit these files in a separate reviewed PR, then shrink this baseline with `pnpm validate:drift:update-baseline`. New drift must be fixed by regenerating, not added here.',
    counts: { modified: modifiedCount, new: newCount },
  }, entries);
  log(`  ✓ Baseline written: ${baselineArg} (${entries.length} entries)\n`);
  if (asJson) console.log(JSON.stringify({ updated: baselineArg, entries: entries.length }));
  process.exit(0);
}

let comparison = null;
if (baselineArg) {
  try {
    comparison = compareToBaseline(entries, readBaseline(path.join(root, baselineArg)).entries);
  } catch (error) {
    fail(error.message);
  }
  log(`  Baseline: ${baselineArg}`);
  log(`  Known: ${comparison.known}, new: ${comparison.added.length}, resolved: ${comparison.resolved.length}\n`);
}

const newDrift = comparison ? comparison.added : entries;
const stale = comparison && strictBaseline ? comparison.resolved.length : 0;

for (const e of newDrift.slice(0, 30)) log(`  ✗ ${e.kind === 'new' ? 'would add   ' : 'differs      '} ${e.file}${e.changedLines ? `  (${e.changedLines} changed line(s))` : ''}`);
if (newDrift.length > 30) log(`    (${newDrift.length - 30} more)`);
if (comparison && comparison.resolved.length) {
  log(`  ✓ ${comparison.resolved.length} baseline entr${comparison.resolved.length === 1 ? 'y' : 'ies'} no longer drift${strictBaseline ? ' (baseline is stale)' : ''}`);
}

const failed = !reportOnly && (newDrift.length > 0 || stale > 0);
if (asJson) {
  console.log(JSON.stringify({ modified: modifiedCount, new: newCount, dateOnly, known: comparison?.known ?? null, newDrift: newDrift.length, resolved: comparison?.resolved.length ?? null, failed }));
} else if (failed) {
  console.log(newDrift.length > 0
    ? `\n  ✗ Drift check FAILED — ${newDrift.length} generated file(s) are out of date. Run the generators and commit the result.\n`
    : '\n  ✗ Drift check FAILED — baseline is stale (--strict-baseline)\n');
} else {
  console.log(`\n  ✓ Drift check passed — no new drift${comparison ? ` (${comparison.known} known)` : ''}\n`);
}
process.exit(failed ? 1 : 0);
