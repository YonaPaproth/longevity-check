// Quality measurements (docs/quality/). Offline and read-only: it prints, and a person decides what is stored.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { compositeScore, autoVerdict } from '../../src/utils/scoring.ts';
import { resolveRoot } from '../lib/repo-root.mjs';
import { report as review } from '../qa/review.mjs';
import { readFindings } from '../qa/validation/cli.mjs';
import { consistency } from '../qa/validation/replay.mjs';
import { census, draw, frames, reviewCounts } from './census.mjs';
import { pairedSample, precisionSample, zeroDefectSample } from './metrics.mjs';
import { correctedRate, costs, humanHours, passAllK, passAtK, power } from './reliability.mjs';
import { describesProduction, LANES, readMeasurements, values } from './records.mjs';

const USAGE = `Usage: pnpm quality census [--names]        opportunities and recalculated values of all published content
       pnpm quality synthetic                planted number errors in the published study statements
       pnpm quality reviews --dir DIR ...    counts of independent reviews, one directory per dossier (private input)
       pnpm quality report                   stored measurements, one table per kind of evidence
       pnpm quality tables                   defect and FMEA tables of the documentation
       pnpm quality draw --seed TEXT --frame statements|dossiers|products --n N    reproducible random sample
       pnpm quality samples                  sample sizes used in the plans
       pnpm quality reliability              sample size and cost tables of docs/quality/reliability.md
census and synthetic print a record that can be stored under data/quality/measurements after a look at it.`;

const load = (root, name) => JSON.parse(fs.readFileSync(path.join(root, 'data/quality', name), 'utf8'));
const table = (head, rows) => [head, head.map(() => '---'), ...rows].map((r) => `| ${r.join(' | ')} |`).join('\n');
const pct = (x) => `${(100 * x).toFixed(1)}%`;

export function tables(root) {
  const t = load(root, 'taxonomy.json'), f = load(root, 'fmea.json');
  // Severity first. The product S × O × D is shown, but it does not decide: it treats 10 × 1 × 5 and 5 × 5 × 2 alike.
  const order = [...f.entries].sort((a, b) => b.severity - a.severity || b.occurrence * b.detection - a.occurrence * a.detection || (a.id < b.id ? -1 : 1));
  return {
    defects: table(['Code', 'Defect', 'CTQ', 'Usual severity', 'Opportunity', 'Control today'], t.defects.map((d) => [d.id, d.name, d.ctq, d.usual_severity, `\`${d.opportunity}\``, d.control])),
    fmea: table(['ID', 'Failure', 'S', 'O', 'D', 'S×O×D', 'Evidence', 'Action'], order.map((e) => [e.id, e.failure, e.severity, e.occurrence, e.detection, e.severity * e.occurrence * e.detection, e.evidence, e.action])),
  };
}

/** Planning tables for repeated runs. Everything comes from data/quality/reliability-plan.json and a fixed seed. */
export function reliabilityTables(root) {
  const plan = load(root, 'reliability-plan.json'), { sd, per_dossier } = plan.power, whole = (x) => (x > 0.995 && x < 1 ? '> 99%' : `${Math.round(100 * x)}%`), money = (x) => `$${x < 10 ? x.toFixed(2) : Math.round(x)}`;
  const even = { base_single: 0.75, base_evidence: 0.85, frontier_single: 0.85, frontier_evidence: 0.95 }, joint = { ...even, base_evidence: 0.8, frontier_single: 0.8 };
  const small = { base_single: 0.8, base_evidence: 0.85, frontier_single: 0.85, frontier_evidence: 0.9 };
  const drop = { drop: (c) => c.base_evidence - c.base_single };
  const size = (label, cases, runs) => {
    const p = (cells, options) => power({ cells, cases, runs, per_dossier, sd: sd[label], ...options });
    return [label, cases, runs, whole(p(even, { alpha: 0.025 }).model), whole(p(small, { alpha: 0.025 }).model), whole(p(joint).interaction), whole(p(even, { contrasts: drop }).drop)];
  };
  const c = costs(plan), once = c.slice(0, -1), sum = (k) => once.reduce((s, x) => s + x[k], 0), h = plan.human;
  const answers = (i) => plan.stages[i].arms.reduce((s, a) => s + a.models.length * a.items * a.runs, 0);
  return {
    chance: table(['One run succeeds', 'At least one of 3', 'All 3', 'All 5'], [50, 75, 90, 95, 99].map((p) => [`${p}%`, ...[1 - (1 - p / 100) ** 3, (p / 100) ** 3, (p / 100) ** 5].map(whole)])),
    estimates: table(['Successes in 5 runs', 'pass@3', 'pass^3', '(c/5)³, too high'], [1, 2, 3, 4, 5].map((k) => [k, whole(passAtK(k, 5, 3)), whole(passAllK(k, 5, 3)), whole((k / 5) ** 3)])),
    size: table(['Systems', 'Cases', 'Runs', 'Main effect 10 points', 'Main effect 5 points', 'Interaction 10 points', 'One system drops 10 points'], Object.keys(sd).flatMap((label) => [[30, 3], [50, 3], [81, 1], [81, 3], [160, 3]].map(([m, n]) => size(label, m, n)))),
    evaluator: table(['Labelled answers per class', 'Evaluator right 80%', '90%', '95%'], [25, 50, 100, 200].map((m) => [m, ...[0.8, 0.9, 0.95].map((q) => { const r = correctedRate({ hit: 194, of: 243 }, { hit: q * m, of: m }, { hit: q * m, of: m }); return `± ${(100 * r.half).toFixed(0)}`; })])),
    cost: table(['Stage', 'Content', 'Model calls', 'Low', 'Planned', 'High'], [...c.map((s) => [s.id, s.name, s.calls.toLocaleString('en-US'), ...['low', 'planned', 'high'].map((k) => money(s[k]))]).toSpliced(-1, 0, ['', '**R1 to R6**', sum('calls').toLocaleString('en-US'), ...['low', 'planned', 'high'].map((k) => `**${money(sum(k))}**`)])]),
    human: table(['Work', 'Items', 'Hours, both people together'], [
      ['Reference of the pilot (the 50 statements of the agreement study)', 50, Math.round(humanHours({ items: 50, ...h }))], ['Reference of the experiment (the 81 statements of the audit)', 81, Math.round(humanHours({ items: 81, ...h }))],
      ['Findings that code cannot match, R1 and R2', Math.round(((answers(0) + answers(1)) * h.rulings_per_100_answers) / 100), Math.round(((answers(0) + answers(1)) * h.rulings_per_100_answers * h.ruling_minutes) / 6000)],
    ]),
  };
}

export function report(root) {
  const all = readMeasurements(root);
  return Object.entries(LANES).map(([lane, about]) => {
    const own = all.filter((m) => m.lane === lane);
    const rows = own.flatMap((m) => values(m).map((v) => [m.id, v.name, `${v.hit} of ${v.of}`, v.value === null ? '' : pct(v.value), v.interval ? v.interval.map(pct).join(' to ') : m.selection === 'all' ? 'exact' : 'not a sample', v.meaning, v.dpmo ?? '']));
    const use = own.some(describesProduction) ? 'May be quoted for the site, with date and interval.' : 'Not a statement about the accuracy of the site.';
    return `## ${lane}\n\n${about} ${own.length ? use : 'No measurement yet.'}${rows.length ? `\n\n${table(['Record', 'Metric', 'Count', 'Share', '95% interval', 'Counts', 'DPMO'], rows)}` : ''}`;
  }).join('\n\n');
}

export function main(argv, print = console.log) {
  const [command, ...rest] = argv;
  const { values: v } = parseArgs({ args: rest, strict: true, options: { root: { type: 'string' }, names: { type: 'boolean' }, dir: { type: 'string', multiple: true }, seed: { type: 'string' }, frame: { type: 'string' }, n: { type: 'string' } } });
  const root = resolveRoot(v.root ? ['--root', v.root] : []);
  const git = (...a) => execFileSync('git', ['-C', root, ...a], { encoding: 'utf8' }).trim();
  const record = (name, lane, selection, source, limits, metrics) => { const taken_at = new Date().toISOString().slice(0, 10); return print(JSON.stringify({ version: 1, id: `${taken_at}-${name}`, taken_at, commit: git('rev-parse', 'HEAD'), taxonomy: load(root, 'taxonomy.json').version, lane, selection, source, limits, metrics }, null, 1)); };
  switch (command) {
    case 'census': {
      const c = census(root, { compositeScore, autoVerdict });
      if (v.names) return print(JSON.stringify(c, null, 1));
      const s = c.signals, o = c.opportunities;
      return record('census', 'deterministic-census', 'all', 'pnpm quality census', ['Compares stored fields with each other. It does not see whether the fields are true.', 'A signal is a question. Nobody has confirmed these as defects.'], [
        { name: 'price_per_day_mismatch', opportunity: 'price_per_day', hit: s.price_per_day.length, of: o.price_per_day, meaning: 'signals' },
        { name: 'verdict_mismatch', opportunity: 'verdict', hit: s.verdict.length, of: o.verdict, meaning: 'signals' },
        { name: 'product_numbers_differ_de_en', opportunity: 'product_translation', hit: s.product_numbers_de_en.length, of: o.product_translation, meaning: 'signals' },
        { name: 'study_statement_differs_de_en', opportunity: 'study_translation', hit: consistency(readFindings(root)).flagged_findings, of: o.study_translation, meaning: 'signals' },
      ]);
    }
    case 'synthetic': {
      const { planted } = consistency(readFindings(root));
      return record('synthetic', 'synthetic-regression', 'planted', 'pnpm quality synthetic', ['One number changed in the English text only and compared with the German text.', 'Planted errors are easier than real ones. This tests the check, not the content.'],
        Object.entries(planted).map(([kind, p]) => ({ name: `noticed_${kind.replace(/ /g, '_')}`, opportunity: null, hit: p.noticed, of: p.planted, meaning: 'successes' })));
    }
    case 'reviews': {
      if (!v.dir?.length) throw new Error(USAGE);
      const c = reviewCounts(v.dir.map((d) => fs.readdirSync(d).filter((x) => /^independent-review-\d+$/.test(x)).sort().map((x) => {
        const files = fs.readdirSync(path.join(d, x)).filter((f) => f.endsWith('.json'));
        if (files.length !== 1) throw new Error('expected one review per directory');
        return review.parse(JSON.parse(fs.readFileSync(path.join(d, x, files[0]), 'utf8')));
      })));
      return print(JSON.stringify(c, null, 1));
    }
    case 'draw': {
      const ids = frames(root)[v.frame];
      if (!ids || !/^[1-9]\d*$/.test(v.n ?? '')) throw new Error(USAGE);
      return print(draw(ids, v.seed, Number(v.n)).join('\n'));
    }
    case 'report': return print(report(root));
    case 'tables': { const t = tables(root); return print(`${t.defects}\n\n${t.fmea}`); }
    case 'reliability': return print(Object.values(reliabilityTables(root)).join('\n\n'));
    case 'samples': return print(JSON.stringify({
      zero_defects_below: Object.fromEntries([0.05, 0.02, 0.01].map((x) => [x, zeroDefectSample(x)])),
      precision: { 'expected 30%, ±10 points': precisionSample(0.3, 0.1), 'the same, grouped by dossier (design effect 1.5)': precisionSample(0.3, 0.1, 1.5) },
      paired: { 'one method finds 20% more, loses 5%': pairedSample(0.2, 0.05), 'the same with two comparisons': pairedSample(0.2, 0.05, { alpha: 0.025 }) },
    }, null, 1));
    default: throw new Error(USAGE);
  }
}

if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
