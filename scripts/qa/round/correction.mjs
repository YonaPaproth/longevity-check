// Interface for a later correction loop. Nothing calls a model here and nothing writes content. A round only emits the
// tasks; this file fixes the rules a loop has to follow: at most two corrections, each followed by an independent
// regression review of the new text, and a person at the end.
import { z } from 'zod';
import { Refused } from '../benchmark/config.mjs';
import { vendor } from './frontier.mjs';

export const MAX_ITERATIONS = 2;
const text = z.string().trim().min(1), hash = z.string().regex(/^[a-f0-9]{64}$/);
export const binding = z.strictObject({ commit: z.string().regex(/^[a-f0-9]{40}$/), claim_sha256: hash, evidence_sha256: hash, prompt: text, prompt_sha256: hash, model: text });
const actor = z.strictObject({ provider: text, model: text });
export const task = z.strictObject({
  version: z.literal(1), statement: text, claim_sha256: hash, evidence_sha256: hash, commit: binding.shape.commit,
  findings: z.array(z.strictObject({ key: text, severity: z.enum(['minor', 'major', 'critical']), confirmed_by: text })).min(1), // confirmed by a person
  proposals: z.array(z.strictObject({ finding: text, de: text.nullable(), en: text.nullable() })),
  max_iterations: z.literal(MAX_ITERATIONS),
  regression_review: z.strictObject({ required: z.literal(true), scope: z.literal('whole-statement'), other_provider_than_correction: z.literal(true) }),
  iterations: z.array(z.strictObject({
    corrected_by: actor, claim_sha256: hash, // hash of the corrected text
    regression: z.strictObject({ reviewer: actor, binding, outcome: z.enum(['pass', 'fail', 'unverifiable']), resolved: z.array(text), new_findings: z.array(text) }).nullable(),
  })).max(MAX_ITERATIONS),
  approved_by: z.null(), // a loop can never approve
});

/** @returns {'correct'|'regression-review'|'person-approves'|'person-takes-over'} what a loop may do next */
export function nextStep(raw) {
  const t = task.parse(raw), last = t.iterations.at(-1);
  if (!last) return 'correct';
  for (const [i, { corrected_by: by, regression: r, claim_sha256: claim }] of t.iterations.entries()) {
    if (!r) { if (i < t.iterations.length - 1) throw new Refused('regression-missing', `correction ${i + 1} was never reviewed`); continue; }
    if (vendor(r.reviewer.provider) === vendor(by.provider)) throw new Refused('not-independent', 'the regression review comes from the provider that wrote the correction');
    if (r.binding.claim_sha256 !== claim) throw new Refused('stale', 'the regression review belongs to another text');
  }
  if (!last.regression) return 'regression-review';
  const done = last.regression.outcome === 'pass' && !last.regression.new_findings.length && t.findings.every((f) => last.regression.resolved.includes(f.key));
  return done ? 'person-approves' : t.iterations.length < MAX_ITERATIONS ? 'correct' : 'person-takes-over';
}
