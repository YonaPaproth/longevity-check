// Offline test infrastructure for the reconciliation pipeline: a scripted fetch and small API-shaped fixtures.
// No test in this suite touches the network.
import { CachedHttp } from '../scripts/lib/reconcile/http-cache.mjs';
import { ChEBI, GBIF, PubChem, Wikidata } from '../scripts/lib/reconcile/sources.mjs';
import { tmpRoot } from './helpers.mjs';

/** routes: array of [matcher (string | RegExp), responder]; responder is an object (200 JSON) or a function(url, n). */
export function fakeFetch(routes) {
  const calls = [];
  let inFlight = 0;
  const f = async (url, init = {}) => {
    calls.push({ url, headers: init.headers });
    inFlight += 1;
    f.maxInFlight = Math.max(f.maxInFlight, inFlight);
    try {
      const idx = routes.findIndex(([m]) => (typeof m === 'string' ? url.includes(m) : m.test(url)));
      const n = calls.filter((c) => c.url === url).length;
      let r = idx === -1 ? { status: 404 } : routes[idx][1];
      if (typeof r === 'function') r = await r(url, n);
      const status = typeof r.status === 'number' ? r.status : 200; // GBIF bodies carry a textual 'status' field of their own
      const body = status === 404 ? '' : JSON.stringify(r.body ?? r);
      if (f.delay) await new Promise((res) => setTimeout(res, f.delay));
      return { status, headers: { get: (k) => (r.headers ?? {})[k.toLowerCase()] ?? null }, text: async () => body };
    } finally {
      inFlight -= 1;
    }
  };
  f.calls = calls;
  f.maxInFlight = 0;
  f.delay = 0;
  return f;
}


/** What the real APIs answer when there is simply nothing to find (they do not return 404 for empty searches). */
export const EMPTY_WORLD = [
  ['haswbstatement', { query: { search: [] } }],
  ['action=wbsearchentities', { search: [] }],
  ['/ols4/api/search', { response: { docs: [] } }],
  ['species/match', { matchType: 'NONE' }],
];

export function makeHttp(fetchImpl, extra = {}) {
  return new CachedHttp({ cacheDir: tmpRoot('rc-cache-'), fetchImpl, backoffMs: 1, minIntervalMs: { default: 0 }, ...extra });
}

export const sources = (http) => ({ wd: new Wikidata(http), pc: new PubChem(http), chebi: new ChEBI(http), gbif: new GBIF(http) });

// ── API-shaped fixture builders ───────────────────────────────────────────────────────────────────────────────
export const pcName = (name, cids) => [`/compound/name/${encodeURIComponent(name)}/cids/`, cids ? { IdentifierList: { CID: cids } } : { status: 404 }];

export function pcProps(list) {
  return [/\/compound\/cid\/[0-9,]+\/property\//, (url) => {
    const ids = url.match(/\/cid\/([0-9,]+)\//)[1].split(',').map(Number);
    return { PropertyTable: { Properties: list.filter((p) => ids.includes(p.CID)) } };
  }];
}

export const prop = (cid, inchikey, o = {}) => ({
  CID: cid, Title: o.title ?? `cid${cid}`, InChIKey: inchikey, MolecularFormula: o.formula ?? 'C1H1', Charge: o.charge ?? 0,
  AtomStereoCount: o.atom ?? 0, DefinedAtomStereoCount: o.definedAtom ?? 0, BondStereoCount: 0, DefinedBondStereoCount: 0,
});

export const wdStatement = (property, value, qids) => [encodeURIComponent(`haswbstatement:${property}=${value}`), { query: { search: qids.map((title) => ({ title })) } }];
export const pcSame = (cid, cids) => [`/compound/fastidentity/cid/${cid}/cids/`, { IdentifierList: { CID: cids } }];
export const wdSearch = (term, hits) => [`action=wbsearchentities&search=${encodeURIComponent(term)}`, { search: hits.map(([id, label, description = '']) => ({ id, label, description })) }];

export function wdEntities(list) {
  return [/action=wbgetentities/, (url) => {
    const ids = decodeURIComponent(url.match(/ids=([^&]+)/)[1]).split('|');
    const entities = {};
    for (const id of ids) {
      const e = list.find((x) => x.qid === id);
      if (!e) {
        entities[id] = { id, missing: '' };
        continue;
      }
      const claim = (vals) => vals.map((v) => ({ mainsnak: { datavalue: { value: v } } }));
      const idc = (vals) => vals.map((v) => ({ mainsnak: { datavalue: { value: { id: v } } } }));
      entities[id] = {
        id, lastrevid: e.revision ?? 1000,
        labels: { en: { value: e.label } }, descriptions: { en: { value: e.description ?? '' } },
        claims: {
          P31: idc(e.types ?? []), P235: claim(e.inchikeys ?? []), P662: claim(e.pubchemCids ?? []), P683: claim(e.chebiIds ?? []),
          P846: claim(e.gbifKeys ?? []), P225: claim(e.taxonNames ?? []),
        },
      };
    }
    return { entities };
  }];
}

export const olsName = (name, hits) => [`/ols4/api/search?q=${encodeURIComponent(name)}&`, { response: { docs: hits.map(([id, label]) => ({ obo_id: `CHEBI:${id}`, label })) } }];
export const chebiCompound = (id, inchikey) => [`/compound/${id}/`, { ascii_name: `chebi${id}`, default_structure: { standard_inchi_key: inchikey }, chemical_data: { formula: 'X', charge: 0 }, database_accessions: {} }];
export const gbifMatch = (name, o) => [`species/match?name=${encodeURIComponent(name).replace(/%20/g, '%20')}`, o ? { matchType: 'EXACT', usageKey: o.key, acceptedUsageKey: o.accepted ?? o.key, scientificName: o.name ?? name, canonicalName: o.name ?? name, rank: o.rank ?? 'SPECIES', status: o.status ?? 'ACCEPTED', synonym: !!o.synonym } : { matchType: 'NONE' }];
export const gbifSpecies = gbifMatch;

export const src = (o) => ({ slug: o.slug, titleEn: o.titleEn, titleDe: o.titleDe ?? o.titleEn, aliases: o.aliases ?? [], category: o.category ?? 'x', externalIds: o.externalIds });
