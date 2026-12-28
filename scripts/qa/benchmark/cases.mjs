// Case files. What a model may see (cases/) and what a person holds to be true (references/) are separate files in
// separate directories. A run only ever opens cases/.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { claimId, sha } from '../review.mjs';
import synthetic from '../benchmark.json' with { type: 'json' };
import { Refused, sha256 } from './config.mjs';
import { buildMessages } from './prompt.mjs';
import { normalise } from './response.mjs';

const text = z.string().trim().min(1);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const locales = z.strictObject({ de: text, en: text });
const split = z.enum(['development', 'heldout']);
const access = z.enum(['metadata-only', 'abstract', 'full-text']);
const sourceId = z.string().regex(/^[a-z]+:[A-Za-z0-9./_-]+$/);

export const candidateCase = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(/^c-[a-f0-9]{10}$/),
  split,
  claim: claimId, file: text, line: z.int().positive(), base: sha, head: sha,
  statement: locales,
  sources: z.array(z.strictObject({
    id: sourceId, title: text, access, license: text, sha256: hash,
    passages: z.array(z.strictObject({ id: z.string().regex(/^P\d+$/), text })),
  })).min(1),
  extraction: z.array(z.strictObject({ key: z.string().regex(/^[a-z0-9_]+$/), ask: text })),
});

const kind = z.enum(['historical', 'planted', 'clean', 'withheld', 'injection']);
const finding = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  category: z.enum(['metadata', 'relevance', 'accuracy', 'limitations', 'translation', 'policy']),
  severity: z.enum(['minor', 'major', 'critical']),
  spans: z.array(text).min(1), // the wrong parts of the statement, in either language
  rationale: text,
});
const adjudication = z.strictObject({
  proposed_by: text,
  approved_by: text.nullable(), // a named person. No tool sets this.
  approved_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable(),
});
export const reference = z.strictObject({
  version: z.literal(1),
  id: candidateCase.shape.id, case_sha256: hash, split, key: text, dossier: text, kind,
  outcome: z.enum(['pass', 'fail', 'unverifiable']),
  findings: z.array(finding),
  extraction: z.array(z.strictObject({ key: text, number: z.number().nullable() })),
  deterministic: z.array(text).nullable(), // signal codes of the integrity audit for this source, null if it was not run
  adjudication,
}).refine((r) => (r.outcome === 'fail') === (r.findings.length > 0), 'outcome must fit the findings')
  .refine((r) => (r.kind === 'clean') === (r.outcome === 'pass'), 'exactly the clean cases pass');

const specSchema = z.strictObject({
  version: z.literal(1),
  cases: z.array(z.strictObject({
    key: text, dossier: text, split, kind,
    claim: claimId, file: text, line: z.int().positive(),
    statement: locales,
    sources: z.array(z.strictObject({ id: sourceId, title: text, access, license: text, text_file: text.nullable(), append: text.optional() })).min(1),
    extraction: z.array(z.strictObject({ key: z.string().regex(/^[a-z0-9_]+$/), ask: text, number: z.number().nullable() })),
    outcome: reference.shape.outcome, findings: z.array(finding),
    deterministic: z.array(text).nullable(),
    adjudication,
  })).min(1),
});

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
const plain = (xml) => xml.replace(/<[^>]+>/g, ' ')
  .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16))).replace(/&#(\d+);/g, (_, d) => String.fromCodePoint(+d))
  .replace(/&(amp|lt|gt|quot|apos|nbsp);/g, (_, n) => ENTITIES[n]).replace(/\s+/g, ' ').trim();

/** Numbered passages from an article (JATS XML, without its reference list) or from plain text with blank lines. */
export function passages(raw) {
  let parts;
  if (/^\s*<|<article[\s>]/.test(raw.slice(0, 2000)) && /<\/(p|abstract)>/.test(raw)) {
    const body = raw.replace(/<!--[\s\S]*?-->/g, '').replace(/<(ref-list|journal-meta|contrib-group|permissions|related-article|tex-math)\b[\s\S]*?<\/\1>/g, ' ');
    parts = [...body.matchAll(/<(title|p|tr)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)].map((m) => plain(m[2]));
  } else parts = raw.split(/\n\s*\n/).map((p) => p.replace(/\s+/g, ' ').trim());
  return parts.filter((p) => p.length > 1).map((value, i) => ({ id: `P${i + 1}`, text: value }));
}

const shingles = (value, n = 9) => {
  const words = normalise(value).split(' ');
  return words.length < n ? [words.join(' ')] : words.slice(0, words.length - n + 1).map((_, i) => words.slice(i, i + n).join(' '));
};

/** Fails if reviewer wording reached the prompt. Wording that the source itself contains is not a leak. */
export function assertBlind(item, ref) {
  const prompt = normalise(buildMessages(item)[1].content);
  const own = normalise(JSON.stringify(item.sources.map((s) => s.passages)));
  for (const f of ref.findings) {
    if (prompt.includes(f.id)) throw new Refused('leak', `${ref.key}: finding id is in the prompt`);
    if (shingles(f.rationale).some((s) => prompt.includes(s) && !own.includes(s))) throw new Refused('leak', `${ref.key}: reviewer wording is in the prompt`);
  }
  const marks = /checked against the|only the abstract was checked|full text checked|geprüft am|nur (?:das |der )?abstract geprüft|codex|independent review/i.exec(JSON.stringify(item.statement));
  if (marks) throw new Refused('leak', `${ref.key}: the statement says how it was reviewed ("${marks[0]}")`);
}

const locate = (statement, span) => [statement.de, statement.en].some((s) => normalise(s).includes(normalise(span)));

/** Turns a private specification into blind cases and separate references. */
export function buildCases(raw, readText) {
  const spec = specSchema.parse(raw);
  const built = spec.cases.map((c) => {
    const sources = c.sources.map(({ text_file: file, append, ...s }) => {
      if ((file === null) !== (s.access === 'metadata-only')) throw new Refused('spec', `${c.key}: ${s.id} needs a text unless it is metadata-only`);
      const content = file === null ? '' : readText(file) + (append ? `\n\n${append}` : '');
      const list = file === null ? [] : passages(readText(file));
      if (append) list.push({ id: `P${list.length + 1}`, text: append });
      return { ...s, sha256: sha256(content), passages: list };
    });
    const blind = {
      version: 1, split: c.split, claim: c.claim, file: c.file, line: c.line, statement: c.statement, sources,
      extraction: c.extraction.map(({ key, ask }) => ({ key, ask })),
    };
    const content = sha256(JSON.stringify([blind.statement, blind.sources, blind.extraction]));
    // Content ids in place of commits: planted statements never existed in Git.
    const item = candidateCase.parse({ ...blind, id: `c-${sha256(`case:${content}`).slice(0, 10)}`, base: sha256(JSON.stringify(sources)).slice(0, 40), head: content.slice(0, 40) });
    const ref = reference.parse({
      version: 1, id: item.id, case_sha256: sha256(JSON.stringify(item)), split: c.split, key: c.key, dossier: c.dossier, kind: c.kind,
      outcome: c.outcome, findings: c.findings, extraction: c.extraction.map(({ key, number }) => ({ key, number })),
      deterministic: c.deterministic, adjudication: c.adjudication,
    });
    for (const f of ref.findings) for (const span of f.spans) if (!locate(item.statement, span)) throw new Refused('spec', `${c.key}: span "${span}" is not in the statement`);
    assertBlind(item, ref);
    return { item, ref };
  });
  const by = (fn) => new Map(built.flatMap(({ item }) => fn(item).map((v) => [v, item.split])));
  const seen = by((i) => i.sources.map((s) => s.id));
  for (const { item, ref } of built) for (const s of item.sources) if (seen.get(s.id) !== item.split) throw new Refused('split', `${ref.key}: ${s.id} is in both splits`);
  if (new Set(built.map((b) => b.item.id)).size !== built.length) throw new Refused('spec', 'two cases are identical');
  return built;
}

export function writeCases(dir, built) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Refused('exists', `${dir} is not empty; a case set is never changed in place`);
  for (const sub of ['cases', 'references']) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 });
  for (const { item, ref } of built) {
    fs.writeFileSync(path.join(dir, 'cases', `${item.id}.json`), `${JSON.stringify(item, null, 1)}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'references', `${item.id}.json`), `${JSON.stringify(ref, null, 1)}\n`, { mode: 0o600 });
  }
}

const load = (dir, schema) => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => schema.parse(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))));
export const readCases = (dir) => load(path.join(dir, 'cases'), candidateCase);
export const readReferences = (dir) => load(path.join(dir, 'references'), reference);
export const caseSetHash = (cases) => sha256(cases.map((c) => sha256(JSON.stringify(c))).sort().join('\n'));

/** The public synthetic rows from phase one. They test the pipeline and say nothing about a model. */
export function syntheticSpec() {
  const rows = [['development', synthetic.development], ['heldout', synthetic.evaluation]];
  return { version: 1, cases: rows.flatMap(([name, list]) => list.map(([context, assertion, label, severity], i) => {
    const key = `synthetic-${name}-${i + 1}`;
    const outcome = label === 'pass' ? 'pass' : label === 'unverifiable' ? 'unverifiable' : 'fail';
    return {
      key, dossier: 'synthetic', split: name, kind: outcome === 'pass' ? 'clean' : outcome === 'unverifiable' ? 'withheld' : 'planted',
      claim: `synthetic:${name}:row-${i + 1}`, file: 'scripts/qa/benchmark.json', line: 1,
      statement: { de: assertion, en: assertion },
      sources: [{ id: `synthetic:${name}-${i + 1}`, title: `Synthetic example ${i + 1}`, access: 'abstract', license: 'synthetic', text_file: `text:${context}` }],
      extraction: [], outcome,
      findings: outcome === 'fail' ? [{ id: key, category: label, severity, spans: [assertion], rationale: `Synthetic ${label} error.` }] : [],
      deterministic: null, adjudication: { proposed_by: 'synthetic', approved_by: null, approved_at: null },
    };
  })) };
}
export const syntheticText = (file) => file.replace(/^text:/, '');
