// Quality framework (docs/quality/). Metrics, records and the tables of the documentation.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { draw, frames, pricePerDayFits, reviewCounts } from '../scripts/quality/census.mjs';
import { report, tables } from '../scripts/quality/cli.mjs';
import * as m from '../scripts/quality/metrics.mjs';
import { defect, describesProduction, measurement, pool, readMeasurements, values } from '../scripts/quality/records.mjs';

const root = path.resolve(import.meta.dirname, '..');
const json = (name) => JSON.parse(fs.readFileSync(path.join(root, 'data/quality', name), 'utf8'));
const near = (a, b, d = 0.001) => assert.ok(Math.abs(a - b) <= d, `${a} is not ${b}`);
const record = (change = {}) => ({ version: 1, id: '2027-01-01-a', taken_at: '2027-01-01', commit: 'a'.repeat(40), taxonomy: '1.0.0', lane: 'production-audit', selection: 'random', source: 'x', limits: ['x'], metrics: [{ name: 'wrong', opportunity: 'study_statement', hit: 3, of: 50, meaning: 'defects' }], ...change });

test('rates keep their denominator and an opportunity counts once', () => {
  const d = m.dpmo(3, 50);
  assert.deepEqual([d.hit, d.of, d.dpmo], [3, 50, 60000]);
  near(d.interval[0], 0.0206); near(d.interval[1], 0.1622);
  assert.deepEqual([m.dpmo(4, 298, { census: true }).dpmo, m.dpmo(4, 298, { census: true }).interval], [13423, null]);
  assert.equal(m.dpmo(0, 0).dpmo, null);
  assert.throws(() => m.dpmo(3, 2));
  assert.throws(() => m.rate(0.5, 2));
  assert.deepEqual([m.escapeShare(3, 1).value, m.falseRejection(1, 4).value, m.firstPassYield(0, 8).value, m.defectsPerUnit(6, 4)], [0.75, 0.25, 0, 1.5]);
});

test('unknown cost stays unknown', () => {
  const all = ['prevention', 'appraisal', 'internal_failure', 'external_failure'].map((c) => ({ class: c, usd: 1, minutes: 10 }));
  assert.deepEqual(m.costOfQuality(all).total, { usd: 4, minutes: 40 });
  assert.equal(m.costOfQuality(all.slice(1)).total, null);
  assert.equal(m.costOfQuality([...all, { class: 'appraisal', usd: 1, minutes: null }]).total, null);
  assert.throws(() => m.costOfQuality([{ class: 'other', usd: 1, minutes: 1 }]));
});

test('agreement is corrected for chance and survives a rare verdict', () => {
  const list = (p, f) => [...Array(p).fill('pass'), ...Array(f).fill('fail')];
  const even = m.agreement([...list(20, 5), ...list(10, 15)], list(25, 25)); // textbook table 20, 5, 10, 15
  near(even.agreement.value, 0.7); near(even.kappa, 0.4);
  const rare = m.agreement([...list(48, 1), 'pass'], [...list(49, 0), 'fail']);
  assert.ok(rare.kappa < 0 && rare.ac1 > 0.9);
  assert.equal(m.agreement(['pass'], ['pass']).kappa, null);
  assert.throws(() => m.agreement(['pass'], []));
});

test('grouped items give a wider interval, the same one every time', () => {
  const groups = [...Array(5).fill({ hit: 10, of: 10 }), ...Array(5).fill({ hit: 0, of: 10 })], a = m.clusterInterval(groups);
  assert.deepEqual(a, m.clusterInterval(groups));
  const plain = m.rate(50, 100).interval;
  assert.ok(a[1] - a[0] > 2 * (plain[1] - plain[0]));
  assert.equal(m.clusterInterval(groups.slice(0, 1)), null);
});

test('sample sizes of the plans', () => {
  assert.deepEqual([0.05, 0.01].map(m.zeroDefectSample), [59, 299]);
  assert.deepEqual([m.precisionSample(0.3, 0.1), m.pairedSample(0.2, 0.05), m.pairedSample(0.2, 0.05, { alpha: 0.025 })], [81, 85, 103]);
  assert.throws(() => m.pairedSample(0.05, 0.2));
});

test('different kinds of evidence cannot be pooled', () => {
  const a = record(), b = record({ id: '2027-02-01-b' });
  assert.deepEqual([pool([a, b], 'wrong').hit, pool([a, b], 'wrong').of], [6, 100]);
  for (const change of [{ lane: 'development-benchmark' }, { taxonomy: '2.0.0' }, { metrics: [{ ...a.metrics[0], opportunity: 'verdict' }] }, { metrics: [{ ...a.metrics[0], name: 'other' }] }]) assert.throws(() => pool([a, record(change)], 'wrong'));
  const c = record({ lane: 'deterministic-census', selection: 'all' });
  assert.throws(() => pool([c, c], 'wrong'));
});

test('only a random audit describes the site', () => {
  assert.equal(describesProduction(measurement.parse(record())), true);
  assert.throws(() => measurement.parse(record({ selection: 'purposive' })));
  assert.throws(() => measurement.parse(record({ lane: 'synthetic-regression' })));
  assert.throws(() => measurement.parse(record({ lane: 'retrospective-review', selection: 'all' })));
  assert.throws(() => measurement.parse(record({ metrics: [{ ...record().metrics[0], hit: 51 }] })));
  assert.equal(values(record({ metrics: [{ ...record().metrics[0], meaning: 'signals' }] }))[0].dpmo, undefined); // a signal is no defect
});

test('stored measurements are valid and none claims to describe the site yet', () => {
  const all = readMeasurements(root), taxonomy = json('taxonomy.json'), known = new Set(taxonomy.opportunities.map((o) => o.id));
  assert.ok(all.length >= 5 && !all.some(describesProduction));
  for (const r of all) for (const x of r.metrics) assert.ok(x.opportunity === null || known.has(x.opportunity), x.name);
  for (const v of all.filter((r) => r.lane === 'retrospective-review').flatMap(values)) assert.equal(v.interval, null);
  assert.match(report(root), /production-audit[\s\S]*No measurement yet/);
});

test('taxonomy and FMEA are complete, and the documentation shows them', () => {
  const t = json('taxonomy.json'), f = json('fmea.json'), ids = (l) => new Set(l.map((x) => x.id));
  const ctq = ids(t.ctq), opportunity = ids(t.opportunities), severity = ids(t.severities), codes = ids(t.defects);
  assert.equal(codes.size, t.defects.length);
  for (const d of t.defects) assert.ok(ctq.has(d.ctq) && opportunity.has(d.opportunity) && severity.has(d.usual_severity) && ['metadata', 'relevance', 'accuracy', 'limitations', 'translation', 'policy'].includes(d.category), d.id);
  for (const c of ctq) assert.ok(t.defects.some((d) => d.ctq === c), `${c} has no defect`);
  for (const o of opportunity) assert.ok(t.defects.some((d) => d.opportunity === o), `${o} has no defect`);
  for (const e of f.entries) assert.ok((e.defect === null || codes.has(e.defect)) && [e.severity, e.occurrence, e.detection].every((n) => Number.isInteger(n) && n >= 1 && n <= 10), e.id);
  const { defects, fmea } = tables(root), doc = (name) => fs.readFileSync(path.join(root, 'docs/quality', name), 'utf8').replace(/\r\n/g, '\n');
  assert.ok(doc('defects.md').includes(defects), 'run `pnpm quality tables` and update docs/quality/defects.md');
  assert.ok(doc('improvement.md').includes(fmea), 'run `pnpm quality tables` and update docs/quality/improvement.md');
});

test('a critical defect is contained first, and closing needs a cause and a named check', () => {
  const d = { id: 'D-0001', code: 'SAF-1', taxonomy: '1.0.0', severity: 'critical', item: 'x', commit: 'a'.repeat(40), opened_at: '2027-01-01', found_by: 'audit', found: 'after-publication', origin: 'original', state: 'open', containment: null, cause: null, corrective: null, preventive: null, verified_by: null, verified_at: null };
  assert.ok(defect.parse(d));
  assert.throws(() => defect.parse({ ...d, state: 'corrected', corrective: 'x' }));
  const done = { ...d, state: 'verified', containment: 'x', cause: 'x', corrective: 'x', preventive: 'x', verified_by: 'A Person', verified_at: '2027-01-02' };
  assert.ok(defect.parse(done));
  for (const k of ['cause', 'preventive', 'verified_by']) assert.throws(() => defect.parse({ ...done, [k]: null }));
});

test('review counts: a claim counts once and later errors are kept apart', () => {
  const f = (id, claim, disposition, severity = 'major') => ({ id, claim, disposition, severity });
  const c = reviewCounts([[
    { outcome: 'fail', evidence: [{ claim: 'a' }, { claim: 'a' }, { claim: 'b' }], findings: [f('1', 'a', 'open'), f('2', 'a', 'open', 'critical')] },
    { outcome: 'fail', evidence: [], findings: [f('1', 'a', 'resolved'), f('2', 'a', 'open'), f('3', 'b', 'open')] },
  ], [{ outcome: 'pass', evidence: [{ claim: 'c' }], findings: [] }]]);
  assert.deepEqual([c.dossiers, c.passed_first, c.checked, c.claims_with_finding, c.earlier, c.resolved, c.new_later, c.findings.critical], [2, 1, 3, 1, 2, 1, 1, 1]);
});

test('price per day and samples can be recalculated', () => {
  assert.ok(pricePerDayFits({ priceEur: 17.95, servingsPerPack: 90, servingIntervalDays: 10, pricePerDayEur: 0.02 }));
  assert.ok(!pricePerDayFits({ priceEur: 20, servingsPerPack: 100, pricePerDayEur: 0.4 }));
  const ids = frames(root).statements, one = draw(ids, 'seed', 20);
  assert.deepEqual(one, draw([...ids].reverse(), 'seed', 20)); // the order of the list does not matter
  assert.notDeepEqual(one, draw(ids, 'other', 20));
  assert.throws(() => draw(ids, '', 5));
  assert.throws(() => draw(['a', 'a'], 's', 1));
});
