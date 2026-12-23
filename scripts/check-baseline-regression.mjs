// CI baseline regression guard.
//
// The validators accept legacy findings through committed baselines (data/validation/*-baseline.json). Because a
// baseline is just a file in the pull request, an agent could "fix" a failing validator by regenerating the baseline.
// This guard closes that hole: it compares every baseline in the pull request with the same baseline in a TRUSTED base
// revision (a separate checkout of the PR base). Baselines may only shrink.
//
//   - strict baselines (default): the fingerprint MULTISET may not gain an entry, not even a duplicate.
//   - progress-tolerant baselines (claims audit, drift check; see scripts/lib/baseline-policy.mjs): the fingerprint depends
//     on text that changes when a finding is corrected, so the guard compares GROUPS (count per group, and for drift the
//     number of differing lines). Correcting a known finding passes ("relocated"); a new group, more entries in a group, or
//     more differing lines fail.
//   - a baseline that exists in the base revision but is missing now                    -> FAIL
//   - a baseline whose "tool" differs from the base revision's                           -> FAIL (policy cannot be swapped)
//   - a baseline that does not exist in the base revision (initial adoption)            -> FAIL, unless it is named
//     explicitly with --allow-initial name[=count]. The adoption is then reported loudly, never silently accepted.
//   - no baseline files found at all                                                    -> usage error
//
// Trust model: CI should run this script from the base checkout when the base already contains it (so a pull
// request cannot weaken the guard it is judged by). Changes to this script, the policy table, the workflow and the
// validators are therefore security-relevant and need human review (see AGENTS.md).
//
// Usage: node scripts/check-baseline-regression.mjs --root <head> --base-root <base>
//          [--dir data/validation] [--allow-initial a-baseline.json=226,b-baseline.json] [--json]
// Exit codes: 0 ok, 1 baseline regression, 2 usage or input error.
import fs from 'node:fs';
import path from 'node:path';
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
import { compareToBaseline } from './lib/baseline.mjs';
import { compareGrouped, firstMalformed, policyFor } from './lib/baseline-policy.mjs';

const ARGV = process.argv.slice(2);
const KNOWN = new Set(['--root', '--base-root', '--dir', '--allow-initial', '--json']);
const VALUE = new Set(['--root', '--base-root', '--dir', '--allow-initial']);

function usage(message) {
  console.error(`  ✗ ${message}`);
  process.exit(2);
}

for (let i = 0; i < ARGV.length; i++) {
  const a = ARGV[i];
  if (!KNOWN.has(a)) usage(`Unknown argument: ${a}`);
  if (VALUE.has(a)) i += 1;
}

const asJson = ARGV.includes('--json');
const headRoot = resolveRoot(ARGV);
const baseArg = optionValue(ARGV, '--base-root');
if (!baseArg) usage('--base-root <dir> is required (a checkout of the trusted PR base revision)');
const baseRoot = path.resolve(baseArg);
const dir = optionValue(ARGV, '--dir') ?? 'data/validation';
// name or name=count
const allowInitial = new Map();
for (const item of (optionValue(ARGV, '--allow-initial') ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
  const [name, count] = item.split('=');
  if (count !== undefined && !/^\d+$/.test(count)) usage(`Invalid entry count in --allow-initial: ${item}`);
  allowInitial.set(name, count === undefined ? null : Number(count));
}

if (!fs.existsSync(baseRoot) || !fs.statSync(baseRoot).isDirectory()) usage(`Base root is not a directory: ${baseRoot}`);
if (path.resolve(baseRoot) === path.resolve(headRoot)) usage('--base-root must differ from --root');

function listBaselines(root) {
  const d = path.join(root, dir);
  if (!fs.existsSync(d)) return [];
  return fs.readdirSync(d).filter((f) => f.endsWith('-baseline.json')).sort();
}

function load(root, name) {
  const file = path.join(root, dir, name);
  let data;
  try {
    data = JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    usage(`Cannot read ${file}: ${error.message}`);
  }
  if (data.version !== 1 || !Array.isArray(data.entries)) usage(`Unsupported baseline format: ${file}`);
  for (const e of data.entries) {
    if (!e || typeof e.fingerprint !== 'string' || !e.fingerprint) usage(`Entry without fingerprint in ${file}`);
  }
  return { entries: data.entries, tool: data.tool ?? '' };
}

const baseNames = listBaselines(baseRoot);
const headNames = listBaselines(headRoot);
const names = [...new Set([...baseNames, ...headNames])].sort();
if (names.length === 0) usage(`No *-baseline.json files found under ${dir} in either revision (misconfigured paths?)`);

const results = [];
let failed = false;

for (const name of names) {
  const inBase = baseNames.includes(name);
  const inHead = headNames.includes(name);
  const r = { baseline: name, status: '', added: [], violations: [], relocated: 0, resolved: 0, known: 0, policy: 'strict' };

  if (inBase && !inHead) {
    r.status = 'deleted';
    failed = true;
  } else if (!inBase && inHead) {
    const { entries } = load(headRoot, name);
    r.known = entries.length;
    if (allowInitial.has(name)) {
      const expected = allowInitial.get(name);
      if (expected !== null && expected !== entries.length) {
        r.status = 'initial-count-mismatch';
        r.expected = expected;
        failed = true;
      } else {
        r.status = 'initial-adoption';
      }
    } else {
      r.status = 'unexpected-new-baseline';
      failed = true;
    }
  } else {
    const head = load(headRoot, name);
    const base = load(baseRoot, name);
    if (head.tool !== base.tool) {
      r.status = 'tool-changed';
      r.baseTool = base.tool;
      r.headTool = head.tool;
      failed = true;
    } else {
      const policy = policyFor(base.tool);
      r.policy = policy.mode === 'group' ? policy.describe : 'strict';
      if (policy.mode === 'group') {
        const bad = firstMalformed(head.entries, policy) ?? firstMalformed(base.entries, policy);
        if (bad) usage(`Baseline ${name}: an entry lacks the field "${bad.field}" required by the ${base.tool} policy`);
        const cmp = compareGrouped(head.entries, base.entries, policy);
        r.violations = cmp.violations;
        r.relocated = cmp.relocated.length;
        // entries that disappeared without a corrected replacement (a relocated entry replaces one that disappeared)
        r.resolved = Math.max(0, cmp.resolved.length - cmp.relocated.length);
        r.known = cmp.known;
        r.status = cmp.violations.length > 0 ? 'regression' : 'ok';
      } else {
        const cmp = compareToBaseline(head.entries, base.entries);
        r.added = cmp.added.map((e) => e.fingerprint);
        r.resolved = cmp.resolved.length;
        r.known = cmp.known;
        r.status = cmp.added.length > 0 ? 'regression' : 'ok';
      }
      if (r.status === 'regression') failed = true;
    }
  }
  results.push(r);
}

for (const name of allowInitial.keys()) {
  if (baseNames.includes(name)) results.push({ baseline: name, status: 'allow-initial-unused (already exists in base)', added: [], violations: [], relocated: 0, resolved: 0, known: 0 });
}

if (asJson) {
  console.log(JSON.stringify({ failed, results }, null, 2));
  process.exit(failed ? 1 : 0);
}

console.log('\n─────────────────────────────────────────────────────');
console.log('  Baseline regression guard (head vs trusted base)');
console.log('─────────────────────────────────────────────────────\n');
for (const r of results) {
  switch (r.status) {
    case 'ok':
      console.log(`  ✓ ${r.baseline}: no additions (${r.known} known${r.resolved ? `, ${r.resolved} removed` : ''}${r.relocated ? `, ${r.relocated} relocated` : ''})`);
      if (r.relocated) console.log(`      ~ ${r.relocated} entr${r.relocated === 1 ? 'y' : 'ies'} changed fingerprint (corrected text) within an unchanged group; policy: ${r.policy}`);
      break;
    case 'initial-adoption':
      console.log(`  ⚠ ${r.baseline}: INITIAL ADOPTION of ${r.known} entr${r.known === 1 ? 'y' : 'ies'} (explicitly allowed, no base to compare with)`);
      break;
    case 'initial-count-mismatch':
      console.log(`  ✗ ${r.baseline}: initial adoption pinned to ${r.expected} entries but the baseline has ${r.known}`);
      break;
    case 'regression':
      if (r.violations.length) {
        console.log(`  ✗ ${r.baseline}: ${r.violations.length} group(s) grew compared with the base revision (policy: ${r.policy})`);
        for (const v of r.violations.slice(0, 20)) console.log(`      + ${v.key}: ${v.reason} (${v.head} vs ${v.base}${v.headMeasure !== undefined ? `; ${v.headMeasure} vs ${v.baseMeasure}` : ''})`);
        if (r.violations.length > 20) console.log(`      (${r.violations.length - 20} more)`);
      } else {
        console.log(`  ✗ ${r.baseline}: ${r.added.length} entr${r.added.length === 1 ? 'y' : 'ies'} added compared with the base revision`);
        for (const fp of r.added.slice(0, 20)) console.log(`      + ${fp}`);
        if (r.added.length > 20) console.log(`      (${r.added.length - 20} more)`);
      }
      break;
    case 'tool-changed':
      console.log(`  ✗ ${r.baseline}: the baseline's tool changed from "${r.baseTool}" to "${r.headTool}"; the comparison policy cannot be swapped`);
      break;
    case 'deleted':
      console.log(`  ✗ ${r.baseline}: exists in the base revision but was deleted`);
      break;
    case 'unexpected-new-baseline':
      console.log(`  ✗ ${r.baseline}: new baseline not present in the base revision and not allowed with --allow-initial`);
      break;
    default:
      console.log(`  · ${r.baseline}: ${r.status}`);
  }
}
console.log(failed
  ? '\n  ✗ Baseline guard FAILED. Baselines may only shrink; fix the finding instead of adding it to a baseline.\n'
  : '\n  ✓ Baseline guard passed — no baseline gained entries.\n');
process.exit(failed ? 1 : 0);
