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

export function evidenceLabel(level: string | number, locale: Locale): string {
  return EVIDENCE_LEVELS[String(level) as EvidenceLevel]?.[locale].label ?? String(level);
}

/** "What is not supported" line of the dossier summary, consistent with the definitions above. */
export function evidenceGap(level: string | number, locale: Locale): string {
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
