/**
 * The only mapping from a registry `study_type` to an evidence category. Used by the
 * generator (graph data and API), the graph viewer and the by-effect pages.
 *
 * The category describes the study design, not how good or relevant a study is.
 */
export const STUDY_TIERS = [
  // key, rank for sorting, labels, colour in the graph viewer, badge classes
  { key: 'meta_analysis', rank: 6, de: 'Meta-Analyse', en: 'Meta-Analysis', color: '#0d9488', badge: 'bg-teal-100 text-teal-800' },
  { key: 'systematic_review', rank: 5, de: 'Systematische Übersicht', en: 'Systematic Review', color: '#0891b2', badge: 'bg-cyan-100 text-cyan-800' },
  { key: 'human_rct', rank: 4, de: 'RCT', en: 'RCT', color: '#3b82f6', badge: 'bg-blue-100 text-blue-800' },
  { key: 'human_trial', rank: 3, de: 'Klinische Studie', en: 'Clinical Trial', color: '#6366f1', badge: 'bg-indigo-100 text-indigo-800' },
  { key: 'human_observational', rank: 2, de: 'Beobachtung', en: 'Observational', color: '#f59e0b', badge: 'bg-amber-100 text-amber-800' },
  { key: 'expert_review', rank: 1, de: 'Übersichtsarbeit', en: 'Review Article', color: '#94a3b8', badge: 'bg-slate-100 text-slate-600' },
] as const;

export type StudyTier = (typeof STUDY_TIERS)[number]['key'];

const STUDY_TYPE_TO_EVIDENCE: Record<string, StudyTier> = {
  'Meta-Analysis': 'meta_analysis',
  // The designs a review includes are unknown here, so it is never counted as a meta-analysis or RCT.
  'Systematic Review': 'systematic_review',
  'Umbrella Review': 'systematic_review',
  'RCT': 'human_rct',
  // Human trials that the registry does not confirm as randomized: never human_rct.
  'Controlled Clinical Trial': 'human_trial',
  'Clinical Trial': 'human_trial',
  'Clinical Trial Phase I': 'human_trial',
  'Clinical Trial Phase II': 'human_trial',
  'Clinical Trial Phase III': 'human_trial',
  'Clinical Trial Phase IV': 'human_trial',
  'Uncontrolled Trial': 'human_trial',
  'Multicenter Study': 'human_trial',
  'Observational Study': 'human_observational',
  'Comparative Study': 'human_observational',
  'Evaluation Study': 'human_observational',
  'Validation Study': 'human_observational',
  'Twin Study': 'human_observational',
  'Case Report': 'human_observational',
  'Review': 'expert_review',
  'Preprint': 'expert_review',
  'Journal Article': 'expert_review',
};

// PubMed writes "Clinical Trial, Phase II"; the registry omits the comma. Case varies in old records.
const normal = (type: string) => type.replace(/,/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const BY_TYPE = new Map(Object.entries(STUDY_TYPE_TO_EVIDENCE).map(([type, tier]) => [normal(type), tier]));

/** Category of a registry study type. Undefined when the type is missing or unknown: it is never guessed. */
export function studyTier(studyType: string | null | undefined): StudyTier | undefined {
  return studyType ? BY_TYPE.get(normal(studyType)) : undefined;
}

export function tierInfo(key: string | null | undefined) {
  return STUDY_TIERS.find((tier) => tier.key === key);
}

export function tierRank(key: string | null | undefined): number {
  return tierInfo(key)?.rank ?? 0;
}
