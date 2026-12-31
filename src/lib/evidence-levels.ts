/**
 * Single source for the ingredient evidence levels (1–5): labels and public
 * definitions. Badges, filters, both methodology pages and the AI summary use
 * it. data/schema/ingredient-source.schema.yaml, data/schema/entity.schema.json,
 * data/sources/schema.md and public/llms-full.txt repeat the English
 * definitions; test-validators/evidence-levels.test.mjs keeps them in step.
 */
export type EvidenceLevel = '1' | '2' | '3' | '4' | '5';
export type Locale = 'de' | 'en';

export const EVIDENCE_LEVELS: Record<EvidenceLevel, Record<Locale, { label: string; definition: string }>> = {
  '1': {
    de: { label: 'Starke Evidenz', definition: 'Mehrere konsistente RCTs (randomisierte Studien) am Menschen. Meta-Analysen liegen vor. Der Effekt ist gut repliziert.' },
    en: { label: 'Strong Evidence', definition: 'Multiple consistent RCTs in humans. Meta-analyses available. Effect is well-replicated.' },
  },
  '2': {
    de: { label: 'Moderate Evidenz', definition: 'Mindestens ein solider RCT am Menschen. Der Effekt ist plausibel, muss aber weiter repliziert werden.' },
    en: { label: 'Moderate Evidence', definition: 'At least one solid RCT in humans. Effect is plausible but needs more replication.' },
  },
  '3': {
    de: { label: 'Begrenzte Evidenz', definition: 'Nur Beobachtungsstudien oder kleine RCTs. Die Humanevidenz ist vorläufig.' },
    en: { label: 'Limited Evidence', definition: 'Observational studies or small RCTs only. Human evidence is preliminary.' },
  },
  '4': {
    de: { label: 'Nur Tierstudien', definition: 'Nur Tier- oder In-vitro-Daten. Keine überzeugende Humanevidenz.' },
    en: { label: 'Animal Studies Only', definition: 'Animal or in vitro data only. No convincing human evidence.' },
  },
  '5': {
    de: { label: 'Keine Studien', definition: 'Keine relevanten Studien oder nur Testimonials und Fallberichte.' },
    en: { label: 'No Studies', definition: 'No relevant studies, or evidence is limited to testimonials and case reports.' },
  },
};

/**
 * Classes that do not rate trials. For an essential nutrient the need is
 * established by its functions in the body, so the RCT-based definitions above
 * do not apply. The numeric level stays in the data for existing consumers.
 */
export type EvidenceBasis = 'essential-nutrient';

export const EVIDENCE_BASES: Record<EvidenceBasis, Record<Locale, { label: string; definition: string }>> = {
  'essential-nutrient': {
    de: { label: 'Essenzieller Nährstoff', definition: 'Der Körper braucht diesen Nährstoff. Eingestuft ist nur diese lebenswichtige Funktion, nicht die Studienlage zu Präparaten. Ob ein Präparat bei ausreichender Versorgung nützt, sagt die Einstufung nicht.' },
    en: { label: 'Essential Nutrient', definition: 'The body needs this nutrient. The class covers only this essential function, not trials of supplements. It does not say whether a supplement helps people with adequate intake.' },
  },
};

/** Optional limits of a level: what it was assessed for (scope) and whether it rates trials at all (basis). */
export interface EvidenceLimits {
  scope?: string;
  basis?: EvidenceBasis;
}

/** Value of the evidence filter on the ingredient lists. */
export const evidenceKey = (d: { evidenceLevel: string; evidence_basis?: EvidenceBasis }): string => d.evidence_basis ?? d.evidenceLevel;

export function evidenceLabel(level: string | number, locale: Locale, { scope, basis }: EvidenceLimits = {}): string {
  const label = EVIDENCE_BASES[(basis ?? level) as EvidenceBasis]?.[locale].label
    ?? EVIDENCE_LEVELS[String(level) as EvidenceLevel]?.[locale].label ?? String(level);
  return scope ? `${label} (${scope})` : label;
}

/** "What is not supported" line of the dossier summary, consistent with the definitions above. */
export function evidenceGap(level: string | number, locale: Locale, { scope, basis }: EvidenceLimits = {}): string {
  if (basis === 'essential-nutrient') {
    return locale === 'de'
      ? 'Ein zusätzlicher Nutzen von Präparaten bei ausreichender Versorgung. Die Einstufung gilt nur für die lebenswichtige Funktion des Nährstoffs.'
      : 'An added benefit of supplements in people with adequate intake. The class covers only the essential function of the nutrient.';
  }
  if (scope) {
    // Lead with the scope: larger trials may exist outside it.
    const small = Number(level) === 3;
    return locale === 'de'
      ? `Bewertet ist hier nur: ${scope}. ${small ? 'Dafür gibt es nur Beobachtungsstudien oder kleine RCTs, ein Nutzen ist nicht gesichert. Die Langzeit-Sicherheit ist dabei weitgehend unerforscht.' : evidenceGap(level, locale)} Studien an anderen Gruppen oder mit anderer Anwendung zählen für die Stufe nicht.`
      : `Only this is rated here: ${scope}. ${small ? 'For this there are only observational studies or small RCTs, and a benefit is not confirmed. Its long-term safety is largely unexplored.' : evidenceGap(level, locale)} Studies in other groups or of other uses do not count towards the level.`;
  }
  const n = Number(level);
  if (n <= 2) {
    return locale === 'de'
      ? 'Langzeit-Sicherheit und seltene Nebenwirkungen beim Menschen sind noch unzureichend untersucht.'
      : 'Long-term safety and rare adverse effects in humans remain insufficiently studied.';
  }
  if (n === 3) {
    return locale === 'de'
      ? 'Ein gesicherter Nutzen beim Menschen: Es gibt nur Beobachtungsstudien oder kleine RCTs. Langzeit-Sicherheit beim Menschen weitgehend unerforscht.'
      : 'A confirmed benefit in humans: there are only observational studies or small RCTs. Long-term safety in humans is largely unexplored.';
  }
  return locale === 'de'
    ? 'Klinische Humanstudien fehlen oder sind sehr schwach. Langzeit-Sicherheit beim Menschen weitgehend unerforscht.'
    : 'Clinical human trials are absent or very weak. Long-term safety in humans is largely unexplored.';
}
