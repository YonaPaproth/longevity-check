import test from 'node:test';
import assert from 'node:assert/strict';
import { associations, priceFreshness, resolveStudies } from '../src/lib/evidence.ts';

test('absent studies, legacy IDs, registry enrichment and inline-only citations', () => {
  const registry = new Map([['pmid-12', {
    year: '2020', title: '', authors: ' et al.', n: 42, study_type: 'RCT', internal: 'private',
  }]]);
  assert.deepEqual(resolveStudies(registry), []);
  assert.deepEqual(resolveStudies(registry, null, null), []);
  const [merged, inline, missing] = resolveStudies(registry, ['studie-12', 'pmid-12', 'unknown'], [
    { pmid: '12', title: 'Title', authors: 'Author', finding: 'Finding', coi: 'industry', effect_size: 'Effect' },
    { title: 'Report' },
  ]);
  assert.deepEqual(merged, {
    id: 'pmid-12', provenance: 'registry', pmid: '12', year: 2020, title: 'Title',
    authors: 'Author', finding: 'Finding', studyType: 'RCT', evidenceQuality: null,
    n: 42, coi: 'industry', effectSize: 'Effect', url: null, limitations: null,
  });
  assert.equal(inline.id, null);
  assert.equal(inline.provenance, 'inline');
  assert.equal(missing.provenance, 'unresolved');
  assert.equal(missing.id, 'unknown');
  assert.equal(missing.n, null);
  assert.equal(resolveStudies(registry, ['studie-12'])[0].n, 42);
});

test('unknown ingredient slugs remain visible without inventing links', () => {
  assert.deepEqual(associations(new Set(['a']), 'a', ['b', 'a']), [
    { slug: 'a', resolved: true }, { slug: 'b', resolved: false },
  ]);
});

test('price checks at the cutoff, stale, absent and future', () => {
  const today = new Date('2026-04-01');
  assert.equal(priceFreshness(new Date('2026-01-01'), today), 'current');
  assert.equal(priceFreshness(new Date('2025-12-31'), today), 'stale');
  assert.equal(priceFreshness(undefined, today), 'unknown');
  assert.equal(priceFreshness(new Date('2026-04-02'), today), 'unknown');
});
