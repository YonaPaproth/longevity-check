// Runs the Python tests of the integrity audit and compares its copy of the
// product verdict with the canonical implementation in src/utils/scoring.ts.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { SAFETY_CAPS, WEIGHTS, autoVerdict, compositeScore } from '../src/utils/scoring.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const script = path.join(root, 'scripts/audit-dossier-integrity.py');
const python = (args, input) => spawnSync('python3', ['-B', ...args], { cwd: root, input, encoding: 'utf8', maxBuffer: 1 << 28 });

const available = python(['-c', 'import yaml']).status === 0;
// Never skip silently in CI: without Python and PyYAML these tests fail there.
const skip = !available && !process.env.CI ? 'python3 with PyYAML is not installed' : false;

const KEYS = Object.keys(WEIGHTS);
const canonical = (scores, rule) => {
  const ratings = Object.fromEntries(KEYS.map((k, i) => [k, { score: scores[i] }]));
  return autoVerdict(compositeScore(ratings), ratings.evidenceForIngredient.score, rule);
};
// `rules`: the safety rule of each row, or null.
function mirrored(rows, rules = rows.map(() => null)) {
  const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('audit', sys.argv[1])
audit = importlib.util.module_from_spec(spec); spec.loader.exec_module(audit)
keys, rows, rules = json.load(sys.stdin)
print(json.dumps({'weights': dict(audit.SCORE_WEIGHTS), 'verdicts': [audit.computed_verdict(dict(zip(keys, r)), rule=x) for r, x in zip(rows, rules)], 'limits': audit.SAFETY_LIMIT}))`;
  const run = python(['-c', code, script], JSON.stringify([KEYS, rows, rules]));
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

test('integrity audit: safety limits equal scoring.ts for every rule', { skip }, () => {
  const rows = [], rules = [];
  for (const rule of Object.keys(SAFETY_CAPS)) for (let e = 1; e <= 10; e++) for (let s = 1; s <= 10; s++) { rows.push([e, s, s, s, s]); rules.push(rule); }
  const { verdicts, limits } = mirrored(rows, rules);
  assert.deepEqual(limits, { ...SAFETY_CAPS });
  assert.deepEqual(rows.filter((r, i) => canonical(r, rules[i]) !== verdicts[i]), []);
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
  // The Python audit has its own copy of the safety limits, so the pages are checked against a second implementation.
  const { verdicts } = mirrored(products.map((p) => p.scores), products.map((p) => p.cap ?? null));
  assert.deepEqual(products.filter((p, i) => p.verdict !== verdicts[i]).map((p) => p.f), []);
});
