// Generated-output drift check.
//
// Runs every generator, compares the result with the committed files and reports drift: files whose committed
// content differs from what the YAML sources generate today. Date stamps (updatedAt, lastUpdated, ...) are
// intentional metadata and are ignored. The working tree is restored afterwards.
//
// Usage: node scripts/check-generated-drift.mjs [--root <dir>] [--baseline <file>] [--strict-baseline]
//                                               [--update-baseline] [--report-only] [--allow-dirty] [--json]
//   --baseline <file>     known drift (explicit baseline); only NEW drift fails
//   --strict-baseline     also fail when baseline entries no longer drift (keeps the baseline honest)
//   --update-baseline     rewrite the baseline from the current drift (explicit, never used by CI)
//   --report-only         never fail on drift (generator failures still fail)
//   --allow-dirty         run even if generated paths have uncommitted changes (they are NOT restored then)
// Exit codes: 0 ok, 1 new drift (or stale baseline with --strict-baseline), 2 usage or generator failure.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
import { compareToBaseline, readBaseline, writeBaseline } from './lib/baseline.mjs';
import { modifiedEntry, newEntry } from './lib/drift.mjs';

const ARGV = process.argv.slice(2);
const root = resolveRoot(ARGV);
const baselineArg = optionValue(ARGV, '--baseline');
const updateBaseline = ARGV.includes('--update-baseline');
const strictBaseline = ARGV.includes('--strict-baseline');
const reportOnly = ARGV.includes('--report-only');
const allowDirty = ARGV.includes('--allow-dirty');
const asJson = ARGV.includes('--json');
const log = (...a) => { if (!asJson) console.log(...a); };

const GENERATED = [
  'data/entities',
  'data/relations',
  'data/index.json',
  'data/study-index.json',
  'data/study-index.csv',
  'src/content/ingredients',
  'src/content/en/ingredients',
  'src/content/products',
  'src/content/en/products',
];
const GENERATORS = [
  'data/scripts/generate-from-source.ts',
  'data/scripts/generate-products.ts',
  'data/scripts/build-index.ts',
  'data/scripts/build-study-index.ts',
];

function git(args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 512 * 1024 * 1024 });
  if (r.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(r.stderr || '').trim()}`);
  return r.stdout;
}

function fail(message, code = 2) {
  console.error(`  ✗ ${message}`);
  process.exit(code);
}

const dirty = git(['status', '--porcelain=v1', '--', ...GENERATED]).trim();
if (dirty && !allowDirty) {
  fail(`Generated paths have uncommitted changes; commit or stash them first (or use --allow-dirty):\n${dirty.split('\n').slice(0, 8).join('\n')}`);
}

log('\n─────────────────────────────────────────────────────');
log('  Generated output drift check');
log('─────────────────────────────────────────────────────\n');

const entries = [];
let dateOnly = 0;
let failure = null;

try {
  for (const generator of GENERATORS) {
    const t0 = Date.now();
    const run = spawnSync(process.execPath, ['--import', 'tsx', generator], { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    if (run.status !== 0) {
      throw new Error(`${generator} failed (exit ${run.status})\n${(run.stderr || run.stdout || '').trim().split('\n').slice(-12).join('\n')}`);
    }
    log(`  ran ${generator} (${((Date.now() - t0) / 1000).toFixed(1)}s)`);
  }

  const modified = git(['diff', '--name-only', '--', ...GENERATED]).split('\n').filter(Boolean).sort();
  for (const file of modified) {
    const entry = modifiedEntry(file, git(['diff', '-U0', '--no-color', '--', file]));
    if (entry) entries.push(entry);
    else dateOnly += 1;
  }
  const created = git(['ls-files', '--others', '--exclude-standard', '--', ...GENERATED]).split('\n').filter(Boolean).sort();
  for (const file of created) entries.push(newEntry(file, fs.readFileSync(path.join(root, file), 'utf8')));
} catch (error) {
  failure = error;
} finally {
  if (!dirty) {
    // Restore exactly the generated paths; the tree was clean when we started.
    spawnSync('git', ['checkout', '--', ...GENERATED], { cwd: root });
    spawnSync('git', ['clean', '-fdq', '--', ...GENERATED], { cwd: root });
  }
}

if (failure) fail(failure.message);

const modifiedCount = entries.filter((e) => e.kind === 'modified').length;
const newCount = entries.filter((e) => e.kind === 'new').length;
log(`\n  Drift: ${modifiedCount} modified file(s), ${newCount} file(s) the generators would add`);
log(`  Ignored: ${dateOnly} file(s) differ only by date stamps\n`);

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
