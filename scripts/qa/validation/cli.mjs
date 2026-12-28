// Offline replay of the deterministic checks (#44). Reads recorded answers and published dossiers; sends and changes nothing.
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { privateDir } from '../benchmark/cli.mjs';
import { loadConfig, Refused } from '../benchmark/config.mjs';
import { ROLES } from '../routing-study/cli.mjs';
import { found, readFrozen, study } from '../routing-study/study.mjs';
import { consistency, publicReplay, replay } from './replay.mjs';
import { publicSensitivity, sensitivity } from './sensitivity.mjs';

const USAGE = `Usage: node scripts/qa/validation/cli.mjs dossiers [--public]
       node scripts/qa/validation/cli.mjs replay --set DIR --run ID [--run ID] [--rulings FILE] [--store DIR] [--public]
  dossiers   German-English check of every study finding in data/sources/ingredients
  replay     all checks on the approved development cases, compared with the recorded answers
  sensitivity  original and alternative scores of all four models; takes the arguments of replay and --audit FILE (private)
  --public   counts only, without case or dossier names`;

const matter = createRequire(import.meta.url)('gray-matter');
export function readFindings(root) {
  const dir = path.join(root, 'data/sources/ingredients');
  return fs.readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort().flatMap((f) => {
    const raw = fs.readFileSync(path.join(dir, f), 'utf8').replace(/^---\r?\n/, '').replace(/\r?\n---\s*$/, '');
    return (matter(`---\n${raw}\n---\n`).data.key_studies ?? []).filter((s) => s.finding?.de && s.finding?.en).map((s) => ({ id: `${f.slice(0, -5)}:${s.ref ?? s.id ?? s.title}`, statement: s.finding }));
  });
}

export function main(argv, print = console.log) {
  const text = { type: 'string' }, flag = { type: 'boolean', default: false };
  const { values: v, positionals: [command] } = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, allowPositionals: true, options: { root: text, set: text, store: { ...text, default: 'reports/qa-benchmark' }, run: { ...text, multiple: true }, rulings: text, audit: text, public: flag } });
  const root = resolveRoot(v.root ? ['--root', v.root] : []);
  const json = (x) => JSON.stringify(x, null, 1);
  if (command === 'dossiers') {
    const { flagged, ...counts } = consistency(readFindings(root));
    return print(json(v.public ? counts : { ...counts, flagged }));
  }
  if (!['replay', 'sensitivity'].includes(command) || !v.set || !v.run || (command === 'sensitivity' && !v.audit)) throw new Refused('usage', USAGE);
  const config = loadConfig();
  const roles = command === 'replay' ? ROLES : Object.fromEntries(config.models.map((m) => [m.id, m.id]));
  const { rows, fingerprint } = readFrozen({ set: privateDir(root, v.set), store: privateDir(root, v.store), runs: v.run, config, roles });
  const rulings = v.rulings ? JSON.parse(fs.readFileSync(path.resolve(v.rulings), 'utf8')) : {};
  if (command === 'sensitivity') {
    const per = rows.map((row) => ({ key: row.ref.key, outcome: row.ref.outcome, findings: row.ref.findings.map(({ id, severity }) => ({ id, severity })), models: Object.fromEntries(Object.keys(roles).map((k) => [k, { outcome: row.answers[k]?.status === 'valid' ? row.answers[k].review.outcome : null, found: found(row, row.answers[k], rulings) }])) }));
    const s = { fingerprint, ...sensitivity(per, JSON.parse(fs.readFileSync(path.resolve(v.audit), 'utf8')), { weights: config.severity_weights, threshold: 0.9 }) };
    return print(v.public ? publicSensitivity(s) : json(s));
  }
  const r = { fingerprint, ...replay(rows, study({ rows, config, rulings }), config) };
  return print(v.public ? publicReplay(r) : json(r));
}

if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(`${error instanceof Refused ? error.code : 'error'}: ${error.message}`); process.exitCode = error.code === 'usage' ? 2 : 1; }
}
