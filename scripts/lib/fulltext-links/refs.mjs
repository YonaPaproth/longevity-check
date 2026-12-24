// Extracts and deduplicates the study references (PMIDs and DOIs) that the MikroScore content actually CITES:
// the study registry, the ingredient sources and the pages. Derived or candidate files (knowledge-graph entities,
// indexes, the research cache) are deliberately not scanned: a reference that only appears there is not cited.
// Read-only.
import fs from 'node:fs';
import path from 'node:path';

const SOURCES = ['data/sources/studies', 'data/sources/ingredients', 'data/sources/products', 'src/content'];
const PMID_RES = [
  /pmid[-_ :="']*\s*['"]?(\d{4,9})(?!\d)/gi,
  /pubmed\.ncbi\.nlm\.nih\.gov\/(\d{4,9})(?!\d)/gi,
];
const DOI_RE = /\b(10\.\d{4,9}\/[^\s"'<>\\[\]]+)/gi;
const MAX_PMID = 50_000_000;

export function cleanDoi(raw) {
  const d = String(raw).split(/[?#]/)[0].trim().replace(/[.,;:)}>\]]+$/, '').toLowerCase().replace(/\.(json|yaml|mdx)$/, '');
  return /^10\.\d{4,9}\/\S+$/.test(d) ? d : '';
}

function* walk(dir) {
  if (!fs.existsSync(dir)) return;
  for (const e of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(p);
    else if (/\.(ya?ml|mdx?|json)$/.test(e.name)) yield p;
  }
}

const dossierOf = (rel) => {
  const m = rel.match(/^data\/sources\/ingredients\/([^/]+)\.yaml$/) ?? rel.match(/^src\/content\/(?:en\/)?ingredients\/([^/]+)\.mdx$/);
  return m ? m[1] : null;
};

/** Returns { pmids: Map<pmid, info>, dois: Map<doi, info> }; info = { files:Set, dossiers:Set, registry:boolean }. */
export function extractRefs(root) {
  const pmids = new Map();
  const dois = new Map();
  const add = (map, key, rel) => {
    if (!map.has(key)) map.set(key, { files: new Set(), dossiers: new Set(), registry: false });
    const e = map.get(key);
    e.files.add(rel);
    const d = dossierOf(rel);
    if (d) e.dossiers.add(d);
    if (rel.startsWith('data/sources/studies/')) e.registry = true;
  };
  for (const base of SOURCES) {
    for (const file of walk(path.join(root, base))) {
      const rel = path.relative(root, file).split(path.sep).join('/');
      const nameMatch = rel.match(/\/pmid-(\d{4,9})\.yaml$/);
      if (nameMatch && Number(nameMatch[1]) <= MAX_PMID) add(pmids, nameMatch[1], rel);
      const text = fs.readFileSync(file, 'utf8');
      for (const re of PMID_RES) {
        re.lastIndex = 0;
        for (const m of text.matchAll(re)) if (Number(m[1]) <= MAX_PMID) add(pmids, m[1], rel);
      }
      DOI_RE.lastIndex = 0;
      for (const m of text.matchAll(DOI_RE)) {
        const d = cleanDoi(m[1]);
        if (d) add(dois, d, rel);
      }
    }
  }
  return { pmids, dois };
}
