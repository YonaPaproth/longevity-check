import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import matter from 'gray-matter';
import { formatDose, formatLabelledDose } from '../src/utils/dose.ts';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');
const data = (path) => matter(read(path)).data;

test('amounts below 1 mg are shown in micrograms, larger ones in mg', () => {
  assert.equal(formatDose(0.025, 'en'), '25 µg');
  assert.equal(formatDose(0.125, 'de'), '125 µg');
  assert.equal(formatDose(0.0625, 'de'), '62,5 µg');
  assert.equal(formatDose(0.0625, 'en'), '62.5 µg');
  assert.equal(formatDose(1, 'en'), '1 mg');
  assert.equal(formatDose(3.5, 'de'), '3,5 mg');
  assert.equal(formatDose(3.5, 'en'), '3.5 mg');
  assert.equal(formatDose(1000, 'de'), '1000 mg');
});

test('a missing, zero or negative dose prints nothing, with or without a substance name', () => {
  for (const missing of [0, undefined, null, -1, NaN]) {
    assert.equal(formatDose(missing), null);
    assert.equal(formatLabelledDose(missing, 'en', 'vitamin-d3-k2'), null);
  }
});

// The amount each record states in its own text or title, as mg and as shown on the page.
const CORRECTED = [
  // product, main ingredient, doseMg, IU of vitamin D3 (or null), German text, English text
  ['biogena-vitamin-d3-k2-2000', 'vitamin-d3-k2', 0.025, 1000, '25 µg Vitamin D3', '25 µg vitamin D3'],
  ['sunday-natural-d3-k2-2000', 'vitamin-d3-k2', 0.05, 2000, '50 µg Vitamin D3', '50 µg vitamin D3'],
  ['fairvital-vitamin-d3-k2', 'vitamin-d3-k2', 0.25, 10000, '250 µg Vitamin D3', '250 µg vitamin D3'],
  ['sports-research-d3-k2-5000', 'vitamin-d3-k2', 0.125, 5000, '125 µg Vitamin D3', '125 µg vitamin D3'],
  ['igennus-vitamin-d3-k2', 'vitamin-d3-k2', 0.1, 4000, '100 µg Vitamin D3', '100 µg vitamin D3'],
  ['now-foods-kelp-325', 'jod', 0.325, null, '325 µg Jod', '325 µg iodine'],
  ['pure-encapsulations-iodine-225', 'jod', 0.225, null, '225 µg Jod', '225 µg iodine'],
  ['thorne-iodine-selenium', 'jod', 0.225, null, '225 µg Jod', '225 µg iodine'],
  ['now-foods-folate-800', 'folsaeure', 0.8, null, '800 µg Folat-Äquivalente (DFE)', '800 µg folate equivalents (DFE)'],
];

for (const [slug, ingredient, mg, iu, de, en] of CORRECTED) {
  test(`${slug}: exact dose, unit and substance in source and both pages`, () => {
    const source = data(`data/sources/products/${slug}.yaml`);
    assert.equal(source.meta.ingredient, ingredient);
    assert.equal(source.meta.doseMg, mg);
    if (iu) {
      assert.equal(Math.round(mg * 40000), iu, '1 µg vitamin D3 = 40 IU');
      const stated = [...JSON.stringify([source.meta.title, source.locales]).matchAll(/(\d[\d.,]*) ?(?:I\.E\.|I\.U\.|IE|IU)/g)].map((m) => Number(m[1].replace(/[.,]/g, '')));
      assert.ok(stated.includes(iu), `the record does not state ${iu} IU`);
    } else {
      assert.match(JSON.stringify([source.meta.title, source.locales]), new RegExp(`${Math.round(mg * 1000)} ?mcg`));
    }
    for (const [dir, locale, text] of [['src/content/products', 'de', de], ['src/content/en/products', 'en', en]]) {
      const page = data(`${dir}/${slug}.mdx`);
      assert.equal(page.doseMg, mg, dir);
      assert.equal(formatLabelledDose(page.doseMg, locale, page.ingredient, page.slug), text);
    }
  });
}

test('the D3+K2 dossier names vitamin D3 as the amount', () => {
  for (const [path, locale, text] of [
    ['src/content/ingredients/vitamin-d3-k2.mdx', 'de', '25 µg Vitamin D3'],
    ['src/content/en/ingredients/vitamin-d3-k2.mdx', 'en', '25 µg vitamin D3'],
  ]) {
    const page = data(path);
    assert.equal(page.typical_dose_mg, 0.025);
    assert.equal(formatLabelledDose(page.typical_dose_mg, locale, page.slug), text);
  }
  assert.equal(data('data/sources/ingredients/vitamin-d3-k2.yaml').meta.typical_dose_mg, 0.025);
  assert.equal(JSON.parse(read('data/entities/ingredients/vitamin-d3-k2.json')).typical_dose_mg, 0.025);
});

test('a substance with one obvious amount gets no extra name', () => {
  assert.equal(formatLabelledDose(300, 'en', 'nmn', 'some-nmn'), '300 mg');
});

test('no vitamin D, D3+K2 or iodine amount exceeds 1 mg anywhere', () => {
  let seen = 0;
  for (const dir of ['ingredients', 'products']) {
    for (const file of readdirSync(new URL(`data/sources/${dir}/`, root))) {
      const { id, meta } = data(`data/sources/${dir}/${file}`);
      if (!['vitamin-d3', 'vitamin-d3-k2', 'jod'].includes(meta.ingredient ?? id)) continue;
      const dose = meta.doseMg ?? meta.typical_dose_mg;
      if (dose === undefined) continue;
      seen++;
      assert.ok(dose <= 1, `${file}: ${dose} mg`);
    }
  }
  assert.ok(seen >= 15, `only ${seen} files checked`);
});
