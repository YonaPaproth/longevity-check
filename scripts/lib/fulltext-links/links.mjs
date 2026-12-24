// One inventory row per cited reference: where is a LEGAL, public full text, and under which license and version.
// Link-only: nothing is downloaded or stored. Deterministic; no model is involved.
//
// access (mutually exclusive, in this order)
//   xml           open-access JATS XML in Europe PMC (machine readable, preferred)
//   pdf           another free, legal full text: a PDF, or an open landing page if no PDF URL exists (see link_kind)
//   restricted    the article exists (DOI or PMCID) but no legal free full text was found
//   abstract_only Europe PMC knows the record but there is neither DOI nor PMCID to reach a publisher copy
//   invalid       the PMID or DOI cannot be resolved (or a source was unreachable: rerun)
import { epmcRecord, links, openalex, permittedLicense, pickLocation, unpaywall } from './sources.mjs';

export const ACCESS_LABEL = {
  xml: 'Full text XML available',
  pdf: 'Full text PDF available',
  restricted: 'Restricted access',
  abstract_only: 'Abstract only',
  invalid: 'Invalid or unresolved reference',
};

export const COLUMNS = ['pmid', 'doi', 'pmcid', 'title', 'year', 'journal', 'dossiers', 'access', 'access_label', 'link_kind', 'link_url', 'license', 'version', 'link_source', 'oa_status', 'pubmed_url', 'doi_url', 'europepmc_url', 'notes'];

const blank = () => Object.fromEntries(COLUMNS.map((c) => [c, '']));

export async function buildRow({ pmid = '', doi = '', info }, { http, email }) {
  const row = blank();
  row.dossiers = [...(info?.dossiers ?? [])].sort().join(';');
  const notes = [];

  let rec = null;
  const r = await epmcRecord(http, pmid ? { pmid } : { doi });
  if (!r.ok) {
    return finish({ ...row, pmid, doi, access: 'invalid', notes: `Europe PMC could not be queried (${r.error}); rerun` });
  }
  if (r.found) rec = r.rec;
  if (!rec && !pmid) {
    // A DOI that Europe PMC does not index (for example EFSA journal articles) can still be known elsewhere.
    const [up, oa] = [await unpaywall(http, doi, email), await openalex(http, email, { doi })];
    const known = [up, oa].find((x) => x.ok && x.found);
    if (known) {
      rec = { pmid: '', title: known.title, doi, pmcid: '', isOpenAccess: false, license: '', inPMC: false, hasAbstract: false, journal: known.journal, year: known.year, fullTextUrls: [] };
      notes.push(`DOI is not indexed in Europe PMC (no PMID); found through ${up.ok && up.found ? 'Unpaywall' : 'OpenAlex'}`);
    }
  }
  if (!rec) {
    return finish({ ...row, pmid, doi, access: 'invalid', notes: pmid ? 'no Europe PMC record for this PMID: check the number in the source files' : 'DOI unknown to Europe PMC, Unpaywall and OpenAlex: check the DOI in the source files' });
  }

  Object.assign(row, { pmid: pmid || rec.pmid, doi: doi || rec.doi, pmcid: rec.pmcid, title: rec.title, year: rec.year, journal: rec.journal });

  // 1) open-access XML in Europe PMC (preferred)
  if (rec.isOpenAccess && rec.pmcid) {
    row.access = 'xml';
    Object.assign(row, { link_kind: 'xml', link_url: links.xml(rec.pmcid), license: rec.license, link_source: 'europepmc', oa_status: 'europepmc-open-access' });
    if (!permittedLicense(rec.license)) notes.push('open-access subset but no explicit license stated: check before reuse');
    return finish({ ...row, notes: notes.join('; ') });
  }
  if (rec.inPMC) notes.push('PMC copy without an open reuse license: read online only');

  // 2) other legal locations: Europe PMC open links, Unpaywall, OpenAlex
  const locations = [];
  for (const u of rec.fullTextUrls) {
    if (u.availability.toLowerCase().startsWith('open') && (u.style === 'pdf' || u.style === 'html') && u.site !== 'Europe_PMC') {
      locations.push({ pdf: u.style === 'pdf' ? u.url : '', landing: u.style === 'html' ? u.url : '', license: rec.license, version: '', host: '', source: 'europepmc' });
    }
  }
  let oaStatus = '';
  if (row.doi) {
    const up = await unpaywall(http, row.doi, email);
    if (up.ok && up.found) {
      locations.push(...up.locations);
      oaStatus = up.oaStatus;
    } else if (!up.ok) notes.push(`Unpaywall: ${up.error}`);
  }
  const oa = row.doi ? await openalex(http, email, { doi: row.doi }) : (row.pmid ? await openalex(http, email, { pmid: row.pmid }) : { ok: true, found: false });
  if (oa.ok && oa.found) {
    locations.push(...oa.locations);
    oaStatus = oaStatus || oa.oaStatus;
    if (!row.doi && oa.doi) {
      row.doi = oa.doi;
      notes.push('DOI taken from OpenAlex');
    }
  } else if (!oa.ok) notes.push(`OpenAlex: ${oa.error}`);
  row.oa_status = oaStatus;

  const best = pickLocation(locations);
  if (best) {
    row.access = 'pdf';
    Object.assign(row, { link_kind: best.pdf ? 'pdf' : 'html', link_url: best.pdf || best.landing, license: best.license, version: best.version, link_source: best.source });
    if (!permittedLicense(best.license)) notes.push('free to read, no explicit open license');
    return finish({ ...row, notes: notes.join('; ') });
  }

  // 3) no legal free full text
  if (row.doi || rec.pmcid) {
    row.access = 'restricted';
    notes.push(`open-access status: ${oaStatus || 'closed or unknown'}`);
  } else {
    row.access = 'abstract_only';
    notes.push('no DOI and no PMCID: only the abstract is reachable (often an old paper)');
  }
  return finish({ ...row, notes: notes.join('; ') });
}

function finish(row) {
  const out = { ...blank(), ...row };
  out.access_label = ACCESS_LABEL[out.access];
  out.link_kind ||= 'none';
  // Europe PMC serves https; other hosts are linked exactly as the source reports them (some repositories are http only).
  out.link_url = out.link_url.replace(/^http:\/\/(www\.)?europepmc\.org\//, 'https://europepmc.org/');
  if (out.pmid) {
    out.pubmed_url = links.pubmed(out.pmid);
    out.europepmc_url = links.europepmc(out.pmid);
  }
  if (out.doi) out.doi_url = links.doi(out.doi);
  return Object.fromEntries(COLUMNS.map((c) => [c, out[c] ?? '']));
}

export function summarize(rows) {
  const count = (list) => Object.fromEntries(Object.keys(ACCESS_LABEL).map((k) => [k, list.filter((r) => r.access === k).length]));
  const prio = rows.filter((r) => /(^|;)(5-htp|rhodiola)(;|$)/.test(r.dossiers));
  return { references: rows.length, by_access: count(rows), priority_5htp_rhodiola: { total: prio.length, ...count(prio) } };
}

const FORMULA = /^[=+\-@\t\r]/;
export const csvCell = (v) => {
  let s = v === null || v === undefined ? '' : String(v);
  if (FORMULA.test(s)) s = `'${s}`;
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(rows) {
  return `${[COLUMNS.join(','), ...rows.map((r) => COLUMNS.map((c) => csvCell(r[c])).join(','))].join('\n')}\n`;
}

export function sortRows(rows) {
  return [...rows].sort((a, b) => (Number(a.pmid || Infinity) - Number(b.pmid || Infinity)) || a.doi.localeCompare(b.doi));
}
