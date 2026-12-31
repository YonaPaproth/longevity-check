// Deterministic check of a returned review. It can only lower a result (pass to unverifiable, unverifiable to fail),
// never raise it, and it knows nothing about human approval.
import { report } from '../review.mjs';
import { vendor } from '../round/frontier.mjs';

/** Same rule as in qa:round: the check has to come from another provider. "Claude-2" and "Anthropic" are both "claude". */
export const isAuthor = (reviewer, author) => reviewer.split('-').some((part) => vendor(part) === vendor(author));

/** Required claims without evidence that was at least read as an abstract. A metadata record proves no statement. */
const coverageGaps = (required, evidence) => required.filter((id) => {
  const entries = evidence.filter((e) => e.claim === id);
  return !entries.length || entries.some((e) => !['abstract', 'full-text'].includes(e.access));
});

const refuse = (status, ...errors) => ({ status, outcome: null, errors, warnings: [] });

/**
 * @param {string|null} text  raw sidecar file, null when no file came back
 * @param {{ base, head, author, required: string[], known?: string[], prior?: object[] }} expected
 * @returns {{ status: 'valid'|'missing'|'malformed'|'stale'|'rejected', outcome, reported?, report?, errors, warnings }}
 */
export function checkSidecar(text, expected, { currentHead = expected.head, repo = null } = {}) {
  if (text === null || !text.trim()) return refuse('missing', 'no review was returned');
  let data;
  try { data = JSON.parse(text); } catch { return refuse('malformed', 'not valid JSON'); }
  const parsed = report.safeParse(data);
  if (!parsed.success) return refuse('malformed', ...parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`));
  const r = parsed.data;
  if (r.base !== expected.base || r.head !== expected.head) return refuse('stale', `review is for ${r.base}..${r.head}, packet is for ${expected.base}..${expected.head}`);
  if (currentHead !== r.head) return refuse('stale', `the pull request has moved to ${currentHead}`);
  if (isAuthor(r.reviewer, expected.author)) return refuse('rejected', `reviewer "${r.reviewer}" is from the author's provider`);

  const errors = [];
  const warnings = [];
  const prior = expected.prior ?? [];
  for (const old of prior) {
    const now = r.findings.find((f) => f.id === old.id);
    if (!now) errors.push(`prior finding ${old.id} has no disposition`);
    else if (now.file !== old.file || now.claim !== old.claim) errors.push(`prior finding ${old.id} now points to another file or claim`);
    else if (now.source !== old.source) warnings.push(`finding ${old.id} now rests on another source`);
  }
  for (const f of r.findings) {
    if (f.disposition === 'resolved' && !prior.some((old) => old.id === f.id)) errors.push(`finding ${f.id} is resolved but was never reported before`);
    if (repo) {
      const content = repo.read(r.head, f.file);
      if (content === null) {
        if (f.disposition !== 'resolved' && repo.read(r.base, f.file) === null) errors.push(`finding ${f.id}: ${f.file} does not exist`);
      } else if (f.line > content.split('\n').length) errors.push(`finding ${f.id}: ${f.file} has no line ${f.line}`);
    }
  }
  if (errors.length) return { ...refuse('rejected', ...errors), warnings };

  const known = new Set([...expected.required, ...(expected.known ?? [])]);
  const extra = [...new Set(r.evidence.map((e) => e.claim))].filter((id) => !known.has(id));
  if (extra.length) warnings.push(`evidence for claims outside the packet: ${extra.join(', ')}`);
  const gaps = coverageGaps(expected.required, r.evidence);
  let { outcome } = r;
  if (outcome === 'pass' && gaps.length) outcome = 'unverifiable';
  if (outcome === 'unverifiable' && r.findings.some((f) => f.disposition !== 'resolved' && f.severity !== 'minor' && f.access !== 'unavailable')) outcome = 'fail';
  if (outcome !== r.outcome) warnings.push(`reported "${r.outcome}", counted as "${outcome}"`);
  return { status: 'valid', outcome, reported: r.outcome, report: r, gaps, errors, warnings };
}
