// What the deterministic checks add to the recorded answers (#44).
import { unsupportedNumbers } from '../routing-study/policies.mjs';
import { againstSource, internal, translation, validate } from './checks.mjs';
import { quantities } from './quantities.mjs';

const count = (list, key) => list.reduce((o, x) => { const k = key(x); o[k] = (o[k] ?? 0) + 1; return o; }, {});

/** Every number of a clean text, made wrong in one way at a time. `both` changes German and English alike, so only the source can reveal it. */
export function mutations(statement) {
  const edit = (locale, change) => quantities(statement[locale], locale).flatMap((q) => {
    const digits = q.raw.match(/^\d+(?:[.,]\d+)*/)?.[0];
    const at = digits ? statement[locale].indexOf(digits) : -1;
    if (at < 0 || statement[locale].split(digits).length !== 2) return []; // unclear which one is meant
    const next = change(digits, statement[locale].slice(at + digits.length), q);
    return next ? [{ of: q, text: statement[locale].slice(0, at) + next }] : [];
  });
  const kinds = {
    'times ten': (d, rest) => (/[.,]/.test(d) ? null : `${d}0${rest}`),
    'last digit': (d, rest) => `${d.slice(0, -1)}${(Number(d.at(-1)) + 1) % 10}${rest}`,
    'unit': (d, rest) => (/^\s?mg\b/.test(rest) ? d + rest.replace('mg', 'g') : /^\s?g\b/.test(rest) ? d + rest.replace('g', 'mg') : null),
  };
  return Object.entries(kinds).flatMap(([kind, change]) => {
    const en = edit('en', change), de = edit('de', change);
    return en.map((e) => ({ kind, one: { de: statement.de, en: e.text }, both: (() => { const d = de.find((x) => x.of.value === e.of.value && x.of.unit === e.of.unit); return d ? { de: d.text, en: e.text } : null; })() }));
  });
}
/** Share of planted number errors that the checks notice. It says nothing about errors that are not in a number. */
function sensitivity(statements, notices, pick) {
  const all = statements.flatMap((s) => mutations(s.statement).filter((m) => m[pick]).map((m) => ({ kind: m.kind, hit: notices(s, m[pick]) })));
  return Object.fromEntries([...new Set(all.map((x) => x.kind))].map((k) => [k, { planted: all.filter((x) => x.kind === k).length, noticed: all.filter((x) => x.kind === k && x.hit).length }]));
}

/** German-English check on published findings. A flag is a question for a reader, not an error. */
export function consistency(findings) {
  const all = findings.map((f) => ({ ...f, signals: [...translation(f.statement), ...internal(f.statement.de, 'de'), ...internal(f.statement.en, 'en')] }));
  const flagged = all.filter((f) => f.signals.length), quiet = all.filter((f) => !f.signals.length);
  return { findings: all.length, flagged_findings: flagged.length, signals: count(flagged.flatMap((f) => f.signals), (s) => s.check), planted: sensitivity(quiet, (_, s) => translation(s).length > 0, 'one'), flagged };
}

export function replay(rows, s, config) {
  const cases = rows.map((row) => {
    const signals = validate(row.item);
    return {
      case: row.ref.key, expected: row.ref.outcome, severity: row.ref.findings.map((f) => f.severity), signals, before: unsupportedNumbers(row.item).length > 0,
      wrong: Object.entries(row.answers).filter(([, a]) => a?.status !== 'valid' || a.review.outcome !== row.ref.outcome).map(([k]) => k),
      passed: Object.entries(row.answers).filter(([, a]) => a?.status === 'valid' && a.review.outcome === 'pass').map(([k]) => k),
      critical_missed_by: [...new Set(s.errors.missed.filter((m) => m.case === row.ref.key && m.severity === 'critical').flatMap((m) => m.by))],
      usd: Object.fromEntries(Object.entries(row.answers).map(([k, a]) => [k, a?.usd ?? null])),
    };
  });
  const of = (outcome) => cases.filter((c) => c.expected === outcome), hit = (c) => c.signals.length > 0;
  const tally = (list, test = hit) => ({ total: list.length, flagged: list.filter(test).length });
  const faulty = of('fail');
  const models = [...new Set(rows.flatMap((r) => Object.keys(r.answers)))].sort();
  const incremental = models.map((m) => ({
    model: m, wrong_verdicts_on_faulty: faulty.filter((c) => c.wrong.includes(m)).length, of_these_flagged: faulty.filter((c) => c.wrong.includes(m) && hit(c)).length,
    passed_faulty: faulty.filter((c) => c.passed.includes(m)).length, passed_and_flagged: faulty.filter((c) => c.passed.includes(m) && hit(c)).length,
    critical_missed: cases.filter((c) => c.critical_missed_by.includes(m)).length, critical_missed_and_flagged: cases.filter((c) => c.critical_missed_by.includes(m) && hit(c)).length,
  }));
  // The signals only add referrals. A case they flag is never cleared; no other decision changes.
  const routing = s.results.map((r) => {
    const stopped = r.cases.filter((c) => c.cleared && hit(cases.find((x) => x.case === c.case)));
    return { architecture: r.architecture, gate: r.gate, frontier: r.frontier, frontier_with_checks: r.frontier + stopped.length, false_clearances: r.false_clearances, false_clearances_with_checks: r.false_clearances - stopped.filter((c) => c.expected !== 'pass').length, clean_held_back: stopped.filter((c) => c.expected === 'pass').length };
  });
  // If flagged texts went back to the author first, this screening would wait until the text is corrected. Not a saving: the corrected text is screened later.
  const held = cases.filter((c) => c.expected === 'fail' && hit(c));
  const screening = Object.fromEntries(models.map((m) => [m, { all: cases.reduce((a, c) => a + (c.usd[m] ?? 0), 0), on_flagged_faulty: held.reduce((a, c) => a + (c.usd[m] ?? 0), 0) }]));
  const clean = rows.filter((r) => r.ref.outcome === 'pass').map((r) => r.item);
  return {
    total: cases.length, recheck: config.escalation.sample_rate,
    faulty: tally(faulty), critical: tally(faulty.filter((c) => c.severity.includes('critical'))), clean: tally(of('pass')), unverifiable: tally(of('unverifiable')),
    earlier_number_check: { faulty: tally(faulty, (c) => c.before), clean: tally(of('pass'), (c) => c.before) },
    by_check: count(cases.flatMap((c) => [...new Set(c.signals.map((x) => x.check))].map((check) => ({ check, expected: c.expected }))), (x) => `${x.check} (${x.expected})`),
    planted_against_source: sensitivity(clean, (item, statement) => againstSource(statement, item.sources).length > 0, 'both'),
    incremental, routing, screening, model_calls: 0, cases,
  };
}

export function publicReplay(r) {
  const { cases, fingerprint, ...rest } = r;
  return JSON.stringify(rest, null, 1);
}
