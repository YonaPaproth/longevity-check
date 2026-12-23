// Polite, cached HTTP for the reconciliation pipeline.
//
//  - Descriptive User-Agent, per-host minimum interval, bounded global concurrency.
//  - Retry cap with exponential backoff; honours Retry-After on 429/503.
//  - Every answer (including 404 "not found") is cached on disk, so repeated runs make no API calls.
//  - --offline reads the cache only; a missing entry is reported as an error, never as "no result".
//  - The fetch implementation is injectable so tests run without network access.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const USER_AGENT = 'MikroScoreReconciliation/1.0 (https://github.com/YonaPaproth/longevity-check; reconciliation dry-run)';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function cacheKey(url) {
  return crypto.createHash('sha256').update(url).digest('hex');
}

export class CachedHttp {
  /**
   * @param {object} o
   * @param {string} o.cacheDir
   * @param {typeof fetch} [o.fetchImpl]
   * @param {boolean} [o.offline]       use the cache only
   * @param {boolean} [o.refresh]       ignore existing cache entries and overwrite them
   * @param {number}  [o.concurrency]   global in-flight requests (1..4)
   * @param {number}  [o.maxRetries]    retries after the first attempt (cap 5)
   * @param {number}  [o.backoffMs]     base delay for exponential backoff
   * @param {number}  [o.timeoutMs]
   * @param {Record<string, number>} [o.minIntervalMs] per host minimum spacing
   */
  constructor(o) {
    this.cacheDir = o.cacheDir;
    this.fetchImpl = o.fetchImpl ?? fetch;
    this.offline = !!o.offline;
    this.refresh = !!o.refresh;
    this.concurrency = Math.min(4, Math.max(1, o.concurrency ?? 3));
    this.maxRetries = Math.min(5, Math.max(0, o.maxRetries ?? 3));
    this.backoffMs = o.backoffMs ?? 1000;
    this.timeoutMs = o.timeoutMs ?? 20000;
    this.minIntervalMs = { 'pubchem.ncbi.nlm.nih.gov': 250, default: 100, ...(o.minIntervalMs ?? {}) };
    this.active = 0;
    this.queue = [];
    this.nextSlot = new Map(); // host -> earliest next start (ms epoch)
    this.stats = { network: 0, cacheHits: 0, retries: 0, errors: 0 };
    this.used = new Map(); // cache key -> body digest, for the report's responses_digest
  }

  filePath(url) {
    const host = new URL(url).host;
    const key = cacheKey(url);
    return path.join(this.cacheDir, host, `${key}.json`);
  }

  readCache(url) {
    const file = this.filePath(url);
    if (!fs.existsSync(file)) return null;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      return null; // a corrupt entry is treated as a miss
    }
  }

  writeCache(url, entry) {
    const file = this.filePath(url);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(entry));
    fs.renameSync(tmp, file);
  }

  note(url, entry) {
    this.used.set(cacheKey(url), crypto.createHash('sha256').update(`${entry.status}:${entry.body}`).digest('hex').slice(0, 16));
  }

  /** Digest over all responses this run relied on; identical cache content gives an identical digest. */
  responsesDigest() {
    const h = crypto.createHash('sha256');
    for (const k of [...this.used.keys()].sort()) h.update(`${k}:${this.used.get(k)}\n`);
    return h.digest('hex').slice(0, 16);
  }

  /**
   * GET a JSON document.
   * Returns { ok, status, json, error?, cached }.
   *  - status 404 is a valid cached answer ("no such record"), ok=false, json=null.
   *  - an error (network failure, 5xx after retries, offline cache miss) has error set and is never cached.
   */
  async getJson(url) {
    if (!this.refresh) {
      const hit = this.readCache(url);
      if (hit) {
        this.stats.cacheHits += 1;
        this.note(url, hit);
        return this.toResult(hit, true);
      }
    }
    if (this.offline) {
      this.stats.errors += 1;
      return { ok: false, status: 0, json: null, cached: false, error: `offline: no cache entry for ${url}` };
    }
    return this.schedule(() => this.fetchWithRetry(url));
  }

  toResult(entry, cached) {
    let json = null;
    if (entry.status >= 200 && entry.status < 300) {
      try {
        json = JSON.parse(entry.body);
      } catch {
        return { ok: false, status: entry.status, json: null, cached, error: 'invalid JSON in response' };
      }
    }
    return { ok: entry.status >= 200 && entry.status < 300, status: entry.status, json, cached };
  }

  schedule(task) {
    return new Promise((resolve, reject) => {
      this.queue.push({ task, resolve, reject });
      this.pump();
    });
  }

  pump() {
    while (this.active < this.concurrency && this.queue.length > 0) {
      const { task, resolve, reject } = this.queue.shift();
      this.active += 1;
      task().then(resolve, reject).finally(() => {
        this.active -= 1;
        this.pump();
      });
    }
  }

  async waitForHost(host) {
    const gap = this.minIntervalMs[host] ?? this.minIntervalMs.default;
    const now = Date.now();
    const slot = Math.max(now, this.nextSlot.get(host) ?? 0);
    this.nextSlot.set(host, slot + gap);
    if (slot > now) await sleep(slot - now);
  }

  async fetchWithRetry(url) {
    const host = new URL(url).host;
    let lastError = 'unknown error';
    for (let attempt = 0; attempt <= this.maxRetries; attempt++) {
      if (attempt > 0) this.stats.retries += 1;
      await this.waitForHost(host);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        this.stats.network += 1;
        const res = await this.fetchImpl(url, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: controller.signal });
        const body = await res.text();
        clearTimeout(timer);
        if (res.status === 429 || res.status >= 500) {
          lastError = `HTTP ${res.status}`;
          const retryAfter = Number(res.headers?.get?.('retry-after'));
          const wait = Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter * 1000, 60000) : this.backoffMs * 2 ** attempt;
          if (attempt < this.maxRetries) {
            await sleep(wait);
            continue;
          }
          break;
        }
        const entry = { url, status: res.status, body: res.status === 404 ? '' : body };
        // Cache successes and definitive "not found". Other 4xx are request problems and stay uncached.
        if ((res.status >= 200 && res.status < 300) || res.status === 404) {
          this.writeCache(url, entry);
          this.note(url, entry);
          return this.toResult(entry, false);
        }
        lastError = `HTTP ${res.status}`;
        break;
      } catch (error) {
        clearTimeout(timer);
        lastError = error?.name === 'AbortError' ? `timeout after ${this.timeoutMs} ms` : String(error?.message ?? error);
        if (attempt < this.maxRetries) await sleep(this.backoffMs * 2 ** attempt);
      }
    }
    this.stats.errors += 1;
    return { ok: false, status: 0, json: null, cached: false, error: `${lastError} (${url})` };
  }
}
