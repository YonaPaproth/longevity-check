// Offline routing-policy experiment (#44). Reads recorded answers, sends nothing, changes nothing.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { privateDir } from '../benchmark/cli.mjs';
import { loadConfig, Refused } from '../benchmark/config.mjs';
import { AGREEMENT } from './policies.mjs';
import { costPerCase, countCauses, experimentFingerprint, readFrozen, study, sweep } from './study.mjs';

const USAGE = `Usage: node scripts/qa/routing-study/cli.mjs --set DIR --run ID [--run ID] [options]
  --store DIR      recorded runs (default reports/qa-benchmark)
  --rulings FILE   human rulings on findings
  --causes FILE    private JSON list of { case, models, primary, secondary, why }, one entry per wrong verdict
  --glm ID         other model in the GLM role (default zai/glm-5.3)
  --keyed          numeric check also uses the extraction questions (optimistic, see docs/qa-routing-study.md)
  --public         totals only, without case names`;
export const ROLES = { glm: 'zai/glm-5.3', kimi: 'moonshotai/kimi-k3.1-pro', deepseek: 'deepseek/deepseek-v4.1-flash-1214' };

const SWEEP = [0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9, 1];

const usd = (v) => (v === null ? 'none' : `$${v.toFixed(3)}`);
const table = (head, rows) => [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.join(' | ')} |`)].join('\n');

export function publicSummary(s) {
  const at = (gate) => s.results.filter((r) => r.gate === gate);
  return [
    `${s.total} development cases. Injection: not tested. Exploratory; approves nothing.`, '',
    table(['Architecture', 'Gate', 'Frontier', 'Cleared (clean)', 'False clearances (critical)', 'Verdicts right', 'Critical missed by screen', 'and cleared', 'Screening cost', 'Break-even', 'Break-even with recheck', 'Screened if topic first', 'Its cost', 'Its break-even with recheck'],
      s.results.map((r) => [r.architecture, r.gate, `${r.frontier}/${r.total}`, `${r.cleared} (${r.clean_cleared}/${r.clean})`, `${r.false_clearances} (${r.critical_false_clearances})`, `${r.verdicts_right}/${r.total}`, r.critical_missed_by_screen, r.critical_missed_and_cleared, usd(r.screening_usd), usd(r.break_even), usd(r.break_even_with_recheck), r.screened_if_topic_first, usd(r.topic_first_usd), usd(r.break_even_topic_first)])), '',
    'Not allowed today: agreed errors go straight to the author (counts wrong returns).',
    table(['Architecture', 'Returned', 'Wrongly returned'], at('signals').map((r) => [r.architecture, r.returned, r.wrongly_returned])), '',
    `Wrong verdicts shared: ${s.errors.shared.map((g) => `${g.models.join('+')} ${g.cases.length}`).join(', ')}.`,
    ...(s.causes ? [`Causes of wrong verdicts: ${Object.entries(s.causes).map(([k, v]) => `${k} ${v}`).join(', ')}.`] : []),
  ].join('\n');
}

export function main(argv, print = console.log) {
  const text = { type: 'string' }, flag = { type: 'boolean', default: false };
  const { values: v } = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, options: { root: text, set: text, store: { ...text, default: 'reports/qa-benchmark' }, run: { ...text, multiple: true }, rulings: text, causes: text, glm: text, keyed: flag, public: flag } });
  if (!v.set || !v.run) throw new Refused('usage', USAGE);
  const root = resolveRoot(v.root ? ['--root', v.root] : []);
  const config = loadConfig();
  const json = (file) => JSON.parse(fs.readFileSync(path.resolve(file), 'utf8'));
  const roles = { ...ROLES, ...(v.glm ? { glm: v.glm } : {}) };
  const { rows, superseded, fingerprint } = readFrozen({ set: privateDir(root, v.set), store: privateDir(root, v.store), runs: v.run, config, roles });
  const rulings = v.rulings ? json(v.rulings) : {}, causes = v.causes ? json(v.causes) : null, options = { keyed: v.keyed, threshold: AGREEMENT };
  const s = study({ rows, config, rulings, options });
  if (causes) s.causes = countCauses(s.errors, causes);
  const experiment = experimentFingerprint({ fingerprint, rulings, causes, config, options, thresholds: { used: AGREEMENT, sweep: SWEEP }, roles });
  if (v.public) return print(`${publicSummary(s)}\nInputs ${fingerprint}\nExperiment ${experiment.sha256}`);
  const cost = s.results.filter((r) => r.cleared && r.gate !== 'production').map((r) => ({
    architecture: r.architecture, gate: r.gate,
    by_price_topic_first: Object.fromEntries([0.02, 0.05, 0.1, 0.25, 0.5, 1, 2].map((price) => [price, costPerCase(r, { price, recheck: s.recheck, topicFirst: true }).cost])),
    by_price: Object.fromEntries([0.02, 0.05, 0.1, 0.25, 0.5, 1, 2].map((price) => [price, costPerCase(r, { price, recheck: s.recheck }).cost])),
    break_even_by_clean_share: Object.fromEntries([0.3, 0.6, 0.9].map((cleanShare) => [cleanShare, costPerCase(r, { price: 0, cleanShare, recheck: s.recheck }).break_even])),
    break_even_by_model_price: Object.fromEntries([0.5, 1, 2].map((modelFactor) => [modelFactor, costPerCase(r, { price: 0, modelFactor, recheck: s.recheck }).break_even])),
  }));
  return print(JSON.stringify({ fingerprint, experiment, roles, superseded, ...s, cost, threshold_sweep: sweep(rows, config, SWEEP) }, null, 1));
}

if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`${error instanceof Refused ? error.code : 'error'}: ${error.message}`); process.exitCode = error.code === 'usage' ? 2 : 1; }
}
