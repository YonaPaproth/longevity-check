// The safety cap limits the verdict of a product and never touches its score.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import matter from 'gray-matter';
import { SAFETY_CAPS, autoVerdict } from '../src/utils/scoring.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const at = (...p) => path.join(root, ...p);

test('safety cap: an EU rule or an unconfirmed EU authorisation always ends in "not recommended"', () => {
  for (const rule of ['eu-rule', 'eu-unconfirmed'])
    for (const score of [2, 6, 9.9]) assert.equal(autoVerdict(score, 9, rule), 'nicht-empfehlenswert');
});

test('safety cap: an upper level or official advice allows "acceptable" at most and never raises a verdict', () => {
  for (const rule of ['upper-level', 'official-advice']) {
    assert.equal(autoVerdict(9.9, 9, rule), 'akzeptabel');
    assert.equal(autoVerdict(6, 9, rule), 'akzeptabel');
    assert.equal(autoVerdict(4, 9, rule), 'nicht-empfehlenswert');
    assert.equal(autoVerdict(9.9, 2, rule), 'nicht-empfehlenswert');
  }
});

test('safety cap: without a rule the verdict is unchanged, and an unknown rule is an error', () => {
  assert.equal(autoVerdict(7, 9), 'empfehlenswert');
  assert.equal(autoVerdict(9.9, 5), 'akzeptabel');
  assert.throws(() => autoVerdict(9, 9, 'typo'), /Unknown safety rule/);
});

test('safety cap: source, both pages and graph entity agree for every capped product', () => {
  const page = (dir, id) => matter(readFileSync(at(dir, `${id}.mdx`), 'utf8')).data;
  let capped = 0;
  for (const f of readdirSync(at('data/sources/products')).filter((f) => f.endsWith('.yaml'))) {
    const id = f.slice(0, -5), { safetyCap } = matter(readFileSync(at('data/sources/products', f), 'utf8')).data;
    if (!existsSync(at('src/content/products', `${id}.mdx`))) continue;
    const de = page('src/content/products', id), en = page('src/content/en/products', id);
    const entity = JSON.parse(readFileSync(at('data/entities/products', `${id}.json`), 'utf8'));
    assert.deepEqual([de.safetyCap?.rule, en.safetyCap?.rule, entity.safetyRule], Array(3).fill(safetyCap?.rule), id);
    if (!safetyCap) continue;
    capped++;
    assert.ok(safetyCap.rule in SAFETY_CAPS, id);
    assert.ok(safetyCap.reason.de && safetyCap.reason.en && safetyCap.sourceUrl && safetyCap.checkedAt, id);
    assert.notEqual(de.verdict, 'empfehlenswert', id);
    assert.deepEqual([en.verdict, entity.verdict], [de.verdict, de.verdict], id);
  }
  assert.ok(capped > 0);
});

test('safety cap: NMN products stay capped until their EU authorisation is confirmed', () => {
  const all = readdirSync(at('data/sources/products')).filter((f) => f.endsWith('.yaml'))
    .map((f) => matter(readFileSync(at('data/sources/products', f), 'utf8')).data)
    .filter((p) => (p.meta.containedIngredients ?? []).some((i) => i.slug === 'nmn'));
  assert.ok(all.length >= 10);
  for (const p of all) assert.ok(p.safetyCap?.rule.startsWith('eu-'), `${p.id}: confirm the EU authorisation and at most 300 mg a day before removing the cap`);
});

test('safety cap: ashwagandha products stay capped while the BfR advises against them', () => {
  const all = readdirSync(at('data/sources/products')).filter((f) => f.endsWith('.yaml'))
    .map((f) => matter(readFileSync(at('data/sources/products', f), 'utf8')).data)
    .filter((p) => (p.meta.containedIngredients ?? []).some((i) => i.slug === 'ashwagandha'));
  assert.ok(all.length >= 5);
  for (const p of all) assert.equal(p.safetyCap?.rule, 'official-advice', `${p.id}: read the current BfR advice before removing the cap`);
});
