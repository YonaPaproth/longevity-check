// Compares model pairs on answers that already exist (#44). Offline only: it makes no call and dispatches nothing.
// `results` must be validated first-repeat rows of the fixed track. The dependencies are passed in, so tests can stub them.
import { Refused } from './config.mjs';

const refuse = (message) => { throw new Refused('pair-study', message); };

export function pairStudy({ cases, references, approvals, results, models, config }, { caseHash, isApproved, escalate }) {
  if (models.length !== 3 || new Set(models).size !== 3) refuse('select three distinct models');
  const items = cases.filter((c) => c.split === 'development' && c.quarantine === null);
  const refs = new Map();
  for (const c of items) {
    const matches = references.filter((r) => r.split === 'development' && r.id === c.id);
    const [r] = matches;
    if (matches.length !== 1 || r.kind === 'injection' || r.case_sha256 !== caseHash(c) || !isApproved(r, approvals)) refuse('ineligible development case');
    refs.set(c.id, r);
  }
  if (refs.size !== 19 || items.length !== 19) refuse('expected 19 unique development cases');

  const rows = new Map(models.map((m) => [m, new Map()]));
  for (const r of results) {
    if (!refs.has(r.case) || !rows.has(r.model)) continue;
    const own = rows.get(r.model);
    if (r.repeat !== 1 || r.case_sha256 !== refs.get(r.case).case_sha256 || own.has(r.case) || (r.track != null && r.track !== 'fixed')) refuse('unexpected or stale result');
    own.set(r.case, r);
  }

  // Exact agreement is deliberately conservative. The answer key is never used for routing.
  const signature = (r) => JSON.stringify([
    r.review.outcome,
    r.review.evidence.map((e) => JSON.stringify([e.source, e.passage])).sort(),
    r.review.findings.map((f) => JSON.stringify([f.category, f.severity, f.source, f.passage, f.statement_quote])).sort(),
    r.review.extraction.map((e) => JSON.stringify([e.key, e.status, e.number, e.unit, e.source, e.passage])).sort(),
  ]);
  return [[0, 1], [0, 2], [1, 2]].map(([a, b]) => {
    const p = {
      models: [models[a], models[b]], total: items.length, validPairs: 0, sameVerdict: 0, sameWrongVerdict: 0, strictAgreement: 0,
      screened: 0, falseClearances: 0, criticalFalseClearances: 0, pairUSD: 0, frontierIfQualified: 0, frontierNow: items.length,
    };
    for (const item of items) {
      const both = p.models.map((m) => rows.get(m).get(item.id));
      for (const r of both) {
        if (!Number.isFinite(r?.usd) || r.usd < 0) p.pairUSD = null; // one unknown cost makes the sum unknown
        else if (p.pairUSD !== null) p.pairUSD += r.usd;
      }
      if (!both.every((r) => r?.status === 'valid')) continue;
      p.validPairs++;
      const [x, y] = both;
      const ref = refs.get(item.id);
      if (x.review.outcome !== y.review.outcome) continue;
      p.sameVerdict++;
      if (x.review.outcome !== ref.outcome) p.sameWrongVerdict++;
      if (signature(x) !== signature(y)) continue;
      p.strictAgreement++;
      if (x.review.outcome !== 'pass' || both.some((r) => !r.review.evidence.length || r.review.extraction.some((e) => e.status !== 'found' || !r.located[e.key]))) continue;
      if (escalate(item, both, { ...config.escalation, qualified: true }).route !== 'screened') continue;
      p.screened++;
      if (ref.outcome !== 'pass') {
        p.falseClearances++;
        if (ref.findings.some((f) => f.severity === 'critical')) p.criticalFalseClearances++;
      }
    }
    p.frontierIfQualified = p.total - p.screened;
    return p;
  });
}
