// Synthetic multi-layer fixture for the citation-audit tests: one tiny dossier "demo" with one study, consistent in all
// layers (ingredient YAML, registry, DE/EN MDX, knowledge graph). Tests mutate exactly one layer and expect exactly the
// finding codes that describe the break. No real dossier or finding is used.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { repo, tmpRoot, write } from './helpers.mjs';

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;

export const PMID = '1000001';
export const TITLE = 'A trial of demo in volunteers.';
const FINDING = { de: 'Befund A', en: 'Finding A' };

export function mdx(lang, { title = TITLE, authors = 'Muster et al.', year = 2010, pmid = PMID, finding, body, extra = '' } = {}) {
  const f = finding ?? FINDING[lang];
  const text = body ?? (lang === 'de' ? 'Text. **Muster et al. 2010 (PMID: 1000001)**.' : 'Text. **Muster et al. 2010 (PMID: 1000001)**.');
  return `---\ntitle: "Demo"\nslug: "demo"\nkey_studies:\n  - title: ${JSON.stringify(title)}\n    authors: ${JSON.stringify(authors)}\n    year: ${year}\n    pmid: "${pmid}"\n    finding: ${JSON.stringify(f)}\n${extra}---\n\n${text}\n`;
}

export function buildDemo(mutate = () => {}) {
  const root = tmpRoot('citation-fx-');
  const files = {
    'data/sources/ingredients/demo.yaml': `---\nid: demo\ntype: ingredient\nmeta:\n  title:\n    de: Demo\n    en: Demo\nkey_studies:\n  - ref: pmid-${PMID}\n    targets: [depression]\n    finding:\n      de: >-\n        ${FINDING.de}\n      en: >-\n        ${FINDING.en}\nlocales:\n  de:\n    body: |\n      Text. **Muster et al. 2010 (PMID: ${PMID})**.\n  en:\n    body: |\n      Text. **Muster et al. 2010 (PMID: ${PMID})**.\nrelations:\n  - relation: basiert_auf_studie\n    target: studie-${PMID}\n    direction: outgoing\n    confidence: 0.9\n    source: "pmid:${PMID}"\n---\n`,
    [`data/sources/studies/pmid-${PMID}.yaml`]: `---\nid: pmid-${PMID}\ntype: study\npmid: '${PMID}'\ntitle: ${JSON.stringify(TITLE)}\nauthors: Muster et al.\nyear: 2010\nurl: https://pubmed.ncbi.nlm.nih.gov/${PMID}/\nstudy_type: RCT\n---\n`,
    'src/content/ingredients/demo.mdx': mdx('de'),
    'src/content/en/ingredients/demo.mdx': mdx('en'),
    [`data/entities/studies/studie-${PMID}.json`]: { id: `studie-${PMID}`, type: 'study', title: TITLE, authors: 'Muster et al.', year: 2010, pmid: PMID, url: `https://pubmed.ncbi.nlm.nih.gov/${PMID}/` },
    'data/relations/by-entity/demo.json': { entity: 'demo', relations: [{ relation: 'basiert_auf_studie', target: `studie-${PMID}`, direction: 'outgoing', confidence: 0.9, source: `pmid:${PMID}` }] },
    [`data/relations/by-entity/studie-${PMID}.json`]: { entity: `studie-${PMID}`, relations: [{ relation: 'untersucht', target: 'depression', direction: 'outgoing', confidence: 0.9, source: `pmid:${PMID}` }] },
  };
  mutate(files);
  for (const [f, content] of Object.entries(files)) if (content !== null) write(root, f, content);
  return root;
}

/** Runs the audit CLI (layer checks only) from a neutral cwd and returns { code, audit, out }. */
export function runAudit(root, args = ['--slugs', 'demo'], { external = false } = {}) {
  const outDir = path.join(root, 'audit-out');
  const r = spawnSync(process.execPath, ['--import', TSX, path.join(repo, 'scripts/audit-citations.mjs'), '--root', root, '--out', outDir, ...(external ? [] : ['--no-external']), '--report-only', ...args], { cwd: os.tmpdir(), encoding: 'utf8' });
  const file = path.join(outDir, 'demo.audit.json');
  return { code: r.status, out: `${r.stdout}${r.stderr}`, audit: fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null, outDir };
}

export const codes = (audit) => [...new Set(audit.findings.map((f) => f.code))].sort();
