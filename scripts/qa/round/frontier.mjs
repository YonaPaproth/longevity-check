// Packets for reviewers outside the gateway, and the check of their answers. A quote has to exist, and the answer has to
// say how it was read: population, intervention, comparator, endpoint and statistics. Code can check that this reading is
// complete and consistent. Whether it is right is for an independent reviewer and then for a person.
import fs from 'node:fs';
import { z } from 'zod';
import { sha256 } from '../benchmark/config.mjs';
import { checkReference, foreignIdentifiers, normalise } from '../benchmark/response.mjs';

const read = (name) => fs.readFileSync(new URL(`./prompts/${name}.md`, import.meta.url), 'utf8');
export const PROMPTS = Object.fromEntries(['review', 'verify'].map((k) => {
  const text = read(k);
  return [k, { text, version: /Prompt version: `([^`]+)`/.exec(text)[1], sha256: sha256(text) }];
}));

export const ASPECTS = ['population', 'intervention', 'comparator', 'endpoint', 'statistics'];
const text = (max) => z.string().trim().min(1).max(max), aspect = z.enum(ASPECTS), severity = z.enum(['minor', 'major', 'critical']);
const where = { source: text(120), passage: text(20), source_quote: text(400) };
const nowhere = Object.fromEntries(Object.entries(where).map(([k, v]) => [k, v.nullable()]));
const head = (version) => ({
  version: z.literal(1), prompt: z.literal(version), packet: z.string(),
  reviewer: z.strictObject({ provider: text(60), model: text(120), reasoning: z.string().max(60).nullable() }),
  seen_before: z.boolean(), minutes: z.number().positive().nullable(),
  usage: z.strictObject({ input: z.int().nonnegative(), output: z.int().nonnegative(), usd: z.number().nonnegative().nullable() }).nullable(),
});
export const reviewAnswer = z.strictObject({
  id: text(40), right_study: z.strictObject({ answer: z.enum(['yes', 'doubtful', 'no']), reason: z.string().trim().max(600) }), outcome: z.enum(['pass', 'fail', 'unverifiable']),
  reading: z.array(z.strictObject({ aspect, relation: z.enum(['match', 'differs', 'not_in_source', 'not_in_statement']), statement_quote: text(400).nullable(), ...nowhere, note: z.string().max(600) })).length(ASPECTS.length),
  findings: z.array(z.strictObject({
    category: z.enum(['metadata', 'relevance', 'accuracy', 'limitations', 'translation', 'policy']), severity, aspects: z.array(aspect),
    statement_quote: text(400), ...where, rationale: text(1500), correction_de: text(1500), correction_en: text(1500), confidence: z.enum(['low', 'medium', 'high']),
  })).max(20),
  unverifiable: z.array(z.strictObject({ statement_quote: text(400), reason: text(600) })).max(20),
});
export const verifyAnswer = z.strictObject({
  finding: z.string().regex(/^f-[a-f0-9]{12}$/), verdict: z.enum(['confirmed', 'refuted', 'unclear']), severity: severity.nullable(),
  aspects: z.strictObject(Object.fromEntries(ASPECTS.map((a) => [a, z.enum(['supports', 'conflicts', 'unclear', 'not_relevant'])]))),
  ...nowhere, rationale: text(1500), same_as: z.string().regex(/^f-[a-f0-9]{12}$/).nullable(),
});
export const SCHEMAS = { review: reviewAnswer, verify: verifyAnswer };
/** The envelope is strict, single answers are checked one by one: one bad answer must not void the others. */
const envelope = (kind) => z.strictObject({ ...head(PROMPTS[kind].version), answers: z.array(z.unknown()) });

/** Splits work into packets. The order comes from the content id, so it says nothing about audit signals or other answers. */
export function buildPackets(kind, entries, { count = 8, chars = 150_000 } = {}) {
  const batches = [];
  let size = 0;
  for (const e of [...entries].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const n = JSON.stringify(e).length;
    if (!batches.length || batches.at(-1).length >= count || size + n > chars) { batches.push([]); size = 0; }
    batches.at(-1).push(e); size += n;
  }
  return batches.map((statements) => {
    const id = sha256(JSON.stringify([kind, PROMPTS[kind].sha256, statements])).slice(0, 16);
    return { id, kind, prompt_sha256: PROMPTS[kind].sha256, statements };
  });
}
/** One self-contained file for a chat: prompt first, data after it. */
export const packetFile = (p) => `${PROMPTS[p.kind].text}\n## Packet\n\n\`\`\`json\n${JSON.stringify({ packet: p.id, statements: p.statements }, null, 1)}\n\`\`\`\n`;
/** The only place where case data reaches a packet. Fields are picked one by one, so nothing else can slip in. */
export const shown = (item) => ({ id: item.id, statement: { de: item.statement.de, en: item.statement.en }, sources: item.sources.map(({ id, title, access, passages }) => ({ id, title, access, passages: passages.map((p) => ({ id: p.id, text: p.text })) })) });

const inStatement = (item, quote) => [item.statement.de, item.statement.en].some((s) => normalise(s).includes(normalise(quote)));
/** Digits as a reader sees them; "1,37" and "1.37" are the same number, "1,000" and "1000" too. */
export const numbers = (s) => (s.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => (/^\d{1,3}(?:[.,]\d{3})+$/.test(n) ? n.replace(/[.,]/g, '') : n.replace(',', '.'))).map(Number);

/** @returns {{ errors: string[], warnings: string[], answer }} errors reject the answer, warnings go to the person */
export function checkReview(raw, item) {
  const parsed = reviewAnswer.safeParse(raw);
  if (!parsed.success) return { errors: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`), warnings: [] };
  const a = parsed.data, errors = [], warnings = [], located = (x) => checkReference(x, item.sources) === 'ok';
  if (new Set(a.reading.map((r) => r.aspect)).size !== ASPECTS.length) errors.push('every aspect is needed exactly once');
  for (const r of a.reading) {
    const said = r.relation !== 'not_in_statement', sourced = ['match', 'differs'].includes(r.relation);
    if ((r.statement_quote !== null) !== said) errors.push(`${r.aspect}: "${r.relation}" does not fit the statement quote`);
    else if (said && !inStatement(item, r.statement_quote)) errors.push(`${r.aspect}: statement quote is not in the statement`);
    // Without any source text there is only the citation to point to. Its id alone is no quote, and "match" can rest on nothing more.
    const bare = !item.sources.some((s) => s.passages.length) && r.passage === null && r.source_quote === null;
    const given = bare ? 0 : [r.source, r.passage, r.source_quote].filter((x) => x !== null).length;
    // "not_in_source" may quote the nearest passage to show what the source reports instead.
    if (bare && sourced) warnings.push(`${r.aspect}: "${r.relation}" rests on the citation alone`);
    else if (given !== (sourced ? 3 : 0) && !(r.relation === 'not_in_source' && given === 3)) errors.push(`${r.aspect}: "${r.relation}" does not fit the source quote`);
    else if (given && !located(r)) errors.push(`${r.aspect}: source quote is not in the named passage`);
    else if (r.relation === 'match') {
      const has = numbers(r.source_quote), lost = numbers(r.statement_quote).filter((n) => !has.includes(n));
      if (lost.length) warnings.push(`${r.aspect}: ${lost.join(', ')} is called a match but is not in the source quote`);
    }
    if (r.relation === 'differs' && !a.findings.some((f) => f.aspects.includes(r.aspect))) errors.push(`${r.aspect}: differs, but no finding names it`);
  }
  if (a.right_study.answer !== 'yes' && !a.right_study.reason) errors.push('a doubt about the study needs a reason');
  if (a.right_study.answer === 'no' && !a.findings.some((f) => ['metadata', 'relevance'].includes(f.category))) errors.push('the wrong study, but no metadata or relevance finding');
  const relation = new Map(a.reading.map((r) => [r.aspect, r.relation]));
  for (const [i, f] of a.findings.entries()) {
    if (!inStatement(item, f.statement_quote)) errors.push(`finding ${i + 1}: statement quote is not in the statement`);
    if (!located(f)) errors.push(`finding ${i + 1}: source quote is not in the named passage`);
    for (const x of f.aspects) if (relation.get(x) === 'match') warnings.push(`finding ${i + 1}: ${x} is called a match`);
  }
  for (const u of a.unverifiable) if (!inStatement(item, u.statement_quote)) errors.push('an unverifiable part is not in the statement');
  if ((a.outcome === 'fail') !== (a.findings.length > 0)) errors.push('outcome does not fit the findings');
  if (a.outcome === 'pass' && (a.unverifiable.length || a.reading.some((r) => r.relation === 'not_in_source'))) errors.push('pass with a part that could not be checked');
  if (a.outcome === 'unverifiable' && !a.unverifiable.length) errors.push('unverifiable without a reason');
  const foreign = foreignIdentifiers(a.findings.map((f) => `${f.rationale} ${f.correction_de} ${f.correction_en}`).join(' '), item);
  if (foreign.length) warnings.push(`cites a source that was not supplied: ${foreign.join(', ')}`);
  return { errors, warnings, answer: a };
}

/** @param finding { key, item, provider } of the reported finding   @param siblings keys of findings on the same statement */
export function checkVerification(raw, finding, provider, siblings) {
  const parsed = verifyAnswer.safeParse(raw);
  if (!parsed.success) return { errors: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`), warnings: [] };
  const a = parsed.data, errors = [];
  if (vendor(provider) === vendor(finding.provider)) errors.push('not independent: the same provider reported this finding');
  if ((a.verdict === 'confirmed') !== (a.severity !== null)) errors.push('a severity belongs to a confirmed finding only');
  if (a.verdict === 'confirmed' && Object.values(a.aspects).includes('conflicts')) errors.push('confirmed although an aspect conflicts');
  if (a.verdict !== 'unclear' && (a.source_quote === null || checkReference(a, finding.item.sources) !== 'ok')) errors.push('source quote is not in the named passage');
  if (a.same_as !== null && (a.same_as === a.finding || !siblings.includes(a.same_as))) errors.push('same_as names no other finding of this statement');
  return { errors, warnings: [], answer: a };
}
const VENDORS = { claude: 'anthropic', chatgpt: 'openai', codex: 'openai', 'z.ai': 'zai', zhipu: 'zai', google: 'google', gemini: 'google' };
export const vendor = (name) => { const k = name.toLowerCase().replace(/\s+/g, ''); return VENDORS[k] ?? k; };

/** A reviewer who says that the statements were seen before and gives no answer. That is no submission, so another one may take the packet. */
export function declined(raw, packet, provider) {
  const kind = String(raw?.prompt ?? '').split('-')[0], parsed = PROMPTS[kind] ? envelope(kind).safeParse(raw) : { success: false };
  return parsed.success && parsed.data.seen_before && !parsed.data.answers.length && packet.kind === kind && parsed.data.packet === packet.id && vendor(parsed.data.reviewer.provider) === provider;
}

/** Reads an answer file against the packet it names. */
export function openAnswers(raw, packets) {
  const kind = String(raw?.prompt ?? '').split('-')[0];
  if (!PROMPTS[kind]) return { errors: ['unknown prompt version'] };
  const parsed = envelope(kind).safeParse(raw);
  if (!parsed.success) return { errors: parsed.error.issues.slice(0, 5).map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`) };
  const packet = packets.find((p) => p.id === parsed.data.packet && p.kind === kind);
  if (!packet) return { errors: ['the packet is unknown or belongs to an earlier version of the statements, evidence or prompt'] };
  if (parsed.data.seen_before) return { errors: ['the reviewer had seen the statements before, so the answer is not blind'] };
  return { ...parsed.data, errors: [], kind, packet };
}
