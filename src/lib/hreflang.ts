/**
 * Single source of truth for DE/EN page pairing.
 *
 * BaseLayout derives every hreflang tag from this module, and the sitemap integration reads the tags back from
 * the built HTML. Pages must not hand-write hreflang, otherwise pairs stop being reciprocal.
 */

/** Pages that exist once per language. German-only pages (e.g. /impressum/) are deliberately absent. */
const PAGES: [de: string, en: string][] = [
  ['/', '/en/'],
  ['/claims/', '/en/claims/'],
  ['/ernaehrungs-check/', '/en/nutrient-check/'],
  ['/evidenzpruefung/', '/en/evidence-review/'],
  ['/graph/', '/en/graph/'],
  ['/methodik/', '/en/methodology/'],
  ['/produkte/', '/en/products/'],
  ['/research-review/', '/en/research-review/'],
  ['/stack-builder/', '/en/stack-builder/'],
  ['/tools/api/', '/en/tools/api/'],
  ['/transparenz/', '/en/transparency/'],
  ['/wirkstoffe/', '/en/ingredients/'],
  ['/wirkstoffe/alle/', '/en/ingredients/all/'],
  ['/wirkstoffe/kategorie/', '/en/ingredients/category/'],
  ['/wirkstoffe/nach-wirkung/', '/en/ingredients/by-effect/'],
];

/** Claims are the only section with translated slugs. Add a pair here whenever a claim exists in both languages. */
export const CLAIM_PAIRS: [de: string, en: string][] = [
  ['ashwagandha-cortisol-senken', 'ashwagandha-eliminates-stress'],
  ['berberin-wie-ozempic', 'berberine-like-ozempic'],
  ['bor-bedeutungsloses-spurenelement', 'boron-meaningless-trace-mineral'],
  ['curcumin-besser-als-ibuprofen', 'curcumin-better-than-ibuprofen'],
  ['flohsamen-nur-verstopfung', 'psyllium-only-constipation'],
  ['gefilterter-kaffee-cholesterin', 'filtered-coffee-cholesterol'],
  ['glycin-nicht-essentiell-unwichtig', 'glycine-non-essential-unimportant'],
  ['kaffee-blockiert-supplements', 'coffee-blocks-supplements'],
  ['kollagen-bringt-wirklich-etwas', 'collagen-actually-works'],
  ['kreatin-nur-fuer-muskeln', 'creatine-only-for-muscles'],
  ['krilloel-besser-als-fischoel', 'krill-oil-better-than-fish-oil'],
  ['l-theanin-gegen-stress', 'l-theanine-against-stress'],
  ['magnesium-hilft-beim-schlafen', 'magnesium-helps-sleep'],
  ['nmn-verlaengert-das-leben', 'nmn-extends-lifespan'],
  ['omega-3-macht-schlau', 'omega-3-makes-you-smart'],
  ['safran-preis-gesundheit', 'saffron-worth-the-price-for-health'],
  ['selen-deutschland-gut-versorgt', 'selenium-germany-well-supplied'],
  ['taurin-longevity-wirkstoff', 'taurine-longevity-ingredient'],
  ['vitamin-d-ohne-fett-wirkungslos', 'vitamin-d-without-fat-ineffective'],
  ['zink-immer-morgens', 'zinc-always-in-morning'],
];

/** Sections whose detail pages share one slug in both languages. Longest prefix first. */
const SECTIONS = [
  // Both languages are generated from the same category and symptom lists, so every page has a counterpart.
  { de: '/wirkstoffe/kategorie/', en: '/en/ingredients/category/' },
  { de: '/wirkstoffe/nach-wirkung/', en: '/en/ingredients/by-effect/' },
  // Dossiers are published per language, so a counterpart must be looked up.
  { de: '/wirkstoffe/', en: '/en/ingredients/', content: 'ingredients' },
  { de: '/produkte/', en: '/en/products/', content: 'products' },
  { de: '/research-review/', en: '/en/research-review/', content: 'researchReview' },
] as const;

export type PairedContent = 'ingredients' | 'products' | 'researchReview';

const PAGE_LOOKUP = new Map<string, { de: string; en: string }>();
for (const [de, en] of [
  ...PAGES,
  ...CLAIM_PAIRS.map(([de, en]) => [`/claims/${de}/`, `/en/claims/${en}/`]),
]) {
  PAGE_LOOKUP.set(de, { de, en });
  PAGE_LOOKUP.set(en, { de, en });
}

/** Canonical form of a page path: exactly one trailing slash. */
export function withTrailingSlash(path: string): string {
  return path.endsWith('/') ? path : `${path}/`;
}

/**
 * Returns both language versions of a page, or undefined if it exists in one language only.
 * `isTranslated` reports whether a dossier slug is published in both languages.
 */
export async function getLanguagePair(
  pathname: string,
  isTranslated: (content: PairedContent, slug: string) => Promise<boolean>,
): Promise<{ de: string; en: string } | undefined> {
  const path = withTrailingSlash(pathname);
  const page = PAGE_LOOKUP.get(path);
  if (page) return page;

  for (const section of SECTIONS) {
    const prefix = [section.de, section.en].find((p) => path.startsWith(p));
    if (!prefix) continue;
    const slug = path.slice(prefix.length, -1);
    if ('content' in section && !(await isTranslated(section.content, slug))) return undefined;
    return { de: `${section.de}${slug}/`, en: `${section.en}${slug}/` };
  }
  return undefined;
}
