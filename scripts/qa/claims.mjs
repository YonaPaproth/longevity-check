// Review of published statements by several reviewers (#44). It freezes evidence, seals a held-out sample, lists what has
// to be checked against the publications, and writes short packets for a person. It calls no model, decides nothing about
// a statement, and never writes an approval. Design: docs/qa-claims.md.
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { resolveRoot } from '../lib/repo-root.mjs';
import { draw, publishedStatements } from '../quality/census.mjs';
import { rate } from '../quality/metrics.mjs';
import { buildCases, readCases, writeCases } from './benchmark/cases.mjs';
import { privateDir } from './benchmark/cli.mjs';
import { loadConfig, Refused, sha256 } from './benchmark/config.mjs';
import { pubmed } from './benchmark/literature.mjs';
import { checkReference, normalise } from './benchmark/response.mjs';
import { escalate } from './benchmark/route.mjs';
import { readRuns } from './benchmark/run.mjs';

const text = z.string().trim().min(1);
const OUTCOME = z.enum(['pass', 'fail', 'unverifiable']);

// ---- Evidence -------------------------------------------------------------------------------------------------------

/** Notes on how a text was reviewed are no part of the claim, and a reviewer must not see them. */
const NOTES = [
  /\s*(?:Geprüft am|Checked against the|Only the abstract was checked|Full text checked|Volltext geprüft|(?:Es )?(?:wurde )?nur (?:der |das )?Abstract (?:wurde )?geprüft)[^.()]*\.(?=\s|$)/gi,
  /\s*\((?:nur Abstract geprüft|abstract only)\)/gi, /[;,]\s*(?:nur Abstract geprüft|abstract only)(?=\))/gi, /,\s*(?:nur Abstract geprüft|abstract only)(?=\.)/gi,
];
const withoutNotes = (s) => NOTES.reduce((t, n) => t.replace(n, ''), s).trim();
/** What a reviewer sees of a published statement: both languages without review notes, and the citation shown on the page. */
export const shownStatement = ({ de, en, study }) => {
  const cite = `${study.authors} (${study.year}). ${study.title}`;
  return { de: `${withoutNotes(de)}\n[Angegebene Quelle: ${cite}]`, en: `${withoutNotes(en)}\n[Source shown: ${cite}]` };
};
/** Topics come from the wording alone, before anyone has judged the statement. Every study statement concerns efficacy. */
export const topics = (s) => ['efficacy', ...(/\d\s?(?:mg|µg|μg|mcg|g|iu|ie)\b/i.test(s) ? ['dose'] : []), ...(/sicher|safe|advers|nebenwirk|risik|risk|mortal|sterblich/i.test(s) ? ['safety'] : [])];

/**
 * Two case sets with the same statements. `fixed` supplies the text of the linked publication, `search` only the citation
 * as the page shows it, so that a reviewer has to find the publication. Neither has a reference yet.
 * @param items [{ id: 'dossier#n', de, en, study }]
 */
export async function prepare(items, { document, split, name, day, origin }) {
  const texts = new Map(), specs = { fixed: [], search: [] };
  for (const { id, de, en, study } of items) {
    const doc = study.pmid ? await document(`pmid:${study.pmid}`) : null;
    const [dossier, n] = id.split('#'), cite = `${study.authors} (${study.year}). ${study.title}`;
    const base = {
      key: id.replace('#', '-'), dossier, split, kind: 'withheld', family: [doc ? doc.id.replace(':', '-') : `${dossier}-${n}`], risk: topics(`${de} ${en}`),
      claim: `${dossier}:study:${n}`, file: `src/content/ingredients/${dossier}.mdx`, line: 1, extraction: [], outcome: 'unverifiable', findings: [], deterministic: null,
      statement: shownStatement({ de, en, study }), questions: ['No reference yet.'], proposed_by: 'placeholder, not a judgement',
    };
    if (doc) texts.set(doc.id, doc.passages.map((p) => p.text).join('\n\n'));
    const shown = { id: 'page:citation', title: cite, access: 'metadata-only', license: 'n/a', captured_at: day, provenance: origin, text_file: null };
    specs.fixed.push({ ...base, sources: [doc ? { id: doc.id, title: doc.title, access: doc.access, license: doc.license, captured_at: day, provenance: 'PubMed and PMC', text_file: doc.access === 'metadata-only' ? null : doc.id } : shown] });
    specs.search.push({ ...base, sources: [shown] });
  }
  return Object.fromEntries(Object.entries(specs).map(([k, cases]) => [k, buildCases({ version: 2, name: `${name}-${k}`, previous: null, cases }, (f) => texts.get(f))]));
}

/**
 * A sample nobody may look at before the workflow is final. The salt stays private, so the draw cannot be repeated from
 * the public repository. The commitment can be published: it fixes the content without showing it.
 */
export function sealed(all, { salt, size, excludeIds = [], excludeDossiers = [], excludePmids = [] }) {
  const no = { ids: new Set(excludeIds), dossiers: new Set(excludeDossiers), pmids: new Set(excludePmids.map(String)) }, seen = new Set();
  const open = [...all.keys()].sort().filter((id) => {
    const pmid = String(all.get(id).study.pmid ?? '');
    return pmid && !no.ids.has(id) && !no.dossiers.has(id.split('#')[0]) && !no.pmids.has(pmid);
  });
  const ids = []; // one statement per publication
  for (const id of draw(open, salt, open.length)) { const { pmid } = all.get(id).study; if (!seen.has(pmid) && ids.length < size) { seen.add(pmid); ids.push(id); } }
  if (ids.length < size) throw new Refused('sample', 'too few statements are left');
  return { ids, frame: open.length };
}

// ---- Adjudication ---------------------------------------------------------------------------------------------------

const locator = z.strictObject({ source: text, passage: text.nullable(), quote: text, url: z.url().optional() });
/** What a checker writes after reading the publication. Provisional: it is never a reference before a person approves it. */
export const adjudication = z.strictObject({
  version: z.literal(1), checked_by: text, checked_at: z.iso.datetime(), approved_by: z.null(),
  claims: z.array(z.strictObject({
    id: text, why: z.enum(['disagreement', 'sample-of-agreed', 'agreed-defect']),
    supplied: OUTCOME, // from the frozen text alone; the fixed track is measured against this
    publication: OUTCOME, // after everything that could be read
    read: z.enum(['full-text', 'abstract', 'metadata-only']), uncertainty: z.enum(['low', 'medium', 'high']), open: z.array(text),
    findings: z.array(z.strictObject({
      id: z.string().regex(/^[a-z0-9-]+$/), code: z.string().regex(/^[A-Z]{3}-\d$/), category: z.enum(['metadata', 'relevance', 'accuracy', 'limitations', 'translation', 'policy']), severity: z.enum(['minor', 'major', 'critical']),
      spans: z.array(text).min(1), rationale: text, evidence: locator.nullable(), beyond_supplied: z.boolean().default(false),
    })),
    correction: z.strictObject({ de: text, en: text }).nullable(), question: text.nullable(), note: z.string().default(''),
  })),
});
export const keyOf = (item) => item.claim.replace(/^(.+):study:(\d+)$/, '$1#$2');

/** A quote has to be in the frozen text. One that is not needs an address where a person can read it. */
export function checkAdjudication(raw, cases) {
  const a = adjudication.parse(raw), by = new Map(cases.map((c) => [keyOf(c), c]));
  for (const c of a.claims) {
    const item = by.get(c.id), fail = (m) => { throw new Refused('adjudication', `${c.id}: ${m}`); };
    if (!item) fail('is not in the case set');
    if ((c.publication === 'fail') !== (c.findings.length > 0)) fail('outcome does not fit the findings');
    if ((c.supplied === 'fail') !== c.findings.some((f) => !f.beyond_supplied)) fail('outcome for the supplied text does not fit the findings');
    for (const f of c.findings) {
      for (const s of f.spans) if (![item.statement.de, item.statement.en].some((t) => normalise(t).includes(normalise(s)))) fail(`"${s}" is not in the statement`);
      if (f.evidence && f.evidence.passage && checkReference({ source: f.evidence.source, passage: f.evidence.passage, source_quote: f.evidence.quote }, item.sources) !== 'ok') fail(`quote "${f.evidence.quote}" is not in ${f.evidence.passage}`);
      if (f.evidence && !f.evidence.passage && !f.evidence.url) fail('a quote from outside the frozen text needs an address');
    }
  }
  return a;
}

/** Turns the provisional findings into proposed references for the unchanged cases. Without an approval they do not count. */
export function proposeReferences(cases, a, { referenceSchema, caseHash }) {
  const by = new Map(a.claims.map((c) => [c.id, c]));
  return cases.map((item) => {
    const c = by.get(keyOf(item));
    if (!c) throw new Refused('adjudication', `${keyOf(item)} was not checked`);
    const findings = c.findings.filter((f) => !f.beyond_supplied);
    return { item, ref: referenceSchema.parse({
      version: 2, id: item.id, case_sha256: caseHash(item), split: item.split, key: c.id.replace('#', '-'), dossier: c.id.split('#')[0], deterministic: null, extraction: [],
      kind: c.supplied === 'pass' ? 'clean' : c.supplied === 'fail' ? 'historical' : 'withheld', outcome: c.supplied, questions: [...c.open, ...(c.question ? [c.question] : [])], proposed_by: a.checked_by,
      findings: findings.map((f) => ({ id: f.id, category: f.category, severity: f.severity, spans: f.spans, rationale: f.rationale, evidence: f.evidence?.passage ? { source: f.evidence.source, passage: f.evidence.passage, quote: f.evidence.quote } : null })),
    }) };
  });
}

/**
 * What to check against the publication: every statement on which the reviewers differ or that any of them faults, and a
 * random part of those that all accept. Agreement is a reason to check less often, never a proof.
 * @param verdicts Map id -> { reviewer: outcome | null }   null is a missing or invalid answer
 */
export function worklist(verdicts, { seed, share = 0.5 }) {
  const rows = [...verdicts].map(([id, v]) => {
    const l = Object.values(v);
    return { id, verdicts: v, why: l.every((x) => x === 'pass') ? 'agreed-pass' : l.every((x) => x === 'fail') ? 'agreed-defect' : 'disagreement' };
  });
  const agreed = rows.filter((r) => r.why === 'agreed-pass').map((r) => r.id).sort();
  const sample = new Set(agreed.length ? draw(agreed, seed, Math.max(1, Math.ceil(agreed.length * share))) : []);
  return rows.map((r) => ({ ...r, why: sample.has(r.id) ? 'sample-of-agreed' : r.why, check: r.why !== 'agreed-pass' || sample.has(r.id) }));
}

/** Outcomes against the checked result. Rates come with counts and intervals, because the sample is small. */
export function measure(checked, answers) {
  const n = { right: 0, defects: 0, found: 0, critical: 0, critical_found: 0, passed_faulty: 0, passed_critical: 0, flagged: 0, flagged_right: 0, sound: 0, sound_passed: 0, abstained: 0, invalid: 0 };
  for (const [id, { outcome, severity }] of checked) {
    const a = answers.get(id) ?? null;
    if (a === null) n.invalid++;
    if (a === outcome) n.right++;
    if (a === 'unverifiable') n.abstained++;
    if (a === 'fail') { n.flagged++; if (outcome === 'fail') n.flagged_right++; }
    if (outcome === 'fail') { n.defects++; if (a === 'fail') n.found++; if (a === 'pass') n.passed_faulty++; }
    if (severity === 'critical') { n.critical++; if (a === 'fail') n.critical_found++; if (a === 'pass') n.passed_critical++; }
    if (outcome === 'pass') { n.sound++; if (a === 'pass') n.sound_passed++; }
  }
  const size = checked.size;
  return {
    verdict_right: rate(n.right, size), critical_recall: rate(n.critical_found, n.critical), defect_recall: rate(n.found, n.defects), precision: rate(n.flagged_right, n.flagged),
    false_approvals: rate(n.passed_faulty, n.defects), critical_false_approvals: rate(n.passed_critical, n.critical), sound_passed: rate(n.sound_passed, n.sound), abstention: rate(n.abstained, size), invalid: rate(n.invalid, size),
  };
}

// ---- Packets for a person -------------------------------------------------------------------------------------------

const RANK = { critical: 0, major: 1, minor: 2 };
export const needsPerson = (c) => c.question !== null || c.uncertainty === 'high' || c.publication === 'unverifiable' || c.findings.some((f) => f.severity === 'critical');

/** One short block per statement: what is wrong, where it says so, what we propose, and the one thing to decide. */
export function packets(cases, a, { signals = new Map() } = {}) {
  const by = new Map(cases.map((c) => [keyOf(c), c]));
  const worst = (c) => Math.min(3, ...c.findings.map((f) => RANK[f.severity]));
  return a.claims.filter(needsPerson).sort((x, y) => worst(x) - worst(y) || (x.id < y.id ? -1 : 1)).map((c, i) => {
    const item = by.get(c.id), link = item.sources[0].id.replace(/^pmid:(\d+)$/, 'https://pubmed.ncbi.nlm.nih.gov/$1/'), sig = signals.get(c.id) ?? [];
    return [
      `## ${i + 1}. ${c.id.split('#')[0]}`, '', `**Published (German):** ${item.statement.de.split('\n[')[0]}`, '', `**Published (English):** ${item.statement.en.split('\n[')[0]}`, '', `**Linked study:** ${link}`, '',
      ...c.findings.flatMap((f) => [`- **${f.severity}, ${f.code}:** ${f.rationale}`, ...(f.evidence ? [`  Source ${f.evidence.passage ?? `[outside the frozen text](${f.evidence.url})`}: "${f.evidence.quote}"`] : [])]),
      ...c.open.map((o) => `- **Open:** ${o}`), '', `Read: ${c.read}. Uncertainty: ${c.uncertainty}.${sig.length ? ` Automatic check: ${sig.join(', ')}.` : ''}`, '',
      ...(c.correction ? [`**Proposed German:** ${c.correction.de}`, '', `**Proposed English:** ${c.correction.en}`, ''] : []),
      `**Your decision:** ${c.question ?? 'Is this finding right, and may the text be corrected as proposed?'}`, '',
    ].join('\n');
  });
}

/** Signals of the deterministic audit (scripts/audit-dossier-integrity.py --details) that name the same study. A signal is no verdict. */
export function auditSignals({ findings }, items) {
  const own = ({ id, study }) => findings.filter((r) => r.dossier === id.split('#')[0] && r.pmid !== undefined && String(r.pmid) === String(study.pmid));
  return new Map(items.map((i) => [i.id, [...new Set(own(i).map((r) => r.code))].sort()]));
}

/** Codes that question which publication is linked. A first reviewer often answers "cannot tell" to exactly these. */
const IDENTITY = /^(?:A1|A2|A3|A8|A10)-/;
const STEPS = ['wrong-publication-signal', 'critical-finding', 'major-finding', 'other-signal', 'cannot-tell', 'minor-finding', 'no-finding'];

/**
 * The order of the frontier review: deterministic signals first, then what the first reviewer found. Every statement stays
 * in the queue until the owner has declared the first reviewer qualified (`policy.qualified`); then `escalate` decides.
 * @param reports Map id -> [answer]   @param signals Map id -> [code]
 */
export function queue(cases, reports, signals, policy) {
  return cases.map((item) => {
    const id = keyOf(item), own = reports.get(id) ?? [], codes = signals.get(id) ?? [];
    const valid = own.filter((r) => r.status === 'valid'), has = (severity) => valid.some((r) => r.review.findings.some((f) => f.severity === severity));
    const step = codes.some((c) => IDENTITY.test(c)) ? 0 : has('critical') ? 1 : has('major') ? 2 : codes.length ? 3 : valid.length < Math.max(1, own.length) || valid.some((r) => r.review.outcome === 'unverifiable') ? 4 : has('minor') ? 5 : 6;
    return { id, step: STEPS[step], signals: codes, ...escalate(item, own, policy, codes) };
  }).sort((a, b) => STEPS.indexOf(a.step) - STEPS.indexOf(b.step) || (a.id < b.id ? -1 : 1));
}

// ---- Command line ---------------------------------------------------------------------------------------------------

const USAGE = `Usage: pnpm qa:claims <command>
  prepare --items FILE --name NAME          worksheet of an audit to two blind case sets (NAME-fixed, NAME-search); reads PubMed
  seal --name NAME --size N --exclude FILE  draws and freezes a held-out sample; prints only the commitment
  queue --set DIR --run ID --audit FILE     order of the frontier review: audit signals first, then the first reviewer
  worklist --set DIR --run ID [--run ID] [--people FILE] --seed TEXT [--share 0.5]
  packets --set DIR --adjudication FILE [--audit FILE]
All files stay below reports/, which Git ignores.`;

async function main(argv, print = console.log) {
  const s = { type: 'string' };
  const { values: v, positionals: [command] } = parseArgs({ args: argv, allowPositionals: true, options: { root: s, items: s, name: s, size: s, exclude: s, set: s, run: { ...s, multiple: true }, people: s, seed: s, share: s, adjudication: s, audit: s } });
  const root = resolveRoot(v.root ? ['--root', v.root] : []), json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const store = privateDir(root, 'reports/qa-benchmark'), day = new Date().toISOString().slice(0, 10);
  const { document } = pubmed({ dir: path.join(store, 'literature') });
  const commit = () => execFileSync('git', ['-C', root, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
  if (command === 'prepare' && v.items && v.name) {
    const { rows } = json(v.items);
    const made = await prepare(rows, { document, split: 'development', name: v.name, day, origin: 'citation as shown on the page' });
    for (const [k, built] of Object.entries(made)) writeCases(path.join(store, `${v.name}-${k}`), built, { name: `${v.name}-${k}` });
    return print(`${rows.length} statements, ${made.fixed.filter((b) => b.item.sources[0].access === 'full-text').length} with full text`);
  }
  if (command === 'seal' && v.name && v.size && v.exclude) {
    const all = publishedStatements(root), salt = crypto.randomBytes(16).toString('hex'), exclude = json(v.exclude), dir = path.join(store, `${v.name}-sealed`);
    if (fs.existsSync(dir)) throw new Refused('exists', `${dir} exists; a held-out sample is drawn once`);
    const { ids, frame } = sealed(all, { salt, size: Number(v.size), excludeIds: exclude.ids, excludeDossiers: exclude.dossiers, excludePmids: exclude.pmids });
    const made = await prepare(ids.map((id) => ({ id, ...all.get(id) })), { document, split: 'prospective', name: v.name, day, origin: 'citation as shown on the page' });
    for (const [k, built] of Object.entries(made)) writeCases(path.join(dir, k), built, { name: `${v.name}-${k}` });
    fs.writeFileSync(path.join(dir, 'draw.json'), `${JSON.stringify({ salt, commit: commit(), ids, exclude }, null, 1)}\n`, { mode: 0o600 });
    const hash = (k) => sha256(fs.readFileSync(path.join(dir, k)));
    return print(JSON.stringify({ version: 1, id: v.name, drawn_at: day, commit: commit(), frame, size: ids.length, draw_sha256: hash('draw.json'), fixed_manifest_sha256: hash('fixed/manifest.json'), search_manifest_sha256: hash('search/manifest.json'), full_text: made.fixed.filter((b) => b.item.sources[0].access === 'full-text').length, looked_at_by: [], references: 'none yet; how they are written is in docs/qa-claims.md' }, null, 1));
  }
  if (command === 'worklist' && v.set && v.run && v.seed) {
    const cases = readCases(privateDir(root, v.set)), verdicts = new Map(cases.map((c) => [keyOf(c), {}]));
    for (const { results } of readRuns(path.join(store, 'live'), v.run)) for (const r of results) verdicts.get(keyOf(cases.find((c) => c.id === r.case)))[r.model] = r.status === 'valid' ? r.review.outcome : null;
    for (const [name, answers] of Object.entries(v.people ? json(v.people) : {})) for (const [id, outcome] of Object.entries(answers)) verdicts.get(id)[name] = outcome;
    return print(JSON.stringify(worklist(verdicts, { seed: v.seed, share: Number(v.share ?? 0.5) }), null, 1));
  }
  const signalsOf = (cases) => auditSignals(json(v.audit), cases.map((c) => ({ id: keyOf(c), study: { pmid: c.sources[0].id.replace('pmid:', '') } })));
  if (command === 'queue' && v.set && v.run && v.audit) {
    const cases = readCases(privateDir(root, v.set)), reports = new Map(), of = new Map(cases.map((c) => [c.id, keyOf(c)]));
    for (const { results } of readRuns(path.join(store, 'live'), v.run)) for (const r of results) { const id = of.get(r.case); if (id) reports.set(id, [...(reports.get(id) ?? []), r]); }
    return print(JSON.stringify(queue(cases, reports, signalsOf(cases), loadConfig().escalation), null, 1));
  }
  if (command === 'packets' && v.set && v.adjudication) {
    const cases = readCases(privateDir(root, v.set)), a = checkAdjudication(json(v.adjudication), cases);
    const signals = v.audit ? signalsOf(cases) : new Map();
    return print(packets(cases, a, { signals }).join('\n'));
  }
  throw new Error(USAGE);
}
if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { await main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
