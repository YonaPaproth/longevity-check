import { z } from 'zod';
import schema from '../../data/schema/claim-review.schema.json' with { type: 'json' };

const claim = schema.properties.claims.items.properties;
const text = z.string().trim().min(1).max(2048);
export const sha = z.string().regex(/^[a-f0-9]{40}$/);
export const claimId = z.string().regex(new RegExp(claim.id.pattern));
const finding = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  category: z.enum(['metadata', 'relevance', 'accuracy', 'limitations', 'translation', 'policy']),
  severity: z.enum(['minor', 'major', 'critical']),
  claim: claimId.nullable(),
  file: text,
  line: z.int().positive(),
  source: text,
  locator: text,
  provenance: text,
  access: z.enum(['metadata-only', 'abstract', 'full-text', 'unavailable']),
  rationale: text,
  correction: text,
  disposition: z.enum(['open', 'resolved', 'disputed']),
});

// Private sidecar. No approval or audited-slug fields.
export const report = z.strictObject({
  version: z.literal(1),
  base: sha,
  head: sha,
  reviewer: z.string().regex(/^[A-Za-z0-9-]+$/),
  evidence: z.array(z.strictObject({
    claim: claimId,
    source: text,
    provenance: text,
    locator: text,
    access: z.enum(['metadata-only', 'abstract', 'full-text', 'unavailable']),
  })),
  model: text,
  modelVersion: text,
  outcome: z.enum(['pass', 'fail', 'unverifiable', 'skipped']),
  findings: z.array(finding).max(100),
}).refine(({ outcome, findings }) => {
  const unique = new Set(findings.map(f => f.id)).size === findings.length;
  const unresolved = findings.some(f => f.disposition !== 'resolved');
  return unique && (outcome === 'pass' ? !unresolved : outcome !== 'fail' || unresolved);
});

const count = z.int().nonnegative();
export const usage = z.strictObject({ input: count, output: count, cents: count, seconds: count });

/** Required claims without evidence that was at least read as an abstract. A metadata record proves no statement. */
export function coverageGaps(required, evidence) {
  return required.filter(id => {
    const entries = evidence.filter(e => e.claim === id);
    return !entries.length || entries.some(e => !['abstract', 'full-text'].includes(e.access));
  });
}

/** Budget dimensions in which `amount` does not fit into what is left. */
export function overBudget(limits, spent, amount) {
  return Object.keys(limits).filter(k => !(amount[k] <= limits[k] - spent[k]));
}

// Only identical parsed JSON objects (including key order and number spelling
// via whitespace-only comparison) can qualify for formatting risk.
function compact(json) {
  JSON.parse(json);
  return json.replace(/"(?:[^"\\]|\\.)*"|\s+/g, token => token.startsWith('"') ? token : '');
}

function fileRisk({ file, before, after }) {
  if (!/^data\/entities\/[a-z-]+\/[a-z0-9-]+\.json$/.test(file)
      || typeof before !== 'string' || typeof after !== 'string') return 'high';
  try {
    if (compact(before) === compact(after)) return 'low';
    // Narrow allowlist for descriptive KG metadata only.
    const a = JSON.parse(before);
    const b = JSON.parse(after);
    if (file.includes('/biomarkers/') && compact(before) === JSON.stringify(a)
        && compact(after) === JSON.stringify(b)
        && [a, b].every(x => x && typeof x.name === 'string' && /^[A-Za-z -]+$/.test(x.name))) {
      if (a.name.toLowerCase() !== b.name.toLowerCase()) return 'high';
      a.name = b.name;
      if (JSON.stringify(a) === JSON.stringify(b)) return 'medium';
    }
  } catch { /* malformed input is high risk */ }
  return 'high';
}

export function risk(changes) {
  if (!changes.length) return 'high';
  const levels = changes.map(fileRisk);
  return levels.includes('high') ? 'high' : levels.includes('medium') ? 'medium' : 'low';
}
