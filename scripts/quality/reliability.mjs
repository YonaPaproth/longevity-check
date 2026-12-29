// Reliability of a review system over repeated runs, and the planning numbers of docs/quality/reliability.md. Pure functions, no calls.
import { z } from 'zod';
import { clusterInterval, rate } from './metrics.mjs';

const choose = (n, k) => { let r = 1; for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i; return k > n ? 0 : r; };
const check = (c, n, k) => { if (![c, n, k].every(Number.isInteger) || c < 0 || c > n || k < 1 || k > n) throw new Error('needs whole numbers with 0 <= successes <= runs and 1 <= k <= runs'); };
/** Chance that at least one of k runs succeeds. Unbiased from n runs; k > n is refused, because it would be an extrapolation. */
export const passAtK = (c, n, k) => { check(c, n, k); return 1 - choose(n - c, k) / choose(n, k); };
/** Chance that all k runs succeed. Unbiased; (c/n)^k would be too high. */
export const passAllK = (c, n, k) => { check(c, n, k); return choose(c, k) / choose(n, k); };

const groupBy = (list, key) => [...Map.groupBy(list, key).values()];
/** Mean over cases with a 95% interval that draws whole dossiers. */
function mean(rows, value) {
  const groups = groupBy(rows, (r) => r.dossier).map((g) => ({ hit: g.reduce((s, r) => s + value(r), 0), of: g.length }));
  return { value: rows.reduce((s, r) => s + value(r), 0) / rows.length, interval: clusterInterval(groups) };
}
/** cases: [{ case, dossier, runs: [true, false, …] }] in the order of the runs. A technical failure is a failed run, never a missing one. */
export function reliability(cases, k) {
  const n = cases[0]?.runs.length;
  if (!n || cases.some((c) => c.runs.length !== n || c.runs.some((r) => typeof r !== 'boolean'))) throw new Error('every case needs the same number of runs, each true or false');
  const wins = (c) => c.runs.filter(Boolean).length;
  return {
    cases: cases.length, dossiers: new Set(cases.map((c) => c.dossier)).size, runs: n, k,
    first_attempt: mean(cases, (c) => Number(c.runs[0])),
    pass_1: mean(cases, (c) => wins(c) / n), pass_at_k: mean(cases, (c) => passAtK(wins(c), n, k)), pass_all_k: mean(cases, (c) => passAllK(wins(c), n, k)),
    always: rate(cases.filter((c) => wins(c) === n).length, cases.length), never: rate(cases.filter((c) => wins(c) === 0).length, cases.length), sometimes: rate(cases.filter((c) => wins(c) > 0 && wins(c) < n).length, cases.length),
  };
}
/** Mean squared distance between stated confidence (0 to 1) and result. `base` is what always stating the average would score. */
export function brier(items) {
  const avg = (f) => items.reduce((s, x) => s + f(x), 0) / items.length, p = avg((x) => Number(x.right));
  return { score: avg((x) => (x.confidence - Number(x.right)) ** 2), base: p * (1 - p) };
}

/**
 * True rate behind the rate an imperfect evaluator reports (Rogan and Gladen 1978), with a delta-method interval.
 * sensitivity: true successes it accepts. specificity: true failures it rejects. Both from human-labelled answers of the SAME system.
 */
export function correctedRate(accepted, sensitivity, specificity) {
  const p = accepted.hit / accepted.of, se = sensitivity.hit / sensitivity.of, sp = specificity.hit / specificity.of, j = se + sp - 1;
  if (j <= 0) throw new Error('the evaluator is no better than chance, so nothing can be corrected');
  const raw = (p + sp - 1) / j, v = (x, n) => (x * (1 - x)) / n, clip = (x) => Math.min(1, Math.max(0, x));
  const half = (1.96 / j) * Math.sqrt(v(p, accepted.of) + raw ** 2 * v(se, sensitivity.of) + (1 - raw) ** 2 * v(sp, specificity.of));
  return { value: clip(raw), interval: [clip(raw - half), clip(raw + half)], half };
}

// Cells are named model + workflow: base or frontier model, single call or evidence-first.
export const CELLS = ['base_single', 'base_evidence', 'frontier_single', 'frontier_evidence'];
export const CONTRASTS = {
  model: (c) => (c.frontier_single + c.frontier_evidence - c.base_single - c.base_evidence) / 2,
  workflow: (c) => (c.base_evidence + c.frontier_evidence - c.base_single - c.frontier_single) / 2,
  interaction: (c) => c.frontier_evidence - c.frontier_single - c.base_evidence + c.base_single,
};
/** rows: [{ case, dossier, cells: { base_single: share of successful runs, … } }]. Every case needs all four cells. */
export function factorial(rows) {
  if (rows.some((r) => CELLS.some((c) => !Number.isFinite(r.cells[c])))) throw new Error('a case without all four cells cannot be compared');
  return Object.fromEntries(Object.entries(CONTRASTS).map(([name, f]) => [name, mean(rows, (r) => f(r.cells))]));
}

function randomiser(seed) {
  let s = seed >>> 0;
  const u = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  return { u, normal: () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()) };
}
const logistic = (x) => 1 / (1 + Math.exp(-x));
/** Intercept that gives the wanted average success when cases differ in difficulty with this spread. */
function intercept(target, sd) {
  const average = (a) => { let s = 0, w = 0; for (let z = -4; z <= 4; z += 0.1) { const d = Math.exp((-z * z) / 2); s += d * logistic(a + sd * z); w += d; } return s / w; };
  let low = -15, high = 15;
  for (let i = 0; i < 50; i++) { const mid = (low + high) / 2; if (average(mid) < target) low = mid; else high = mid; }
  return low;
}
/**
 * Simulated chance to detect each contrast (two-sided). `sd` are assumed spreads on the logit scale: dossier, case, and case within one
 * cell (a case that is hard only for one system). They are guesses until the pilot has measured them.
 */
export function power({ cells, cases, runs, per_dossier: size, sd, draws = 1500, seed = 1, contrasts: tested = CONTRASTS, alpha = 0.05 }) {
  const contrasts = Object.keys(tested), [z, slope] = { 0.05: [1.96, 2.4], 0.025: [2.2414, 3.4] }[alpha]; // z + slope / df is close to the t quantile
  const { u, normal } = randomiser(seed), total = Math.hypot(sd.dossier, sd.case, sd.cell), at = Object.fromEntries(CELLS.map((c) => [c, intercept(cells[c], total)]));
  const found = Object.fromEntries(contrasts.map((c) => [c, 0])), groups = Math.ceil(cases / size);
  for (let d = 0; d < draws; d++) {
    const sums = Object.fromEntries(contrasts.map((c) => [c, []]));
    for (let g = 0, left = cases; g < groups; g++) {
      const shared = sd.dossier * normal(), m = Math.min(size, left), sum = Object.fromEntries(contrasts.map((c) => [c, 0]));
      left -= m;
      for (let i = 0; i < m; i++) {
        const own = shared + sd.case * normal(), got = {};
        for (const c of CELLS) { const p = logistic(at[c] + own + sd.cell * normal()); let hit = 0; for (let r = 0; r < runs; r++) if (u() < p) hit++; got[c] = hit / runs; }
        for (const c of contrasts) sum[c] += tested[c](got);
      }
      for (const c of contrasts) sums[c].push(sum[c]);
    }
    for (const c of contrasts) {
      const x = sums[c], avg = x.reduce((s, y) => s + y, 0) / groups, sd2 = x.reduce((s, y) => s + (y - avg) ** 2, 0) / (groups - 1);
      if (sd2 > 0 && Math.abs(avg) / Math.sqrt(sd2 / groups) > z + slope / (groups - 1)) found[c]++;
    }
  }
  return Object.fromEntries(contrasts.map((c) => [c, found[c] / draws]));
}

const usd = (price, tokens) => (tokens.input * price.input + tokens.output * price.output) / 1e6;
/** Cost of every stage at list price for the low, planned and high assumption about output tokens. */
export function costs(plan) {
  const model = Object.fromEntries(plan.models.map((m) => [m.id, m]));
  return plan.stages.map((s) => {
    const total = { id: s.id, name: s.name, calls: 0, low: 0, planned: 0, high: 0 };
    for (const a of s.arms) for (const id of a.models) {
      const m = model[id] ?? model[plan.assumed_frontier], w = plan.workflows[a.workflow], runs = a.items * a.runs;
      total.calls += runs * w.calls;
      for (const k of ['low', 'planned', 'high']) total[k] += runs * usd(m.usd_per_million, { input: plan.measured.input * w.input, output: plan.measured.output * w.output * plan.output_factor[m.tier][k] });
    }
    return total;
  });
}
/** Hours of human work: two people judge each item, a share needs settling by both. */
export const humanHours = ({ items, minutes, disputed, settle }) => (items * 2 * minutes + items * disputed * 2 * settle) / 60;

const text = z.string().trim().min(1), hash = z.string().regex(/^[a-f0-9]{64}$/), amount = z.number().min(0);
/** One run of one case by one system. Private: it holds answers. Only counts leave it. */
export const trace = z.strictObject({
  version: z.literal(1), run: text, case_sha256: hash, repeat: z.int().min(1), started_at: z.iso.datetime(),
  system: z.strictObject({ model: text, served_model: text.nullable(), provider: text.nullable(), catalog_sha256: hash, prompt_sha256: hash, config_sha256: hash, workflow: text, workflow_commit: z.string().regex(/^[a-f0-9]{40}$/) }),
  steps: z.array(z.strictObject({
    n: z.int().min(1), kind: z.enum(['model', 'search', 'open', 'check']), input_sha256: hash, output_sha256: hash.nullable(), status: z.enum(['ok', 'error', 'timeout', 'empty', 'refused']),
    injected_fault: text.nullable(), retry_of: z.int().min(1).nullable(), tokens: z.strictObject({ input: z.int().min(0), output: z.int().min(0), reasoning: z.int().min(0) }).nullable(), usd: amount.nullable(), seconds: amount,
  })).min(1),
  outcome: z.strictObject({ status: z.enum(['valid', 'malformed', 'provider-error', 'stopped']), verdict: z.enum(['pass', 'fail', 'unverifiable']).nullable(), confidence: z.number().min(0).max(1).nullable() }),
}).refine((t) => (t.outcome.status === 'valid') === (t.outcome.verdict !== null), 'only a valid answer has a verdict')
  .refine((t) => t.steps.every((s, i) => s.n === i + 1 && (s.retry_of === null || s.retry_of < s.n)), 'steps are numbered in order and a retry names an earlier step');

/** What changed between two traces of the same case. Any entry means the earlier qualification does not carry over. */
export const systemChanges = (a, b) => Object.keys(a.system).filter((k) => a.system[k] !== b.system[k]);
