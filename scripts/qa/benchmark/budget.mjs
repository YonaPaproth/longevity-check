// Append-only spending record. Worst case is reserved before a call and settled after it. A reservation without a
// settlement (crash, timeout, missing usage) counts in full.
import fs from 'node:fs';
import path from 'node:path';
import { Refused } from './config.mjs';

export const DIMENSIONS = ['input', 'output', 'usd', 'seconds'];
const ZERO = { input: 0, output: 0, usd: 0, seconds: 0 };
const add = (a, b) => Object.fromEntries(DIMENSIONS.map((k) => [k, a[k] + b[k]]));
const over = (limit, amount) => DIMENSIONS.filter((k) => !(amount[k] <= limit[k] + 1e-9));

export const price = (model, { input, output }) => (input * model.max_usd_per_mtok.input + output * model.max_usd_per_mtok.output) / 1e6;
/** One token per 2.5 bytes is above what English or German prose needs, so the reservation is an upper estimate. */
export const inputCeiling = (messages, schema) => Math.ceil(Buffer.byteLength(JSON.stringify(messages) + JSON.stringify(schema)) / 2.5);
export const inputExpected = (messages, schema) => Math.ceil(Buffer.byteLength(JSON.stringify(messages) + JSON.stringify(schema)) / 4);

export class Budget {
  constructor(dir, limits) {
    Object.assign(this, { file: path.join(dir, 'ledger.jsonl'), lock: path.join(dir, 'ledger.lock'), limits });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }

  /** A crash can cut off the last line. Then its call was not sent yet, or its reservation still counts in full. Any other damage is an error. */
  lines() {
    const text = fs.existsSync(this.file) ? fs.readFileSync(this.file, 'utf8') : '', end = text.lastIndexOf('\n') + 1;
    return { whole: text.slice(0, end), torn: text.slice(end) };
  }

  entries() { return this.lines().whole.split('\n').filter(Boolean).map((l) => JSON.parse(l)); }

  append(entry) {
    const { whole, torn } = this.lines();
    if (torn) { fs.appendFileSync(`${this.file}.torn`, `${torn}\n`, { mode: 0o600 }); fs.truncateSync(this.file, Buffer.byteLength(whole)); }
    fs.appendFileSync(this.file, `${JSON.stringify({ at: new Date().toISOString(), ...entry })}\n`, { mode: 0o600 });
  }

  /** One run at a time per store, so two processes cannot spend the same remainder. */
  acquire() {
    try { fs.writeFileSync(this.lock, String(process.pid), { flag: 'wx', mode: 0o600 }); }
    catch { throw new Refused('locked', `another run holds ${this.lock}; delete it only if that run is dead`); }
    return () => fs.rmSync(this.lock, { force: true });
  }

  /** Newest amount per started call. A released call never ran, so it costs nothing and may be started again. */
  calls() {
    const calls = new Map();
    for (const e of this.entries()) {
      if (e.type === 'reserve' || e.type === 'settle') calls.set(e.id, { model: e.model, amount: e.amount });
      else if (e.type === 'release') calls.delete(e.id);
    }
    return calls;
  }

  spent(model = null) {
    return [...this.calls().values()].filter((e) => !model || e.model === model).reduce((sum, e) => add(sum, e.amount), ZERO);
  }

  reserve(id, model, amount) {
    if (this.calls().has(id)) throw new Refused('duplicate', `${id} was already started`);
    const checks = [['request', this.limits.per_request, amount], ['model', this.limits.per_model, add(this.spent(model), amount)], ['total', this.limits.total, add(this.spent(), amount)]];
    for (const [scope, limit, value] of checks) {
      const failed = over(limit, value);
      if (failed.length) throw new Refused(`budget-${scope}`, `${scope} limit for ${failed.join(', ')} would be passed`);
    }
    this.append({ type: 'reserve', id, model, amount });
  }

  settle(id, model, amount) { this.append({ type: 'settle', id, model, amount }); }

  release(id) { this.append({ type: 'release', id }); }

  /** Lets an interrupted multi-turn case start again. What it already cost stays on the books. */
  reopen(key) {
    const tag = `abandoned-${new Date().toISOString()}`;
    for (const [id, { model, amount }] of this.calls()) if (id === key || id.startsWith(`${key}-`)) { this.settle(`${tag}-${id}`, model, amount); this.release(id); }
  }
}
