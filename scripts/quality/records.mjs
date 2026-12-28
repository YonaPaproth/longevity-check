// What a stored measurement may look like and what it may be used for. Kinds of evidence ("lanes") are never pooled.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { dpmo } from './metrics.mjs';

const text = z.string().trim().min(1), count = z.int().min(0), day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
export const LANES = {
  'development-benchmark': 'Selected cases with known answers. Compares reviewers.',
  'synthetic-regression': 'Errors planted by code. Tests the checks.',
  'retrospective-review': 'Real content, but picked because of suspected problems. Shows kinds of errors.',
  'deterministic-census': 'Code looks at every item. Exact, but only for what the code can see.',
  'production-audit': 'Random sample of published content, judged by qualified people. The only basis for a statement about the site.',
};
export const measurement = z.strictObject({
  version: z.literal(1), id: z.string().regex(/^\d{4}-\d{2}-\d{2}-[a-z0-9-]+$/), taken_at: day, commit: z.string().regex(/^[a-f0-9]{40}$/),
  taxonomy: text, lane: z.enum(Object.keys(LANES)), selection: z.enum(['all', 'random', 'purposive', 'planted']),
  source: text, limits: z.array(text).min(1),
  metrics: z.array(z.strictObject({
    name: z.string().regex(/^[a-z0-9_]+$/), opportunity: text.nullable(), hit: count, of: count,
    meaning: z.enum(['defects', 'signals', 'successes']), // a signal is a question; only a person makes it a defect
    groups: count.optional(), note: text.optional(),
  }).refine((m) => m.hit <= m.of, 'more hits than opportunities')).min(1),
}).refine((m) => (m.lane === 'deterministic-census') === (m.selection === 'all'), 'a census covers all items, and only a census does')
  .refine((m) => m.lane !== 'production-audit' || m.selection === 'random', 'a production audit needs a random sample')
  .refine((m) => m.lane !== 'synthetic-regression' || m.selection === 'planted', 'synthetic tests use planted errors');

/** Values are calculated when shown, never stored, so a stored record cannot disagree with its counts. */
export function values(record) {
  return record.metrics.map((m) => {
    // Hand-picked content is no sample, so an interval would suggest a precision that does not exist.
    const { dpmo: perMillion, dpmo_interval: range, ...r } = dpmo(m.hit, m.of, { census: record.selection === 'all' || record.lane === 'retrospective-review' });
    return { ...m, ...r, ...(m.meaning === 'defects' && m.opportunity ? { dpmo: perMillion, dpmo_interval: range } : {}) };
  });
}
/** May this record be quoted as a property of the website? */
export const describesProduction = (record) => record.lane === 'production-audit' && record.selection === 'random';

/** Adds counts of the same metric. Refuses everything that is not the same kind of evidence, measured the same way. */
export function pool(records, name) {
  const one = (list, what) => { if (new Set(list).size !== 1) throw new Error(`cannot be combined: different ${what}`); };
  one(records.map((r) => r.lane), 'lanes'); one(records.map((r) => r.selection), 'ways of selection'); one(records.map((r) => r.taxonomy), 'taxonomy versions');
  if (records[0]?.selection === 'all') throw new Error('cannot be combined: two counts of the same items');
  const found = records.map((r) => r.metrics.find((m) => m.name === name) ?? (() => { throw new Error(`no metric ${name}`); })());
  one(found.map((m) => `${m.opportunity}|${m.meaning}`), 'opportunities');
  return dpmo(found.reduce((s, m) => s + m.hit, 0), found.reduce((s, m) => s + m.of, 0));
}

export function readMeasurements(root) {
  const dir = path.join(root, 'data/quality/measurements');
  const all = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => {
    const m = measurement.parse(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')));
    if (`${m.id}.json` !== f) throw new Error(`${f}: name and id differ`);
    return m;
  });
  return all;
}
/** Private list of defects. The repository is public, so it never goes into Git while a defect is open. */
export const defect = z.strictObject({
  id: z.string().regex(/^D-\d{4}$/), code: text, taxonomy: text, severity: z.enum(['critical', 'major', 'minor']), item: text, commit: z.string().regex(/^[a-f0-9]{40}$/),
  opened_at: day, found_by: z.enum(['check', 'reviewer', 'audit', 'reader', 'source-watch']), found: z.enum(['before-publication', 'after-publication']), origin: z.enum(['original', 'correction', 'source-changed', 'unknown']),
  state: z.enum(['open', 'contained', 'corrected', 'verified', 'rejected']), containment: text.nullable(), cause: text.nullable(), corrective: text.nullable(), preventive: text.nullable(),
  verified_by: text.nullable(), verified_at: day.nullable(),
}).refine((d) => d.state !== 'verified' || (d.cause && d.corrective && d.verified_by && d.verified_at), 'a verified defect needs a cause, a correction and a named verifier')
  .refine((d) => d.state !== 'verified' || d.severity === 'minor' || d.preventive, 'a verified critical or major defect needs a preventive action')
  .refine((d) => d.severity !== 'critical' || d.state === 'open' || d.state === 'rejected' || d.containment, 'a critical defect is contained first');
