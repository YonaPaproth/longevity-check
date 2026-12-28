// Multi-model scientific QA benchmark (#44). Offline unless `run --live` is given and the configuration is approved.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { buildCases, readCases, readReferences, syntheticSpec, syntheticText, writeCases } from './cases.mjs';
import { loadConfig, Refused } from './config.mjs';
import { alwaysPass, resolveModels, vercelGateway } from './providers.mjs';
import { plan, readRuns, run } from './run.mjs';
import { score } from './score.mjs';

const USAGE = `Usage: pnpm qa:benchmark <command> [options]

Offline
  plan      [--set DIR]                         requests, tokens and cost; sends nothing (default command)
  build     --spec FILE --set DIR               private specification to blind cases and separate references
  simulate  [--set DIR] [--split S]             whole pipeline with a stand-in that passes everything
  score     --run ID [--run ID] [--set DIR] [--split S] [--mode live|simulate] [--rulings FILE] [--public]
  hash                                          configuration hash that an approval has to name
Network
  pin                                           reads the public model catalog, no key, prints fingerprints
  run --live --split S --set DIR [--model ID]   needs an approved configuration and a Token Pass-scoped key

Without --set the public synthetic examples are used. --split is development (default) or heldout.
Common: --store DIR (default reports/qa-benchmark). Exit codes: 0 ok, 1 refused or stopped, 2 usage error.`;

class UsageError extends Error {}
const text = { type: 'string' };
const flag = { type: 'boolean', default: false };

/** Cases and answers hold unpublished findings and source passages, so they may not land in the public repository. */
export function privateDir(root, dir) {
  const target = path.resolve(root, dir);
  let existing = target;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  const real = path.join(fs.realpathSync(existing), path.relative(existing, target));
  const relative = path.relative(fs.realpathSync(root), real);
  if (relative.startsWith('..') || path.isAbsolute(relative)) {
    // Outside this checkout, but possibly inside another one.
    try { execFileSync('git', ['-C', fs.realpathSync(existing), 'rev-parse', '--show-toplevel'], { stdio: 'pipe' }); } catch { return real; }
  }
  try { execFileSync('git', ['-C', fs.realpathSync(existing), 'check-ignore', '-q', path.join(real, 'x')], { stdio: 'pipe' }); }
  catch { throw new Refused('not-private', `${dir} is inside a Git repository and not ignored`); }
  return real;
}

const percent = (r) => (r.value === null ? 'n/a' : `${(100 * r.value).toFixed(0)}% (${r.hit}/${r.of})`);
/** Counts only: no case names, quotes or findings. */
export function publicSummary({ split, sample, models }) {
  const head = '| Model | Critical recall | Recall | Precision | False positives | Invented sources | Numbers | Schema | Unverifiable | Median s | USD | Verdict |\n|---|---|---|---|---:|---:|---|---|---|---:|---:|---|';
  const rows = models.map((m) => `| ${m.model} | ${percent(m.critical_recall)} | ${percent(m.overall_recall)} | ${percent(m.precision)} | ${m.false_positives} | ${m.invented_sources} | ${percent(m.extraction_accuracy)} | ${percent(m.schema_compliance)} | ${percent(m.unverifiable_recognised)} | ${m.median_seconds?.toFixed(1) ?? 'n/a'} | ${m.usd.toFixed(2)} | ${m.verdict.result} |`);
  return [`Split: ${split}. ${sample.cases} cases, ${sample.clean} clean, ${sample.findings} reference findings (${sample.critical} critical), ${sample.adjudicated} approved by a person.`, `Integrity audit already signals ${percent(sample.deterministic_audit)} of the audited faulty cases.`, '', head, ...rows].join('\n');
}

export async function main(argv, { env = process.env, fetchImpl = fetch, print = console.log } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, allowPositionals: true, options: {
      root: text, store: text, set: text, spec: text, split: { ...text, default: 'development' }, mode: { ...text, default: 'live' },
      run: { ...text, multiple: true }, model: { ...text, multiple: true }, rulings: text, live: flag, public: flag,
    } });
  } catch (error) { throw new UsageError(error.message); }
  const { values: v, positionals: [command = 'plan', ...rest] } = parsed;
  if (rest.length) throw new UsageError(`unexpected argument "${rest[0]}"`);
  if (!['development', 'heldout'].includes(v.split)) throw new UsageError('--split must be development or heldout');
  if (!['live', 'simulate'].includes(v.mode)) throw new UsageError('--mode must be live or simulate');
  const need = (name) => { if (!v[name]) throw new UsageError(`${command} needs --${name}`); return v[name]; };
  const root = resolveRoot(v.root ? ['--root', v.root] : []);
  const config = loadConfig();
  const json = (value) => print(JSON.stringify(value, null, 2));
  const synthetic = () => buildCases(syntheticSpec(), syntheticText);
  const cases = () => (v.set ? readCases(privateDir(root, v.set)) : synthetic().map((b) => b.item));
  const store = () => privateDir(root, v.store ?? 'reports/qa-benchmark');
  const gateway = () => vercelGateway(config.provider, { key: env[config.provider.key_env], fetchImpl });

  switch (command) {
    case 'plan': return json(plan(config, cases()));
    case 'hash': return json({ config_sha256: config.sha256, prompt_sha256: config.prompt_sha256 });
    case 'build': {
      const file = path.resolve(need('spec'));
      const out = privateDir(root, need('set'));
      const built = buildCases(JSON.parse(fs.readFileSync(file, 'utf8')), (name) => fs.readFileSync(path.resolve(path.dirname(file), name), 'utf8'));
      writeCases(out, built);
      const count = (fn) => built.reduce((all, b) => { const k = fn(b.ref); all[k] = (all[k] ?? 0) + 1; return all; }, {});
      return json({ cases: built.length, by_kind: count((r) => `${r.split}/${r.kind}`), by_dossier: count((r) => `${r.split}/${r.dossier}`), without_human_approval: built.filter((b) => !b.ref.adjudication.approved_by).length });
    }
    case 'simulate': {
      const result = await run({ config, cases: cases(), split: v.split, provider: alwaysPass(), store: store(), mode: 'simulate', modelIds: v.model ?? null });
      return json(result);
    }
    case 'pin': return json(resolveModels(config.models, await gateway().catalog()));
    case 'run': {
      if (!v.live) throw new UsageError('run sends data to a provider and needs --live; use plan or simulate to stay offline');
      need('set');
      const result = await run({ config, cases: cases(), split: v.split, provider: gateway(), store: store(), mode: 'live', modelIds: v.model ?? null });
      json(result);
      if (result.stopped) throw new Refused('stopped', result.stopped);
      return undefined;
    }
    case 'score': {
      const references = v.set ? readReferences(privateDir(root, v.set)) : synthetic().map((b) => b.ref);
      const runs = readRuns(path.join(store(), v.mode), need('run'));
      if (runs.some((r) => r.manifest.config_sha256 !== config.sha256 || r.manifest.split !== v.split)) throw new Refused('mismatch', 'a run used another configuration or split');
      const rulings = v.rulings ? JSON.parse(fs.readFileSync(v.rulings, 'utf8')) : {};
      const result = await score({ config, cases: cases(), references, results: runs.flatMap((r) => r.results), split: v.split, rulings });
      return v.public ? print(publicSummary(result)) : json(result);
    }
    default: throw new UsageError(`unknown command "${command}"`);
  }
}

if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { await main(process.argv.slice(2)); } catch (error) {
    if (error instanceof UsageError) { console.error(`${error.message}\n\n${USAGE}`); process.exitCode = 2; }
    else { console.error(`${error instanceof Refused ? error.code : 'error'}: ${error.message}`); process.exitCode = 1; }
  }
}
