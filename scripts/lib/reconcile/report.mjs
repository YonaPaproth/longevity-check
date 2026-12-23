// Deterministic report serialisation: no wall-clock values, sorted rows, stable key order.
// The same inputs and the same cached responses always produce byte-identical JSON and CSV.
import crypto from 'node:crypto';

export const REPORT_SCHEMA_VERSION = 1;
export const RULES_VERSION = '2026-12-23.2';

const count = (rows, f) => {
  const out = {};
  for (const r of rows) {
    const v = f(r);
    out[v] = (out[v] ?? 0) + 1;
  }
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
};

export function digestInputs(sources) {
  const h = crypto.createHash('sha256');
  for (const s of [...sources].sort((a, b) => a.slug.localeCompare(b.slug))) {
    h.update(JSON.stringify([s.slug, s.titleEn, s.titleDe, s.aliases, s.category, s.externalIds ?? null]));
    h.update('\n');
  }
  return h.digest('hex').slice(0, 16);
}

function countReasons(rows) {
  const out = {};
  for (const r of rows) for (const reason of r.mandatory_review ?? []) out[reason] = (out[reason] ?? 0) + 1;
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)));
}

export function summarize(rows) {
  const flags = {};
  for (const r of rows) for (const f of r.flags) flags[f] = (flags[f] ?? 0) + 1;
  return {
    total: rows.length,
    by_match_class: count(rows, (r) => r.match_class),
    by_review_status: count(rows, (r) => r.review_status),
    by_kind: count(rows, (r) => r.kind),
    incomplete: rows.filter((r) => r.data_status === 'incomplete').length,
    with_candidate: rows.filter((r) => r.candidate).length,
    unresolved: rows.filter((r) => r.match_class !== 'exact').length,
    review_required: rows.filter((r) => r.review_required).length,
    by_mandatory_review_reason: countReasons(rows),
    verified_slugs: rows.filter((r) => r.review_status === 'verified').map((r) => r.slug).sort(),
    flags: Object.fromEntries(Object.entries(flags).sort(([a], [b]) => a.localeCompare(b))),
  };
}

export function buildReport(rows, { inputsDigest, responsesDigest, mode }) {
  const sorted = [...rows].sort((a, b) => a.slug.localeCompare(b.slug));
  return {
    schema_version: REPORT_SCHEMA_VERSION,
    tool: 'wikidata-reconcile',
    rules_version: RULES_VERSION,
    status_note: 'REVIEW QUEUE, NOT APPROVED MAPPINGS. Nothing in this report is published; only the reviewed registry in src/lib/external-ids.ts is authoritative. "exact" means deterministic identifier agreement for the wording of the dossier and still requires human review (see review_required and mandatory_review per row). This is a point-in-time snapshot of external registries; it is not refreshed automatically and is not compared with live data in CI.',
    mode,
    inputs_digest: inputsDigest,
    responses_digest: responsesDigest,
    summary: summarize(sorted),
    rows: sorted,
  };
}

// CSV: RFC 4180 quoting; cells that a spreadsheet could interpret as a formula are neutralised with a leading '.
const FORMULA_START = /^[=+\-@\t\r]/;
export function csvCell(value) {
  let s = value === null || value === undefined ? '' : String(value);
  if (FORMULA_START.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export const CSV_COLUMNS = [
  'slug', 'title_en', 'category', 'kind', 'match_class', 'review_status', 'review_required', 'mandatory_review', 'data_status', 'candidate_qid', 'candidate_label',
  'candidate_revision', 'candidate_origin', 'inchikey', 'pubchem_cids', 'chebi_ids', 'gbif_key', 'taxon_name', 'source_urls',
  'flags', 'advisory_flags', 'forms_in_scope', 'alternates', 'registry_agreement', 'rationale',
];

export function toCsv(rows) {
  const lines = [CSV_COLUMNS.join(',')];
  for (const r of [...rows].sort((a, b) => a.slug.localeCompare(b.slug))) {
    const cells = [
      r.slug, r.title_en, r.category, r.kind, r.match_class, r.review_status, r.review_required, r.mandatory_review.join(' '), r.data_status,
      r.candidate?.qid ?? '', r.candidate?.label ?? '', r.candidate?.revision ?? '', r.candidate?.origin ?? '',
      r.identifiers.inchikey, r.identifiers.pubchem_cids.join(' '), r.identifiers.chebi_ids.join(' '), r.identifiers.gbif_key,
      r.identifiers.taxon_name, r.source_urls.join(' '), r.flags.join(' '), r.advisory_flags.join(' '),
      r.forms_in_scope.map((f) => `${f.term}${f.distinct_from_parent === true ? ' [distinct compound]' : ''}`).join(' | '),
      r.alternates.map((a) => `${a.qid || a.label} (${a.origin})`).join(' | '),
      r.registry?.agreement ?? '', r.rationale,
    ];
    lines.push(cells.map(csvCell).join(','));
  }
  return `${lines.join('\n')}\n`;
}
