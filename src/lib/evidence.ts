type Study = {
  title?: string;
  authors?: string;
  year?: number | string | null;
  pmid?: string;
  url?: string;
  finding?: string;
  n?: number;
  coi?: string;
  effect_size?: string;
  study_type?: string;
  evidence_quality?: string;
  limitations?: string;
};

function studyId(id: string) {
  return id.replace(/^studie-(\d+)$/, 'pmid-$1');
}

export function resolveStudies(
  registry: ReadonlyMap<string, Study>,
  ids?: string[] | null,
  inline?: Study[] | null,
) {
  const pending = new Set((ids ?? []).map(studyId));
  function project(id: string | null, local?: Study) {
    const source = id ? registry.get(id) : undefined;
    const year = Number(source?.year) || Number(local?.year);
    const authors = source?.authors?.trim();
    return {
      id,
      provenance: source ? 'registry' : local ? 'inline' : 'unresolved',
      pmid: source?.pmid ?? local?.pmid ?? null,
      title: source?.title?.trim() || local?.title || null,
      authors: (authors && authors !== 'et al.' ? authors : local?.authors) ?? null,
      year: Number.isInteger(year) && year > 0 ? year : null,
      url: source?.url ?? local?.url ?? null,
      finding: local?.finding ?? null,
      studyType: source?.study_type ?? null,
      evidenceQuality: source?.evidence_quality ?? null,
      n: source?.n ?? local?.n ?? null,
      coi: source?.coi ?? local?.coi ?? null,
      effectSize: source?.effect_size ?? local?.effect_size ?? null,
      limitations: source?.limitations ?? local?.limitations ?? null,
    };
  }
  const studies = (inline ?? []).map(study => {
    let id = study.pmid ? 'pmid-' + study.pmid : null;
    // Some regulatory reports have no PMID. Only join an unambiguous exact citation.
    if (!id && study.url) {
      const matches = [...registry].filter(([, row]) =>
        !row.pmid && row.url === study.url && row.title === study.title);
      if (matches.length === 1) id = matches[0][0];
    }
    if (id) pending.delete(id);
    return project(id, study);
  });
  return studies.concat(Array.from(pending, id => project(id)));
}

export function associations(known: ReadonlySet<string>, primary?: string, others: string[] = []) {
  const ids = new Set(primary ? [primary, ...others] : others);
  return Array.from(ids, slug => ({ slug, resolved: known.has(slug) }));
}

export const priceMaxAgeDays = 90;

export function priceFreshness(checked: Date | undefined, asOf: Date) {
  if (!checked || checked > asOf) return 'unknown';
  return asOf.getTime() - checked.getTime() > priceMaxAgeDays * 86400000 ? 'stale' : 'current';
}
