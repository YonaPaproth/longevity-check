// PubMed numbers in the running text of published pages (#44). Other checks only read the study lists.
// Read-only: it prints and stores leads under reports/, a person decides. Guide: docs/qa-discovery.md
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { privateDir } from '../benchmark/cli.mjs';
import { pubmed } from '../benchmark/literature.mjs';

const matter = createRequire(import.meta.url)('gray-matter');
const fold = (s) => String(s ?? '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase();
const FOLDERS = ['ingredients', 'products', 'claims', 'research-reviews'].flatMap((d) => [d, `en/${d}`]);

/** Every PubMed number in a text, also in lists such as "PMID 1234567, 2345678", with the text before it. */
export function inlineLinks(body) {
  const found = [];
  for (const m of body.matchAll(/(?:PMIDs?:?\s*|pubmed\.ncbi\.nlm\.nih\.gov\/)\d{5,8}(?:\s*(?:,|;|and|und)\s*\d{7,8}(?!\d))*/gi)) {
    for (const [pmid] of m[0].matchAll(/\d{5,8}/g)) found.push({ pmid, before: body.slice(Math.max(0, m.index - 200), m.index).replace(/\s+/g, ' ') });
  }
  return found;
}

/** Marks of a wrong paper. An empty list is not a pass: a paper can fit the subject and still not support the sentence. */
export function linkMarks({ before, terms }, paper) {
  if (!paper) return ['not-found'];
  const marks = [], text = fold([paper.title, ...paper.passages.slice(0, 8).map((p) => p.text)].join(' '));
  if (terms.length && !terms.some((t) => text.includes(fold(t)))) marks.push('subject-missing');
  // Only a name after the previous number belongs to this one.
  const cited = [...before.split(/PMIDs?:?\s*\d+/i).at(-1).matchAll(/(\p{Lu}[\p{L}'’-]{2,})\s+(?:et al|(?:&|and|und)\s+\p{Lu}[\p{L}'’-]+,?\s*\(?(?:19|20)\d\d)/gu)].at(-1)?.[1];
  if (cited && !fold(paper.passages[0]?.text).includes(fold(cited))) marks.push('author-missing');
  if (/Retracted Publication/.test(paper.passages[0]?.text)) marks.push('retracted');
  return marks;
}

const wordsOf = (data, slug) => [...new Set([slug, data.title, data.ingredient, ...(data.aliases ?? [])].filter(Boolean).flatMap((s) => [s, ...String(s).split(/[\s,/()-]+/)]).filter((w) => w.length > 3))];

/** @returns one row per page, language and number */
export async function textLinks({ root, document }) {
  const rows = [], papers = new Map();
  for (const dir of FOLDERS) {
    const folder = path.join(root, 'src/content', dir); if (!fs.existsSync(folder)) continue;
    for (const file of fs.readdirSync(folder).filter((f) => f.endsWith('.mdx')).sort()) {
      const { data, content } = matter(fs.readFileSync(path.join(folder, file), 'utf8')), terms = /ingredients$/.test(dir) ? wordsOf(data, file.slice(0, -4)) : [];
      for (const link of inlineLinks(content)) {
        if (!papers.has(link.pmid)) papers.set(link.pmid, await document(`pmid:${link.pmid}`));
        const paper = papers.get(link.pmid);
        rows.push({ page: `${dir}/${file}`, ...link, title: paper?.title ?? null, marks: linkMarks({ ...link, terms }, paper) });
      }
    }
  }
  return rows;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  const { values } = parseArgs({ options: { root: { type: 'string' } } }), root = resolveRoot(values.root ? ['--root', values.root] : []), out = privateDir(root, 'reports/qa-discovery');
  const rows = await textLinks({ root, document: pubmed({ dir: path.join(privateDir(root, 'reports/qa-benchmark'), 'literature') }).document }), open = rows.filter((r) => r.marks.length);
  fs.writeFileSync(path.join(out, 'text-links.json'), JSON.stringify(rows, null, 1), { mode: 0o600 });
  console.log(`${rows.length} PubMed numbers in running text, ${open.length} with marks. No mark is not a pass. Details: reports/qa-discovery/text-links.json`);
}
