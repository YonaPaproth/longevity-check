import { getCollection } from 'astro:content';
import { readdirSync } from 'node:fs';
import matter from 'gray-matter';
import { associations, priceFreshness, priceMaxAgeDays, resolveStudies } from '../../../lib/evidence';
import { compositeScore, WEIGHTS } from '../../../utils/scoring';

export function getStaticPaths() {
  return ['de', 'en'].map(locale => ({ params: { locale } }));
}

// Index only registry files. A reference never becomes a filesystem path.
const directory = 'data/sources/studies';
const registry = new Map(readdirSync(directory).filter(file => file.endsWith('.yaml')).map(file => {
  const { data } = matter.read(directory + '/' + file);
  return [String(data.id), data];
}));
const asOf = new Date();
asOf.setUTCHours(0, 0, 0, 0);

export async function GET({ params: { locale } }: { params: { locale: string } }) {
  const en = locale === 'en';
  const base = 'https://mikroscore.com' + (en ? '/en' : '');
  const [ingredients, products, claims] = await Promise.all([
    en ? getCollection('enIngredients') : getCollection('ingredients'),
    en ? getCollection('enProducts') : getCollection('products'),
    en ? getCollection('enClaims') : getCollection('claims'),
  ]);
  const known = new Set(ingredients.map(({ data }) => data.slug));
  function record(d: { slug: string; title: string; summary: string; publishedAt: Date; updatedAt?: Date }, path: string) {
    return {
      slug: d.slug, title: d.title, summary: d.summary,
      publishedAt: d.publishedAt, updatedAt: d.updatedAt ?? null,
      url: base + '/' + path + '/' + d.slug + '/',
    };
  }

  return Response.json({
    version: 1, locale, asOf, priceMaxAgeDays,
    methodology: { url: base + (en ? '/methodology/' : '/methodik/'), weights: WEIGHTS },
    limitations: en
      ? 'Study quality labels derive from study design. Missing data do not establish safety or absence of conflicts. Ingredient findings may not apply to a specific product.'
      : 'Qualitätsangaben beruhen auf dem Studiendesign. Fehlende Daten belegen weder Sicherheit noch Interessenfreiheit. Wirkstoffbefunde sind nicht immer auf ein Produkt übertragbar.',
    ingredients: ingredients.map(({ data: d }) => ({
      ...record(d, en ? 'ingredients' : 'wirkstoffe'),
      category: d.category, aliases: d.aliases,
      external_ids: d.external_ids,
      evidenceLevel: Number(d.evidenceLevel), evidenceScope: d.evidence_scope ?? null, evidenceBasis: d.evidence_basis ?? null, evidenceSummary: d.evidenceSummary,
      safetyRating: d.safety_rating, safetyScope: d.safety_scope ?? null, typicalDoseMg: d.typical_dose_mg ?? null,
      efsaClaimsAllowed: d.efsa_health_claims_allowed, efsaNotes: d.efsa_notes ?? null,
      studies: resolveStudies(registry, d.keyStudyIds, d.key_studies),
    })),
    products: products.map(({ data: d }) => ({
      ...record(d, en ? 'products' : 'produkte'),
      brand: d.vendor, primaryIngredient: d.ingredient,
      ingredients: associations(known, d.ingredient, d.containedIngredients?.map(i => i.slug)),
      priceEur: d.priceEur, pricePerDayEur: d.pricePerDayEur,
      lastPriceCheck: d.lastPriceCheck ?? null, priceFreshness: priceFreshness(d.lastPriceCheck, asOf),
      ratings: d.ratings, transparencyScore: Number(compositeScore(d.ratings).toFixed(2)),
      verdict: d.verdict, reasoning: d.verdictNote, safetyCap: d.safetyCap ?? null,
    })),
    claims: claims.map(({ data: d }) => ({
      ...record(d, 'claims'),
      ingredients: associations(known, d.ingredient, d.claimContext?.relatedIngredients),
      verdict: d.verdict, reasoning: d.verdictNote,
      humanEvidence: d.claimContext?.humanEvidence ?? null,
      animalEvidence: d.claimContext?.animalEvidence ?? null,
      references: d.sources.map(({ label, url }) => ({ label, url })),
      studies: resolveStudies(registry, d.studyIds),
    })),
  }, { headers: { 'Cache-Control': 'public, max-age=3600' } });
}
