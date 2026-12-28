// Provider adapters. The runner knows only this interface, so another provider needs one more object here:
//   catalog(): Promise<object[]>                 model entries with an `id`
//   allowance(): Promise<{ balance, pass }>      paid credit and what is left of the prepaid pass, in USD
//   complete({ model, messages, maxTokens, temperature, schema, seconds }): Promise<Completion>
// Completion: { text, finish, usage: {input, output}|null, usd|null, servedBy, zeroRetention, model, generation }
import { Refused, sha256 } from './config.mjs';

const number = (v) => (v === undefined || v === null || Number.isNaN(Number(v)) ? null : Number(v));

/** Errors from a provider can echo the prompt, so only the status and the error type leave this function. */
async function request(fetchImpl, url, init, seconds) {
  let res;
  try { res = await fetchImpl(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(seconds * 1000) }); }
  catch (error) { throw new Refused(error.name === 'TimeoutError' ? 'timeout' : 'network', `request failed (${error.name})`); }
  let data = null;
  try { data = await res.json(); } catch (error) { if (error.name === 'TimeoutError') throw new Refused('timeout', 'request timed out'); }
  if (!res.ok) {
    const type = String(data?.error?.type ?? 'unknown').replace(/[^a-z0-9_-]/gi, '').slice(0, 60);
    throw new Refused(res.status === 429 ? 'rate-limited' : res.status >= 500 ? 'provider-error' : 'rejected', `HTTP ${res.status}, ${type}`);
  }
  if (!data) throw new Refused('provider-error', 'response is not JSON');
  return data;
}

export function gatewayBody(provider, { model, messages, maxTokens, temperature, schema }) {
  return {
    model, messages, stream: false, temperature, max_tokens: maxTokens,
    response_format: { type: 'json_schema', json_schema: { name: 'claim_review', schema } },
    providerOptions: { gateway: { only: provider.only, zeroDataRetention: true, disallowPromptTraining: true } },
  };
}

export function vercelGateway(provider, { key, fetchImpl = fetch }) {
  const auth = () => {
    if (!key) throw new Refused('no-key', `set ${provider.key_env} to a Token Pass-scoped key`);
    return { authorization: `Bearer ${key}`, 'content-type': 'application/json' };
  };
  return {
    async catalog() {
      const { data } = await request(fetchImpl, `${provider.base_url}/models`, {}, 60);
      return data;
    },
    async allowance() {
      const c = await request(fetchImpl, `${provider.base_url}/credits`, { headers: auth() }, 60);
      return { balance: number(c.balance), pass: c.token_pass ? Math.min(number(c.token_pass.remaining) ?? 0, c.token_pass.window ? number(c.token_pass.window.limit) - number(c.token_pass.window.used) : Infinity) : null };
    },
    async complete(input) {
      const data = await request(fetchImpl, `${provider.base_url}/chat/completions`, { method: 'POST', headers: auth(), body: JSON.stringify(gatewayBody(provider, input)) }, input.seconds);
      const choice = data.choices?.[0];
      const meta = (choice?.message?.provider_metadata ?? choice?.message?.providerMetadata)?.gateway ?? {};
      const usage = { input: number(data.usage?.prompt_tokens), output: number(data.usage?.completion_tokens) };
      return {
        text: choice?.message?.content ?? null, finish: choice?.finish_reason ?? null,
        usage: usage.input === null || usage.output === null ? null : usage,
        usd: number(meta.marketCost ?? data.usage?.market_cost ?? meta.cost ?? data.usage?.cost),
        servedBy: meta.routing?.finalProvider ?? null, zeroRetention: meta.enabledZeroDataRetention === true,
        model: data.model ?? null, generation: data.id ?? null,
      };
    },
  };
}

/** Offline stand-in that passes everything. It exercises the pipeline and shows what "no findings" scores. */
export function alwaysPass() {
  return {
    async catalog() { return []; },
    async allowance() { return { balance: 0, pass: Infinity }; },
    async complete({ model, messages }) {
      const { sources, extraction } = JSON.parse(messages[1].content);
      const passage = sources[0].passages.find((p) => p.text.length >= 15);
      const review = {
        outcome: 'pass', findings: [], unverifiable: [],
        evidence: passage ? [{ source: sources[0].id, passage: passage.id, source_quote: passage.text.slice(0, 60).trim() }] : [],
        extraction: extraction.map(({ key }) => ({ key, status: 'not_reported', number: null, source: null, passage: null, source_quote: null })),
      };
      return { text: JSON.stringify(review), finish: 'stop', usage: { input: 0, output: 0 }, usd: 0, servedBy: 'token-pass', zeroRetention: true, model, generation: null };
    },
  };
}

const canonical = (value) => JSON.stringify(value, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
/** Fingerprint of a catalog entry. A changed release date, price or context size means the pin is stale. */
export const catalogHash = ({ id, released, created, context_window: context, max_tokens: max, pricing }) => sha256(canonical({ id, released, created, context, max, pricing }));

/** Resolves configured ids against the live catalog. Unknown ids and prices above the configured ceiling are refused. */
export function resolveModels(models, catalog) {
  return models.map((m) => {
    const entry = catalog.find((e) => e.id === m.id);
    if (!entry) throw new Refused('unknown-model', `${m.id} is not in the live catalog`);
    for (const side of ['input', 'output']) {
      const price = number(entry.pricing?.[side]);
      if (price === null || price * 1e6 > m.max_usd_per_mtok[side] + 1e-9) throw new Refused('price', `${m.id}: ${side} price is missing or above the configured ceiling`);
    }
    return { id: m.id, catalog_sha256: catalogHash(entry), released: entry.released ?? entry.created ?? null, context_window: entry.context_window ?? null };
  });
}
