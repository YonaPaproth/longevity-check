import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { repo } from './helpers.mjs';

test('l-tyrosin: formal contraindication names phenelzine, the MAO inhibitor class is a warning', () => {
  const { relations } = JSON.parse(readFileSync(path.join(repo, 'data/relations/by-entity/l-tyrosin.json'), 'utf8'));
  const find = (target) => relations.filter((r) => r.target === target);
  assert.deepEqual(find('kontra-phenelzin').map((r) => r.relation), ['kontraindiziert_bei']);
  assert.match(find('kontra-phenelzin')[0].source, /labeling\.pfizer\.com/);
  assert.deepEqual(find('kontra-mao-hemmer').map((r) => r.relation), ['hat_interaktion_mit']);
});
