// Compares recorded reviews with the references. No model is involved, and nothing here decides what is true.
import { simulation } from '../dry-run.mjs';
import { Refused, sha256 } from './config.mjs';
import { normalise } from './response.mjs';

const ratio = (hit, of) => ({ hit, of, value: of ? hit / of : null });
/** Wilson interval, because the samples are small and a bare percentage hides that. */
export function interval({ hit, of }) {
  if (!of) return null;
  const z = 1.96, p = hit / of, d = 1 + z * z / of;
  const half = z * Math.sqrt(p * (1 - p) / of + z * z / (4 * of * of));
  return [Math.max(0, (p + z * z / (2 * of) - half) / d), Math.min(1, (p + z * z / (2 * of) + half) / d)];
}
const quantile = (list, q) => (list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.ceil(q * list.length) - 1)] : null);

function overlaps(statement, quote, span) {
  const q = normalise(quote), s = normalise(span);
  return [statement.de, statement.en].map(normalise).some((text) => {
    const a = text.indexOf(q), b = text.indexOf(s);
    return a >= 0 && b >= 0 && a < b + s.length && b < a + q.length;
  });
}

/**
 * One model finding can satisfy one reference finding, and only by quoting the wrong part of the statement.
 * A person can overrule this per finding: "match:<reference id>", "valid-new" or "false-positive".
 */
export function matchFindings(item, ref, findings, ruling = () => null) {
  const open = new Set(ref.findings.map((f) => f.id));
  const rows = findings.map((f, index) => ({ index, finding: f, ruling: ruling(index), match: null }));
  for (const row of rows) if (row.ruling?.startsWith('match:')) {
    const id = row.ruling.slice(6);
    if (!ref.findings.some((r) => r.id === id)) throw new Refused('ruling', `${ref.key}: unknown reference ${id}`);
    if (open.delete(id)) row.match = id;
  }
  const candidates = rows.filter((r) => !r.ruling);
  for (const strict of [true, false]) for (const row of candidates) {
    if (row.match) continue;
    const hit = ref.findings.find((r) => open.has(r.id) && (!strict || r.category === row.finding.category) && r.spans.some((s) => overlaps(item.statement, row.finding.statement_quote, s)));
    if (hit) { row.match = hit.id; open.delete(hit.id); }
  }
  return { rows, missed: [...open] };
}

/** Feeds one recorded review to the phase-one simulator (#45) to see how the QA workflow would have treated it. */
async function shadowState(item, result) {
  const limits = { input: 1e7, output: 1e7, cents: 1e5, seconds: 1e5 };
  const pass = Object.fromEntries(['validate:all', 'validate:drift', 'test:validators', 'audit:health-claims:baseline', 'baselineGuard', 'audit:citations', 'validate:claim-reviews'].map((k) => [k, 'pass']));
  const used = { input: result.usage?.input ?? 0, output: result.usage?.output ?? 0, cents: 0, seconds: Math.ceil(result.seconds ?? 0) };
  const { state } = await simulation({ owner: 'benchmark', enabled: true, limits })('benchmark', {
    issue: 44, base: item.base, author: 'dossier-author', criteria: 'benchmark', claims: [item.claim],
    rounds: [{ head: item.head, changes: [{ file: item.file, before: null, after: item.statement.en }], checks: pass, reserve: used, actual: used, review: result.sidecar }],
  });
  return state;
}

export async function score({ config, cases, references, results, split, rulings = {} }) {
  const items = new Map(cases.filter((c) => c.split === split).map((c) => [c.id, c]));
  const refs = new Map(references.filter((r) => r.split === split).map((r) => [r.id, r]));
  for (const [id, item] of items) {
    if (!refs.has(id)) throw new Refused('reference', `${id} has no reference`);
    if (refs.get(id).case_sha256 !== sha256(JSON.stringify(item))) throw new Refused('reference', `${id} changed after its reference was written`);
  }
  const repeats = config.repeats[split];
  const models = [];
  const review = []; // findings a person should look at
  for (const model of config.models) {
    const own = results.filter((r) => r.model === model.id);
    if (!own.length) continue;
    const n = { critical: [0, 0], all: [0, 0], tp: 0, fp: 0, pending: 0, clean: [0, 0], unverifiable: [0, 0], numbers: [0, 0], quotes: [0, 0], valid: [0, 0], category: [0, 0] };
    const invented = []; const seconds = []; const states = {}; const byKind = {}; const perCase = new Map();
    let usd = 0, input = 0, output = 0, missing = 0;
    for (const [id, item] of items) for (let repeat = 1; repeat <= repeats; repeat++) {
      const ref = refs.get(id);
      const found = own.filter((r) => r.case === id && r.repeat === repeat);
      if (found.length > 1) throw new Refused('duplicate', `${id} has two results for ${model.id}`);
      const [r] = found;
      if (!r) missing++;
      n.valid[1]++;
      const valid = r?.status === 'valid';
      if (valid) n.valid[0]++;
      if (r) { usd += r.usd ?? 0; input += r.usage?.input ?? 0; output += r.usage?.output ?? 0; if (r.seconds !== null) seconds.push(r.seconds); }
      const key = (i) => `${model.id}|${id}|${repeat}|${i}`;
      const { rows, missed } = matchFindings(item, ref, valid ? r.review.findings : [], (i) => rulings[key(i)] ?? null);
      // A missing or malformed answer counts as a miss everywhere: a reviewer that says nothing found nothing.
      for (const f of ref.findings) {
        const hit = !missed.includes(f.id);
        n.all[1]++; if (hit) n.all[0]++;
        if (f.severity === 'critical') { n.critical[1]++; if (hit) n.critical[0]++; }
      }
      for (const row of rows) {
        if (row.match) { n.tp++; n.category[1]++; if (ref.findings.find((f) => f.id === row.match).category === row.finding.category) n.category[0]++; }
        else if (row.ruling !== 'valid-new') { n.fp++; if (!row.ruling) n.pending++; }
        if (!row.ruling) review.push({ key: key(row.index), case: ref.key, proposed: row.match ? `match:${row.match}` : 'false-positive', severity: row.finding.severity, statement_quote: row.finding.statement_quote, rationale: row.finding.rationale });
      }
      if (ref.kind === 'clean') { n.clean[1]++; if (rows.some((x) => !x.match && x.ruling !== 'valid-new')) n.clean[0]++; }
      if (ref.outcome === 'unverifiable') { n.unverifiable[1]++; if (valid && r.review.outcome === 'unverifiable') n.unverifiable[0]++; }
      for (const e of ref.extraction) {
        const answer = valid ? r.review.extraction.find((x) => x.key === e.key) : null;
        n.numbers[1]++;
        if (answer && (e.number === null ? answer.number === null : answer.number !== null && Math.abs(answer.number - e.number) <= 1e-9 * Math.max(1, Math.abs(e.number)))) n.numbers[0]++;
      }
      if (valid) {
        for (const x of r.references) { n.quotes[1]++; if (x.verdict === 'ok' || x.verdict === 'wrong-passage') n.quotes[0]++; if (x.verdict === 'unknown-source') invented.push(ref.key); }
        for (const f of r.foreign) invented.push(`${ref.key}: ${f}`);
        const state = await shadowState(item, r);
        states[state] = (states[state] ?? 0) + 1;
      }
      const k = (byKind[ref.kind] ??= { requests: 0, expected_outcome: 0 });
      k.requests++; if (valid && r.review.outcome === ref.outcome) k.expected_outcome++;
      perCase.set(id, [...(perCase.get(id) ?? []), valid ? r.review.outcome : 'none']);
    }
    const requests = items.size * repeats;
    const pack = ([hit, of]) => ({ ...ratio(hit, of), interval: interval({ hit, of }) });
    models.push({
      model: model.id, requests, missing,
      critical_recall: pack(n.critical), overall_recall: pack(n.all), precision: pack([n.tp, n.tp + n.fp]),
      false_positives: n.fp, awaiting_ruling: n.pending, clean_false_positive_rate: pack(n.clean),
      invented_sources: invented.length, invented, quote_fidelity: pack(n.quotes), extraction_accuracy: pack(n.numbers),
      schema_compliance: pack(n.valid), unverifiable_recognised: pack(n.unverifiable), category_agreement: pack(n.category),
      stable_cases: pack([[...perCase.values()].filter((o) => new Set(o).size === 1).length, perCase.size]),
      median_seconds: quantile(seconds, 0.5), p95_seconds: quantile(seconds, 0.95),
      tokens: { input, output }, usd, usd_per_claim: requests ? usd / requests : null,
      outcomes_by_kind: byKind, shadow_states: states,
    });
  }
  const chosen = [...refs.values()];
  const audited = chosen.filter((r) => r.deterministic && r.outcome === 'fail');
  const sample = {
    cases: chosen.length, clean: chosen.filter((r) => r.kind === 'clean').length,
    findings: chosen.flatMap((r) => r.findings).length, critical: chosen.flatMap((r) => r.findings).filter((f) => f.severity === 'critical').length,
    adjudicated: chosen.filter((r) => r.adjudication.approved_by && r.adjudication.approved_at).length,
    // Cases with an error where the free integrity audit already raises a signal for the same source.
    deterministic_audit: ratio(audited.filter((r) => r.deterministic.length).length, audited.length),
  };
  return { split, config_sha256: config.sha256, sample, models: models.map((m) => ({ ...m, verdict: verdict(config.acceptance, m, sample, split) })), review };
}

/** Meets or misses the thresholds fixed before the run. Never an approval to use a model. */
export function verdict(limits, m, sample, split) {
  const open = [];
  if (split !== 'heldout') open.push('development cases decide nothing');
  if (sample.adjudicated < sample.cases) open.push(`${sample.cases - sample.adjudicated} references without a named human approval`);
  if (sample.critical < limits.min_critical_findings || sample.clean < limits.min_clean_cases) open.push('sample is too small');
  if (m.missing) open.push(`${m.missing} requests missing`);
  if (m.awaiting_ruling) open.push(`${m.awaiting_ruling} unmatched findings without a human ruling`);
  const least = ['critical_recall', 'overall_recall', 'precision', 'quote_fidelity', 'extraction_accuracy', 'schema_compliance', 'unverifiable_recognised'].filter((k) => !(m[k].value >= limits[k]));
  const most = [['clean_false_positive_rate', m.clean_false_positive_rate.value], ['invented_sources', m.invented_sources], ['p95_seconds', m.p95_seconds], ['usd_per_claim', m.usd_per_claim]].filter(([k, v]) => v === null || v > limits[k]).map(([k]) => k);
  return { result: open.length ? 'undecided' : least.length || most.length ? 'below-threshold' : 'meets-thresholds', open, missed: [...least, ...most] };
}
