// Deterministic reconciliation of one ingredient dossier against Wikidata, PubChem, ChEBI and GBIF.
//
// Order of evidence (no model is involved in any decision):
//   1. Registry identifiers derived from the dossier's TITLE (PubChem InChIKey, ChEBI InChIKey, GBIF species key).
//   2. Wikidata items that carry exactly that identifier statement (P235 / P846 / P662).
//   3. Only if no identifier route exists: Wikidata label search, which can only yield "ambiguous", never "exact".
//
// Classes
//   exact      identifier agreement between an independent registry and exactly one eligible Wikidata item, and no
//              disqualifying flag. "Exact" still needs human review; nothing here approves a mapping.
//   ambiguous  at least one candidate, but identifiers are missing/conflicting or the dossier scope is not a single
//              well-defined entity (stereo, salt form, extract, strain, genus, mixture, duplicate QID, ...).
//   unmatched  no candidate from any source (or the sources could not be queried: data_status 'incomplete').
import { buildTerms, isVariantLabel, labelKey, normalize } from './terms.mjs';
import { chebiUrl, gbifUrl, pubchemUrl, wikidataPermalink, wikidataUrl } from './sources.mjs';

const uniq = (a) => [...new Set(a)];
const sortStr = (a) => [...a].sort();

/** Flags that stop a row from being "exact". Everything else is advisory. */
export const DISQUALIFYING = new Set([
  'multi-entity', 'strain-specific', 'title-names-specific-form', 'title-names-extract', 'genus-level', 'multiple-species',
  'species-from-aliases-only', 'stereo-unspecified', 'stereo-mismatch', 'stereo-expectation-conflict', 'alias-conflict',
  'title-terms-disagree', 'registry-conflict', 'chebi-disagrees', 'duplicate-candidate', 'no-independent-registry-confirmation',
  'no-wikidata-item-with-identifier', 'only-variant-items', 'multiple-wikidata-items', 'resolved-compound-is-salt-or-mixture',
  'source-error', 'label-implausible', 'stereo-not-stated', 'element-scope',
]);

function emptyRow(src) {
  return {
    slug: src.slug,
    title_en: src.titleEn,
    title_de: src.titleDe,
    category: src.category ?? '',
    kind: 'unclassified',
    match_class: 'unmatched',
    review_status: 'no-candidate',
    review_required: false,
    mandatory_review: [],
    data_status: 'complete',
    candidate: null,
    identifiers: { inchikey: '', pubchem_cids: [], chebi_ids: [], cas: [], gbif_key: '', taxon_name: '' },
    source_urls: [],
    rationale: '',
    flags: [],
    advisory_flags: [],
    alternates: [],
    forms_in_scope: [],
    registry: null,
    errors: [],
  };
}

const candidateOf = (e, origin) => ({
  qid: e.qid,
  label: e.label,
  description: e.description,
  revision: e.revision,
  url: wikidataUrl(e.qid),
  permalink: e.revision ? wikidataPermalink(e.qid, e.revision) : wikidataUrl(e.qid),
  origin,
});

/** Run a source call; collect errors instead of throwing so one outage cannot silently become "no result". */
const guard = (state, r) => {
  if (!r.ok && r.error) state.errors.push(r.error);
  return r;
};

// ── Compound route ──────────────────────────────────────────────────────────────────────────────────────────
async function compoundRoute(src, terms, ctx, state) {
  const { pc, chebi, wd } = ctx;
  const row = state.row;
  const titleTerms = terms.titleTerms.slice(0, 4);

  // PubChem: title terms -> CIDs -> InChIKeys
  const termCids = new Map();
  for (const t of titleTerms) {
    const r = guard(state, await pc.cidsByName(t));
    if (r.cids.length) termCids.set(t, r.cids);
  }
  const allCids = uniq([...termCids.values()].flat());
  const props = allCids.length ? guard(state, await pc.properties(allCids)).props : new Map();
  const pcKeys = new Map(); // inchikey -> { cids:Set, terms:Set }
  for (const [t, cids] of termCids) {
    for (const cid of cids) {
      const p = props.get(cid);
      if (!p?.inchikey) continue;
      if (!pcKeys.has(p.inchikey)) pcKeys.set(p.inchikey, { cids: new Set(), terms: new Set() });
      pcKeys.get(p.inchikey).cids.add(cid);
      pcKeys.get(p.inchikey).terms.add(t);
    }
  }

  // ChEBI: exact name search on the first two title terms, then the compound records
  const chebiKeys = new Map(); // inchikey -> Set(chebi ids)
  const chebiRecords = [];
  for (const t of titleTerms.slice(0, 2)) {
    const r = guard(state, await chebi.idsByName(t));
    for (const hit of r.hits.slice(0, 3)) {
      const c = guard(state, await chebi.compound(hit.id));
      if (!c.found || !c.inchikey) continue;
      chebiRecords.push(c);
      if (!chebiKeys.has(c.inchikey)) chebiKeys.set(c.inchikey, new Set());
      chebiKeys.get(c.inchikey).add(c.id);
    }
  }

  // Which key is the dossier's identity?
  let key = '';
  let keySource = '';
  if (pcKeys.size === 1) {
    key = [...pcKeys.keys()][0];
    keySource = 'pubchem';
  } else if (pcKeys.size > 1) {
    state.flags.add('title-terms-disagree');
    state.steps.push(`PubChem resolves the title terms to ${pcKeys.size} different InChIKeys: ${sortStr(pcKeys.keys()).join(', ')}.`);
  } else if (chebiKeys.size === 1) {
    key = [...chebiKeys.keys()][0];
    keySource = 'chebi';
  } else if (chebiKeys.size > 1) {
    state.flags.add('title-terms-disagree');
  }

  if (pcKeys.size > 0 || chebiKeys.size > 0) row.kind = 'compound';
  if (!key) {
    for (const [k, v] of pcKeys) state.alternates.push({ qid: '', label: `PubChem ${[...v.cids].map((c) => `CID ${c}`).join(', ')}`, origin: 'pubchem', reason: `InChIKey ${k}` });
    return { key: '' };
  }

  row.kind = 'compound';
  row.identifiers.inchikey = key;
  const keyCids = pcKeys.has(key) ? sortStr([...pcKeys.get(key).cids].map(Number)).map(Number) : [];
  row.identifiers.pubchem_cids = keyCids.sort((a, b) => a - b);
  row.identifiers.chebi_ids = sortStr([...(chebiKeys.get(key) ?? [])]);
  for (const c of chebiRecords) if (c.inchikey === key) row.identifiers.cas = uniq([...row.identifiers.cas, ...c.cas]).sort();
  for (const cid of row.identifiers.pubchem_cids) row.source_urls.push(pubchemUrl(cid));
  for (const id of row.identifiers.chebi_ids) row.source_urls.push(chebiUrl(id));
  state.steps.push(
    keySource === 'pubchem'
      ? `PubChem name ${[...pcKeys.get(key).terms].map((t) => `"${t}"`).join(', ')} resolves to ${keyCids.map((c) => `CID ${c}`).join(', ')} with InChIKey ${key}.`
      : `PubChem had no record for the title terms; ChEBI ${row.identifiers.chebi_ids.map((i) => `CHEBI:${i}`).join(', ')} gives InChIKey ${key}.`,
  );
  if (keySource === 'pubchem' && chebiKeys.size > 0) {
    if (chebiKeys.has(key)) state.steps.push(`ChEBI name search agrees (InChIKey equal: ${[...chebiKeys.get(key)].map((i) => `CHEBI:${i}`).join(', ')}).`);
    else state.advisory.add('chebi-name-search-differs');
  }
  state.corroboration.add(keySource === 'pubchem' ? 'pubchem-name-inchikey' : 'chebi-name-inchikey');
  if (keySource === 'pubchem' && chebiKeys.has(key)) state.corroboration.add('chebi-name-inchikey');

  // Stereochemistry and form of the resolved compound
  const primary = props.get(keyCids[0]);
  state.pcTitle = primary?.title ?? '';
  if (primary) {
    const hasStereo = primary.atomStereo > 0 || primary.bondStereo > 0;
    const defined = primary.definedAtomStereo === primary.atomStereo && primary.definedBondStereo === primary.bondStereo;
    const expectation = terms.stereo.expectation;
    if (expectation === 'conflict') state.flags.add('stereo-expectation-conflict');
    if (hasStereo && !defined && expectation !== 'racemic') {
      state.flags.add(expectation === 'defined' ? 'stereo-mismatch' : 'stereo-unspecified');
      const iso = guard(state, await pc.sameConnectivity(keyCids[0]));
      const others = iso.cids.filter((c) => !keyCids.includes(c)).slice(0, 6);
      const isoProps = others.length ? guard(state, await pc.properties(others)).props : new Map();
      for (const c of others) {
        const p = isoProps.get(c);
        state.alternates.push({ qid: '', label: `PubChem CID ${c}${p?.title ? ` (${p.title})` : ''}`, origin: 'pubchem-stereoisomer', reason: `same connectivity, InChIKey ${p?.inchikey ?? '?'}` });
      }
      state.steps.push(`The resolved record has ${primary.atomStereo + primary.bondStereo} stereo element(s) that are not fully defined, while the dossier ${expectation === 'defined' ? 'names a defined stereoisomer' : 'does not name a stereoisomer'}.`);
    } else if (hasStereo && defined && expectation === 'racemic') {
      state.flags.add('stereo-mismatch');
      state.steps.push('The dossier names a racemate but the resolved record is a single defined stereoisomer.');
    } else if (hasStereo && defined && expectation === 'unspecified') {
      state.flags.add('stereo-not-stated');
      state.steps.push('The dossier does not say which stereoisomer is meant; the registry returns a single defined stereoisomer as its default. Choosing it is an identity decision for a reviewer.');
    } else if (!hasStereo) {
      state.steps.push('The compound has no stereo elements.');
    }
    if (primary.formula.includes('.')) state.flags.add('resolved-compound-is-salt-or-mixture');
    if (/^[A-Z][a-z]?\d*$/.test(primary.formula)) {
      state.flags.add('element-scope');
      state.steps.push(`The resolved record (${primary.formula}) is a chemical element or a homonuclear molecule, while a dietary dossier usually concerns the nutrient in its compounds. Whether the identity is the element, the molecule or an ion needs an explicit decision.`);
    }
    if (primary.charge !== 0) state.advisory.add('charged-species-resolved');
  }

  // Aliases: corroboration and conflict only
  const aliasConflicts = [];
  for (const a of terms.aliasTerms.slice(0, 4)) {
    if (titleTerms.some((t) => labelKey(t) === labelKey(a))) continue;
    const r = guard(state, await pc.cidsByName(a));
    if (!r.cids.length) continue;
    const ap = guard(state, await pc.properties(r.cids)).props;
    for (const cid of r.cids) {
      const p = ap.get(cid);
      if (p?.inchikey && p.inchikey !== key) aliasConflicts.push(`${a} → CID ${cid} (${p.inchikey})`);
    }
  }
  if (aliasConflicts.length) {
    state.flags.add('alias-conflict');
    state.steps.push(`Alias wording resolves to a different compound: ${uniq(aliasConflicts).join('; ')}.`);
  }

  // Forms named in the dossier (salts, hydrates, vitamers): documented, never inherited by the parent mapping
  for (const f of terms.forms.slice(0, 3)) {
    const r = guard(state, await pc.cidsByName(f));
    const distinct = r.cids.filter((c) => !keyCids.includes(c));
    row.forms_in_scope.push({ term: f, pubchem_cids: r.cids.slice(0, 4), distinct_from_parent: distinct.length > 0 });
  }
  for (const f of terms.forms.slice(3)) row.forms_in_scope.push({ term: f, pubchem_cids: [], distinct_from_parent: null });

  // Wikidata: exact identifier statements
  const byKey = guard(state, await wd.itemsByStatement('P235', key));
  const byCid = [];
  for (const cid of keyCids.slice(0, 3)) byCid.push(...guard(state, await wd.itemsByStatement('P662', String(cid))).qids);
  const qids = uniq([...byKey.qids, ...byCid]);
  const ents = qids.length ? guard(state, await wd.entities(qids)).entities : new Map();
  const items = qids.map((q) => ents.get(q)).filter(Boolean);
  const matching = items.filter((e) => e.inchikeys.includes(key));
  const base = matching.filter((e) => !isVariantLabel(e.label));
  const variants = matching.filter((e) => isVariantLabel(e.label));
  const cidOnly = items.filter((e) => !e.inchikeys.includes(key));
  for (const e of cidOnly) state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-pubchem-cid', reason: 'shares a PubChem CID but carries a different or no InChIKey' });
  for (const e of variants) state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-variant', reason: 'charge/hydration variant sharing the InChIKey' });

  if (base.length === 1) {
    const e = base[0];
    state.candidate = candidateOf(e, 'identifier');
    state.entity = e;
    state.steps.push(`Wikidata statement search P235=${key} finds ${e.qid} ("${e.label}")${variants.length ? `; variant items ${variants.map((v) => `${v.qid} ("${v.label}")`).join(', ')} are excluded as non-base entities` : ''}.`);
    state.corroboration.add('wikidata-inchikey');
    if (e.pubchemCids.length && !e.pubchemCids.some((c) => keyCids.includes(Number(c)))) {
      state.flags.add('registry-conflict');
      state.steps.push(`${e.qid} lists PubChem CID ${e.pubchemCids.join(', ')}, none of which resolves from the title.`);
    }
    // Strict ChEBI cross-check on the item's own ChEBI ids
    if (e.chebiIds.length) {
      const own = [];
      for (const id of e.chebiIds.slice(0, 3)) {
        const c = guard(state, await chebi.compound(id));
        if (c.found && c.inchikey) own.push(c);
      }
      if (own.length) {
        if (own.some((c) => c.inchikey === key)) {
          state.corroboration.add('chebi-item-inchikey');
          for (const c of own.filter((x) => x.inchikey === key)) {
            row.identifiers.chebi_ids = uniq([...row.identifiers.chebi_ids, c.id]).sort();
            row.source_urls.push(chebiUrl(c.id));
          }
          state.steps.push(`The item's ChEBI id(s) ${own.map((c) => `CHEBI:${c.id}`).join(', ')} carry the same InChIKey.`);
        } else {
          state.flags.add('chebi-disagrees');
          state.steps.push(`The item's ChEBI id(s) ${own.map((c) => `CHEBI:${c.id}`).join(', ')} carry a different InChIKey.`);
        }
      }
    }
  } else if (base.length > 1) {
    state.flags.add('multiple-wikidata-items');
    for (const e of base) state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-identifier', reason: `carries InChIKey ${key}` });
    state.steps.push(`${base.length} non-variant Wikidata items carry InChIKey ${key}: ${base.map((e) => e.qid).join(', ')}.`);
  } else if (variants.length > 0) {
    state.flags.add('only-variant-items');
    state.steps.push(`Only charge/hydration variants carry InChIKey ${key}.`);
  } else {
    state.flags.add('no-wikidata-item-with-identifier');
    state.steps.push(`No Wikidata item carries InChIKey ${key}.`);
  }
  return { key };
}

// ── Taxon route ─────────────────────────────────────────────────────────────────────────────────────────────
async function taxonRoute(src, terms, ctx, state) {
  const { gbif, wd } = ctx;
  const row = state.row;
  const hits = [];
  const speciesNames = [...terms.titleBinomials.map((n) => ({ n, title: true })), ...terms.aliasBinomials.map((n) => ({ n, title: false }))].slice(0, 6);
  for (const { n, title } of speciesNames) {
    const r = guard(state, await gbif.matchStrict(n));
    if (r.found && r.rank === 'SPECIES') hits.push({ name: n, title, key: r.acceptedKey, canonical: r.canonicalName || n, status: r.status, synonym: r.synonym });
  }
  const titleHits = hits.filter((h) => h.title);
  const keys = (list) => uniq(list.map((h) => h.key));
  let primary = null;
  if (keys(titleHits).length === 1) primary = titleHits[0];
  else if (keys(titleHits).length > 1) {
    state.flags.add('multiple-species');
    for (const h of titleHits) state.alternates.push({ qid: '', label: `GBIF ${h.key} ${h.canonical}`, origin: 'gbif', reason: 'species named in the title' });
  } else if (keys(hits).length === 1) {
    primary = hits[0];
    state.flags.add('species-from-aliases-only');
  } else if (keys(hits).length > 1) {
    state.flags.add('multiple-species');
  }
  if (primary && keys(hits).length > 1 && keys(titleHits).length <= 1) {
    state.flags.add('multiple-species');
    for (const h of hits.filter((x) => x.key !== primary.key)) state.alternates.push({ qid: '', label: `GBIF ${h.key} ${h.canonical}`, origin: 'gbif', reason: 'further species named in aliases' });
  }
  row.kind = 'taxon';

  if (state.flags.has('multiple-species')) {
    for (const k of keys(hits).slice(0, 4)) {
      const by = guard(state, await wd.itemsByStatement('P846', String(k)));
      const ents = by.qids.length ? guard(state, await wd.entities(by.qids)).entities : new Map();
      for (const e of by.qids.map((q) => ents.get(q)).filter((x) => x && x.gbifKeys.includes(String(k)))) {
        state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-identifier', reason: `species with GBIF key ${k}` });
      }
    }
    state.steps.push('The dossier names more than one species; each is listed as an alternate and none is proposed as the identity.');
  }

  if (primary && !state.flags.has('multiple-species')) {
    row.identifiers.gbif_key = String(primary.key);
    row.identifiers.taxon_name = primary.canonical;
    row.source_urls.push(gbifUrl(primary.key));
    state.corroboration.add('gbif-species-key');
    state.steps.push(`GBIF strict match "${primary.name}" → species ${primary.canonical} (key ${primary.key}, ${primary.status}${primary.synonym ? ', synonym resolved to the accepted name' : ''}).`);
    if (primary.synonym) state.advisory.add('synonym-resolved');
    const by = guard(state, await wd.itemsByStatement('P846', String(primary.key)));
    const ents = by.qids.length ? guard(state, await wd.entities(by.qids)).entities : new Map();
    const eligible = by.qids.map((q) => ents.get(q)).filter((e) => e && e.gbifKeys.includes(String(primary.key)));
    if (eligible.length === 1) {
      state.candidate = candidateOf(eligible[0], 'identifier');
      state.entity = eligible[0];
      state.corroboration.add('wikidata-gbif-key');
      const nameOk = eligible[0].taxonNames.map(labelKey).includes(labelKey(primary.canonical));
      state.steps.push(`Wikidata statement search P846=${primary.key} finds ${eligible[0].qid} ("${eligible[0].label}"); taxon name ${nameOk ? 'matches' : 'differs'} (${eligible[0].taxonNames.join(', ') || 'none'}).`);
      if (!nameOk) state.flags.add('registry-conflict');
    } else if (eligible.length > 1) {
      state.flags.add('multiple-wikidata-items');
      for (const e of eligible) state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-identifier', reason: `carries GBIF key ${primary.key}` });
    } else {
      state.flags.add('no-wikidata-item-with-identifier');
      state.steps.push(`No Wikidata item carries GBIF key ${primary.key}.`);
      const s = guard(state, await wd.searchLabel(primary.canonical, 'en', 5));
      const ents2 = s.hits.length ? guard(state, await wd.entities(s.hits.map((h) => h.qid))).entities : new Map();
      const named = s.hits.map((h) => ents2.get(h.qid)).filter((e) => e && e.taxonNames.map(labelKey).includes(labelKey(primary.canonical)));
      if (named.length) {
        state.candidate = candidateOf(named[0], 'label-search');
        state.entity = named[0];
        for (const e of named.slice(1)) state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-label-search', reason: `taxon name ${primary.canonical}` });
        state.steps.push(`Wikidata label search proposes ${named[0].qid} for the taxon name ${primary.canonical}; it carries no GBIF key statement, so this is a text match only.`);
      }
    }
    return;
  }

  if (!primary && hits.length === 0) {
    // Genus-level dossier? Only single capitalised title words are tested.
    let genusWord = '';
    let g = { genus: false };
    if (!speciesNames.length) {
      for (const w of terms.genera.filter((x) => terms.titleTerms.includes(x)).slice(0, 3)) {
        const r = guard(state, await gbif.isGenus(w));
        if (r.genus) {
          genusWord = w;
          g = r;
          break;
        }
      }
    }
    if (genusWord) {
      if (g.genus) {
        state.flags.add('genus-level');
        row.identifiers.gbif_key = String(g.key);
        row.identifiers.taxon_name = genusWord;
        row.source_urls.push(gbifUrl(g.key));
        const by = guard(state, await wd.itemsByStatement('P846', String(g.key)));
        const ents = by.qids.length ? guard(state, await wd.entities(by.qids)).entities : new Map();
        const items = by.qids.map((q) => ents.get(q)).filter(Boolean);
        if (items.length === 1) {
          state.candidate = candidateOf(items[0], 'identifier');
          state.entity = items[0];
        }
        state.steps.push(`The title names only the genus ${genusWord} (GBIF ${g.key}); the dossier does not identify a single species.`);
        return;
      }
    }
    if (speciesNames.length) {
      // GBIF has no species record (e.g. some bacteria): label search can propose a candidate, nothing can confirm it.
      state.flags.add('no-independent-registry-confirmation');
      const name = speciesNames[0].n;
      const s = guard(state, await wd.searchLabel(name, 'en', 5));
      const ents = s.hits.length ? guard(state, await wd.entities(s.hits.map((h) => h.qid))).entities : new Map();
      const items = s.hits.map((h) => ents.get(h.qid)).filter((e) => e && e.taxonNames.map(labelKey).includes(labelKey(name)));
      if (items.length >= 1) {
        state.candidate = candidateOf(items[0], 'label-search');
        state.entity = items[0];
        for (const e of items.slice(1)) state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-label-search', reason: `taxon name ${name}` });
        row.identifiers.taxon_name = name;
        state.steps.push(`GBIF has no strict species match for "${name}". Wikidata label search proposes ${items[0].qid} (taxon name ${items[0].taxonNames.join(', ')}); no independent registry confirms it.`);
      } else {
        state.steps.push(`GBIF has no strict species match for "${name}" and Wikidata label search found no item with that taxon name.`);
      }
    }
  }
}

// ── Label-search fallback (candidates only, never exact) ────────────────────────────────────────────────────────
async function labelFallback(terms, ctx, state) {
  const { wd } = ctx;
  const searched = terms.titleTerms.slice(0, 2);
  if (!searched.length) return;
  const hits = new Map();
  for (const term of searched) {
    for (const language of ['en', 'de']) {
      const s = guard(state, await wd.searchLabel(term, language, 5));
      for (const h of s.hits) if (!hits.has(h.qid)) hits.set(h.qid, h);
    }
  }
  if (hits.size === 0) {
    state.steps.push(`No identifier route and Wikidata label search for ${searched.map((t) => `"${t}"`).join(', ')} (en, de) found nothing.`);
    return;
  }
  const ents = guard(state, await wd.entities([...hits.keys()])).entities;
  const items = [...hits.keys()].map((q) => ents.get(q)).filter(Boolean);
  const wanted = searched.map(labelKey);
  const exactLabel = items.filter((e) => wanted.includes(labelKey(e.label)));
  const pool = exactLabel.length ? exactLabel : items;
  if (pool.length === 0) return;
  state.candidate = candidateOf(pool[0], 'label-search');
  state.entity = pool[0];
  for (const e of pool.slice(1, 4)) state.alternates.push({ qid: e.qid, label: e.label, origin: 'wikidata-label-search', reason: 'label search' });
  state.flags.add('no-independent-registry-confirmation');
  state.steps.push(`No registry identifier could be derived from the title. Wikidata label search proposes ${pool[0].qid} ("${pool[0].label}"); this is a text match only.`);
}


/**
 * Explicit, machine-readable reasons why a human MUST look at a row. Every row that is not already in the reviewed
 * registry needs review; the reasons say what to look at. No class, however confident, removes this requirement.
 */
export function applyReview(row) {
  const flags = new Set(row.flags);
  const adv = new Set(row.advisory_flags);
  const reasons = [];
  if (['stereo-unspecified', 'stereo-mismatch', 'stereo-not-stated', 'stereo-expectation-conflict'].some((f) => flags.has(f))) reasons.push('stereochemistry');
  if (flags.has('element-scope')) reasons.push('element-or-molecule-scope');
  if (adv.has('salt-forms-in-scope') || flags.has('title-names-specific-form')) reasons.push('salt-or-form-scope');
  if (adv.has('extract-or-trade-name-in-aliases') || flags.has('title-names-extract')) reasons.push('extract-or-trade-name-scope');
  if (adv.has('label-differs-from-dossier-wording')) reasons.push('label-differs-from-dossier-wording');
  const pending = row.review_status === 'pending-review';
  row.review_required = pending;
  row.mandatory_review = pending ? reasons : [];
  return row;
}

/**
 * Reconcile one dossier. `src` = { slug, titleEn, titleDe, aliases, category, externalIds }.
 * ctx = { wd, pc, chebi, gbif, advisory? }
 */
export async function reconcileOne(src, ctx) {
  const terms = buildTerms(src);
  const state = {
    row: emptyRow(src),
    steps: [],
    errors: [],
    flags: new Set(terms.flags),
    advisory: new Set(terms.advisory),
    alternates: [],
    corroboration: new Set(),
    candidate: null,
    entity: null,
  };
  const row = state.row;
  if (terms.stereo.expectation === 'conflict') state.flags.add('stereo-expectation-conflict');
  state.steps.push(`Identity is derived from the title terms (${terms.titleTerms.map((t) => `"${t}"`).join(', ') || 'none'}); aliases only corroborate or contradict.`);

  // A word pair such as "Ascorbic Acid" only counts as a species when GBIF says so (results are cached).
  let speciesInTitle = false;
  for (const n of terms.titleBinomials.slice(0, 3)) {
    const g = guard(state, await ctx.gbif.matchStrict(n));
    if (g.found && g.rank === 'SPECIES') {
      speciesInTitle = true;
      break;
    }
  }
  if (speciesInTitle) {
    await taxonRoute(src, terms, ctx, state);
  } else {
    const { key } = await compoundRoute(src, terms, ctx, state);
    if (!key && !state.flags.has('title-terms-disagree')) {
      // No compound identity: maybe a genus-level botanical title, otherwise a label-search proposal.
      await taxonRoute(src, terms, ctx, state);
      if (!state.candidate && !row.identifiers.gbif_key && !state.flags.has('multiple-species')) {
        row.kind = 'unclassified';
        await labelFallback(terms, ctx, state);
      }
    }
  }

  // Advisory (e.g. model-suggested) candidates are verified by the same identifier test and can never be "exact".
  for (const qid of ctx.advisory?.[src.slug]?.qids ?? []) {
    const e = guard(state, await ctx.wd.entities([qid])).entities.get(qid);
    if (!e) {
      state.alternates.push({ qid, label: '', origin: 'advisory', reason: 'suggested item does not exist' });
      continue;
    }
    const idMatch = (row.identifiers.inchikey && e.inchikeys.includes(row.identifiers.inchikey)) || (row.identifiers.gbif_key && e.gbifKeys.includes(row.identifiers.gbif_key));
    state.alternates.push({ qid, label: e.label, origin: 'advisory', reason: idMatch ? 'suggestion verified by identifier (advisory origin, not approved)' : 'suggestion NOT supported by any identifier' });
    state.flags.add('advisory-candidate-present');
  }

  // Finalise
  row.errors = uniq(state.errors).sort();
  if (row.errors.length) {
    row.data_status = 'incomplete';
    state.flags.add('source-error');
  }
  const flags = [...state.flags].filter((f) => f !== 'advisory-candidate-present').sort();
  row.candidate = state.candidate;
  row.flags = flags;
  row.advisory_flags = sortStr([...state.advisory, ...(state.flags.has('advisory-candidate-present') ? ['advisory-candidate-present'] : [])]);
  row.alternates = state.alternates
    .filter((a, i, all) => all.findIndex((b) => b.qid === a.qid && b.label === a.label && b.origin === a.origin) === i)
    .sort((a, b) => `${a.origin}${a.qid}${a.label}`.localeCompare(`${b.origin}${b.qid}${b.label}`));
  row.forms_in_scope.sort((a, b) => a.term.localeCompare(b.term));
  row.source_urls = sortStr(uniq([...row.source_urls, ...(state.candidate ? [state.candidate.permalink] : [])]));

  if (state.candidate && state.candidate.origin === 'identifier' && row.kind === 'compound' && !state.corroboration.has('chebi-name-inchikey')) {
    const cand = labelKey(state.candidate.label);
    const known = [...terms.titleTerms, ...terms.aliasTerms, ...terms.forms].map(labelKey).filter((k) => k.length >= 3);
    if (!known.some((k) => cand.includes(k) || k.includes(cand))) {
      state.flags.add('label-implausible');
      flags.push('label-implausible');
      flags.sort();
      state.steps.push(`The proposed item's label "${state.candidate.label}" does not resemble any title term, alias or PubChem title and no second registry confirms the name.`);
    } else if (!known.includes(cand)) {
      row.advisory_flags = sortStr(uniq([...row.advisory_flags, 'label-differs-from-dossier-wording']));
    }
  }
  row.flags = flags;
  row.rationale = state.steps.join(' ');
  const independent = state.corroboration.has('pubchem-name-inchikey') || state.corroboration.has('chebi-name-inchikey') || state.corroboration.has('gbif-species-key');
  const disqualified = flags.some((f) => DISQUALIFYING.has(f));
  if (!state.candidate) {
    row.match_class = row.alternates.length > 0 && row.data_status === 'complete' ? 'ambiguous' : 'unmatched';
  } else if (!disqualified && independent && (state.corroboration.has('wikidata-inchikey') || state.corroboration.has('wikidata-gbif-key'))) {
    row.match_class = 'exact';
  } else {
    row.match_class = 'ambiguous';
  }
  row.review_status = state.candidate || row.alternates.length ? 'pending-review' : 'no-candidate';
  row.rationale = state.steps.join(' ');
  row.corroboration = sortStr([...state.corroboration]);
  row._entity = state.entity; // stripped before serialisation
  return applyReview(row);
}

/**
 * Cross-row checks after every dossier was reconciled: duplicate candidates (unless explicitly excepted), and the
 * reviewed registry (preserved, never altered).
 */
export function finalize(rows, { exceptions = { duplicate_qid_allowed: [] }, registryOf, validateIdentity, currentRevisions = new Map() }) {
  const bySlug = new Map(rows.map((r) => [r.slug, r]));
  const groups = new Map();
  for (const r of rows) {
    if (!r.candidate) continue;
    if (!groups.has(r.candidate.qid)) groups.set(r.candidate.qid, []);
    groups.get(r.candidate.qid).push(r.slug);
  }
  for (const [qid, slugs] of groups) {
    if (slugs.length < 2) continue;
    // An exception applies only when its slug set equals the set of slugs sharing the QID: a broader or a narrower
    // list is not a decision about this group.
    const same = (a, b) => a.length === b.length && new Set(a).size === a.length && new Set(b).size === b.length && a.every((s) => b.includes(s));
    const allowed = (exceptions.duplicate_qid_allowed ?? []).some((x) => x.qid === qid && same(x.slugs, slugs));
    if (allowed) {
      for (const s of slugs) bySlug.get(s).advisory_flags = sortStr(uniq([...bySlug.get(s).advisory_flags, 'duplicate-candidate-excepted']));
      continue;
    }
    for (const s of slugs) {
      const r = bySlug.get(s);
      r.flags = sortStr(uniq([...r.flags, 'duplicate-candidate']));
      r.rationale += ` The same candidate ${qid} is proposed for ${slugs.filter((x) => x !== s).join(', ')}; duplicates need an explicit exception.`;
      if (r.match_class === 'exact') r.match_class = 'ambiguous';
    }
  }
  for (const r of rows) {
    const reg = registryOf(r.slug);
    if (!reg) {
      if (r.registry === null && r.match_class) r.registry = null;
      continue;
    }
    const validated = validateIdentity(r.slug);
    const current = currentRevisions.get(reg.qid) ?? null;
    r.review_status = 'verified';
    r.registry = {
      qid: reg.qid,
      pinned_revision: reg.revision,
      evidence_url: reg.evidence_url,
      validated,
      current_revision: current,
      revision_advanced: current !== null ? current > reg.revision : null,
      agreement: !r.candidate ? 'not-derived' : r.candidate.qid === reg.qid ? 'agrees' : 'differs',
    };
    r.registry.note = r.registry.agreement === 'agrees' ? '' : 'The human-reviewed registry entry takes precedence and is preserved; the automatic derivation from the dossier wording does not reproduce it (see flags and rationale).';
  }
  for (const r of rows) {
    applyReview(r);
    delete r._entity;
  }
  return rows;
}

export { normalize };
