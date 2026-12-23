// Machine-readable claim-review schema.
//
// One review record per scientific assertion, with FIVE separate dimensions so that they cannot be conflated:
//   1. metadata            - is the publication cited correctly? (deterministic, tool-checkable against PubMed/Europe PMC)
//   2. relevance           - is the publication about the topic of the assertion? (human judgement)
//   3. finding_accuracy    - does the assertion report the publication's finding correctly? (human judgement)
//   4. evidence_limitations- are design, size, population, funding, indirectness etc. stated? (human judgement)
//   5. human_approval      - has a named person approved it? (never set by a tool)
//
// Rules that the type system cannot express live in validateReview(): approval needs a named human and favourable
// dimensions; tool-generated files can never contain an approval; judged dimensions need a rationale and an assessor.
import { z } from 'zod';

export const SCHEMA_VERSION = 1;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'YYYY-MM-DD');
const pmid = z.string().regex(/^\d{1,9}$/, 'numeric PMID');
const assessor = z.object({ type: z.enum(['human', 'ai-assisted']), name: z.string().min(1) });

export const LIMITATION_KINDS = ['design', 'sample-size', 'population', 'dose', 'duration', 'conflict-of-interest', 'indirectness', 'surrogate-endpoint', 'publication-bias', 'other'];

const Metadata = z.object({
  status: z.enum(['unchecked', 'verified', 'mismatch', 'unverifiable']),
  method: z.enum(['tool', 'manual']),
  tool_version: z.string().optional(),
  checked_against: z.array(z.enum(['pubmed', 'europepmc'])),
  issues: z.array(z.string()),
});

const Relevance = z.object({
  status: z.enum(['unreviewed', 'relevant', 'partially-relevant', 'not-relevant']),
  rationale: z.string().optional(),
  signals: z.record(z.string(), z.unknown()).optional(),
  assessed_by: assessor.optional(),
});

const FindingAccuracy = z.object({
  status: z.enum(['unreviewed', 'accurate', 'partially-accurate', 'inaccurate', 'overstated', 'unverifiable']),
  rationale: z.string().optional(),
  source_passage: z.object({ pmid, location: z.string().min(1), text: z.string().min(1) }).optional(),
  assessed_by: assessor.optional(),
});

const Limitations = z.object({
  status: z.enum(['unreviewed', 'documented', 'incomplete', 'not-applicable']),
  items: z.array(z.object({ kind: z.enum(LIMITATION_KINDS), text: z.string().min(1) })),
  assessed_by: assessor.optional(),
});

const Approval = z.object({
  status: z.enum(['unreviewed', 'in-review', 'approved', 'rejected', 'changes-requested']),
  reviewer: z.object({ type: z.literal('human'), name: z.string().min(1) }).optional(),
  reviewed_at: date.optional(),
  notes: z.string().optional(),
});

const ProposedChange = z.object({
  kind: z.enum(['replace-citation', 'remove-citation', 'edit-statement', 'edit-metadata', 'regenerate']),
  status: z.literal('proposal'),
  summary: z.string().min(1),
  rationale: z.string().min(1),
  before: z.unknown(),
  after: z.unknown(),
});

export const Claim = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*:[a-z0-9][a-z0-9-]*$/, 'slug:kind:key'),
  location: z.object({ layer: z.enum(['yaml', 'mdx', 'api']), path: z.string().min(1), locale: z.enum(['de', 'en', 'both']) }),
  statement: z.object({ de: z.string().optional(), en: z.string().optional() }).refine((s) => s.de || s.en, 'at least one locale'),
  assertion_type: z.enum(['efficacy', 'mechanism', 'safety', 'dose', 'epidemiology', 'summary', 'other']),
  targets: z.array(z.string()),
  citations: z.array(z.object({ pmid, role: z.enum(['primary', 'supporting', 'context']) })),
  dimensions: z.object({ metadata: Metadata, relevance: Relevance, finding_accuracy: FindingAccuracy, evidence_limitations: Limitations, human_approval: Approval }),
  proposed_change: ProposedChange.optional(),
});

export const ClaimReviewFile = z.object({
  schema_version: z.literal(SCHEMA_VERSION),
  dossier: z.string().min(1),
  provenance: z.object({ generated_by: z.enum(['tool', 'manual']), tool_version: z.string().optional() }),
  claims: z.array(Claim),
});

export function jsonSchema() {
  return z.toJSONSchema(ClaimReviewFile, { target: 'draft-2020-12' });
}

/** A fresh, fully "unreviewed" claim. Only the metadata dimension may carry tool output. */
export function emptyClaim({ id, location, statement, assertion_type = 'efficacy', targets = [], citations = [], metadata, signals }) {
  return {
    id, location, statement, assertion_type, targets, citations,
    dimensions: {
      metadata: metadata ?? { status: 'unchecked', method: 'tool', checked_against: [], issues: [] },
      relevance: { status: 'unreviewed', ...(signals ? { signals } : {}) },
      finding_accuracy: { status: 'unreviewed' },
      evidence_limitations: { status: 'unreviewed', items: [] },
      human_approval: { status: 'unreviewed' },
    },
  };
}

/** Cross-field rules. Returns a list of human-readable errors (empty = valid). `today` is injectable for tests. */
export function validateReview(file, { today = new Date().toISOString().slice(0, 10) } = {}) {
  const parsed = ClaimReviewFile.safeParse(file);
  if (!parsed.success) return parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`);
  const errors = [];
  const ids = new Set();
  for (const c of parsed.data.claims) {
    const at = `claim ${c.id}`;
    if (ids.has(c.id)) errors.push(`${at}: duplicate claim id`);
    ids.add(c.id);
    if (new Set(c.citations.map((x) => x.pmid)).size !== c.citations.length) errors.push(`${at}: a PMID is cited twice`);
    const d = c.dimensions;

    for (const [name, dim, judged] of [['relevance', d.relevance, d.relevance.status !== 'unreviewed'], ['finding_accuracy', d.finding_accuracy, d.finding_accuracy.status !== 'unreviewed'], ['evidence_limitations', d.evidence_limitations, d.evidence_limitations.status !== 'unreviewed']]) {
      if (!judged) continue;
      if (!dim.assessed_by) errors.push(`${at}: ${name} is judged but has no assessed_by`);
      if (name !== 'evidence_limitations' && !String(dim.rationale ?? '').trim()) errors.push(`${at}: ${name} is judged but has no rationale`);
    }
    if (d.evidence_limitations.status === 'documented' && d.evidence_limitations.items.length === 0) errors.push(`${at}: limitations are "documented" but no item is listed`);
    if (d.finding_accuracy.status !== 'unreviewed' && d.finding_accuracy.status !== 'unverifiable' && !d.finding_accuracy.source_passage) errors.push(`${at}: finding_accuracy "${d.finding_accuracy.status}" needs a source_passage from the publication`);

    const a = d.human_approval;
    if (a.status !== 'unreviewed' && a.status !== 'in-review') {
      if (!a.reviewer) errors.push(`${at}: ${a.status} needs a named human reviewer`);
      if (!a.reviewed_at) errors.push(`${at}: ${a.status} needs reviewed_at`);
      else if (a.reviewed_at > today) errors.push(`${at}: reviewed_at ${a.reviewed_at} is in the future`);
    }
    if (a.status === 'approved') {
      if (d.metadata.status !== 'verified') errors.push(`${at}: approved requires metadata "verified" (is "${d.metadata.status}")`);
      if (!['relevant', 'partially-relevant'].includes(d.relevance.status)) errors.push(`${at}: approved requires relevance relevant/partially-relevant (is "${d.relevance.status}")`);
      if (!['accurate', 'partially-accurate'].includes(d.finding_accuracy.status)) errors.push(`${at}: approved requires finding_accuracy accurate/partially-accurate (is "${d.finding_accuracy.status}")`);
      if (!['documented', 'not-applicable'].includes(d.evidence_limitations.status)) errors.push(`${at}: approved requires evidence_limitations documented/not-applicable (is "${d.evidence_limitations.status}")`);
      if (c.citations.length === 0) errors.push(`${at}: approved requires at least one citation`);
      if (c.proposed_change) errors.push(`${at}: approved while a proposed_change is still open`);
    }
    if (parsed.data.provenance.generated_by === 'tool') {
      if (a.status !== 'unreviewed') errors.push(`${at}: a tool-generated file can only contain "unreviewed" approvals`);
      if (d.relevance.status !== 'unreviewed' || d.finding_accuracy.status !== 'unreviewed' || d.evidence_limitations.status !== 'unreviewed') errors.push(`${at}: a tool-generated file cannot contain judged dimensions (set provenance.generated_by to "manual" after a person edits it)`);
    }
  }
  return errors;
}
