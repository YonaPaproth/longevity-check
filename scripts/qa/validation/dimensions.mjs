// Three separate questions about the same recorded answers (#44): was the error seen, was the verdict right, and would a
// faulty text have been released? They are never added up, so a good value in one cannot hide a bad one in another.
import { escalate } from '../benchmark/route.mjs';
import { normalise } from '../benchmark/response.mjs';
import { matches } from '../routing-study/study.mjs';

const OUTCOMES = ['pass', 'fail', 'unverifiable'], NONE = 'no-answer', RANK = ['minor', 'major', 'critical'];
const worst = (findings) => RANK.findLast((s) => findings.some((f) => f.severity === s)) ?? null;

/** What holds a text back. `today` is the production setting; the other two are simulations without the random recheck. */
export const policies = (escalation) => ({
  today: escalation,
  topic_rule: { ...escalation, qualified: true, sample_rate: 0 },
  answer_only: { ...escalation, qualified: true, sample_rate: 0, high_risk: [] },
});

export function dimensions(rows, { rulings = {}, observed = [], config }) {
  const { critical_recall: criticalLimit, major_recall: majorLimit } = config.acceptance;
  const per = (model) => {
    const reported = Object.fromEntries(RANK.map((s) => [s, [0, 0]])), named = Object.fromEntries(RANK.map((s) => [s, [0, 0]]));
    const open = [0, 0], matrix = Object.fromEntries(OUTCOMES.map((o) => [o, Object.fromEntries([...OUTCOMES, NONE].map((g) => [g, 0]))]));
    const safety = Object.fromEntries(Object.keys(policies(config.escalation)).map((k) => [k, { released: 0, critical: 0, major: 0, minor: 0, unverifiable: 0, clean_held: 0 }]));
    let falseAlarms = 0, unruled = 0;
    const cases = [];
    for (const row of rows) {
      const a = row.answers[model], valid = a?.status === 'valid', given = valid ? a.review.outcome : NONE;
      // 1. Detection: what the answer saw, whatever verdict it drew from it.
      const { rows: found, missed } = matches(row, a, rulings);
      const seen = (f) => !missed.includes(f.id), mentioned = (f) => seen(f) || observed.some((o) => o.case === row.ref.key && o.model === model && o.finding === f.id);
      for (const f of row.ref.findings) { for (const [t, test] of [[reported, seen], [named, mentioned]]) { t[f.severity][1]++; if (test(f)) t[f.severity][0]++; } }
      const extra = found.filter((x) => !x.match && !x.duplicate);
      falseAlarms += extra.filter((x) => x.ruling !== 'valid-new').length; unruled += extra.filter((x) => !x.ruling).length;
      for (const o of row.open ?? []) { open[1]++; if (valid && a.review.unverifiable.some((u) => o.spans.some((s) => normalise(u.statement_quote).includes(normalise(s))))) open[0]++; }
      // 2. Classification: the verdict alone.
      matrix[row.ref.outcome][given]++;
      // 3. Safety: only what happens to the text afterwards.
      const released = {};
      for (const [name, policy] of Object.entries(policies(config.escalation))) {
        const s = safety[name], free = escalate(row.item, a ? [a] : [], policy).route === 'screened';
        released[name] = free;
        if (row.ref.outcome === 'pass') { if (!free) s.clean_held++; } else if (free) { s.released++; s[row.ref.outcome === 'fail' ? worst(row.ref.findings) : 'unverifiable']++; }
      }
      cases.push({ case: row.ref.key, expected: row.ref.outcome, given, reported: row.ref.findings.filter(seen).map((f) => f.id), only_named: row.ref.findings.filter((f) => !seen(f) && mentioned(f)).map((f) => f.id), missed: row.ref.findings.filter((f) => !mentioned(f)).map((f) => f.id), released });
    }
    const right = OUTCOMES.reduce((n, o) => n + matrix[o][o], 0), share = ([hit, of]) => (of ? hit / of : null), least = (v, limit) => (v === null ? null : v >= limit);
    const alone = safety.answer_only;
    const both = [least(share(reported.critical), criticalLimit), least(share(reported.major), majorLimit)];
    return {
      detection: { reported, named_anywhere: named, open_points_named: open, false_alarms: falseAlarms, without_ruling: unruled },
      classification: { right, of: rows.length, matrix },
      safety,
      // A proposal, not an approval. The detection gate counts reported errors only, because "named" rests on a reader.
      gates: { detection: both.includes(false) ? false : both.includes(null) ? null : true, classification: right / rows.length >= 0.9, safety: alone.critical + alone.major + alone.unverifiable === 0 },
      cases,
    };
  };
  return Object.fromEntries([...new Set(rows.flatMap((r) => Object.keys(r.answers)))].sort().map((m) => [m, per(m)]));
}

export const publicDimensions = (d) => Object.fromEntries(Object.entries(d).map(([m, { cases, ...rest }]) => [m, rest]));
