// Puts the single findings of all reviewers side by side. Agreement is counted, never treated as proof: only a person's
// decision makes a finding verified. Pure functions, nothing is written here.
import { sha256 } from '../benchmark/config.mjs';
import { normalise } from '../benchmark/response.mjs';

const RANK = { critical: 0, major: 1, minor: 2 };
export const worst = (list) => [...list].sort((a, b) => RANK[a] - RANK[b])[0] ?? null;
/** The key covers who said what about which version of the claim and evidence, so a changed claim gets new keys. */
export const findingKey = (binding, index, f) => `f-${sha256(JSON.stringify([binding, index, f.statement_quote, f.source_quote, f.rationale])).slice(0, 12)}`;

const touches = (texts, a, b) => texts.map(normalise).some((t) => {
  const [x, y] = [a, b].map((q) => { const v = normalise(q); return v.length < 4 ? -1 : t.indexOf(v); });
  return x >= 0 && y >= 0 && x < y + normalise(b).length && y < x + normalise(a).length;
});
const numbers = (quote) => [...new Set(normalise(quote).match(/\d+(?:[.,]\d+)*/g) ?? [])].map((n) => n.replace(',', '.')).sort().join(' ');
/** One reviewer may quote the German text and the other the English one: then the same numbers mark the same words. */
const translated = ({ de, en }, a, b) => {
  const only = (quote) => { const [x, y] = [de, en].map((t) => touches([t], quote, quote)); return x === y ? null : x ? 'de' : 'en'; };
  const [x, y] = [only(a), only(b)];
  return Boolean(x && y && x !== y && numbers(a) && numbers(a) === numbers(b));
};
/** How many of three signs agree: the same words of the statement, the same words of the source, the same kind of error. */
function signs(item, a, b) {
  const passage = item.sources.find((s) => s.id === a.source)?.passages.find((p) => p.id === a.passage)?.text ?? '';
  const source = a.source === b.source && a.passage === b.passage && touches([passage], a.source_quote, b.source_quote);
  const words = touches([item.statement.de, item.statement.en], a.statement_quote, b.statement_quote) || translated(item.statement, a.statement_quote, b.statement_quote);
  return [words, source, a.category === b.category].filter(Boolean).length;
}
/** Two of three have to agree. */
export const sameError = (item, a, b) => signs(item, a, b) >= 2;

/**
 * Groups findings about one statement. An independent checker or a person can join two groups with `same_as`.
 * The findings of the frontier (`first`) are grouped on their own. A finding of a low-cost model then joins the group it fits
 * best, but it never makes one group out of two of them.
 */
export function group(item, findings, verdicts, first = () => true) {
  const base = findings.filter(first), late = new Set(findings.filter((f) => !first(f)).map((f) => f.key)), joins = verdicts.filter((v) => v.same_as);
  const gather = (list) => list.reduce((out, f) => { const g = out.find((x) => sameError(item, x[0], f)); if (g) g.push(f); else out.push([f]); return out; }, []);
  const at = (groups, key) => groups.find((g) => g.some((f) => f.key === key)), merge = (groups, a, b) => { if (a && b && a !== b) { const [x, y] = groups.indexOf(a) < groups.indexOf(b) ? [a, b] : [b, a]; x.push(...y); groups.splice(groups.indexOf(y), 1); } };
  const fixed = gather(base);
  for (const v of joins) if (!late.has(v.finding) && !late.has(v.same_as)) merge(fixed, at(fixed, v.finding), at(fixed, v.same_as));
  const original = new Map(fixed.map((g) => [g, [...g]])), rest = [];
  for (const f of findings.filter((x) => late.has(x.key))) {
    const [n, g] = fixed.map((x) => [Math.max(...original.get(x).map((y) => signs(item, y, f))), x]).reduce((a, b) => (b[0] > a[0] ? b : a), [0, null]);
    if (n >= 2) g.push(f); else rest.push(f);
  }
  const groups = [...fixed, ...gather(rest)];
  for (const v of joins) if (late.has(v.finding) || late.has(v.same_as)) {
    const [a, b] = [at(groups, v.finding), at(groups, v.same_as)];
    if (!original.has(a) || !original.has(b)) merge(groups, a, b);
    else if (a !== b && late.has(v.finding)) b.push(...a.splice(a.findIndex((f) => f.key === v.finding), 1)); // moved, not merged
  }
  return groups;
}

/**
 * @param statement { id, item, reviews: [{ reviewer, tier, status, outcome, findings, warnings }] }
 * @param verdicts valid answers of independent checkers   @param decisions Map finding key -> decision of a person
 * @param sealed in a sealed test each decision counts for itself: a rejected finding never shares a group with one that is not, so
 *   it can neither hide a real error nor get credit for one. Findings marked `owner_error` are one error of their own.
 */
export function compare({ id, item, reviews }, verdicts, decisions, sealed = false) {
  const all = reviews.flatMap((r) => r.findings), readers = reviews.filter((r) => r.status === 'valid').map((r) => r.reviewer);
  const own = verdicts.filter((v) => all.some((f) => f.key === v.finding));
  const joined = [...decisions].filter(([, d]) => d.same_as).map(([finding, d]) => ({ finding, same_as: d.same_as })); // a person may join two groups as well
  const late = new Set(reviews.filter((r) => r.tier === 'low-cost').flatMap((r) => r.findings.map((f) => f.key)));
  const kind = (f) => (!sealed ? 'rest' : decisions.get(f.key)?.decision === 'rejected' ? 'rejected' : decisions.get(f.key)?.owner_error ? 'owner' : 'rest'), part = (k) => all.filter((f) => kind(f) === k);
  const grouped = (list) => group(item, list, [...own, ...joined], (f) => !late.has(f.key));
  const rows = [...grouped(part('rest')), ...[part('owner')].filter((g) => g.length), ...grouped(part('rejected'))].map((g) => {
    const checks = own.filter((v) => g.some((f) => f.key === v.finding)), of = (l) => l.map((f) => decisions.get(f.key)).filter(Boolean), base = g.filter((f) => !late.has(f.key));
    const human = of(base).length ? of(base) : of(g); // the error itself is settled on the findings of the frontier, if there are any
    const by = [...new Set(g.map((f) => f.reviewer))], severities = Object.fromEntries(by.map((r) => [r, worst(g.filter((f) => f.reviewer === r).map((f) => f.severity))]));
    const said = new Set(checks.map((v) => v.verdict)), decided = new Set(human.map((d) => d.decision));
    return {
      keys: g.map((f) => f.key), found_by: by, missed_by: readers.filter((r) => !by.includes(r)), categories: [...new Set(g.map((f) => f.category))],
      severities, checked_severity: worst(checks.map((v) => v.severity).filter(Boolean)),
      severity_differs: new Set([...Object.values(severities), ...checks.map((v) => v.severity).filter(Boolean)]).size > 1,
      check: !checks.length ? 'open' : said.size > 1 ? 'disputed' : [...said][0],
      by_frontier: base.length > 0, // false: only a low-cost model reported it
      owner_error: g.every((f) => kind(f) === 'owner'),
      context: Object.fromEntries(checks.map((v) => [v.finding, v.aspects])),
      decision: !human.length ? 'open' : decided.size > 1 ? 'contradictory' : [...decided][0],
      severity: human.length && decided.size === 1 && human[0].decision === 'confirmed' ? worst(human.map((d) => d.severity)) : null, // set by a person only
    };
  });
  const outcomes = Object.fromEntries(reviews.map((r) => [r.reviewer, r.status === 'valid' ? r.outcome : null]));
  const values = Object.values(outcomes), readings = reviews.filter((r) => r.reading);
  const aspects = readings.length < 2 ? [] : readings[0].reading.map((x) => x.aspect).filter((a) => new Set(readings.map((r) => r.reading.find((x) => x.aspect === a).relation)).size > 1);
  return { id, outcomes, outcome_differs: new Set(values).size > 1, reading_differs: aspects, findings: rows, warnings: reviews.flatMap((r) => (r.warnings ?? []).map((w) => `${r.reviewer}: ${w}`)) };
}

/** Reasons why a person has to decide. An empty list means "nothing reported", not "approved". */
export function reasons(row, { access, signals = [], study = { marks: [], doubts: [] }, frontier }) {
  const out = [];
  if (!frontier) out.push('frontier-review-missing');
  if (Object.values(row.outcomes).includes(null)) out.push('answer-missing-or-invalid');
  if (row.outcome_differs) out.push('outcomes-differ');
  if (row.reading_differs.length) out.push('readings-differ');
  if (row.findings.some((f) => [...Object.values(f.severities), f.checked_severity].includes('critical'))) out.push('critical-finding');
  if (row.findings.some((f) => f.severity_differs)) out.push('severities-differ');
  if (row.findings.some((f) => f.check === 'disputed' || f.check === 'unclear')) out.push('check-not-clear');
  if (row.findings.some((f) => f.check === 'open')) out.push('finding-not-checked');
  if (row.findings.some((f) => f.decision === 'contradictory')) out.push('decisions-contradict');
  if (row.findings.length) out.push('finding-reported');
  if (row.warnings.length) out.push('warning');
  if (signals.length) out.push('audit-signal');
  if (study.marks.length || study.doubts.length) out.push('study-questioned');
  if (access !== 'full-text') out.push(access === 'abstract' ? 'abstract-only' : 'no-source-text');
  return out;
}

/** Counts for pairs of reviewers on the level of findings: both found it, only one did, and equal severity if both did. */
export function agreement(rows) {
  const names = [...new Set(rows.flatMap((r) => Object.keys(r.outcomes)))].sort(), out = [];
  for (const [i, a] of names.entries()) for (const b of names.slice(i + 1)) {
    const n = { a, b, statements: 0, same_outcome: 0, both: 0, only_a: 0, only_b: 0, same_severity: 0 };
    for (const r of rows) {
      if (!r.outcomes[a] || !r.outcomes[b]) continue; // a missing answer is no disagreement about a finding
      n.statements++; if (r.outcomes[a] === r.outcomes[b]) n.same_outcome++;
      for (const f of r.findings) {
        const [x, y] = [a, b].map((k) => f.found_by.includes(k));
        if (x && y) { n.both++; if (f.severities[a] === f.severities[b]) n.same_severity++; } else if (x) n.only_a++; else if (y) n.only_b++;
      }
    }
    out.push(n);
  }
  return out;
}

const quantile = (list, q) => (list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.ceil(q * list.length) - 1)] : null);
const sum = (list) => list.reduce((s, x) => s + x, 0);
/** Unknown stays null. Zero would claim that something was measured. */
const known = (list) => (list.length && list.every((x) => typeof x === 'number') ? sum(list) : null);
const per = (total, n) => (total === null || !n ? null : total / n);

/** @param calls stored answers of the low-cost models   @param files accepted answer files of frontier reviewers */
export function metrics({ rows, calls, files, evidence, decisions, paid }) {
  const models = Object.fromEntries([...new Set(calls.map((c) => c.model))].sort().map((m) => {
    const own = calls.filter((c) => c.model === m), times = own.map((c) => c.seconds), s = times.every(Number.isFinite) ? times : []; // one unknown time makes both figures unknown
    return [m, { answers: own.length, valid: own.filter((c) => c.status === 'valid').length, seconds_median: quantile(s, 0.5), seconds_p95: quantile(s, 0.95), tokens: Object.fromEntries(['input', 'output', 'reasoning'].map((k) => [k, known(own.map((c) => c.usage?.[k]))])), list_price_usd: known(own.map((c) => c.usd)), pass_usd: known(own.map((c) => c.pass_usd)) }];
  }));
  const found = rows.flatMap((r) => r.findings), confirmed = found.filter((f) => f.decision === 'confirmed').length, checked = found.filter((f) => f.check === 'confirmed').length;
  const list = known(calls.map((c) => c.usd)), pass = known(calls.map((c) => c.pass_usd));
  const frontier = files.map((f) => ({ reviewer: `${f.reviewer.provider}/${f.reviewer.model}`, kind: f.kind, answers: f.answers.length, minutes: f.minutes, tokens: f.usage && { input: f.usage.input, output: f.usage.output }, usd: f.usage?.usd ?? null }));
  const minutes = decisions.map((d) => d.minutes);
  return {
    evidence: { statements: evidence.length, 'full-text': evidence.filter((e) => e === 'full-text').length, abstract: evidence.filter((e) => e === 'abstract').length, 'metadata-only': evidence.filter((e) => e === 'metadata-only').length, retrieved: evidence.length ? evidence.filter((e) => e !== 'metadata-only').length / evidence.length : null },
    models, frontier, human: { decisions: decisions.length, minutes: known(minutes), minutes_per_decision: per(known(minutes), decisions.length) },
    findings: { reported: found.length, check_confirmed: checked, person_confirmed: confirmed, person_rejected: found.filter((f) => f.decision === 'rejected').length },
    // Verified means confirmed by a person. The second figure is provisional. Both cover the low-cost models only.
    cost: { list_price_usd: list, pass_usd: pass, paid_usd: paid, list_price_per_verified_finding: per(list, confirmed), pass_per_verified_finding: per(pass, confirmed), list_price_per_provisional_finding: per(list, checked), frontier_usd: known(frontier.map((f) => f.usd)), covers: 'low-cost models; frontier cost is listed separately if the reviewer reported it' },
  };
}
