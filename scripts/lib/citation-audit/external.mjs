// PubMed (NCBI E-utilities) and Europe PMC clients for citation metadata. Read-only, cached and polite
// (they go through CachedHttp). A source that cannot be asked yields { ok:false, error }, never "not found".
import { yearOf } from './normalize.mjs';

const EUTILS = 'https://eutils.ncbi.nlm.nih.gov/entrez/eutils';
const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest/search';

export class PubMed {
  constructor(http) {
    this.http = http;
  }

  /** esummary for one PMID. found:false only when PubMed positively reports no such record. */
  async summary(pmid) {
    const r = await this.http.getJson(`${EUTILS}/esummary.fcgi?db=pubmed&id=${encodeURIComponent(pmid)}&retmode=json`);
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` };
    const rec = r.json?.result?.[pmid];
    if (!rec || rec.error) return { ok: true, found: false, error: rec?.error };
    const authors = (rec.authors ?? []).filter((a) => a.authtype === 'Author' || !a.authtype).map((a) => a.name);
    const doi = (rec.articleids ?? []).find((x) => x.idtype === 'doi')?.value ?? '';
    return {
      ok: true,
      found: true,
      pmid,
      title: String(rec.title ?? '').trim(),
      authors,
      firstAuthor: authors[0] ?? '',
      journal: rec.fulljournalname ?? rec.source ?? '',
      pubdate: rec.pubdate ?? '',
      epubdate: rec.epubdate ?? '',
      years: [...new Set([yearOf(rec.pubdate), yearOf(rec.epubdate)].filter(Boolean))].sort(),
      doi,
      pubtypes: [...(rec.pubtype ?? [])].sort(),
      retracted: (rec.pubtype ?? []).some((t) => /retract/i.test(t)),
      url: `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
    };
  }
}

export class EuropePmc {
  constructor(http) {
    this.http = http;
  }

  /** Core record (with abstract, MeSH headings, publication types) for a MEDLINE id. */
  async core(pmid) {
    const url = `${EPMC}?query=${encodeURIComponent(`EXT_ID:${pmid} AND SRC:MED`)}&format=json&resultType=core&pageSize=2`;
    const r = await this.http.getJson(url);
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` };
    const rows = r.json?.resultList?.result ?? [];
    const rec = rows.find((x) => String(x.pmid ?? x.id) === String(pmid));
    if (!rec) return { ok: true, found: false };
    const pubTypes = (rec.pubTypeList?.pubType ?? []).map(String).sort();
    return {
      ok: true,
      found: true,
      pmid,
      title: String(rec.title ?? '').trim(),
      authorString: rec.authorString ?? '',
      journal: rec.journalInfo?.journal?.title ?? rec.journalTitle ?? '',
      year: Number(rec.pubYear) || yearOf(rec.firstPublicationDate),
      firstPublicationYear: yearOf(rec.firstPublicationDate),
      doi: rec.doi ?? '',
      pmcid: rec.pmcid ?? '',
      abstract: String(rec.abstractText ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim(),
      meshHeadings: (rec.meshHeadingList?.meshHeading ?? []).map((m) => m.descriptorName).filter(Boolean).sort(),
      pubTypes,
      retracted: pubTypes.some((t) => /retract/i.test(t)),
      isOpenAccess: rec.isOpenAccess === 'Y',
      url: `https://europepmc.org/article/MED/${pmid}`,
    };
  }
}
