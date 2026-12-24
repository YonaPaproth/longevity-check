// Offline tests for citation metadata verification (PubMed + Europe PMC with scripted responses), normalisation and the
// claim-review schema rules.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { checkExternal, checkProseAgainstPubmed } from '../scripts/lib/citation-audit/check.mjs';
import { EuropePmc, PubMed } from '../scripts/lib/citation-audit/external.mjs';
import { emptyClaim, validateReview } from '../scripts/lib/citation-audit/claim-review.mjs';
import { firstAuthorKey, normTitle, proseCitations, termHits } from '../scripts/lib/citation-audit/normalize.mjs';
import { fakeFetch, makeHttp } from './reconcile-helpers.mjs';
import { repo, tmpRoot, write } from './helpers.mjs';

// ── normalisation ──────────────────────────────────────────────────────────────────────────────────────────────
test('normalize: titles compare equal across case, punctuation, markup and trailing period', () => {
  assert.equal(normTitle('Effects of X on Y.'), normTitle('effects of x on y'));
  assert.equal(normTitle('A <i>trial</i> of Z'), normTitle('a trial of z'));
  assert.notEqual(normTitle('A trial of Z'), normTitle('A trial of Y'));
});

test('normalize: first-author keys survive initials, particles, "et al." and a trailing period (regression: "Birdsall TC.")', () => {
  assert.equal(firstAuthorKey('Birdsall TC'), 'birdsall');
  assert.equal(firstAuthorKey('Birdsall TC.'), 'birdsall');
  assert.equal(firstAuthorKey('Turner et al.'), 'turner');
  assert.equal(firstAuthorKey('van Tienhoven-Wind LJ et al.'), 'vantienhovenwind');
  assert.equal(firstAuthorKey('Kasper S & Dienel A'), 'kasper');
  assert.equal(firstAuthorKey('et al.'), '');
  assert.equal(firstAuthorKey(''), '');
});

test('normalize: prose citations are extracted with attribution; bare PMIDs without', () => {
  const c = proseCitations('- **Olsson et al. 2009 (PMID: 19016404)**: RCT. Kasper & Dienel 2017 (PMID: 28219059) found. Also see PMID 12345678.');
  assert.deepEqual(c, [
    { pmid: '12345678', attribution: null },
    { pmid: '19016404', attribution: { names: 'Olsson', year: 2009 } },
    { pmid: '28219059', attribution: { names: 'Kasper & Dienel', year: 2017 } },
  ]);
  assert.deepEqual(proseCitations('no citations here'), []);
});

test('normalize: term hits are signals (substring, case-insensitive), nothing more', () => {
  assert.deepEqual(termHits('Antidepressant effects', ['depress', 'sleep']), ['depress']);
  assert.deepEqual(termHits('', ['x']), []);
});

// ── PubMed / Europe PMC metadata verification ────────────────────────────────────────────────────────────────────────
const pmRoute = (pmid, o = {}) => [`esummary.fcgi?db=pubmed&id=${pmid}`, { result: { uids: [pmid], [pmid]: { uid: pmid, title: o.title ?? 'A trial of demo in volunteers.', authors: (o.authors ?? ['Muster A', 'Other B']).map((name) => ({ name, authtype: 'Author' })), fulljournalname: 'J Demo', pubdate: o.pubdate ?? '2010 May', epubdate: '', pubtype: o.pubtype ?? ['Journal Article', 'Randomized Controlled Trial'], articleids: [] } } }];
const epRoute = (pmid, o = {}) => ['europepmc/webservices/rest/search', { resultList: { result: o.missing ? [] : [{ id: pmid, pmid, title: o.title ?? 'A trial of demo in volunteers.', authorString: o.authorString ?? 'Muster A, Other B.', pubYear: o.year ?? '2010', firstPublicationDate: `${o.year ?? '2010'}-05-01`, abstractText: 'Abstract text about depression.', pubTypeList: { pubType: o.pubTypes ?? ['Journal Article', 'Randomized Controlled Trial'] }, meshHeadingList: { meshHeading: [{ descriptorName: 'Depression' }] } }] } }];
const REG = { title: 'A trial of demo in volunteers.', authors: 'Muster et al.', year: 2010, study_type: 'RCT' };

async function verify(pmid, reg, routes) {
  const http = makeHttp(fakeFetch(routes));
  const pm = await new PubMed(http).summary(pmid);
  const ep = await new EuropePmc(http).core(pmid);
  return checkExternal(pmid, reg, pm, ep);
}

test('external: matching registry metadata is verified by both sources, with no findings', async () => {
  const r = await verify('1', REG, [pmRoute('1'), epRoute('1')]);
  assert.equal(r.meta.status, 'verified');
  assert.deepEqual(r.findings, []);
  assert.deepEqual(r.meta.checks, { title: 'match', authors: 'match', year: 'match', study_type: 'consistent', retraction: 'none', cross_source: 'agree' });
});

test('external: title, first author and year mismatches are reported separately and make the status "mismatch"', async () => {
  const r = await verify('1', { ...REG, title: 'A paraphrased title', authors: 'Darbinyan V et al.', year: 2007 }, [pmRoute('1'), epRoute('1')]);
  assert.equal(r.meta.status, 'mismatch');
  assert.deepEqual(r.findings.map((f) => f.code).sort(), ['registry-authors-differ-from-pubmed', 'registry-title-differs-from-pubmed', 'registry-year-differs-from-pubmed']);
});

test('external: a retraction flag from either source is an error', async () => {
  const pm = await verify('1', REG, [pmRoute('1', { pubtype: ['Journal Article', 'Retracted Publication'] }), epRoute('1')]);
  assert.ok(pm.findings.some((f) => f.code === 'retracted-publication'));
  assert.equal(pm.meta.status, 'mismatch');
  const ep = await verify('1', REG, [pmRoute('1'), epRoute('1', { pubTypes: ['Journal Article', 'Retraction of Publication'] })]);
  assert.ok(ep.findings.some((f) => f.code === 'retracted-publication'));
});

test('external: "not found" is an error finding; an outage is only a warning and the study stays unverifiable (never verified)', async () => {
  const nf = await verify('1', REG, [['esummary.fcgi?db=pubmed&id=1', { result: { uids: [], 1: { uid: '1', error: 'cannot get document summary' } } }], epRoute('1', { missing: true })]);
  assert.ok(nf.findings.some((f) => f.code === 'pubmed-record-not-found' && f.severity === 'error'));
  const down = await verify('1', REG, [[/esummary/, { status: 503 }], [/europepmc/, { status: 503 }]]);
  assert.ok(down.findings.every((f) => f.severity === 'warning'));
  assert.equal(down.meta.status, 'unverifiable');
});

test('external: registry study_type is compared with publication types (warning, not a metadata mismatch)', async () => {
  const rct = await verify('1', { ...REG, study_type: 'RCT' }, [pmRoute('1', { pubtype: ['Journal Article', 'Controlled Clinical Trial'] }), epRoute('1', { pubTypes: ['Journal Article'] })]);
  assert.ok(rct.findings.some((f) => f.code === 'registry-study-type-differs-from-pubmed' && f.severity === 'warning'));
  assert.equal(rct.meta.status, 'verified');
  const other = await verify('1', { ...REG, study_type: 'Comparative Study' }, [pmRoute('1'), epRoute('1')]);
  assert.ok(other.findings.some((f) => f.code === 'registry-study-type-differs-from-pubmed'));
});

test('external: a single-author record with a trailing period does not make the sources "disagree"', async () => {
  const r = await verify('1', { ...REG, authors: 'Birdsall TC' }, [pmRoute('1', { authors: ['Birdsall TC'] }), epRoute('1', { authorString: 'Birdsall TC.' })]);
  assert.equal(r.meta.checks.cross_source, 'agree');
  assert.deepEqual(r.findings, []);
});

test('external: PubMed and Europe PMC disagreement is flagged as a warning', async () => {
  const r = await verify('1', REG, [pmRoute('1'), epRoute('1', { title: 'A completely different title' })]);
  assert.ok(r.findings.some((f) => f.code === 'sources-disagree'));
});

test('external: prose attributions are checked against PubMed even when the PMID is not in the registry', async () => {
  const http = makeHttp(fakeFetch([pmRoute('17990197', { title: 'Lobotomy at a state mental hospital.', authors: ['Ogren K'], pubdate: '2007' })]));
  const pm = await new PubMed(http).summary('17990197');
  const L = { yaml: { prose: { de: [], en: [{ pmid: '17990197', attribution: { names: 'Darbinyan', year: 2007 } }] } }, mdx: { de: { prose: [] }, en: { prose: [] } } };
  const f = checkProseAgainstPubmed(L, '17990197', pm);
  assert.deepEqual(f.map((x) => x.code), ['prose-attribution-differs-from-pubmed']);
  L.yaml.prose.en[0].attribution = { names: 'Ogren', year: 2007 };
  assert.deepEqual(checkProseAgainstPubmed(L, '17990197', pm), []);
});

// ── claim-review schema rules ────────────────────────────────────────────────────────────────────────────────────────
const AI = { type: 'ai-assisted', name: 'tool' };
const HUMAN = { type: 'human', name: 'A. Reviewer' };
const skeleton = () => emptyClaim({ id: 'demo:ks:1', location: { layer: 'yaml', path: 'key_studies[0]', locale: 'both' }, statement: { en: 'Finding' }, targets: ['depression'], citations: [{ pmid: '1', role: 'primary' }], metadata: { status: 'verified', method: 'tool', checked_against: ['pubmed', 'europepmc'], issues: [] } });
const file = (claim, generated_by = 'manual') => ({ schema_version: 1, dossier: 'demo', provenance: { generated_by }, claims: [claim] });
const favourable = (c) => {
  c.dimensions.relevance = { status: 'relevant', rationale: 'on topic', assessed_by: HUMAN };
  c.dimensions.finding_accuracy = { status: 'accurate', rationale: 'matches', assessed_by: HUMAN, source_passage: { pmid: '1', location: 'abstract', text: 'quote' } };
  c.dimensions.evidence_limitations = { status: 'documented', items: [{ kind: 'design', text: 'small RCT' }], assessed_by: HUMAN };
  return c;
};

test('schema: a fresh skeleton is valid and every judged dimension and the approval start as "unreviewed"', () => {
  const c = skeleton();
  assert.deepEqual(validateReview(file(c, 'tool')), []);
  assert.equal(c.dimensions.human_approval.status, 'unreviewed');
  assert.equal(c.dimensions.relevance.status, 'unreviewed');
  assert.equal(c.dimensions.finding_accuracy.status, 'unreviewed');
});

test('schema: a tool-generated file can never contain judged dimensions or an approval', () => {
  const c = favourable(skeleton());
  assert.ok(validateReview(file(c, 'tool')).some((e) => /tool-generated file cannot contain judged dimensions/.test(e)));
  c.dimensions.human_approval = { status: 'approved', reviewer: HUMAN, reviewed_at: '2026-01-01' };
  assert.ok(validateReview(file(c, 'tool')).some((e) => /can only contain "unreviewed" approvals/.test(e)));
});

test('schema: approval needs a named human, a date in the past, and favourable verified dimensions', () => {
  const ok = favourable(skeleton());
  ok.dimensions.human_approval = { status: 'approved', reviewer: HUMAN, reviewed_at: '2026-01-01' };
  assert.deepEqual(validateReview(file(ok)), []);

  const noReviewer = favourable(skeleton());
  noReviewer.dimensions.human_approval = { status: 'approved', reviewed_at: '2026-01-01' };
  assert.ok(validateReview(file(noReviewer)).some((e) => /needs a named human reviewer/.test(e)));

  const aiReviewer = favourable(skeleton());
  aiReviewer.dimensions.human_approval = { status: 'approved', reviewer: AI, reviewed_at: '2026-01-01' };
  assert.ok(validateReview(file(aiReviewer)).length > 0, 'an AI-assisted reviewer is rejected by the schema');

  const future = favourable(skeleton());
  future.dimensions.human_approval = { status: 'approved', reviewer: HUMAN, reviewed_at: '2999-01-01' };
  assert.ok(validateReview(file(future), { today: '2026-12-23' }).some((e) => /in the future/.test(e)));

  const bad = favourable(skeleton());
  bad.dimensions.human_approval = { status: 'approved', reviewer: HUMAN, reviewed_at: '2026-01-01' };
  bad.dimensions.metadata.status = 'mismatch';
  bad.dimensions.relevance.status = 'not-relevant';
  bad.dimensions.finding_accuracy.status = 'inaccurate';
  bad.dimensions.evidence_limitations = { status: 'incomplete', items: [], assessed_by: HUMAN };
  const errors = validateReview(file(bad));
  for (const re of [/metadata "verified"/, /relevance relevant/, /finding_accuracy accurate/, /evidence_limitations documented/]) assert.ok(errors.some((e) => re.test(e)), String(re));
});

test('schema: an open proposed change blocks approval; judged dimensions need assessor, rationale and a source passage', () => {
  const c = favourable(skeleton());
  c.dimensions.human_approval = { status: 'approved', reviewer: HUMAN, reviewed_at: '2026-01-01' };
  c.proposed_change = { kind: 'edit-statement', status: 'proposal', summary: 's', rationale: 'r', before: {}, after: {} };
  assert.ok(validateReview(file(c)).some((e) => /proposed_change is still open/.test(e)));

  const j = skeleton();
  j.dimensions.relevance = { status: 'relevant' };
  j.dimensions.finding_accuracy = { status: 'inaccurate', assessed_by: AI, rationale: 'x' };
  const errors = validateReview(file(j));
  assert.ok(errors.some((e) => /relevance is judged but has no assessed_by/.test(e)));
  assert.ok(errors.some((e) => /relevance is judged but has no rationale/.test(e)));
  assert.ok(errors.some((e) => /needs a source_passage/.test(e)));
});

test('schema: duplicate claim ids and duplicate citations are rejected; unknown fields are structural errors', () => {
  const a = skeleton();
  const dup = { ...file(a), claims: [a, skeleton()] };
  assert.ok(validateReview(dup).some((e) => /duplicate claim id/.test(e)));
  const twice = skeleton();
  twice.citations = [{ pmid: '1', role: 'primary' }, { pmid: '1', role: 'supporting' }];
  assert.ok(validateReview(file(twice)).some((e) => /cited twice/.test(e)));
  const broken = skeleton();
  broken.id = 'Not A Valid Id';
  assert.ok(validateReview(file(broken)).length > 0);
});

test('schema: the committed JSON Schema is in sync, and the validator CLI fails on an invalid review and passes a valid one', () => {
  const cli = (args) => spawnSync(process.execPath, ['--import', 'tsx', path.join(repo, 'scripts/validate-claim-reviews.mjs'), ...args], { cwd: repo, encoding: 'utf8' });
  assert.equal(cli(['--check-schema']).status, 0);

  const root = tmpRoot('claims-');
  const matter = createRequire(import.meta.url)('gray-matter');
  const doc = (d) => `---\n${matter.stringify('', d).replace(/^---\n/, '').replace(/\n---\n?$/, '\n')}---\n`;
  write(root, 'ok.claims.yaml', doc(file(skeleton(), 'tool')));
  const bad = favourable(skeleton());
  bad.dimensions.human_approval = { status: 'approved', reviewed_at: '2026-01-01' };
  write(root, 'bad.claims.yaml', doc(file(bad)));
  assert.equal(cli([path.join(root, 'ok.claims.yaml')]).status, 0);
  const r = cli([path.join(root, 'bad.claims.yaml')]);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /needs a named human reviewer/);
  assert.equal(cli(['--force']).status, 2);
});

test('gate: dossiers that have completed an approved audit batch stay free of layer errors (list is empty until a batch is approved)', async () => {
  const list = JSON.parse(fs.readFileSync(path.join(repo, 'data/audit/audited-slugs.json'), 'utf8'));
  assert.equal(list.version, 1);
  assert.ok(Array.isArray(list.slugs));
  for (const slug of list.slugs) {
    const out = path.join(tmpRoot('gate-'), 'o');
    const r = spawnSync(process.execPath, ['--import', 'tsx', path.join(repo, 'scripts/audit-citations.mjs'), '--no-external', '--slugs', slug, '--out', out], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, `${slug}: citation layers are inconsistent again\n${r.stdout}${r.stderr}`);
  }
});
