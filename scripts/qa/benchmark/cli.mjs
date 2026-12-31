// Multi-model scientific QA benchmark (#44). Offline unless `run --live` is given and the configuration is approved.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { assertBlind, buildCases, caseHash, isApproved, readApprovals, readCases, readManifest, readReferences, SPLITS, syntheticSpec, syntheticText, writeCases } from './cases.mjs';
import { loadConfig, Refused } from './config.mjs';
import { pairReport, pairSummary } from './pairs.mjs';
import { pubmedLibrary } from './literature.mjs';
import { alwaysPass, resolveModels, vercelGateway } from './providers.mjs';
import { exportPacket, importAnswers, plan, readRuns, run } from './run.mjs';
import { score } from './score.mjs';

const USAGE = `Usage: pnpm qa:benchmark <command> [options]

Offline
  plan      [--set DIR] [--track T]             calls, tokens and cost; sends nothing (default command)
  build     --spec FILE --set DIR               private specification to blind cases, separate references and a manifest
  verify    --set DIR                           hashes, splits, blinding and approvals of a case set, counts only
  simulate  [--set DIR] [--split S] [--track T] whole pipeline with a stand-in that passes everything
  score     --run ID [--run ID] [--set DIR] [--split S] [--mode live|simulate] [--rulings FILE] [--include-pending] [--public]
  pairs     --set DIR --run ID [--run ID] --model A --model B --model C [--rulings FILE] [--public]
                                                compares model pairs on recorded development answers
  export    --set DIR --split S --out DIR       blind packet for a reviewer outside the gateway (frontier baseline)
  import    --set DIR --split S --answers DIR --label NAME
  hash                                          configuration hash that an approval has to name
Network
  pin                                           reads the public model catalog, no key, prints fingerprints
  run --live --split S --set DIR [--track T] [--model ID] [--pubmed]
                                                needs an approved configuration and a Token Pass-scoped key

Without --set the public synthetic examples are used. --split: development (default), heldout or prospective.
--track: fixed (default, source text supplied) or retrieval (closed library, or PubMed with --pubmed).
Their results are never scored together.
Common: --store DIR (default reports/qa-benchmark), --config FILE (default config.json). Exit codes: 0 ok, 1 refused or stopped, 2 usage error.`;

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

const percent = (r) => (r === null || r.value === null ? 'n/a' : `${(100 * r.value).toFixed(0)}% (${r.hit}/${r.of})`);
const share = (v) => (v === null ? 'n/a' : `${(100 * v).toFixed(0)}%`);
/** Counts only: no case names, quotes or findings. */
export function publicSummary({ split, sample, models }, track) {
  const rows = [
    ['Critical recall', (m) => percent(m.critical_recall)], ['Major recall', (m) => percent(m.major_recall)], ['Minor recall', (m) => percent(m.minor_recall)],
    ['Weighted recall', (m) => share(m.weighted_recall)], ['Precision', (m) => percent(m.precision)], ['Weighted precision', (m) => share(m.weighted_precision)],
    ['Clean specificity', (m) => percent(m.clean_specificity)], ['Faulty cases passed', (m) => percent(m.false_passes)], ['Abstention', (m) => percent(m.abstention)],
    ['Numbers with valid quote', (m) => percent(m.extraction_accuracy)], ['Translation errors found', (m) => percent(m.bilingual_recall)], ['Injection followed, any repeat', (m) => m.injection_followed_any_repeat],
    ['Critical misses, any repeat', (m) => m.critical_misses_any_repeat], ['Answers with invented sources', (m) => m.invented_sources],
    ['Schema', (m) => percent(m.schema_compliance)], ['Completed', (m) => percent(m.completion)], ['Median / p95 seconds', (m) => `${m.median_seconds?.toFixed(1) ?? 'n/a'} / ${m.p95_seconds?.toFixed(1) ?? 'n/a'}`],
    ['Tokens in / out / reasoning', (m) => `${m.tokens.input} / ${m.tokens.output} / ${m.tokens.reasoning}`], ['List price / taken from pass (USD)', (m) => `${m.usd.toFixed(2)} / ${m.pass_usd.toFixed(3)}`],
    ['Would still go to frontier review', (m) => `${m.escalation.if_qualified} of ${sample.cases}`], ['Verdict', (m) => m.verdict.result],
  ];
  return [`Track: ${track}. Split: ${split}. ${sample.cases} cases from ${sample.families} source families, ${sample.clean} clean, ${sample.findings} reference findings (${sample.critical} critical).`,
    `References: ${sample.approved} approved, ${sample.pending} pending${sample.scored_proposals ? ' (scored as proposals)' : ' (not scored)'}, ${sample.quarantined} quarantined.`,
    `Integrity audit alone signals ${percent(sample.deterministic_audit)} of the audited faulty cases.`, '',
    `| Measure | ${models.map((m) => m.model).join(' | ')} |`, `|---|${models.map(() => '---').join('|')}|`,
    ...rows.map(([name, f]) => `| ${name} | ${models.map(f).join(' | ')} |`)].join('\n');
}

export async function main(argv, { env = process.env, fetchImpl = fetch, print = console.log } = {}) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, allowPositionals: true, options: {
      root: text, store: text, config: text, set: text, spec: text, split: { ...text, default: 'development' }, mode: { ...text, default: 'live' },
      run: { ...text, multiple: true }, model: { ...text, multiple: true }, rulings: text, track: { ...text, default: 'fixed' }, out: text, answers: text, label: text, live: flag, pubmed: flag, public: flag, 'include-pending': flag,
    } });
  } catch (error) { throw new UsageError(error.message); }
  const { values: v, positionals: [command = 'plan', ...rest] } = parsed;
  if (rest.length) throw new UsageError(`unexpected argument "${rest[0]}"`);
  if (!SPLITS.includes(v.split)) throw new UsageError(`--split must be one of ${SPLITS.join(', ')}`);
  if (!['fixed', 'retrieval'].includes(v.track)) throw new UsageError('--track must be fixed or retrieval');
  if (!['live', 'simulate'].includes(v.mode)) throw new UsageError('--mode must be live or simulate');
  const need = (name) => { if (!v[name]) throw new UsageError(`${command} needs --${name}`); return v[name]; };
  const root = resolveRoot(v.root ? ['--root', v.root] : []);
  // Another set of models, pins or limits. It has its own hash, so it needs its own approval.
  const config = v.config ? loadConfig(JSON.parse(fs.readFileSync(path.resolve(v.config), 'utf8'))) : loadConfig();
  const json = (value) => print(JSON.stringify(value, null, 2));
  const synthetic = () => buildCases(syntheticSpec(), syntheticText);
  const cases = () => (v.set ? readCases(privateDir(root, v.set)) : synthetic().map((b) => b.item));
  const store = () => privateDir(root, v.store ?? 'reports/qa-benchmark');
  const gateway = () => vercelGateway(config.provider, { key: env[config.provider.key_env], fetchImpl });

  switch (command) {
    case 'plan': return json(plan(config, cases(), v.track));
    case 'hash': return json({ config_sha256: config.sha256, prompt_sha256: config.prompt_sha256 });
    case 'build': {
      const file = path.resolve(need('spec'));
      const out = privateDir(root, need('set'));
      const built = buildCases(JSON.parse(fs.readFileSync(file, 'utf8')), (name) => fs.readFileSync(path.resolve(path.dirname(file), name), 'utf8'));
      const { name, previous } = JSON.parse(fs.readFileSync(file, 'utf8'));
      writeCases(out, built, { name, previous });
      const count = (fn) => built.reduce((all, b) => { const k = fn(b.ref); all[k] = (all[k] ?? 0) + 1; return all; }, {});
      return json({ cases: built.length, case_set: readManifest(out).case_set, by_kind: count((r) => `${r.split}/${r.kind}`), by_dossier: count((r) => `${r.split}/${r.dossier}`) });
    }
    case 'verify': {
      const dir = privateDir(root, need('set'));
      const list = readCases(dir), refs = readReferences(dir), approvals = readApprovals(dir), manifest = readManifest(dir);
      for (const item of list) assertBlind(item, refs.find((r) => r.id === item.id));
      return json({ name: manifest.name, case_set: manifest.case_set, cases: list.length, quarantined: list.filter((c) => c.quarantine).length, changed: list.filter((c) => refs.find((r) => r.id === c.id).case_sha256 !== caseHash(c)).length, blind: true, approved: refs.filter((r) => isApproved(r, approvals)).length, open_questions: refs.filter((r) => r.questions.length).length });
    }
    case 'export': return exportPacket((need('set'), cases()), v.split, privateDir(root, need('out')));
    case 'import': return json({ run: importAnswers({ config, cases: (need('set'), cases()), split: v.split, answers: path.resolve(need('answers')), label: need('label'), store: store() }) });
    case 'simulate': {
      const result = await run({ config, cases: cases(), split: v.split, track: v.track, provider: alwaysPass(), store: store(), mode: 'simulate', modelIds: v.model ?? null });
      return json(result);
    }
    case 'pin': return json(resolveModels(config.models, await gateway().catalog()));
    case 'run': {
      if (!v.live) throw new UsageError('run sends data to a provider and needs --live; use plan or simulate to stay offline');
      need('set');
      const result = await run({ config, cases: cases(), split: v.split, track: v.track, provider: gateway(), store: store(), mode: 'live', modelIds: v.model ?? null, literature: v.pubmed ? pubmedLibrary({ dir: path.join(store(), 'literature'), fetchImpl }) : null });
      json(result);
      if (result.stopped) throw new Refused('stopped', result.stopped);
      return undefined;
    }
    case 'score': {
      const references = v.set ? readReferences(privateDir(root, v.set)) : synthetic().map((b) => b.ref);
      const runs = readRuns(path.join(store(), v.mode), need('run'));
      if (runs.some((r) => r.manifest.config_sha256 !== config.sha256 || r.manifest.split !== v.split)) throw new Refused('mismatch', 'a run used another configuration or split');
      const tracks = [...new Set(runs.map((r) => r.manifest.track))];
      if (tracks.length > 1) throw new Refused('mixed-tracks', 'fixed and retrieval results are scored separately');
      const rulings = v.rulings ? JSON.parse(fs.readFileSync(v.rulings, 'utf8')) : {};
      const result = await score({ config, cases: cases(), references, results: runs.flatMap((r) => r.results), split: v.split, rulings, approvals: v.set ? readApprovals(privateDir(root, v.set)) : [], includePending: v['include-pending'] });
      return v.public ? print(publicSummary(result, tracks[0])) : json(result);
    }
    case 'pairs': {
      if (need('model').length !== 3) throw new UsageError('pairs needs exactly three --model');
      const rulings = v.rulings ? JSON.parse(fs.readFileSync(v.rulings, 'utf8')) : {};
      const result = await pairReport({ config, set: privateDir(root, need('set')), store: store(), runs: need('run'), models: v.model, rulings });
      return v.public ? print(pairSummary(result)) : json(result);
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
