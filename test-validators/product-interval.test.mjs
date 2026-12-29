// Safety: Fairvital's 10,000 IU capsule is for every tenth day. No page may present it as a daily product.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import matter from 'gray-matter';
import { formatIntervalPack } from '../src/utils/pack.ts';

const read = (path) => matter(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));
const SLUG = 'fairvital-vitamin-d3-k2';

test('pack text: servings with their interval, and nothing for daily products', () => {
  assert.equal(formatIntervalPack(90, 10, 'de'), '90 Portionen/Packung, eine alle 10 Tage');
  assert.equal(formatIntervalPack(90, 10, 'en'), '90 servings/pack, one every 10 days');
  for (const daily of [undefined, 0, 1]) assert.equal(formatIntervalPack(90, daily, 'de'), null);
});

test('Fairvital source: identifiers, 90 servings and one every ten days', () => {
  const { meta } = read(`data/sources/products/${SLUG}.yaml`).data;
  assert.deepEqual(meta.identifiers, { article: '75609', pzn: '19352291', gtin: '8718309447656' });
  assert.ok(meta.vendorUrl.endsWith('-75609'));
  assert.equal(meta.servingsPerPack, 90);
  assert.equal(meta.servingIntervalDays, 10);
  assert.equal(meta.pricePerDayEur, Math.round(meta.priceEur / 90 / 10 * 100) / 100);
});

for (const [locale, dir, summary, usage, never, daily] of [
  ['de', 'src/content/products', /eine Kapsel alle zehn Tage, nicht täglich/, /1 Kapsel alle zehn Tage/, /Nicht täglich einnehmen/, /(?:Kapsel|Kapseln) (?:täglich|pro Tag|am Tag)|täglich (?:1|eine) Kapsel/i],
  ['en', 'src/content/en/products', /one capsule every ten days, not daily/, /1 capsule every ten days/, /Do not take it daily/, /capsules? (?:daily|per day|a day|every day)|daily capsule/i],
]) {
  test(`Fairvital ${locale}: every ten days, never daily, no 900-day promise, doctor before use in pregnancy`, () => {
    const { data, content } = read(`${dir}/${SLUG}.mdx`);
    assert.equal(data.servingsPerPack, 90);
    assert.equal(data.servingIntervalDays, 10);
    assert.match(data.summary, summary);
    assert.match(content, usage);
    assert.match(content, never);
    const all = JSON.stringify(data) + content;
    assert.doesNotMatch(all, daily);
    assert.doesNotMatch(all, /\b900\b/);
    assert.match(content, locale === 'de' ? /Rücksprache mit einem Arzt/ : /consult a doctor before use/);
    assert.doesNotMatch(all, /schließt diese Gruppe aus|excludes this group/);
  });
}

test('BIOGENA: label amounts, price and blood thinner warning in both languages', () => {
  const slug = 'biogena-vitamin-d3-k2-2000';
  for (const [dir, amounts, warning] of [
    ['src/content/products', ['25 µg', '75 µg', '0,8 mg', '32,5 mg'], /gerinnungshemmende Medikamente/],
    ['src/content/en/products', ['25 µg', '75 µg', '0.8 mg', '32.5 mg'], /anticoagulants/],
  ]) {
    const { data, content } = read(`${dir}/${slug}.mdx`);
    for (const amount of amounts) assert.ok(content.includes(amount), `${dir}: ${amount}`);
    assert.match(content, warning);
    assert.equal(data.priceEur, 50.9);
    assert.equal(data.pricePerDayEur, Math.round(50.9 / 120 * 100) / 100);
    assert.equal(data.servingIntervalDays, undefined);
  }
});

for (const [locale, dir, usage, never, daily] of [
  ['de', 'src/content/products', /1 Tablette alle zwei Tage/, /Nicht täglich einnehmen/, /(?:Kapseln?|Tabletten?) (?:täglich|pro Tag|am Tag)/i],
  ['en', 'src/content/en/products', /1 tablet every two days/, /Do not take it daily/, /(?:capsules?|tablets?) (?:daily|per day|a day|every day)/i],
]) {
  test(`Sunday Natural D3+K2 2000 ${locale}: label form, pack and one tablet every two days`, () => {
    const { data, content } = read(`${dir}/sunday-natural-d3-k2-2000.mdx`);
    assert.equal(data.form, 'tablet');
    assert.equal(data.servingsPerPack, 180);
    assert.equal(data.servingIntervalDays, 2);
    assert.equal(data.pricePerDayEur, Math.round(data.priceEur / 180 / 2 * 100) / 100);
    assert.match(content, usage);
    assert.match(content, never);
    const all = JSON.stringify(data) + content;
    assert.doesNotMatch(all, daily);
    assert.doesNotMatch(all, /Flechten|lichen|Kapsel|capsule/i);
  });
}
