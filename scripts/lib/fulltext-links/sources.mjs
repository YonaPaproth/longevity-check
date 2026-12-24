// Europe PMC, Unpaywall and OpenAlex: metadata and LEGAL full-text locations only. Nothing here downloads full texts.
// Every call returns { ok, error?, ... }; "not found" is ok:true with found:false, an outage is ok:false.
const EPMC = 'https://www.ebi.ac.uk/europepmc/webservices/rest';
const q = (o) => Object.entries(o).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

export const VERSION_RANK = { publishedVersion: 3, acceptedVersion: 2, submittedVersion: 1 };

/** An explicit open license (Creative Commons or public domain). "Free to read" without a license is not enough. */
export const permittedLicense = (lic) => /^(cc|public-?domain|pd$)/i.test(String(lic ?? '').trim());

function normalizeEpmc(rec) {
  const urls = (rec.fullTextUrlList?.fullTextUrl ?? []).map((u) => ({ availability: u.availability ?? '', style: u.documentStyle ?? '', site: u.site ?? '', url: u.url ?? '' }));
  return {
    pmid: String(rec.pmid ?? rec.id ?? ''),
    title: String(rec.title ?? '').trim(),
    doi: String(rec.doi ?? '').toLowerCase(),
    pmcid: rec.pmcid ?? '',
    isOpenAccess: rec.isOpenAccess === 'Y',
    license: rec.license ?? '',
    inPMC: rec.inPMC === 'Y',
    hasAbstract: String(rec.abstractText ?? '').trim().length > 0,
    journal: rec.journalInfo?.journal?.title ?? rec.journalTitle ?? '',
    year: String(rec.pubYear ?? ''),
    fullTextUrls: urls,
  };
}

export async function epmcRecord(http, { pmid, doi }) {
  const query = pmid ? `EXT_ID:${pmid} AND SRC:MED` : `DOI:"${doi}"`;
  const r = await http.getJson(`${EPMC}/search?${q({ query, format: 'json', resultType: 'core', pageSize: 2 })}`);
  if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` };
  const rows = r.json?.resultList?.result ?? [];
  const rec = pmid ? rows.find((x) => String(x.pmid ?? x.id) === String(pmid)) : rows.find((x) => String(x.doi ?? '').toLowerCase() === doi.toLowerCase());
  return rec ? { ok: true, found: true, rec: normalizeEpmc(rec) } : { ok: true, found: false };
}

export async function unpaywall(http, doi, email) {
  const r = await http.getJson(`https://api.unpaywall.org/v2/${encodeURIComponent(doi).replace(/%2F/g, '/')}?email=${encodeURIComponent(email)}`);
  if (r.status === 404) return { ok: true, found: false };
  if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` };
  const j = r.json ?? {};
  const locations = [j.best_oa_location, ...(j.oa_locations ?? [])].filter(Boolean).map((l) => ({ pdf: l.url_for_pdf ?? '', landing: l.url ?? '', license: l.license ?? '', version: l.version ?? '', host: l.host_type ?? '', source: 'unpaywall' }));
  return { ok: true, found: true, isOa: !!j.is_oa, oaStatus: j.oa_status ?? '', locations, title: j.title ?? '', year: String(j.year ?? ''), journal: j.journal_name ?? '' };
}

export async function openalex(http, email, { doi, pmid }) {
  const ident = doi ? `doi:${doi}` : `pmid:${pmid}`;
  const r = await http.getJson(`https://api.openalex.org/works/${encodeURIComponent(ident).replace(/%3A/g, ':').replace(/%2F/g, '/')}?mailto=${encodeURIComponent(email)}`);
  if (r.status === 404) return { ok: true, found: false };
  if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` };
  const j = r.json ?? {};
  const locations = [j.best_oa_location, ...(j.locations ?? [])].filter((l) => l?.is_oa).map((l) => ({ pdf: l.pdf_url ?? '', landing: l.landing_page_url ?? '', license: l.license ?? '', version: l.version ?? '', host: l.source?.type ?? '', source: 'openalex' }));
  return { ok: true, found: true, isOa: !!j.open_access?.is_oa, oaStatus: j.open_access?.oa_status ?? '', locations, doi: String(j.doi ?? '').replace('https://doi.org/', '').toLowerCase(), title: j.title ?? j.display_name ?? '', year: String(j.publication_year ?? ''), journal: j.primary_location?.source?.display_name ?? '' };
}

/** Best legal location: a PDF before a landing page, an explicit open license, published before accepted before submitted. */
export function pickLocation(locations) {
  const seen = new Set();
  const uniq = [];
  for (const l of locations) {
    const k = `${l.pdf}|${l.landing}`;
    if ((l.pdf || l.landing) && !seen.has(k)) {
      seen.add(k);
      uniq.push(l);
    }
  }
  uniq.sort((a, b) => (Boolean(b.pdf) - Boolean(a.pdf)) || (permittedLicense(b.license) - permittedLicense(a.license)) || ((VERSION_RANK[b.version] ?? 0) - (VERSION_RANK[a.version] ?? 0)) || ((b.host === 'publisher') - (a.host === 'publisher')));
  return uniq[0] ?? null;
}

export const links = {
  pubmed: (pmid) => `https://pubmed.ncbi.nlm.nih.gov/${pmid}/`,
  doi: (doi) => `https://doi.org/${doi}`,
  europepmc: (pmid) => `https://europepmc.org/article/MED/${pmid}`,
  xml: (pmcid) => `${EPMC}/${pmcid}/fullTextXML`,
};
