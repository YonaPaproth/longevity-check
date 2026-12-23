import assert from 'node:assert/strict';
import test from 'node:test';
import { relation, run, tmpRoot, write, writeGraph } from './helpers.mjs';

const KG = 'scripts/validate-kg.ts';

test('kg: a valid graph passes without any baseline', () => {
  const root = tmpRoot();
  writeGraph(root);
  const r = run(KG, root);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /3 entities/);
});

test('kg: product entities and product relations are validated, not skipped', () => {
  const root = tmpRoot();
  writeGraph(root);
  write(root, 'data/relations/by-entity/p.json', relation('p', 'does-not-exist'));
  const r = run(KG, root);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /MISSING_RELATION_TARGET/);
});

test('kg: an unknown entity type still fails', () => {
  const root = tmpRoot();
  writeGraph(root);
  write(root, 'data/entities/ingredients/weird.json', { id: 'weird', type: 'gadget', name: 'W' });
  assert.equal(run(KG, root).code, 1);
});

test('kg: findings that are in the baseline pass, new findings fail', () => {
  const root = tmpRoot();
  writeGraph(root);
  write(root, 'data/relations/by-entity/a.json', relation('a', 'legacy-gap'));
  assert.equal(run(KG, root).code, 1, 'legacy gap fails without a baseline');

  const upd = run(KG, root, ['--baseline', 'data/validation/kg-baseline.json', '--update-baseline']);
  assert.equal(upd.code, 0, upd.out);
  const known = run(KG, root, ['--baseline', 'data/validation/kg-baseline.json']);
  assert.equal(known.code, 0, known.out);
  assert.match(known.out, /New\s+: 0 error/);

  write(root, 'data/relations/by-entity/p.json', relation('p', 'brand-new-gap'));
  const regression = run(KG, root, ['--baseline', 'data/validation/kg-baseline.json']);
  assert.equal(regression.code, 1, regression.out);
  assert.match(regression.out, /NEW FINDINGS/);
  assert.match(regression.out, /brand-new-gap/);
});

test('kg: a stale baseline fails only with --strict-baseline', () => {
  const root = tmpRoot();
  writeGraph(root);
  write(root, 'data/relations/by-entity/a.json', relation('a', 'legacy-gap'));
  run(KG, root, ['--baseline', 'data/validation/kg-baseline.json', '--update-baseline']);
  write(root, 'data/relations/by-entity/a.json', relation('a', 's')); // the gap is fixed
  assert.equal(run(KG, root, ['--baseline', 'data/validation/kg-baseline.json']).code, 0);
  const strict = run(KG, root, ['--baseline', 'data/validation/kg-baseline.json', '--strict-baseline']);
  assert.equal(strict.code, 1, strict.out);
  assert.match(strict.out, /stale/);
});

test('kg: a missing baseline file is a usage error, never a silent pass', () => {
  const root = tmpRoot();
  writeGraph(root);
  const r = run(KG, root, ['--baseline', 'data/validation/nope.json']);
  assert.equal(r.code, 2, r.out);
});

test('kg policy: a NEW warning is reported but does not block (only new errors block)', () => {
  const root = tmpRoot();
  writeGraph(root);
  const b = ['--baseline', 'data/validation/kg-baseline.json'];
  assert.equal(run(KG, root, [...b, '--update-baseline']).code, 0);
  write(root, 'data/relations/by-entity/a.json', {
    entity: 'a',
    relations: [
      { relation: 'wird_eingesetzt_fuer', target: 's', direction: 'outgoing', confidence: 0.7, source: 'expert-review' },
      { relation: 'basiert_auf_studie', target: 'studie-99999999', direction: 'outgoing', confidence: 0.7, source: 'pubmed' },
    ],
  });
  const r = run(KG, root, b);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /New\s+: 0 error\(s\), 1 warning\(s\)/);
  assert.match(r.out, /only NEW errors block CI/);
});
