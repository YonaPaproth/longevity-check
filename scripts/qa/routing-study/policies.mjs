// Five routing architectures, replayed on recorded answers (#44). Research only: production routing stays in
// ../benchmark/route.mjs and is called from here, never changed. The answer key is not visible in this file.
import { numbersIn, quoteShows, sameNumber } from '../benchmark/numbers.mjs';
import { normalise } from '../benchmark/response.mjs';
import { escalate } from '../benchmark/route.mjs';

/** Share of the evidence, and of the words of a quote, that has to match. Fixed before the first run. */
export const AGREEMENT = 0.5;
const HARD = ['safety', 'contraindication', 'dose'];
/** How much of the topic rule is applied. `production` is what runs today; the last two are simulations, not proposals. */
export const GATES = {
  production: (policy) => ({ ...policy }),
  topics: (policy) => ({ ...policy, qualified: true }),
  hard: (policy) => ({ ...policy, qualified: true, high_risk: policy.high_risk.filter((t) => HARD.includes(t)) }),
  signals: (policy) => ({ ...policy, qualified: true, high_risk: [] }),
};
const PERFECT = { status: 'valid', review: { outcome: 'pass', findings: [], unverifiable: [] }, references: [], foreign: [] };
/** True if the case goes to the frontier whatever the models answer, so that screening it first saves nothing. */
export const referredAnyway = (item, policy) => reasons(item, [PERFECT], policy).length > 0;
/** Reasons without the random recheck, which the report adds as an expected share. */
const reasons = (item, reports, policy) => escalate(item, reports, { ...policy, sample_rate: 0 }).reasons;

const words = (s) => new Set(normalise(s).split(/[^\p{L}\p{N}.]+/u).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w.length > 2 || /\d/.test(w)));
/** Two quotes support each other if they come from one source and the shorter one mostly repeats the longer one. */
function corroborates(a, b, threshold) {
  if (a.source !== b.source) return false;
  const [x, y] = [words(a.source_quote), words(b.source_quote)];
  const small = Math.min(x.size, y.size);
  return small > 0 && [...x].filter((w) => y.has(w)).length / small >= threshold;
}
/** Share of the quotes in the shorter list that the other list supports. Extra citations are not a disagreement. */
export function quoteAgreement(a, b, threshold = AGREEMENT) {
  const [few, many] = a.length <= b.length ? [a, b] : [b, a];
  return few.length ? few.filter((q) => many.some((r) => corroborates(q, r, threshold))).length / few.length : 0;
}
/** A word-based stand-in for agreement in meaning: same verdict, same numbers, mostly the same evidence. No model judges it. */
export function evidenceAgrees(a, b, threshold = AGREEMENT) {
  if (a.outcome !== b.outcome) return false;
  // The same keys, once each and in any order, and equal in both directions: a missing unit on one side only is a difference.
  const keys = (r) => r.extraction.map((e) => e.key).sort().join('\n');
  if (keys(a) !== keys(b) || new Set(a.extraction.map((e) => e.key)).size !== a.extraction.length) return false;
  const equal = (x, y) => sameNumber(x, { ...y, tolerance: 0 });
  if (!a.extraction.every((e) => { const o = b.extraction.find((x) => x.key === e.key); return equal(e, o) && equal(o, e); })) return false;
  const pick = a.outcome === 'fail' ? 'findings' : 'evidence';
  if (a.outcome === 'unverifiable') return true; // nothing is quoted when the text is missing
  return quoteAgreement(a[pick], b[pick], threshold) >= threshold;
}

const digits = (text, locale) => {
  const s = text.normalize('NFKC').replace(/[\u00b7\u22c5]/g, '.').replace(/(?<![\d.,])\.(?=\d)/g, '0.'); // journals also write P = .47
  const [group, point] = locale === 'de' ? ['.', ','] : [',', '.'];
  return (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((m) => {
    const parts = m.split(point);
    const whole = parts[0].split(group);
    const grouped = whole.length === 1 || whole.slice(1).every((p) => p.length === 3);
    return parts.length <= 2 && grouped ? Number(`${whole.join('')}.${parts[1] ?? 0}`) : NaN;
  });
};
/**
 * Numbers of the statement, in either language, that the supplied source text never states. Uses no answer key and no model.
 * It compares digits only. A turned sign, another unit, swapped groups or a number taken from another endpoint pass unnoticed.
 */
export function unsupportedNumbers(item) {
  const text = item.sources.flatMap((s) => s.passages.map((p) => p.text)).join('\n').normalize('NFKC');
  const known = new Set([...digits(text, 'en'), ...digits(text.replace(/(\d) (?=\d{3}(?!\d))/g, '$1'), 'en'), ...numbersIn(text.replace(/\d/g, ' '))].filter(Number.isFinite)); // an unreadable number supports nothing
  return [...new Set(['de', 'en'].flatMap((l) => digits(item.statement[l], l)))].filter((n) => !known.has(n));
}
/** `blind` uses only the text. `keyed` also expects each extracted value in the statement, but the questions were written by someone who knew the errors. */
export function numericSignals(item, extractor, keyed) {
  if (extractor?.status !== 'valid') return ['extraction-missing'];
  const out = [];
  if (unsupportedNumbers(item).length) out.push('number-not-in-source');
  const found = extractor.review.extraction.filter((e) => e.status === 'found');
  if (found.some((e) => !extractor.located[e.key] || !quoteShows(e.source_quote, e, { number: e.number }))) out.push('extraction-without-quote');
  if (keyed) {
    if (extractor.review.extraction.some((e) => e.status !== 'found')) out.push('value-not-reported');
    const stated = [...digits(item.statement.de, 'de'), ...digits(item.statement.en, 'en')];
    if (found.some((e) => !stated.includes(Math.abs(e.number)))) out.push('value-not-in-statement');
  }
  return out;
}

const vote = (reports) => {
  // An answer that is invalid or cites text that is not there has no vote.
  const votes = reports.filter((r) => r?.status === 'valid' && !r.foreign.length && r.references.every((x) => x.verdict === 'ok')).map((r) => r.review.outcome);
  return ['pass', 'fail', 'unverifiable'].find((o) => votes.filter((v) => v === o).length >= 2) ?? null;
};
const outcome = (r) => (r?.status === 'valid' ? r.review.outcome : null);

/**
 * Each architecture names its models and returns { verdict, reasons }. No reasons means cleared without a frontier review.
 * `m` maps the roles glm, kimi and deepseek to one recorded answer each.
 */
export const ARCHITECTURES = {
  current: { roles: ['glm'], decide: (item, m, policy) => ({ verdict: outcome(m.glm), reasons: reasons(item, [m.glm].filter(Boolean), policy) }) },
  kimi: { roles: ['kimi'], decide: (item, m, policy) => ({ verdict: outcome(m.kimi), reasons: reasons(item, [m.kimi].filter(Boolean), policy) }) },
  semantic: { roles: ['glm', 'kimi'], decide: (item, m, policy, { threshold = AGREEMENT } = {}) => {
    const both = [m.glm, m.kimi];
    if (!both.every((r) => r?.status === 'valid')) return { verdict: null, reasons: [...new Set([...reasons(item, both.filter(Boolean), policy), 'missing-or-invalid-report'])] };
    const agrees = evidenceAgrees(m.glm.review, m.kimi.review, threshold);
    return { verdict: agrees ? outcome(m.glm) : null, reasons: [...reasons(item, both, policy), ...(agrees ? [] : ['evidence-differs'])] };
  } },
  numeric: { roles: ['deepseek', 'kimi'], decide: (item, m, policy, { keyed = false } = {}) => ({ verdict: outcome(m.kimi), reasons: [...reasons(item, [m.kimi].filter(Boolean), policy), ...numericSignals(item, m.deepseek, keyed)] }) },
  majority: { roles: ['glm', 'kimi', 'deepseek'], decide: (item, m, policy) => {
    const verdict = vote([m.glm, m.kimi, m.deepseek]);
    // The vote replaces the per-answer signals; topics, qualification and missing source text still apply.
    return { verdict, reasons: [...reasons(item, [PERFECT], policy), ...(verdict === 'pass' ? [] : [verdict === null ? 'no-majority' : `majority-${verdict}`])] };
  } },
};
