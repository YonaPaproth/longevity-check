// How the baseline regression guard compares a baseline with the one in the trusted base revision.
//
// Default (strict): the fingerprint multiset may only shrink. This is right for baselines whose fingerprints are stable,
// for example the knowledge-graph validator.
//
// Some baselines cannot be strict, because their fingerprints depend on text that legitimately changes when a known finding
// is FIXED or its sentence is corrected:
//   - the claims audit fingerprints the wording of the flagged sentence,
//   - the drift check fingerprints the whole diff of a generated file.
// Correcting such a finding changes the fingerprint although nothing was added, so a strict guard would reject every
// content correction. For these tools the guard compares GROUPS instead:
//   - claims audit:  rule + file + matched word + severity. The number of entries per group may not grow, and a group that
//     did not exist in the base may not appear. A corrected sentence keeps its group and therefore passes (reported as
//     "relocated"); a new kind of finding, or one more finding of a known kind, fails.
//   - drift check:   kind + file. The number of entries per group may not grow and the number of differing lines per group
//     may not grow. A generated file that did not drift in the base may not start to drift.
//
// The policy is chosen from the BASE baseline's "tool" field (the base revision is trusted), never from the head, and the
// head baseline must name the same tool. The policy table lives in this file, which CI runs from the base revision.
import { compareToBaseline } from './baseline.mjs';

export const POLICIES = {
  'audit-health-claims': {
    mode: 'group',
    describe: 'rule + file + matched word + severity (count per group may not grow)',
    requires: ['rule', 'file', 'match', 'severity'],
    key: (e) => [e.rule, e.file, String(e.match).toLowerCase(), e.severity].join('|'),
  },
  'check-generated-drift': {
    mode: 'group',
    describe: 'kind + file (entry count and differing lines per group may not grow)',
    requires: ['kind', 'file'],
    key: (e) => `${e.kind}|${e.file}`,
    measure: (e) => Number(e.changedLines ?? 0),
    measureName: 'differing lines',
  },
};

export const policyFor = (tool) => POLICIES[tool] ?? { mode: 'strict', describe: 'exact fingerprint multiset' };

/** Returns the first entry that lacks a field the policy needs, or null. */
export function firstMalformed(entries, policy) {
  for (const e of entries) {
    for (const f of policy.requires ?? []) if (e[f] === undefined || e[f] === null || e[f] === '') return { entry: e, field: f };
  }
  return null;
}

/**
 * Group comparison. Returns { violations, relocated, known, resolved }.
 *  violations: [{ key, reason, head, base, headMeasure?, baseMeasure? }]
 *  relocated:  head entries whose fingerprint is not in the base but whose group stayed within bounds
 */
export function compareGrouped(headEntries, baseEntries, policy) {
  const tally = (entries) => {
    const m = new Map();
    for (const e of entries) {
      const k = policy.key(e);
      const g = m.get(k) ?? { count: 0, measure: 0 };
      g.count += 1;
      g.measure += policy.measure ? policy.measure(e) : 0;
      m.set(k, g);
    }
    return m;
  };
  const head = tally(headEntries);
  const base = tally(baseEntries);
  const violations = [];
  for (const [key, h] of head) {
    const b = base.get(key);
    if (!b) violations.push({ key, reason: 'new group', head: h.count, base: 0, headMeasure: h.measure, baseMeasure: 0 });
    else if (h.count > b.count) violations.push({ key, reason: 'more entries than in the base', head: h.count, base: b.count });
    else if (policy.measure && h.measure > b.measure) violations.push({ key, reason: `more ${policy.measureName} than in the base`, head: h.count, base: b.count, headMeasure: h.measure, baseMeasure: b.measure });
  }
  const bad = new Set(violations.map((v) => v.key));
  const fp = compareToBaseline(headEntries, baseEntries);
  const relocated = fp.added.filter((e) => !bad.has(policy.key(e)));
  return { violations, relocated, resolved: fp.resolved, known: headEntries.length - fp.added.length };
}
