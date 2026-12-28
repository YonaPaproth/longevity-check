import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { entityDate } from '../data/scripts/lib/entity-date.ts';
import { buildFullGraph } from '../src/lib/graph/builders.ts';
import { enrichRelation } from '../src/lib/relation-provenance.ts';
import { STUDY_TIERS, studyTier, tierRank } from '../src/lib/study-types.ts';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('study types: reviews, meta-analyses, RCTs and other trials stay apart', () => {
  assert.equal(studyTier('Meta-Analysis'), 'meta_analysis');
  assert.equal(studyTier('Meta-analysis'), 'meta_analysis');
  assert.equal(studyTier('Systematic Review'), 'systematic_review');
  assert.equal(studyTier('Umbrella Review'), 'systematic_review');
  assert.equal(studyTier('RCT'), 'human_rct');
  for (const type of ['Clinical Trial', 'Controlled Clinical Trial', 'Uncontrolled Trial', 'Multicenter Study']) {
    assert.equal(studyTier(type), 'human_trial', type);
  }
  for (const phase of ['I', 'II', 'III', 'IV']) {
    assert.equal(studyTier(`Clinical Trial Phase ${phase}`), 'human_trial');
    assert.equal(studyTier(`Clinical Trial, Phase ${phase}`), 'human_trial');
  }
  for (const unknown of ['', undefined, null, 'Something new']) assert.equal(studyTier(unknown), undefined);
  assert.deepEqual(STUDY_TIERS.map((t) => tierRank(t.key)), [6, 5, 4, 3, 2, 1]);
  assert.equal(tierRank(undefined), 0);
});

test('every study type in the registry has a category', () => {
  const types = new Set(JSON.parse(read('data/study-index.json')).studies.map((s) => s.study_type).filter(Boolean));
  assert.ok(types.size >= 10);
  for (const type of types) assert.ok(studyTier(type), type);
});

test('no second copy of the mapping in the generator, viewer or pages', () => {
  for (const path of [
    'data/scripts/generate-from-source.ts', 'src/scripts/graph-viewer.ts',
    'src/pages/wirkstoffe/nach-wirkung/[id].astro', 'src/pages/en/ingredients/by-effect/[id].astro',
  ]) {
    const text = read(path);
    assert.match(text, /lib\/study-types/, path);
    assert.doesNotMatch(text, /human_rct|meta_analysis/, path);
  }
});

test('a source is derived only from a study the registry knows; nothing else is filled in', () => {
  const registry = new Map([
    ['pmid-90000001', { pmid: '90000001', study_type: 'Systematic Review' }],
    ['pmid-90000002', { pmid: '99999999', study_type: 'RCT' }], // record contradicts its own id
    ['pmid-90000003', { pmid: 90000003 }], // no study type
  ]);
  const study = (target, extra = {}) => enrichRelation({ relation: 'basiert_auf_studie', target, ...extra }, registry);
  assert.deepEqual(study('studie-90000001'),
    { relation: 'basiert_auf_studie', target: 'studie-90000001', source: 'pmid:90000001', evidence_level: 'systematic_review' });
  assert.equal(study('studie-90000001', { source: 'pmid:90000009' }).source, 'pmid:90000001', 'source of another paper');
  assert.equal(study('studie-90000002').source, undefined);
  assert.equal(study('studie-90000002').evidence_level, undefined);
  assert.equal(study('studie-90000003').source, 'pmid:90000003');
  assert.ok(!('evidence_level' in study('studie-90000003')));
  for (const target of ['studie-undefined', 'studie-', 'study-efsa-2015', undefined]) assert.ok(!('source' in study(target)), String(target));
  assert.equal(study('studie-90000008', { source: 'pmid:90000008' }).source, 'pmid:90000008', 'recorded, names this study');
  assert.ok(!('source' in study('studie-90000008', { source: 'pmid:90000009' })));

  for (const relation of ['hat_regulatorischen_status', 'wird_eingesetzt_fuer', 'kontraindiziert_bei']) {
    assert.deepEqual(enrichRelation({ relation, target: 'x' }, registry), { relation, target: 'x' });
    assert.equal(enrichRelation({ relation, target: 'x', source: 'efsa-register' }, registry).source, 'efsa-register');
  }
});

test('graph files: no invented review, no study source that names another paper', () => {
  const dir = 'data/relations/by-entity/';
  for (const file of readdirSync(new URL(dir, root))) {
    const { entity, relations } = JSON.parse(read(dir + file));
    for (const r of relations) {
      assert.notEqual(r.source, 'expert-review', file);
      const study = [r.target, entity].find((id) => id.startsWith('studie-'));
      if (study && r.source?.startsWith('pmid:')) assert.equal(r.source, `pmid:${study.slice(7)}`, file);
    }
  }
});

for (const locale of ['de', 'en']) {
  test(`graph API (${locale}): edges follow the documented contract`, () => {
    const { nodes, edges, meta } = buildFullGraph(locale, { includeStudies: true });
    const ids = new Set(nodes.map((n) => n.id));
    const tiers = new Set(STUDY_TIERS.map((t) => t.key));
    const types = new Map(JSON.parse(read('data/study-index.json')).studies.map((s) => [s.id.replace('pmid-', 'studie-'), s.study_type]));
    assert.equal(meta.edgeCount, edges.length);
    let unsourced = 0;
    for (const e of edges) {
      const name = `${e.source} ${e.relation} ${e.target}`;
      assert.deepEqual(Object.keys(e).filter((k) => !['source', 'target', 'relation', 'confidence', 'relationSource', 'evidenceLevel'].includes(k)), [], name);
      assert.ok(ids.has(e.source) && ids.has(e.target), name);
      assert.ok(e.confidence >= 0 && e.confidence <= 1, name);
      if ('relationSource' in e) assert.match(e.relationSource, /^(pmid:\d+|efsa-register|ema|product-yaml|https:\/\/\S+)/, name);
      else unsourced++;
      if ('evidenceLevel' in e) assert.ok(tiers.has(e.evidenceLevel), name);
      if (e.relation === 'beeinflusst') assert.ok(!e.relationSource, `${name}: an inferred link has no source`);
      // A link stored on both ends must carry the category no matter which file is read first.
      const tier = e.relation === 'basiert_auf_studie' && studyTier(types.get(e.target));
      if (tier && 'evidenceLevel' in e) assert.equal(e.evidenceLevel, tier, name);
    }
    assert.ok(unsourced > 1000, 'unsourced links are kept and stay recognisable');
    const zinc = edges.filter((e) => e.source === 'zink' && e.relation === 'basiert_auf_studie');
    assert.ok(zinc.length && zinc.every((e) => e.relationSource && e.evidenceLevel === studyTier(types.get(e.target))));
  });
}

test('regenerating an entity does not move its freshness date', () => {
  const dir = mkdtempSync(join(tmpdir(), 'entity-date-'));
  try {
    const path = join(dir, 'x.json');
    const today = new Date().toISOString().slice(0, 10);
    assert.equal(entityDate(path), today);
    writeFileSync(path, JSON.stringify({ updatedAt: '2026-01-02' }));
    assert.equal(entityDate(path), '2026-01-02');
    assert.equal(entityDate(path, '2026-03-04'), '2026-03-04');
    assert.equal(entityDate(path, new Date('2026-03-05T00:00:00Z')), '2026-03-05');
  } finally {
    rmSync(dir, { recursive: true });
  }
});
