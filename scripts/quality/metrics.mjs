// Quality metrics with their denominators (docs/quality/measurement.md). Pure functions; nothing is read or written.
import { interval } from '../qa/benchmark/score.mjs';

const whole = (...n) => { for (const x of n) if (!Number.isInteger(x) || x < 0) throw new Error('counts must be whole numbers from 0'); };

/** Share with its 95% Wilson interval. A census of the whole population has no sampling error, so it gets none. */
export function rate(hit, of, { census = false } = {}) {
  whole(hit, of);
  if (hit > of) throw new Error('more hits than opportunities: an opportunity counts once');
  return { hit, of, value: of ? hit / of : null, interval: of && !census ? interval({ hit, of }) : null };
}
/** Defects per million opportunities of ONE kind. There is no overall DPMO, because the kinds are not comparable. */
export function dpmo(defective, opportunities, options) {
  const r = rate(defective, opportunities, options), million = (x) => Math.round(x * 1e6);
  return { ...r, dpmo: r.value === null ? null : million(r.value), dpmo_interval: r.interval?.map(million) ?? null };
}
export const defectsPerUnit = (defects, units) => { whole(defects, units); return units ? defects / units : null; };
/** Units without any open defect at their FIRST independent review. A pass after a correction does not count. */
export const firstPassYield = (passed, submitted) => rate(passed, submitted);
/** Share of all known defects of a cohort that were found only after publication. It says nothing about unknown ones. */
export const escapeShare = (after, before) => rate(after, after + before);
/** Correct units that a reviewer rejected, out of all units that adjudication found correct. */
export const falseRejection = (rejected, correct) => rate(rejected, correct);

const COST = ['prevention', 'appraisal', 'internal_failure', 'external_failure'];
/** Cost of quality. Unknown stays unknown: a missing class makes the total null instead of cheaper. */
export function costOfQuality(entries) {
  const by = Object.fromEntries(COST.map((c) => [c, { usd: 0, minutes: 0, entries: 0, unknown: 0 }]));
  for (const e of entries) {
    if (!by[e.class]) throw new Error(`unknown cost class ${e.class}`);
    by[e.class].entries++;
    for (const k of ['usd', 'minutes']) if (!Number.isFinite(e[k]) || e[k] < 0) by[e.class].unknown++; else by[e.class][k] += e[k];
  }
  const complete = COST.every((c) => by[c].entries && !by[c].unknown);
  return { by, total: complete ? { usd: COST.reduce((s, c) => s + by[c].usd, 0), minutes: COST.reduce((s, c) => s + by[c].minutes, 0) } : null };
}

/** Agreement of two raters on the same items. AC1 is given beside kappa, because kappa collapses when one verdict is rare. */
export function agreement(a, b) {
  if (a.length !== b.length || !a.length) throw new Error('both raters need the same items');
  const n = a.length, labels = [...new Set([...a, ...b])], share = (list, l) => list.filter((x) => x === l).length / n;
  const same = a.filter((x, i) => x === b[i]).length, po = same / n;
  const pe = labels.reduce((s, l) => s + share(a, l) * share(b, l), 0);
  const q = labels.length, pg = q < 2 ? 0 : labels.reduce((s, l) => { const p = (share(a, l) + share(b, l)) / 2; return s + p * (1 - p); }, 0) / (q - 1);
  return { items: n, agreement: rate(same, n), kappa: pe === 1 ? null : (po - pe) / (1 - pe), ac1: (po - pg) / (1 - pg) };
}

/** 95% interval of a share when the items come in groups, for example statements within dossiers. Groups are drawn, not items. */
export function clusterInterval(groups, { draws = 4000, seed = 1 } = {}) {
  if (groups.length < 2) return null;
  let s = seed >>> 0; // mulberry32: the same input always gives the same interval
  const random = () => { s = (s + 0x6d2b79f5) >>> 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 2 ** 32; };
  const values = Array.from({ length: draws }, () => {
    let hit = 0, of = 0;
    for (let i = 0; i < groups.length; i++) { const g = groups[Math.floor(random() * groups.length)]; hit += g.hit; of += g.of; }
    return of ? hit / of : 0;
  }).sort((x, y) => x - y);
  return [values[Math.floor(draws * 0.025)], values[Math.ceil(draws * 0.975) - 1]];
}

/** Items without a single defect that are needed to show, with 95% confidence, a defect rate below `limit`. */
export const zeroDefectSample = (limit) => Math.ceil(Math.log(0.05) / Math.log(1 - limit));
/** Items for a 95% interval of about ± `half` around `expected`. `design` covers items that come in groups. */
export const precisionSample = (expected, half, design = 1) => Math.ceil(design * 1.96 ** 2 * expected * (1 - expected) / half ** 2);
/** Pairs for a McNemar test: `onlyNew` and `onlyOld` are the expected shares that only one method finds. Power 80%. */
export function pairedSample(onlyNew, onlyOld, { alpha = 0.05 } = {}) {
  const z = { 0.05: 1.96, 0.025: 2.2414 }[alpha], d = onlyNew - onlyOld, p = onlyNew + onlyOld;
  if (!z || d <= 0) throw new Error('unsupported alpha or no expected gain');
  return Math.ceil((z * Math.sqrt(p) + 0.8416 * Math.sqrt(p - d ** 2)) ** 2 / d ** 2);
}
