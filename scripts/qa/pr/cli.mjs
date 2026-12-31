// Review of one pull request (#44): packet out, returned review in, finding-by-finding comparison. It calls no model and
// starts no agent. Run it from a trusted checkout of main, never from the branch under review.
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { privateDir } from '../benchmark/cli.mjs';
import { loadConfig, Refused } from '../benchmark/config.mjs';
import { pubmed } from '../benchmark/literature.mjs';
import { repository } from '../git.mjs';
import { report } from '../review.mjs';
import { publishedAt, sealedPublications } from '../round/cli.mjs';
import { Ledger, publicSummary } from './ledger.mjs';
import { buildPacket, verifyPacket, writePacket } from './packet.mjs';
import { regressionMarkdown, regressionReport } from './regression.mjs';

const USAGE = `Usage: pnpm qa:pr <command> [options]

  packet      --pr N --issue N --out DIR [--base SHA --head SHA] [--prior FILE] [--texts] [--text-copies]
              --prior: start from a review of the published dossier
              --texts: add public source texts from the literature store of qa:benchmark
  verify      --dir DIR                       is a written packet still unchanged?
  record      --pr N --review FILE
  regression  --pr N | --review FILE --review FILE ...   [--json]
  status      --pr N [--public]
  decide      --pr N --actor LOGIN --decision accept|reject --head SHA --reference URL [--accept-finding ID ...]

Common: --store DIR (default reports/qa-pr), --current-head SHA (default: ask the Git remote), --root DIR
Exit codes: 0 ok, 1 refused or failed, 2 usage error.`;

const text = { type: 'string' };
const flag = { type: 'boolean', default: false };
class UsageError extends Error {}

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, allowPositionals: true, options: {
      root: text, store: text, pr: text, issue: text, actor: text, out: text, base: text, head: text, dir: text, prior: text,
      review: { ...text, multiple: true }, decision: text, reference: text, 'current-head': text, 'accept-finding': { ...text, multiple: true },
      texts: flag, 'text-copies': flag, public: flag, json: flag,
    } });
  } catch (error) { throw new UsageError(error.message); }
  const { values: v, positionals: [command, ...rest] } = parsed;
  if (rest.length) throw new UsageError(`unexpected argument "${rest[0]}"`);
  const need = (name) => { if (v[name] === undefined) throw new UsageError(`${command} needs --${name}`); return v[name]; };
  const number = (name) => { const n = Number(need(name)); if (!Number.isSafeInteger(n) || n < 1) throw new UsageError(`--${name} must be a positive number`); return n; };
  const print = (value) => console.log(typeof value === 'string' ? value : JSON.stringify(value, null, 2));

  const root = resolveRoot(v.root ? ['--root', v.root] : []);
  const repo = repository(root);
  const ledger = new Ledger(privateDir(root, v.store ?? 'reports/qa-pr'), { owner: loadConfig().owner, repo });
  const currentHead = (pr) => v['current-head'] ?? repo.currentHead(pr);

  switch (command) {
    case 'packet': {
      const pr = number('pr'), issue = number('issue'), out = privateDir(root, need('out'));
      if (v.head && !v.base) throw new UsageError('--head needs --base');
      const { base, head, mainMoved } = v.head ? { base: v.base, head: v.head, mainMoved: null } : repo.pullRequest(pr, { base: v.base });
      const prior = v.prior ? Ledger.priorReview(fs.readFileSync(v.prior, 'utf8')) : null;
      const sealed = sealedPublications(root, privateDir(root, 'reports/qa-benchmark'), (commit) => publishedAt(root, commit));
      const built = buildPacket({ repo, issue, pr, base, head, round: ledger.nextRound(pr), previous: ledger.previous(pr) ?? prior, sealed });
      if (fs.existsSync(out) && fs.readdirSync(out).length) throw new Refused('exists', `${out} is not empty; every packet needs a new directory`);
      const texts = [];
      if (v.texts) {
        const { document } = pubmed({ dir: path.join(privateDir(root, 'reports/qa-benchmark'), 'literature') });
        for (const pmid of new Set(built.packet.claims.map((c) => c.source?.pmid).filter(Boolean))) texts.push(await document(`pmid:${pmid}`));
      }
      const registered = ledger.register(built, prior);
      const bytes = writePacket(out, built, { texts: texts.filter(Boolean), textCopies: v['text-copies'] });
      const { packet } = built;
      return print({ packet_id: packet.packet_id, base, head, round: packet.round, ledger: registered, claims: packet.claims.length, carried: packet.carried_from_previous_review.length, texts: texts.filter(Boolean).length, files: Object.fromEntries(Object.entries(packet.files).map(([k, f]) => [k, f.length])), bytes, main_moved_since_base: mainMoved, sealed_statements: { left_out: built.sealed.unchanged, changed_by_this_pr: built.sealed.changed } });
    }
    case 'verify': {
      const changed = verifyPacket(need('dir'));
      if (changed.length) throw new Refused('changed', `changed since it was written: ${changed.join(', ')}`);
      return print('unchanged');
    }
    case 'record': {
      const pr = number('pr'), [file] = need('review');
      const { status, outcome, errors, warnings } = ledger.record({ pr, text: fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null, currentHead: currentHead(pr) });
      print({ status, outcome, errors, warnings, state: ledger.view(pr).state });
      process.exitCode = status === 'valid' ? 0 : 1;
      return;
    }
    case 'regression': {
      const reports = v.review ? v.review.map((f) => report.parse(JSON.parse(fs.readFileSync(f, 'utf8')))) : ledger.history(number('pr'));
      if (!reports.length) throw new Refused('missing', 'there is no recorded review yet');
      const result = regressionReport(reports, repo);
      return print(v.json ? result : regressionMarkdown(result));
    }
    case 'status': {
      const view = ledger.view(number('pr'), { currentHead: currentHead(number('pr')) });
      return print(v.public ? publicSummary(view) : view);
    }
    case 'decide': {
      const pr = number('pr');
      ledger.decide({ actor: need('actor'), pr, decision: need('decision'), head: need('head'), currentHead: currentHead(pr), findings: v['accept-finding'], reference: need('reference') });
      return print(ledger.view(pr).state);
    }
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
