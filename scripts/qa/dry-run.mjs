import { z } from 'zod';
import { claimId, report, risk, sha } from './review.mjs';

const count = z.int().nonnegative();
const usage = z.strictObject({ input: count, output: count, cents: count, seconds: count });
const packet = z.strictObject({
  issue: z.int().positive(),
  base: sha,
  author: z.string().regex(/^[a-z0-9-]+$/),
  criteria: z.string().trim().min(1),
  claims: z.array(claimId),
  rounds: z.array(z.strictObject({
    head: sha,
    changes: z.array(z.strictObject({
      file: z.string().regex(/^(?!.*\.\.)[a-zA-Z0-9_.-]+(?:\/[a-zA-Z0-9_.-]+)*$/),
      before: z.string().nullable(),
      after: z.string().nullable(),
    })).min(1),
    checks: z.strictObject(Object.fromEntries([
      'validate:all', 'validate:drift', 'test:validators', 'audit:health-claims:baseline',
      'baselineGuard', 'audit:citations', 'validate:claim-reviews',
    ].map(key => [key, z.enum(['pass', 'fail', 'skipped'])]))),
    reserve: usage,
    actual: usage,
    review: z.unknown(),
  })).min(1).max(3),
});

// One trusted, in-memory simulation per issue. No external effects or retries.
export function simulation({ owner, enabled = false, limits }) {
  const seen = new Set();
  const active = new Set();
  return async function dispatch(actor, input) {
    if (!enabled || !owner || actor !== owner) return { state: 'unauthorized' };
    const validated = packet.safeParse(input);
    if (!validated.success || !usage.safeParse(limits).success)
      return { state: 'failed' };
    const { issue, base, author, rounds, claims } = validated.data;
    if (seen.has(issue)) return { state: 'duplicate' };
    if (active.size >= 2) return { state: 'busy' };
    seen.add(issue);
    active.add(issue);
    try {
      // Yield after synchronous acquisition so simultaneous requests see the lease.
      await Promise.resolve();
      const states = ['authorized'];
      const spent = { input: 0, output: 0, cents: 0, seconds: 0 };
      const heads = new Set([base]);
      let prior = [];
      let repairs = 0;
      const level = risk(rounds.flatMap(r => r.changes));
      const end = state => ({ state, states: [...states, state], risk: level, spent, repairs });
      for (const { head, changes, checks, reserve, actual, review } of rounds) {
        states.push('checks');
        if (heads.has(head)) return end('stale');
        heads.add(head);
        const files = changes.map(c => c.file);
        if (prior.length && files.some(file => !prior.some(f => f.file === file)))
          return end('escalated');
        if (Object.values(checks).includes('fail')) return end('failed');
        if (Object.values(checks).includes('skipped')) return end('skipped');
        const keys = Object.keys(spent);
        if (keys.some(k => reserve[k] > limits[k] - spent[k])) return end('budget-exhausted');
        states.push('independent-review');
        for (const k of keys) spent[k] += actual[k];
        if (actual.seconds > reserve.seconds) return end('timeout');
        if (keys.some(k => actual[k] > reserve[k])) return end('budget-exhausted');
        const parsed = report.safeParse(review);
        if (!parsed.success) return end('failed');
        const r = parsed.data;
        if (r.head !== head || r.base !== base) return end('stale');
        if (r.outcome === 'pass' && (claims.some(id => !r.evidence.some(e => e.claim === id))
          || r.evidence.some(e => !claims.includes(e.claim) || !['abstract', 'full-text'].includes(e.access))))
          return end('unverifiable');
        if (r.reviewer.toLowerCase() === author || r.findings.some(f =>
          !files.includes(f.file) || (f.claim === null ? f.category !== 'policy' : !claims.includes(f.claim))
          || f.disposition === 'disputed' || f.access === 'unavailable'
          || (f.access === 'metadata-only' && !['metadata', 'policy'].includes(f.category))))
          return end('escalated');
        if (prior.some(old => !r.findings.some(f => f.id === old.id &&
          f.file === old.file && f.claim === old.claim && f.source === old.source)))
          return end('escalated');
        if (r.outcome !== 'fail' && heads.size !== rounds.length + 1) return end('stale');
        if (r.outcome !== 'fail') return end(r.outcome === 'pass' ? 'ready-for-human' : r.outcome);
        prior = r.findings.filter(f => f.disposition === 'open');
        if (repairs === 2 || prior.some(f => !/^data\/sources\/ingredients\/[a-z0-9-]+\.yaml$/.test(f.file)))
          return end('escalated');
        repairs++;
        states.push('repair-requested');
      }
      return end('awaiting-repair');
    } finally {
      active.delete(issue);
    }
  };
}
