// Command line for the review ledger (#44). Offline by default: it calls no model and starts no agent.
// Run it from a trusted checkout of main, never from the branch under review.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { resolveRoot } from '../lib/repo-root.mjs';
import { EvidenceStore } from './evidence.mjs';
import { repository } from './git.mjs';
import { Ledger, publicSummary, Refused } from './ledger.mjs';
import { buildPacket, verifyPacket, writePacket } from './packet.mjs';
import { loadPolicy } from './policy.mjs';
import { regressionMarkdown, regressionReport } from './regression.mjs';
import { report } from './review.mjs';

const USAGE = `Usage: pnpm qa <command> [options]

  authorize   --pr N --issue N --actor LOGIN
  packet      --pr N --out DIR [--issue N] [--base SHA --head SHA] [--no-ledger] [--text-copies]
              [--prior FILE]                  start from a review of the published dossier
  verify      --dir DIR                       is a written packet still unchanged?
  start       --pr N --packet ID --mode dry-run|manual|api --reserve JSON [--retry]
  record      --pr N --review FILE [--usage JSON]
  fail        --pr N --reason timeout|missing|cancelled [--usage JSON]
  decide      --pr N --actor LOGIN --decision accept|reject --head SHA --reference URL [--accept-finding ID ...]
  status      --pr N [--public]
  regression  --pr N | --review FILE --review FILE ...   [--json]
  schema                                      JSON Schema of a review, for tools with structured output
  evidence    --find SOURCE | --add FILE --meta JSON

Common: --store DIR (default reports/qa), --current-head SHA (default: ask the Git remote), --root DIR
JSON for --reserve and --usage: {"input":0,"cached":0,"output":0,"cents":0,"seconds":0}
Exit codes: 0 ok, 1 refused or failed, 2 usage error.`;

const text = { type: 'string' };
const flag = { type: 'boolean', default: false };
class UsageError extends Error {}

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, allowPositionals: true, options: {
      root: text, store: text, pr: text, issue: text, actor: text, out: text, base: text, head: text, dir: text, packet: text, mode: text,
      reserve: text, usage: text, review: { ...text, multiple: true }, reason: text, decision: text, reference: text, 'current-head': text,
      'accept-finding': { ...text, multiple: true }, find: text, add: text, meta: text, prior: text,
      'no-ledger': flag, 'text-copies': flag, retry: flag, public: flag, json: flag,
    } });
  } catch (error) { throw new UsageError(error.message); }
  const { values: v, positionals: [command, ...rest] } = parsed;
  if (rest.length) throw new UsageError(`unexpected argument "${rest[0]}"`);
  const need = (name) => { if (v[name] === undefined) throw new UsageError(`${command} needs --${name}`); return v[name]; };
  const number = (name) => { const n = Number(need(name)); if (!Number.isSafeInteger(n) || n < 1) throw new UsageError(`--${name} must be a positive number`); return n; };
  const json = (name) => { try { return JSON.parse(need(name)); } catch (error) { if (error instanceof UsageError) throw error; throw new UsageError(`--${name} is not valid JSON`); } };
  const print = (value) => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));

  const root = resolveRoot(v.root ? ['--root', v.root] : []);
  const repo = repository(root);
  const policy = loadPolicy();
  // Reviews and source texts must not end up in the public repository.
  const privateDir = (dir) => {
    const target = path.resolve(root, dir);
    const inside = !path.relative(root, target).startsWith('..') && !path.isAbsolute(path.relative(root, target));
    if (inside && !repo.ignored(path.join(target, 'x'))) throw new Refused('not-private', `${dir} is inside the repository and not ignored by Git`);
    return target;
  };
  const store = privateDir(v.store ?? 'reports/qa');
  const ledger = new Ledger(store, policy, { repo });
  const evidence = new EvidenceStore(path.join(store, 'evidence'), { maxAgeDays: policy.evidence_status_max_age_days });
  const currentHead = (pr) => v['current-head'] ?? repo.currentHead(pr);

  switch (command) {
    case 'authorize':
      ledger.authorize({ actor: need('actor'), issue: number('issue'), pr: number('pr') });
      return print(ledger.view(number('pr')).state);
    case 'packet': {
      const pr = number('pr');
      const out = privateDir(need('out'));
      if (v.head && !v.base) throw new UsageError('--head needs --base');
      const commits = v.head ? { base: v.base, head: v.head, mainMoved: null } : repo.pullRequest(pr, { base: v.base });
      const offLedger = v['no-ledger'];
      const issue = offLedger ? number('issue') : ledger.view(pr).issue;
      const prior = v.prior ? Ledger.priorReview(fs.readFileSync(v.prior, 'utf8'), policy) : null;
      const built = buildPacket({ repo, policy, issue, pr, base: commits.base, head: commits.head, evidence, ...(offLedger ? { previous: prior } : { round: ledger.nextRound(pr), previous: ledger.previous(pr) ?? prior }) });
      if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Refused('exists', `${out} is not empty; every packet needs a new directory`);
      const registered = offLedger ? 'not in the ledger' : ledger.register(built, prior);
      const bytes = writePacket(out, built, { evidence, textCopies: v['text-copies'] });
      return print({ packet_id: built.packet.packet_id, base: commits.base, head: commits.head, round: built.packet.round, ledger: registered, claims: built.packet.claims.length, carried: built.packet.carried_from_previous_review.length, files: Object.fromEntries(Object.entries(built.packet.files).map(([k, f]) => [k, f.length])), bytes, main_moved_since_base: commits.mainMoved });
    }
    case 'verify': {
      const changed = verifyPacket(need('dir'));
      if (changed.length) throw new Refused('changed', `changed since it was written: ${changed.join(', ')}`);
      return print('unchanged');
    }
    case 'start': {
      const pr = number('pr');
      return print(ledger.start({ pr, packetId: need('packet'), mode: need('mode'), reserve: json('reserve'), currentHead: currentHead(pr), retry: v.retry }));
    }
    case 'record': {
      const pr = number('pr');
      const [file] = need('review');
      const { status, outcome, errors, warnings } = ledger.record({ pr, text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, currentHead: currentHead(pr), actual: v.usage ? json('usage') : null });
      print({ status, outcome, errors, warnings, state: ledger.view(pr).state });
      process.exitCode = status === 'valid' ? 0 : 1;
      return;
    }
    case 'fail':
      ledger.fail({ pr: number('pr'), reason: need('reason'), actual: v.usage ? json('usage') : null });
      return print(ledger.view(number('pr')).state);
    case 'decide': {
      const pr = number('pr');
      ledger.decide({ actor: need('actor'), pr, decision: need('decision'), head: need('head'), currentHead: currentHead(pr), findings: v['accept-finding'], reference: need('reference') });
      return print(ledger.view(pr).state);
    }
    case 'status': {
      const view = ledger.view(number('pr'), { currentHead: currentHead(number('pr')) });
      return print(v.public ? publicSummary(view) : view);
    }
    case 'regression': {
      const reports = v.review ? v.review.map((f) => report.parse(JSON.parse(fs.readFileSync(f, 'utf8')))) : ledger.history(number('pr'));
      if (!reports.length) throw new Refused('missing', 'there is no recorded review yet');
      const result = regressionReport(reports, repo);
      return print(v.json ? result : regressionMarkdown(result));
    }
    case 'schema':
      return print(z.toJSONSchema(report));
    case 'evidence':
      return print(v.add ? evidence.add(v.add, json('meta')) : evidence.find(need('find')));
    default:
      throw new UsageError(command ? `unknown command "${command}"` : 'no command given');
  }
}

try {
  await main(process.argv.slice(2));
} catch (error) {
  if (error instanceof UsageError) { console.error(`${error.message}\n\n${USAGE}`); process.exitCode = 2; }
  else { console.error(`${error instanceof Refused ? error.code : 'error'}: ${error.message}`); process.exitCode = 1; }
}
