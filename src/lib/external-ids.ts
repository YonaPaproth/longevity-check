import { z } from 'zod';

// Review boundary, independent of aliases and of the values supplied by the
// source. Pin each reviewed item revision and its independent corroboration.
// See data/sources/schema.md before extending this list.
const reviewed = new Map<string, readonly [string, number, string]>([
  ['5-htp', ['Q238544', 2584857958, 'https://pubchem.ncbi.nlm.nih.gov/compound/439280']],
  ['magnesium', ['Q660', 2583338720, 'https://pubchem.ncbi.nlm.nih.gov/compound/5462224']],
  ['rhodiola', ['Q161665', 2583237444, 'https://www.gbif.org/species/2985688']],
] as const);

/** Read-only view of the reviewed registry for tooling (reconciliation reports). It cannot add or change entries. */
export function reviewedIdentity(slug: string): { qid: string; revision: number; evidence_url: string } | undefined {
  const entry = reviewed.get(slug);
  return entry ? { qid: entry[0], revision: entry[1], evidence_url: entry[2] } : undefined;
}

export function reviewedSlugs(): string[] {
  return [...reviewed.keys()].sort();
}

export const externalIdsSchema = z.strictObject({
  wikidata: z.strictObject({
    qid: z.string().regex(/^Q[1-9][0-9]*$/),
    revision: z.number().int().positive(),
    evidence_url: z.url({ protocol: /^https$/ }),
    reviewed_at: z.iso.date().refine(date => date <= new Date().toISOString().slice(0, 10)),
    status: z.literal('verified'),
  }),
});

export type ExternalIds = z.infer<typeof externalIdsSchema>;

export function matchesReview(slug: string, ids?: ExternalIds): boolean {
  if (!ids) return true;
  const { qid, revision, evidence_url } = ids.wikidata;
  const expected = reviewed.get(slug);
  return !!expected && expected[0] === qid && expected[1] === revision && expected[2] === evidence_url;
}

export const ingredientIdentity = z.object({
  slug: z.string(),
  external_ids: externalIdsSchema.optional(),
  sameAs: z.never().optional(),
}).refine(value => matchesReview(value.slug, value.external_ids), {
  path: ['external_ids'],
  message: 'No matching identity review for this ingredient, Wikidata revision and evidence',
});
