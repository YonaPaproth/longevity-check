import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { formatDose } from '../src/utils/dose.ts';

const root = new URL('../', import.meta.url);
const read = (path) => readFileSync(new URL(path, root), 'utf8');

test('amounts below 1 mg are shown in micrograms, larger ones in mg', () => {
  assert.equal(formatDose(0.025, 'en'), '25 µg');
  assert.equal(formatDose(0.125, 'de'), '125 µg');
  assert.equal(formatDose(3.5, 'de'), '3,5 mg');
  assert.equal(formatDose(3.5, 'en'), '3.5 mg');
  assert.equal(formatDose(1000, 'de'), '1000 mg');
});

test('a missing or zero dose prints nothing', () => {
  assert.equal(formatDose(0), null);
  assert.equal(formatDose(undefined), null);
});

test('vitamin D and D3+K2 doses stay in a plausible range (at most 1 mg = 40,000 IU)', () => {
  const files = ['ingredients', 'products'].flatMap((dir) =>
    readdirSync(new URL(`data/sources/${dir}/`, root)).map((f) => `data/sources/${dir}/${f}`));
  let seen = 0;
  for (const file of files) {
    const text = read(file);
    const main = text.match(/^  ingredient: "?([a-z0-9-]+)/m)?.[1] ?? file.match(/ingredients\/(.+)\.yaml$/)?.[1];
    if (main !== 'vitamin-d3' && main !== 'vitamin-d3-k2') continue;
    const dose = text.match(/^  (?:typical_dose_mg|doseMg): ([\d.]+)$/m)?.[1];
    if (dose === undefined) continue;
    seen++;
    assert.ok(Number(dose) <= 1, `${file}: ${dose} mg`);
  }
  assert.ok(seen >= 10, `only ${seen} files checked`);
});

test('no relation claims an expert review that did not happen, and unconfirmed trials are not RCTs', () => {
  const dir = 'data/relations/by-entity/';
  const types = new Map(JSON.parse(read('data/study-index.json')).studies.map((s) => [s.id, s.study_type]));
  const notRct = new Set(['Clinical Trial', 'Controlled Clinical Trial', 'Multicenter Study', 'Uncontrolled Trial']);
  for (const file of readdirSync(new URL(dir, root))) {
    const { entity, relations } = JSON.parse(read(dir + file));
    for (const r of relations) {
      assert.notEqual(r.source, 'expert-review', file);
      const study = [r.target, entity].find((id) => id.startsWith('studie-'));
      if (r.evidence_level === 'human_rct' && study) {
        assert.ok(!notRct.has(types.get(study.replace('studie-', 'pmid-'))), `${file}: ${study}`);
      }
    }
  }
});
