import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { externalIdsSchema } from '../src/lib/external-ids';
import { autoVerdict, compositeScore, WEIGHTS } from '../src/utils/scoring';

const text = z.string();
const optionalText = text.nullable();
const date = z.iso.datetime();
const record = {
  slug: text, title: text, summary: text, url: z.url(),
  publishedAt: date, updatedAt: date.nullable(),
};
const associations = z.array(z.strictObject({ slug: text, resolved: z.boolean() }));
const studies = z.array(z.strictObject({
  id: optionalText, provenance: z.enum(['registry', 'inline', 'unresolved']),
  title: optionalText, authors: optionalText, pmid: optionalText, year: z.int().nullable(),
  url: z.url().nullable(), finding: optionalText, studyType: optionalText,
  evidenceQuality: optionalText, n: z.int().positive().nullable(), coi: optionalText,
  effectSize: optionalText, limitations: optionalText,
}));
const dimensions = z.enum(Object.keys(WEIGHTS) as (keyof typeof WEIGHTS)[]);
const score = z.number().min(0).max(10);
const feed = z.strictObject({
  version: z.literal(1), locale: z.enum(['de', 'en']), asOf: date,
  priceMaxAgeDays: z.literal(90), limitations: text.min(1),
  methodology: z.strictObject({ url: z.url(), weights: z.record(dimensions, z.number()) }),
  ingredients: z.array(z.strictObject({
    ...record, category: text, aliases: z.array(text), external_ids: externalIdsSchema.optional(),
    evidenceLevel: z.int().min(1).max(5), evidenceScope: optionalText, evidenceBasis: z.enum(['essential-nutrient']).nullable(), evidenceSummary: text, safetyRating: text, safetyScope: optionalText,
    typicalDoseMg: z.number().nullable(), efsaClaimsAllowed: z.boolean(), efsaNotes: optionalText, studies,
  })),
  products: z.array(z.strictObject({
    ...record, brand: text, primaryIngredient: text, ingredients: associations,
    priceEur: z.number(), pricePerDayEur: z.number(), lastPriceCheck: date.nullable(),
    priceFreshness: z.enum(['current', 'stale', 'unknown']),
    ratings: z.record(dimensions, z.strictObject({ score, explanation: text })),
    transparencyScore: score, verdict: text, reasoning: text,
    safetyCap: z.strictObject({
      rule: z.enum(['eu-rule', 'eu-unconfirmed', 'upper-level', 'official-advice']), reason: text, sourceLabel: text, sourceUrl: z.url(), checkedAt: date,
    }).nullable(),
  })),
  claims: z.array(z.strictObject({
    ...record, ingredients: associations, verdict: text, reasoning: text, studies,
    humanEvidence: optionalText, animalEvidence: optionalText,
    references: z.array(z.strictObject({ label: text, url: z.url() })),
  })),
});

test('both v1 feeds use the public schema and published canonical URLs', async ({ request }) => {
  const [de, en] = await Promise.all(['de', 'en'].map(async locale => {
    const response = await request.get('/data/v1/' + locale + '.json');
    expect(response.ok()).toBe(true);
    const data = feed.parse(await response.json());
    expect(data.locale).toBe(locale);
    expect(data.methodology.weights).toEqual(WEIGHTS);
    for (const { url } of [...data.ingredients, ...data.claims, ...data.products, data.methodology]) {
      const path = new URL(url).pathname;
      expect(path.startsWith('/en/')).toBe(locale === 'en');
      const html = readFileSync('dist' + path + 'index.html', 'utf8');
      if (!html.includes('rel="canonical" href="' + url + '"')) throw Error(url);
    }
    expect(data.products.some(p => p.ingredients.length > 1)).toBe(true);
    for (const p of data.products) {
      expect(p.transparencyScore).toBe(Number(compositeScore(p.ratings).toFixed(2)));
      if (p.safetyCap) expect(p.verdict).toBe(autoVerdict(compositeScore(p.ratings), p.ratings.evidenceForIngredient.score, p.safetyCap.rule));
      expect(p.ingredients[0].slug).toBe(p.primaryIngredient);
    }
    expect(data.claims.flatMap(c => c.studies).some(s => s.provenance === 'registry')).toBe(true);
    expect(data.ingredients.find(i => i.slug === '5-htp')?.external_ids?.wikidata.qid).toBe('Q238544');
    return data;
  }));
  expect(de.ingredients.map(i => i.slug).sort()).toEqual(en.ingredients.map(i => i.slug).sort());
  expect(de.claims.length).toBe(en.claims.length);
  // English has an additional product review.
  expect(en.products.map(p => p.slug)).toEqual(expect.arrayContaining(de.products.map(p => p.slug)));
  expect((await request.get('/data/v1/fr.json')).status()).toBe(404);
});

test('original exports still serve their legacy fields', async ({ request }) => {
  for (const [file, key, field] of [
    ['wirkstoffe', 'ingredients', 'keyStudies'], ['products', 'products', 'ingredientId'],
    ['claims', 'claims', 'verdictDe'],
  ]) {
    const response = await request.get('/data/' + file + '.json');
    expect((await response.json())[key][0]).toHaveProperty(field);
  }
});
