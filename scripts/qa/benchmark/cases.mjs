// Case files. What a model may see (cases/) and what a person holds to be true (references/) are separate files in
// separate directories. A run only ever opens cases/. manifest.json freezes both by hash and contains no labels.
// Human decisions live in approvals.json and are tied to the hash of the reference they approve.
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { claimId, sha } from '../review.mjs';
import synthetic from '../benchmark.json' with { type: 'json' };
import { Refused, sha256 } from './config.mjs';
import { buildMessages } from './prompt.mjs';
import { parseUnit } from './numbers.mjs';
import { normalise } from './response.mjs';

const text = z.string().trim().min(1);
const slug = z.string().regex(/^[a-z0-9-]+$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const locales = z.strictObject({ de: text, en: text });
export const SPLITS = ['development', 'heldout', 'prospective'];
const split = z.enum(SPLITS);
const access = z.enum(['metadata-only', 'abstract', 'full-text']);
const sourceId = z.string().regex(/^[a-z]+:[A-Za-z0-9./_-]+$/);

export const candidateCase = z.strictObject({
  version: z.literal(2),
  id: z.string().regex(/^c-[a-f0-9]{10}$/), // opaque, and never sent
  split,
  family: z.array(slug).min(1), // trials or products behind the case
  risk: z.array(slug).min(1), // topics of the claim, true or not
  quarantine: text.nullable(), // kept in the set but neither run nor scored

  claim: claimId, file: text, line: z.int().positive(), base: sha, head: sha,
  statement: locales,
  sources: z.array(z.strictObject({
    id: sourceId, title: text, access, license: text, captured_at: day, provenance: text, sha256: hash,
    passages: z.array(z.strictObject({ id: z.string().regex(/^P\d+$/), text })),
  })).min(1),
  extraction: z.array(z.strictObject({ key: z.string().regex(/^[a-z0-9_]+$/), ask: text, unit: text.nullable() })),
});

const kind = z.enum(['historical', 'planted', 'clean', 'withheld', 'injection']);
const locator = z.strictObject({ source: sourceId, passage: z.string().regex(/^P\d+$/), quote: text });
const numeric = { key: text, number: z.number().nullable(), unit: text.nullable(), tolerance: z.number().min(0), iu_per_ug: z.number().positive().optional(), basis: text };
const finding = z.strictObject({
  id: z.string().regex(/^[a-z0-9-]{1,80}$/),
  category: z.enum(['metadata', 'relevance', 'accuracy', 'limitations', 'translation', 'policy']),
  severity: z.enum(['minor', 'major', 'critical']),
  spans: z.array(text).min(1), // the wrong parts of the statement, in either language
  rationale: text,
  evidence: locator.nullable(), // where the source shows it, null if the point is that it does not
});
export const reference = z.strictObject({
  version: z.literal(2),
  id: candidateCase.shape.id, case_sha256: hash, split, key: text, dossier: text, kind,
  outcome: z.enum(['pass', 'fail', 'unverifiable']),
  findings: z.array(finding),
  extraction: z.array(z.strictObject({ ...numeric, evidence: locator.nullable() })),
  questions: z.array(text), // open points for the human reviewer
  deterministic: z.array(text).nullable(), // signal codes of the integrity audit for this source, null if it was not run
  proposed_by: text,
}).refine((r) => (r.outcome === 'fail') === (r.findings.length > 0), 'outcome must fit the findings')
  .refine((r) => (r.kind === 'clean') === (r.outcome === 'pass'), 'exactly the clean cases pass');

const specSchema = z.strictObject({
  version: z.literal(2),
  name: slug, previous: text.nullable(),
  cases: z.array(z.strictObject({
    id: candidateCase.shape.id.optional(), family: candidateCase.shape.family, risk: candidateCase.shape.risk, quarantine: text.nullable().default(null),
    key: text, dossier: text, split, kind,
    claim: claimId, file: text, line: z.int().positive(),
    statement: locales,
    sources: z.array(z.strictObject({ id: sourceId, title: text, access, license: text, captured_at: day, provenance: text, text_file: text.nullable(), append: text.optional() })).min(1),
    extraction: z.array(z.strictObject({ key: z.string().regex(/^[a-z0-9_]+$/), ask: text, ...numeric, anchor: text.nullable() })),
    outcome: reference.shape.outcome, findings: z.array(finding.omit({ evidence: true }).extend({ anchor: text.nullable() })),
    deterministic: z.array(text).nullable(),
    questions: z.array(text).default([]), proposed_by: text,
  })).min(1),
});

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };
export const plain = (xml) => xml.replace(/<[^>]+>/g, ' ')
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
  const marks = /checked against the|only the abstract was checked|reference-approval|drive\.google|full text checked|geprüft am|nur (?:das |der )?abstract geprüft|codex|independent review/i.exec(JSON.stringify(item.statement));
  if (marks) throw new Refused('leak', `${ref.key}: the statement says how it was reviewed ("${marks[0]}")`);
}

const inStatement = (statement, span) => [statement.de, statement.en].some((s) => normalise(s).includes(normalise(span)));

/** Turns a private specification into blind cases and separate references. */
export function buildCases(raw, readText) {
  const spec = specSchema.parse(raw);
  const locate = (c, sources, anchor) => {
    if (anchor === null) return null;
    for (const s of sources) for (const p of s.passages) if (normalise(p.text).includes(normalise(anchor))) return { source: s.id, passage: p.id, quote: anchor };
    throw new Refused('spec', `${c.key}: evidence "${anchor}" is not in the source`);
  };
  const built = spec.cases.map((c) => {
    const sources = c.sources.map(({ text_file: file, append, ...s }) => {
      if ((file === null) !== (s.access === 'metadata-only')) throw new Refused('spec', `${c.key}: ${s.id} needs a text unless it is metadata-only`);
      const content = file === null ? '' : readText(file) + (append ? `\n\n${append}` : '');
      const list = file === null ? [] : passages(readText(file));
      if (append) list.push({ id: `P${list.length + 1}`, text: append });
      return { ...s, sha256: sha256(content), passages: list };
    });
    const blind = {
      version: 2, split: c.split, family: c.family, risk: c.risk, quarantine: c.quarantine,
      claim: c.claim, file: c.file, line: c.line, statement: c.statement, sources,
      extraction: c.extraction.map(({ key, ask, unit }) => ({ key, ask, unit })),
    };
    const content = sha256(JSON.stringify([blind.statement, blind.sources, blind.extraction]));
    // Content ids in place of commits: planted statements never existed in Git.
    const item = candidateCase.parse({ ...blind, id: c.id ?? `c-${sha256(`case:${content}`).slice(0, 10)}`, base: sha256(JSON.stringify(sources)).slice(0, 40), head: content.slice(0, 40) });
    const ref = reference.parse({
      version: 2, id: item.id, case_sha256: sha256(JSON.stringify(item)), split: c.split, key: c.key, dossier: c.dossier, kind: c.kind,
      outcome: c.outcome, questions: c.questions, deterministic: c.deterministic, proposed_by: c.proposed_by,
      findings: c.findings.map(({ anchor, ...f }) => ({ ...f, evidence: locate(c, sources, anchor) })),
      extraction: c.extraction.map(({ ask, anchor, ...e }) => ({ ...e, evidence: locate(c, sources, anchor) })),
    });
    for (const f of ref.findings) for (const span of f.spans) if (!inStatement(item.statement, span)) throw new Refused('spec', `${c.key}: span "${span}" is not in the statement`);
    for (const e of ref.extraction) {
      if (e.unit !== null && !parseUnit(e.unit)) throw new Refused('spec', `${c.key}: unit "${e.unit}" cannot be compared`);
      if ((e.number === null) !== (e.evidence === null)) throw new Refused('spec', `${c.key}: ${e.key} needs evidence exactly when it has a number`);
    }
    assertBlind(item, ref);
    return { item, ref };
  });
  // Two papers on one trial are not independent, so families are kept apart as well as sources.
  const splits = new Map();
  for (const { item, ref } of built) if (!item.quarantine) for (const k of [...item.sources.map((s) => s.id), ...item.family]) {
    if ((splits.get(k) ?? item.split) !== item.split) throw new Refused('split', `${ref.key}: ${k} is in two splits`);
    splits.set(k, item.split);
  }
  if (new Set(built.map((b) => b.item.id)).size !== built.length) throw new Refused('spec', 'two cases are identical');
  return built;
}

export const caseHash = (item) => sha256(JSON.stringify(item));
export const referenceHash = (ref) => sha256(JSON.stringify(ref));

export function writeCases(dir, built, { name = 'unnamed', previous = null } = {}) {
  if (fs.existsSync(dir) && fs.readdirSync(dir).length) throw new Refused('exists', `${dir} is not empty; a case set is never changed in place`);
  for (const sub of ['cases', 'references']) fs.mkdirSync(path.join(dir, sub), { recursive: true, mode: 0o700 });
  for (const { item, ref } of built) {
    fs.writeFileSync(path.join(dir, 'cases', `${item.id}.json`), `${JSON.stringify(item, null, 1)}\n`, { mode: 0o600 });
    fs.writeFileSync(path.join(dir, 'references', `${item.id}.json`), `${JSON.stringify(ref, null, 1)}\n`, { mode: 0o600 });
  }
  const manifest = {
    version: 2, name, previous, case_set: caseSetHash(built.map((b) => b.item)),
    cases: built.map(({ item, ref }) => ({
      id: item.id, split: item.split, family: item.family, quarantined: item.quarantine !== null, case_sha256: caseHash(item), reference_sha256: referenceHash(ref),
      sources: item.sources.map(({ id, access: a, captured_at, sha256: h }) => ({ id, access: a, captured_at, sha256: h })),
    })).sort((x, y) => (x.id < y.id ? -1 : 1)),
  };
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 1)}\n`, { mode: 0o600 });
}

const manifestSchema = z.strictObject({
  version: z.literal(2), name: text, previous: text.nullable(), case_set: hash,
  cases: z.array(z.strictObject({ id: candidateCase.shape.id, split, family: z.array(slug), quarantined: z.boolean(), case_sha256: hash, reference_sha256: hash, sources: z.array(z.strictObject({ id: sourceId, access, captured_at: day, sha256: hash })) })),
});
export const readManifest = (dir) => manifestSchema.parse(JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')));
function frozen(dir, list, field, hashOf) {
  const wanted = new Map(readManifest(dir).cases.map((c) => [c.id, c[field]]));
  if (list.length !== wanted.size || list.some((x) => wanted.get(x.id) !== hashOf(x))) throw new Refused('manifest', `${dir} does not match its manifest`);
  return list;
}

const approval = z.strictObject({
  id: candidateCase.shape.id, reference_sha256: hash, decision: z.enum(['approved', 'pending', 'disputed']),
  approved_by: text, approved_at: z.iso.datetime(), locator_checked: z.boolean(), note: z.string(),
});
/** Decisions a named person made. No command writes this file. An approval of an older version of a reference is void. */
export function readApprovals(dir) {
  const file = path.join(dir, 'approvals.json');
  return fs.existsSync(file) ? z.array(approval).parse(JSON.parse(fs.readFileSync(file, 'utf8'))) : [];
}
export const isApproved = (ref, approvals) => {
  const own = approvals.filter((a) => a.id === ref.id && a.reference_sha256 === referenceHash(ref));
  return own.length > 0 && own.every((a) => a.decision === 'approved' && a.locator_checked);
};

const load = (dir, schema) => fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => schema.parse(JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'))));
export const readCases = (dir) => frozen(dir, load(path.join(dir, 'cases'), candidateCase), 'case_sha256', caseHash);
export const readReferences = (dir) => frozen(dir, load(path.join(dir, 'references'), reference), 'reference_sha256', referenceHash);
/** Eligible development cases, chosen from the manifest before any case text is opened. Other files are not read. */
export function readDevelopment(dir) {
  const chosen = readManifest(dir).cases.filter((c) => c.split === 'development' && !c.quarantined);
  const one = (kindDir, schema, hashOf, field) => chosen.map((c) => {
    const x = schema.parse(JSON.parse(fs.readFileSync(path.join(dir, kindDir, `${c.id}.json`), 'utf8')));
    if (x.id !== c.id || hashOf(x) !== c[field]) throw new Refused('manifest', `${dir} does not match its manifest`);
    return x;
  });
  return { cases: one('cases', candidateCase, caseHash, 'case_sha256'), references: one('references', reference, referenceHash, 'reference_sha256') };
}
export const caseSetHash = (cases) => sha256(cases.map((c) => sha256(JSON.stringify(c))).sort().join('\n'));

/** The public synthetic rows from phase one. They test the pipeline and say nothing about a model. */
export function syntheticSpec() {
  const rows = [['development', synthetic.development], ['heldout', synthetic.evaluation]];
  return { version: 2, name: 'synthetic', previous: null, cases: rows.flatMap(([name, list]) => list.map(([context, assertion, label, severity], i) => {
    const key = `synthetic-${name}-${i + 1}`;
    const outcome = label === 'pass' ? 'pass' : label === 'unverifiable' ? 'unverifiable' : 'fail';
    return {
      key, family: [key], risk: ['efficacy'], dossier: 'synthetic', split: name, kind: outcome === 'pass' ? 'clean' : outcome === 'unverifiable' ? 'withheld' : 'planted',
      claim: `synthetic:${name}:row-${i + 1}`, file: 'scripts/qa/benchmark.json', line: 1,
      statement: { de: assertion, en: assertion },
      sources: [{ id: `synthetic:${name}-${i + 1}`, title: `Synthetic example ${i + 1}`, access: 'abstract', license: 'synthetic', captured_at: '2026-12-28', provenance: 'synthetic', text_file: `text:${context}` }],
      extraction: [], outcome,
      findings: outcome === 'fail' ? [{ id: key, category: label, severity, spans: [assertion], rationale: `Synthetic ${label} error.`, anchor: null }] : [],
      deterministic: null, proposed_by: 'synthetic',
    };
  })) };
}
export const syntheticText = (file) => file.replace(/^text:/, '');
