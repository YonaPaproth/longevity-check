// Renders the human audit worksheet (Markdown) from an audit result. Facts from sources are quoted and labelled;
// every judgement field is left as an explicit, empty "unreviewed" box for the reviewer.
const cell = (v) => String(v ?? '—').replace(/\|/g, '\\|').replace(/\n/g, ' ');
const trunc = (s, n = 90) => (String(s ?? '').length > n ? `${String(s).slice(0, n - 1)}…` : String(s ?? ''));

export function renderWorksheet(audit) {
  const L = [];
  L.push(`# Citation audit worksheet: ${audit.slug}`, '');
  L.push(`> Tool: ${audit.tool} v${audit.tool_version}. ${audit.scope_note}`, '');
  L.push(`**Summary:** ${audit.summary.studies} studies, ${audit.summary.errors} errors, ${audit.summary.warnings} warnings.`, '');
  if (Object.keys(audit.summary.by_code).length) {
    L.push('| Finding code | Count |', '|---|---|');
    for (const [c, n] of Object.entries(audit.summary.by_code)) L.push(`| \`${c}\` | ${n} |`);
    L.push('');
  }
  for (const s of audit.studies) {
    L.push(`---`, '', `## PMID ${s.pmid}`, '');
    L.push(`Claim targets in the dossier: ${s.targets.length ? s.targets.join(', ') : '—'}`, '');
    L.push('### 1. Publication metadata (deterministic)', '');
    L.push(`Status: **${s.metadata.status}** (PubMed: ${s.metadata.pubmed}, Europe PMC: ${s.metadata.europepmc}; checks: ${Object.entries(s.metadata.checks).map(([k, v]) => `${k}=${v}`).join(', ') || '—'})`, '');
    L.push('| Layer | Title | First author(s) | Year |', '|---|---|---|---|');
    const pm = s.external?.pubmed;
    const ep = s.external?.europepmc;
    if (pm?.title) L.push(`| PubMed (source of truth) | ${cell(trunc(pm.title))} | ${cell(pm.firstAuthor)} | ${cell(pm.years.join('/'))} |`);
    if (ep?.title) L.push(`| Europe PMC | ${cell(trunc(ep.title))} | ${cell(ep.authorString?.split(',')[0])} | ${cell(ep.year)} |`);
    if (s.registry) L.push(`| registry | ${cell(trunc(s.registry.title))} | ${cell(s.registry.authors)} | ${cell(s.registry.year)} |`);
    else L.push('| registry | **missing** | | |');
    for (const loc of ['de', 'en']) {
      const m = s.layers.mdx[loc];
      L.push(m ? `| page (${loc.toUpperCase()} MDX) | ${cell(trunc(m.title))} | ${cell(m.authors)} | ${cell(m.year)} |` : `| page (${loc.toUpperCase()} MDX) | not on page | | |`);
    }
    const e = s.layers.kg.entity;
    L.push(e ? `| knowledge graph entity | ${cell(trunc(e.title))} | ${cell(e.authors)} | ${cell(e.year)} |` : '| knowledge graph entity | **missing** | | |');
    for (const loc of ['de', 'en']) {
      const a = s.layers.api[loc];
      L.push(a ? `| API (${loc.toUpperCase()}, ${a.provenance}) | ${cell(trunc(a.title))} | ${cell(a.authors)} | ${cell(a.year)} |` : `| API (${loc.toUpperCase()}) | not served | | |`);
    }
    L.push('');
    const f = audit.findings.filter((x) => x.pmid === s.pmid);
    if (f.length) {
      L.push('Findings for this study:', '');
      for (const x of f) L.push(`- **${x.severity}** \`${x.code}\` (${x.layer}${x.locale ? `, ${x.locale}` : ''}): ${x.message}`);
      L.push('');
    }
    L.push('### 2. Scientific relevance (human judgement)', '');
    for (const [t, sig] of Object.entries(s.signals)) {
      L.push(`- Target \`${t}\`: signal **${sig.status}**${sig.hits ? ` (title: ${sig.hits.title.join(', ') || '—'}; abstract: ${sig.hits.abstract.join(', ') || '—'}; MeSH: ${sig.hits.mesh.join(', ') || '—'})` : ''} — signal only.`);
    }
    L.push('', '- [ ] unreviewed  - [ ] relevant  - [ ] partially relevant  - [ ] not relevant', '- Rationale / assessor:', '');
    L.push('### 3. Accuracy of the reported finding (human judgement)', '');
    L.push('Statement as published (YAML source):', '');
    L.push(`> DE: ${s.layers.yaml?.finding.de?.replace(/\n/g, ' ') || '—'}`, `> EN: ${s.layers.yaml?.finding.en?.replace(/\n/g, ' ') || '—'}`, '');
    if (ep?.abstract) L.push('Abstract from Europe PMC (quoted source text):', '', `> ${ep.abstract}`, '');
    else L.push('_No abstract available from Europe PMC._', '');
    if (ep?.pubTypes?.length) L.push(`Publication types: ${ep.pubTypes.join(', ')}`, '');
    L.push('- [ ] unreviewed  - [ ] accurate  - [ ] partially accurate  - [ ] inaccurate  - [ ] overstated  - [ ] unverifiable', '- Source passage (pmid, location, text):', '- Rationale / assessor:', '');
    L.push('### 4. Evidence limitations (human judgement)', '');
    L.push(`Registry says: study type ${s.registry?.study_type ?? '—'}, evidence quality ${s.registry?.evidence_quality ?? '—'}.`, '');
    L.push('- [ ] unreviewed  - [ ] documented  - [ ] incomplete  - [ ] not applicable', '- Items (design, sample size, population, dose, duration, conflicts of interest, indirectness, surrogate endpoint):', '');
    L.push('### 5. Human approval', '', 'Status: **unreviewed**. Only a named person may change this (reviewer, date). No tool sets it.', '');
  }
  return `${L.join('\n')}\n`;
}
