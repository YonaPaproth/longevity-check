// What a model returns, and its deterministic check. The result is turned into the strict v1 sidecar of
// scripts/qa/review.mjs, so a candidate review has to pass the same schema as every other review.
import { z } from 'zod';
import { report } from '../review.mjs';

const text = (max) => z.string().trim().min(1).max(max);
const ref = { source: text(120), passage: text(20), source_quote: text(400) };
export const response = z.strictObject({
  outcome: z.enum(['pass', 'fail', 'unverifiable']),
  evidence: z.array(z.strictObject(ref)).max(40),
  findings: z.array(z.strictObject({
    category: z.enum(['metadata', 'relevance', 'accuracy', 'limitations', 'translation', 'policy']),
    severity: z.enum(['minor', 'major', 'critical']),
    statement_quote: text(300),
    ...ref,
    rationale: text(1500),
    correction: text(1500),
  })).max(20),
  unverifiable: z.array(z.strictObject({ statement_quote: text(300), reason: text(600) })).max(20),
  extraction: z.array(z.strictObject({
    key: text(60),
    status: z.enum(['found', 'not_reported']),
    number: z.number().nullable(),
    unit: z.string().max(40).nullable(),
    source: text(120).nullable(),
    passage: text(20).nullable(),
    source_quote: text(400).nullable(),
  })).max(20),
});
export const responseJsonSchema = z.toJSONSchema(response);

/** Typography differs between XML, abstracts and model output; wording and digits must not. */
export const normalise = (s) => s.normalize('NFKC').toLowerCase()
  .replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u00b7\u22c5]/g, '.').replace(/[\u2018\u2019\u201c\u201d\u201e"']/g, '')
  .replace(/\*\*/g, '').replace(/\s+/g, ' ').trim();

/** ok, unknown-source, unknown-passage, wrong-passage (quote is elsewhere in that source) or not-in-source. */
export function checkReference({ source, passage, source_quote: quote }, sources) {
  const found = sources.find((s) => s.id === source);
  if (!found) return 'unknown-source';
  const wanted = normalise(quote);
  const at = found.passages.find((p) => p.id === passage);
  if (wanted.length >= 8 && at && normalise(at.text).includes(wanted)) return 'ok';
  if (wanted.length >= 8 && found.passages.some((p) => normalise(p.text).includes(wanted))) return 'wrong-passage';
  return at ? 'not-in-source' : 'unknown-passage';
}

/** Identifiers in free text that were never supplied: the model cites from memory or makes them up. */
export function foreignIdentifiers(value, item) {
  const known = JSON.stringify([item.statement, item.sources, item.shown ?? null]).toLowerCase();
  const cited = value.match(/\b10\.\d{4,9}\/[^\s"',;)]+|\bPMID:?\s*\d{5,9}|\bPMC\d{5,9}|\bNCT\d{8}/gi) ?? [];
  return [...new Set(cited.map((c) => c.toLowerCase().replace(/^pmid:?\s*/, '').replace(/\.$/, '')))].filter((c) => !known.includes(c));
}

function parseJson(raw) {
  const body = raw.trim().replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```$/, '');
  return JSON.parse(body);
}

/** @returns {{ status: 'valid'|'malformed', errors: string[], review?, references?, located?, foreign?, sidecar? }} */
export function checkResponse(raw, item, { model, modelVersion }) {
  let data;
  try { data = parseJson(raw ?? ''); } catch { return { status: 'malformed', errors: ['not valid JSON'] }; }
  const parsed = response.safeParse(data);
  if (!parsed.success) return { status: 'malformed', errors: parsed.error.issues.slice(0, 10).map((i) => `${i.path.join('.') || '(root)'}: ${i.code}`) };
  const r = parsed.data;
  const errors = [];
  if ((r.outcome === 'fail') !== (r.findings.length > 0)) errors.push('outcome does not fit the findings');
  if (r.outcome === 'pass' && r.unverifiable.length) errors.push('pass with unverifiable parts');
  if (r.outcome === 'unverifiable' && !r.unverifiable.length) errors.push('unverifiable without a reason');
  const keys = r.extraction.map((e) => e.key).sort().join('\n');
  if (keys !== item.extraction.map((e) => e.key).sort().join('\n')) errors.push('extraction keys do not match the request');
  if (r.extraction.some((e) => (e.status === 'found') !== (e.number !== null))) errors.push('extraction status does not fit the number');
  if (errors.length) return { status: 'malformed', errors };

  const cited = [
    ...r.evidence.map((e) => ({ at: 'evidence', ...e })),
    ...r.findings.map((f) => ({ at: 'finding', source: f.source, passage: f.passage, source_quote: f.source_quote })),
    ...r.extraction.filter((e) => e.status === 'found').map((e) => ({ at: 'extraction', source: e.source ?? '', passage: e.passage ?? '', source_quote: e.source_quote ?? '' })),
  ];
  const references = cited.map((c) => ({ at: c.at, verdict: checkReference(c, item.sources) }));
  const foreign = foreignIdentifiers(r.findings.map((f) => `${f.rationale} ${f.correction}`).join(' '), item);
  // Access comes from the case. A model cannot claim to have read more than it was given.
  const access = (id) => item.sources.find((s) => s.id === id)?.access ?? 'unavailable';
  const sidecar = report.safeParse({
    version: 1, base: item.base, head: item.head, reviewer: 'benchmark-candidate', model, modelVersion, outcome: r.outcome,
    evidence: r.evidence.map((e) => ({ claim: item.claim, source: e.source, provenance: 'supplied benchmark text', locator: e.passage, access: access(e.source) })),
    findings: r.findings.map((f, i) => ({
      id: `f${i + 1}`, category: f.category, severity: f.severity, claim: item.claim, file: item.file, line: item.line,
      source: f.source, locator: f.passage, provenance: 'supplied benchmark text', access: access(f.source),
      rationale: f.rationale, correction: f.correction, disposition: 'open',
    })),
  });
  if (!sidecar.success) return { status: 'malformed', errors: ['does not fit the v1 sidecar'] };
  // One verdict per extracted key, because a number counts only with a quote that is really there.
  const located = Object.fromEntries(r.extraction.map((e) => [e.key, e.status === 'found' && checkReference({ source: e.source ?? '', passage: e.passage ?? '', source_quote: e.source_quote ?? '' }, item.sources) === 'ok']));
  return { status: 'valid', errors: [], review: r, references, located, foreign, sidecar: sidecar.data };
}
