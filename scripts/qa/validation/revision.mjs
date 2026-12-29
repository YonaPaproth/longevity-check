// A versioned revision of approved references (#44). It is a separate file that names the exact references it was written
// for. Nothing is written back: the approved set, its approvals and its official scores stay as they are.
import { z } from 'zod';
import { reference, referenceHash } from '../benchmark/cases.mjs';
import { Refused, sha256 } from '../benchmark/config.mjs';
import { normalise } from '../benchmark/response.mjs';

const text = z.string().trim().min(1), hash = z.string().regex(/^[a-f0-9]{64}$/), slug = z.string().regex(/^[a-z0-9-]+$/);
const outcome = reference.shape.outcome, target = { case: text, reference_sha256: hash };
export const revisionSchema = z.strictObject({
  version: z.literal(1), name: slug, base: slug, base_case_set: hash, proposed_by: text, basis: text,
  changes: z.array(z.strictObject({
    ...target, outcome, findings: reference.shape.findings, reason: text,
    notes: z.array(text).default([]), // editorial remarks: worth fixing, not an error, no effect on the verdict
    open: z.array(z.strictObject({ spans: z.array(text).min(1), reason: text })).default([]), // parts that stay uncheckable whatever the verdict
    rulings: z.record(z.string().regex(/^[a-f0-9]{16}$/), text).default({}), // earlier rulings that need a new target
  })).min(1),
  kept: z.array(z.strictObject({ ...target, outcome, reason: text })).default([]),
  // An error that an answer names in its reasons although it does not report it as a finding. Detection only, never the verdict.
  observed: z.array(z.strictObject({ case: text, finding: text, model: text, quote: text, reason: text })).default([]),
});
const approvalSchema = z.strictObject({ revision_sha256: hash, approved_by: text, approved_at: z.iso.datetime(), note: z.string() });

export const revisionHash = (revision) => sha256(JSON.stringify(revisionSchema.parse(revision)));
/** Only a file that a named person decided counts, and only for this exact text. No command writes it. */
export function revisionStatus(revision, approval = null) {
  if (!approval) return 'proposed';
  if (approvalSchema.parse(approval).revision_sha256 !== revisionHash(revision)) throw new Refused('approval', 'the approval was given for another version of this revision');
  return 'approved';
}

const kindOf = (kind, result) => (result === 'pass' ? 'clean' : result === 'unverifiable' ? 'withheld' : ['clean', 'withheld'].includes(kind) ? 'historical' : kind);

/** Returns new rows and rulings; the given ones are not touched. */
export function applyRevision(rows, rulings, file, { name, case_set }) {
  const r = revisionSchema.parse(file), refuse = (why) => { throw new Refused('revision', why); };
  if (r.base !== name || r.base_case_set !== case_set) refuse('it was written for another case set');
  const byKey = new Map(rows.map((row) => [row.ref.key, row])), seen = new Set();
  for (const x of [...r.changes, ...r.kept]) {
    const row = byKey.get(x.case) ?? refuse('it names an unknown or ineligible case');
    if (seen.has(x.case)) refuse('a case is listed twice');
    seen.add(x.case);
    if (referenceHash(row.ref) !== x.reference_sha256) refuse('a reference changed after the revision was written');
  }
  for (const x of r.kept) if (byKey.get(x.case).ref.outcome !== x.outcome) refuse('a kept verdict differs from the approved one');
  const shown = (item, span) => [item.statement.de, item.statement.en].some((s) => normalise(s).includes(normalise(span)));
  const next = rows.map((row) => {
    const x = r.changes.find((c) => c.case === row.ref.key);
    if (!x) return { ...row, notes: [], open: [] };
    for (const span of [...x.findings, ...x.open].flatMap((f) => f.spans)) if (!shown(row.item, span)) refuse('a quoted part is not in the statement');
    for (const { evidence: e } of x.findings) if (e && !row.item.sources.find((s) => s.id === e.source)?.passages.some((p) => p.id === e.passage && normalise(p.text).includes(normalise(e.quote)))) refuse('evidence is not in the source');
    return { ...row, ref: reference.parse({ ...row.ref, kind: kindOf(row.ref.kind, x.outcome), outcome: x.outcome, findings: x.findings }), notes: x.notes, open: x.open };
  });
  for (const o of r.observed) {
    const row = next.find((c) => c.ref.key === o.case), a = Object.values(row?.answers ?? {}).find((y) => y.model === o.model);
    if (!row?.ref.findings.some((f) => f.id === o.finding) || a?.status !== 'valid') refuse('an observation names an unknown error or answer');
    if (![...a.review.findings.map((f) => f.rationale), ...a.review.unverifiable.map((u) => u.reason)].some((s) => normalise(s).includes(normalise(o.quote)))) refuse('an observation quotes words that are not in the answer');
  }
  return { rows: next, rulings: { ...rulings, ...Object.assign({}, ...r.changes.map((x) => x.rulings)) }, observed: r.observed };
}
