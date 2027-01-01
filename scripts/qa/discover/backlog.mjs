// Findings of all reviewers become one list of defects (#44). An item is one error with all the places where it stands.
// Agreement proves nothing: `status` and the final severity come only from a named person. Pure functions.
import { sha256 } from '../benchmark/config.mjs';
import { normalise } from '../benchmark/response.mjs';
import { validate } from '../validation/checks.mjs';
import { studySignals } from '../round/study.mjs';

const RANK = { critical: 0, major: 1, minor: 2 }, TIER = ['safety', 'reference', 'dose', 'efficacy', 'product'];
const worst = (l) => [...l].sort((a, b) => RANK[a] - RANK[b])[0];
export const findingKey = (unit, reviewer, claimHash, f) => `d-${sha256(JSON.stringify([unit, reviewer, claimHash, f.kind, f.statement_quote, f.source_quote, f.rationale])).slice(0, 12)}`;

/** Defects that code can show. The frontier and the finders never see them, so their answers stay independent. */
export function codeFindings(unit) {
  if (unit.kind !== 'study') return [];
  const [c] = unit.claims, [source] = unit.sources, base = { claim: c.id, source: source?.id ?? null, passage: null, source_quote: null, correction_de: null, correction_en: null, problems: [] };
  if (!source) return [{ ...base, kind: 'not_in_source', severity: 'minor', statement_quote: unit.study.title, rationale: unit.study.pmid ? 'The linked publication could not be read.' : 'The study has no PubMed link, so nobody can check it here.', code: ['no-source'] }];
  const marks = studySignals({ ingredient: unit.ingredient, de: c.de, en: c.en, study: unit.study }, source), out = [];
  if (marks.length > 1 || marks.some((m) => m.code === 'title-differs')) out.push({ ...base, kind: 'other_paper', severity: 'critical', statement_quote: unit.study.title, passage: source.passages[0]?.id ?? null, source_quote: source.title, rationale: `Marks of another study: ${marks.map((m) => `${m.code} (${m.detail})`).join('; ')}`, code: marks.map((m) => m.code) });
  const cite = /\n\[[\s\S]*$/, own = { de: c.de.replace(cite, ''), en: c.en.replace(cite, '') };
  const numbers = validate({ statement: own, sources: [source] }).filter((v) => ['number-not-in-source', 'unit-not-in-source', 'sign-differs-from-source', 'interval-differs-from-source'].includes(v.check));
  const missing = [...new Set(numbers.map((v) => v.detail.replace(/ \(source: .*$/, '').replace(/[\s)(,;:]+$/, '')))];
  if (missing.length && !out.length) out.push({ ...base, kind: 'not_in_source', severity: 'minor', statement_quote: missing[0], rationale: `Not found in the ${source.access}: ${missing.map((x) => `"${x}"`).join(', ')}`, code: [...new Set(numbers.map((v) => v.check))] });
  return out;
}

const overlap = (text, a, b) => { const t = normalise(text), [x, y] = [a, b].map((q) => (q && normalise(q).length > 3 ? t.indexOf(normalise(q)) : -1)); return x >= 0 && y >= 0 && x < y + normalise(b).length && y < x + normalise(a).length; };
/** The same words of one claim, or the same words of the source for the same kind of error. Another paper is one error per source. */
export function same(a, b, { claims, passages }) {
  if (a.dossier !== b.dossier) return false;
  if (a.kind === 'other_paper' || b.kind === 'other_paper') return a.kind === b.kind && a.source !== null && a.source === b.source;
  if (a.claim === b.claim) { const c = claims.get(a.claim); if ([c.de, c.en].some((t) => t && overlap(t, a.statement_quote, b.statement_quote))) return true; }
  return a.kind === b.kind && a.source !== null && a.source === b.source && a.passage !== null && a.passage === b.passage && overlap(passages.get(`${a.source}|${a.passage}`) ?? '', a.source_quote, b.source_quote);
}

const ACTION = {
  other_paper: 'Find the right publication or remove the link. Then check every listed place again.', not_in_source: 'Look in the full text. If it is not there, remove or narrow the statement.', contradicts: 'Correct the statement to what the source reports.',
  dose_or_unit: 'Check against the official limit or the label, then correct.', safety: 'Check against an official source first, then correct.', missing_limit: 'Add the restriction or narrow the statement.', too_strong: 'Weaken the wording to what the source shows.',
  translation: 'Correct the language version that does not fit the source.', product: 'Correct the text. A score changes only after a separate decision of the owner.',
};
export const tier = (f, claim) => (f.kind === 'other_paper' ? 'reference' : f.kind === 'safety' || claim.topic === 'safety' ? 'safety' : f.kind === 'dose_or_unit' || claim.topic === 'dose' ? 'dose' : claim.topic === 'product' || f.kind === 'product' ? 'product' : 'efficacy');
export const priority = (severity, level) => (severity === 'critical' || (severity === 'major' && ['safety', 'reference', 'dose'].includes(level)) ? 'P1' : severity === 'major' ? 'P2' : 'P3');

/**
 * @param findings [{ key, unit, dossier, reviewer, tier: 'code'|'low-cost'|'frontier', ...finding }]
 * @param checks [{ finding, verdict, severity, by, note }]   @param decisions [{ finding, decision, severity, minutes, decided_by, decided_at, corrected_in, verified_at }]
 * @param current claim id -> hash of the text as published now
 */
export function backlog({ findings, units, checks = [], decisions = [], current = null }) {
  const claims = new Map(units.flatMap((u) => u.claims.map((c) => [c.id, c]))), byUnit = new Map(units.map((u) => [u.id, u])), passages = new Map(units.flatMap((u) => u.sources.flatMap((s) => s.passages.map((p) => [`${s.id}|${p.id}`, p.text]))));
  const groups = [], order = { frontier: 0, 'low-cost': 1, code: 2 };
  for (const f of [...findings].sort((a, b) => order[a.tier] - order[b.tier] || (a.key < b.key ? -1 : 1))) { const g = groups.find((l) => l.some((x) => same(x, f, { claims, passages }))); if (g) g.push(f); else groups.push([f]); }
  return groups.map((g) => {
    const has = new Set(g.map((f) => f.key)), check = checks.filter((c) => has.has(c.finding)), decided = decisions.filter((d) => has.has(d.finding)), last = decided.at(-1), said = [...new Set(check.map((c) => c.verdict))];
    const lead = g[0], units_ = [...new Set(g.map((f) => f.unit))].map((u) => byUnit.get(u)), judged = g.filter((f) => f.tier !== 'code'), severity = last?.severity ?? worst((judged.length ? judged : g).map((f) => f.severity));
    const level = TIER[Math.min(...g.map((f) => TIER.indexOf(tier(f, claims.get(f.claim)))))], places = [...new Set(g.map((f) => f.claim))].sort(), stale = current !== null && places.every((c) => current.get(c) !== claims.get(c).sha256);
    const texts = new Map(g.filter((f) => f.source).map((f) => [`${f.source}|${f.passage}|${f.source_quote}`, f]));
    return {
      id: [...has].sort()[0], keys: [...has].sort(), dossier: lead.dossier, priority: priority(severity, level), topic: level, severity, severity_by: last?.severity ? last.decided_by : 'proposal', kind: lead.kind, claims: places,
      places: places.map((c) => ({ claim: c, quote: g.find((f) => f.claim === c).statement_quote })), rationale: lead.rationale,
      sources: [...texts.values()].map((f) => ({ source: f.source, passage: f.passage, quote: f.source_quote, located: Boolean(f.source_quote) && !f.problems.length, access: units_.flatMap((u) => u.sources).find((s) => s.id === f.source)?.access ?? null })),
      scope: { found_by: [...new Set(g.map((f) => f.reviewer))].sort(), tiers: [...new Set(g.map((f) => f.tier))].sort(), units: units_.map((u) => u.id), problems: [...new Set(g.flatMap((f) => f.problems))] },
      proposal: { de: g.find((f) => f.correction_de)?.correction_de ?? null, en: g.find((f) => f.correction_en)?.correction_en ?? null }, next_action: ACTION[lead.kind],
      check: !check.length ? 'open' : said.length > 1 ? 'disputed' : said[0], status: !last ? (stale ? 'text-changed' : 'open') : last.decision !== 'confirmed' ? last.decision : last.verified_at ? 'corrected' : last.corrected_in ? 'correction-open' : 'confirmed',
      decision: last ?? null, minutes: decided.every((d) => typeof d.minutes === 'number') && decided.length ? decided.reduce((s, d) => s + d.minutes, 0) : null,
    };
  }).sort((a, b) => (a.priority < b.priority ? -1 : a.priority > b.priority ? 1 : TIER.indexOf(a.topic) - TIER.indexOf(b.topic) || RANK[a.severity] - RANK[b.severity] || (a.id < b.id ? -1 : 1)));
}

const known = (l) => (l.every((x) => typeof x === 'number') ? l.reduce((s, x) => s + x, 0) : null), per = (x, n) => (x === null || !n ? null : x / n);
/** @param calls [{ usd, pass_usd, seconds, status, unpriced_calls }]   @param reviewed ids of the units with a valid frontier review */
export function metrics({ units, items, calls, reviewed, asked, answers }) {
  const claims = units.flatMap((u) => u.claims), covered = units.filter((u) => reviewed.has(u.id)).flatMap((u) => u.claims), n = (s) => items.filter((i) => i.status === s).length, decided = items.filter((i) => i.decision), minutes = decided.length ? known(decided.map((i) => i.minutes)) : null;
  const verified = n('corrected'), confirmed = n('confirmed') + n('correction-open') + verified, usd = known(calls.map((c) => c.usd)), low = (i) => i.scope.tiers.includes('low-cost'), top = (i) => i.scope.tiers.includes('frontier'), sure = items.filter((i) => i.decision?.decision === 'confirmed');
  return {
    coverage: { units: units.length, claims: claims.length, by_topic: Object.fromEntries([...Map.groupBy(claims, (c) => c.topic)].map(([k, v]) => [k, v.length])), asked_low_cost: units.filter((u) => asked.has(u.id)).flatMap((u) => u.claims).length, frontier_reviewed: covered.length, not_checkable_for_frontier: answers.filter((a) => a.tier === 'frontier').flatMap((a) => a.claims).filter((c) => c.status === 'not_checkable').length, passed: null, note: 'A claim without a finding was looked at. That is no pass, so "passed" stays empty.' },
    items: { total: items.length, confirmed, rejected: n('rejected'), corrected: verified, unresolved: items.filter((i) => !['corrected', 'rejected', 'text-changed'].includes(i.status)).length, unresolved_critical: items.filter((i) => i.severity === 'critical' && !['corrected', 'rejected', 'text-changed'].includes(i.status)).length },
    confirmed_found_by: { both: sure.filter((i) => low(i) && top(i)).length, low_cost_only: sure.filter((i) => low(i) && !top(i)).length, frontier_only: sure.filter((i) => !low(i) && top(i)).length, code_only: sure.filter((i) => !low(i) && !top(i)).length },
    cost: { calls: calls.length, valid: calls.filter((c) => c.status === 'valid').length, list_usd: usd, pass_usd: known(calls.map((c) => c.pass_usd)), list_usd_per_confirmed: per(usd, confirmed), list_usd_per_verified_correction: per(usd, verified), covers: 'low-cost models only' },
    human: { decisions: decided.length, minutes, minutes_per_decision: per(minutes, decided.length) },
  };
}

const cell = (s) => String(s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '/').slice(0, 260);
export function page(name, items, m, waiting) {
  const row = (i) => [`### ${i.priority} · ${i.severity} · ${i.topic} · ${i.dossier} (${i.id})`, '', `- **Status:** ${i.status}, check: ${i.check}. Found by: ${i.scope.found_by.join(', ')}${i.scope.problems.length ? `. Look closely: ${i.scope.problems.join(', ')}` : ''}`, `- **Kind:** ${i.kind}. ${cell(i.rationale)}`, ...i.places.map((p) => `- **Place:** \`${p.claim}\`: "${cell(p.quote)}"`), ...i.sources.map((s) => `- **Source:** ${s.source}${s.passage ? ` ${s.passage}` : ''} (${s.access})${s.quote ? `: "${cell(s.quote)}"` : ''}`), ...(i.proposal.de ? [`- **Proposed German:** ${i.proposal.de}`] : []), ...(i.proposal.en ? [`- **Proposed English:** ${i.proposal.en}`] : []), `- **Next:** ${i.next_action}`, ''].join('\n');
  return [`# Defect backlog ${name} (private)`, '', 'Leads, not verdicts. Only a named person confirms. A claim that is not listed is not approved.', '', `${m.coverage.claims} claims in ${m.coverage.units} units, ${m.coverage.frontier_reviewed} with a frontier review. ${m.items.total} items, ${m.items.confirmed} confirmed, ${m.items.unresolved} unresolved (${m.items.unresolved_critical} critical).`, ...(waiting ? ['', `${waiting} units wait for an independent review. What the low-cost models said about them is held back.`] : []), '', ...items.map(row)].join('\n');
}
