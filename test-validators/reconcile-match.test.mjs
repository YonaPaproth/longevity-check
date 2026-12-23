// Matching scenarios against scripted API responses (no network).
import assert from 'node:assert/strict';
import test from 'node:test';
import { finalize, reconcileOne } from '../scripts/lib/reconcile/match.mjs';
import {
  EMPTY_WORLD, chebiCompound, fakeFetch, gbifMatch, makeHttp, olsName, pcName, pcProps, pcSame, prop, sources, src, wdEntities, wdSearch, wdStatement,
} from './reconcile-helpers.mjs';

const run = (s, routes, { advisory, maxRetries } = {}) => {
  const f = fakeFetch([...routes, ...EMPTY_WORLD]);
  const http = makeHttp(f, maxRetries === undefined ? {} : { maxRetries });
  return reconcileOne(s, { ...sources(http), advisory });
};

const K_CREATINE = 'CVSVTCORWBXHQV-UHFFFAOYSA-N';

const creatineRoutes = () => [
  pcName('Creatine', [586]),
  pcName('Creatine Monohydrate', [80116]),
  pcProps([prop(586, K_CREATINE, { title: 'Creatine' }), prop(80116, 'MEUNIQUE-UHFFFAOYSA-N', { formula: 'C4H9N3O2.H2O' })]),
  olsName('Creatine', [['16919', 'creatine']]),
  chebiCompound('16919', K_CREATINE),
  wdStatement('P235', K_CREATINE, ['Q223600', 'Q106345487']),
  wdStatement('P662', '586', ['Q223600', 'Q106345487']),
  wdEntities([
    { qid: 'Q223600', label: 'creatine', inchikeys: [K_CREATINE], pubchemCids: ['586'], chebiIds: ['16919'], revision: 500 },
    { qid: 'Q106345487', label: 'creatine zwitterion', inchikeys: [K_CREATINE], pubchemCids: ['586'] },
  ]),
];
const creatine = src({ slug: 'kreatin', titleEn: 'Creatine (Creatine Monohydrate)', titleDe: 'Kreatin', aliases: ['Kreatinmonohydrat'] });

test('match: exact via PubChem name -> InChIKey -> Wikidata statement; variant items are excluded and salt forms documented', async () => {
  const r = await run(creatine, creatineRoutes());
  assert.equal(r.match_class, 'exact', r.rationale);
  assert.equal(r.candidate.qid, 'Q223600');
  assert.equal(r.candidate.origin, 'identifier');
  assert.equal(r.review_status, 'pending-review', 'nothing is ever auto-approved');
  assert.equal(r.identifiers.inchikey, K_CREATINE);
  assert.deepEqual(r.identifiers.pubchem_cids, [586]);
  assert.ok(r.identifiers.chebi_ids.includes('16919'));
  assert.ok(r.alternates.some((a) => a.qid === 'Q106345487' && a.origin === 'wikidata-variant'));
  assert.ok(r.advisory_flags.includes('salt-forms-in-scope'));
  assert.deepEqual(r.forms_in_scope.find((f) => f.term === 'Creatine Monohydrate'), { term: 'Creatine Monohydrate', pubchem_cids: [80116], distinct_from_parent: true });
  assert.ok(r.source_urls.some((u) => u.includes('pubchem.ncbi.nlm.nih.gov/compound/586')));
  assert.ok(r.source_urls.some((u) => u.includes('Special:PermanentLink/500')));
  assert.match(r.rationale, /P235=CVSVTCORWBXHQV/);
});

test('match: stereo-unspecified dossier with an undefined stereocentre is ambiguous and lists the stereoisomers', async () => {
  const K_UNDEF = 'LDCYZAJDBXYCGN-UHFFFAOYSA-N';
  const r = await run(src({ slug: '5-htp', titleEn: '5-HTP (5-Hydroxytryptophan)', titleDe: '5-HTP' }), [
    pcName('5-HTP', [144]),
    pcName('5-Hydroxytryptophan', [144]),
    pcProps([prop(144, K_UNDEF, { atom: 1, definedAtom: 0 }), prop(439280, 'LDCYZAJDBXYCGN-VIFPVBQESA-N', { atom: 1, definedAtom: 1, title: 'Oxitriptan' })]),
    pcSame(144, [144, 439280]),
    wdStatement('P235', K_UNDEF, ['Q27103541']),
    wdEntities([{ qid: 'Q27103541', label: 'DL-5-hydroxytryptophan', inchikeys: [K_UNDEF] }]),
  ]);
  assert.equal(r.match_class, 'ambiguous');
  assert.ok(r.flags.includes('stereo-unspecified'));
  assert.ok(r.alternates.some((a) => a.label.includes('439280')), 'the L-form must be offered as an alternative');
  assert.equal(r.review_status, 'pending-review');
});

test('match: a named stereoisomer that resolves to a fully defined record is exact', async () => {
  const K = 'PHIQHXFUZVPYII-ZCFIWIBFSA-N';
  const r = await run(src({ slug: 'l-carnitin', titleEn: 'L-Carnitine', titleDe: 'L-Carnitin' }), [
    pcName('L-Carnitine', [10917]),
    pcProps([prop(10917, K, { atom: 1, definedAtom: 1 })]),
    wdStatement('P235', K, ['Q20735709']),
    wdEntities([{ qid: 'Q20735709', label: 'L-carnitine', inchikeys: [K] }]),
  ]);
  assert.equal(r.match_class, 'exact', r.rationale);
});

test('match: a racemate named in the dossier that resolves to a single defined isomer is a stereo mismatch', async () => {
  const K = 'XXXXXXXXXXXXXX-ZCFIWIBFSA-N';
  const r = await run(src({ slug: 'dlpa', titleEn: 'D,L-Phenylalanine' }), [
    pcName('D,L-Phenylalanine', [6140]),
    pcProps([prop(6140, K, { atom: 1, definedAtom: 1 })]),
    wdStatement('P235', K, ['Q1']),
    wdEntities([{ qid: 'Q1', label: 'phenylalanine', inchikeys: [K] }]),
  ]);
  assert.ok(r.flags.includes('stereo-mismatch'));
  assert.equal(r.match_class, 'ambiguous');
});

test('match: "Ascorbic Acid" is not mistaken for a species; the compound route runs when GBIF has no species', async () => {
  const K = 'CIWBSHSKHKDKBQ-JLAZNSOCSA-N';
  const r = await run(src({ slug: 'vitamin-c', titleEn: 'Vitamin C (Ascorbic Acid)', titleDe: 'Vitamin C', aliases: ['L-Ascorbinsäure'] }), [
    gbifMatch('Ascorbic acid', null),
    pcName('Ascorbic Acid', [54670067]),
    pcProps([prop(54670067, K, { atom: 2, definedAtom: 2, title: 'Ascorbic acid' })]),
    wdStatement('P235', K, ['Q199678']),
    wdEntities([{ qid: 'Q199678', label: 'ascorbic acid', inchikeys: [K] }]),
  ]);
  assert.equal(r.kind, 'compound');
  assert.equal(r.match_class, 'exact', r.rationale);
});

test('match: a German title that collides with an unrelated compound is not exact (label plausibility + alias conflict)', async () => {
  const K_WRONG = 'RSDQBPGKMDFRHH-MJVIGCOGSA-N';
  const r = await run(src({ slug: 'taurin', titleEn: 'Taurin', titleDe: 'Taurin', aliases: ['Taurine'] }), [
    pcName('Taurin', [211707]),
    pcName('Taurine', [1123]),
    pcProps([prop(211707, K_WRONG, { atom: 4, definedAtom: 4, title: 'Gracilin', formula: 'C15H20O3' }), prop(1123, 'XOAAWQZATWQOTB-UHFFFAOYSA-N', { title: 'Taurine' })]),
    wdStatement('P235', K_WRONG, ['Q1541127']),
    wdEntities([{ qid: 'Q1541127', label: 'gracilin', inchikeys: [K_WRONG] }]),
  ]);
  assert.notEqual(r.match_class, 'exact');
  assert.ok(r.flags.includes('alias-conflict'));
  assert.ok(r.flags.includes('label-implausible'));
});

test('match: title terms that resolve to different compounds (redox pair) are ambiguous without a candidate', async () => {
  const r = await run(src({ slug: 'coq10', titleEn: 'CoQ10 (Ubiquinol / Ubiquinone)' }), [
    pcName('Ubiquinol', [5281915]),
    pcName('Ubiquinone', [9962735]),
    pcProps([prop(5281915, 'ACTIUHUUMQJHFO-UPTCCGCDSA-N'), prop(9962735, 'QNTNKSLOFHEFPK-UPTCCGCDSA-N')]),
  ]);
  assert.equal(r.match_class, 'ambiguous');
  assert.ok(r.flags.includes('title-terms-disagree'));
  assert.equal(r.candidate, null);
  assert.equal(r.alternates.length, 2);
});

test('match: a title naming a specific salt form is never exact', async () => {
  const K = 'WWWWWWWWWWWWWW-UHFFFAOYSA-N';
  const r = await run(src({ slug: 'lithium-orotat', titleEn: 'Lithium (Orotat)', titleDe: 'Lithium (Orotat)' }), [
    pcName('Lithium', [3028194]),
    pcProps([prop(3028194, K, { title: 'Lithium' })]),
    wdStatement('P235', K, ['Q568']),
    wdEntities([{ qid: 'Q568', label: 'lithium', inchikeys: [K] }]),
  ]);
  assert.ok(r.flags.includes('title-names-specific-form'));
  assert.equal(r.match_class, 'ambiguous');
});

test('match: a species is exact through GBIF key -> Wikidata P846, and a synonym is resolved with an advisory note', async () => {
  const routes = (synonym) => [
    gbifMatch('Rhodiola rosea', synonym ? { key: 111, accepted: 2985688, name: 'Rhodiola rosea', status: 'SYNONYM', synonym: true } : { key: 2985688 }),
    wdStatement('P846', '2985688', ['Q161665']),
    wdEntities([{ qid: 'Q161665', label: 'Rhodiola rosea', gbifKeys: ['2985688'], taxonNames: ['Rhodiola rosea'] }]),
  ];
  const s = src({ slug: 'rhodiola', titleEn: 'Rhodiola Rosea (Rosenwurz)', titleDe: 'Rhodiola Rosea (Rosenwurz)', aliases: ['SHR-5'] });
  const r = await run(s, routes(false));
  assert.equal(r.kind, 'taxon');
  assert.equal(r.match_class, 'exact', r.rationale);
  assert.equal(r.identifiers.gbif_key, '2985688');
  assert.ok(r.advisory_flags.includes('extract-or-trade-name-in-aliases'));
  const syn = await run(s, routes(true));
  assert.ok(syn.advisory_flags.includes('synonym-resolved'));
});

test('match: multiple species, genus-level titles, strains and alias-only species are ambiguous', async () => {
  const multi = await run(src({ slug: 'cord', titleEn: 'Cordyceps', aliases: ['Cordyceps sinensis', 'Cordyceps militaris'] }), [
    gbifMatch('Cordyceps sinensis', { key: 1 }),
    gbifMatch('Cordyceps militaris', { key: 2 }),
    wdStatement('P846', '1', ['Q10']),
    wdStatement('P846', '2', ['Q20']),
    wdEntities([{ qid: 'Q10', label: 'Ophiocordyceps sinensis', gbifKeys: ['1'] }, { qid: 'Q20', label: 'Cordyceps militaris', gbifKeys: ['2'] }]),
  ]);
  assert.ok(multi.flags.includes('multiple-species'));
  assert.equal(multi.candidate, null);
  assert.deepEqual(multi.alternates.map((a) => a.qid).filter(Boolean).sort(), ['Q10', 'Q20']);

  const genus = await run(src({ slug: 'panax', titleEn: 'Panax', titleDe: 'Panax' }), [
    gbifMatch('Panax', { key: 2874875, rank: 'GENUS' }),
    wdStatement('P846', '2874875', ['Q1']),
    wdEntities([{ qid: 'Q1', label: 'Panax', gbifKeys: ['2874875'] }]),
  ]);
  assert.ok(genus.flags.includes('genus-level'));
  assert.equal(genus.match_class, 'ambiguous');

  const strain = await run(src({ slug: 'reu', titleEn: 'Lactobacillus reuteri 6475', titleDe: 'Lactobacillus reuteri 6475' }), [
    gbifMatch('Lactobacillus reuteri', { key: 3227340 }),
    wdStatement('P846', '3227340', ['Q597078']),
    wdEntities([{ qid: 'Q597078', label: 'Lactobacillus reuteri', gbifKeys: ['3227340'], taxonNames: ['Lactobacillus reuteri'] }]),
  ]);
  assert.ok(strain.flags.includes('strain-specific'));
  assert.equal(strain.match_class, 'ambiguous');

  const alias = await run(src({ slug: 'gin', titleEn: 'Ginseng', aliases: ['Panax ginseng'] }), [
    gbifMatch('Panax ginseng', { key: 77 }),
    wdStatement('P846', '77', ['Q182881']),
    wdEntities([{ qid: 'Q182881', label: 'Panax ginseng', gbifKeys: ['77'], taxonNames: ['Panax ginseng'] }]),
  ]);
  assert.ok(alias.flags.includes('species-from-aliases-only'));
  assert.equal(alias.match_class, 'ambiguous');
});

test('match: a microbe without a GBIF record gets a label-search proposal that can never be exact', async () => {
  const r = await run(src({ slug: 'akk', titleEn: 'Akkermansia muciniphila', titleDe: 'Akkermansia muciniphila' }), [
    gbifMatch('Akkermansia muciniphila', null),
    wdSearch('Akkermansia muciniphila', [['Q15020908', 'Akkermansia muciniphila']]),
    wdEntities([{ qid: 'Q15020908', label: 'Akkermansia muciniphila', taxonNames: ['Akkermansia muciniphila'] }]),
  ]);
  assert.equal(r.match_class, 'ambiguous');
  assert.equal(r.candidate.origin, 'label-search');
  assert.ok(r.flags.includes('no-independent-registry-confirmation'));
});

test('match: nothing found anywhere is unmatched (and complete), not an error', async () => {
  const r = await run(src({ slug: 'foo', titleEn: 'Foo Bar Baz' }), [wdSearch('Foo Bar Baz', [])]);
  assert.equal(r.match_class, 'unmatched');
  assert.equal(r.data_status, 'complete');
  assert.equal(r.review_status, 'no-candidate');
});

test('match: a source outage makes the row incomplete, never unmatched-and-complete and never exact', async () => {
  const r = await run(creatine, [[/pubchem/, { status: 500 }], ...creatineRoutes().filter(([m]) => typeof m !== 'string' || !m.includes('/compound/'))], { maxRetries: 0 });
  assert.equal(r.data_status, 'incomplete');
  assert.ok(r.errors.length > 0);
  assert.ok(r.flags.includes('source-error'));
  assert.notEqual(r.match_class, 'exact');
});

test('match: advisory (e.g. model-suggested) candidates are verified by identifier, recorded as advisory and never exact or approved', async () => {
  const K = 'ZZZZZZZZZZZZZZ-UHFFFAOYSA-N';
  const routes = [wdSearch('Foo Bar Baz', []), wdEntities([{ qid: 'Q999', label: 'foo bar', inchikeys: [K] }])];
  const r = await run(src({ slug: 'foo', titleEn: 'Foo Bar Baz' }), routes, { advisory: { foo: { qids: ['Q999', 'Q404'], source: 'model' } } });
  assert.equal(r.candidate, null, 'an advisory item is not promoted to candidate');
  assert.equal(r.match_class, 'ambiguous');
  assert.ok(r.alternates.some((a) => a.qid === 'Q999' && a.origin === 'advisory'));
  assert.ok(r.alternates.some((a) => a.qid === 'Q404' && /does not exist/.test(a.reason)));
  assert.equal(r.review_status, 'pending-review');

  const det = await run(creatine, creatineRoutes().concat([]), { advisory: { kreatin: { qids: ['Q999'] } } });
  assert.equal(det.candidate.origin, 'identifier', 'the deterministic result is not replaced by advice');
});

test('match: output is deterministic for identical inputs', async () => {
  const a = await run(creatine, creatineRoutes());
  const b = await run(creatine, creatineRoutes());
  delete a._entity;
  delete b._entity;
  assert.equal(JSON.stringify(a), JSON.stringify(b));
});

// ── Cross-row: duplicates and the reviewed registry ─────────────────────────────────────────────────────────
const row = (slug, qid, match_class = 'exact') => ({
  slug, match_class, review_status: 'pending-review', flags: [], advisory_flags: [], rationale: '', registry: null,
  candidate: qid ? { qid } : null, alternates: [], _entity: null,
});
const noRegistry = { registryOf: () => undefined, validateIdentity: () => true };

test('finalize: the same QID proposed for two dossiers downgrades both unless an explicit exception exists', () => {
  const rows = finalize([row('betain', 'Q1'), row('tmg', 'Q1'), row('other', 'Q2')], noRegistry);
  assert.deepEqual(rows.map((r) => r.match_class), ['ambiguous', 'ambiguous', 'exact']);
  assert.ok(rows[0].flags.includes('duplicate-candidate'));

  const ok = finalize([row('betain', 'Q1'), row('tmg', 'Q1')], { ...noRegistry, exceptions: { duplicate_qid_allowed: [{ qid: 'Q1', slugs: ['betain', 'tmg'], reason: 'same compound' }] } });
  assert.deepEqual(ok.map((r) => r.match_class), ['exact', 'exact']);
  assert.ok(ok[0].advisory_flags.includes('duplicate-candidate-excepted'));

  const partial = finalize([row('a', 'Q1'), row('b', 'Q1'), row('c', 'Q1')], { ...noRegistry, exceptions: { duplicate_qid_allowed: [{ qid: 'Q1', slugs: ['a', 'b'], reason: 'x' }] } });
  assert.equal(partial[0].match_class, 'ambiguous', 'an exception must cover every slug that shares the QID');
});

test('finalize: reviewed registry entries are marked verified and preserved; agreement and revision drift are reported', () => {
  const registry = { 'magnesium': { qid: 'Q660', revision: 100, evidence_url: 'https://x' }, '5-htp': { qid: 'Q238544', revision: 100, evidence_url: 'https://y' }, rhodiola: { qid: 'Q161665', revision: 100, evidence_url: 'https://z' } };
  const rows = finalize([row('magnesium', 'Q660'), row('5-htp', 'Q27103541', 'ambiguous'), row('rhodiola', null, 'unmatched'), row('other', 'Q5')], {
    registryOf: (s) => registry[s],
    validateIdentity: () => true,
    currentRevisions: new Map([['Q660', 150], ['Q238544', 100], ['Q161665', 100]]),
  });
  const by = Object.fromEntries(rows.map((r) => [r.slug, r]));
  assert.equal(by.magnesium.review_status, 'verified');
  assert.equal(by.magnesium.registry.agreement, 'agrees');
  assert.equal(by.magnesium.registry.revision_advanced, true);
  assert.equal(by['5-htp'].registry.agreement, 'differs');
  assert.match(by['5-htp'].registry.note, /registry entry takes precedence/);
  assert.equal(by['5-htp'].registry.qid, 'Q238544', 'the registry value is never replaced by a derived one');
  assert.equal(by.rhodiola.registry.agreement, 'not-derived');
  assert.equal(by.other.review_status, 'pending-review');
  assert.equal(by.other.registry, null);
  assert.deepEqual(rows.filter((r) => r.review_status === 'verified').map((r) => r.slug).sort(), ['5-htp', 'magnesium', 'rhodiola']);
});

test('match: a plausible label that is not literally a dossier name gets a reviewer advisory (still exact, still pending review)', async () => {
  const K = 'LUKBXSAWLPMMSZ-UHFFFAOYSA-N';
  const r = await run(src({ slug: 'resveratrol', titleEn: 'Resveratrol', titleDe: 'Resveratrol' }), [
    pcName('Resveratrol', [445154]),
    pcProps([prop(445154, K, { title: 'Resveratrol', formula: 'C14H12O3' })]),
    wdStatement('P235', K, ['Q407329']),
    wdEntities([{ qid: 'Q407329', label: 'trans-resveratrol', inchikeys: [K] }]),
  ]);
  assert.equal(r.match_class, 'exact', r.rationale);
  assert.ok(r.advisory_flags.includes('label-differs-from-dossier-wording'));
  assert.equal(r.review_status, 'pending-review');
  assert.equal(r.review_required, true);
  assert.deepEqual(r.mandatory_review, ['label-differs-from-dossier-wording']);
});

test('match: an element or homonuclear molecule is never exact; the scope decision is a mandatory review reason', async () => {
  const iodine = await run(src({ slug: 'jod', titleEn: 'Iodine', titleDe: 'Jod' }), [
    pcName('Iodine', [807]),
    pcProps([prop(807, 'PWKSKIMOESPYIA-UHFFFAOYSA-N', { title: 'Iodine', formula: 'I2' })]),
    wdStatement('P235', 'PWKSKIMOESPYIA-UHFFFAOYSA-N', ['Q2064483']),
    wdEntities([{ qid: 'Q2064483', label: 'diiodine', inchikeys: ['PWKSKIMOESPYIA-UHFFFAOYSA-N'] }]),
  ]);
  assert.equal(iodine.match_class, 'ambiguous');
  assert.ok(iodine.flags.includes('element-scope'));
  assert.ok(iodine.mandatory_review.includes('element-or-molecule-scope'));
  assert.equal(iodine.review_required, true);

  const mg = await run(src({ slug: 'magnesium', titleEn: 'Magnesium', titleDe: 'Magnesium' }), [
    pcName('Magnesium', [5462224]),
    pcProps([prop(5462224, 'FYYHWMGAXLPEAU-UHFFFAOYSA-N', { title: 'Magnesium', formula: 'Mg' })]),
    wdStatement('P235', 'FYYHWMGAXLPEAU-UHFFFAOYSA-N', ['Q660']),
    wdEntities([{ qid: 'Q660', label: 'magnesium', inchikeys: ['FYYHWMGAXLPEAU-UHFFFAOYSA-N'] }]),
  ]);
  assert.ok(mg.flags.includes('element-scope'));
  assert.notEqual(mg.match_class, 'exact');
});

test('match: a dossier that does not say which stereoisomer is meant is not exact, even if the registry returns a single defined isomer', async () => {
  const K = 'CIWBSHSKHKDKBQ-JLAZNSOCSA-N';
  const routes = [
    pcName('Ascorbic Acid', [54670067]),
    pcProps([prop(54670067, K, { atom: 2, definedAtom: 2, title: 'Ascorbic acid' })]),
    wdStatement('P235', K, ['Q199678']),
    wdEntities([{ qid: 'Q199678', label: 'ascorbic acid', inchikeys: [K] }]),
  ];
  const r = await run(src({ slug: 'c', titleEn: 'Ascorbic Acid', titleDe: 'Ascorbinsäure' }), routes);
  assert.equal(r.match_class, 'ambiguous');
  assert.ok(r.flags.includes('stereo-not-stated'));
  assert.ok(r.mandatory_review.includes('stereochemistry'));
  assert.match(r.rationale, /does not say which stereoisomer/);
  // The same record is exact as soon as the dossier states the stereoisomer (here via an alias).
  const stated = await run(src({ slug: 'c', titleEn: 'Ascorbic Acid', titleDe: 'Ascorbinsäure', aliases: ['L-Ascorbic acid'] }), routes);
  assert.equal(stated.match_class, 'exact', stated.rationale);
});

test('match: every pending row carries review_required and reasons; rows without a candidate do not', async () => {
  const exact = await run(creatine, creatineRoutes());
  assert.equal(exact.match_class, 'exact');
  assert.equal(exact.review_required, true, 'even an exact row is only a proposal');
  assert.ok(exact.mandatory_review.includes('salt-or-form-scope'));
  const none = await run(src({ slug: 'foo', titleEn: 'Foo Bar Baz' }), [wdSearch('Foo Bar Baz', [])]);
  assert.equal(none.review_required, false);
  assert.deepEqual(none.mandatory_review, []);
});

test('match: the label fallback also searches German labels and stays ambiguous', async () => {
  const r = await run(src({ slug: 'cholin', titleEn: 'Cholin', titleDe: 'Cholin' }), [
    [/wbsearchentities&search=Cholin&language=de/, { search: [{ id: 'Q422', label: 'Cholin', description: 'chemische Verbindung' }] }],
    wdEntities([{ qid: 'Q422', label: 'Cholin' }]),
  ]);
  assert.equal(r.match_class, 'ambiguous');
  assert.equal(r.candidate.qid, 'Q422');
  assert.equal(r.candidate.origin, 'label-search');
  assert.ok(r.flags.includes('no-independent-registry-confirmation'));
});

test('match: a GBIF species whose Wikidata item has no GBIF statement is proposed by taxon name, as a text match only', async () => {
  const r = await run(src({ slug: 'schisandra', titleEn: 'Schisandra chinensis', titleDe: 'Schisandra chinensis' }), [
    gbifMatch('Schisandra chinensis', { key: 7696841 }),
    wdSearch('Schisandra chinensis', [['Q161', 'Schisandra chinensis']]),
    wdEntities([{ qid: 'Q161', label: 'Schisandra chinensis', taxonNames: ['Schisandra chinensis'] }]),
  ]);
  assert.equal(r.match_class, 'ambiguous');
  assert.equal(r.candidate.origin, 'label-search');
  assert.ok(r.flags.includes('no-wikidata-item-with-identifier'));
  assert.equal(r.identifiers.gbif_key, '7696841');
});

test('finalize: a duplicate-QID exception applies only if its slug set EQUALS the set of slugs sharing the QID', () => {
  const ex = (slugs) => ({ exceptions: { duplicate_qid_allowed: [{ qid: 'Q1', slugs, reason: 'reviewed' }] } });
  const group = () => [row('a', 'Q1'), row('b', 'Q1')];

  const equal = finalize(group(), { ...noRegistry, ...ex(['b', 'a']) });
  assert.deepEqual(equal.map((r) => r.match_class), ['exact', 'exact'], 'order does not matter');

  const broader = finalize(group(), { ...noRegistry, ...ex(['a', 'b', 'c']) });
  assert.deepEqual(broader.map((r) => r.match_class), ['ambiguous', 'ambiguous'], 'an exception that also names other slugs is not a decision about this group');
  assert.ok(broader[0].flags.includes('duplicate-candidate'));

  const narrower = finalize([row('a', 'Q1'), row('b', 'Q1'), row('c', 'Q1')], { ...noRegistry, ...ex(['a', 'b']) });
  assert.deepEqual(narrower.map((r) => r.match_class), ['ambiguous', 'ambiguous', 'ambiguous']);

  const otherQid = finalize(group(), { ...noRegistry, exceptions: { duplicate_qid_allowed: [{ qid: 'Q2', slugs: ['a', 'b'], reason: 'x' }] } });
  assert.deepEqual(otherQid.map((r) => r.match_class), ['ambiguous', 'ambiguous']);

  const repeated = finalize(group(), { ...noRegistry, ...ex(['a', 'a', 'b']) });
  assert.deepEqual(repeated.map((r) => r.match_class), ['ambiguous', 'ambiguous'], 'a malformed exception never applies');
});

test('finalize: verified rows never require review; pending rows do', () => {
  const rows = finalize([row('magnesium', 'Q660'), row('other', 'Q5')], {
    registryOf: (s) => (s === 'magnesium' ? { qid: 'Q660', revision: 1, evidence_url: 'https://x' } : undefined),
    validateIdentity: () => true,
  });
  assert.equal(rows[0].review_required, false);
  assert.deepEqual(rows[0].mandatory_review, []);
  assert.equal(rows[1].review_required, true);
});
