// One review round in shadow mode (#44): the same command starts a round, resumes it and shows what is missing. All state
// is in private files. It approves, merges and deploys nothing, and changes no content. Design: docs/qa-round.md.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { resolveRoot } from '../../lib/repo-root.mjs';
import { publishedStatements } from '../../quality/census.mjs';
import { Budget } from '../benchmark/budget.mjs';
import { caseHash, readCases, writeCases } from '../benchmark/cases.mjs';
import { privateDir } from '../benchmark/cli.mjs';
import { loadConfig, Refused, sha256 } from '../benchmark/config.mjs';
import { pubmed } from '../benchmark/literature.mjs';
import { vercelGateway } from '../benchmark/providers.mjs';
import { buildMessages } from '../benchmark/prompt.mjs';
import { requestId, run, worstCase } from '../benchmark/run.mjs';
import { auditSignals, keyOf, prepare, shownStatement } from '../claims.mjs';
import { agreement, compare, findingKey, metrics, reasons } from './compare.mjs';
import { MAX_ITERATIONS, task } from './correction.mjs';
import { afterTest, checkFreeze, checkLock, freezeValues, pickedForPerson, reference, resultPage, REVIEWERS, score, sealedSource } from './heldout.mjs';
import { likelyOther, STUDY_CHECK, studySignals } from './study.mjs';
import { buildPackets, checkReview, checkVerification, declined, openAnswers, packetFile, PROMPTS, SCHEMAS, shown, vendor } from './frontier.mjs';

/** Candidate configuration of the owner's decision of 2026-12-30. Not qualified: every statement goes to a frontier review. */
export const CANDIDATES = ['zai/glm-5.4', 'deepseek/deepseek-v4.1-flash-1214'];
const json = (f) => JSON.parse(fs.readFileSync(f, 'utf8')), files = (dir, ext) => (fs.existsSync(dir) ? fs.readdirSync(dir).filter((f) => f.endsWith(ext)).sort() : []);
/** Written beside the target and renamed, so an interrupted run never leaves half a file. */
const save = (file, value) => { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); fs.writeFileSync(`${file}.tmp`, typeof value === 'string' ? value : `${JSON.stringify(value, null, 1)}\n`, { mode: 0o600 }); fs.renameSync(`${file}.tmp`, file); };
const git = (root, ...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const listed = (z) => (z.length ? z.join(', ') : 'none');

/** The statements exactly as committed. A changed working tree cannot slip into a review that names a commit. */
export function publishedAt(root, commit) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'qa-round-'));
  try {
    const tar = path.join(dir, 'pages.tar');
    execFileSync('git', ['-C', root, 'archive', '--format=tar', '-o', tar, commit, 'src/content/ingredients', 'src/content/en/ingredients'], { stdio: 'pipe' });
    execFileSync('tar', ['-xf', tar, '-C', dir]);
    return publishedStatements(dir);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
export const claimHash = (statement, pmid) => sha256(JSON.stringify([statement.de, statement.en, pmid === null ? null : String(pmid)]));
const hashOf = (s) => claimHash(shownStatement(s), s.study.pmid), pmidOf = (item) => /^pmid:(\d+)$/.exec(item.sources[0].id)?.[1] ?? null;
export const evidenceHash = (item) => sha256(JSON.stringify(item.sources));
/** Changes with every prompt, schema, model pin, limit and acceptance threshold. This is what has to be frozen before a held-out run. */
export const workflowHash = (config) => sha256(JSON.stringify([config.sha256, CANDIDATES, STUDY_CHECK, PROMPTS.review.sha256, PROMPTS.verify.sha256, ...Object.values(SCHEMAS).map((s) => z.toJSONSchema(s))]));

/** Publications of sealed samples. Code compares them; nothing about them is printed except how many were left out. */
export function sealedPublications(root, store, at) {
  const dir = path.join(root, 'data/quality/heldout'), out = new Set();
  for (const f of files(dir, '.json')) {
    const h = json(path.join(dir, f)), draw = path.join(store, `${h.id}-sealed`, 'draw.json');
    if (!fs.existsSync(draw) || sha256(fs.readFileSync(draw)) !== h.draw_sha256) throw new Refused('sealed', `the private list of ${h.id} is missing or changed, so a sealed statement could be reviewed by accident`);
    const then = at(h.commit);
    for (const id of json(draw).ids) out.add(`${id.split('#')[0]}|${then.get(id).study.pmid}`);
  }
  return out;
}

async function start({ root, dir, name, store, config, scope, document, at, audit, now, freeze }) {
  const head = git(root, 'rev-parse', 'HEAD');
  let commit = head, cases, skipped = 0, published, sealed = null;
  const temp = `${dir}.new`; fs.rmSync(temp, { recursive: true, force: true });
  if (scope.sealed) {
    const { record, set, excluded } = sealedSource({ root, store, sample: scope.sealed }), pair = (id) => id.split('#')[0];
    commit = git(root, 'rev-parse', '--verify', `${record.commit}^{commit}`); published = at(commit);
    const today = new Set([...at(head)].map(([id, s]) => `${pair(id)}|${hashOf(s)}`)), left = { corrected_by_decision: 0, too_long_for_a_request: 0 };
    let changed = 0;
    // Every statement counts under the first reason that applies, and only numbers are ever printed.
    cases = readCases(set).filter((item) => {
      const id = keyOf(item), own = published.get(id), long = CANDIDATES.some((m) => { const w = worstCase(config, config.models.find((x) => x.id === m), buildMessages(item, 'fixed', 1)); return ['input', 'output', 'usd'].some((k) => w[k] > config.limits.per_request[k]); });
      const why = excluded.has(`${pair(id)}|${own?.study.pmid}`) ? 'corrected_by_decision' : long ? 'too_long_for_a_request' : null;
      if (why) left[why]++; else if (!today.has(`${pair(id)}|${claimHash(item.statement, pmidOf(item))}`)) changed++; // the frozen version counts
      return !why;
    });
    if (!cases.length || cases.some((c) => c.split !== 'heldout')) throw new Refused('sealed', 'the set holds no usable held-out statement');
    skipped = Object.values(left).reduce((a, b) => a + b, 0);
    sealed = { sample: scope.sealed, freeze_sha256: freeze.sha256, approved_on_main: freeze.main, left_out: left, kept_although_changed_since: changed };
    fs.cpSync(set, path.join(temp, 'set'), { recursive: true });
  } else if (scope.set) {
    if (!scope.commit) throw new Refused('scope', '--set needs --commit, the commit its statements were taken from');
    commit = git(root, 'rev-parse', '--verify', `${scope.commit}^{commit}`); published = at(commit);
    const source = privateDir(root, scope.set);
    const manifest = json(path.join(source, 'manifest.json'));
    if (manifest.cases.some((c) => c.split !== 'development')) throw new Refused('sealed', 'a round accepts development cases only; a held-out set needs a frozen workflow and its own reviewed change'); // before any case is opened
    cases = readCases(source);
    fs.cpSync(source, path.join(temp, 'set'), { recursive: true });
  } else {
    if (git(root, 'status', '--porcelain', '--', 'src/content', 'data')) throw new Refused('dirty', 'commit or stash changes in src/content and data first; a review names an exact commit');
    published = at(commit);
    const wanted = [...published.keys()].filter((id) => scope.statements?.includes(id) || scope.dossiers?.includes(id.split('#')[0]));
    for (const id of scope.statements ?? []) if (!published.has(id)) throw new Refused('scope', `there is no statement ${id}`);
    for (const d of scope.dossiers ?? []) if (!wanted.some((id) => id.startsWith(`${d}#`))) throw new Refused('scope', `there is no statement of ${d}`);
    const no = sealedPublications(root, store, at), ids = wanted.filter((id) => !no.has(`${id.split('#')[0]}|${published.get(id).study.pmid}`));
    skipped = wanted.length - ids.length;
    if (!ids.length) throw new Refused('scope', 'no statement is left to review');
    const { fixed } = await prepare(ids.map((id) => ({ id, ...published.get(id) })), { document, split: 'development', name, day: now().toISOString().slice(0, 10), origin: 'citation as shown on the page' });
    writeCases(path.join(temp, 'set'), fixed, { name });
    cases = fixed.map((b) => b.item);
  }
  const statements = cases.map((item) => {
    const id = keyOf(item), own = published.get(id), claim = claimHash(item.statement, pmidOf(item));
    if (!own || hashOf(own) !== claim) throw new Refused('scope', `${id} is not the statement of commit ${commit.slice(0, 7)}`);
    return { id, case: item.id, claim_sha256: claim, evidence_sha256: evidenceHash(item), access: item.sources[0].access };
  }).sort((a, b) => (a.id < b.id ? -1 : 1));
  const findings = scope.audit ? json(scope.audit).findings : commit === head ? audit() : null;
  const signals = findings && Object.fromEntries(auditSignals({ findings }, statements.map((s) => ({ id: s.id, study: published.get(s.id).study }))));
  const study = Object.fromEntries(cases.map((item) => [keyOf(item), pmidOf(item) ? studySignals(published.get(keyOf(item)), item.sources[0]) : []]));
  save(path.join(temp, 'round.json'), { version: 1, name, commit, created_at: now().toISOString(), workflow_sha256: workflowHash(config), config_sha256: config.sha256, prompts: { 'low-cost': config.prompt_sha256, review: PROMPTS.review.sha256, verify: PROMPTS.verify.sha256 }, candidates: CANDIDATES, sealed_left_out: skipped, ...(sealed ? { sealed } : {}), statements, signals, study });
  fs.renameSync(temp, dir); // the round exists completely or not at all
}

const decisionFile = z.strictObject({
  version: z.literal(1), decided_by: z.string().trim().min(1).refine((s) => !/claude|gpt|codex|gemini|glm|deepseek|kimi|opus|sonnet|\bai\b|\bki\b/i.test(s), 'only a named person decides'),
  entries: z.array(z.strictObject({ finding: z.string().regex(/^f-[a-f0-9]{12}$/), decision: z.enum(['confirmed', 'rejected']), severity: z.enum(['minor', 'major', 'critical']).nullable(), minutes: z.number().positive().nullable(), decided_at: z.iso.datetime(), note: z.string().default(''), same_as: z.string().regex(/^f-[a-f0-9]{12}$/).optional(), owner_error: z.boolean().optional() }).refine((e) => (e.decision === 'confirmed') === (e.severity !== null), 'a severity belongs to a confirmed finding').refine((e) => !(e.owner_error && e.same_as), 'a finding is either the error of the owner or one of another group')),
  // Where the reviewers differ or a statement was picked for a look. "fail" is an error that no reviewer reported. If a tested model
  // reports that very error later, its finding gets `owner_error: true`.
  outcomes: z.array(z.strictObject({ statement: z.string().min(1), outcome: z.enum(['pass', 'unverifiable', 'fail']), severity: z.enum(['minor', 'major', 'critical']).nullable().default(null), decided_at: z.iso.datetime(), note: z.string().default('') }).refine((o) => (o.outcome === 'fail') === (o.severity !== null), 'a severity belongs to a faulty statement')).default([]),
});

/** Stored answers of the low-cost models. The file name is the hash of configuration, case and model, so an old answer cannot fit a new claim. */
function lowCost({ config, store, statements, cases, repeats }) {
  const live = path.join(store, 'live'), runs = path.join(live, 'runs'), where = new Map(), started = fs.existsSync(path.join(live, 'ledger.jsonl')) ? new Budget(live, config.limits).calls() : new Map();
  for (const id of fs.existsSync(runs) ? fs.readdirSync(runs).sort() : []) for (const f of files(path.join(runs, id, 'results'), '.json')) if (!where.has(f)) where.set(f, id);
  return statements.flatMap((s) => CANDIDATES.flatMap((model) => Array.from({ length: repeats }, (_, i) => i + 1).map((repeat) => {
    const item = cases.get(s.id), key = requestId(config, 'fixed', item, model, repeat), at = where.get(`${key}.json`);
    if (!at) return { s, model, repeat, key, state: started.has(key) ? 'lost' : 'missing' };
    let r; try { r = json(path.join(runs, at, 'results', `${key}.json`)); } catch { return { s, model, repeat, key, state: 'lost' }; }
    if (r.case_sha256 !== caseHash(item) || r.model !== model) throw new Refused('binding', `${key} belongs to another case or model`);
    return { s, model, repeat, key, state: 'stored', run: at, result: proven(r, model) ? r : { ...r, status: 'unproven', review: null, references: [], foreign: [] } };
  })));
}

/** An answer counts for a model only if the gateway named that model, the Token Pass and zero retention. Otherwise it is no valid answer. */
const proven = (r, model) => r.status !== 'valid' || (!r.violations && r.served?.model === model && r.served.provider === 'token-pass' && r.served.zero_retention === true);
/** Answers that were complete when a crash stopped the last step of saving. They count like any other. */
function recover(store) {
  const live = path.join(store, 'live'), runs = path.join(live, 'runs');
  if (!fs.existsSync(runs) || fs.existsSync(path.join(live, 'ledger.lock'))) return; // another run may be writing right now
  for (const id of fs.readdirSync(runs)) for (const f of files(path.join(runs, id, 'results'), '.json.tmp')) {
    const from = path.join(runs, id, 'results', f), to = from.slice(0, -4);
    try { json(from); } catch { continue; }
    if (!fs.existsSync(to)) fs.renameSync(from, to);
  }
}
/** Moves the remains of an answer aside, so nothing is deleted and nothing is taken for an answer. */
function setAside(store, key) {
  const runs = path.join(store, 'live/runs'), moved = [];
  for (const id of fs.readdirSync(runs)) for (const f of [`${key}.json`, `${key}.json.tmp`]) {
    const from = path.join(runs, id, 'results', f), dir = path.join(runs, id, 'unfinished');
    if (fs.existsSync(from)) { fs.mkdirSync(dir, { recursive: true, mode: 0o700 }); fs.renameSync(from, path.join(dir, f)); moved.push(`${id}/${f}`); }
  }
  return moved;
}

const unlocated = (r) => (r.status === 'valid' ? r.references.filter((x) => ['not-in-source', 'unknown-source', 'unknown-passage'].includes(x.verdict)).length : 0);

/** A chat may give its JSON inside one code fence. Nothing else is repaired. */
const submission = (text) => JSON.parse(text.trim().replace(/^```(?:json)?\s*\n/i, '').replace(/\n```$/, ''));
const readReceipts = (dir) => (fs.existsSync(path.join(dir, 'receipts.json')) ? json(path.join(dir, 'receipts.json')) : []);
/** Notes each submission by packet and provider before it is read. The first one keeps its place, even if it is unusable. */
function receive(dir) {
  const known = readReceipts(dir), seen = new Set(known.map((r) => r.file)), folder = path.join(dir, 'answers'), packets = new Map(files(path.join(dir, 'packets'), '.json').map((f) => json(path.join(dir, 'packets', f))).map((p) => [p.id, p]));
  for (const r of known) if (!fs.existsSync(path.join(folder, r.file)) || sha256(fs.readFileSync(path.join(folder, r.file))) !== r.sha256) throw new Refused('submission-changed', `${r.file} was received before and is now missing or different; the first submission counts`);
  for (const file of files(folder, '.json')) {
    const [, packet, provider] = new RegExp(`^([a-f0-9]{16})-(${REVIEWERS.join('|')})\\.json$`).exec(file) ?? [];
    if (!packets.has(packet) || seen.has(file)) continue;
    const text = fs.readFileSync(path.join(folder, file), 'utf8'), hash = sha256(fs.readFileSync(path.join(folder, file)));
    let raw = null; try { raw = submission(text); } catch { /* noted below: an unreadable submission is one all the same */ }
    if (declined(raw, packets.get(packet), provider)) { // kept for the record, and the place is free again
      fs.mkdirSync(path.join(folder, 'declined'), { recursive: true, mode: 0o700 }); fs.renameSync(path.join(folder, file), path.join(folder, 'declined', `${packet}-${provider}-${hash.slice(0, 12)}.json`));
    } else known.push({ file, packet, provider, sha256: hash });
  }
  if (known.length > seen.size) save(path.join(dir, 'receipts.json'), known);
}

/** Everything that follows from the files. It has no clock and no randomness: the same files give the same result. */
function evaluate({ dir, config, round, store, stale }) {
  const cases = new Map(readCases(path.join(dir, 'set')).map((c) => [keyOf(c), c])), byCase = new Map(round.statements.map((s) => [s.case, s]));
  for (const s of round.statements) if (evidenceHash(cases.get(s.id)) !== s.evidence_sha256 || claimHash(cases.get(s.id).statement, pmidOf(cases.get(s.id))) !== s.claim_sha256) throw new Refused('binding', `${s.id}: claim or evidence differs from the frozen version`);
  const statements = round.statements.filter((s) => !stale.has(s.id)), open = new Set(statements.map((s) => s.id)), problems = [];
  const bind = (s, prompt, hash, model) => ({ commit: round.commit, claim_sha256: s.claim_sha256, evidence_sha256: s.evidence_sha256, prompt, prompt_sha256: hash, model });
  const reviews = new Map(statements.map((s) => [s.id, []])), findings = new Map();
  const add = (s, reviewer, provider, tier, binding, r) => {
    const own = r.findings.map((f, i) => ({ ...f, key: findingKey(binding, i, f), statement: s.id, reviewer, provider }));
    for (const f of own) findings.set(f.key, { ...f, item: cases.get(s.id) });
    reviews.get(s.id).push({ reviewer, tier, binding, ...r, findings: own });
  };

  const calls = lowCost({ config, store, statements, cases, repeats: round.sealed ? config.tracks.fixed.repeats.heldout : 1 });
  for (const { s, model, repeat, state, result: r } of calls) {
    if (state !== 'stored' || repeat > 1) continue; // a second answer only shows how stable the first is
    const pin = config.models.find((m) => m.id === model).catalog_sha256.slice(0, 12), bad = unlocated(r);
    add(s, model, model.split('/')[0], 'low-cost', bind(s, 'low-cost', config.prompt_sha256, `${model}@${pin}`), {
      status: r.status !== 'valid' ? 'invalid' : bad ? 'unlocated' : 'valid', outcome: r.review?.outcome ?? null, warnings: bad ? [`${bad} quote(s) not found in the source`] : [],
      findings: (round.sealed && bad ? [] : r.review?.findings ?? []).map((f) => ({ category: f.category, severity: f.severity, aspects: [], statement_quote: f.statement_quote, source: f.source, passage: f.passage, source_quote: f.source_quote, rationale: f.rationale, correction_de: null, correction_en: f.correction })),
    });
  }

  const packets = files(path.join(dir, 'packets'), '.json').map((f) => json(path.join(dir, 'packets', f))), accepted = [], opened = [];
  for (const p of packets) if (p.prompt_sha256 !== PROMPTS[p.kind].sha256) throw new Refused('binding', `packet ${p.id} has another prompt version`);
  const receipts = round.sealed ? readReceipts(dir) : [], first = new Map(receipts.map((r) => [r.file, r]));
  for (const f of files(path.join(dir, 'answers'), '.json')) {
    if (round.sealed && !first.has(f)) { problems.push(`${f}: not accepted; the name has to be PACKET-anthropic.json or PACKET-openai.json`); continue; }
    let raw; try { raw = submission(fs.readFileSync(path.join(dir, 'answers', f), 'utf8')); } catch { problems.push(`${f}: not valid JSON`); continue; }
    const a = openAnswers(raw, packets), from = first.get(f);
    if (from && !a.errors.length && (a.packet.id !== from.packet || vendor(a.reviewer.provider) !== from.provider)) a.errors.push('packet or provider is not the one in the file name');
    const label = a.reviewer && `${a.reviewer.provider}/${a.reviewer.model}`;
    if (a.errors.length) problems.push(...a.errors.map((e) => `${f}: ${e}`));
    else if (opened.some((o) => o.packet.id === a.packet.id && o.label === label)) problems.push(`${f}: ${label} already answered this packet; the first answer counts`);
    else opened.push({ ...a, file: f, label });
  }
  for (const a of opened.filter((o) => o.kind === 'review')) {
    const seen = new Set();
    for (const raw of a.answers) {
      const s = byCase.get(raw?.id);
      if (!s || !a.packet.statements.some((x) => x.id === raw.id) || seen.has(raw.id)) { problems.push(`${a.file}: ${raw?.id} is not in the packet or answered twice`); continue; }
      seen.add(raw.id);
      if (!open.has(s.id)) continue; // the claim changed since: the answer stays on file and no longer counts
      const { errors, warnings, answer } = checkReview(raw, cases.get(s.id));
      if (errors.length) problems.push(...errors.map((e) => `${a.file}, ${raw.id}: ${e}`));
      add(s, a.label, a.reviewer.provider, 'frontier', bind(s, PROMPTS.review.version, PROMPTS.review.sha256, a.reviewer.model), { status: errors.length ? 'invalid' : 'valid', outcome: errors.length ? null : answer.outcome, reading: errors.length ? null : answer.reading, right_study: errors.length ? null : answer.right_study, warnings, findings: errors.length ? [] : answer.findings });
    }
    accepted.push(a);
  }
  const verdicts = [];
  for (const a of opened.filter((o) => o.kind === 'verify')) {
    const offered = new Set(a.packet.statements.flatMap((x) => x.findings.map((f) => f.finding)));
    for (const raw of a.answers) {
      const f = findings.get(raw?.finding);
      if (!offered.has(raw?.finding)) { problems.push(`${a.file}: ${raw?.finding} is not in the packet`); continue; }
      offered.delete(raw.finding);
      if (!f) continue; // belongs to a claim that changed
      const { errors, answer } = checkVerification(raw, f, a.reviewer.provider, [...findings.values()].filter((x) => x.statement === f.statement).map((x) => x.key));
      if (errors.length) problems.push(...errors.map((e) => `${a.file}, ${raw.finding}: ${e}`)); else verdicts.push({ ...answer, checker: a.label, binding: bind(byCase.get(f.item.id), PROMPTS.verify.version, PROMPTS.verify.sha256, a.reviewer.model) });
    }
    accepted.push(a);
  }

  const decided = fs.existsSync(path.join(dir, 'decisions.json')) ? decisionFile.parse(json(path.join(dir, 'decisions.json'))) : { decided_by: null, entries: [], outcomes: [] }, decisions = new Map(), settled = new Map(decided.outcomes.map((o) => [o.statement, o]));
  for (const e of decided.entries) if (!findings.has(e.finding)) problems.push(`decisions.json: ${e.finding} belongs to no current finding`);
    else if (e.owner_error && !(round.sealed && CANDIDATES.includes(findings.get(e.finding).reviewer) && e.decision === 'confirmed' && settled.get(findings.get(e.finding).statement)?.outcome === 'fail')) problems.push(`decisions.json: ${e.finding} cannot be "owner_error"; that needs a confirmed finding of a tested model and an error that the owner had recorded for the statement`);
    else decisions.set(e.finding, { ...e, by: decided.decided_by });
  const rows = statements.map((s) => {
    const own = reviews.get(s.id), row = compare({ id: s.id, item: cases.get(s.id), reviews: own }, verdicts, decisions, Boolean(round.sealed)), signals = round.signals?.[s.id] ?? [], study = { marks: round.study[s.id], doubts: own.filter((r) => r.right_study && r.right_study.answer !== 'yes').map((r) => ({ reviewer: r.reviewer, ...r.right_study })) };
    for (const c of calls) if (c.s === s && c.repeat === 1 && c.state !== 'stored') row.outcomes[c.model] = null;
    return { ...row, access: s.access, signals, study, reasons: reasons(row, { access: s.access, signals, study, frontier: own.some((r) => r.tier === 'frontier' && r.status === 'valid') }) };
  });
  for (const id of settled.keys()) if (!open.has(id)) problems.push(`decisions.json: ${id} is no statement of this round`);
  const byId = new Map(statements.map((s) => [s.id, s]));
  // The reference before any tested model: the same calculation without their findings, so nothing they say can move it.
  const base = new Map(!round.sealed ? [] : rows.map((row) => {
    const own = reviews.get(row.id).filter((r) => r.tier === 'frontier'), keys = new Set(own.flatMap((r) => r.findings.map((f) => f.key))), only = compare({ id: row.id, item: cases.get(row.id), reviews: own }, verdicts.filter((v) => keys.has(v.finding)), new Map([...decisions].filter(([k]) => keys.has(k))), true);
    const { outcome, worst: w, open: n } = reference(only, own.map((r) => ({ ...r, vendor: vendor(r.reviewer.split('/')[0]) })), settled.get(row.id), pickedForPerson(cases.get(row.id), byId.get(row.id).claim_sha256, round.sealed.freeze_sha256));
    return [row.id, { outcome, worst: w, open: n, owner: settled.get(row.id)?.severity ?? null, groups: only.findings.map((f) => ({ keys: f.keys, decision: f.decision, severity: f.severity })) }];
  }));
  const refs = new Map([...base].map(([id, b]) => [id, afterTest(b, rows.find((r) => r.id === id))]));
  return { receipts, base, cases, statements, calls, packets, accepted, verdicts, decisions, decided, refs, reviews, findings, rows, problems };
}

/** New packets for what no packet covers yet. An existing packet is never rebuilt, because an answer may be on its way. */
function writePackets(dir, state, round) {
  const has = (kind) => new Set(state.packets.filter((p) => p.kind === kind).flatMap((p) => p.statements.flatMap((s) => (kind === 'review' ? [s.id] : s.findings.map((f) => f.finding)))));
  const reviewed = has('review'), checked = has('verify'), made = [];
  made.push(...buildPackets('review', state.statements.map((s) => state.cases.get(s.id)).filter((c) => !reviewed.has(c.id)).map(shown)));
  // Findings go to the check only when all first answers of the statement are in, so nobody is influenced by a partial list.
  // In a sealed test the references come first, so there the check starts after two providers and again after the tested models.
  const both = (s) => { const p = state.packets.find((x) => x.kind === 'review' && x.statements.some((y) => y.id === s.case)); return Boolean(p) && REVIEWERS.every((v) => state.receipts.some((r) => r.packet === p.id && r.provider === v)); }, calls = (s) => state.calls.filter((c) => c.s === s);
  const ready = state.statements.filter((s) => (round.sealed ? both(s) && (calls(s).every((c) => c.state === 'missing') || calls(s).every((c) => c.state !== 'missing'))
    : state.reviews.get(s.id).some((r) => r.tier === 'frontier' && r.status === 'valid') && calls(s).every((c) => c.state !== 'missing')));
  made.push(...buildPackets('verify', ready.map((s) => ({
    ...shown(state.cases.get(s.id)),
    findings: [...state.findings.values()].filter((f) => f.statement === s.id && !checked.has(f.key)).sort((a, b) => (a.key < b.key ? -1 : 1))
      .map(({ key, category, statement_quote, source, passage, source_quote, rationale }) => ({ finding: key, category, statement_quote, source, passage, source_quote, rationale })), // neither author nor severity
  })).filter((s) => s.findings.length)));
  for (const p of made) { save(path.join(dir, 'packets', `${p.kind}-${p.id}.md`), packetFile(p)); save(path.join(dir, 'packets', `${p.kind}-${p.id}.json`), p); }
  return made;
}

const usd = (v) => (v === null ? 'not known' : `$${v.toFixed(4)}`), cell = (v) => v ?? 'no valid answer';
function writeReport(dir, round, state, stale) {
  const { rows, calls, accepted, decisions, statements, problems } = state, stored = calls.filter((c) => c.state === 'stored');
  const runs = [...new Set(stored.map((c) => c.run))].map((id) => path.join(state.store, 'live/runs', id, 'summary.json')).map((f) => (fs.existsSync(f) ? json(f).paid_usd ?? null : null));
  const paid = runs.length && runs.every((x) => x !== null) ? Math.max(0, runs.reduce((s, x) => s + x, 0)) : null;
  const m = metrics({ rows, calls: stored.map((c) => c.result), files: accepted, evidence: statements.map((s) => s.access), decisions: [...decisions.values()], paid });
  const pairs = agreement(rows), missing = calls.filter((c) => c.state !== 'stored').map((c) => ({ statement: c.s.id, model: c.model, ...(round.sealed ? { repeat: c.repeat } : {}), state: c.state }));
  save(path.join(dir, 'reviews.json'), { version: 1, round: round.name, reviews: statements.flatMap((s) => state.reviews.get(s.id).map((r) => ({ statement: s.id, ...r }))), checks: state.verdicts });
  save(path.join(dir, 'report.json'), { version: 1, round: round.name, commit: round.commit, workflow_sha256: round.workflow_sha256, status: 'shadow mode; nothing here is approved', invalidated: [...stale].sort(), missing, problems, statements: rows, agreement: pairs, metrics: m });
  const flat = [...state.findings.values()];
  save(path.join(dir, 'decisions.template.json'), { version: 1, decided_by: 'NAME OF THE PERSON', entries: rows.flatMap((r) => r.findings.flatMap((f) => f.keys)).filter((k) => !decisions.has(k)).map((finding) => ({ finding, decision: 'confirmed | rejected', severity: null, minutes: null, decided_at: 'YYYY-MM-DDTHH:MM:SSZ', note: '' })), ...(round.sealed ? { outcomes: rows.filter((r) => { const x = state.refs.get(r.id); return x.outcome === null && !x.open; }).map((r) => ({ statement: r.id, outcome: 'pass | unverifiable | fail', severity: null, decided_at: 'YYYY-MM-DDTHH:MM:SSZ', note: '' })) } : {}) });
  const tasks = rows.flatMap((r) => {
    const s = statements.find((x) => x.id === r.id), keys = r.findings.filter((f) => f.decision === 'confirmed').flatMap((f) => f.keys).filter((k) => decisions.get(k)?.decision === 'confirmed');
    return keys.length ? [task.parse({ version: 1, statement: r.id, claim_sha256: s.claim_sha256, evidence_sha256: s.evidence_sha256, commit: round.commit, findings: keys.map((key) => ({ key, severity: decisions.get(key).severity, confirmed_by: decisions.get(key).by })), proposals: keys.map((k) => { const f = state.findings.get(k); return { finding: k, de: f.correction_de, en: f.correction_en }; }), max_iterations: MAX_ITERATIONS, regression_review: { required: true, scope: 'whole-statement', other_provider_than_correction: true }, iterations: [], approved_by: null })] : [];
  });
  save(path.join(dir, 'corrections.json'), { version: 1, round: round.name, note: 'Interface only. No loop is built.', tasks });

  const other = (r) => likelyOther(r.study.marks) || r.study.doubts.some((d) => d.answer === 'no');
  const order = (r) => [other(r) ? 0 : r.findings.some((f) => [...Object.values(f.severities), f.checked_severity].includes('critical')) ? 1 : r.study.marks.length || r.study.doubts.length || r.signals.length ? 2 : r.findings.length ? 3 : 4, r.id].join('|');
  const settle = (r) => { const x = state.refs.get(r.id); return round.sealed && x.outcome === null && !x.open; };
  const page = (r) => {
    const item = state.cases.get(r.id);
    return [`## ${r.id}`, '', `**German:** ${item.statement.de}`, '', `**English:** ${item.statement.en}`, '', `**Source:** ${pmidOf(item) ? `https://pubmed.ncbi.nlm.nih.gov/${pmidOf(item)}/` : 'none linked'} (${r.access})`, '', `**Outcomes:** ${Object.entries(r.outcomes).map(([k, v]) => `${k}: ${cell(v)}`).join('; ')}`, '',
      ...(r.study.marks.length || r.study.doubts.length ? [`**Right study?** ${other(r) ? 'The text probably describes another study. Settle this first; correcting the text to fit the linked paper may be the wrong repair.' : 'One sign asks for a look.'}`, ...r.study.marks.map((m) => `- ${m.code}: ${m.detail}`), ...r.study.doubts.map((d) => `- ${d.reviewer} says ${d.answer}: ${d.reason}`), ''] : []),
      ...r.findings.flatMap((f) => { const x = flat.find((y) => y.key === f.keys[0]); return [`- **"${x.statement_quote}"**: ${x.rationale}`, `  - ${x.source} ${x.passage}: "${x.source_quote}"`, `  - Found by ${listed(f.found_by)}; not by ${listed(f.missed_by)}. Severity: ${Object.entries(f.severities).map(([k, v]) => `${k} ${v}`).join(', ')}${f.checked_severity ? `, check ${f.checked_severity}` : ''}.`, `  - Independent check: ${f.check}. Your decision: ${f.decision}. Keys: ${f.keys.join(', ')}`, ...(x.correction_de || x.correction_en ? [`  - Proposed: ${[x.correction_de, x.correction_en].filter(Boolean).join(' / ')}`] : [])]; }),
      ...r.warnings.map((w) => `- Warning: ${w}`), ...(r.signals.length ? [`- Automatic audit: ${r.signals.join(', ')}`] : []), '', `Why you see this: ${[...r.reasons, ...(settle(r) ? ['statement-needs-your-outcome'] : [])].join(', ')}.`, ''].join('\n');
  };
  save(path.join(dir, 'decision-packet.md'), `# Decisions for round ${round.name}\n\nEverything here is a proposal. Agreement between models is no proof. Copy \`decisions.template.json\` to \`decisions.json\`, fill it in and note the minutes.\n\n${rows.filter((r) => r.reasons.length || settle(r)).sort((a, b) => (order(a) < order(b) ? -1 : 1)).map(page).join('\n')}`);
  save(path.join(dir, 'report.md'), [`# Round ${round.name}`, '', `Shadow mode. Commit ${round.commit}. Workflow ${round.workflow_sha256.slice(0, 12)}.`, '', `- Statements: ${rows.length} current, ${stale.size} invalidated because the claim changed`, `- Evidence: ${m.evidence['full-text']} full text, ${m.evidence.abstract} abstract, ${m.evidence['metadata-only']} without text`, `- Right study questioned: ${rows.filter((r) => r.study.marks.length || r.study.doubts.length).length}, probably another study: ${rows.filter(other).length}`, `- Missing low-cost answers: ${missing.length}`, `- Findings: ${m.findings.reported} reported, ${m.findings.check_confirmed} confirmed by a check, ${m.findings.person_confirmed} confirmed by a person`, `- Human time: ${m.human.minutes === null ? 'not recorded' : `${m.human.minutes} min`}`, `- Low-cost models: list price ${usd(m.cost.list_price_usd)}, from the pass ${usd(m.cost.pass_usd)}, paid ${usd(m.cost.paid_usd)}`, `- Per finding confirmed by a person: list price ${usd(m.cost.list_price_per_verified_finding)}`, '',
    '| Model | Valid answers | Median / p95 seconds | Tokens in / out |', '|---|---|---|---|', ...Object.entries(m.models).map(([k, v]) => `| ${k} | ${v.valid} of ${v.answers} | ${v.seconds_median?.toFixed(0) ?? 'n/a'} / ${v.seconds_p95?.toFixed(0) ?? 'n/a'} | ${v.tokens.input ?? 'n/a'} / ${v.tokens.output ?? 'n/a'} |`), '',
    '| Pair | Same outcome | Finding by both | Only first | Only second | Same severity |', '|---|---|---|---|---|---|', ...pairs.map((p) => `| ${p.a} and ${p.b} | ${p.same_outcome} of ${p.statements} | ${p.both} | ${p.only_a} | ${p.only_b} | ${p.same_severity} of ${p.both} |`), ''].join('\n'));
  return { missing, metrics: m };
}

const frontierKeys = (state) => [...state.reviews.values()].flatMap((l) => l.filter((r) => r.tier === 'frontier').flatMap((r) => r.findings.map((f) => f.key))).sort();
/** Everything that makes up the references: the computed baseline, every submission, every decision. */
const lockable = (state) => ({ version: 1, decided_by: state.decided.decided_by, baseline: Object.fromEntries(state.base), findings: frontierKeys(state), packets: state.packets.map((p) => p.id).sort(), receipts: Object.fromEntries(state.receipts.map((r) => [r.file, r])), decisions: Object.fromEntries(state.decided.entries.map((e) => [e.finding, e])), outcomes: Object.fromEntries(state.decided.outcomes.map((o) => [o.statement, o])) });
/** Findings that no other provider has looked at yet. An unusable check counts as looked at: the person sees the problem and decides. */
const unchecked = (state) => { const seen = (f) => state.packets.some((p) => p.kind === 'verify' && p.statements.some((s) => s.findings.some((x) => x.finding === f.key)) && state.receipts.some((r) => r.packet === p.id && r.provider !== vendor(f.provider))); return [...state.findings.values()].filter((f) => !seen(f)); };
/** What is still missing before a tested model may be asked. */
function blockers(state) {
  const reviews = state.packets.filter((p) => p.kind === 'review'), missing = reviews.flatMap((p) => REVIEWERS.filter((v) => !state.receipts.some((r) => r.packet === p.id && r.provider === v))).length, open = [...state.base.values()].filter((x) => x.outcome === null).length, loose = unchecked(state).length;
  return [...(missing || !reviews.length ? [`${missing} blind reviews are missing`] : []), ...(loose ? [`${loose} findings have no independent check`] : []), ...(open ? [`${open} statements have no reference yet`] : []), ...(state.decided.decided_by ? [] : ['decisions.json does not name the person who decides; it needs a name even without entries'])];
}

const retries = (dir) => (fs.existsSync(path.join(dir, 'retries.json')) ? json(path.join(dir, 'retries.json')) : []);
function heldoutResult(dir, round, state, config) {
  const own = (model) => state.calls.filter((c) => c.model === model), stored = (model) => own(model).filter((c) => c.state === 'stored').map((c) => c.result);
  const second = (id, model) => { const c = state.calls.find((x) => x.s.id === id && x.model === model && x.repeat === 2); return c?.state === 'stored' && c.result.status === 'valid' && !unlocated(c.result) ? c.result.review.outcome : null; };
  const { metrics: m } = json(path.join(dir, 'report.json')), firsts = state.calls.filter((c) => c.repeat === 1), total = (l) => l.reduce((s, c) => s + c.result.usd, 0) / state.statements.length;
  // Without a reported use the stored amount is the reservation: the real price lies between nothing and that.
  const usd = firsts.every((c) => c.state === 'stored' && typeof c.result.usd === 'number') ? { low: total(firsts.filter((c) => c.result.unpriced_calls === 0)), high: total(firsts), unknown: firsts.filter((c) => c.result.unpriced_calls !== 0).length } : null;
  const models = Object.fromEntries(CANDIDATES.map((id) => {
    const r = stored(id), valid = r.filter((x) => x.status === 'valid'), cited = valid.flatMap((x) => x.references);
    return [id, { expected: own(id).length, answers: r.length, lost: own(id).filter((c) => c.state === 'lost').length, valid: valid.length, quotes: cited.length, quotes_ok: cited.filter((x) => ['ok', 'wrong-passage'].includes(x.verdict)).length, invented: valid.filter((x) => x.foreign.length || x.references.some((y) => y.verdict === 'unknown-source')).length, p95: m.models[id]?.seconds_p95 ?? null }];
  }));
  const retried = retries(dir).flatMap((x) => x.calls.map((c) => c.first_attempt));
  const result = score({ retried, rows: state.rows.map((r) => ({ id: r.id, outcomes: r.outcomes, findings: r.findings, reference: state.refs.get(r.id), second: Object.fromEntries(CANDIDATES.map((c) => [c, second(r.id, c)])) })), models, unchecked: unchecked(state).length, usd, limits: config.acceptance });
  save(path.join(dir, 'heldout.json'), { version: 1, sample: round.sealed.sample, freeze_sha256: round.sealed.freeze_sha256, left_out: round.sealed.left_out, kept_although_changed_since: round.sealed.kept_although_changed_since, ...result });
  save(path.join(dir, 'heldout.md'), resultPage(round.sealed.sample, result, round.sealed));
  return result;
}

/** Starts or resumes a round. Without `live` nothing is sent to a model. */
export async function round({ root, name, scope = {}, live = false, retryLost = null, config, store, base, document, audit, provider, at = (c) => publishedAt(root, c), now = () => new Date(), print = () => {}, merged = () => projectMain(root) }) {
  if (!/^[a-z0-9-]{1,60}$/.test(name ?? '')) throw new Refused('name', 'a round needs a name of a-z, 0-9 and -');
  const dir = path.join(base, name), asked = scope.set || scope.dossiers || scope.statements || scope.sealed;
  const frozen = (sample) => checkFreeze({ root, store, sample, workflow: workflowHash(config), config, candidates: CANDIDATES, merged });
  if (!fs.existsSync(dir)) {
    if (!asked) throw new Refused('scope', 'a new round needs --dossiers, --statements, --set or --sealed');
    const freeze = scope.sealed ? frozen(scope.sealed) : null; // before a sealed file is touched
    if (freeze) for (const d of fs.existsSync(base) ? fs.readdirSync(base) : []) { const f = path.join(base, d, 'round.json'); if (fs.existsSync(f) && json(f).sealed?.sample === scope.sealed) throw new Refused('heldout-used', `${scope.sealed} already belongs to round ${d}`); }
    fs.mkdirSync(base, { recursive: true, mode: 0o700 });
    await start({ root, dir, name, store, config, scope, document, at, audit, now, freeze });
  } else if (asked) throw new Refused('exists', `round ${name} exists; run it without a scope to resume it`);
  const r = json(path.join(dir, 'round.json'));
  if (r.workflow_sha256 !== workflowHash(config)) throw new Refused('workflow-changed', 'a prompt, schema, model pin or limit changed since the round started; start a new round');
  if (r.sealed && frozen(r.sealed.sample).sha256 !== r.sealed.freeze_sha256) throw new Refused('freeze-broken', 'the freeze is another one than at the start');
  // A claim is current if the same text with the same source is still published in its dossier, at whatever position.
  const current = new Set([...at(git(root, 'rev-parse', 'HEAD'))].map(([id, s]) => `${id.split('#')[0]}|${hashOf(s)}`)), stale = new Set(r.sealed ? [] : r.statements.filter((s) => !current.has(`${s.id.split('#')[0]}|${s.claim_sha256}`)).map((s) => s.id));
  const load = () => ({ ...evaluate({ dir, config, round: r, store, stale }), store });

  recover(store);
  if (r.sealed) receive(dir);
  let state = load(), stopped = null;
  const locked = path.join(dir, 'references.lock.json'), started = () => state.calls.some((c) => c.state !== 'missing');
  if (r.sealed && live) {
    const waiting = blockers(state);
    if (!fs.existsSync(locked) && waiting.length) throw new Refused('references-open', `the tested models are asked only after the references are settled: ${waiting.join(', ')}`);
    if (!fs.existsSync(locked) && !started()) save(locked, lockable(state));
  }
  if (r.sealed && started() && !fs.existsSync(locked)) throw new Refused('lock-missing', 'a tested model was asked, but the fixed references are gone; restore references.lock.json');
  if (r.sealed) checkLock(locked, lockable(state));
  if (retryLost !== null) { // nobody has seen a lost answer, so asking again favours no one; what it may have cost stays in the ledger
    if (!live || !retryLost.trim()) throw new Refused('scope', '--retry-lost needs --live and a text: who approved it, when, and why the calls were lost');
    const budget = new Budget(path.join(store, 'live'), config.limits), release = budget.acquire(), lost = state.calls.filter((x) => x.state === 'lost');
    try {
      const costs = budget.calls(), calls = lost.map((c) => ({ key: c.key, model: c.model, repeat: c.repeat, first_attempt: costs.get(c.key).amount, set_aside: setAside(store, c.key) }));
      if (calls.length) save(path.join(dir, 'retries.json'), [...retries(dir), { at: now().toISOString(), approval: retryLost.trim(), calls }]);
      for (const c of lost) budget.reopen(c.key);
    } finally { release(); }
    state = load();
  }
  if (live) for (const model of CANDIDATES) {
    const cases = state.calls.filter((c) => c.model === model && c.state === 'missing').map((c) => state.cases.get(c.s.id));
    if (!cases.length || stopped) continue; // completed calls are never repeated
    // A sealed test hands over all statements: the run skips stored calls, and its use-once record needs the whole set.
    ({ stopped } = await run({ config, cases: r.sealed ? state.statements.map((s) => state.cases.get(s.id)) : cases, split: r.sealed ? 'heldout' : 'development', track: 'fixed', provider, store, mode: 'live', modelIds: [model] }));
  }
  if (live) state = load();
  const made = writePackets(dir, state, r);
  if (made.length) state = load();
  const { missing, metrics: m } = writeReport(dir, r, state, stale), result = r.sealed ? heldoutResult(dir, r, state, config) : null;
  const waiting = state.packets.filter((p) => !state.accepted.some((a) => a.packet.id === p.id));
  print(`Round ${name}, commit ${r.commit.slice(0, 7)}: ${state.statements.length} current statements, ${stale.size} invalidated by a changed claim${r.sealed_left_out ? `, ${r.sealed_left_out} left out` : ''}.`);
  if (r.signals === null) print('The automatic audit did not run, because the statements are from an older commit. Use --audit.');
  if (missing.length) print(`${missing.length} low-cost answers missing (${missing.filter((x) => x.state === 'lost').length} started but lost, not repeated).${live ? '' : ' Nothing was sent; add --live after approval.'}`);
  if (waiting.length) print(`Waiting for ${waiting.filter((p) => p.kind === 'review').length} review and ${waiting.filter((p) => p.kind === 'verify').length} check packets: ${path.join(dir, 'packets')}. Put answers into ${path.join(dir, 'answers')}.`);
  const refused = files(path.join(dir, 'answers/declined'), '.json').length;
  if (refused) print(`${refused} reviewers had seen the statements before and gave no answers. A new session can take the packet.`);
  for (const p of state.problems) print(`Not accepted: ${p}`);
  print(`${m.findings.reported} findings, ${m.findings.person_confirmed} confirmed by a person. Report: ${path.join(dir, 'report.md')}`);
  if (result) print(`Sealed test on ${r.sealed.sample}: ${[...state.refs.values()].filter((x) => x.outcome === null).length} statements without a settled outcome; result: ${result.verdict}. ${path.join(dir, 'heldout.md')}`);
  if (stopped) throw new Refused('stopped', stopped);
  return { dir, result, round: r, stale, state, missing, metrics: m, packets: state.packets };
}

/** The main branch of the project itself, whatever `origin` points to: a fork could hold a freeze that nobody has merged. */
const PROJECT = 'https://github.com/YonaPaproth/longevity-check.git';
function projectMain(root) {
  try { git(root, 'fetch', '--quiet', '--no-tags', PROJECT, 'refs/heads/main'); } catch { throw new Refused('offline', `the main branch of ${PROJECT} cannot be read, so the approval cannot be checked`); }
  const commit = git(root, 'rev-parse', 'FETCH_HEAD');
  return { commit, read: (file) => { try { return execFileSync('git', ['-C', root, 'show', `${commit}:${file}`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }); } catch { return null; } } };
}

const USAGE = `Usage: pnpm qa:round NAME [--dossiers a,b | --statements a#1,b#2 | --set DIR --commit SHA | --sealed ID] [--audit FILE] [--live [--retry-lost "WHO, WHEN, WHY"]] [--config FILE]
       pnpm qa:round --freeze-values ID     # what a freeze has to name; opens no sealed file
Starts round NAME, or resumes it when called without a scope. Offline unless --live is given and config.json is approved.
Files: reports/qa-rounds/NAME, which Git ignores. Guide: docs/qa-round.md`;

async function main(argv, env = process.env) {
  const s = { type: 'string' }, { values: v, positionals: [name, ...rest] } = parseArgs({ args: argv[0] === '--' ? argv.slice(1) : argv, allowPositionals: true, options: { root: s, dossiers: s, statements: s, set: s, commit: s, sealed: s, 'freeze-values': s, audit: s, config: s, store: s, live: { type: 'boolean', default: false }, 'retry-lost': s } });
  if ((!name && !v['freeze-values']) || rest.length || [v.dossiers || v.statements, v.set, v.sealed].filter(Boolean).length > 1) throw new Error(USAGE);
  const root = resolveRoot(v.root ? ['--root', v.root] : []), config = v.config ? loadConfig(json(path.resolve(v.config))) : loadConfig();
  const store = privateDir(root, v.store ?? 'reports/qa-benchmark'), base = privateDir(root, 'reports/qa-rounds'), split = (x) => x?.split(',').map((y) => y.trim()).filter(Boolean);
  if (v['freeze-values']) { console.log(JSON.stringify(freezeValues({ root, store, sample: v['freeze-values'], workflow: workflowHash(config), config, candidates: CANDIDATES }), null, 1)); return; }
  const audit = () => {
    const file = path.join(base, 'audit-details.json');
    execFileSync('python3', [path.join(root, 'scripts/audit-dossier-integrity.py'), '--root', root, '--details', file], { stdio: 'pipe' });
    return json(file).findings;
  };
  const asked = v.dossiers || v.statements || v.set || v.sealed;
  await round({ root, name, live: v.live, retryLost: v['retry-lost'] ?? null, config, store, base, audit, print: console.log, scope: asked ? { dossiers: split(v.dossiers), statements: split(v.statements), set: v.set, commit: v.commit, sealed: v.sealed, audit: v.audit } : {}, document: pubmed({ dir: path.join(store, 'literature') }).document, provider: v.live ? vercelGateway(config.provider, { key: env[config.provider.key_env] }) : null });
}
if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { await main(process.argv.slice(2)); } catch (error) { console.error(error instanceof Refused ? `${error.code}: ${error.message}` : error.message); process.exitCode = 1; }
}
