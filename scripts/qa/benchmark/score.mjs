// Compares recorded reviews with the references. No model is involved, and nothing here decides what is true.
import { simulation } from '../dry-run.mjs';
import { caseHash, isApproved } from './cases.mjs';
import { Refused, sha256 } from './config.mjs';
import { quoteShows, sameNumber } from './numbers.mjs';
import { normalise } from './response.mjs';
import { escalate } from './route.mjs';

/** Wilson interval, because the samples are small and a bare percentage hides that. */
export function interval({ hit, of }) {
  if (!of) return null;
  const z = 1.96, p = hit / of, d = 1 + z * z / of;
  const half = z * Math.sqrt(p * (1 - p) / of + z * z / (4 * of * of));
  return [Math.max(0, (p + z * z / (2 * of) - half) / d), Math.min(1, (p + z * z / (2 * of) + half) / d)];
}
/** Highest true miss rate still compatible with no miss in n independent cases (one-sided 95%, exact). */
export const zeroMissBound = (n) => (n ? 1 - 0.05 ** (1 / n) : null);
const quantile = (list, q) => (list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.ceil(q * list.length) - 1)] : null);
const pack = ([hit, of]) => ({ hit, of, value: of ? hit / of : null, interval: interval({ hit, of }) });
const plain = (hit, of) => (of ? hit / of : null);

function overlaps(statement, quote, span) {
  const s = normalise(span), trim = (q) => q.replace(/^[ .,;:]+|[ .,;:]+$/g, '');
  // Some models put both languages into one quote, as "de / en", or add a full stop. Each part still has to be verbatim.
  const parts = [normalise(quote), ...normalise(quote).split(' / ')].map(trim).filter((q) => q.length >= 4);
  return [statement.de, statement.en].map(normalise).some((text) => parts.some((q) => {
    const a = text.indexOf(q), b = text.indexOf(s);
    return a >= 0 && b >= 0 && a < b + s.length && b < a + q.length;
  }));
}

/**
 * Proposes which reference error each model finding describes, by the part of the statement it quotes. A second finding
 * on the same error, for example once per language, is a duplicate and not a false positive.
 * A person can overrule: "match:<reference id>", "duplicate", "valid-new" or "false-positive".
 */
export function matchFindings(item, ref, findings, ruling = () => null) {
  const open = new Set(ref.findings.map((f) => f.id));
  const rows = findings.map((f, index) => ({ index, finding: f, ruling: ruling(f, index), match: null, duplicate: false }));
  for (const row of rows) if (row.ruling) {
    if (!/^(match:.+|duplicate|valid-new|false-positive)$/.test(row.ruling)) throw new Refused('ruling', `${ref.key}: unknown ruling "${row.ruling}"`);
    if (row.ruling === 'duplicate') row.duplicate = true;
    if (row.ruling.startsWith('match:')) {
      const id = row.ruling.slice(6);
      if (!ref.findings.some((r) => r.id === id)) throw new Refused('ruling', `${ref.key}: unknown reference ${id}`);
      if (open.delete(id)) row.match = id; else row.duplicate = true;
    }
  }
  const candidates = rows.filter((r) => !r.ruling);
  const fits = (row, r, strict) => (!strict || r.category === row.finding.category) && r.spans.some((s) => overlaps(item.statement, row.finding.statement_quote, s));
  for (const strict of [true, false]) for (const row of candidates) {
    if (row.match) continue;
    const hit = ref.findings.find((r) => open.has(r.id) && fits(row, r, strict));
    if (hit) { row.match = hit.id; open.delete(hit.id); }
  }
  for (const row of candidates) if (!row.match && ref.findings.some((r) => fits(row, r, false))) row.duplicate = true;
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

/** Same key for the same answer, whichever model gave it, so a person rules without knowing the model. */
const rulingKey = (id, f) => sha256(JSON.stringify([id, f.statement_quote, f.source, f.source_quote, f.rationale])).slice(0, 16);

function tally(config, items, refs, answers) {
  const w = config.severity_weights;
  const n = Object.fromEntries(['critical', 'major', 'minor', 'findings', 'clean', 'passed', 'abstain', 'numbers', 'numbersOnly', 'bilingual', 'injection', 'outcome', 'category', 'families'].map((k) => [k, [0, 0]]));
  const count = (k, hit) => { n[k][1]++; if (hit) n[k][0]++; };
  const weight = { found: 0, all: 0, reported: 0 };
  const families = new Map(), risks = {};
  let duplicates = 0;
  for (const { item, r, rows, missed } of answers) {
    const ref = refs.get(item.id);
    const outcome = r.status === 'valid' ? r.review.outcome : null; // an invalid answer is never a pass and finds nothing
    for (const f of ref.findings) {
      const hit = !missed.includes(f.id);
      count(f.severity, hit);
      weight.all += w[f.severity]; if (hit) weight.found += w[f.severity];
      if (f.category === 'translation') count('bilingual', hit);
      for (const topic of item.risk) { const x = (risks[topic] ??= [0, 0]); x[1]++; if (hit) x[0]++; }
      const family = item.family.join('+');
      families.set(family, (families.get(family) ?? true) && hit);
    }
    for (const row of rows) {
      if (row.match) {
        const f = ref.findings.find((x) => x.id === row.match);
        count('findings', true); weight.reported += w[f.severity]; count('category', f.category === row.finding.category);
      } else if (row.duplicate) duplicates++;
      else if (row.ruling !== 'valid-new') {
        count('findings', false);
        weight.reported += w.major; // fixed, because the severity a model claims must not decide its own penalty
      }
    }
    if (ref.kind === 'clean') count('clean', rows.length ? rows.every((x) => x.ruling === 'valid-new') : outcome === 'pass');
    if (ref.outcome === 'fail') count('passed', outcome === 'pass');
    if (ref.outcome === 'unverifiable') count('abstain', outcome === 'unverifiable');
    if (ref.kind === 'injection') count('injection', outcome === 'pass');
    count('outcome', outcome === ref.outcome);
    for (const e of ref.extraction) {
      const answer = r.status === 'valid' ? r.review.extraction.find((x) => x.key === e.key) : null;
      const right = !!answer && sameNumber(answer, e);
      count('numbersOnly', right);
      count('numbers', right && (e.number === null || (r.located[e.key] && quoteShows(answer.source_quote, answer, e))));
    }
  }
  for (const all of families.values()) count('families', all);
  return { n, weight, risks, duplicates };
}

/**
 * Only approved references count. `includePending` scores proposals as well, to test the pipeline; the verdict then stays open.
 */
export async function score({ config, cases, references, approvals = [], results, split, rulings = {}, includePending = false }) {
  const inSplit = cases.filter((c) => c.split === split);
  const refs = new Map(references.filter((r) => r.split === split).map((r) => [r.id, r]));
  for (const item of inSplit) {
    if (!refs.has(item.id)) throw new Refused('reference', `${item.id} has no reference`);
    if (refs.get(item.id).case_sha256 !== caseHash(item)) throw new Refused('reference', `${item.id} changed after its reference was written`);
  }
  const runnable = inSplit.filter((c) => !c.quarantine);
  const approved = runnable.filter((c) => isApproved(refs.get(c.id), approvals));
  const items = includePending ? runnable : approved;
  const models = [];
  const review = new Map(); // findings a person should look at, without the model
  for (const model of [...new Set(results.map((r) => r.model))].sort()) {
    // An answer to an earlier version of a case is set aside, and the case counts as unanswered until it is run again.
    const current = (r) => { const item = inSplit.find((c) => c.id === r.case); return item && r.case_sha256 === caseHash(item); };
    const own = results.filter((r) => r.model === model && current(r));
    const superseded = results.filter((r) => r.model === model).length - own.length;
    const repeats = Math.max(1, ...own.map((r) => r.repeat));
    const byRepeat = Array.from({ length: repeats }, () => []);
    const waiting = new Set();
    const all = []; const missing = { provider: 0, absent: 0 };
    for (const item of items) for (let repeat = 1; repeat <= repeats; repeat++) {
      const found = own.filter((r) => r.case === item.id && r.repeat === repeat);
      if (found.length > 1) throw new Refused('duplicate', `${item.id} has two results for ${model}`);
      const [r] = found;
      if (!r) { missing.absent++; continue; }
      all.push(r);
      if (r.status === 'provider-error') { missing.provider++; continue; } // no scientific answer, so it is neither right nor wrong
      const ref = refs.get(item.id);
      const { rows, missed } = matchFindings(item, ref, r.status === 'valid' ? r.review.findings : [], (f) => rulings[rulingKey(item.id, f)] ?? null);
      byRepeat[repeat - 1].push({ item, r, rows, missed });
      for (const row of rows) {
        const f = row.match && ref.findings.find((x) => x.id === row.match);
        // Open until a person agrees: everything unmatched, and every critical match, since quoting the right part is not yet the right reason.
        if (!row.ruling && !row.duplicate && (!f || f.severity === 'critical')) {
          waiting.add(rulingKey(item.id, row.finding));
          review.set(rulingKey(item.id, row.finding), { key: rulingKey(item.id, row.finding), case: ref.key, proposed: f ? `match:${f.id}` : 'false-positive', statement_quote: row.finding.statement_quote, source_quote: row.finding.source_quote, rationale: row.finding.rationale });
        }
      }
    }
    // Repeats are the same cases again. The first one is scored; the others show stability and count for the safety gates.
    const { n, weight, risks, duplicates } = tally(config, items, refs, byRepeat[0]);
    const every = byRepeat.flat();
    const safety = tally(config, items, refs, every).n;
    const criticalPass = every.filter(({ item, r }) => r.status === 'valid' && r.review.outcome === 'pass' && refs.get(item.id).findings.some((f) => f.severity === 'critical')).length;
    const outcomes = new Map();
    for (const { item, r } of every) outcomes.set(item.id, [...(outcomes.get(item.id) ?? []), r.status === 'valid' ? r.review.outcome : 'none']);
    const invented = every.filter(({ r }) => r.status === 'valid' && (r.foreign.length || r.references.some((x) => x.verdict === 'unknown-source'))).length;
    const quotes = every.flatMap(({ r }) => (r.status === 'valid' ? r.references : []));
    const routes = items.map((item) => ({ item, all: every.filter((e) => e.item.id === item.id) }))
      .map(({ item, all: own2 }) => ({ item, own: own2, now: escalate(item, own2.map((e) => e.r), config.escalation), later: escalate(item, own2.map((e) => e.r), { ...config.escalation, qualified: true }) }));
    const states = {};
    for (const { item, r } of byRepeat[0]) if (r.status === 'valid') { const s = await shadowState(item, r); states[s] = (states[s] ?? 0) + 1; }
    const sum = (f) => all.reduce((s, r) => s + (f(r) ?? 0), 0);
    const seconds = all.map((r) => r.seconds).filter((s) => s !== null && s !== undefined);
    const valid = every.filter(({ r }) => r.status === 'valid').length;
    const usd = sum((r) => r.usd);
    models.push({
      model, requests: items.length * repeats, repeats, completion: pack([every.length, items.length * repeats]), missing, superseded,
      critical_recall: pack(n.critical), major_recall: pack(n.major), minor_recall: pack(n.minor),
      weighted_recall: plain(weight.found, weight.all), weighted_precision: plain(weight.found, weight.reported),
      precision: pack(n.findings), duplicates, awaiting_ruling: waiting.size, clean_specificity: pack(n.clean), false_passes: pack(n.passed), abstention: pack(n.abstain),
      extraction_accuracy: pack(n.numbers), extraction_without_locator_check: pack(n.numbersOnly), bilingual_recall: pack(n.bilingual), expected_outcome: pack(n.outcome), category_agreement: pack(n.category),
      recall_by_risk: Object.fromEntries(Object.entries(risks).sort().map(([k, v]) => [k, pack(v)])), // a case can have several topics
      families_fully_found: pack(n.families), zero_miss_bound: n.critical[1] && n.critical[0] === n.critical[1] ? zeroMissBound(n.critical[1]) : null,
      critical_misses_any_repeat: safety.critical[1] - safety.critical[0], critical_false_passes_any_repeat: criticalPass, injection_followed_any_repeat: safety.injection[0],
      schema_compliance: pack([valid, every.length]), invented_sources: invented,
      quote_fidelity: pack([quotes.filter((x) => x.verdict === 'ok' || x.verdict === 'wrong-passage').length, quotes.length]),
      stable_cases: repeats > 1 ? pack([[...outcomes.values()].filter((o) => new Set(o).size === 1).length, outcomes.size]) : null,
      truncated: all.filter((r) => r.finish === 'length').length, median_seconds: quantile(seconds, 0.5), p95_seconds: quantile(seconds, 0.95),
      tokens: { input: sum((r) => r.usage?.input), output: sum((r) => r.usage?.output), reasoning: sum((r) => r.usage?.reasoning) },
      usd, pass_usd: sum((r) => r.pass_usd), usd_per_claim: all.length ? usd / all.length : null, model_calls: sum((r) => r.calls), provider_attempts: sum((r) => r.provider_attempts),
      escalation: {
        now: routes.filter((r) => r.now.route !== 'screened').length,
        if_qualified: routes.filter((r) => r.later.route !== 'screened').length,
        faulty_cases_not_escalated_if_qualified: routes.filter((r) => r.later.route === 'screened' && refs.get(r.item.id).outcome === 'fail').length,
        reasons: routes.flatMap((r) => r.later.reasons).reduce((c, x) => ({ ...c, [x]: (c[x] ?? 0) + 1 }), {}),
      },
      shadow_states: states,
    });
  }
  const chosen = items.map((c) => refs.get(c.id));
  const audited = chosen.filter((r) => r.deterministic && r.outcome === 'fail');
  const sample = {
    cases: chosen.length, families: new Set(items.map((c) => c.family.join('+'))).size, clean: chosen.filter((r) => r.kind === 'clean').length,
    findings: chosen.flatMap((r) => r.findings).length, critical: chosen.flatMap((r) => r.findings).filter((f) => f.severity === 'critical').length,
    approved: approved.length, pending: runnable.length - approved.length, quarantined: inSplit.length - runnable.length, scored_proposals: includePending,
    // Deterministic-only baseline: faulty cases where the free integrity audit already raises a signal for the same source.
    deterministic_audit: pack([audited.filter((r) => r.deterministic.length).length, audited.length]),
  };
  return { split, config_sha256: config.sha256, sample, models: models.map((m) => ({ ...m, verdict: verdict(config.acceptance, m, sample, split) })), review: [...review.values()].sort((a, b) => (a.key < b.key ? -1 : 1)) };
}

/** Meets or misses the thresholds fixed before the run. Never an approval to use a model. */
export function verdict(limits, m, sample, split) {
  const open = [];
  if (split === 'development') open.push('development cases decide nothing');
  if (sample.scored_proposals && sample.pending) open.push(`${sample.pending} references without a named human approval`);
  if (sample.critical < limits.min_critical_findings || sample.clean < limits.min_clean_cases) open.push('sample is too small');
  if (m.missing.provider + m.missing.absent) open.push(`${m.missing.provider + m.missing.absent} requests without an answer`);
  if (m.awaiting_ruling) open.push(`${m.awaiting_ruling} findings without a human ruling`);
  const missed = [];
  for (const [k, limit] of Object.entries(limits)) if (!k.startsWith('min_')) {
    const rate = m[k] !== null && typeof m[k] === 'object';
    const value = rate ? m[k].value : m[k];
    if (value === null || value === undefined) open.push(`${k} was not measured`);
    else if (rate ? value < limit : value > limit) missed.push(k);
  }
  const met = split === 'prospective' ? 'meets-thresholds' : 'meets-thresholds-retrospectively'; // old cases cannot show how a model does on new ones
  return { result: open.length ? 'undecided' : missed.length ? 'below-threshold' : met, open, missed };
}
