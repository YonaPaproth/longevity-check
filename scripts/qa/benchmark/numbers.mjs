// Deterministic comparison of extracted numbers. Units are converted only within one dimension; a wrong sign, a wrong
// basis (per day against per capsule) or a wrong dimension never matches.
const UNITS = new Map();
const unit = (dimension, factor, ...names) => names.forEach((n) => UNITS.set(n, { dimension, factor }));
unit('mass', 1e6, 'kg'); unit('mass', 1e3, 'g', 'gram', 'grams', 'gramm'); unit('mass', 1, 'mg', 'milligram', 'milligrams');
unit('mass', 1e-3, 'ug', 'mcg', 'microgram', 'micrograms', 'mikrogramm'); unit('mass', 1e-6, 'ng');
unit('iu', 1, 'iu', 'ie', 'i.u.', 'i.e.'); unit('percent', 1, '%', 'percent', 'prozent'); unit('points', 1, 'percentage points', 'percentage point', 'pp', 'prozentpunkte');
unit('hour', 1, 'h', 'hour', 'hours', 'stunden'); unit('hour', 1 / 60, 'min', 'minutes');
unit('day', 1, 'day', 'days', 'd', 'tage'); unit('day', 7, 'week', 'weeks', 'wochen');
unit('month', 1, 'month', 'months', 'monate'); unit('month', 12, 'year', 'years', 'jahre'); // days and months are not interchangeable
unit('length', 1, 'm', 'metre', 'metres', 'meter', 'meters'); unit('celsius', 1, 'c', 'celsius', 'degrees c', 'degrees celsius', '°c'); unit('score', 1, 'au', 'agatston units');
const BASIS = { day: 'day', d: 'day', daily: 'day', tag: 'day', week: 'week', month: 'month', monat: 'month', monthly: 'month', dose: 'dose', capsule: 'capsule', kapsel: 'capsule', kg: 'kg' };
const COUNT = /^(participants?|people|persons?|patients?|subjects?|adults|men|women|males|females|runners|mice|trials|studies|rcts|n|count|capsules|dropouts|ratio|hr|rr|smd|fold|-fold|times|x|p|p value|none|unitless|dimensionless)$/;

/** @returns {{dimension: string, factor: number, basis: string[]}|null} null if the unit is not known */
export function parseUnit(raw) {
  let s = (raw ?? '').normalize('NFKC').toLowerCase().replace(/[µμ]/g, 'u').replace(/body ?weight|bw|körpergewicht|vitamin [dk]\d?|tyrosine|fisetin|spermidine|urolithin a/g, ' ')
    .replace(/\b(?:per|pro)\b/g, '/').replace(/\b(kg|day|d)\s*-1\b/g, '/$1').replace(/\s+/g, ' ').trim();
  if (!s || COUNT.test(s)) return { dimension: 'none', factor: 1, basis: [] };
  s = s.replace(/ (daily|monthly)$/, '/$1').replace(/\/ ?(\d+) ?days?$/, '/every $1 days');
  const [head, ...rest] = s.split('/').map((p) => p.trim()).filter(Boolean);
  const known = UNITS.get(head);
  const basis = rest.map((b) => BASIS[b]).sort();
  return known && basis.every(Boolean) ? { ...known, basis } : null;
}

const close = (a, b, tolerance) => Math.abs(a - b) <= tolerance + 1e-9 * Math.max(1, Math.abs(b));

/** A missing unit or basis means the one the question asked for. A different one has to be convertible. */
export function sameNumber(answer, ref) {
  if (ref.number === null || answer.number === null) return ref.number === answer.number;
  const want = parseUnit(ref.unit), got = answer.unit === null || answer.unit === undefined ? want : parseUnit(answer.unit);
  if (!want || !got) return false;
  if (got.basis.length && got.basis.join() !== want.basis.join()) return false;
  let factor = got.factor / want.factor;
  if (got.dimension !== want.dimension) {
    if (got.dimension === 'none') factor = 1; // "participants", "ratio" or no unit at all
    else if (ref.iu_per_ug && got.dimension === 'iu' && want.dimension === 'mass') factor = (1e-3 / ref.iu_per_ug) / want.factor;
    else if (ref.iu_per_ug && got.dimension === 'mass' && want.dimension === 'iu') factor = (got.factor / 1e-3) * ref.iu_per_ug;
    else return false;
  }
  return close(answer.number * factor, ref.number, ref.tolerance ?? 0);
}

const WORDS = Object.fromEntries('zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ').map((w, i) => [w, i]));
const TENS = Object.fromEntries('twenty thirty forty fifty sixty seventy eighty ninety'.split(' ').map((w, i) => [w, 20 + 10 * i]));
/** "eighteen", "eighty-nine", "one hundred", "two hundred and five" */
function spelled(s) {
  const small = `(?:(?:${Object.keys(TENS).join('|')})(?:[- ](?:${Object.keys(WORDS).slice(1, 10).join('|')}))?|${Object.keys(WORDS).join('|')})`;
  const value = (t) => (t ?? '').split(/[- ]/).reduce((n, w) => n + (TENS[w] ?? WORDS[w] ?? 0), 0);
  return [...s.matchAll(new RegExp(`\\b(${small})(?:( hundred)(?: (?:and )?(${small}))?)?\\b`, 'g'))].map(([, a, hundred, b]) => (hundred ? value(a) * 100 + value(b) : value(a)));
}
/** Every number a passage states, in English or German notation or in English words below one thousand. */
export function numbersIn(text) {
  const s = text.normalize('NFKC').toLowerCase().replace(/[\u00b7\u22c5]/g, '.').replace(/[\u2010-\u2015\u2212]/g, '-');
  const found = spelled(s);
  for (const [m] of s.matchAll(/\d{1,3}(?:[ ,.]\d{3})+(?!\d)(?:\.\d+)?|\d*[.,]?\d+/g)) {
    const thousands = m.replace(/[ ,.](?=\d{3}(?!\d))/g, '');
    found.push(Number(thousands), Number(m.replace(/ /g, '').replace(',', '.')));
  }
  return found.filter(Number.isFinite);
}
/** The quoted text has to contain the number. A correct number with a quote that does not show it is not evidence. */
export function quoteShows(quote, answer, ref) {
  const wanted = [answer.number, ref.number].filter((n) => n !== null).map(Math.abs);
  if (ref.iu_per_ug) wanted.push(...wanted.flatMap((n) => [n * ref.iu_per_ug, n / ref.iu_per_ug]));
  return numbersIn(quote).some((n) => wanted.some((w) => close(n, w, 0)) || (ref.number !== null && close(n, Math.abs(ref.number), ref.tolerance ?? 0)));
}
