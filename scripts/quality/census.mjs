// Counts opportunities in the published content and recalculates what can be recalculated. Read-only.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { sha256 } from '../qa/benchmark/config.mjs';

const matter = createRequire(import.meta.url)('gray-matter');
const yaml = (file) => matter(`---\n${fs.readFileSync(file, 'utf8').replace(/^---\r?\n/, '').replace(/\r?\n---\s*$/, '')}\n---\n`).data;
const list = (dir, ext) => fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort();
const SAFETY = ['kontraindiziert_bei', 'hat_interaktion_mit', 'hat_nebenwirkung'], SCORES = ['evidenceForIngredient', 'valueForMoney', 'productQuality', 'labelHonesty', 'thirdPartyTesting'];
const LABEL = ['priceEur', 'doseMg', 'servingsPerPack'];

/** One cent of tolerance for rounding. `servingIntervalDays` is the number of days one serving covers. */
export const pricePerDayFits = (p) => Math.abs(p.priceEur / (p.servingsPerPack * (p.servingIntervalDays ?? 1)) - p.pricePerDayEur) <= 0.0101;

/** @param scoring functions of src/utils/scoring.ts, so that the formula exists once */
export function census(root, { compositeScore, autoVerdict }) {
  const at = (...p) => path.join(root, ...p);
  const dossiers = list(at('data/sources/ingredients'), '.yaml').map((f) => yaml(at('data/sources/ingredients', f)));
  const relations = list(at('data/relations/by-entity'), '.json').flatMap((f) => { const d = JSON.parse(fs.readFileSync(at('data/relations/by-entity', f), 'utf8')); return Array.isArray(d) ? d : d.relations ?? []; });
  const page = (dir) => new Map(list(at(dir), '.mdx').map((f) => [f, matter(fs.readFileSync(at(dir, f), 'utf8')).data]));
  const de = page('src/content/products'), en = page('src/content/en/products');
  const studies = dossiers.flatMap((d) => d.key_studies ?? []), sum = (l, f) => l.reduce((s, x) => s + f(x), 0), pages = [...de, ...en];
  const products = new Set(pages.map(([f]) => f)); // both languages show the same numbers, so a product counts once
  const pairs = [...de].filter(([f]) => en.has(f));
  const opportunities = {
    study_identity: studies.length, study_statement: studies.filter((s) => s.finding?.de && s.finding?.en).length, study_translation: studies.filter((s) => s.finding?.de && s.finding?.en).length,
    evidence_level: dossiers.filter((d) => d.meta.evidenceLevel).length, safety_completeness: dossiers.length, safety_statement: relations.filter((r) => SAFETY.includes(r.relation ?? r.type)).length,
    dose_statement: dossiers.filter((d) => d.meta.typical_dose_mg !== undefined).length, regulatory_statement: dossiers.filter((d) => d.efsa_notes?.de && d.efsa_notes?.en).length, prose_claim: null,
    product_label: sum([...de.values()], (p) => LABEL.filter((k) => p[k] !== undefined).length), product_score: sum([...de.values()], (p) => SCORES.filter((k) => p.ratings?.[k]).length), product_translation: pairs.length,
    price_per_day: products.size, verdict: products.size, graph_link: relations.length,
  };
  const flagged = (test) => [...new Set(pages.filter(([, p]) => !test(p)).map(([f]) => f.slice(0, -4)))].sort();
  const price = flagged(pricePerDayFits), verdict = flagged((p) => p.verdict === autoVerdict(compositeScore(p.ratings), p.ratings.evidenceForIngredient.score));
  const differs = pairs.filter(([f, p]) => { const q = en.get(f); return [...LABEL, 'pricePerDayEur', 'servingIntervalDays', 'verdict'].some((k) => p[k] !== q[k]) || SCORES.some((k) => p.ratings[k].score !== q.ratings[k].score); }).map(([f]) => f.slice(0, -4));
  return { dossiers: dossiers.length, products: products.size, opportunities, signals: { price_per_day: price, verdict, product_numbers_de_en: differs } };
}

/** Counts of independent reviews (scripts/qa/review.mjs). `series` holds the reports of one dossier in order. No name leaves this function. */
export function reviewCounts(series) {
  const n = { dossiers: series.length, passed_first: 0, checked: 0, claims_with_finding: 0, findings: { critical: 0, major: 0, minor: 0 }, second_reviews: 0, resolved: 0, earlier: 0, new_later: 0 };
  for (const reports of series) {
    const [first, second] = reports, claims = new Set(first.evidence.map((e) => e.claim)), seen = new Set(first.findings.map((f) => f.id));
    if (first.outcome === 'pass') n.passed_first++;
    n.checked += claims.size; n.claims_with_finding += new Set(first.findings.map((f) => f.claim).filter((c) => claims.has(c))).size;
    for (const f of first.findings) n.findings[f.severity]++;
    if (second) { n.second_reviews++; n.earlier += seen.size; n.resolved += second.findings.filter((f) => seen.has(f.id) && f.disposition === 'resolved').length; n.new_later += second.findings.filter((f) => !seen.has(f.id)).length; }
  }
  return n;
}

/** Simple random sample that anyone can draw again. The seed must be fixed before the content is looked at. */
export const draw = (ids, seed, n) => {
  if (new Set(ids).size !== ids.length) throw new Error('an item is listed twice');
  if (!seed || n > ids.length) throw new Error('a sample needs a seed and enough items');
  return ids.map((id) => [sha256(`${seed}|${id}`), id]).sort((a, b) => (a[0] < b[0] ? -1 : 1)).slice(0, n).map(([, id]) => id);
};
export function frames(root) {
  const slugs = (dir) => list(path.join(root, dir), '.yaml').map((f) => f.slice(0, -5));
  const dossiers = slugs('data/sources/ingredients');
  return { dossiers, products: slugs('data/sources/products'), statements: dossiers.flatMap((d) => (yaml(path.join(root, 'data/sources/ingredients', `${d}.yaml`)).key_studies ?? []).map((s, i) => `${d}#${i + 1}`)) };
}
