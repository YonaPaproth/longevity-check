import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { assertAuthorized, Refused, sha256 } from './config.mjs';
import { Budget, inputCeiling, inputExpected, price } from './budget.mjs';
import { caseSetHash } from './cases.mjs';
import { buildMessages } from './prompt.mjs';
import { resolveModels } from './providers.mjs';
import { checkResponse, responseJsonSchema } from './response.mjs';

const write = (file, value) => fs.writeFileSync(file, `${JSON.stringify(value, null, 1)}\n`, { flag: 'wx', mode: 0o600 });
const requestId = (config, set, item, model, repeat) => sha256([config.sha256, set, item.id, model, repeat].join('|')).slice(0, 16);

/** Same amount as reserved before a live call, so the plan and the enforcement cannot drift apart. */
export function worstCase(config, model, messages) {
  const amount = { input: inputCeiling(messages, responseJsonSchema), output: config.limits.per_request.output };
  return { ...amount, usd: price(model, amount), seconds: config.limits.per_request.seconds };
}

/** Offline estimate. Nothing is sent. */
export function plan(config, cases, splits = ['development', 'heldout']) {
  const rows = config.models.flatMap((model) => splits.map((split) => {
    const items = cases.filter((c) => c.split === split);
    const repeats = config.repeats[split];
    const row = { model: model.id, split, cases: items.length, requests: items.length * repeats, input: 0, expected_usd: 0, worst_usd: 0, too_large: [] };
    for (const item of items) {
      const messages = buildMessages(item);
      const input = inputExpected(messages, responseJsonSchema);
      const worst = worstCase(config, model, messages);
      row.input += input * repeats;
      row.expected_usd += price(model, { input, output: config.expected_output_tokens }) * repeats;
      row.worst_usd += worst.usd * repeats;
      if (['input', 'output', 'usd'].some((k) => worst[k] > config.limits.per_request[k])) row.too_large.push(item.id);
    }
    row.allowance_share = row.expected_usd / model.monthly_allowance_usd;
    return row;
  }));
  return { config_sha256: config.sha256, case_set: caseSetHash(cases), rows, expected_usd: rows.reduce((s, r) => s + r.expected_usd, 0), worst_usd: rows.reduce((s, r) => s + r.worst_usd, 0) };
}

/** Everything a live run needs, checked before the first model call. */
async function preflight(config, provider, models) {
  assertAuthorized(config);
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

/**
 * Reads cases only. References are never opened here.
 * @param {'live'|'simulate'} mode
 */
export async function run({ config, cases, split, provider, store, mode, modelIds = null, now = () => performance.now() }) {
  const models = config.models.filter((m) => !modelIds || modelIds.includes(m.id));
  if (!models.length || (modelIds && models.length !== modelIds.length)) throw new Refused('unknown-model', 'a requested model is not in config.json');
  const items = cases.filter((c) => c.split === split);
  if (!items.length) throw new Refused('empty', `there are no ${split} cases`);
  const set = caseSetHash(cases);
  const root = path.join(store, mode);
  const budget = new Budget(root, config.limits);
  const release = budget.acquire();
  try {
    // A held-out set answers one question once. A second configuration on it would be tuning on the test.
    const used = budget.entries().find((e) => e.type === 'heldout' && e.case_set === set);
    if (split === 'heldout' && used && used.config_sha256 !== config.sha256) throw new Refused('heldout-used', 'these held-out cases were already run with another configuration');
    const checked = mode === 'live' ? await preflight(config, provider, models) : { resolved: models.map((m) => ({ id: m.id })), allowance: null };
    if (split === 'heldout' && !used) budget.append({ type: 'heldout', case_set: set, config_sha256: config.sha256 });

    const id = `${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(3).toString('hex')}`;
    const dir = path.join(root, 'runs', id);
    fs.mkdirSync(path.join(dir, 'results'), { recursive: true, mode: 0o700 });
    write(path.join(dir, 'manifest.json'), { version: 1, id, mode, split, provider: config.provider.name, config_sha256: config.sha256, prompt_sha256: config.prompt_sha256, case_set: set, models: checked.resolved, repeats: config.repeats[split], allowance_before: checked.allowance });

    const summary = { id, dir, done: 0, skipped: 0, failed: 0, stopped: null };
    let errorsInRow = 0;
    outer: for (const model of models) for (const item of items) for (let repeat = 1; repeat <= config.repeats[split]; repeat++) {
      const key = requestId(config, set, item, model.id, repeat);
      if (mode === 'live' && budget.calls().has(key)) { summary.skipped++; continue; } // resume, never repeat
      const messages = buildMessages(item);
      const reserve = worstCase(config, model, messages);
      const attempt = mode === 'live' ? key : `${id}-${key}`;
      try { budget.reserve(attempt, model.id, reserve); } catch (error) { summary.stopped = error.code; break outer; }
      const started = now();
      const result = { case: item.id, model: model.id, repeat, status: 'failed', errors: [], raw: null, usage: null, usd: null, seconds: null, finish: null };
      let stop = null;
      try {
        const done = await provider.complete({ model: model.id, messages, maxTokens: reserve.output, temperature: config.temperature, schema: responseJsonSchema, seconds: reserve.seconds });
        result.seconds = (now() - started) / 1000;
        const actual = { ...(done.usage ?? { input: reserve.input, output: reserve.output }), seconds: result.seconds };
        actual.usd = done.usage ? Math.max(price(model, done.usage), done.usd ?? 0) : reserve.usd;
        budget.settle(attempt, model.id, actual);
        const checkedResponse = checkResponse(done.text, item, { model: model.id, modelVersion: model.catalog_sha256?.slice(0, 12) ?? 'unpinned' });
        Object.assign(result, checkedResponse, { raw: done.text, usage: done.usage, usd: actual.usd, finish: done.finish, generation: done.generation });
        const broken = violations(done, model);
        if (broken.length) stop = broken.join('+');
        else if (['input', 'output', 'usd'].some((k) => actual[k] > reserve[k] + 1e-9)) stop = 'reservation-exceeded';
        errorsInRow = 0;
      } catch (error) {
        if (!(error instanceof Refused)) throw error;
        // The gateway refused the call, so nothing ran: 429 is the five-hour window, any other rejection concerns key,
        // retention or model. None is worth repeating now, and the case stays open for a later run.
        if (['rate-limited', 'rejected', 'no-key'].includes(error.code)) {
          budget.release(attempt);
          summary.stopped = `${error.code}: ${error.message}`;
          budget.append({ type: 'stop', run: id, reason: summary.stopped });
          break outer;
        }
        result.seconds = (now() - started) / 1000;
        result.errors = [error.code];
        budget.settle(attempt, model.id, { ...reserve, seconds: result.seconds }); // unknown usage is charged in full
        if (++errorsInRow >= 3) stop = 'three-errors-in-a-row';
      }
      write(path.join(dir, 'results', `${key}.json`), result);
      summary[result.status === 'failed' ? 'failed' : 'done']++;
      if (stop) { summary.stopped = stop; budget.append({ type: 'stop', run: id, reason: stop }); break outer; }
    }
    if (mode === 'live') {
      const after = await provider.allowance().catch(() => null);
      const paid = after?.balance === null || after === null ? null : checked.allowance.balance - after.balance;
      if (paid === null || paid > 1e-9) summary.stopped = [summary.stopped, paid === null ? 'balance-not-readable-after-run' : 'credit-balance-fell'].filter(Boolean).join('+');
      Object.assign(summary, { paid_usd: paid });
    }
    write(path.join(dir, 'summary.json'), { ...summary, dir: undefined, spent: budget.spent() });
    return summary;
  } finally { release(); }
}

export function readRuns(root, ids) {
  return ids.map((id) => {
    const dir = path.join(root, 'runs', path.basename(id));
    const read = (f) => JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
    return { manifest: read('manifest.json'), results: fs.readdirSync(path.join(dir, 'results')).sort().map((f) => read(path.join('results', f))) };
  });
}
