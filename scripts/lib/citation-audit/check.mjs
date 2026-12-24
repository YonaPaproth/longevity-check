// Deterministic checks. Two groups:
//   checkLayers   - local only: do YAML, registry, MDX, knowledge graph and API tell the same story about each study?
//   checkExternal - registry metadata against PubMed and Europe PMC.
// Neither makes a scientific judgement. Whether a paper supports a statement is a human review dimension.
import { firstAuthorKey, normProse, normTitle, pubmedAuthorKey } from './normalize.mjs';

const f = (code, pmid, layer, message, extra = {}) => ({ code, severity: extra.severity ?? 'error', pmid, layer, ...extra, message });

export function checkLayers(L) {
  const out = [];
  const yamlPmids = new Set(L.yaml.keyStudies.map((k) => k.pmid).filter(Boolean));
  const yamlRelPmids = new Set(L.yaml.studyRelations.map((r) => r.pmid).filter(Boolean));
  const referencedByYaml = new Set([...yamlPmids, ...yamlRelPmids]);

  for (const p of referencedByYaml) {
    if (!L.registry[p]) out.push(f('registry-missing', p, 'registry', `PMID ${p} is referenced by the ingredient source but has no registry entry.`));
  }

  const differs = (a, b, kind) => (kind === 'title' ? normTitle(a) !== normTitle(b) : kind === 'authors' ? firstAuthorKey(a) !== firstAuthorKey(b) : Number(a) !== Number(b));

  for (const locale of ['de', 'en']) {
    const mdx = L.mdx[locale];
    if (!mdx.present) {
      out.push(f('mdx-missing', null, 'mdx', `No ${locale.toUpperCase()} MDX page found (${mdx.file}).`, { locale }));
      continue;
    }
    const mdxPmids = new Set();
    for (const s of mdx.studies) {
      if (!s.pmid) continue;
      mdxPmids.add(s.pmid);
      if (!yamlPmids.has(s.pmid)) out.push(f('mdx-cites-pmid-not-in-yaml', s.pmid, 'mdx', `${locale.toUpperCase()} page cites PMID ${s.pmid}, which is not in the ingredient source key_studies.`, { locale }));
      const reg = L.registry[s.pmid];
      if (!reg) {
        if (yamlPmids.has(s.pmid)) continue; // already reported as registry-missing
        out.push(f('registry-missing', s.pmid, 'registry', `PMID ${s.pmid} (cited by the ${locale.toUpperCase()} page) has no registry entry.`, { locale }));
        continue;
      }
      for (const [field, kind] of [['title', 'title'], ['authors', 'authors'], ['year', 'year']]) {
        if (differs(reg[field], s[field], kind)) {
          out.push(f('mdx-metadata-differs-from-registry', s.pmid, 'mdx', `${locale.toUpperCase()} page ${field} differs from the registry.`, { locale, field, expected: reg[field] ?? null, actual: s[field] ?? null }));
        }
      }
      const y = L.yaml.keyStudies.find((k) => k.pmid === s.pmid);
      if (y && normProse(y.finding[locale]) !== normProse(s.finding)) {
        out.push(f('mdx-finding-differs-from-yaml', s.pmid, 'mdx', `${locale.toUpperCase()} page finding text differs from the ingredient source.`, { locale, expected: normProse(y.finding[locale]), actual: normProse(s.finding) }));
      }
    }
    for (const p of yamlPmids) if (!mdxPmids.has(p)) out.push(f('yaml-pmid-missing-in-mdx', p, 'mdx', `PMID ${p} is in the ingredient source but not on the ${locale.toUpperCase()} page.`, { locale }));
  }

  // Prose: study citations written into the text must resolve to a key study and agree with the registry
  const proseSets = [['yaml', 'de', L.yaml.prose.de], ['yaml', 'en', L.yaml.prose.en], ['mdx', 'de', L.mdx.de.prose], ['mdx', 'en', L.mdx.en.prose]];
  for (const [layer, locale, mentions] of proseSets) {
    for (const c of mentions) {
      if (!yamlPmids.has(c.pmid)) out.push(f('prose-cites-pmid-not-in-key-studies', c.pmid, layer, `The ${locale.toUpperCase()} ${layer === 'yaml' ? 'dossier text' : 'page text'} cites PMID ${c.pmid}${c.attribution ? ` as "${c.attribution.names} ${c.attribution.year}"` : ''}, which is not one of the dossier's key studies.`, { locale }));
      const reg = L.registry[c.pmid];
      if (c.attribution && reg) {
        const prose = firstAuthorKey(c.attribution.names.split(/\s*(?:&|and|und)\s*/)[0]);
        if ((prose && prose !== firstAuthorKey(reg.authors)) || (reg.year && Number(reg.year) !== c.attribution.year)) {
          out.push(f('prose-attribution-differs-from-registry', c.pmid, layer, `The ${locale.toUpperCase()} ${layer === 'yaml' ? 'dossier text' : 'page text'} attributes PMID ${c.pmid} to "${c.attribution.names} ${c.attribution.year}", the registry says "${reg.authors} ${reg.year}".`, { locale, expected: `${reg.authors} ${reg.year}`, actual: `${c.attribution.names} ${c.attribution.year}` }));
        }
      }
    }
  }

  // Knowledge graph
  const kgPmids = new Set(L.kg.relations.map((r) => r.pmid).filter(Boolean));
  for (const p of kgPmids) if (!yamlRelPmids.has(p)) out.push(f('kg-relation-not-in-yaml', p, 'kg', `The knowledge graph has a study relation to PMID ${p} that the ingredient source does not define.`));
  for (const p of yamlRelPmids) if (!kgPmids.has(p)) out.push(f('kg-relation-missing', p, 'kg', `The ingredient source defines a study relation to PMID ${p} that the knowledge graph lacks.`));
  for (const p of new Set([...yamlRelPmids, ...kgPmids, ...yamlPmids])) {
    const e = L.kg.entities[p];
    const reg = L.registry[p];
    if (!e) {
      out.push(f('kg-entity-missing', p, 'kg', `No knowledge-graph study entity for PMID ${p}.`));
    } else if (reg) {
      for (const [field, kind] of [['title', 'title'], ['authors', 'authors'], ['year', 'year']]) {
        if (differs(reg[field], e[field], kind)) out.push(f('kg-entity-differs-from-registry', p, 'kg', `Knowledge-graph study entity ${field} differs from the registry.`, { field, expected: reg[field] ?? null, actual: e[field] ?? null }));
      }
    }
    const y = L.yaml.keyStudies.find((k) => k.pmid === p);
    if (y) {
      const want = [...y.targets].sort();
      const have = L.kg.reverse[p]?.untersucht ?? [];
      if (want.length && !L.kg.reverse[p]?.present) out.push(f('kg-study-relations-file-missing', p, 'kg', `The knowledge graph has no relations file for study ${p}, so its "untersucht" targets (${want.join(', ')}) are not represented.`, { expected: want, actual: [] }));
      else if (JSON.stringify(want) !== JSON.stringify(have)) out.push(f('kg-study-targets-differ', p, 'kg', `The study's "untersucht" relations in the knowledge graph differ from the targets in the ingredient source.`, { expected: want, actual: have }));
    }
  }

  // API
  for (const locale of ['de', 'en']) {
    const mdx = L.mdx[locale];
    if (!mdx.present) continue;
    const apiPmids = new Set();
    for (const s of L.api[locale]) {
      if (s.pmid) apiPmids.add(s.pmid);
      if (s.provenance !== 'registry') out.push(f('api-provenance-not-registry', s.pmid, 'api', `${locale.toUpperCase()} API serves this study from ${s.provenance} data, not from the registry.`, { locale, actual: s.provenance }));
      const page = mdx.studies.find((m) => m.pmid && m.pmid === s.pmid);
      if (page && s.title && normTitle(page.title) !== normTitle(s.title)) out.push(f('api-title-differs-from-page', s.pmid, 'api', `${locale.toUpperCase()} API title differs from the title shown on the page.`, { locale, expected: page.title, actual: s.title }));
      if (page && s.authors && firstAuthorKey(page.authors) !== firstAuthorKey(s.authors)) out.push(f('api-authors-differ-from-page', s.pmid, 'api', `${locale.toUpperCase()} API authors differ from the authors shown on the page.`, { locale, expected: page.authors, actual: s.authors }));
      if (s.pmid && !yamlPmids.has(s.pmid)) out.push(f('api-cites-pmid-not-in-yaml', s.pmid, 'api', `${locale.toUpperCase()} API cites PMID ${s.pmid}, which is not in the ingredient source.`, { locale }));
    }
  }
  return sortFindings(out);
}

export function sortFindings(list) {
  return [...list].sort((a, b) => `${a.pmid ?? ''}|${a.code}|${a.layer}|${a.locale ?? ''}|${a.field ?? ''}`.localeCompare(`${b.pmid ?? ''}|${b.code}|${b.layer}|${b.locale ?? ''}|${b.field ?? ''}`));
}

/** Prose attributions (surname + year) against PubMed, for PMIDs that may not be in the registry at all. */
export function checkProseAgainstPubmed(L, pmid, pm) {
  const out = [];
  if (!pm?.ok || !pm.found) return out;
  const mentions = [['yaml', 'de', L.yaml.prose.de], ['yaml', 'en', L.yaml.prose.en], ['mdx', 'de', L.mdx.de.prose], ['mdx', 'en', L.mdx.en.prose]];
  for (const [layer, locale, list] of mentions) {
    for (const c of list.filter((x) => x.pmid === pmid && x.attribution)) {
      const prose = firstAuthorKey(c.attribution.names.split(/\s*(?:&|and|und)\s*/)[0]);
      if ((prose && prose !== pubmedAuthorKey(pm.firstAuthor)) || !pm.years.includes(c.attribution.year)) {
        out.push(f('prose-attribution-differs-from-pubmed', pmid, layer, `The ${locale.toUpperCase()} ${layer === 'yaml' ? 'dossier text' : 'page text'} attributes PMID ${pmid} to "${c.attribution.names} ${c.attribution.year}"; PubMed lists "${pm.firstAuthor}" (${pm.years.join('/')}) with the title "${pm.title}".`, { locale, expected: `${pm.firstAuthor} ${pm.years.join('/')}`, actual: `${c.attribution.names} ${c.attribution.year}` }));
      }
    }
  }
  return out;
}

/** Registry metadata against PubMed and Europe PMC. `pm`/`ep` are the client results (ok/found/...). */
export function checkExternal(pmid, reg, pm, ep) {
  const findings = [];
  const meta = { pubmed: 'error', europepmc: 'error', checks: {}, status: 'unverifiable' };
  if (pm?.ok) meta.pubmed = pm.found ? 'found' : 'not-found';
  if (ep?.ok) meta.europepmc = ep.found ? 'found' : 'not-found';
  if (!pm?.ok) findings.push(f('external-source-error', pmid, 'pubmed', `PubMed could not be queried: ${pm?.error ?? 'no result'}.`, { severity: 'warning' }));
  if (!ep?.ok) findings.push(f('external-source-error', pmid, 'europepmc', `Europe PMC could not be queried: ${ep?.error ?? 'no result'}.`, { severity: 'warning' }));
  if (pm?.ok && !pm.found) findings.push(f('pubmed-record-not-found', pmid, 'pubmed', `PubMed has no record for PMID ${pmid}.`));
  if (!pm?.ok || !pm.found) return { meta, findings };

  const years = new Set([...pm.years, ...(ep?.found ? [ep.year, ep.firstPublicationYear].filter(Boolean) : [])]);
  const c = meta.checks;
  if (reg) {
    c.title = normTitle(reg.title) === normTitle(pm.title) ? 'match' : 'mismatch';
    c.authors = firstAuthorKey(reg.authors) && firstAuthorKey(reg.authors) === pubmedAuthorKey(pm.firstAuthor) ? 'match' : 'mismatch';
    c.year = years.has(Number(reg.year)) ? 'match' : 'mismatch';
    if (c.title === 'mismatch') findings.push(f('registry-title-differs-from-pubmed', pmid, 'registry', 'Registry title differs from PubMed.', { expected: pm.title, actual: reg.title ?? null }));
    if (c.authors === 'mismatch') findings.push(f('registry-authors-differ-from-pubmed', pmid, 'registry', 'Registry first author differs from PubMed.', { expected: pm.firstAuthor, actual: reg.authors ?? null }));
    if (c.year === 'mismatch') findings.push(f('registry-year-differs-from-pubmed', pmid, 'registry', 'Registry year is not a PubMed/Europe PMC publication year.', { expected: [...years].sort(), actual: reg.year ?? null }));
  } else {
    c.title = c.authors = c.year = 'n/a';
  }
  // Registry study_type against PubMed/Europe PMC publication types (a warning, not a metadata mismatch).
  if (reg?.study_type) {
    const types = new Set([...(pm.pubtypes ?? []), ...(ep?.found ? ep.pubTypes : [])]);
    const st = String(reg.study_type).toLowerCase();
    const isRct = types.has('Randomized Controlled Trial');
    let differs = null;
    if (st === 'rct' && !isRct) differs = 'registry says RCT but PubMed/Europe PMC do not list "Randomized Controlled Trial"';
    else if (isRct && st !== 'rct') differs = `PubMed/Europe PMC list "Randomized Controlled Trial" but the registry says "${reg.study_type}"`;
    else if (/meta/.test(st) && !types.has('Meta-Analysis')) differs = 'registry says meta-analysis but PubMed/Europe PMC do not list "Meta-Analysis"';
    else if (/(^|[^a-z])review/.test(st) && !/meta/.test(st) && !types.has('Review') && !types.has('Systematic Review')) differs = 'registry says review but PubMed/Europe PMC do not list a review type';
    meta.checks.study_type = differs ? 'differs' : 'consistent';
    if (differs) findings.push(f('registry-study-type-differs-from-pubmed', pmid, 'registry', `Registry study_type: ${differs}.`, { severity: 'warning', expected: [...types].sort(), actual: reg.study_type }));
  }
  c.retraction = pm.retracted || ep?.retracted ? 'retracted' : 'none';
  if (c.retraction === 'retracted') findings.push(f('retracted-publication', pmid, 'pubmed', 'PubMed or Europe PMC flags this publication as retracted.'));
  if (ep?.ok && ep.found) {
    const agree = normTitle(ep.title) === normTitle(pm.title) && pubmedAuthorKey(ep.authorString) === pubmedAuthorKey(pm.firstAuthor) && ep.year != null && years.has(ep.year);
    c.cross_source = agree ? 'agree' : 'disagree';
    if (!agree) findings.push(f('sources-disagree', pmid, 'europepmc', 'PubMed and Europe PMC disagree on title, first author or year.', { severity: 'warning' }));
  } else {
    c.cross_source = 'n/a';
  }
  const bad = Object.entries(c).some(([k, v]) => v === 'mismatch' || v === 'retracted' || (k === 'cross_source' && v === 'disagree'));
  meta.status = bad ? 'mismatch' : reg ? 'verified' : 'unverifiable';
  return { meta, findings };
}
