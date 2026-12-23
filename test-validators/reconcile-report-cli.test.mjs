import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import test from 'node:test';
import { reconcileOne } from '../scripts/lib/reconcile/match.mjs';
import { buildReport, csvCell, CSV_COLUMNS, toCsv } from '../scripts/lib/reconcile/report.mjs';
import { repo, tmpRoot, write } from './helpers.mjs';
import { EMPTY_WORLD, fakeFetch, makeHttp, sources, src } from './reconcile-helpers.mjs';

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const CLI = path.join(repo, 'scripts', 'wikidata-reconcile.mjs');

// ── Report ─────────────────────────────────────────────────────────────────────────────────────────────────────
async function sampleRows() {
  const ctx = sources(makeHttp(fakeFetch(EMPTY_WORLD)));
  return [await reconcileOne(src({ slug: 'b', titleEn: 'Nothing B' }), ctx), await reconcileOne(src({ slug: 'a', titleEn: 'Nothing A' }), ctx)];
}

test('report: rows are sorted, summary counts are consistent and the JSON is byte-identical for identical input', async () => {
  const rows = await sampleRows();
  const meta = { inputsDigest: 'd1', responsesDigest: 'd2', mode: 'all' };
  const one = JSON.stringify(buildReport(rows, meta));
  const two = JSON.stringify(buildReport([...rows].reverse(), meta));
  assert.equal(one, two);
  const report = JSON.parse(one);
  assert.deepEqual(report.rows.map((r) => r.slug), ['a', 'b']);
  assert.equal(report.summary.total, 2);
  assert.equal(report.summary.by_match_class.unmatched, 2);
  assert.match(report.status_note, /NOT APPROVED MAPPINGS/);
  assert.equal(JSON.stringify(report).includes('"generated_at"'), false, 'no wall-clock values in the report');
});

test('report: CSV has the documented columns, one line per dossier, and neutralises spreadsheet formulas', async () => {
  const rows = await sampleRows();
  rows[0].title_en = '=HYPERLINK("http://evil","x")';
  rows[1].rationale = 'multi\nline, with "quotes"';
  const csv = toCsv(rows);
  const lines = csv.trimEnd().split('\n');
  assert.equal(lines[0], CSV_COLUMNS.join(','));
  assert.ok(csv.includes(`"'=HYPERLINK(""http://evil"",""x"")"`), 'formula cell is prefixed with an apostrophe and quoted');
  assert.ok(csv.includes('"multi\nline, with ""quotes"""'));
  assert.equal(csvCell('+1'), "'+1");
  assert.equal(csvCell('-1'), "'-1");
  assert.equal(csvCell('@x'), "'@x");
  assert.equal(csvCell('plain'), 'plain');
  assert.equal(csvCell(null), '');
});

// ── CLI ────────────────────────────────────────────────────────────────────────────────────────────────────────
function fixtureRoot() {
  const root = tmpRoot('rc-cli-');
  write(root, 'data/sources/ingredients/foo.yaml', '---\nid: foo\nmeta:\n  title:\n    en: Foo Bar\n    de: Foo Bar\n  aliases: []\n  category: test\n---\n');
  write(root, 'data/sources/ingredients/baz.yaml', '---\nid: baz\nmeta:\n  title:\n    en: Baz Qux\n    de: Baz Qux\n  aliases: []\n  category: test\n---\n');
  return root;
}

function cli(root, args) {
  const r = spawnSync(process.execPath, ['--import', TSX, CLI, '--root', root, ...args], { cwd: os.tmpdir(), encoding: 'utf8' });
  return { code: r.status, out: `${r.stdout}${r.stderr}` };
}

const listFiles = (dir) => {
  const out = [];
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else out.push(`${path.relative(dir, p)}:${fs.readFileSync(p, 'utf8').length}`);
    }
  };
  walk(dir);
  return out.sort();
};

test('cli: unknown options, unknown slugs and bad concurrency are usage errors', () => {
  const root = fixtureRoot();
  assert.equal(cli(root, ['--force']).code, 2);
  assert.equal(cli(root, ['--slugs', 'nope', '--offline']).code, 2);
  assert.match(cli(root, ['--slugs', 'nope', '--offline']).out, /Unknown slug/);
  assert.equal(cli(root, ['--concurrency', '9', '--offline']).code, 2);
  assert.equal(cli(root, ['--out']).code, 2);
});

test('cli: offline with an empty cache reports rows as incomplete (never as unmatched-and-complete) and exits 1', () => {
  const root = fixtureRoot();
  const out = path.join(root, 'out');
  const r = cli(root, ['--offline', '--out', out, '--cache-dir', path.join(root, 'cache')]);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /could not be retrieved completely/);
  const report = JSON.parse(fs.readFileSync(path.join(out, 'wikidata-review-report.json'), 'utf8'));
  assert.equal(report.summary.incomplete, 2);
  for (const row of report.rows) {
    assert.equal(row.data_status, 'incomplete');
    assert.notEqual(row.match_class, 'exact');
    assert.ok(row.errors.some((e) => /offline: no cache entry/.test(e)));
  }
  assert.ok(fs.existsSync(path.join(out, 'wikidata-review-report.csv')));
  assert.equal(cli(root, ['--offline', '--allow-incomplete', '--out', out, '--cache-dir', path.join(root, 'cache')]).code, 0);
});

test('cli: it is read-only for sources; only the report directory and the cache are written', () => {
  const root = fixtureRoot();
  const before = listFiles(path.join(root, 'data'));
  cli(root, ['--offline', '--allow-incomplete', '--out', path.join(root, 'out'), '--cache-dir', path.join(root, 'cache')]);
  assert.deepEqual(listFiles(path.join(root, 'data')), before);
});

test('cli: an identity in a source that does not match the reviewed registry stops the run (existing validation is reused)', () => {
  const root = fixtureRoot();
  write(root, 'data/sources/ingredients/foo.yaml', '---\nid: foo\nmeta:\n  title:\n    en: Foo\n    de: Foo\n  aliases: []\n  category: test\n  external_ids:\n    wikidata:\n      qid: Q1\n      revision: 1\n      evidence_url: https://example.org/x\n      reviewed_at: 2026-12-01\n      status: verified\n---\n');
  const r = cli(root, ['--offline', '--allow-incomplete', '--out', path.join(root, 'out'), '--cache-dir', path.join(root, 'cache')]);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /do not match the reviewed registry/);
});

test('cli: invalid exception entries are rejected; a mismatching id/file name is rejected', () => {
  const root = fixtureRoot();
  write(root, 'ex.json', { version: 1, duplicate_qid_allowed: [{ qid: 'Q1', slugs: ['only-one'] }] });
  const r = cli(root, ['--offline', '--exceptions', 'ex.json', '--out', path.join(root, 'out'), '--cache-dir', path.join(root, 'cache')]);
  assert.equal(r.code, 2, r.out);
  assert.match(r.out, /Invalid duplicate exception/);

  write(root, 'data/sources/ingredients/baz.yaml', '---\nid: other\nmeta:\n  title:\n    en: B\n    de: B\n  aliases: []\n  category: t\n---\n');
  assert.equal(cli(root, ['--offline']).code, 2);
});

test('cli: duplicate exceptions must list unique, existing slugs and at most one entry per QID', () => {
  const root = fixtureRoot();
  const run = (entries) => {
    write(root, 'ex.json', { version: 1, duplicate_qid_allowed: entries });
    return cli(root, ['--offline', '--allow-incomplete', '--exceptions', 'ex.json', '--out', path.join(root, 'out'), '--cache-dir', path.join(root, 'cache')]);
  };
  assert.match(run([{ qid: 'Q1', slugs: ['foo', 'foo'], reason: 'x' }]).out, /more than once/);
  assert.match(run([{ qid: 'Q1', slugs: ['foo', 'nope'], reason: 'x' }]).out, /unknown slug/);
  assert.match(run([{ qid: 'Q1', slugs: ['foo', 'baz'], reason: 'x' }, { qid: 'Q1', slugs: ['foo', 'baz'], reason: 'y' }]).out, /More than one duplicate exception/);
  assert.equal(run([{ qid: 'Q1', slugs: ['foo', 'baz'], reason: 'x' }]).code, 0);
});
