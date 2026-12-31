// Deterministic checks of one bilingual statement (#44). A result is a signal for a reviewer, never a verdict:
// it can add a reason for review, and silence proves nothing.
import { clean, intervals, numbersIn, pairs, quantities, relate, sentences } from './quantities.mjs';

const UP = /\b(?:increas\w*|rais\w*|rose|ris(?:e|es|ing)|higher|greater|larger(?! (?:trials?|stud|sample))|more (?:frequent|often|common)\w*|elevated|erhöh\p{L}*|höher\p{L}*|stieg\p{L}*|steig\p{L}*|größer\p{L}*(?! (?:studie|stichprobe))|häufiger\p{L}*)(?!\p{L})/iu;
const DOWN = /\b(?:decreas\w*|reduc\w*|lower\w*|fewer|smaller|less (?:frequent|often|common)\w*|declin\w*|fell|sank\p{L}*|senk\p{L}*|gesenkt\p{L}*|niedriger\p{L}*|geringer\p{L}*|seltener\p{L}*|weniger|reduzier\p{L}*|verringer\p{L}*|kleiner\p{L}*)(?!\p{L})/iu;
const CHANGE = /(?:improv|enhanc|better|worse|impair|amelior|attenuat|verbess|besser|verschlecht|schlechter|milder|linder|verkürz|verläng|shorten|extend)/i;
const NULL = /(?<!\p{L})(?:no evidence that|no (?:\w+ ){0,3}(?:effects?|differences?|changes?|benefits?|improvements?|associations?|impact)|(?:did|do|does|was|were) not (?:\w+ ){0,2}(?:differ|change|improve|affect|reduce|increase|alter|modulate|significant)\w*|not (?:statistically )?significant\w*|not (?:met|reached)|unchanged|unaffected|kein\p{L}* (?:\p{L}+ ){0,3}(?:effekt|unterschied|veränderung|änderung|vorteil|verbesserung|zusammenhang|wirkung|einfluss)\p{L}*|(?:änderten?|veränderten?|unterschied(?:en)?|verbesserten?|besserten?) sich(?: \p{L}+){0,4} nicht|nicht(?: statistisch)? signifikant\p{L}*|unverändert|(?:kein\p{L}*|nicht) (?:\p{L}+ )?erreicht)/iu;
// Outcomes named in both languages. A short list on purpose; an outcome that is not listed is not checked.
const OUTCOMES = {
  mood: /\bmood\b|\bstimmung\b/i, sleep: /\bsleep (?:quality|(?:onset )?latency|duration)|schlaf(?:qualität|dauer|latenz)|einschlafzeit/i,
  'systolic pressure': /systolic|systolisch/i, 'diastolic pressure': /diastolic|diastolisch/i, 'heart rate': /heart rate|herzfrequenz/i,
  'primary endpoint': /primary (?:end ?point|outcome)|primäre\p{L}* endpunkt|primärendpunkt/iu, 'secondary endpoint': /secondary (?:end ?point|outcome)|sekundäre\p{L}* endpunkt/iu,
  cognition: /cogniti(?:on|ve)|task performance|kogniti\p{L}*/iu, 'working memory': /working memory|arbeitsgedächtnis/i,
  mortality: /mortality|mortalität|sterblichkeit/i, pain: /\bpain\b|schmerz/i, fatigue: /fatigue|müdigkeit|erschöpfung/i,
  'body weight': /body ?weight|körpergewicht/i, ldl: /\bLDL/, hdl: /\bHDL/, triglycerides: /triglycerid/i, hba1c: /hba1c/i, crp: /\bCRP\b/, testosterone: /testosteron/i, cortisol: /[ck]ortisol/i,
};

const clauses = (text) => sentences(text).flatMap((s) => s.split(/;\s|, (?=(?:and|but|while|whereas|although|und|aber|während|jedoch|obwohl)\b)/i));
const last = (s, re) => { const all = [...s.matchAll(new RegExp(re.source, `${re.flags}g`))]; return all.length ? all.at(-1).index : -1; };
/** up, down or null. The word nearest before the number decides; a negated clause has no direction. */
export function direction(before) {
  if (NULL.test(before)) return null;
  const [u, d] = [last(before, UP), last(before, DOWN)];
  return u === d ? null : u > d ? 'up' : 'down';
}
/** For each listed outcome: did the text report no effect, a change, or both? */
export function outcomes(text) {
  const out = {};
  for (const c of clauses(text)) for (const [name, re] of Object.entries(OUTCOMES)) if (re.test(c)) {
    const kind = NULL.test(c) ? 'null' : CHANGE.test(c) || UP.test(c) || DOWN.test(c) ? 'change' : null;
    if (kind) (out[name] ??= new Set()).add(kind);
  }
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, v.size > 1 ? 'mixed' : [...v][0]]));
}
const opposed = (a, b) => Object.keys(a).filter((k) => (a[k] === 'null' && b[k] === 'change') || (a[k] === 'change' && b[k] === 'null'));
const same = (a, b) => a !== null && b !== null && Math.abs(a - b) < 1e-9;
const crosses = (i) => (i.ratio ? i.low <= 1 && i.high >= 1 : i.low <= 0 && i.high >= 0);

/** Checks that need only the statement itself. */
export function internal(text, locale) {
  const out = [], s = clean(text);
  const add = (check, detail) => out.push({ check, locale, detail });
  for (const i of intervals(text, locale)) {
    const shown = `${i.estimate ?? '?'} [${i.low}, ${i.high}]`;
    if (i.low > i.high) add('interval-order', shown);
    else if (i.estimate !== null && (i.estimate < i.low || i.estimate > i.high)) add('estimate-outside-interval', shown);
    if (i.ratio && i.low <= 0) add('ratio-not-positive', shown);
    if (i.p && i.estimate !== null && i.low <= i.high) {
      const small = i.p.sign !== '>' && i.p.value < 0.05, large = i.p.sign !== '<' && i.p.value > 0.05;
      if ((small && crosses(i) && !(same(i.low, i.ratio ? 1 : 0) || same(i.high, i.ratio ? 1 : 0))) || (large && !crosses(i))) add('interval-against-p', `${shown}, p ${i.p.sign} ${i.p.value}`);
    }
  }
  const lead = (at) => clauses(s.slice(0, at)).at(-1);
  for (const p of pairs(text, locale)) {
    const d = direction(lead(p.at));
    if ((d === 'up' && p.first < p.second) || (d === 'down' && p.first > p.second)) add('direction-against-pair', `${d}: ${p.first} vs ${p.second}`);
  }
  for (const i of intervals(text, locale)) if (i.ratio && !crosses(i) && i.estimate !== null) {
    const before = lead(i.at), d = direction(before);
    if (/surviv|überleben|respon|remission|ansprech|heil/i.test(before)) continue; // more is better there, and ratios are often inverted
    if ((d === 'up' && i.high < 1) || (d === 'down' && i.low > 1)) add('direction-against-ratio', `${d}: ${i.estimate}`);
  }
  return out;
}

/** Checks against the supplied source text. A number that is missing from an abstract may still be in the full text. */
export function againstSource(statement, sources) {
  const text = sources.flatMap((s) => s.passages.map((p) => p.text)).join('\n');
  if (!text.trim()) return [];
  const out = [], have = quantities(text, 'en'), spelled = new Set(numbersIn(text.replace(/\d/g, ' ')));
  const sourceIntervals = intervals(text, 'en'), sourceSentences = sentences(text), sourceOutcomes = outcomes(text);
  for (const locale of ['de', 'en']) {
    const add = (check, detail) => out.push({ check, locale, detail });
    for (const q of quantities(statement[locale], locale)) {
      const all = have.map((h) => relate(q, h));
      if (all.includes('same') || spelled.has(q.value)) {
        // Only written signs count: "fell by 2.5" and "-2.5" say the same.
        const signs = have.filter((_, n) => all[n] === 'same').map((h) => h.sign);
        if (q.sign && signs.length && signs.every((x) => x && x !== q.sign)) add('sign-differs-from-source', `${q.sign}${q.raw}`);
        continue;
      }
      const scaled = have.find((h) => [10, 100, 1000].some((f) => relate({ ...q, value: q.value / f }, h) === 'same' || relate({ ...q, value: q.value * f }, h) === 'same') && h.unit && q.unit);
      add(all.includes('unit') ? 'unit-not-in-source' : 'number-not-in-source', scaled ? `${q.raw} (source: ${scaled.raw})` : q.raw);
    }
    for (const i of intervals(statement[locale], locale)) {
      const flip = (x) => (x === null ? null : -x);
      if (sourceIntervals.some((h) => i.estimate !== 0 && same(h.estimate, flip(i.estimate)) && same(h.low, flip(i.high)) && same(h.high, flip(i.low)))) { add('sign-differs-from-source', `${i.estimate} [${i.low}, ${i.high}]`); continue; }
      const hit = sourceIntervals.filter((h) => (same(h.low, i.low) && same(h.high, i.high)) || same(h.estimate, i.estimate));
      if (hit.length && !hit.some((h) => same(h.low, i.low) && same(h.high, i.high) && (h.estimate === null || i.estimate === null || same(h.estimate, i.estimate)))) add('interval-differs-from-source', `${i.estimate} [${i.low}, ${i.high}]`);
    }
    // Groups: the order of the pair in the source, and the direction the source states for the same pair.
    const order = pairs(statement[locale], locale).filter((p) => p.first !== p.second).map((p) => {
      const at = (s, v) => quantities(s, 'en').find((q) => same(q.value, v))?.at ?? -1;
      const where = sourceSentences.map((s) => ({ s, a: at(s, p.first), b: at(s, p.second) })).filter((x) => x.a >= 0 && x.b >= 0);
      const forward = where.map((x) => x.a < x.b);
      const mine = direction(clauses(clean(statement[locale]).slice(0, p.at)).at(-1));
      const theirs = where.map((x) => direction(x.s.slice(0, Math.min(x.a, x.b))));
      if (mine && theirs.length && theirs.every((d) => d && d !== mine)) add('direction-differs-from-source', `${mine}: ${p.first} vs ${p.second}`);
      return { p, order: !where.length ? null : forward.every(Boolean) ? 'as-source' : forward.some(Boolean) ? null : 'swapped' };
    });
    if (order.some((o) => o.order === 'as-source')) for (const o of order) if (o.order === 'swapped') add('groups-swapped', `${o.p.first} vs ${o.p.second}`);
    for (const k of opposed(outcomes(statement[locale]), sourceOutcomes)) add('effect-against-source', k);
  }
  return out;
}

/** German against English. Needs no source. */
export function translation({ de, en }) {
  const out = [], add = (check, detail) => out.push({ check, locale: 'de-en', detail });
  const [a, b] = [quantities(de, 'de'), quantities(en, 'en')];
  const words = { de: new Set(germanWords(de)), en: new Set([...numbersIn(en.replace(/\d/g, ' ')), ...(/\btwice\b/i.test(en) ? [2] : [])]) };
  const compare = (mine, theirs, other, name) => { for (const q of mine) {
    const all = theirs.map((t) => relate(q, t));
    if (all.includes('same') || words[other].has(q.value)) continue;
    add(all.includes('unit') ? 'unit-differs' : `number-only-in-${name}`, q.raw);
  } };
  compare(a, b, 'en', 'de'); compare(b, a, 'de', 'en');
  for (const k of opposed(outcomes(de), outcomes(en))) add('effect-differs', k);
  return out;
}
const GERMAN = Object.fromEntries('null ein zwei drei vier fünf sechs sieben acht neun zehn elf zwölf'.split(' ').map((w, i) => [w, i]));
const germanWords = (text) => [...text.toLowerCase().matchAll(/\p{L}+/gu)].flatMap(([w]) => (w in GERMAN ? [GERMAN[w]] : /^eine[rsnm]?$/.test(w) ? [1] : []));

/** All signals of a case, without repeats. */
export const validate = (item) => {
  const all = [...againstSource(item.statement, item.sources).map((s) => ({ group: 'source', ...s })), ...['de', 'en'].flatMap((l) => internal(item.statement[l], l)).map((s) => ({ group: 'internal', ...s })), ...translation(item.statement).map((s) => ({ group: 'translation', ...s }))];
  return [...new Map(all.map((s) => [JSON.stringify(s), s])).values()];
};
