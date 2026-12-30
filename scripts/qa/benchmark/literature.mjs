// PubMed as the library of the retrieval track: can a model find the right publication by itself? Read-only, no key.
// General web search stays out, because it would return our own pages. Every reply of the service is kept in a private
// folder and reused, so all models get the same reply to the same query and a result can be traced later.
import fs from 'node:fs';
import path from 'node:path';
import { passages, plain } from './cases.mjs';
import { Refused, sha256 } from './config.mjs';

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const EUROPEPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';
const all = (xml, tag) => [...xml.matchAll(new RegExp(`<${tag}(?:\\s([^>]*))?>([\\s\\S]*?)</${tag}>`, 'g'))].map((m) => ({ attributes: m[1] ?? '', text: plain(m[2]) }));
const first = (xml, tag) => all(xml, tag)[0]?.text ?? '';

/** Title, authors, journal and year as the first passage, so that a citation can be checked, then the abstract. */
export function pubmedRecord(xml) {
  const article = xml.replace(/<(ReferenceList|CommentsCorrectionsList)>[\s\S]*?<\/\1>/g, '');
  const pmid = first(article, 'PMID');
  if (!pmid) return null;
  const authors = all(article, 'LastName').map((a) => a.text);
  const title = first(article, 'ArticleTitle');
  const year = /\d{4}/.exec(first(article, 'PubDate'))?.[0] ?? 'year unknown';
  const head = `${title} ${authors.slice(0, 12).join(', ')}${authors.length > 12 ? ' et al.' : ''}. ${first(article, 'Title')}. ${year}. Publication type: ${all(article, 'PublicationType').map((t) => t.text).join(', ')}.`;
  const abstract = all(article, 'AbstractText').map(({ attributes, text }) => { const label = /Label="([^"]+)"/.exec(attributes)?.[1]; return label ? `${label}: ${text}` : text; });
  return { id: `pmid:${pmid}`, title, access: abstract.length ? 'abstract' : 'metadata-only', head, abstract };
}

/** Cached access to PubMed, Europe PMC and the open-access part of PMC. */
export function pubmed({ dir, fetchImpl = fetch, pause = 400 }) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  let last = 0;
  async function get(url) {
    const file = path.join(dir, `${sha256(url).slice(0, 24)}.json`);
    if (fs.existsSync(file)) return JSON.parse(fs.readFileSync(file, 'utf8')).body;
    for (let attempt = 1; ; attempt++) {
      await new Promise((done) => { setTimeout(done, Math.max(0, last + pause * attempt - Date.now())); });
      last = Date.now();
      try {
        const res = await fetchImpl(url, { signal: AbortSignal.timeout(60_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = await res.text();
        fs.writeFileSync(file, JSON.stringify({ url, at: new Date().toISOString(), sha256: sha256(body), body }), { mode: 0o600 });
        return body;
      } catch (error) { if (attempt === 4) throw new Refused('literature', `the literature service failed (${error.message})`); }
    }
  }
  const records = async (ids) => (ids.length ? (await get(`${EUTILS}/efetch.fcgi?db=pubmed&retmode=xml&id=${ids.join(',')}`)).split(/(?=<PubmedArticle>)/).slice(1).map(pubmedRecord).filter(Boolean) : []);
  /** Full text only if it is in the open-access subset; otherwise the abstract. */
  async function document(id) {
    const pmid = /^pmid:(\d{1,9})$/.exec(id)?.[1];
    const [record] = pmid ? await records([pmid]) : [];
    if (!record) return null;
    const [meta] = JSON.parse(await get(`${EUROPEPMC}?query=EXT_ID:${pmid}%20AND%20SRC:MED&resultType=core&format=json`)).resultList?.result ?? [];
    const xml = meta?.isOpenAccess === 'Y' && meta.pmcid ? await get(`${EUTILS}/efetch.fcgi?db=pmc&retmode=xml&id=${meta.pmcid.slice(3)}`) : '';
    const body = /<body[\s>][\s\S]*<\/body>/.exec(xml)?.[0];
    const texts = [record.head, ...record.abstract, ...(body ? passages(`<article>${body}</article>`).map((p) => p.text) : [])];
    return { id: record.id, title: record.title, access: body ? 'full-text' : record.access, license: body ? meta.license ?? 'PMC open-access subset' : 'abstract from PubMed', passages: texts.map((text, i) => ({ id: `P${i + 1}`, text })) };
  }

  async function find(query, max) {
    const { esearchresult: found } = JSON.parse(await get(`${EUTILS}/esearch.fcgi?db=pubmed&retmode=json&sort=relevance&retmax=${max}&term=${encodeURIComponent(query)}`));
    return records(found?.idlist ?? []);
  }
  return { document, find };
}

/** PubMed behind the same three functions as the closed library, for one case. */
export function pubmedLibrary(options) {
  const { document, find } = pubmed(options);
  return function open(_cases, _item, { max_chars: maxChars, max_hits: maxHits }) {
    const seen = new Map();
    return {
      seen: () => [...seen.values()],
      async search(query) {
        if (!query.trim()) return [];
        const hits = await find(query, maxHits);
        if (!hits.length) return { hits: [], hint: 'No hits. All words have to match; try fewer or more general words.' };
        return hits.map((r) => ({ source: r.id, title: r.title, access: r.access, passage: null, snippet: r.head.slice(r.title.length + 1, r.title.length + 241) }));
      },
      async open(id, from = null) {
        const doc = await document(id);
        if (!doc) return { error: 'not in the library' };
        const start = from ? doc.passages.findIndex((p) => p.id === from) : 0;
        if (start < 0) return { error: 'no such passage' };
        const out = []; let size = 0;
        for (const p of doc.passages.slice(start)) { if (out.length && size + p.text.length > maxChars) break; out.push(p); size += p.text.length; }
        const entry = seen.get(doc.id) ?? { id: doc.id, title: doc.title, access: doc.access, passages: [] };
        for (const p of out) if (!entry.passages.some((x) => x.id === p.id)) entry.passages.push(p);
        seen.set(doc.id, entry);
        return { source: doc.id, title: doc.title, access: doc.access, passages: out, next: doc.passages[start + out.length]?.id ?? null };
      },
    };
  };
}
