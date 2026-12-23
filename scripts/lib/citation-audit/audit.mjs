// Orchestrates one dossier audit: layer collection, deterministic checks, optional external verification, signals.
import { collectLayers } from './layers.mjs';
import { checkExternal, checkLayers, checkProseAgainstPubmed, sortFindings } from './check.mjs';
import { termHits } from './normalize.mjs';

export const TOOL_VERSION = '1';

export async function auditSlug({ root, slug, registry, pubmed = null, epmc = null, targetTerms = { targets: {} } }) {
  const L = collectLayers(root, slug, registry);
  let findings = checkLayers(L);
  const studies = [];

  for (const pmid of L.pmids) {
    const reg = L.registry[pmid];
    const yamlEntry = L.yaml.keyStudies.find((k) => k.pmid === pmid) ?? null;
    let external = null;
    let metadata = { status: 'unchecked', pubmed: 'not-queried', europepmc: 'not-queried', checks: {} };
    let signals = {};
    if (pubmed && epmc) {
      const pm = await pubmed.summary(pmid);
      const ep = await epmc.core(pmid);
      const res = checkExternal(pmid, reg, pm, ep);
      findings = findings.concat(res.findings, checkProseAgainstPubmed(L, pmid, pm));
      metadata = res.meta;
      external = {
        pubmed: pm.ok && pm.found ? { title: pm.title, firstAuthor: pm.firstAuthor, authors: pm.authors.slice(0, 6), journal: pm.journal, years: pm.years, doi: pm.doi, pubtypes: pm.pubtypes, url: pm.url } : { status: pm.ok ? 'not-found' : 'error', error: pm.error ?? null },
        europepmc: ep.ok && ep.found ? { title: ep.title, authorString: ep.authorString, journal: ep.journal, year: ep.year, doi: ep.doi, pmcid: ep.pmcid, pubTypes: ep.pubTypes, meshHeadings: ep.meshHeadings, abstract: ep.abstract, isOpenAccess: ep.isOpenAccess, url: ep.url } : { status: ep.ok ? 'not-found' : 'error', error: ep.error ?? null },
      };
      // Signals: which terms of each claim target occur in the publication text. A triage aid, never a verdict.
      const text = {
        title: `${pm.title ?? ''} ${ep.title ?? ''}`,
        abstract: ep.abstract ?? '',
        mesh: (ep.meshHeadings ?? []).join(' '),
      };
      for (const target of yamlEntry?.targets ?? []) {
        const terms = targetTerms.targets?.[target];
        if (!terms) {
          signals[target] = { status: 'no-term-list' };
          continue;
        }
        const hits = { title: termHits(text.title, terms), abstract: termHits(text.abstract, terms), mesh: termHits(text.mesh, terms) };
        const any = hits.title.length + hits.abstract.length + hits.mesh.length > 0;
        signals[target] = { status: any ? 'terms-present' : 'no-term-in-title-abstract-or-mesh', terms, hits, note: 'signal only, not a relevance verdict' };
      }
    }
    studies.push({
      pmid,
      ref: `pmid-${pmid}`,
      targets: yamlEntry?.targets ?? [],
      registry: reg ? { title: reg.title ?? null, authors: reg.authors ?? null, year: reg.year ?? null, study_type: reg.study_type ?? null, evidence_quality: reg.evidence_quality ?? null } : null,
      layers: {
        yaml: yamlEntry ? { finding: yamlEntry.finding } : null,
        mdx: Object.fromEntries(['de', 'en'].map((loc) => [loc, L.mdx[loc].studies.find((s) => s.pmid === pmid) ?? null])),
        kg: { entity: L.kg.entities[pmid], reverse: L.kg.reverse[pmid], relation: L.kg.relations.filter((r) => r.pmid === pmid) },
        api: Object.fromEntries(['de', 'en'].map((loc) => [loc, L.api[loc].find((s) => s.pmid === pmid) ?? null])),
      },
      external,
      metadata,
      signals,
    });
  }
  findings = sortFindings(findings);
  const count = (sev) => findings.filter((x) => x.severity === sev).length;
  const byCode = {};
  for (const x of findings) byCode[x.code] = (byCode[x.code] ?? 0) + 1;
  return {
    tool: 'audit-citations',
    tool_version: TOOL_VERSION,
    slug,
    scope_note: 'Deterministic audit of publication metadata and of consistency between data layers. It makes no judgement about scientific relevance, accuracy of findings or limitations, and it approves nothing. Those dimensions are human review fields (see the claim-review schema).',
    mode: { external: !!(pubmed && epmc) },
    summary: { studies: studies.length, errors: count('error'), warnings: count('warning'), by_code: Object.fromEntries(Object.entries(byCode).sort(([a], [b]) => a.localeCompare(b))) },
    studies,
    findings,
  };
}
