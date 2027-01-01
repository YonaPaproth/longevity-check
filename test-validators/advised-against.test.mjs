import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const relations = (id) => JSON.parse(readFileSync(new URL(`../data/relations/by-entity/${id}.json`, import.meta.url), 'utf8')).relations;

test('ashwagandha: advice against use is not stored as a formal contraindication', () => {
  const expected = {
    'kontra-schwangerschaft': 'abgeraten_bei',
    'kontra-lebererkrankung': 'abgeraten_bei',
    'kontra-schilddruesenerkrankung': 'abgeraten_bei',
    'kontra-organtransplantation': 'hat_interaktion_mit',
  };
  for (const [target, relation] of Object.entries(expected)) {
    assert.deepEqual(relations('ashwagandha').filter((r) => r.target === target).map((r) => r.relation), [relation], target);
    assert.deepEqual(relations(target).filter((r) => r.target === 'ashwagandha').map((r) => r.relation), [relation], `${target} (incoming)`);
  }
});

test('abgeraten_bei always names the body that advises against use', () => {
  const { relations: all } = JSON.parse(readFileSync(new URL('../data/relations/by-type/abgeraten_bei.json', import.meta.url), 'utf8'));
  assert.ok(all.length >= 3);
  for (const r of all) assert.match(r.note ?? '', /BfR|NCCIH|EFSA|EMA/, `${r.subject} -> ${r.target}`);
});
