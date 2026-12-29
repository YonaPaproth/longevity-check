// Repeated runs, evaluator correction and planning numbers (docs/quality/reliability.md).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { reliabilityTables } from '../scripts/quality/cli.mjs';
import * as r from '../scripts/quality/reliability.mjs';

const root = path.resolve(import.meta.dirname, '..');
const near = (a, b, d = 0.001) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);
const plan = JSON.parse(fs.readFileSync(path.join(root, 'data/quality/reliability-plan.json'), 'utf8'));

test('pass@k and pass^k are unbiased and never extrapolate', () => {
  for (const [p, n, k] of [[0.3, 5, 3], [0.8, 4, 2], [0.5, 3, 3]]) {
    let any = 0, all = 0;
    for (let mask = 0; mask < 2 ** n; mask++) { const c = [...mask.toString(2)].filter((x) => x === '1').length, w = p ** c * (1 - p) ** (n - c); any += w * r.passAtK(c, n, k); all += w * r.passAllK(c, n, k); }
    near(any, 1 - (1 - p) ** k, 1e-9); near(all, p ** k, 1e-9);
  }
  assert.ok(r.passAllK(4, 5, 3) < 0.8 ** 3);
  for (const bad of [[2, 3, 4], [4, 3, 2], [1, 3, 0], [-1, 3, 1]]) { assert.throws(() => r.passAtK(...bad)); assert.throws(() => r.passAllK(...bad)); }
});

test('reliability separates always, sometimes and never', () => {
  const c = (dossier, ...runs) => ({ case: `${dossier}-${runs}`, dossier, runs });
  const x = r.reliability([c('a', true, true, true), c('a', false, true, true), c('b', false, false, false), c('c', true, true, true)], 3);
  assert.deepEqual([x.first_attempt.value, x.pass_all_k.value, x.pass_at_k.value, x.always.hit, x.sometimes.hit, x.never.hit, x.dossiers], [0.5, 0.5, 0.75, 2, 1, 1, 3]);
  near(x.pass_1.value, 8 / 12);
  assert.throws(() => r.reliability([c('a', true, true), c('b', true)], 1)); // a missing run is not dropped silently
  assert.throws(() => r.reliability([c('a', true, null)], 1));
});

test('confidence is compared with always stating the average', () => {
  const x = r.brier([{ confidence: 1, right: true }, { confidence: 1, right: false }, { confidence: 0.5, right: true }, { confidence: 0.5, right: false }]);
  near(x.score, 0.375); near(x.base, 0.25);
});

test('the evaluator correction removes the bias and carries its uncertainty', () => {
  const of = (hit, n) => ({ hit, of: n });
  const published = r.correctedRate(of(4350, 5000), of(970, 1000), of(650, 1000)); // judge 0.87, sensitivity 0.97, false acceptance 0.35
  near(published.value, 0.839);
  near(r.correctedRate(of(80, 100), of(50, 50), of(50, 50)).value, 0.8);
  assert.ok(r.correctedRate(of(80, 100), of(18, 20), of(18, 20)).half > r.correctedRate(of(80, 100), of(180, 200), of(180, 200)).half);
  assert.throws(() => r.correctedRate(of(80, 100), of(10, 20), of(10, 20)));
});

test('the 2 × 2 contrasts separate model, workflow and interaction', () => {
  const row = (dossier, a, b, c, d) => ({ case: dossier, dossier, cells: { base_single: a, base_evidence: b, frontier_single: c, frontier_evidence: d } });
  const x = r.factorial([row('a', 0.2, 0.4, 0.5, 0.9), row('b', 0.2, 0.4, 0.5, 0.9)]);
  near(x.model.value, 0.4); near(x.workflow.value, 0.3); near(x.interaction.value, 0.2);
  assert.throws(() => r.factorial([row('a', 0.2, 0.4, 0.5, undefined)]));
});

test('the simulation keeps its error rate and gains from cases', () => {
  const same = Object.fromEntries(r.CELLS.map((c) => [c, 0.8])), up = { ...same, frontier_single: 0.9, frontier_evidence: 0.9 };
  for (const sd of Object.values(plan.power.sd)) {
    for (const v of Object.values(r.power({ cells: same, cases: 80, runs: 3, per_dossier: 2, sd }))) assert.ok(v < 0.08, `${v}`);
    const [few, many] = [40, 120].map((cases) => r.power({ cells: up, cases, runs: 3, per_dossier: 2, sd, draws: 500 }).model);
    assert.ok(many > few);
  }
});

test('a trace keeps versions, order and retries, and a changed system is noticed', () => {
  const h = 'a'.repeat(64), step = { n: 1, kind: 'open', input_sha256: h, output_sha256: null, status: 'timeout', injected_fault: 'timeout', retry_of: null, tokens: null, usd: null, seconds: 3 };
  const t = { version: 1, run: 'x', case_sha256: h, repeat: 1, started_at: '2027-01-01T10:00:00Z', system: { model: 'm', served_model: 'm', provider: 'p', catalog_sha256: h, prompt_sha256: h, config_sha256: h, workflow: 'single', workflow_commit: 'b'.repeat(40) }, steps: [step, { ...step, n: 2, status: 'ok', output_sha256: h, injected_fault: null, retry_of: 1 }], outcome: { status: 'valid', verdict: 'pass', confidence: 0.9 } };
  assert.ok(r.trace.parse(t));
  assert.throws(() => r.trace.parse({ ...t, steps: [{ ...step, retry_of: 1 }] }));
  assert.throws(() => r.trace.parse({ ...t, outcome: { ...t.outcome, status: 'malformed' } }));
  assert.throws(() => r.trace.parse({ ...t, answer: 'text' }));
  assert.deepEqual(r.systemChanges(t, t), []);
  assert.deepEqual(r.systemChanges(t, { ...t, system: { ...t.system, served_model: 'm-2' } }), ['served_model']);
});

test('the plan is unapproved and the documentation shows its numbers', () => {
  assert.equal(plan.approved_by, null);
  const doc = fs.readFileSync(path.join(root, 'docs/quality/reliability.md'), 'utf8').replace(/\r\n/g, '\n');
  for (const [name, table] of Object.entries(reliabilityTables(root))) assert.ok(doc.includes(table), `${name}: run \`pnpm quality reliability\` and update docs/quality/reliability.md`);
});
