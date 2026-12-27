// Recognises NEGATED or NULL-RESULT statements for the health-claims audit, so that authors never have to reword an
// accurate negative finding ("Die Stimmung änderte sich nicht.") just to get past the audit.
//
// Deliberately narrow. Anything not clearly negated stays a finding:
//  - it looks only at the clause that contains the flagged word, never at neighbouring lines or sentences;
//  - partial negation ("nicht nur", "nicht bei allen") and denied negation ("kein Zweifel", "falsch, dass") never count;
//  - a positive effect word elsewhere in the clause cancels the exemption;
//  - drug-comparison wording is never exempt.
// German only, like the audit rules. It does not judge whether the statement is true.

const LETTER = 'A-Za-zÄÖÜäöüß';
const word = (source, flags = 'i') => new RegExp(`(?<![${LETTER}])(?:${source})(?![${LETTER}])`, flags);

const VERB_LIKE = word(
  'heilt|lindert|behandelt|wirkt|wirksam|verbessert|senkt|erh[öo]ht|sch[üu]tzt|regeneriert|verl[äa]ngert|nachweislich|gut belegt|belegt f[üu]r|sicher',
);
const NEVER_EXEMPT_RULES = new Set(['drug-comparison']);
const ADVERB = '(?:statistisch |klinisch )?(?:signifikant|messbar|nachweislich|eindeutig|ausreichend|hinreichend|bisher|sicher)';

const PARTIAL_NEGATION = word('nicht (?:nur|bloß|allein|zuletzt|umsonst|ohne|weniger|bei allen|bei jedem|immer|f[üu]r alle)|nichts anderes');
const DENIED_NEGATION = word('zweifel\\w*|bezweifel\\w*|unbestritten|widerlegt\\w*|falsch|irrtum|mythos|nicht wahr|stimmt nicht');
const POSITIVE_EFFECT = new RegExp(
  `(?<![${LETTER}])(?:besser|bessere|verbesser|weniger|mehr |reduzier|senk|sank|steiger|stieg|steig|erh[öo]h|linder|heil|sch[üu]tz|hilf|half|f[öo]rder|st[äa]rk|wirkt|wirksam|unterst[üu]tz|beruhig|bek[äa]mpf|beug|optimier|ideal|perfekt|geeignet|empf[eo]hl|nachweislich)`,
  'i',
);

const UNCHANGED = word(
  `(?:blieb(?:en)?|bleib(?:t|en))(?: \\S+)? unver[äa]ndert|(?:ver)?[äa]nderten? sich (?:dabei |jedoch )?nicht(?: ${ADVERB})?|unterschied(?:en)? sich nicht(?: ${ADVERB})?`,
);
const NO_EFFECT = word(
  'kein(?:e|en|er|em)? (?:statistisch )?(?:signifikante[nrsm]?|messbare[nrsm]?|klare[nrsm]?|eindeutige[nrsm]?) (?:unterschiede?|effekte?|verbesserung(?:en)?|wirkung(?:en)?|einfluss|ver[äa]nderung(?:en)?|[äa]nderung(?:en)?)',
);
const NOT_SHOWN = word(`nicht (?:${ADVERB} )?(?:belegt|nachgewiesen|bewiesen|gezeigt)`);
// "Sie sagen nicht, dass Omega-3 Krankheiten verhindert": the main clause denies the whole dass-clause.
const DENIED_STATEMENT = new RegExp(
  `(?<![${LETTER}])(?:sag(?:t|en)|besag(?:t|en)|bedeute(?:t|n)|hei[ßs]+(?:t|en)|beleg(?:t|en)|zeig(?:t|en)|beweis(?:t|en)) (?:aber |jedoch |also )?nicht, dass `,
  'i',
);
// "..., keine Vorbeugung von Krankheiten.": a negated noun phrase that ends the sentence. Only nouns may follow, so
// "Keine Behandlung von Arthrose wirkt besser" and "keine Vorbeugung ohne Omega-3" do not match. Case-sensitive on purpose.
const NOUN = '[A-ZÄÖÜ][A-Za-zÄÖÜäöüß-]*';
const NEGATED_USE = new RegExp(
  `(?:, |(?<![${LETTER}])(?:ist|sind) )(?:und |aber )?keine (?:Vorbeugung|Behandlung|Therapie|Heilung)(?: (?:von|der|des|gegen) ${NOUN}(?:(?:, | und | oder )${NOUN})*)?(?=[.!"“”*)]*\\s*$)`,
);
// "Ob sie besser wirkt, wurde nicht geprüft.": the whole sentence is one untested question.
const OPEN_QUESTION = /^\W*Ob [^,;:]*, (?:wurde|ist|war|bleibt|blieb) (?:bisher |bislang |noch |aber |jedoch )*(?:nicht (?:gepr[üu]ft|untersucht|getestet|belegt|bekannt|gekl[äa]rt)|offen|unklar|ungekl[äa]rt)[.!"“”*)]*\s*$/;
// "Die Autoren raten von Fisetin als Anti-Aging-Mittel ab.": the word sits between "von" and the closing "ab".
const ADVICE_AGAINST = new RegExp(`(?<![${LETTER}])(?:r[äa]t|raten|riet|rieten) (?:[^,;:]* )?von [^,;:]* ab(?=[.!"“”*)]*\\s*$)`);
const PREPOSITION = word('bei|gegen|f[üu]r|zur|zum|durch|dank|trotz|ohne|mit');
const NOT_PROVEN_HEADING = /^#{2,6}\s+(?:Nicht belegt|Nicht nachgewiesen|Not Proven)\s*$/i;

const SENTENCE_BREAK = /[.!?]["“”»*)]*\s+(?=["„“«*(]*[A-ZÄÖÜ])/g;
const CLAUSE_BREAK =
  /[;:]\s|\s[–—-]\s|,?\s(?=(?:aber|jedoch|sondern|doch|dennoch|trotzdem|dafür|während|obwohl|obgleich|wobei|weil|denn|sodass|damit|wenn|dass|auch wenn)(?![A-Za-zÄÖÜäöüß]))/gi;

function segment(text, index, breakPattern) {
  let start = 0;
  for (const m of text.matchAll(breakPattern)) {
    const end = m.index + m[0].length;
    if (end <= index) start = end;
    else if (m.index >= index) return { text: text.slice(start, m.index), index: index - start };
  }
  return { text: text.slice(start), index: index - start };
}

function hasPositiveEffect(clause, removals) {
  let rest = clause;
  for (const r of removals) rest = rest.replace(r, ' ');
  return POSITIVE_EFFECT.test(rest);
}

/** The flagged verb or adjective is itself negated: "nicht signifikant verbessert", "verbessert den Schlaf nicht". */
function isDirectlyNegated(clause, index, match) {
  const before = clause.slice(0, index);
  const after = clause.slice(index + match.length);
  if (hasPositiveEffect(`${before} ${after}`, [])) return false;
  if (new RegExp(`(?<![${LETTER}])nicht (?:${ADVERB} )?$`, 'i').test(before)) return true;
  // Trailing "nicht" must close the clause and nothing may be coordinated in between.
  const tail = after.match(new RegExp(`^([^,]*?)(?<![${LETTER}])nicht(?: ${ADVERB})?\\s*[.!"“”*)]*\\s*$`, 'i'));
  return Boolean(tail) && !word('und|oder|sowie').test(tail[1]);
}

/** The flagged topic is what a null result is about: "Stimmung und Herzfrequenz blieben unverändert". */
function isTopicOfNullResult(clause, index, match) {
  const matched = clause.slice(index, index + match.length);
  const unchanged = clause.match(UNCHANGED);
  if (unchanged && index < unchanged.index) {
    const subject = clause.slice(0, unchanged.index);
    if (!PREPOSITION.test(subject) && !hasPositiveEffect(clause, [unchanged[0], matched])) return true;
  }
  const noEffect = clause.match(NO_EFFECT);
  if (noEffect && index > noEffect.index) {
    const between = clause.slice(noEffect.index + noEffect[0].length, index);
    if (/^\s+(?:auf|bei|in|im|der|des|von|beim)\s/i.test(between) && !hasPositiveEffect(clause, [noEffect[0], matched])) return true;
  }
  const notShown = clause.match(NOT_SHOWN);
  return Boolean(notShown) && index < notShown.index && !word('und').test(clause.slice(index, notShown.index)) && !hasPositiveEffect(clause, [notShown[0], matched]);
}

/** The flagged word sits in a dass-clause whose main clause denies the statement. Null when there is no such clause. */
function isInDeniedStatement(sentence, index) {
  const denied = sentence.match(DENIED_STATEMENT);
  if (!denied || index < denied.index + denied[0].length) return null;
  // A second negation or restriction, or a contrast, could turn the denied statement back into a claim.
  const statement = sentence.slice(denied.index + denied[0].length);
  if (word('nicht|kein\\w*|nie|niemals|nur|allein|bloß|lediglich|ohne|un(?:wirksam|sicher)').test(statement)) return false;
  return ![...statement.matchAll(CLAUSE_BREAK)].length;
}

/** The flagged word belongs to a negated use that closes the sentence: "..., keine Vorbeugung von Krankheiten." */
function isNegatedUse(sentence, index) {
  const use = sentence.match(NEGATED_USE);
  return Boolean(use) && index >= use.index && index < use.index + use[0].length;
}

/** The sentence only states an untested question, or advises against the flagged use. */
function isOpenQuestionOrAdviceAgainst(sentence, index) {
  if (word('nicht nur|nur|kein\\w*|ohne|statt|anstatt|außer').test(sentence)) return false;
  if (OPEN_QUESTION.test(sentence)) return true;
  const advice = sentence.match(ADVICE_AGAINST);
  return Boolean(advice) && !word('nicht').test(advice[0]) && index > advice.index && index < advice.index + advice[0].length;
}

/** One-sentence list item directly under a "Nicht belegt" / "Not Proven" heading. */
function isUnderNotProvenHeading(lines, lineNumber, line) {
  if (!/^\s*[-*]\s/.test(line)) return false;
  if ([...line.matchAll(SENTENCE_BREAK)].length || [...line.matchAll(CLAUSE_BREAK)].length || POSITIVE_EFFECT.test(line)) return false;
  for (let i = lineNumber - 2; i >= 0; i -= 1) {
    if (/^#{1,6}\s/.test(lines[i])) return NOT_PROVEN_HEADING.test(lines[i].trim());
    if (lines[i].trim() && !/^\s*[-*]\s/.test(lines[i])) return false;
  }
  return false;
}

/** The sentence of a line that contains the given column, including its closing punctuation. */
export function sentenceAt(line, column) {
  const { text, index } = segment(line, column, SENTENCE_BREAK);
  const end = column - index + text.length;
  return text + (line.slice(end).match(/^[.!?]["”“»*)]*/)?.[0] ?? '');
}

/**
 * @param {{ lines: string[], lineNumber: number, column: number, match: string, rule: string }} input
 *   lineNumber is 1-based; column is the 0-based offset of the match in its line.
 */
export function isNegatedOrNullResult({ lines, lineNumber, column, match, rule }) {
  if (NEVER_EXEMPT_RULES.has(rule)) return false;
  const line = lines[lineNumber - 1] ?? '';
  const sentence = segment(line, column, SENTENCE_BREAK);
  if (PARTIAL_NEGATION.test(sentence.text) || DENIED_NEGATION.test(sentence.text)) return false;
  const denied = isInDeniedStatement(sentence.text, sentence.index);
  if (denied !== null) return denied;
  if (isNegatedUse(sentence.text, sentence.index) || isOpenQuestionOrAdviceAgainst(sentence.text, sentence.index)) return true;
  const clause = segment(sentence.text, sentence.index, CLAUSE_BREAK);
  if (VERB_LIKE.test(match)) return isDirectlyNegated(clause.text, clause.index, match);
  return isTopicOfNullResult(clause.text, clause.index, match) || isUnderNotProvenHeading(lines, lineNumber, line);
}
