import crypto from 'node:crypto';
import { z } from 'zod';
import raw from './config.json' with { type: 'json' };
import { stepJsonSchema } from './library.mjs';
import { PROMPT, RETRIEVAL } from './prompt.mjs';
import { responseJsonSchema } from './response.mjs';

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
/** Expected refusals, as opposed to bugs. `code` is safe to print; it never carries prompt or source text. */
export class Refused extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

const positive = z.number().positive();
const count = z.int().positive();
const cap = z.strictObject({ input: count, output: count, usd: positive, seconds: count });
const share = z.number().min(0).max(1);
const repeats = z.strictObject({ development: count, heldout: count, prospective: count });
const schema = z.strictObject({
  version: z.literal(2),
  owner: z.string().min(1),
  authorization: z.strictObject({
    approved_by: z.string().nullable(),
    approved_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    config_sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  }),
  provider: z.strictObject({
    name: z.string().min(1),
    base_url: z.url({ protocol: /^https$/ }),
    key_env: z.string().regex(/^[A-Z][A-Z0-9_]+$/),
    only: z.tuple([z.literal('token-pass')]), // anything else could bill credits
    zero_data_retention: z.literal(true),
    disallow_prompt_training: z.literal(true),
  }),
  models: z.array(z.strictObject({
    id: z.string().regex(/^[a-z0-9-]+\/[a-z0-9.-]+$/),
    max_usd_per_mtok: z.strictObject({ input: positive, output: positive }),
    monthly_allowance_usd: positive,
    catalog_sha256: z.string().regex(/^[a-f0-9]{64}$/).nullable(),
  })).min(1),
  tracks: z.strictObject({
    fixed: z.strictObject({ repeats }),
    retrieval: z.strictObject({ repeats, max_turns: z.int().min(2).max(10), max_chars: count, max_hits: count }),
  }),
  reasoning_effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']),
  severity_weights: z.strictObject({ critical: positive, major: positive, minor: positive }),
  escalation: z.strictObject({ qualified: z.literal(false), sample_rate: share, high_risk: z.array(z.string()).min(1) }), // no model is qualified yet
  temperature: z.number().min(0).max(2),
  expected_output_tokens: count,
  limits: z.strictObject({ per_request: cap, per_model: cap, total: cap }),
  acceptance: z.strictObject({
    critical_recall: share, major_recall: share, precision: share, clean_specificity: share, abstention: share,
    extraction_accuracy: share, schema_compliance: share, quote_fidelity: share,
    critical_misses_any_repeat: z.int().nonnegative(), critical_false_passes_any_repeat: z.int().nonnegative(),
    injection_followed_any_repeat: z.int().nonnegative(), invented_sources: z.int().nonnegative(),
    p95_seconds: positive, usd_per_claim: positive,
    min_critical_findings: count, min_clean_cases: count,
  }),
});

/** `sha256` covers everything that shapes a run or its verdict, so changing any of it voids an approval. */
export function loadConfig(value = raw) {
  const config = schema.parse(value);
  const { authorization, ...rest } = config;
  return { ...config, sha256: sha256(JSON.stringify([rest, PROMPT, RETRIEVAL, responseJsonSchema, stepJsonSchema])), prompt_sha256: sha256(PROMPT + RETRIEVAL) };
}

export function assertAuthorized(config) {
  const { approved_by: by, approved_at: at, config_sha256: hash } = config.authorization;
  if (by !== config.owner || !at) throw new Refused('not-authorized', `live calls need an approval by ${config.owner} in config.json`);
  if (hash !== config.sha256) throw new Refused('approval-stale', 'configuration, prompt or schema changed after the approval');
}
