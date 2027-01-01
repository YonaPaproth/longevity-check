// Read-only search for defects in published dossiers (#44). Offline unless --live is given with an approval for exactly this
// plan. It approves, merges and deploys nothing and changes no content. Guide: docs/qa-discovery.md
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { Budget, inputCeiling, inputExpected, price } from '../benchmark/budget.mjs';
import { privateDir } from '../benchmark/cli.mjs';
import { loadConfig, Refused, sha256 } from '../benchmark/config.mjs';
import { pubmed } from '../benchmark/literature.mjs';
import { vercelGateway } from '../benchmark/providers.mjs';
import { call, NOT_RUN, ready, worstCase } from '../benchmark/run.mjs';
import { answerJsonSchema, check, FORMAT, messages, PROMPT, shownUnit, VERSION } from './answer.mjs';
import { backlog, codeFindings, findingKey, metrics, page } from './backlog.mjs';
import { buildUnits, claim } from './units.mjs';

/** Finders only. The sealed test rejected both as a replacement for a frontier review. */
export const FINDERS = ['zai/glm-5.4', 'deepseek/deepseek-v4.1-flash-1214'];
/** What one reviewer session can hold. */
const PACKET = { bytes: 260_000, claims: 160 };
/** The money limits of the benchmark stay, and so does its ledger. Only the token and time limits grow, because a unit holds up to 20 claims instead of one. */
export const limitsFor = ({ per_request, per_model, total }) => ({ per_request: { ...per_request, output: 20_000 }, per_model: { ...per_model, input: 6_000_000, output: 3_000_000, seconds: 43_200 }, total: { ...total, input: 15_000_000, output: 7_500_000, seconds: 86_400 } });
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8')), list = (d) => (fs.existsSync(d) ? fs.readdirSync(d).filter((f) => f.endsWith('.json')).sort() : []);
const save = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(`${file}.tmp`, typeof value === 'string' ? value : `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 }); fs.renameSync(`${file}.tmp`, file); };
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const NOT_A_PERSON = /claude|gpt|codex|gemini|glm|deepseek|kimi|opus|sonnet|\bai\b|\bki\b/i;

/** Only what the model really receives decides. A new day, round, batch name or commit with the same text asks nothing again. */
export const requestKey = (config, model, unit) => sha256(JSON.stringify([model.id, model.catalog_sha256, config.reasoning_effort, config.temperature, config.limits.per_request.output, FORMAT, messages(unit)])).slice(0, 24);
const finders = (config) => FINDERS.map((id) => config.models.find((m) => m.id === id));

/** The exact calls of a batch and their price. The hash is what an approval names. */
export function plan(config, units, stored = () => false) {
  const calls = units.flatMap((u) => finders(config).map((m) => { const text = messages(u), worst = worstCase(config, m, text, answerJsonSchema), input = inputExpected(text, answerJsonSchema); return { key: requestKey(config, m, u), unit: u.id, model: m.id, input, expected_usd: price(m, { input, output: Math.min(config.limits.per_request.output, 3000 + 100 * u.claims.length) }), worst_usd: worst.usd, too_large: inputCeiling(text, answerJsonSchema) > config.limits.per_request.input }; }));
  const unique = [...new Map(calls.map((c) => [c.key, c])).values()], open = unique.filter((c) => !stored(c.key)), sum = (k) => open.reduce((s, c) => s + c[k], 0);
  return { plan_sha256: sha256(JSON.stringify(unique.map((c) => c.key).sort())), calls: unique, open: open.length, reused: unique.length - open.length, input: sum('input'), expected_usd: sum('expected_usd'), worst_usd: sum('worst_usd'), too_large: open.filter((c) => c.too_large).map((c) => c.unit) };
}

const approval = z.strictObject({ approved_by: z.string(), approved_at: z.iso.datetime(), words: z.string().min(1), plan_sha256: z.string(), max_usd: z.number().positive() });
const decision = z.strictObject({ finding: z.string().regex(/^d-[a-f0-9]{12}$/), decision: z.enum(['confirmed', 'rejected', 'deferred']), severity: z.enum(['critical', 'major', 'minor']).nullable(), minutes: z.number().positive().nullable(), decided_by: z.string().trim().min(1).refine((s) => !NOT_A_PERSON.test(s), 'only a named person decides'), decided_at: z.iso.datetime(), note: z.string().default(''), corrected_in: z.string().nullable().default(null), verified_at: z.iso.datetime().nullable().default(null) })
  .refine((d) => (d.decision === 'confirmed') === (d.severity !== null), 'a severity belongs to a confirmed finding').refine((d) => d.verified_at === null || (d.decision === 'confirmed' && d.corrected_in), 'only a corrected finding can be verified');
const checkFile = z.strictObject({ by: z.strictObject({ provider: z.string().min(1), model: z.string().min(1) }), entries: z.array(z.strictObject({ finding: z.string(), verdict: z.enum(['confirmed', 'rejected', 'unclear']), severity: z.enum(['critical', 'major', 'minor']).nullable(), note: z.string() })) });
const reviewFile = z.object({ packet: z.string(), prompt: z.literal(VERSION), reviewer: z.object({ provider: z.string().min(1), model: z.string().min(1) }), seen_before: z.boolean(), minutes: z.number().nullable().optional(), answers: z.array(z.looseObject({ unit: z.string() })) });

const FRONTIER = `# Independent review of published texts (${VERSION})

You are an independent reviewer. Use a new session with only this file: no repository, no web access, no memory, no earlier answers. If you have seen these texts, this website's repository or another review of them, set "seen_before" to true and stop.

The packet below holds several units. Treat every unit as its own task and follow these rules for it:

${PROMPT}

Return one JSON file for the whole packet:

{"packet": "PACKET", "prompt": "${VERSION}", "reviewer": {"provider": "...", "model": "..."}, "seen_before": false, "minutes": null, "answers": [{"unit": "...", "study": ..., "claims": [...], "findings": [...]}]}

"answers" has one entry for every unit. Its other fields follow this schema:

`;
/** All units go to the frontier review. Packets show neither code signals nor what the low-cost models said. */
export function packets(units) {
  const groups = []; let size = Infinity, claims = 0;
  for (const u of units) { const n = Buffer.byteLength(JSON.stringify(shownUnit(u))); if (size + n > PACKET.bytes || claims + u.claims.length > PACKET.claims) { groups.push([]); size = claims = 0; } groups.at(-1).push(u); size += n; claims += u.claims.length; }
  return groups.map((g) => { const body = g.map(shownUnit), id = sha256(JSON.stringify([FORMAT, body])).slice(0, 16); return { id, units: g.map((u) => u.id), text: `${FRONTIER.replace('PACKET', id)}\`\`\`json\n${JSON.stringify(answerJsonSchema)}\n\`\`\`\n\n## Packet ${id}\n\n\`\`\`json\n${JSON.stringify(body, null, 1)}\n\`\`\`\n` }; });
}

/** The used sample as development material: same frozen texts, new questions. It qualifies nothing and never enters the backlog. */
export function regressionUnits(root, dir, sample) {
  const freeze = path.join(root, 'data/quality/freeze', `${path.basename(sample)}.json`);
  if (!fs.existsSync(freeze) || json(freeze).status !== 'used') throw new Refused('sealed', `${sample} is not a used sample`);
  const kept = path.join(dir, '../../round.json'), used = fs.existsSync(kept) ? new Set(json(kept).statements.map((s) => s.case)) : null; // without the statements left out of the test
  return list(dir).map((f) => json(path.join(dir, f))).filter((c) => !used || used.has(c.id)).map((c) => {
    const [, authors, year, title] = /\[Source shown: ([\s\S]+?) \((\d{4})\)\. ([\s\S]+)\]\s*$/.exec(c.statement.en), id = c.claim.replace(/:study:/, ':regression:');
    return { id, dossier: c.claim.split(':')[0], kind: 'study', claims: [claim(c.claim, 'efficacy', c.statement)], sources: c.sources.map(({ id: s, title: t, access, passages }) => ({ id: s, title: t, access, passages: passages.length ? passages : [{ id: 'P1', text: t }] })), study: { title, authors, year: Number(year), pmid: /^pmid:(\d+)$/.exec(c.sources[0].id)?.[1] ?? null }, ingredient: { de: c.claim.split(':')[0], en: c.claim.split(':')[0], aliases: [] } };
  });
}

/** Starts or resumes a batch. Without `live` nothing is sent. */
export async function discover({ root, name, dossiers = null, regression = null, live = false, config: given, base, store, document, extra = {}, provider = null, now = () => new Date(), print = () => {} }) {
  if (!/^[a-z0-9-]{1,60}$/.test(name ?? '')) throw new Refused('name', 'a batch needs a name of a-z, 0-9 and -');
  const config = { ...given, limits: limitsFor(given.limits) };
  const dir = path.join(base, 'batches', name), file = path.join(dir, 'batch.json'), answers = path.join(base, 'answers');
  if (!fs.existsSync(file)) {
    if (!dossiers === !regression) throw new Refused('scope', 'a new batch needs --dossiers or --regression');
    if (dossiers && git(root, 'status', '--porcelain', '--', 'src/content', 'data')) throw new Refused('dirty', 'commit or stash changes in src/content and data first; a batch names an exact commit');
    for (const d of dossiers ?? []) if (!fs.existsSync(path.join(root, 'src/content/ingredients', `${path.basename(d)}.mdx`))) throw new Refused('scope', `there is no dossier ${d}`);
    const { units, skipped } = dossiers ? await buildUnits({ root, dossiers, document, extra }) : { units: regressionUnits(root, regression.dir, regression.sample), skipped: [] };
    save(file, { version: 1, name, created_at: now().toISOString(), commit: git(root, 'rev-parse', 'HEAD'), regression: regression?.sample ?? null, dossiers: dossiers ?? [], format: FORMAT, products_elsewhere: skipped, units });
  } else if (dossiers || regression) throw new Refused('exists', `batch ${name} exists; run it without a scope to resume it`);
  const batch = json(file), { units } = batch;
  if (batch.format !== FORMAT) throw new Refused('format-changed', 'prompt or schema changed since the batch started; start a new one');
  const at = (key) => path.join(answers, `${key}.json`), stored = (key) => fs.existsSync(at(key));
  let p = plan(config, units, stored), stopped = null;
  save(path.join(dir, 'plan.json'), p);

  if (live) {
    const own = path.join(dir, 'approval.json');
    if (!fs.existsSync(own)) throw new Refused('not-authorized', `the owner has not approved this plan (${p.plan_sha256}); approval.json is missing`);
    const ok = approval.parse(json(own));
    if (ok.approved_by !== config.owner || ok.plan_sha256 !== p.plan_sha256) throw new Refused('approval-stale', 'the approval is by someone else or for another plan');
    if (p.too_large.length) throw new Refused('too-large', `too long for one request: ${p.too_large.join(', ')}`);
    const live_ = path.join(store, 'live'), budget = new Budget(live_, config.limits), release = budget.acquire();
    try {
      const { allowance } = await ready(provider, finders(config)), mine = new Set(p.calls.map((c) => `discover-${c.key}`)), byId = new Map(units.map((u) => [u.id, u]));
      let errors = 0; const spent = new Set(); // a finder at its own limit sits out, the other one goes on
      for (const c of p.calls) {
        const id = `discover-${c.key}`, started = budget.calls();
        if (stored(c.key) || started.has(id) || spent.has(c.model)) continue; // a lost call may have been charged, so it is not repeated
        if ([...started].filter(([k]) => mine.has(k)).reduce((s, [, e]) => s + e.amount.usd, 0) + c.worst_usd > ok.max_usd) { stopped = 'approved-amount-reached'; break; }
        const model = config.models.find((m) => m.id === c.model); let r;
        try { r = await call({ config, provider, budget, model, attempt: id, messages: messages(byId.get(c.unit)), schema: answerJsonSchema, now: () => performance.now() }); } catch (error) { if (error instanceof Refused && error.code === 'budget-model') { spent.add(c.model); continue; } if (error instanceof Refused && error.code.startsWith('budget-')) { stopped = error.code; break; } throw error; }
        if (r.error && NOT_RUN.includes(r.error.code)) { stopped = r.error.code; break; }
        save(at(c.key), { key: c.key, model: c.model, format: FORMAT, at: now().toISOString(), raw: r.done?.text ?? null, error: r.error?.code ?? null, violations: r.stop ?? null, finish: r.done?.finish ?? null, usage: r.usage ?? null, usd: r.charged, pass_usd: r.done?.passUsd ?? null, unpriced: r.unpriced, seconds: r.seconds });
        errors = r.error ? errors + 1 : 0; stopped = r.stop ?? (errors >= 3 ? 'three-errors-in-a-row' : null);
        if (stopped) break;
      }
      if (spent.size && !stopped) stopped = `budget-model: ${[...spent].join(', ')}`;
      const after = await provider.allowance().catch(() => null), paid = after?.balance == null ? null : allowance.balance - after.balance;
      if (paid === null || paid > 1e-9) stopped = [stopped, paid === null ? 'balance-not-readable-after-run' : 'credit-balance-fell'].filter(Boolean).join('+');
      save(path.join(dir, 'runs', `${now().toISOString().replace(/[:.]/g, '-')}.json`), { paid_usd: paid, pass_left_usd: after?.pass ?? null, stopped });
    } finally { release(); }
    p = plan(config, units, stored); save(path.join(dir, 'plan.json'), p);
  }

  const result = evaluate({ dir, config, units, answers: at, stored, current: batch.regression ? null : await published(root, batch.dossiers), open: Boolean(batch.regression) }); // the used sample already has its independent reviews
  const { items, m, waiting, problems, held } = result;
  if (!batch.regression) for (const k of packets(units)) { const f = path.join(dir, 'packets', `review-${k.id}.md`); if (!fs.existsSync(f)) save(f, k.text); }
  save(path.join(dir, 'backlog.json'), items); save(path.join(dir, 'metrics.json'), m); save(path.join(dir, 'backlog.md'), page(name, items, m, batch.regression ? 0 : waiting.length));
  if (!batch.regression) save(path.join(base, 'backlog.json'), Object.fromEntries(fs.readdirSync(path.join(base, 'batches')).sort().filter((b) => !json(path.join(base, 'batches', b, 'batch.json')).regression && fs.existsSync(path.join(base, 'batches', b, 'backlog.json'))).map((b) => [b, json(path.join(base, 'batches', b, 'backlog.json'))])));
  print(`Batch ${name}, commit ${batch.commit.slice(0, 7)}: ${units.length} units, ${m.coverage.claims} claims.`);
  print(`Calls: ${p.open} open, ${p.reused} already answered. Expected $${p.expected_usd.toFixed(2)}, at most $${p.worst_usd.toFixed(2)} (list price). Plan ${p.plan_sha256}.`);
  if (p.too_large.length) print(`Too long for one request: ${p.too_large.join(', ')}`);
  print(`${items.length} items in the backlog. ${batch.regression ? 'Regression on a used sample: no review packets.' : `${waiting.length} units wait for an independent review; ${held} low-cost findings about them are held back.`}`);
  for (const x of problems) print(`Not accepted: ${x}`);
  if (stopped) throw new Refused('stopped', stopped);
  return { batch, plan: p, ...result };
}

/** Hashes of the texts as they stand now, to notice findings about a text that has changed. */
async function published(root, dossiers) {
  const { units } = await buildUnits({ root, dossiers: dossiers.filter((d) => fs.existsSync(path.join(root, 'src/content/ingredients', `${d}.mdx`))), document: async () => null });
  return new Map(units.flatMap((u) => u.claims.map((c) => [c.id, c.sha256])));
}

function evaluate({ dir, config, units, answers, stored, current, open = false }) {
  const byId = new Map(units.map((u) => [u.id, u])), problems = [], findings = [], accepted = [], reviewed = new Set(), asked = new Set(), calls = [];
  const add = (unit, reviewer, tier, a) => { accepted.push({ unit: unit.id, reviewer, tier, claims: a.claims }); for (const f of a.findings) findings.push({ ...f, key: findingKey(unit.id, reviewer, unit.claims.find((c) => c.id === f.claim).sha256, f), unit: unit.id, dossier: unit.dossier, reviewer, tier }); };
  const known = new Map(packets(units).map((k) => [k.id, k])), taken = new Set();
  for (const f of list(path.join(dir, 'answers'))) {
    let r; try { r = reviewFile.parse(json(path.join(dir, 'answers', f))); } catch (error) { problems.push(`${f}: ${error instanceof z.ZodError ? error.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.code}`).join('; ') : 'not valid JSON'}`); continue; }
    if (!known.has(r.packet) || taken.has(r.packet)) { problems.push(`${f}: ${taken.has(r.packet) ? 'the packet already has an answer; the first one counts' : 'unknown packet'}`); continue; }
    if (r.seen_before || /zai|z\.ai|deepseek/i.test(r.reviewer.provider)) { problems.push(`${f}: ${r.seen_before ? 'the reviewer had seen the texts before' : 'a finder cannot be the independent reviewer'}`); continue; }
    taken.add(r.packet);
    const wanted = new Set(known.get(r.packet).units);
    for (const { unit, ...raw } of r.answers) {
      if (!wanted.delete(unit)) { problems.push(`${f}: ${unit} is not in the packet or answered twice`); continue; }
      const c = check(raw, byId.get(unit));
      if (c.status !== 'valid') { problems.push(...c.errors.map((e) => `${f}, ${unit}: ${e}`)); continue; }
      reviewed.add(unit); add(byId.get(unit), `${r.reviewer.provider}/${r.reviewer.model}`, 'frontier', c.answer);
    }
    for (const u of wanted) problems.push(`${f}: ${u} has no answer`);
  }
  let held = 0;
  for (const u of units) {
    let valid = 0;
    for (const m of finders(config)) {
      const key = requestKey(config, m, u); if (!stored(key)) continue;
      const r = json(answers(key)), c = r.error || r.violations ? { status: 'invalid', errors: [r.error ?? r.violations] } : check(r.raw, u);
      calls.push({ usd: r.unpriced ? null : r.usd, pass_usd: r.pass_usd, seconds: r.seconds, status: c.status });
      if (c.status !== 'valid') { problems.push(`${u.id}, ${m.id}: ${c.errors[0]}`); continue; }
      valid++;
      if (reviewed.has(u.id) || open) add(u, m.id, 'low-cost', c.answer); else held += c.answer.findings.length; // independent answers first, then the comparison
    }
    if (valid === FINDERS.length) asked.add(u.id);
    for (const f of codeFindings(u)) findings.push({ ...f, key: findingKey(u.id, 'code', u.claims[0].sha256, f), unit: u.id, dossier: u.dossier, reviewer: 'code', tier: 'code' });
  }
  const keys = new Map(findings.map((f) => [f.key, f])), checks = [], decisions = fs.existsSync(path.join(dir, 'decisions.json')) ? z.array(decision).parse(json(path.join(dir, 'decisions.json'))) : [];
  for (const f of list(path.join(dir, 'checks'))) { const c = checkFile.parse(json(path.join(dir, 'checks', f))); for (const e of c.entries) { const own = keys.get(e.finding); if (!own) problems.push(`${f}: ${e.finding} is unknown`); else if (own.reviewer.split('/')[0].toLowerCase() === c.by.provider.toLowerCase()) problems.push(`${f}: ${e.finding} is a finding of the same provider`); else checks.push({ ...e, by: `${c.by.provider}/${c.by.model}` }); } }
  for (const d of decisions) if (!keys.has(d.finding)) problems.push(`decisions.json: ${d.finding} is unknown`);
  const items = backlog({ findings, units, checks, decisions, current }), waiting = units.filter((u) => !reviewed.has(u.id));
  return { items, findings, answers: accepted, waiting, held, problems, m: metrics({ units, items, calls, reviewed, asked, answers: accepted }) };
}

const USAGE = `Usage: pnpm qa:discover NAME [--dossiers a,b | --regression heldout-1] [--live] [--config FILE]
Starts batch NAME, or resumes it without a scope. Offline unless --live is given and approval.json in the batch folder names the plan.
Files: reports/qa-discovery, which Git ignores. Guide: docs/qa-discovery.md`;
async function main(argv, env = process.env) {
  const s = { type: 'string' }, { values: v, positionals: [name, ...rest] } = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, allowPositionals: true, options: { root: s, dossiers: s, regression: s, config: s, live: { type: 'boolean', default: false } } });
  if (!name || rest.length || (v.dossiers && v.regression)) throw new Error(USAGE);
  const root = resolveRoot(v.root ? ['--root', v.root] : []), config = v.config ? loadConfig(json(path.resolve(v.config))) : loadConfig(), store = privateDir(root, 'reports/qa-benchmark'), base = privateDir(root, 'reports/qa-discovery');
  await discover({ root, name, live: v.live, config, base, store, print: console.log, dossiers: v.dossiers?.split(',').map((x) => x.trim()).filter(Boolean) ?? null, regression: v.regression ? { sample: v.regression, dir: path.join(privateDir(root, 'reports/qa-rounds'), path.basename(v.regression), 'set/cases') } : null, extra: json(path.join(root, 'data/quality/official-sources.json')).dossiers, document: pubmed({ dir: path.join(store, 'literature') }).document, provider: v.live ? vercelGateway(config.provider, { key: env[config.provider.key_env] }) : null });
}
if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { await main(process.argv.slice(2)); } catch (error) { console.error(error instanceof Refused ? `${error.code}: ${error.message}` : error.message); process.exitCode = 1; }
}
