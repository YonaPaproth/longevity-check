// Is it the right study? A review with supplied evidence compares a text with the linked publication and cannot see that
// the text means another one. Code compares the marks that identify a study. A mark that does not fit is a question for a
// person, never a verdict, and silence proves nothing. No model is called.
import { clean, quantities } from '../validation/quantities.mjs';
import { validate } from '../validation/checks.mjs';

/** Part of the workflow hash: raise it with every change of a rule or threshold. */
export const STUDY_CHECK = 'study-1';

const plain = (s) => s.normalize('NFKD').replace(/\p{M}/gu, '').replace(/ß/g, 'ss').toLowerCase();
const words = (s) => plain(s).match(/[\p{L}\d]+/gu) ?? [];
const COMMON = new Set('about after among and are bei beim das der des die durch ein eine einer effect effects for from fur human humans health in into its mit of on study the to trial und versus von with zur clinical controlled randomized randomised double blind placebo systematic review meta analysis acid saure extract extrakt vitamin supplement supplementation root wurzel'.split(' '));
const telling = (s) => [...new Set(words(s).filter((w) => w.length > 2 && !COMMON.has(w)))];
/** Spelling differs between languages and forms (Zink, zinc; Kurkuma, curcumin), so a common start of a word is enough. */
const start = (a, b) => { let i = 0; while (i < a.length && a[i] === b[i]) i++; return i; };
const akin = (a, b) => a === b || (Math.min(a.length, b.length) > 4 && start(a, b) >= 5);

const META = /meta-?\s?anal/i, HUMAN = /\b(?:participants?|patients?|volunteers?|subjects|adults?|men|women|humans?|children|infants?|people|persons?)\b/i;
const ANIMAL = /\b(?:mice|mouse|rats?|murine|rodents?|zebrafish|drosophila|elegans|pigs?|piglets?|broilers?|chickens?|dogs?|rabbits?|yeast)\b/i;
const HUMAN_CLAIM = /(?<!\p{L})(?:proband\p{L}*|patient\p{L}*|teilnehm\p{L}*|erwachsene\p{L}*|freiwillig\p{L}*|participants?|patients?|volunteers?|adults?|men|women|männer\p{L}*|frauen)(?!\p{L})/iu;

/**
 * @param statement { ingredient: { de, en }, de, en, study: { title, authors, year } } as published
 * @param source the frozen source: P1 is title, authors, journal, year and publication type (see literature.mjs)
 * @returns [{ code, detail }]
 */
export function studySignals({ ingredient, de, en, study }, source) {
  if (!source?.passages?.length) return [];
  const out = [], add = (code, detail) => out.push({ code, detail });
  const head = source.passages[0].text, text = source.passages.map((p) => p.text).join('\n'), found = words(text), by = plain(head.slice(source.title.length));

  const checks = validate({ statement: { de, en }, sources: [source] }).filter((s) => s.group === 'source');

  const mine = telling(study.title), theirs = telling(source.title), shared = mine.filter((w) => theirs.some((t) => akin(w, t)));
  if (mine.length > 2 && theirs.length > 2 && shared.length / Math.min(mine.length, theirs.length) < 0.5) add('title-differs', source.title);
  const first = words(study.authors.split(/,|;| et al/)[0]).filter((w) => w.length > 2);
  if (first.length && !/^various/i.test(study.authors) && !first.some((w) => by.includes(w))) add('author-differs', study.authors);
  const year = /\. ((?:19|20)\d\d)\. Publication type/.exec(head)?.[1];
  if (year && Math.abs(Number(year) - Number(study.year)) > 1) add('year-differs', `${study.year}, source ${year}`); // print and online year may differ by one

  const called = [ingredient.de, ingredient.en, ...(ingredient.aliases ?? [])].join(' '), names = telling(called), letters = plain(called).match(/vitamin [a-k](?=\d|\b)/g) ?? [];
  if (names.length && !letters.some((v) => plain(text).includes(v)) && !names.some((n) => found.some((f) => akin(n, f)))) add('topic-missing', ingredient.en);

  for (const [, name, y] of clean(`${de}\n${en}`).matchAll(/(?<!\p{L})(\p{Lu}\p{Ll}{2,}(?:-\p{Lu}\p{Ll}+)?)(?: (?:et al\.?|und Kollegen|and colleagues|u\. ?a\.),? \(?| \()((?:19|20)\d\d)\b/gu)) {
    if (!NO_NAME.test(name) && !by.includes(plain(name))) add('names-another-study', `${name} ${y}`);
  }
  if (META.test(`${de} ${en}`) && !META.test(text)) add('design-differs', 'the text says meta-analysis, the source does not');
  if (HUMAN_CLAIM.test(`${de} ${en}`) && ANIMAL.test(text) && !HUMAN.test(text)) add('species-differs', 'the text says people, the source only animals');

  const against = new Set(checks.filter((s) => s.check === 'effect-against-source').map((s) => s.detail));
  if (against.size) add('result-contradicts', [...against].join(', ')); // one side reports an effect, the other none

  // Numbers identify a study best. One missing number is an error in the text; most of them missing suggests another study.
  const all = [...new Map(quantities(en, 'en').map((q) => [q.value, q])).values()];
  const lost = new Set(checks.filter((s) => s.locale === 'en' && s.check === 'number-not-in-source').map((s) => s.detail.replace(/ \(source: .*$/, '')));
  const gone = all.filter((q) => lost.has(q.raw));
  if (gone.length >= 2 && gone.length / all.length >= (source.access === 'full-text' ? 0.4 : 0.6)) add('numbers-from-elsewhere', `${gone.length} of ${all.length}: ${gone.map((q) => q.raw).join('; ')}`);
  return [...new Map(out.map((s) => [JSON.stringify(s), s])).values()];
}
/** Several marks, or a paper with another title, point to another study. One mark is only a reason to look. */
export const likelyOther = (marks) => marks.length > 1 || marks.some((m) => m.code === 'title-differs');
const NO_NAME = /^(?:übersichtsarbeit|gutachten|verordnung|regulation|januar|februar|märz|april|mai|juni|juli|august|september|oktober|november|dezember|january|february|march|may|june|july|october|december|seit|since|stand|in|im|bis|until|von|from|cochrane|efsa|studie|study|trial|review|metaanalyse|meta|update|nach|year|jahr)$/i;
