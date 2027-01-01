import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertAuthorized, Refused, sha256 } from './config.mjs';
import { Budget, inputCeiling, inputExpected, price } from './budget.mjs';
import { caseHash, caseSetHash } from './cases.mjs';
import { openLibrary, step, stepJsonSchema } from './library.mjs';
import { buildMessages } from './prompt.mjs';
import { resolveModels } from './providers.mjs';
import { checkResponse, responseJsonSchema } from './response.mjs';

/** Complete or not there: written beside the target, then renamed. A crash can only leave `FILE.tmp`. Nothing is overwritten. */
const write = (file, value) => {
  if (fs.existsSync(file)) throw new Error(`${file} exists`);
  fs.writeFileSync(`${file}.tmp`, `${JSON.stringify(value, null, 1)}\n`, { flag: 'wx', mode: 0o600, flush: true });
  fs.renameSync(`${file}.tmp`, file);
};
// Content decides: a changed source, claim, prompt, policy or model makes a new request, everything else is reused.
/** Also the name of the result file, so a reader can find one answer without opening others. */
export const requestId = (config, track, item, model, repeat) => sha256([config.sha256, track, caseHash(item), model, repeat].join('|')).slice(0, 16);
const active = (cases, split) => cases.filter((c) => c.split === split && !c.quarantine);

/** Same amount as reserved before a live call, so the plan and the enforcement cannot drift apart. */
export function worstCase(config, model, messages, schema = responseJsonSchema) {
  const amount = { input: inputCeiling(messages, schema), output: config.limits.per_request.output };
  return { ...amount, usd: price(model, amount), seconds: config.limits.per_request.seconds };
}

/** Offline estimate. Nothing is sent. The retrieval track is estimated as: search, open the cited source, answer. */
export function plan(config, cases, track = 'fixed', splits = ['development', 'heldout', 'prospective']) {
  const { repeats, max_turns: turns = 1, max_chars: maxChars = 0 } = config.tracks[track];
  const rows = config.models.flatMap((model) => splits.map((split) => {
    const items = active(cases, split);
    const row = { model: model.id, split, cases: items.length, calls: 0, input: 0, expected_usd: 0, worst_usd: 0, too_large: [] };
    for (const item of items) {
      const messages = buildMessages(item, track, turns);
      const schema = track === 'fixed' ? responseJsonSchema : stepJsonSchema;
      const first = inputExpected(messages, schema);
      const opened = Math.min(maxChars, item.sources.reduce((n, s) => n + s.passages.reduce((m, p) => m + p.text.length, 0), 0)) / 4;
      const steps = track === 'fixed' ? [first] : [first, first + 1000, first + 1500 + opened];
      const worst = worstCase(config, model, messages, schema);
      const n = repeats[split];
      row.calls += steps.length * n;
      row.input += Math.ceil(steps.reduce((s, x) => s + x, 0)) * n;
      // Only the last step carries a full answer.
      row.expected_usd += steps.reduce((s, input, i) => s + price(model, { input, output: i === steps.length - 1 ? config.expected_output_tokens : 1000 }), 0) * n;
      const growth = track === 'fixed' ? 0 : (maxChars / 2.5) * (turns * (turns - 1)) / 2;
      row.worst_usd += (worst.usd * turns + price(model, { input: growth, output: 0 })) * n;
      if (['input', 'output', 'usd'].some((k) => worst[k] > config.limits.per_request[k])) row.too_large.push(item.id);
    }
    row.allowance_share = row.expected_usd / model.monthly_allowance_usd;
    return row;
  })).filter((r) => r.cases);
  const sum = (k) => rows.reduce((s, r) => s + r[k], 0);
  return { track, config_sha256: config.sha256, case_set: caseSetHash(cases), quarantined: cases.filter((c) => c.quarantine).length, rows, calls: sum('calls'), expected_usd: sum('expected_usd'), worst_usd: sum('worst_usd'), hard_stop_usd: config.limits.total.usd };
}

/** Everything a live run needs, checked before the first model call. */
async function preflight(config, provider, models) {
  assertAuthorized(config);
  return ready(provider, models);
}
/** The technical half of it. A caller with its own form of approval (scripts/qa/discover) checks that first. */
export async function ready(provider, models) {
  for (const m of models) if (!m.catalog_sha256) throw new Refused('not-pinned', `${m.id} has no catalog fingerprint; run "pin" and have the result reviewed`);
  const resolved = resolveModels(models, await provider.catalog());
  for (const [i, m] of models.entries()) if (resolved[i].catalog_sha256 !== m.catalog_sha256) throw new Refused('catalog-changed', `${m.id} changed in the catalog since it was pinned`);
  const allowance = await provider.allowance();
  if (allowance.pass === null) throw new Refused('no-token-pass', 'the team has no active Token Pass, so calls would be paid');
  if (allowance.balance === null) throw new Refused('no-balance', 'the credit balance cannot be read, so a paid call could not be noticed');
  return { resolved, allowance };
}

/** Proof, per response, that the pass paid, the right model answered and nothing was retained. Missing proof counts as failure. */
function violations(done, model) {
  return [
    done.servedBy !== 'token-pass' && 'not-served-by-token-pass',
    !done.zeroRetention && 'zero-retention-not-confirmed',
    done.model !== model.id && 'other-model',
  ].filter(Boolean);
}

export const NOT_RUN = ['rate-limited', 'rejected', 'no-key'];

/** One metered call. `stop` ends the run; a refused call is released because nothing ran. */
export async function call({ config, provider, budget, model, attempt, messages, schema, now }) {
  const reserve = worstCase(config, model, messages, schema);
  budget.reserve(attempt, model.id, reserve);
  const started = now();
  const elapsed = () => (now() - started) / 1000;
  let done;
  try {
    done = await provider.complete({ model: model.id, messages, maxTokens: reserve.output, temperature: config.temperature, effort: config.reasoning_effort, schema, seconds: reserve.seconds });
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    if (NOT_RUN.includes(error.code)) budget.release(attempt);
    else budget.settle(attempt, model.id, { ...reserve, seconds: elapsed() }); // unknown usage is charged in full
    return { error, seconds: elapsed(), unpriced: true, charged: NOT_RUN.includes(error.code) ? 0 : reserve.usd };
  }
  const usage = done.usage ?? { input: reserve.input, output: reserve.output };
  const actual = { input: usage.input, output: usage.output, seconds: elapsed(), usd: done.usage ? Math.max(price(model, usage), done.usd ?? 0) : reserve.usd };
  budget.settle(attempt, model.id, actual);
  const broken = violations(done, model);
  if (!broken.length && ['input', 'output', 'usd'].some((k) => actual[k] > reserve[k] + 1e-9)) broken.push('reservation-exceeded');
  return { done, usage, seconds: actual.seconds, unpriced: !done.usage, charged: actual.usd, stop: broken.join('+') || null };
}

/** Works through one case. Fixed track: one call. Retrieval track: at most max_turns calls over the closed library. */
async function review(context, item, key) {
  const { config, model, track, cases, openSources } = context;
  const total = { raw: null, usage: { input: 0, output: 0, reasoning: 0 }, usd: 0, pass_usd: 0, seconds: 0, calls: 0, provider_attempts: 0, finish: null, generations: [], unpriced_calls: 0, served: null, transcript: [] };
  const turns = track === 'fixed' ? 1 : config.tracks.retrieval.max_turns;
  const library = track === 'fixed' ? null : openSources(cases, item, config.tracks.retrieval);
  const messages = buildMessages(item, track, turns);
  const versions = { model: model.id, modelVersion: model.catalog_sha256?.slice(0, 12) ?? 'unpinned' };
  const shown = [];
  const end = (rest) => ({ ...total, ...rest });
  for (let turn = 1; turn <= turns; turn++) {
    const r = await call({ ...context, attempt: turn === 1 ? key : `${key}-${turn}`, messages, schema: library ? stepJsonSchema : responseJsonSchema });
    total.seconds += r.seconds; total.usd += r.charged;
    if (r.unpriced) total.unpriced_calls++; // `usd` then holds the reservation, an upper limit and no price
    if (r.error) return end({ status: 'provider-error', errors: [r.error.code], error: r.error });
    const { done } = r;
    total.calls++;
    for (const k of ['input', 'output', 'reasoning']) total.usage[k] += r.usage[k] ?? 0;
    total.pass_usd += done.passUsd ?? 0; total.provider_attempts += done.attempts ?? 1;
    Object.assign(total, { raw: done.text, finish: done.finish, served: { model: done.model, provider: done.servedBy, zero_retention: done.zeroRetention } });
    total.generations.push(done.generation);
    if (r.stop) return end({ ...(library ? { status: 'malformed', errors: ['run stopped'] } : checkResponse(done.text, item, versions)), stop: r.stop });
    if (!library) return end(checkResponse(done.text, item, versions));
    let parsed;
    try { parsed = step.safeParse(JSON.parse(done.text)); } catch { parsed = { success: false }; }
    if (!parsed.success) return end({ status: 'malformed', errors: ['not a valid step'] });
    const s = parsed.data;
    if (s.action === 'answer') return end(checkResponse(JSON.stringify(s.review), { ...item, sources: library.seen(), shown: [item.sources.map((x) => x.id), shown] }, versions));
    const result = await (s.action === 'search' ? library.search(s.query ?? '') : library.open(s.source ?? '', s.from));
    shown.push(result);
    total.transcript.push({ turn, action: s.action, query: s.query, source: s.source, from: s.from, result_sha256: sha256(JSON.stringify(result)) });
    messages.push({ role: 'assistant', content: done.text }, { role: 'user', content: JSON.stringify({ result, turns_left: turns - turn }) });
  }
  return end({ status: 'malformed', errors: ['no answer within the allowed turns'] });
}

/**
 * Reads cases only. References are never opened here.
 * @param {'live'|'simulate'} mode
 * @param {'fixed'|'retrieval'} track results of the two are never mixed
 * @param literature opens PubMed in place of the closed library (retrieval track only)
 */
export async function run({ config, cases, split, track = 'fixed', provider, store, mode, modelIds = null, literature = null, now = () => performance.now() }) {
  if (literature && track !== 'retrieval') throw new Refused('track', 'a literature search belongs to the retrieval track');
  const openSources = literature ?? openLibrary;
  const models = config.models.filter((m) => !modelIds || modelIds.includes(m.id));
  if (!models.length || (modelIds && models.length !== modelIds.length)) throw new Refused('unknown-model', 'a requested model is not in config.json');
  const items = active(cases, split);
  if (!items.length) throw new Refused('empty', `there are no ${split} cases`);
  const repeats = config.tracks[track].repeats[split];
  const set = caseSetHash(items);
  const root = path.join(store, mode);
  const budget = new Budget(root, config.limits);
  const release = budget.acquire();
  try {
    // Held-out and prospective cases answer one question once. A second configuration on them would be tuning on the test.
    const reserved = split !== 'development';
    const used = budget.entries().find((e) => e.type === 'reserved-split' && e.case_set === set && e.track === track);
    if (reserved && used && used.config_sha256 !== config.sha256) throw new Refused('heldout-used', `these ${split} cases were already run with another configuration; retire them and use new ones`);
    const checked = mode === 'live' ? await preflight(config, provider, models) : { resolved: models.map((m) => ({ id: m.id })), allowance: null };
    if (reserved && !used) budget.append({ type: 'reserved-split', split, track, case_set: set, config_sha256: config.sha256 });

    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    const dir = path.join(root, 'runs', id);
    fs.mkdirSync(path.join(dir, 'results'), { recursive: true, mode: 0o700 });
    write(path.join(dir, 'manifest.json'), {
      version: 2, id, mode, track, library: track === 'fixed' ? null : literature ? 'pubmed' : 'closed', split, started_at: new Date().toISOString(), provider: config.provider.name, routing: { only: config.provider.only, fallback: false },
      config_sha256: config.sha256, prompt_sha256: config.prompt_sha256, case_set: set, cases: items.map((c) => ({ id: c.id, sha256: caseHash(c) })),
      models: checked.resolved, repeats, temperature: config.temperature, reasoning_effort: config.reasoning_effort, seed: null, max_output_tokens: config.limits.per_request.output, allowance_before: checked.allowance,
    });

    const summary = { id, dir, done: 0, skipped: 0, failed: 0, stopped: null };
    let errorsInRow = 0;
    outer: for (const model of models) for (const item of items) for (let repeat = 1; repeat <= repeats; repeat++) {
      const key = requestId(config, literature ? `${track}-pubmed` : track, item, model.id, repeat);
      if (mode === 'live' && budget.calls().has(key)) { summary.skipped++; continue; } // resume, never repeat
      let result;
      try { result = await review({ config, provider, budget, model, track, cases, openSources, now }, item, mode === 'live' ? key : `${id}-${key}`); }
      catch (error) {
        if (!(error instanceof Refused) || !error.code.startsWith('budget-')) throw error;
        budget.reopen(mode === 'live' ? key : `${id}-${key}`);
        summary.stopped = error.code; break outer;
      }
      const { error, stop, ...rest } = result;
      if (error && NOT_RUN.includes(error.code)) { // stays open for a later run
        if (result.calls) budget.reopen(mode === 'live' ? key : `${id}-${key}`);
        summary.stopped = `${error.code}: ${error.message}`;
        break outer;
      }
      write(path.join(dir, 'results', `${key}.json`), { case: item.id, case_sha256: caseHash(item), model: model.id, repeat, violations: stop ?? null, ...rest });
      summary[error ? 'failed' : 'done']++;
      errorsInRow = error ? errorsInRow + 1 : 0;
      if (stop) summary.stopped = stop;
      else if (errorsInRow >= 3) summary.stopped = 'three-errors-in-a-row';
      if (summary.stopped) break outer;
    }
    if (summary.stopped) budget.append({ type: 'stop', run: id, reason: summary.stopped });
    if (mode === 'live') {
      const after = await provider.allowance().catch(() => null);
      const paid = after === null || after.balance === null ? null : checked.allowance.balance - after.balance;
      if (paid === null || paid > 1e-9) summary.stopped = [summary.stopped, paid === null ? 'balance-not-readable-after-run' : 'credit-balance-fell'].filter(Boolean).join('+');
      Object.assign(summary, { paid_usd: paid, pass_left_usd: after?.pass ?? null });
    }
    write(path.join(dir, 'summary.json'), { ...summary, dir: undefined, spent: budget.spent() });
    return summary;
  } finally { release(); }
}

/** Blind packet for a reviewer outside the gateway, for example the frontier baseline. Same input as the models get. */
export function exportPacket(cases, split, dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  for (const item of active(cases, split)) write(path.join(dir, `${item.id}.json`), { messages: buildMessages(item), response_schema: responseJsonSchema });
}

/** Stores answers of such a reviewer like a run, with the same checks. A missing file stays a missing answer. */
export function importAnswers({ config, cases, split, answers, label, store }) {
  const items = active(cases, split);
  const id = `import-${sha256(`${label}|${new Date().toISOString()}`).slice(0, 12)}`;
  const dir = path.join(store, 'live', 'runs', id);
  fs.mkdirSync(path.join(dir, 'results'), { recursive: true, mode: 0o700 });
  write(path.join(dir, 'manifest.json'), { version: 2, id, mode: 'import', track: 'fixed', split, config_sha256: config.sha256, prompt_sha256: config.prompt_sha256, case_set: caseSetHash(items), models: [{ id: label }], repeats: 1 });
  for (const item of items) {
    const file = path.join(answers, `${item.id}.json`);
    if (!fs.existsSync(file)) continue;
    const raw = fs.readFileSync(file, 'utf8');
    write(path.join(dir, 'results', `${item.id}.json`), { case: item.id, case_sha256: caseHash(item), model: label, repeat: 1, raw, usage: null, usd: null, pass_usd: null, seconds: null, finish: null, ...checkResponse(raw, item, { model: label, modelVersion: 'external' }) });
  }
  return id;
}

export function readRuns(root, ids) {
  return ids.map((id) => {
    const dir = path.join(root, 'runs', path.basename(id));
    const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { manifest: read('manifest.json'), results: fs.readdirSync(path.join(dir, 'results')).sort().map((f) => read(path.join('results', f))) };
  });
}
