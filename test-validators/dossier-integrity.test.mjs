// Runs the Python tests of the integrity audit and compares its copy of the
// product verdict with the canonical implementation in src/utils/scoring.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { WEIGHTS, autoVerdict, compositeScore } from '../src/utils/scoring.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/audit-dossier-integrity.py');
const python = (args, input) => spawnSync('python3', ['-B', ...args], { cwd: root, input, encoding: 'utf8', maxBuffer: 1 << 28 });

const available = python(['-c', 'import yaml']).status === 0;
// Never skip silently in CI: without Python and PyYAML these tests fail there.
const skip = !available && !process.env.CI ? 'python3 with PyYAML is not installed' : false;

const KEYS = Object.keys(WEIGHTS);
const canonical = (scores) => {
  const ratings = Object.fromEntries(KEYS.map((k, i) => [k, { score: scores[i] }]));
  return autoVerdict(compositeScore(ratings), ratings.evidenceForIngredient.score);
};
function mirrored(rows) {
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('audit', sys.argv[1])
audit = importlib.util.module_from_spec(spec); spec.loader.exec_module(audit)
keys, rows = json.load(sys.stdin)
print(json.dumps({'weights': dict(audit.SCORE_WEIGHTS), 'verdicts': [audit.computed_verdict(dict(zip(keys, r))) for r in rows]}))`;
  const run = python(['-c', code, script], JSON.stringify([KEYS, rows]));
  assert.equal(run.status, 0, run.stderr);
  return JSON.parse(run.stdout);
}

test('integrity audit: Python tests', { skip }, () => {
  const run = python([path.join(root, 'test-validators/dossier_integrity_test.py')]);
  assert.equal(run.status, 0, run.stderr);
  assert.match(run.stderr, /Ran [1-9]\d* tests/);
});

test('integrity audit: verdict equals scoring.ts for every combination of scores 1 to 10', { skip }, () => {
  const rows = [];
  for (let n = 0; n < 1e5; n++) rows.push([...String(n).padStart(5, '0')].map((d) => Number(d) + 1));
  const { weights, verdicts } = mirrored(rows);
  assert.deepEqual(weights, WEIGHTS);
  const wrong = rows.filter((r, i) => canonical(r) !== verdicts[i]);
  assert.deepEqual(wrong.slice(0, 5), []);
});

test('integrity audit: verdict equals the generated product pages', { skip }, () => {
  const dir = path.join(root, 'src/content/products');
  // Handmade pages without a YAML source state their own verdict; the audit lists them as unchecked.
  const generated = (f) => f.endsWith('.mdx') && existsSync(path.join(root, 'data/sources/products', f.replace(/mdx$/, 'yaml')));
  const products = readdirSync(dir).filter(generated).map((f) => {
    const fm = matter(readFileSync(path.join(dir, f), 'utf8')).data;
    return { f, verdict: fm.verdict, cap: fm.safetyCap?.rule, scores: KEYS.map((k) => fm.ratings[k].score) };
  });
  assert.ok(products.length > 0);
  const { verdicts } = mirrored(products.map((p) => p.scores));
  // The audit mirrors the score only. A product with a safety cap is compared with scoring.ts instead.
  const expected = (p, i) => {
    if (!p.cap) return verdicts[i];
    const ratings = Object.fromEntries(KEYS.map((k, n) => [k, { score: p.scores[n] }]));
    return autoVerdict(compositeScore(ratings), ratings.evidenceForIngredient.score, p.cap);
  };
  assert.deepEqual(products.filter((p, i) => p.verdict !== expected(p, i)).map((p) => p.f), []);
});
