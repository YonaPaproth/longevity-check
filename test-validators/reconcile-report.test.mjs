// Invariants of the committed review snapshot (data/reconciliation/wikidata-review-report.json).
// The snapshot is a review queue, not a source of truth; these tests make sure it can never be mistaken for one or
// silently claim approvals. They are offline and read only files in the repository.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { DISQUALIFYING } from '../scripts/lib/reconcile/match.mjs';
import { CSV_COLUMNS } from '../scripts/lib/reconcile/report.mjs';
import { reviewedSlugs } from '../src/lib/external-ids.ts';
import { repo } from './helpers.mjs';

const dir = path.join(repo, 'data/reconciliation');
const report = JSON.parse(fs.readFileSync(path.join(dir, 'wikidata-review-report.json'), 'utf8'));
const csv = fs.readFileSync(path.join(dir, 'wikidata-review-report.csv'), 'utf8');
const matter = createRequire(import.meta.url)('gray-matter');
const sourceSlugs = fs.readdirSync(path.join(repo, 'data/sources/ingredients')).filter((f) => f.endsWith('.yaml')).map((f) => f.replace(/\.yaml$/, '')).sort();

test('snapshot: covers every ingredient dossier exactly once and says it is not an approval', () => {
  assert.equal(report.schema_version, 1);
  assert.match(report.status_note, /NOT APPROVED MAPPINGS/);
  assert.deepEqual(report.rows.map((r) => r.slug), sourceSlugs, 'snapshot and dossiers are out of sync; regenerate with pnpm reconcile:wikidata -- --out data/reconciliation');
  assert.equal(report.mode, 'all');
});

test('snapshot: only the reviewed registry entries are verified, and they are preserved', () => {
  const verified = report.rows.filter((r) => r.review_status === 'verified').map((r) => r.slug).sort();
  assert.deepEqual(verified, reviewedSlugs());
  for (const r of report.rows.filter((x) => x.review_status === 'verified')) {
    assert.ok(r.registry && r.registry.validated === true, `${r.slug}: registry identity must validate`);
    const own = matter(fs.readFileSync(path.join(repo, 'data/sources/ingredients', `${r.slug}.yaml`), 'utf8')).data.meta.external_ids;
    assert.equal(own.wikidata.qid, r.registry.qid, `${r.slug}: the dossier identity equals the registry`);
  }
  for (const r of report.rows.filter((x) => x.review_status !== 'verified')) assert.equal(r.registry, null);
});

test('snapshot: nothing is auto-approved, every exact row is backed by identifiers and has no disqualifying flag', () => {
  for (const r of report.rows) {
    assert.ok(['verified', 'pending-review', 'no-candidate'].includes(r.review_status), `${r.slug}: ${r.review_status}`);
    assert.ok(['exact', 'ambiguous', 'unmatched'].includes(r.match_class));
    if (r.match_class === 'exact') {
      assert.ok(r.candidate && /^Q[1-9][0-9]*$/.test(r.candidate.qid), `${r.slug}: exact needs a candidate`);
      assert.equal(r.candidate.origin, 'identifier', `${r.slug}: exact must come from an identifier, not a label search`);
      assert.ok(r.identifiers.inchikey || r.identifiers.gbif_key, `${r.slug}: exact needs an independent identifier`);
      assert.ok(r.source_urls.length >= 2, `${r.slug}: exact needs source URLs`);
      assert.deepEqual(r.flags.filter((f) => DISQUALIFYING.has(f)), [], `${r.slug}: exact with a disqualifying flag`);
      assert.equal(r.data_status, 'complete');
    }
    if (r.match_class === 'unmatched') assert.equal(r.candidate, null);
    assert.ok(r.rationale.length > 0, `${r.slug}: rationale missing`);
  }
});

test('snapshot: every pending row requires review (no class removes that), verified and candidate-less rows do not', () => {
  for (const r of report.rows) {
    assert.equal(r.review_required, r.review_status === 'pending-review', `${r.slug}: review_required must follow review_status`);
    if (r.review_status !== 'pending-review') assert.deepEqual(r.mandatory_review, []);
    if (r.flags.some((f) => f.startsWith('stereo-'))) assert.ok(r.mandatory_review.includes('stereochemistry') || r.review_status !== 'pending-review', `${r.slug}: stereo flag without review reason`);
    if (r.flags.includes('element-scope')) assert.notEqual(r.match_class, 'exact', `${r.slug}: element scope must not be exact`);
    if (r.flags.includes('stereo-not-stated')) assert.notEqual(r.match_class, 'exact');
  }
  assert.equal(report.summary.review_required, report.rows.filter((r) => r.review_required).length);
});

test('snapshot: the summary matches the rows and no row is left incomplete', () => {
  const count = (f) => report.rows.filter(f).length;
  const s = report.summary;
  assert.equal(s.total, report.rows.length);
  for (const c of ['exact', 'ambiguous', 'unmatched']) assert.equal(s.by_match_class[c] ?? 0, count((r) => r.match_class === c));
  assert.equal(s.incomplete, count((r) => r.data_status === 'incomplete'));
  assert.equal(s.incomplete, 0, 'the committed snapshot must be a complete retrieval');
  assert.equal(s.unresolved, count((r) => r.match_class !== 'exact'));
});

test('snapshot: deterministic content (no timestamps) and a CSV that mirrors the JSON', () => {
  assert.equal(/\b20\d\d-\d\d-\d\dT\d\d:\d\d/.test(JSON.stringify(report)), false, 'no timestamps in the report');
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.ok(csv.length > 0);
  for (const r of report.rows) assert.ok(csv.includes(r.slug), `${r.slug} missing from the CSV`);
});

test('exceptions file is valid and, for now, empty (no duplicate QID has been waved through)', () => {
  const ex = JSON.parse(fs.readFileSync(path.join(dir, 'exceptions.json'), 'utf8'));
  assert.equal(ex.version, 1);
  assert.ok(Array.isArray(ex.duplicate_qid_allowed));
  assert.equal(ex.duplicate_qid_allowed.length, 0);
});
