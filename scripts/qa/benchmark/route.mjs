// Decides which screened claims a frontier reviewer still has to see. Pure function: it dispatches nothing.
import { sha256 } from './config.mjs';

/**
 * @param item candidate case (its `risk` topics are set per claim, whether or not the claim is wrong)
 * @param reports one entry per answer to this claim: { status, review, references, foreign }
 * @param signals codes of the deterministic audit for this claim; a signal can only add a review, never remove one
 * @returns {{ route: 'frontier'|'frontier-sample'|'screened', reasons: string[] }}
 */
export function escalate(item, reports, policy, signals = []) {
  const reasons = new Set();
  if (!policy.qualified) reasons.add('not-qualified'); // shadow mode: nothing is cleared without a frontier review
  if (signals.length) reasons.add('audit-signal');
  for (const topic of item.risk) if (policy.high_risk.includes(topic)) reasons.add(`topic-${topic}`);
  if (!reports.length || reports.some((r) => r.status !== 'valid')) reasons.add('missing-or-invalid-report');
  const valid = reports.filter((r) => r.status === 'valid');
  if (new Set(valid.map((r) => r.review.outcome)).size > 1) reasons.add('disagreement');
  if (valid.some((r) => r.review.outcome === 'unverifiable' || r.review.unverifiable.length)) reasons.add('missing-evidence');
  if (valid.some((r) => r.review.findings.length)) reasons.add('finding-reported');
  if (valid.some((r) => r.foreign.length || r.references.some((x) => x.verdict !== 'ok'))) reasons.add('unsupported-citation');
  if (item.sources.some((s) => s.access === 'metadata-only')) reasons.add('no-source-text');
  if (reasons.size) return { route: 'frontier', reasons: [...reasons] };
  // Fixed by content, so nobody can rerun until a claim is not sampled.
  const draw = parseInt(sha256(`sample:${item.head}`).slice(0, 8), 16) / 2 ** 32;
  return draw < policy.sample_rate ? { route: 'frontier-sample', reasons: ['random-recheck'] } : { route: 'screened', reasons: [] };
}
