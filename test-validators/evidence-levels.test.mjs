import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repo } from './helpers.mjs';
import { EVIDENCE_BASES, EVIDENCE_LEVELS, evidenceGap, evidenceLabel } from '../src/lib/evidence-levels.ts';

const read = (file) => readFileSync(path.join(repo, file), 'utf8');

test('evidence levels: schemas and public docs repeat the shared definitions', () => {
  for (const [level, { en }] of Object.entries(EVIDENCE_LEVELS)) {
    assert.ok(read('data/schema/ingredient-source.schema.yaml').includes(`      ${level} = ${en.definition}\n`), `source schema, level ${level}`);
    assert.ok(read('data/schema/entity.schema.json').includes(`${level}=${en.definition}`), `entity schema, level ${level}`);
    assert.ok(read('data/sources/schema.md').includes(`${level} = ${en.definition}`), `schema.md, level ${level}`);
    assert.ok(read('public/llms-full.txt').includes(`| ${level} | ${en.definition} |`), `llms-full.txt, level ${level}`);
  }
});

test('evidence levels: level 3 does not claim that human trials are absent', () => {
  assert.match(EVIDENCE_LEVELS['3'].en.definition, /small RCTs/);
  assert.match(EVIDENCE_LEVELS['3'].de.definition, /kleine RCTs/);
  assert.doesNotMatch(evidenceGap('3', 'en'), /absent/);
  assert.doesNotMatch(evidenceGap('3', 'de'), /fehlen/);
});

test('evidence levels: a class or scope replaces or limits the level text', () => {
  const basis = 'essential-nutrient';
  for (const file of ['data/schema/ingredient-source.schema.yaml', 'data/schema/entity.schema.json', 'data/sources/schema.md', 'public/llms-full.txt'])
    assert.ok(read(file).includes(EVIDENCE_BASES[basis].en.definition), file);
  assert.equal(evidenceLabel('1', 'en', { basis }), 'Essential Nutrient');
  assert.doesNotMatch(evidenceGap('1', 'en', { basis }), /RCT|Long-term/);
  assert.equal(evidenceLabel('3', 'en', { scope: 'oral use' }), 'Limited Evidence (oral use)');
  assert.match(evidenceGap('3', 'en', { scope: 'oral use' }), /^Only this is rated here: oral use\. For this there are only/);
  assert.equal(evidenceLabel('essential-nutrient', 'de'), 'Essenzieller Nährstoff');
});
