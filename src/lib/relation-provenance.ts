import { studyTier } from './study-types.ts';

type Relation = Record<string, unknown>;
type Registry = Map<string, { pmid?: string | number; study_type?: string }>;

/**
 * Source and evidence category of a relation, as written to the knowledge graph.
 *
 * A study link has the study itself as its provenance, so its source follows from the target,
 * and only if the registry has a record with that PMID. A recorded source that names another
 * paper than the target is replaced or dropped. Every other relation keeps the source its YAML
 * records. A missing source stays missing: never claim a review or a register entry that
 * nobody recorded.
 */
export function enrichRelation(relation: Relation, registry: Registry): Relation {
  const enriched = { ...relation };
  if (relation.relation !== 'basiert_auf_studie') return enriched;
  delete enriched.evidence_level;
  const pmid = String(relation.target ?? '').match(/^studie-(\d+)$/)?.[1];
  const study = pmid ? registry.get(`pmid-${pmid}`) : undefined;
  if (!study || String(study.pmid) !== pmid) {
    // Not in the registry: nothing is derived. A recorded source stays only if it names this very study.
    if (!pmid || enriched.source !== `pmid:${pmid}`) delete enriched.source;
    return enriched;
  }
  enriched.source = `pmid:${pmid}`;
  const tier = studyTier(study.study_type);
  if (tier) enriched.evidence_level = tier;
  return enriched;
}
