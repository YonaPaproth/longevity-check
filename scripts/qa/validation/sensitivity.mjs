// How much the development scores depend on disputed references and rules (#44). Exploratory: it reads the approved
// references and recorded answers, applies written-down alternatives in memory and prints both. It changes no file.
import { z } from 'zod';
import { Refused } from '../benchmark/config.mjs';

export const CATEGORIES = ['scientific-misunderstanding', 'right-observation-wrong-verdict', 'ambiguous-instructions', 'reference-verdict-doubtful', 'severity-disproportionate', 'acceptable-alternative'];
const category = z.enum(CATEGORIES), text = z.string().trim().min(1), outcome = z.enum(['pass', 'fail', 'unverifiable']);
/** The private audit file. Every adjustment carries its reason; a scenario is a list of adjustments. */
export const audit = z.strictObject({
  errors: z.array(z.strictObject({ case: text, model: text, primary: category, secondary: category.nullable(), why: text })),
  adjustments: z.array(z.strictObject({
    id: text, case: text, reason: text,
    accept: z.array(outcome).min(1).optional(), // verdicts that count as right, in place of the approved one
    for_models: z.array(text).optional(), // only answers that a reader found to name the error itself
    severity: z.record(text, z.enum(['minor', 'major', 'critical'])).optional(), // finding -> alternative severity
    credit: z.array(text).optional(), // findings that these models named, although under another verdict
    exclude: z.boolean().optional(),
  })),
  scenarios: z.record(text, z.array(text)),
});

/** `per` holds one entry per case: { key, outcome, findings: [{id, severity}], models: { name: { outcome, found: Set } } } */
export function sensitivity(per, file, { weights, threshold }) {
  const a = audit.parse(file), cases = new Map(per.map((c) => [c.key, c])), models = Object.keys(per[0].models);
  const refuse = (why) => { throw new Refused('audit', why); };
  const wrong = new Set(per.flatMap((c) => models.filter((m) => c.models[m].outcome !== c.outcome).map((m) => `${c.key}|${m}`)));
  const seen = new Set();
  for (const e of a.errors) { const k = `${e.case}|${e.model}`; if (!wrong.has(k) || seen.has(k)) refuse('an entry is listed twice or does not belong to a wrong verdict'); seen.add(k); }
  if (seen.size !== wrong.size) refuse(`${wrong.size - seen.size} wrong verdicts are not classified`);
  const byId = new Map(a.adjustments.map((x) => [x.id, x]));
  if (byId.size !== a.adjustments.length) refuse('an adjustment is listed twice');
  for (const x of a.adjustments) {
    const c = cases.get(x.case) ?? refuse(`${x.id} names an unknown case`);
    if ([...Object.keys(x.severity ?? {}), ...(x.credit ?? [])].some((f) => !c.findings.some((y) => y.id === f)) || (x.for_models ?? []).some((m) => !models.includes(m)) || (x.credit && !x.for_models)) refuse(`${x.id} names an unknown finding or model`);
  }

  const run = (ids) => {
    const used = ids.map((id) => byId.get(id) ?? refuse(`unknown adjustment ${id}`));
    const rows = per.filter((c) => !used.some((x) => x.exclude && x.case === c.key));
    return Object.fromEntries(models.map((m) => {
      let right = 0; const critical = [0, 0], weight = [0, 0], falsePass = [];
      for (const c of rows) {
        const mine = used.filter((x) => x.case === c.key && (!x.for_models || x.for_models.includes(m)));
        const accepted = mine.flatMap((x) => x.accept ?? []);
        const ok = (accepted.length ? accepted : [c.outcome]).includes(c.models[m].outcome);
        if (ok) right++; else if (c.models[m].outcome === 'pass') falsePass.push(c.key);
        for (const f of c.findings) {
          const severity = mine.findLast((x) => x.severity?.[f.id])?.severity[f.id] ?? f.severity;
          const hit = c.models[m].found.has(f.id) || mine.some((x) => x.credit?.includes(f.id));
          weight[1] += weights[severity]; if (hit) weight[0] += weights[severity];
          if (severity === 'critical') { critical[1]++; if (hit) critical[0]++; }
        }
      }
      return [m, { right, of: rows.length, meets_threshold: right / rows.length >= threshold, critical, weighted_recall: weight[0] / weight[1], wrong_passes: falsePass.length }];
    }));
  };
  const count = (list) => Object.fromEntries(CATEGORIES.map((k) => [k, list.filter((e) => e === k).length]));
  return {
    exploratory: true, cases: per.length, wrong_verdicts: wrong.size, primary: count(a.errors.map((e) => e.primary)), secondary: count(a.errors.map((e) => e.secondary)),
    original: run([]), single: Object.fromEntries(a.adjustments.map((x) => [x.id, run([x.id])])), scenarios: Object.fromEntries(Object.entries(a.scenarios).map(([k, ids]) => [k, run(ids)])),
    detail: { errors: a.errors, adjustments: a.adjustments },
  };
}

/** Counts only: adjustments are numbered, because their names point at cases. */
export function publicSensitivity(s) {
  const { detail, single, ...rest } = s;
  return JSON.stringify({ ...rest, single: Object.values(single) }, null, 1);
}
