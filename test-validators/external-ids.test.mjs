import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import matter from 'gray-matter';
import { ingredientIdentity } from '../src/lib/external-ids.ts';
import { repo } from './helpers.mjs';

const read = file => readFileSync(join(repo, file), 'utf8');
const source = slug => matter(read(`data/sources/ingredients/${slug}.yaml`)).data.meta;
const identity = slug => ({ slug, external_ids: source(slug).external_ids });

test('legacy dossiers omit IDs and every reviewed mapping is identical in DE, EN and KG', () => {
  assert.ok(ingredientIdentity.safeParse({ slug: 'legacy' }).success);
  for (const file of readdirSync(join(repo, 'data/sources/ingredients')).filter(f => f.endsWith('.yaml'))) {
    const slug = file.slice(0, -5);
    const expected = identity(slug);
    ingredientIdentity.parse(expected);
    for (const dir of ['ingredients', 'en/ingredients']) {
      const data = matter(read(`src/content/${dir}/${slug}.mdx`)).data;
      assert.deepEqual(ingredientIdentity.parse(data).external_ids, expected.external_ids, dir + '/' + slug);
    }
    const entity = JSON.parse(read(`data/entities/ingredients/${slug}.json`));
    assert.deepEqual(entity.external_ids, expected.external_ids, slug);
  }
});

test('reject form, species, alias and unreviewed slug substitutions', () => {
  for (const [slug, qid] of [
    ['magnesium', 'Q214769'], // oxide
    ['magnesium', 'Q19597808'], // bisglycinate
    ['magnesium', 'Q45044'], // 1:1 citrate
  ]) {
    const input = structuredClone(identity(slug));
    input.external_ids.wikidata.qid = qid;
    assert.equal(ingredientIdentity.safeParse(input).success, false);
  }
  for (const [slug, donor] of [
    ['ashwagandha', 'rhodiola'],
    ['griffonia-simplicifolia', '5-htp'],
    ['magnesium-oxide', 'magnesium'],
    ['d-5-htp', '5-htp'],
  ]) {
    assert.equal(ingredientIdentity.safeParse({ ...identity(donor), slug }).success, false);
  }
});

test('require a reviewed, unambiguous QID with pinned provenance and a real review date', () => {
  const valid = identity('5-htp');
  assert.equal(valid.external_ids.wikidata.qid, 'Q238544');
  assert.equal(identity('magnesium').external_ids.wikidata.qid, 'Q660');
  assert.equal(identity('rhodiola').external_ids.wikidata.qid, 'Q161665');
  for (const patch of [
    ...['Q0', 'Q01', 'q238544', 'Q238544 ', 'Q238544/Q660', 'Q660'].map(qid => ({ qid })),
    { reviewed_at: '2026-02-29' }, { reviewed_at: '9999-12-31' }, { reviewed_at: undefined },
    { evidence_url: 'https://example.org/' }, { revision: 1 }, { status: 'candidate' },
    { sameAs: 'https://www.wikidata.org/entity/Q660' },
  ]) {
    const input = structuredClone(valid);
    Object.assign(input.external_ids.wikidata, patch);
    assert.equal(ingredientIdentity.safeParse(input).success, false, JSON.stringify(patch));
  }
  for (const external_ids of [null, {}, { wikidata: ['Q660'] }, { ...valid.external_ids, sameAs: 'Q660' }]) {
    assert.equal(ingredientIdentity.safeParse({ ...valid, external_ids }).success, false);
  }
  assert.equal(ingredientIdentity.safeParse({ ...valid, sameAs: 'Q660' }).success, false);
});
