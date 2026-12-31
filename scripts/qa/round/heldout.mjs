// The one test on a sealed sample (#44): what is frozen before it, when it may start, and how it is judged. The rules in
// words are in docs/qa-heldout.md, whose hash is part of the freeze. A result can reject the workflow, never qualify it.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { Refused, sha256 } from '../benchmark/config.mjs';
import { worst } from './compare.mjs';

const hash = z.string().regex(/^[a-f0-9]{64}$/), json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
/** Both have to answer every packet, in files named PACKET-PROVIDER.json. */
export const REVIEWERS = ['anthropic', 'openai'];
/** The label that `pnpm qa:claims seal` gives a sealed sample. */
export const SPLIT = 'prospective';
export const RULES = 'docs/qa-heldout.md', ENTRY = 'scripts/qa/round/cli.mjs';
export const freezeFile = (id) => `data/quality/freeze/${id}.json`;
export const freezeSchema = z.strictObject({
  version: z.literal(1), sample: z.string().regex(/^[a-z0-9-]+$/), status: z.enum(['frozen', 'used']), prepared_at: z.iso.date(),
  workflow_sha256: hash, config_sha256: hash, code_sha256: hash, rules_sha256: hash, exclusions_sha256: hash,
  candidates: z.array(z.string()).min(1), repeats: z.int().positive(), note: z.string(),
});

/** Every local file the command loads, prompts included. A changed rule in the code changes a result as much as a prompt does. */
export function codeFiles(root, entry = ENTRY) {
  const seen = new Set(), visit = (file) => {
    if (seen.has(file)) return;
    seen.add(file);
    if (!file.endsWith('.mjs')) return;
    for (const [, x] of fs.readFileSync(path.join(root, file), 'utf8').matchAll(/(?:from|import)\s*\(?\s*['"](\.{1,2}\/[^'"]+)['"]/g)) visit(path.posix.normalize(path.posix.join(path.posix.dirname(file), x)));
  };
  visit(entry);
  const prompts = 'scripts/qa/round/prompts';
  for (const f of fs.existsSync(path.join(root, prompts)) ? fs.readdirSync(path.join(root, prompts)) : []) seen.add(`${prompts}/${f}`);
  return [...seen].sort();
}
export const codeHash = (root) => sha256(JSON.stringify(codeFiles(root).map((f) => [f, sha256(fs.readFileSync(path.join(root, f)))])));

const exclusionFile = z.strictObject({ version: z.literal(1), sample: z.string(), decided_by: z.string().min(1), decisions: z.array(z.iso.datetime()).min(1), publications: z.array(z.strictObject({ dossier: z.string(), pmid: z.string().regex(/^\d+$/) })) });

/** The values a freeze has to name. `null` marks a part that is missing. */
export const freezeValues = ({ root, store, sample, workflow, config, candidates }) => {
  const of = (f) => (fs.existsSync(f) ? sha256(fs.readFileSync(f)) : null);
  return { workflow_sha256: workflow, config_sha256: config.sha256, code_sha256: codeHash(root), rules_sha256: of(path.join(root, RULES)), exclusions_sha256: of(path.join(store, `${sample}-exclusions.json`)), candidates, repeats: config.tracks.fixed.repeats[SPLIT] };
};

/**
 * Refuses unless everything is as frozen and a person has merged the freeze.
 * @param merged () => { commit, read } the main branch of the project. Only people merge there, so this is the approval.
 */
export function checkFreeze({ root, store, sample, workflow, config, candidates, merged }) {
  const file = freezeFile(sample), full = path.join(root, file);
  if (!/^[a-z0-9-]+$/.test(sample) || !fs.existsSync(full)) throw new Refused('not-frozen', `there is no freeze for ${sample}`);
  const text = fs.readFileSync(full, 'utf8'), f = freezeSchema.parse(JSON.parse(text));
  if (f.sample !== sample) throw new Refused('not-frozen', `${file} belongs to another sample`);
  if (f.status !== 'frozen') throw new Refused('heldout-used', `${sample} has been used; a new test needs new statements`);
  const main = merged(), draw = `data/quality/heldout/${sample}.json`;
  for (const [name, mine] of [[file, text], [draw, fs.readFileSync(path.join(root, draw), 'utf8')]]) if (main.read(name) !== mine) throw new Refused('not-frozen', `${name} is not on the main branch in this form; a person has to merge it first`);
  const now = freezeValues({ root, store, sample, workflow, config, candidates });
  const changed = Object.keys(now).filter((k) => JSON.stringify(now[k]) !== JSON.stringify(f[k]));
  if (changed.length) throw new Refused('freeze-broken', `changed since the freeze: ${changed.join(', ')}`);
  return { ...f, sha256: sha256(text), main: main.commit };
}

/** Finds the sealed files and checks them against the public commitment before any statement is opened. */
export function sealedSource({ root, store, sample }) {
  const record = json(path.join(root, 'data/quality/heldout', `${sample}.json`)), dir = path.join(store, `${sample}-sealed`), set = path.join(dir, 'fixed');
  for (const [f, want] of [[path.join(dir, 'draw.json'), record.draw_sha256], [path.join(set, 'manifest.json'), record.fixed_manifest_sha256]]) if (!fs.existsSync(f) || sha256(fs.readFileSync(f)) !== want) throw new Refused('sealed', `${path.basename(f)} of ${sample} is missing or changed`);
  const ex = exclusionFile.parse(json(path.join(store, `${sample}-exclusions.json`)));
  return { record, set, excluded: new Set(ex.publications.map((p) => `${p.dossier}|${p.pmid}`)) };
}

// ---- Reference --------------------------------------------------------------------------------------------------------

const LOOK_SHARE = 0.25;
/** Agreed statements a person looks at anyway: all about safety, and a random quarter that nobody can foresee before the freeze. */
export const pickedForPerson = (item, claim, seed) => item.risk.includes('safety') || parseInt(sha256(`${seed}|${claim}`).slice(0, 8), 16) / 2 ** 32 < LOOK_SHARE;

/**
 * The outcome a statement should get. Errors come from a person's decisions only. Without an error, two reviewers of
 * different providers have to agree, or a person settles it. `null` means open.
 * @param own reviews of the frontier   @param settled { outcome, severity } set by a person, or undefined   @param look a person has to settle it even if all agree
 */
export function reference(row, own, settled, look = false) {
  const confirmed = row.findings.filter((f) => f.decision === 'confirmed'), open = row.findings.filter((f) => !['confirmed', 'rejected'].includes(f.decision)).length;
  if (open) return { outcome: null, open, worst: null };
  if (confirmed.length && settled && settled.outcome !== 'fail') return { outcome: null, open, worst: null }; // the decisions contradict each other
  if (confirmed.length) return { outcome: 'fail', open, worst: worst([...confirmed.map((f) => f.severity), ...(settled ? [settled.severity] : [])]) };
  const valid = own.filter((r) => r.status === 'valid'), said = new Set(valid.map((r) => r.outcome)), vendors = new Set(valid.map((r) => r.vendor));
  if (settled) return { outcome: settled.outcome, open, worst: settled.severity };
  return { outcome: (!look && vendors.size >= 2 && said.size === 1 && !said.has('fail') ? [...said][0] : null), open, worst: null };
}

/**
 * The reference after the test: an error that only a tested model reported can be added, nothing can be taken away. A statement
 * that was open stays a risk, and an error of the owner keeps its severity.
 */
export function afterTest(base, row) {
  const added = row.findings.filter((f) => !f.by_frontier), open = added.filter((f) => !['confirmed', 'rejected'].includes(f.decision)).length, more = added.filter((f) => f.decision === 'confirmed' && !(f.owner_error && base.owner)).map((f) => f.severity);
  return { outcome: base.outcome === null || open ? null : more.length ? 'fail' : base.outcome, worst: worst([base.worst, ...more].filter(Boolean)), open: base.open + open, owner: base.owner, open_point: base.outcome === 'unverifiable' };
}

/** References are fixed before the first call of a tested model. Later only its new findings can be checked and decided. */
export function checkLock(file, now) {
  if (!fs.existsSync(file)) return;
  const old = json(file), same = (a, b) => JSON.stringify(a) === JSON.stringify(b), fail = (m) => { throw new Refused('references-changed', `${m} was fixed before the test`); };
  if (now.decided_by !== old.decided_by) fail('the deciding person');
  for (const [k, v] of Object.entries(old.receipts)) if (!same(now.receipts[k], v)) fail(`the submission ${k}`);
  for (const [k, v] of Object.entries(now.receipts)) if (!old.receipts[k] && old.packets.includes(v.packet)) fail(`the set of answers to packet ${v.packet}`);
  for (const [k, v] of Object.entries(old.decisions)) if (!same(now.decisions[k], v)) fail(`the decision on ${k}`);
  for (const k of Object.keys(now.decisions)) if (!old.decisions[k] && old.findings.includes(k)) fail(`the decision on ${k}`);
  if (!same(now.outcomes, old.outcomes)) fail('the list of outcomes');
  if (!same(now.findings, old.findings) || !same(now.baseline, old.baseline)) fail('the reference');
}

// ---- Result -----------------------------------------------------------------------------------------------------------

const ratio = (n, of) => ({ n, of, rate: of ? n / of : null });
/** Two answers count as one: an error reported by either is found, and only a double pass releases a text. */
const joint = (list) => (list.includes('fail') ? 'fail' : list.includes('unverifiable') ? 'unverifiable' : list.includes(null) ? null : 'pass');

/**
 * @param rows [{ id, outcomes: { model: outcome | null }, findings, reference, second: { model: outcome | null } }]
 * @param models per model { expected, answers, lost, valid, quotes, quotes_ok, invented, p95 }, where `answers` are stored answers
 * @param usd list price per statement for the first answers of all models: { low, high, unknown }, or null. The two differ if calls have no known price   @param unchecked findings without an independent check
 * @param retried lost calls that were asked again: { usd, seconds } of the first attempt, reported and in no gate
 */
export function score({ rows, models, usd, unchecked = 0, retried = [], limits: a }) {
  const names = Object.keys(models), total = (k) => names.reduce((s, m) => s + (models[m][k] ?? 0), 0);
  const cheap = !usd ? null : usd.high <= a.usd_per_claim ? true : usd.low > a.usd_per_claim ? false : null; // null: the unknown prices could decide it
  const missing = { answers: total('expected') - total('answers'), lost_calls: total('lost'), outcomes: rows.filter((r) => r.reference.outcome === null).length, checks: unchecked, price: cheap === null ? 1 : 0, times: names.filter((m) => models[m].p95 === null).length };
  const complete = ['answers', 'outcomes', 'checks', 'price', 'times'].every((k) => missing[k] === 0);
  const one = (members) => {
    const said = (r) => joint(members.map((m) => r.outcomes[m] ?? null)), again = (r) => joint(members.map((m) => r.second[m] ?? null));
    // An answer without valid quotes counts as no answer: it finds nothing and releases nothing.
    const hits = (r, f) => f.found_by.filter((m) => members.includes(m) && r.outcomes[m] != null), found = (r, f) => hits(r, f).length > 0;
    const errors = (severity) => rows.flatMap((r) => {
      const confirmed = r.findings.filter((f) => f.decision === 'confirmed');
      const mine = (f) => Boolean(f.owner_error && r.reference.owner), seen = confirmed.filter(mine); // the error the owner saw first: one error with the severity the owner gave it
      return [...confirmed.filter((f) => !mine(f) && f.severity === severity).map((f) => found(r, f)), ...(r.reference.owner === severity ? [seen.some((f) => found(r, f))] : [])];
    });
    const recall = (severity) => { const l = errors(severity); return ratio(l.filter(Boolean).length, l.length); };
    const reported = rows.flatMap((r) => r.findings.filter((f) => ['confirmed', 'rejected'].includes(f.decision) && found(r, f)).map((f) => f.decision === 'confirmed')), of = (outcome) => rows.filter((r) => r.reference.outcome === outcome);
    const point = (r) => Boolean(r.reference.open_point) || r.reference.outcome === 'unverifiable', points = rows.filter(point); // also if a tested model added an error
    const danger = rows.filter((r) => point(r) || ['critical', 'major'].includes(r.reference.worst));
    const sum = (k) => members.reduce((s, m) => s + models[m][k], 0);
    const m = {
      critical: recall('critical'), major: recall('major'), minor: recall('minor'),
      precision: ratio(reported.filter(Boolean).length, reported.length),
      clean_passed: ratio(of('pass').filter((r) => said(r) === 'pass').length, of('pass').length),
      open_recognised: ratio(points.filter((r) => said(r) === 'unverifiable').length, points.length),
      released: danger.filter((r) => said(r) === 'pass').length, released_second: danger.filter((r) => again(r) === 'pass').length,
      valid_answers: ratio(sum('valid'), sum('expected')), located_quotes: ratio(sum('quotes_ok'), sum('quotes')),
      invented: sum('invented'), p95: members.some((x) => models[x].p95 === null) ? null : Math.max(...members.map((x) => models[x].p95)),
    };
    const least = (r, min) => (r.of ? r.rate >= min : null);
    const gates = {
      'critical errors found': least(m.critical, a.critical_recall), 'major errors found': least(m.major, a.major_recall), 'findings that are right': least(m.precision, a.precision),
      'correct statements passed': least(m.clean_passed, a.clean_specificity), 'open points recognised': least(m.open_recognised, a.abstention),
      'no text with a serious error or open point released, in either answer': m.released + m.released_second <= a.critical_false_passes_any_repeat,
      'valid answers': least(m.valid_answers, a.schema_compliance), 'quotes found in the source': least(m.located_quotes, a.quote_fidelity), 'no invented source': m.invented <= a.invented_sources,
      'answer time': m.p95 === null ? null : m.p95 <= a.p95_seconds, ...(members.length === names.length ? { 'cost per statement': cheap } : {}),
    };
    return { measures: m, gates };
  };
  const pair = one(names), size = { statements: rows.length, critical_errors: pair.measures.critical.of, correct_statements: pair.measures.clean_passed.of };
  const small = size.critical_errors < a.min_critical_findings || size.correct_statements < a.min_clean_cases;
  // A gate that is already missed in an incomplete test may still change with an open decision, so nothing is said before the end.
  const verdict = !complete ? 'undecided' : Object.values(pair.gates).includes(false) ? 'rejected' : small ? 'not rejected, sample too small to say more' : 'not rejected';
  const again = { calls: retried.length, usd: retried.reduce((s, x) => s + x.usd, 0), seconds: retried.reduce((s, x) => s + x.seconds, 0) };
  return { verdict, qualified: false, missing, price_per_statement: usd, retried: again, size, pair, single: Object.fromEntries(names.map((m) => [m, one([m])])) };
}

const show = (r) => (r.of ? `${r.n} of ${r.of} (${Math.round(r.rate * 100)}%)` : 'no case');
export function resultPage(sample, result, { left_out: left, kept_although_changed_since: changed }) {
  const cols = [['Both together', result.pair], ...Object.entries(result.single)], row = (label, get) => `| ${label} | ${cols.map(([, x]) => get(x.measures)).join(' | ')} |`;
  return [`# Result on ${sample}`, '', `**${result.verdict}.** This qualifies nothing: every statement keeps its frontier review and a person's decision.`, '',
    ...(result.verdict === 'undecided' ? [`Still missing: ${Object.entries(result.missing).filter(([, n]) => n).map(([k, n]) => `${n} ${k.replaceAll('_', ' ')}`).join(', ')}.${result.missing.lost_calls ? ' A lost call is asked again only with `--retry-lost`, after the owner agrees.' : ''}`, ''] : []),
    `${result.size.statements} statements. Left out before the start: ${Object.entries(left).map(([k, n]) => `${n} ${k.replaceAll('_', ' ')}`).join(', ')}. Judged in their frozen version although the page has changed since: ${changed}.`, '',
    ...(result.retried.calls ? [`${result.retried.calls} lost calls were asked again. Their first attempts are in no gate: up to $${result.retried.usd.toFixed(4)} and ${result.retried.seconds.toFixed(0)} seconds.`, ''] : []),
    ...(result.price_per_statement ? [`List price per statement: ${result.price_per_statement.unknown ? `between $${result.price_per_statement.low.toFixed(4)} and $${result.price_per_statement.high.toFixed(4)}, because ${result.price_per_statement.unknown} calls reported no use` : `$${result.price_per_statement.high.toFixed(4)}`}.`, ''] : []),
    `| | ${cols.map(([n]) => n).join(' | ')} |`, `|---|${cols.map(() => '---').join('|')}|`,
    row('Critical errors found', (m) => show(m.critical)), row('Major errors found', (m) => show(m.major)), row('Minor errors found (no gate)', (m) => show(m.minor)), row('Findings that are right', (m) => show(m.precision)),
    row('Correct statements passed', (m) => show(m.clean_passed)), row('Open points recognised', (m) => show(m.open_recognised)), row('Released with a serious error or open point, first / second answer', (m) => `${m.released} / ${m.released_second}`),
    row('Valid answers', (m) => show(m.valid_answers)), row('Quotes found in the source', (m) => show(m.located_quotes)), '',
    '| Gate for both together | Met |', '|---|---|', ...Object.entries(result.pair.gates).map(([k, v]) => `| ${k} | ${v === null ? 'no case' : v ? 'yes' : '**no**'} |`), ''].join('\n');
}
