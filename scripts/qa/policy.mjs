import { z } from 'zod';
import raw from './policy.json' with { type: 'json' };
import { sha256 } from './evidence.mjs';

const count = z.int().nonnegative();
/** `input` includes cache writes, `cached` is cache reads. All five must be bounded before a run may start. */
export const spend = z.strictObject({ input: count, cached: count, output: count, cents: count, seconds: count });
export const NOTHING = { input: 0, cached: 0, output: 0, cents: 0, seconds: 0 };
export const add = (a, b) => Object.fromEntries(Object.keys(NOTHING).map((k) => [k, a[k] + b[k]]));

const schema = z.strictObject({
  version: z.literal(1),
  enabled: z.boolean(), // kill switch
  owner: z.string().min(1),
  author: z.string().regex(/^[a-z0-9-]+$/),
  max_corrections: z.int().min(0).max(2), // AGENTS.md and #44: never more than two
  max_active_reviews: z.int().min(1).max(2),
  lease_hours: z.number().positive(),
  evidence_status_max_age_days: z.int().positive(),
  budget: z.strictObject({
    approved_by: z.string().nullable(),
    approved_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
    per_pr: spend,
    per_issue: spend,
  }),
  acceptance_criteria: z.array(z.string().min(1)).min(1),
});

export function loadPolicy(value = raw) {
  const policy = schema.parse(value);
  return { ...policy, sha256: sha256(JSON.stringify(policy)) };
}

export const budgetApproved = ({ budget, owner }) => budget.approved_by === owner && budget.approved_at !== null;
