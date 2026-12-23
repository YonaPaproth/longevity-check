// Thin clients for the four registries used by the reconciliation pipeline. They only READ and normalise answers;
// no matching decisions are made here. Every call goes through CachedHttp, so results are cached and polite.
//
// Result convention: every function returns { ok, error?, ...data }. `ok: false` with `error` means the source
// could not be asked (offline cache miss, network failure, 5xx); "no result" is ok:true with empty data.

const WD = 'https://www.wikidata.org/w/api.php';
const q = (obj) => Object.entries(obj).map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('&');

const claimValues = (entity, prop) => {
  const out = [];
  for (const c of entity.claims?.[prop] ?? []) {
    const v = c.mainsnak?.datavalue?.value;
    if (v === undefined || v === null) continue;
    out.push(typeof v === 'object' ? (v.id ?? JSON.stringify(v)) : String(v));
  }
  return [...new Set(out)].sort();
};

// ── Wikidata ────────────────────────────────────────────────────────────────────────────────────────────────
export class Wikidata {
  constructor(http) {
    this.http = http;
  }

  /** Items carrying an exact identifier statement, e.g. ('P235', InChIKey). Deterministic identifier search. */
  async itemsByStatement(property, value) {
    const url = `${WD}?${q({ action: 'query', list: 'search', srsearch: `haswbstatement:${property}=${value}`, srlimit: 10, format: 'json', maxlag: 5 })}`;
    const r = await this.http.getJson(url);
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}`, qids: [] };
    return { ok: true, qids: (r.json?.query?.search ?? []).map((x) => x.title).filter((t) => /^Q[1-9][0-9]*$/.test(t)).sort() };
  }

  /** Label search; only used to propose candidates when no identifier route exists (never enough for "exact"). */
  async searchLabel(term, language = 'en', limit = 5) {
    const url = `${WD}?${q({ action: 'wbsearchentities', search: term, language, uselang: language, limit, type: 'item', format: 'json', maxlag: 5 })}`;
    const r = await this.http.getJson(url);
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}`, hits: [] };
    return { ok: true, hits: (r.json?.search ?? []).map((x) => ({ qid: x.id, label: x.label ?? '', description: x.description ?? '' })) };
  }

  /** Entities with the identifier claims the matcher needs. Batches of up to 50 ids. */
  async entities(qids) {
    const unique = [...new Set(qids)].sort();
    const out = new Map();
    const errors = [];
    for (let i = 0; i < unique.length; i += 50) {
      const chunk = unique.slice(i, i + 50);
      const url = `${WD}?${q({ action: 'wbgetentities', ids: chunk.join('|'), props: 'labels|descriptions|claims|info', languages: 'en|de', format: 'json', maxlag: 5 })}`;
      const r = await this.http.getJson(url);
      if (!r.ok) {
        errors.push(r.error ?? `HTTP ${r.status}`);
        continue;
      }
      for (const [id, e] of Object.entries(r.json?.entities ?? {})) {
        if (e.missing !== undefined) continue;
        out.set(id, {
          qid: id,
          label: e.labels?.en?.value ?? e.labels?.de?.value ?? '',
          description: e.descriptions?.en?.value ?? '',
          revision: e.lastrevid ?? null,
          types: claimValues(e, 'P31'),
          inchikeys: claimValues(e, 'P235'),
          pubchemCids: claimValues(e, 'P662'),
          chebiIds: claimValues(e, 'P683'),
          cas: claimValues(e, 'P231'),
          gbifKeys: claimValues(e, 'P846'),
          taxonNames: claimValues(e, 'P225'),
          taxonRanks: claimValues(e, 'P105'),
        });
      }
    }
    return { ok: errors.length === 0, error: errors.join('; ') || undefined, entities: out };
  }
}

// ── PubChem ─────────────────────────────────────────────────────────────────────────────────────────────────
const PC = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound';
const PC_PROPS = 'Title,InChIKey,MolecularFormula,Charge,AtomStereoCount,DefinedAtomStereoCount,BondStereoCount,DefinedBondStereoCount';

export class PubChem {
  constructor(http) {
    this.http = http;
  }

  /** CIDs for a compound name (synonym index). 404 means "no such name", which is a valid answer. */
  async cidsByName(name) {
    const r = await this.http.getJson(`${PC}/name/${encodeURIComponent(name)}/cids/JSON`);
    if (r.status === 404) return { ok: true, cids: [] };
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}`, cids: [] };
    return { ok: true, cids: (r.json?.IdentifierList?.CID ?? []).filter((c) => c > 0).slice(0, 8) };
  }

  async properties(cids) {
    const unique = [...new Set(cids)].sort((a, b) => a - b);
    if (unique.length === 0) return { ok: true, props: new Map() };
    const r = await this.http.getJson(`${PC}/cid/${unique.join(',')}/property/${PC_PROPS}/JSON`);
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}`, props: new Map() };
    const props = new Map();
    for (const p of r.json?.PropertyTable?.Properties ?? []) {
      props.set(p.CID, {
        cid: p.CID,
        title: p.Title ?? '',
        inchikey: p.InChIKey ?? '',
        formula: p.MolecularFormula ?? '',
        charge: p.Charge ?? 0,
        atomStereo: p.AtomStereoCount ?? 0,
        definedAtomStereo: p.DefinedAtomStereoCount ?? 0,
        bondStereo: p.BondStereoCount ?? 0,
        definedBondStereo: p.DefinedBondStereoCount ?? 0,
      });
    }
    return { ok: true, props };
  }

  /** Other stereoisomers/forms with the same connectivity (capped), used only to document stereo ambiguity. */
  async sameConnectivity(cid) {
    const r = await this.http.getJson(`${PC}/fastidentity/cid/${cid}/cids/JSON?identity_type=same_connectivity`);
    if (r.status === 404) return { ok: true, cids: [] };
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}`, cids: [] };
    return { ok: true, cids: (r.json?.IdentifierList?.CID ?? []).slice(0, 12) };
  }
}

// ── ChEBI ───────────────────────────────────────────────────────────────────────────────────────────────────
export class ChEBI {
  constructor(http) {
    this.http = http;
  }

  /** Exact label/synonym search on the ChEBI ontology (EBI OLS4). Returns numeric ChEBI ids. */
  async idsByName(name) {
    const url = `https://www.ebi.ac.uk/ols4/api/search?${q({ q: name, ontology: 'chebi', exact: 'true', type: 'class', queryFields: 'label,synonym', rows: 5 })}`;
    const r = await this.http.getJson(url);
    if (r.status === 404) return { ok: true, hits: [] };
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}`, hits: [] };
    const hits = (r.json?.response?.docs ?? [])
      .map((d) => ({ id: String(d.obo_id ?? '').replace(/^CHEBI:/, ''), label: d.label ?? '' }))
      .filter((h) => /^[0-9]+$/.test(h.id));
    return { ok: true, hits };
  }

  async compound(id) {
    const r = await this.http.getJson(`https://www.ebi.ac.uk/chebi/backend/api/public/compound/${encodeURIComponent(id)}/`);
    if (r.status === 404) return { ok: true, found: false };
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` };
    const j = r.json ?? {};
    const cas = (j.database_accessions?.CAS ?? []).map((x) => x.accession_number).filter(Boolean);
    return {
      ok: true,
      found: true,
      id: String(id),
      name: String(j.ascii_name ?? j.name ?? '').replace(/<[^>]+>/g, ''),
      inchikey: j.default_structure?.standard_inchi_key ?? '',
      formula: j.chemical_data?.formula ?? '',
      charge: j.chemical_data?.charge ?? 0,
      cas: [...new Set(cas)].sort(),
    };
  }
}

// ── GBIF ────────────────────────────────────────────────────────────────────────────────────────────────────
export class GBIF {
  constructor(http) {
    this.http = http;
  }

  /** Strict backbone match. Only EXACT matches count; fuzzy or higher-rank fallbacks are not identifiers. */
  async matchStrict(name) {
    const r = await this.http.getJson(`https://api.gbif.org/v1/species/match?${q({ name, strict: 'true' })}`);
    if (!r.ok) return { ok: false, error: r.error ?? `HTTP ${r.status}` };
    const j = r.json ?? {};
    if (j.matchType !== 'EXACT' || !j.usageKey) return { ok: true, found: false, matchType: j.matchType ?? 'NONE' };
    return {
      ok: true,
      found: true,
      usageKey: j.usageKey,
      acceptedKey: j.acceptedUsageKey ?? j.usageKey,
      scientificName: j.scientificName ?? '',
      canonicalName: j.canonicalName ?? '',
      rank: j.rank ?? '',
      status: j.status ?? '',
      synonym: !!j.synonym,
    };
  }

  /** Genus lookup: is this single word a GBIF genus? Used to recognise genus-level dossiers. */
  async isGenus(word) {
    const r = await this.matchStrict(word);
    if (!r.ok) return r;
    return { ok: true, genus: r.found && r.rank === 'GENUS', key: r.found ? r.usageKey : null };
  }
}

export const wikidataUrl = (qid) => `https://www.wikidata.org/wiki/${qid}`;
export const wikidataPermalink = (qid, revision) => `https://www.wikidata.org/wiki/Special:PermanentLink/${revision}#${qid}`;
export const pubchemUrl = (cid) => `https://pubchem.ncbi.nlm.nih.gov/compound/${cid}`;
export const chebiUrl = (id) => `https://www.ebi.ac.uk/chebi/searchId.do?chebiId=CHEBI:${id}`;
export const gbifUrl = (key) => `https://www.gbif.org/species/${key}`;
