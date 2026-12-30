// Reads numbers with units, confidence intervals and "A vs. B" pairs from German or English text (#44).
// No model and no answer key. What cannot be read with certainty is left out, never guessed.
import { numbersIn, parseUnit } from '../benchmark/numbers.mjs';

const DATE = /\b\d{1,2}\.(?:\s?(?:und|bis|-)\s?\d{1,2}\.)?\s?\d{1,2}\.\d{4}\b|\b(?:\d{1,2}(?: and | to |-))?\d{1,2} (?:january|february|march|april|may|june|july|august|september|october|november|december) \d{4}\b/gi;
export const clean = (text) => text.normalize('NFKC').replace(DATE, ' ').replace(/[\u00b7\u22c5]/g, '.').replace(/[\u2010-\u2015\u2212]/g, '-').replace(/[\u00a0\u2009\u202f]/g, ' ')
  .replace(/(?<=\d) (?=\d{3}(?!\d))/g, '\u2009') // "13 078" is one number; restored in value()
  .replace(/(?<![\d.,])\.(?=\d)/g, '0.'); // journals also write P = .47

const NUM = String.raw`\d+(?:[.,\u2009]\d+)*`;
/** A number in one notation. German text sometimes keeps English decimals, so the other notation is tried second. */
export function value(raw, locale) {
  const s = raw.replace(/\u2009/g, '');
  const read = (group, point) => {
    const [whole, ...rest] = s.split(point), parts = whole.split(group);
    return rest.length < 2 && !(rest[0] ?? '').includes(group) && parts.slice(1).every((p) => p.length === 3) ? Number(`${parts.join('')}.${rest[0] ?? 0}`) : NaN;
  };
  const [first, second] = locale === 'de' ? [['.', ','], [',', '.']] : [[',', '.'], ['.', ',']];
  const v = read(...first);
  return Number.isNaN(v) ? read(...second) : v;
}

// Written form -> unit name that ../benchmark/numbers.mjs knows. Longer forms first.
const UNIT = [
  [/^(?:percentage points?|prozentpunkten?|pp)\b/i, 'pp'], [/^(?:%|percent\b|prozent\b)/i, '%'],
  [/^(?:mg|milligrams?|milligramm)\b/i, 'mg'], [/^(?:[µμu]g|mcg|micrograms?|mikrogramm)\b/i, 'mcg'], [/^ng\b/i, 'ng'], [/^(?:kg)\b/i, 'kg'], [/^(?:g|grams?|gramm)\b/, 'g'],
  [/^(?:IU|IE|I\.[UE]\.)(?![a-z])/, 'iu'],
  [/^(?:h|hrs?|hours?|stunden?|stündig\p{L}*|std\.?)(?!\p{L})/iu, 'h'], [/^(?:s|secs?|seconds?|sekunden?)(?!\p{L})/iu, 's'], [/^(?:min|minutes?|minuten?|minütig\p{L}*)(?!\p{L})/iu, 'min'],
  [/^(?:d|days?|tagen?|tage|tägig\p{L}*)(?!\p{L})/iu, 'day'], [/^(?:weeks?|wk|wochen?|wöchig\p{L}*)(?!\p{L})/iu, 'week'],
  [/^(?:months?|mo|monaten?|monate|monatig\p{L}*)(?!\p{L})/iu, 'month'], [/^(?:y|yrs?|years?|jahren?|jahre|jährig\p{L}*)(?!\p{L})/iu, 'year'],
  [/^(?:°\s?C|degrees? C)\b/i, 'c'],
];
const BASIS = [
  [/^\s*(?:\/|\bper\b|\bpro\b|\.)\s*(?:kg(?:\s*-1)?)(?:\s*(?:bw|body ?weight|körpergewicht|kg))?/i, 'kg'],
  [/^\s*(?:(?:\/|\bper\b|\bpro\b|\.)\s*(?:days?|d|tag)(?:\s*-1)?\b|(?:once )?daily\b|täglich\b|am tag\b)/i, 'day'],
];
const known = (unit) => (unit === 's' ? { dimension: 'hour', factor: 1 / 3600, basis: [] } : parseUnit(unit));
function unitAfter(rest) {
  const s = rest.replace(/^[\s-]/, '');
  const hit = UNIT.find(([re]) => re.test(s));
  if (!hit) return null;
  let tail = s.replace(hit[0], ''), unit = hit[1];
  for (let more = true; more;) { more = false; for (const [re, name] of BASIS) if (re.test(tail)) { unit += `/${name}`; tail = tail.replace(re, ''); more = true; } }
  return known(unit) ? unit : hit[1];
}

/** Numbers with their unit. Digits that belong to a name (eIF5A, B12, omega-3, 3-back, IL-6) are not quantities. */
export function quantities(text, locale) {
  const s = clean(text), out = [];
  for (const m of s.matchAll(new RegExp(NUM, 'g'))) {
    const before = s.slice(0, m.index), rest = s.slice(m.index + m[0].length);
    if (/[\p{L}_]$|\p{L}-$|\p{L}\($/u.test(before) && !/^-jährig/i.test(rest) && !/(?:^|[^\p{L}])(?:n|N|p|P|ca|CI|KI|to|bis)[-(]?$/u.test(before)) continue;
    if (/\b(?:type|typ|phase|stage|stadium|table|tabelle)[ -]$/i.test(before)) continue; // type 2 diabetes
    const unit = unitAfter(rest);
    if (unit === null && !/^-?(?:mal|fold|fach\p{L}*)(?!\p{L})/iu.test(rest) && /^(?:-?\p{L}|-\d+(?:\.\d+)?-?\p{L})/u.test(rest) && !/^-\d+(?:\.\d+)?-?(?:s|sec|min|hour|day|week|month|year|fold|fach|mal|mg)/i.test(rest)) continue;
    const v = value(m[0], locale);
    if (Number.isFinite(v)) out.push({ value: v, sign: /(?:^|[\s(=:,])-$/.test(before) ? '-' : /\+$/.test(before) ? '+' : null, unit, at: m.index, raw: `${m[0]}${rest.slice(0, 12)}`.replace(/\u2009/g, ' ').trim() });
  }
  // "2 to 5 mg", "6-40 months": the first number has the unit of the second one.
  out.forEach((q, i) => { const next = out[i + 1]; if (!q.unit && next?.unit && /^\d[\d.,\u2009]*\s*(?:-|to|bis|und|and|or|oder|vs\.?)\s*$/i.test(s.slice(q.at, next.at))) q.unit = next.unit; });
  return out;
}

/** same: equal after conversion. unit: same digits, other unit or basis. null: no relation. A missing unit is no contradiction. */
export function relate(a, b) {
  const x = known(a.unit), y = known(b.unit);
  const near = (p, q) => Math.abs(p - q) <= 1e-9 * Math.max(1, Math.abs(p), Math.abs(q));
  if (!a.unit || !b.unit) return near(a.value, b.value) ? 'same' : null;
  const basis = !x.basis.length || !y.basis.length || x.basis.every((k) => y.basis.includes(k)) || y.basis.every((k) => x.basis.includes(k));
  if (x.dimension === y.dimension && basis && near(a.value * x.factor, b.value * y.factor)) return 'same';
  return near(a.value, b.value) ? 'unit' : null;
}

const SIGNED = `[+-]?${NUM}`;
const CI = new RegExp(String.raw`(?:\bCI|\bKI|confidence intervals?|konfidenzintervall)\]?\)?\s*[:,=]?\s*[[(]?\s*(${SIGNED})\s*%?\s*(?:to|bis|-|;|,(?=\s))\s*(${SIGNED})`, 'gi');
const BRACKET = new RegExp(String.raw`(?<![\d.,])(${SIGNED})\s*%?\s*[[(]\s*(${SIGNED})\s*(?:to|bis|;|,(?=\s))\s*(${SIGNED})\s*[\])]`, 'gi');
const RATIO = /(?:\b[aAs]?(?:HR|RR|OR|IRR)\b|(?:hazard|risk|odds|rate)[ -]?ratios?|relatives? risiko|relative risk)/i;
/** Estimate with interval. `ratio` is true only if a ratio is named right before it. */
export function intervals(text, locale) {
  const s = clean(text), out = [];
  const num = (raw) => (raw.startsWith('-') ? -1 : 1) * value(raw.replace(/^[+-]/, ''), locale);
  const push = (at, end, estimate, low, high) => {
    const lead = s.slice(Math.max(0, at - 60), at).split(/[()[\]]|;\s/).at(-1);
    const p = s.slice(end, end + 30).match(new RegExp(String.raw`^[\s)\];,]*p\s*([<>=])\s*(${NUM})`, 'i'));
    out.push({ estimate, low, high, ratio: RATIO.test(lead), p: p ? { sign: p[1], value: value(p[2], locale) } : null, at });
  };
  for (const m of s.matchAll(CI)) {
    const lead = s.slice(Math.max(0, m.index - 45), m.index).replace(/\b9[059]\s*%?-?\s*$/, '');
    const e = lead.match(new RegExp(String.raw`(?<![\p{L}\d.,-])(${SIGNED})\s*(?:%|pp|\p{L}{1,3})?\s*[;,([\s]*$`, 'u'));
    if (e) push(m.index - (s.slice(0, m.index).length - s.lastIndexOf(e[1], m.index)), m.index + m[0].length, num(e[1]), num(m[1]), num(m[2]));
    else push(m.index, m.index + m[0].length, null, num(m[1]), num(m[2]));
  }
  for (const m of s.matchAll(BRACKET)) push(m.index, m.index + m[0].length, num(m[1]), num(m[2]), num(m[3]));
  return out.filter((i) => [i.low, i.high].every(Number.isFinite));
}

const PAIR = new RegExp(String.raw`(?<![\d.,-])(${NUM})\s*%?\s*(?:vs\.?|versus|gegenüber|compared (?:with|to))\s*(${NUM})\s*(%?)`, 'gi');
/** "12.0 vs. 12.2%": two groups in the order the text names them. */
export const pairs = (text, locale) => { const s = clean(text); return [...s.matchAll(PAIR)].map((m) => ({ first: value(m[1], locale), second: value(m[2], locale), at: m.index })); };

/** Sentences; a dot inside a number or an abbreviation does not end one. */
export const sentences = (text) => clean(text).split(/(?<=[.!?])(?<!\b(?:vs|ca|bzw|z\.B|d\.h|e\.g|i\.e|approx|Dr|No|Nr|al)\.)\s+(?=[\p{Lu}\d(])/u);
export { numbersIn };
