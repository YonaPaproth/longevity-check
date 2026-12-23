/**
 * scripts/validate-kg.ts
 *
 * KG validation CLI. Run via: pnpm validate:kg
 *
 * Checks:
 *   - every entity has a valid type
 *   - no duplicate entity IDs
 *   - entity filename matches id field
 *   - every relation type is allowed
 *   - every relation target exists (missing study targets are warnings)
 *   - every relation confidence is in [0, 1]
 *   - every relation direction is valid
 *   - every relation file's entity field matches its filename
 *   - every relation source entity exists
 *   - study entities have valid ID format and required fields
 *   - no duplicate study PMIDs or DOIs
 *
 * Options:
 *   --root <dir>          repository root (default: derived from this file, never from cwd)
 *   --baseline <file>     compare with an explicit regression baseline; only NEW findings fail
 *   --strict-baseline     also fail when baseline entries no longer occur (keeps the baseline honest)
 *   --update-baseline     rewrite the baseline from the current findings (explicit, never used by CI)
 *   --verbose             print every finding instead of grouped summaries
 *   --json                machine-readable summary on stdout
 *
 * Exits nonzero on errors (or on NEW errors when a baseline is used), zero on success.
 * Warnings are printed but do not block.
 */

import { existsSync, readFileSync, readdirSync } from 'fs';
import { join } from 'path';
import type { GraphEntity, GraphRelationFile, ValidationIssue } from '../src/lib/graph/types.ts';
import { validateGraph } from '../src/lib/graph/validate.ts';
// @ts-ignore plain ESM helpers
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
// @ts-ignore plain ESM helpers
import { compareToBaseline, readBaseline, writeBaseline } from './lib/baseline.mjs';

// ── Paths ─────────────────────────────────────────────────────────────────────

const ARGV = process.argv.slice(2);
const REPO_ROOT: string = resolveRoot(ARGV);
const ENTITIES_ROOT = join(REPO_ROOT, 'data/entities');
const RELATIONS_DIR = join(REPO_ROOT, 'data/relations/by-entity');

const ENTITY_TYPE_DIRS = [
  'ingredients',
  'mechanisms',
  'biomarkers',
  'symptoms',
  'regulatory',
  'claims',
  'studies',
  'products',
];

// ── Load data ─────────────────────────────────────────────────────────────────

function loadEntities(): { entities: GraphEntity[]; loadIssues: ValidationIssue[] } {
  const entities: GraphEntity[] = [];
  const loadIssues: ValidationIssue[] = [];

  for (const subdir of ENTITY_TYPE_DIRS) {
    const dir = join(ENTITIES_ROOT, subdir);
    if (!existsSync(dir)) continue;

    const files = readdirSync(dir).filter(f => f.endsWith('.json'));
    for (const file of files) {
      const filePath = join(dir, file);
      try {
        const entity: GraphEntity = JSON.parse(readFileSync(filePath, 'utf-8'));
        const expectedId = file.replace(/\.json$/, '');

        // Check filename ↔ id mismatch
        if (entity.id !== expectedId) {
          loadIssues.push({
            severity: 'error',
            code: 'ENTITY_FILENAME_MISMATCH',
            message: `File "data/entities/${subdir}/${file}" has id "${entity.id}" but filename suggests "${expectedId}"`,
            file: `data/entities/${subdir}/${file}`,
            entityId: entity.id,
          });
        }

        entities.push(entity);
      } catch (e) {
        loadIssues.push({
          severity: 'error',
          code: 'ENTITY_PARSE_ERROR',
          message: `Failed to parse "data/entities/${subdir}/${file}": ${(e as Error).message}`,
          file: `data/entities/${subdir}/${file}`,
        });
      }
    }
  }

  return { entities, loadIssues };
}

function loadRelationFiles(): { files: GraphRelationFile[]; loadIssues: ValidationIssue[] } {
  const files: GraphRelationFile[] = [];
  const loadIssues: ValidationIssue[] = [];

  if (!existsSync(RELATIONS_DIR)) return { files, loadIssues };

  const jsonFiles = readdirSync(RELATIONS_DIR).filter(f => f.endsWith('.json'));
  for (const file of jsonFiles) {
    const filePath = join(RELATIONS_DIR, file);
    const filenameStem = file.replace(/\.json$/, '');
    try {
      const data: GraphRelationFile = JSON.parse(readFileSync(filePath, 'utf-8'));

      // Check filename ↔ entity field mismatch
      if (data.entity !== filenameStem) {
        loadIssues.push({
          severity: 'error',
          code: 'RELATIONS_FILENAME_MISMATCH',
          message: `Relation file "data/relations/by-entity/${file}" has entity "${data.entity}" but filename stem is "${filenameStem}"`,
          file: `data/relations/by-entity/${file}`,
        });
      }

      files.push(data);
    } catch (e) {
      loadIssues.push({
        severity: 'error',
        code: 'RELATION_PARSE_ERROR',
        message: `Failed to parse "data/relations/by-entity/${file}": ${(e as Error).message}`,
        file: `data/relations/by-entity/${file}`,
      });
    }
  }

  return { files, loadIssues };
}

// ── Report helpers ─────────────────────────────────────────────────────────

function printIssue(issue: ValidationIssue): void {
  const prefix = issue.severity === 'error' ? '✗' : issue.severity === 'warning' ? '⚠' : 'ℹ';
  const loc = issue.file ? `  [${issue.file}]` : '';
  console.log(`  ${prefix} [${issue.code}] ${issue.message}${loc}`);
}

interface Finding {
  fingerprint: string;
  severity: string;
  code: string;
  rootCause: string;
  message: string;
  file: string;
}

/** Human-readable root cause, stored in the baseline so reviewers can see why a finding is known. */
function rootCauseOf(issue: ValidationIssue): string {
  const file = issue.file ?? '';
  if (issue.code === 'MISSING_RELATION_SOURCE' && file.startsWith('data/relations/by-entity/studie-')) {
    return 'study-relation-file-without-study-entity';
  }
  if (issue.code === 'MISSING_RELATION_SOURCE') return 'relation-file-without-entity';
  if (issue.code === 'MISSING_RELATION_TARGET') return 'relation-target-not-modelled';
  if (issue.code === 'INVALID_STUDY_ID_FORMAT') return 'inline-study-without-pmid-or-doi';
  if (issue.code === 'MISSING_STUDY_ENTITY') return 'study-entity-migration-pending';
  return 'other';
}

function toFinding(issue: ValidationIssue): Finding {
  const file = issue.file ?? '';
  return {
    fingerprint: `${issue.severity}|${issue.code}|${file}|${issue.message}`,
    severity: issue.severity,
    code: issue.code,
    rootCause: rootCauseOf(issue),
    message: issue.message,
    file,
  };
}

function tally(findings: Finding[]): string {
  const by = new Map<string, number>();
  for (const f of findings) {
    const k = `${f.severity} ${f.code} (${f.rootCause})`;
    by.set(k, (by.get(k) ?? 0) + 1);
  }
  return [...by].sort((a, b) => b[1] - a[1]).map(([k, n]) => `    ${String(n).padStart(4)}  ${k}`).join('\n');
}

// ── Main ───────────────────────────────────────────────────────────────────

function main(): void {
  const verbose = ARGV.includes('--verbose');
  const asJson = ARGV.includes('--json');
  const baselineArg: string | undefined = optionValue(ARGV, '--baseline');
  const updateBaseline = ARGV.includes('--update-baseline');
  const strictBaseline = ARGV.includes('--strict-baseline');
  const log = asJson ? () => {} : console.log;

  log('\n─────────────────────────────────────────────────────');
  log('  MikroScore KG Validator');
  log('─────────────────────────────────────────────────────\n');

  const { entities, loadIssues: entityLoadIssues } = loadEntities();
  const { files: relationFiles, loadIssues: relationLoadIssues } = loadRelationFiles();

  log(`  Loaded ${entities.length} entities from ${ENTITY_TYPE_DIRS.length} directories`);
  log(`  Loaded ${relationFiles.length} relation files\n`);

  const report = validateGraph(entities, relationFiles);
  const allIssues: ValidationIssue[] = [...entityLoadIssues, ...relationLoadIssues, ...report.issues];
  const errors = allIssues.filter(i => i.severity === 'error');
  const warnings = allIssues.filter(i => i.severity === 'warning');
  const findings = allIssues.filter(i => i.severity !== 'info').map(toFinding);

  // ── Baseline handling ────────────────────────────────────────────────────
  if (updateBaseline) {
    if (!baselineArg) {
      console.error('  --update-baseline requires --baseline <file>');
      process.exit(2);
    }
    const file = join(REPO_ROOT, baselineArg);
    writeBaseline(file, {
      tool: 'validate-kg',
      note: 'Known KG findings accepted as a regression baseline. Do not edit by hand: regenerate with `pnpm validate:kg:update-baseline` and review the diff. New findings must be fixed, not added here.',
      counts: { errors: errors.length, warnings: warnings.length },
    }, findings);
    log(`  ✓ Baseline written: ${baselineArg} (${errors.length} error(s), ${warnings.length} warning(s))\n`);
    if (asJson) console.log(JSON.stringify({ updated: baselineArg, errors: errors.length, warnings: warnings.length }));
    return;
  }

  if (baselineArg) {
    let baseline;
    try {
      baseline = readBaseline(join(REPO_ROOT, baselineArg));
    } catch (e) {
      console.error(`  ✗ ${(e as Error).message}`);
      process.exit(2);
    }
    const cmp = compareToBaseline(findings, baseline.entries);
    const newErrors = cmp.added.filter((f: Finding) => f.severity === 'error');
    const newWarnings = cmp.added.filter((f: Finding) => f.severity === 'warning');

    log(`  Baseline: ${baselineArg}`);
    log(`  Current : ${errors.length} error(s), ${warnings.length} warning(s)`);
    log(`  Known   : ${cmp.known} finding(s) accepted by the baseline`);
    log(`  New     : ${newErrors.length} error(s), ${newWarnings.length} warning(s)`);
    log(`  Resolved: ${cmp.resolved.length} baseline entr${cmp.resolved.length === 1 ? 'y' : 'ies'} no longer reported`);
    log('  Policy  : only NEW errors block CI. New warnings are reported but do NOT fail the run.\n');

    if (!asJson) {
      console.log('  Known findings by root cause:');
      console.log(tally(findings.filter(f => !cmp.added.includes(f))) || '    (none)');
      console.log();
      if (verbose) {
        for (const i of allIssues) printIssue(i);
        console.log();
      }
      if (cmp.added.length > 0) {
        console.log(`  NEW FINDINGS (${cmp.added.length}):`);
        for (const f of cmp.added) console.log(`  ${f.severity === 'error' ? '✗' : '⚠'} [${f.code}] ${f.message}${f.file ? `  [${f.file}]` : ''}`);
        console.log();
      }
      if (cmp.resolved.length > 0) {
        console.log(`  RESOLVED baseline entries (${cmp.resolved.length}) — run \`pnpm validate:kg:update-baseline\` to shrink the baseline:`);
        for (const f of cmp.resolved.slice(0, 10)) console.log(`  ✓ [${f.code}] ${f.message}`);
        if (cmp.resolved.length > 10) console.log(`    (${cmp.resolved.length - 10} more)`);
        console.log();
      }
    }

    const fail = newErrors.length > 0 || (strictBaseline && cmp.resolved.length > 0);
    if (asJson) {
      console.log(JSON.stringify({
        errors: errors.length, warnings: warnings.length, known: cmp.known,
        newErrors: newErrors.length, newWarnings: newWarnings.length, resolved: cmp.resolved.length, failed: fail,
        blocking: 'new-errors-only',
      }));
    } else if (newErrors.length > 0) {
      console.log(`  ✗ KG validation FAILED — ${newErrors.length} new error(s) not covered by the baseline\n`);
    } else if (strictBaseline && cmp.resolved.length > 0) {
      console.log('  ✗ KG validation FAILED — baseline is stale (--strict-baseline)\n');
    } else {
      console.log(`  ✓ KG validation passed — no new errors (${errors.length} known error(s), ${warnings.length} known warning(s))\n`);
    }
    if (fail) process.exit(1);
    return;
  }

  // ── No baseline: every error fails ────────────────────────────────────────
  if (errors.length > 0) {
    log(`  ERRORS (${errors.length}):`);
    if (!asJson) for (const issue of errors) printIssue(issue);
    log('');
  }
  if (warnings.length > 0) {
    const byCode = new Map<string, ValidationIssue[]>();
    for (const w of warnings) {
      if (!byCode.has(w.code)) byCode.set(w.code, []);
      byCode.get(w.code)!.push(w);
    }
    log(`  WARNINGS (${warnings.length}):`);
    if (!asJson) {
      for (const [code, group] of byCode) {
        if (group.length === 1 || verbose) {
          for (const w of group) printIssue(w);
        } else {
          console.log(`  ⚠ [${code}] ${group.length} issues — first: ${group[0].message}`);
          console.log(`    (${group.length - 1} more — run with --verbose to see all)`);
        }
      }
    }
    log('');
  }
  if (asJson) {
    console.log(JSON.stringify({ errors: errors.length, warnings: warnings.length, failed: errors.length > 0 }));
  } else if (errors.length === 0 && warnings.length === 0) {
    console.log('  ✓ KG validation passed — no issues found\n');
  } else if (errors.length === 0) {
    console.log(`  ✓ KG validation passed with ${warnings.length} warning(s)\n`);
  } else {
    console.log(`  ✗ KG validation FAILED — ${errors.length} error(s), ${warnings.length} warning(s)\n`);
  }
  if (errors.length > 0) process.exit(1);
}

main();
