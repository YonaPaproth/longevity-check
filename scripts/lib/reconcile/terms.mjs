// Deterministic term extraction and scope classification for one ingredient dossier.
//
// Principles (see data/reconciliation/README.md):
//  - Identity comes from the TITLE. Aliases can corroborate or contradict, never create a match.
//  - Salt/hydrate/extract wording is recorded as scope, never silently dropped.
//  - Everything here is pure and offline, so it is fully unit-testable.

export const normalize = (s) => String(s ?? '').normalize('NFKC').replace(/\s+/g, ' ').trim();

// Wording that names a salt, hydrate, ester or other specific FORM of a parent compound.
const FORM_RE = new RegExp(
  [
    'hydrochlorid', 'hydrochloride', '\\bhcl\\b', 'monohydrat', 'dihydrat', 'anhydr', 'sulfat', 'sulphate',
    'citrat', 'oxid\\b', 'oxide', 'glycinat', 'bisglycinat', 'malat', 'orotat', 'picolinat', 'gluconat',
    'carbonat', 'chlorid', 'chloride', 'threonat', 'acetat', 'phosphat', 'selenit', 'selenomethionin',
    'natrium', 'sodium', 'taurat', 'lactat', 'laktat', 'fumarat', 'succinat', 'ascorbat', 'tartrat',
    'bitartrat', '\\bester\\b', 'cyanocobalamin', 'methylcobalamin', 'hydroxocobalamin', 'pantothenat',
    'hefe', 'peptid', 'triglycerid', 'nitrat', 'nitrate', 'tetrahydrofolat', 'iodid', 'jodid',
  ].join('|'),
  'i',
);
const EXTRACT_RE = /\bextract\b|\bextrakt\b|-extrakt\b|\bshr-5\b|standardi[sz]ed|\bmitopure\b|\bniagen\b|\bbioperine\b|\bsharp-ps\b|\btru niagen\b/i;
const MIXTURE_RE = /multivitamin|multi-vitamin|probiotic|probiotika/i;
const STRAIN_RE = /\b(?:ATCC|DSM|CNCM|NCIMB|LMG)\b|\bstrain\b|\bstamm\b|\b[A-Za-z]+\s[a-z]+\s+[A-Z]{0,4}[ -]?\d{3,}\b/;
const RACEMIC_RE = /\bD,?\s?L-|\bDL-|racem/i;
const DEFINED_RE = /(?:^|[\s(,/])[LDRS]-(?=[A-Za-z0-9])|\((?:\+|-)\)/;

export const isFormTerm = (term) => FORM_RE.test(term);
export const isExtractTerm = (term) => EXTRACT_RE.test(term);

/** "Name (Extra / Other)" -> { base, parens: ["Extra", "Other"] }; splits on / and + inside parentheses. */
export function splitTitle(title) {
  const t = normalize(title);
  const parens = [];
  const base = normalize(t.replace(/\(([^)]*)\)/g, (_, inner) => {
    for (const part of inner.split(/\s*[/+,]\s*/)) {
      const p = normalize(part);
      if (p) parens.push(p);
    }
    return ' ';
  }));
  return { base, parens };
}

/** Candidate binomials ("Genus epithet") found in free text; case normalised, deduplicated, capped. */
export function extractBinomials(texts, cap = 4) {
  const seen = new Set();
  const out = [];
  for (const raw of texts) {
    // Tokens with digits (strain numbers, "B12", "D3") are dropped; the rest of the text is still searched.
    const text = normalize(raw).split(' ').filter((w) => !/\d/.test(w)).join(' ');
    if (isFormTerm(text)) continue;
    const re = /\b([A-Z][a-z]{2,})\s+([A-Za-z][a-z-]{2,})\b/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const name = `${m[1]} ${m[2].toLowerCase()}`;
      if (!seen.has(name)) {
        seen.add(name);
        out.push(name);
      }
    }
  }
  return out.slice(0, cap);
}

/** Single capitalised words that might be a genus ("Panax", "Astragalus"). */
export function genusCandidates(texts) {
  const out = [];
  for (const raw of texts) {
    const t = normalize(raw);
    if (/^[A-Z][a-z]{3,}$/.test(t) && !out.includes(t)) out.push(t);
  }
  return out;
}

/** Stereochemical expectation stated by the dossier wording. */
export function stereoExpectation(titleTerms, aliasTerms) {
  const scan = (terms) => ({
    defined: terms.some((t) => DEFINED_RE.test(t) && !RACEMIC_RE.test(t)),
    racemic: terms.some((t) => RACEMIC_RE.test(t)),
  });
  const title = scan(titleTerms);
  if (title.defined && title.racemic) return { expectation: 'conflict', source: 'title' };
  if (title.defined) return { expectation: 'defined', source: 'title' };
  if (title.racemic) return { expectation: 'racemic', source: 'title' };
  const alias = scan(aliasTerms);
  if (alias.defined && alias.racemic) return { expectation: 'conflict', source: 'alias' };
  if (alias.defined) return { expectation: 'defined', source: 'alias' };
  if (alias.racemic) return { expectation: 'racemic', source: 'alias' };
  return { expectation: 'unspecified', source: 'none' };
}

/**
 * Builds the search terms and scope flags for one dossier.
 * @param {{slug:string,titleEn:string,titleDe:string,aliases:string[],category?:string}} src
 */
export function buildTerms(src) {
  const flags = new Set(); // disqualifying for "exact"
  const advisory = new Set(); // shown to the reviewer, not disqualifying
  const titleParts = [src.titleEn, src.titleDe].filter(Boolean).map(splitTitle);

  // Title-derived terms (identity). The base words and non-form parentheticals vote; form parentheticals do not.
  const titleTerms = [];
  const formTerms = [];
  for (const { base, parens } of titleParts) {
    if (base) titleTerms.push(base);
    for (const p of parens) {
      if (isFormTerm(p) || isExtractTerm(p)) {
        const containsBase = base && p.toLowerCase().includes(base.toLowerCase());
        formTerms.push(p);
        if (isExtractTerm(p)) flags.add('title-names-extract');
        else if (containsBase) advisory.add('salt-forms-in-scope');
        else flags.add('title-names-specific-form');
      } else {
        titleTerms.push(p);
      }
    }
  }
  const titleTermsUnique = [...new Set(titleTerms.map(normalize))].filter(Boolean);

  // Alias-derived terms: corroboration and conflict detection only.
  const aliasTerms = [];
  const aliasForms = [];
  for (const a of src.aliases ?? []) {
    const t = normalize(a);
    if (!t) continue;
    if (isExtractTerm(t)) advisory.add('extract-or-trade-name-in-aliases');
    else if (isFormTerm(t)) aliasForms.push(t);
    else aliasTerms.push(t);
  }
  if (aliasForms.length > 0) advisory.add('salt-forms-in-scope');
  const forms = [...new Set([...formTerms, ...aliasForms])].sort();

  const wholeTitle = [src.titleEn, src.titleDe].filter(Boolean).join(' | ');
  if (/\+|&/.test(wholeTitle) || MIXTURE_RE.test(wholeTitle)) flags.add('multi-entity');
  if (STRAIN_RE.test(wholeTitle) || (src.aliases ?? []).some((a) => STRAIN_RE.test(a))) flags.add('strain-specific');

  const titleTextAll = titleParts.flatMap(({ base, parens }) => [base, ...parens]);
  const titleBinomials = extractBinomials(titleTextAll);
  const aliasBinomials = extractBinomials(src.aliases ?? []).filter((b) => !titleBinomials.includes(b));
  const genera = genusCandidates(titleTextAll);

  return {
    slug: src.slug,
    titleTerms: titleTermsUnique,
    aliasTerms: [...new Set(aliasTerms)],
    forms,
    titleBinomials,
    aliasBinomials,
    genera,
    stereo: stereoExpectation(titleTermsUnique, aliasTerms),
    flags: [...flags].sort(),
    advisory: [...advisory].sort(),
  };
}

/** Normalised key for comparing a term with a label. */
export const labelKey = (s) => normalize(s).toLowerCase().replace(/[^a-z0-9]+/g, '');

// Wikidata items that are a charge/hydration/tautomer VARIANT of the base entity ("creatine zwitterion").
const VARIANT_LABEL_RE = /zwitterion|\banion\b|\bcation\b|\(\d?[+-]\)|conjugate (?:acid|base)|\bion\b|hydrate|\bsalt\b|tautomer|radical|\bhydrochloride\b/i;
export const isVariantLabel = (label) => VARIANT_LABEL_RE.test(label ?? '');
