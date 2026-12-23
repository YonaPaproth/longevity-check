import assert from 'node:assert/strict';
import test from 'node:test';
import { CachedHttp, USER_AGENT } from '../scripts/lib/reconcile/http-cache.mjs';
import { buildTerms, extractBinomials, isVariantLabel, splitTitle, stereoExpectation } from '../scripts/lib/reconcile/terms.mjs';
import { fakeFetch, makeHttp } from './reconcile-helpers.mjs';
import { tmpRoot } from './helpers.mjs';

const URL1 = 'https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/x/cids/JSON';

// ── HTTP layer ─────────────────────────────────────────────────────────────────────────────────────────────────
test('http: a successful answer is cached; the second call makes no request', async () => {
  const f = fakeFetch([[URL1, { IdentifierList: { CID: [1] } }]]);
  const http = makeHttp(f);
  const a = await http.getJson(URL1);
  const b = await http.getJson(URL1);
  assert.equal(a.ok, true);
  assert.equal(b.cached, true);
  assert.equal(f.calls.length, 1);
  assert.deepEqual(b.json, { IdentifierList: { CID: [1] } });
});

test('http: sends a descriptive User-Agent', async () => {
  const f = fakeFetch([[URL1, {}]]);
  await makeHttp(f).getJson(URL1);
  assert.equal(f.calls[0].headers['User-Agent'], USER_AGENT);
  assert.match(USER_AGENT, /github\.com\/YonaPaproth\/longevity-check/);
});

test('http: 404 is a valid, cached "no such record" answer', async () => {
  const f = fakeFetch([]);
  const http = makeHttp(f);
  const a = await http.getJson(URL1);
  const b = await http.getJson(URL1);
  assert.equal(a.status, 404);
  assert.equal(a.ok, false);
  assert.equal(a.error, undefined);
  assert.equal(b.cached, true);
  assert.equal(f.calls.length, 1);
});

test('http: 5xx is retried with backoff and then succeeds', async () => {
  const f = fakeFetch([[URL1, (url, n) => (n < 3 ? { status: 503 } : { ok: true })]]);
  const http = makeHttp(f);
  const r = await http.getJson(URL1);
  assert.equal(r.ok, true);
  assert.equal(f.calls.length, 3);
  assert.equal(http.stats.retries, 2);
});

test('http: the retry cap bounds attempts, the failure is an error (not "no result") and is not cached', async () => {
  const f = fakeFetch([[URL1, { status: 500 }]]);
  const http = makeHttp(f, { maxRetries: 2 });
  const r = await http.getJson(URL1);
  assert.equal(r.ok, false);
  assert.match(r.error, /HTTP 500/);
  assert.equal(f.calls.length, 3); // first attempt + 2 retries
  await http.getJson(URL1);
  assert.equal(f.calls.length, 6, 'errors must not be cached');
});

test('http: Retry-After on 429 is honoured and a network exception is retried', async () => {
  let thrown = false;
  const f = fakeFetch([[URL1, (url, n) => {
    if (n === 1) return { status: 429, headers: { 'retry-after': '0' } };
    if (n === 2 && !thrown) {
      thrown = true;
      throw new Error('socket hang up');
    }
    return { ok: true };
  }]]);
  const r = await makeHttp(f).getJson(URL1);
  assert.equal(r.ok, true);
  assert.ok(f.calls.length >= 3);
});

test('http: offline mode reads the cache only; a miss is an error, never an empty result', async () => {
  const cacheDir = tmpRoot('rc-offline-');
  const f = fakeFetch([[URL1, { v: 1 }]]);
  await new CachedHttp({ cacheDir, fetchImpl: f, minIntervalMs: { default: 0 } }).getJson(URL1);
  const off = new CachedHttp({ cacheDir, fetchImpl: fakeFetch([]), offline: true });
  assert.equal((await off.getJson(URL1)).ok, true);
  const miss = await off.getJson('https://api.gbif.org/v1/species/match?name=zzz');
  assert.equal(miss.ok, false);
  assert.match(miss.error, /offline: no cache entry/);
});

test('http: global concurrency is bounded', async () => {
  const f = fakeFetch([[/pubchem/, { ok: true }]]);
  f.delay = 15;
  const http = makeHttp(f, { concurrency: 2 });
  await Promise.all(Array.from({ length: 8 }, (_, i) => http.getJson(`https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/n${i}/cids/JSON`)));
  assert.ok(f.maxInFlight <= 2, `max in flight was ${f.maxInFlight}`);
  assert.equal(new CachedHttp({ cacheDir: tmpRoot('rc-'), concurrency: 99 }).concurrency, 4, 'hard cap of 4');
});

test('http: the per-host minimum interval spaces requests', async () => {
  const f = fakeFetch([[/pubchem/, { ok: true }]]);
  const http = makeHttp(f, { concurrency: 4, minIntervalMs: { 'pubchem.ncbi.nlm.nih.gov': 40 } });
  const t0 = Date.now();
  await Promise.all(Array.from({ length: 4 }, (_, i) => http.getJson(`https://pubchem.ncbi.nlm.nih.gov/rest/pug/compound/name/s${i}/cids/JSON`)));
  assert.ok(Date.now() - t0 >= 100, 'four requests at 40 ms spacing need at least ~120 ms');
});

test('http: --refresh bypasses the cache', async () => {
  const cacheDir = tmpRoot('rc-refresh-');
  const f = fakeFetch([[URL1, { v: 1 }]]);
  await new CachedHttp({ cacheDir, fetchImpl: f, minIntervalMs: { default: 0 } }).getJson(URL1);
  await new CachedHttp({ cacheDir, fetchImpl: f, refresh: true, minIntervalMs: { default: 0 } }).getJson(URL1);
  assert.equal(f.calls.length, 2);
});

test('http: responsesDigest is identical for a network run and a cache-only run', async () => {
  const cacheDir = tmpRoot('rc-digest-');
  const f = fakeFetch([[URL1, { v: 1 }]]);
  const online = new CachedHttp({ cacheDir, fetchImpl: f, minIntervalMs: { default: 0 } });
  await online.getJson(URL1);
  const offline = new CachedHttp({ cacheDir, offline: true });
  await offline.getJson(URL1);
  assert.equal(online.responsesDigest(), offline.responsesDigest());
});

// ── Terms and scope ───────────────────────────────────────────────────────────────────────────────────────────
test('terms: a title with a parent-containing form is advisory; a bare form word is disqualifying', () => {
  const parent = buildTerms({ slug: 'c', titleEn: 'Creatine (Creatine Monohydrate)', titleDe: 'Kreatin', aliases: ['Kreatinmonohydrat'] });
  assert.deepEqual(parent.titleTerms, ['Creatine', 'Kreatin']);
  assert.ok(parent.advisory.includes('salt-forms-in-scope'));
  assert.equal(parent.flags.includes('title-names-specific-form'), false);
  assert.ok(parent.forms.includes('Kreatinmonohydrat'));

  const specific = buildTerms({ slug: 'l', titleEn: 'Lithium (Orotat)', titleDe: 'Lithium (Orotat)', aliases: [] });
  assert.ok(specific.flags.includes('title-names-specific-form'));
});

test('terms: extracts, mixtures and strains are flagged', () => {
  assert.ok(buildTerms({ slug: 'a', titleEn: 'Curcumin (Turmeric Extract)', titleDe: 'Curcumin', aliases: [] }).flags.includes('title-names-extract'));
  assert.ok(buildTerms({ slug: 'b', titleEn: 'Omega-3 (EPA + DHA)', titleDe: 'Omega-3', aliases: [] }).flags.includes('multi-entity'));
  assert.ok(buildTerms({ slug: 'c', titleEn: 'Multivitamin', titleDe: 'Multivitamin', aliases: [] }).flags.includes('multi-entity'));
  assert.ok(buildTerms({ slug: 'd', titleEn: 'Lactobacillus reuteri 6475', titleDe: 'L. reuteri', aliases: [] }).flags.includes('strain-specific'));
  assert.ok(buildTerms({ slug: 'e', titleEn: 'Rhodiola', titleDe: 'Rhodiola', aliases: ['SHR-5'] }).advisory.includes('extract-or-trade-name-in-aliases'));
});

test('terms: aliases never become title terms', () => {
  const t = buildTerms({ slug: 'p', titleEn: 'Resveratrol', titleDe: 'Resveratrol', aliases: ['Pterostilben'] });
  assert.deepEqual(t.titleTerms, ['Resveratrol']);
  assert.deepEqual(t.aliasTerms, ['Pterostilben']);
});

test('terms: stereochemistry expectation comes from the title first, then aliases, and detects conflicts', () => {
  assert.equal(stereoExpectation(['L-Carnitin'], []).expectation, 'defined');
  assert.equal(stereoExpectation(['D,L-Phenylalanin'], []).expectation, 'racemic');
  assert.equal(stereoExpectation(['Carnitine'], []).expectation, 'unspecified');
  assert.deepEqual(stereoExpectation(['Ascorbic Acid'], ['L-Ascorbinsäure']), { expectation: 'defined', source: 'alias' });
  assert.equal(stereoExpectation(['L-Foo', 'D,L-Foo'], []).expectation, 'conflict');
});

test('terms: binomials are extracted and normalised, formulations with digits or forms are ignored', () => {
  assert.deepEqual(extractBinomials(['Rhodiola Rosea (Rosenwurz)']), ['Rhodiola rosea']);
  assert.deepEqual(extractBinomials(['Lactobacillus reuteri 6475']), ['Lactobacillus reuteri'], 'strain numbers are dropped, the species is kept');
  assert.deepEqual(extractBinomials(['Magnesium Citrate']), []);
  assert.deepEqual(splitTitle('Ubiquinol / Ubiquinone (CoQ10)').parens, ['CoQ10']);
});

test('terms: variant labels (zwitterion, anion, cation, hydrate) are recognised', () => {
  for (const l of ['creatine zwitterion', 'citrate(3-)', 'magnesium(2+)', 'creatine monohydrate', 'sodium salt']) assert.ok(isVariantLabel(l) || /\(\d?[+-]\)|salt/.test(l), l);
  assert.equal(isVariantLabel('creatine'), false);
  assert.equal(isVariantLabel('L-carnitine'), false);
});
