// Random audit of published statements (docs/quality/baseline-audit.md). Offline. It draws, blinds, checks and compares; people judge.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { z } from 'zod';
import { resolveRoot } from '../lib/repo-root.mjs';
import { sha256 } from '../qa/benchmark/config.mjs';
import { draw, frames, publishedStatements } from './census.mjs';
import { agreement, rate } from './metrics.mjs';

const text = z.string().trim().min(1), hash = z.string().regex(/^[a-f0-9]{64}$/);
export const plan = z.strictObject({
  version: z.literal(1), id: z.string().regex(/^[a-z0-9-]+$/), decided_at: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), requested_by: text, seed: z.string().regex(/^[a-f0-9]{40}$/), seed_rule: text,
  frame: z.literal('statements'), size: z.int().min(1), taxonomy: text, reviewers: z.array(text).length(2), frame_size: z.int().min(1), frame_sha256: hash, sample_sha256: hash, limits: z.array(text).min(1),
});
const listHash = (l) => sha256(JSON.stringify(l));

/** Draws the sample and stops if the pages are not the ones the plan was fixed on. */
export function sample(root, p) {
  const all = publishedStatements(root), ids = [...all.keys()].sort(), drawn = draw(ids, p.seed, p.size);
  for (const [what, is, want] of [['number of statements', ids.length, p.frame_size], ['list of statements', listHash(ids), p.frame_sha256], ['sample', sha256(JSON.stringify(drawn.map((id) => [id, all.get(id)]))), p.sample_sha256]]) if (is !== want) throw new Error(`the ${what} differs from the plan; use the commit named as seed`);
  return drawn.map((id) => ({ id, ...all.get(id) }));
}
/** One worksheet per person: own order, own numbers. Nothing in it says what anyone else, human or AI, thinks. */
export function worksheets(items, p) {
  return p.reviewers.map((reviewer) => {
    const order = draw(items.map((i) => i.id), `${p.seed}|${reviewer}`, items.length), by = new Map(items.map((i) => [i.id, i]));
    const rows = order.map((id, i) => { const { ingredient, de, en, study } = by.get(id); return { no: i + 1, ingredient, de, en, study }; });
    return { sheet: { version: 1, audit: p.id, reviewer, rows }, key: Object.fromEntries(order.map((id, i) => [i + 1, id])) };
  });
}

const YES = z.enum(['yes', 'no', 'cannot tell']);
export const judgement = z.strictObject({
  no: z.int().min(1), right_publication: YES, statement_correct: YES, languages_agree: YES, severity: z.enum(['none', 'minor', 'major', 'critical']), code: text.nullable(), more_codes: text.nullable(),
  problem: text.nullable(), source_passage: text.nullable(), read: z.enum(['full text', 'abstract', 'title only', 'nothing found']), sure: z.enum(['sure', 'fairly sure', 'unsure']), seen_before: z.enum(['yes', 'no']), minutes: z.number().positive(), note: text.nullable(),
}).superRefine((j, c) => {
  const wrong = [j.right_publication, j.statement_correct, j.languages_agree].includes('no'), say = (message) => c.addIssue({ code: 'custom', message });
  if (wrong !== (j.severity !== 'none')) say('a severity is given exactly when one of the three answers is "no"');
  if (wrong && (!j.code || !j.problem)) say('a "no" needs a defect code and a description');
  if (!wrong && j.code) say('a defect code needs a "no"');
});
/** Same rule as docs/qa-rubric.md: one error fails the statement, otherwise one open part leaves it open. */
export const verdict = (j) => { const a = [j.right_publication, j.statement_correct, j.languages_agree]; return a.includes('no') ? 'fail' : a.includes('cannot tell') ? 'unverifiable' : 'pass'; };

/** Checks a filled worksheet. It must be complete, because an empty line would silently leave the sample. */
export function complete(filled, p, codes) {
  if (filled.audit !== p.id || !p.reviewers.includes(filled.reviewer)) throw new Error('this worksheet belongs to another audit');
  const rows = filled.rows.map((r) => { const x = judgement.safeParse(r); if (!x.success) throw new Error(`line ${r.no}: ${x.error.issues.map((i) => `${i.path.join('.')} ${i.message}`.trim()).join('; ')}`); if (x.data.code && !codes.has(x.data.code)) throw new Error(`line ${r.no}: unknown defect code`); return x.data; });
  if (rows.map((r) => r.no).sort((a, b) => a - b).join() !== Array.from({ length: p.size }, (_, i) => i + 1).join()) throw new Error('every line is needed once');
  return rows;
}
/** Compares two complete worksheets. Counts may be published, the list of differences is private. */
export function compare(p, keys, a, b, codes) {
  const [x, y] = [a, b].map((f) => new Map(complete(f, p, codes).map((r) => [keys[f.reviewer][r.no], r])));
  if (a.reviewer === b.reviewer) throw new Error('two different reviewers are needed');
  const ids = [...x.keys()].sort(), v = (m) => ids.map((id) => verdict(m.get(id))), count = (m) => Object.fromEntries(['pass', 'fail', 'unverifiable'].map((k) => [k, v(m).filter((z) => z === k).length]));
  const same = (id) => verdict(x.get(id)) === verdict(y.get(id)) && x.get(id).severity === y.get(id).severity;
  const both = v(x).filter((z, i) => z === 'fail' && v(y)[i] === 'fail').length;
  return {
    public: { audit: p.id, items: ids.length, verdicts: agreement(v(x), v(y)), counts: { [a.reviewer]: count(x), [b.reviewer]: count(y) }, failed_by_both: rate(both, ids.length), to_settle: ids.filter((id) => !same(id)).length, seen_before: { [a.reviewer]: ids.filter((id) => x.get(id).seen_before === 'yes').length, [b.reviewer]: ids.filter((id) => y.get(id).seen_before === 'yes').length }, minutes: { [a.reviewer]: ids.reduce((s, id) => s + x.get(id).minutes, 0), [b.reviewer]: ids.reduce((s, id) => s + y.get(id).minutes, 0) } },
    private: ids.filter((id) => !same(id)).map((id) => ({ id, [a.reviewer]: x.get(id), [b.reviewer]: y.get(id) })),
  };
}

const USAGE = `Usage: pnpm quality:audit plan --id ID --seed COMMIT --size N    numbers for a new plan, before anyone looks at the content
       pnpm quality:audit prepare --plan FILE                    private worksheets and key under reports/quality/audits/ID
       pnpm quality:audit compare --plan FILE A.json B.json      agreement of two filled worksheets`;
function main(argv, print = console.log) {
  const { values: v, positionals: [command, ...files] } = parseArgs({ args: argv, allowPositionals: true, options: { root: { type: 'string' }, plan: { type: 'string' }, id: { type: 'string' }, seed: { type: 'string' }, size: { type: 'string' } } });
  const root = resolveRoot(v.root ? ['--root', v.root] : []), json = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
  const codes = () => new Set(json(path.join(root, 'data/quality/taxonomy.json')).defects.map((d) => d.id));
  if (command === 'plan' && v.id && v.seed && v.size) {
    const all = publishedStatements(root), ids = frames(root).statements.sort(), drawn = draw(ids, v.seed, Number(v.size));
    return print(JSON.stringify({ frame_size: ids.length, frame_sha256: listHash(ids), sample_sha256: sha256(JSON.stringify(drawn.map((id) => [id, all.get(id)]))) }, null, 1)); // hashes only: the drawn items are not shown
  }
  if (!v.plan) throw new Error(USAGE);
  const p = plan.parse(json(v.plan)), dir = path.join(root, 'reports/quality/audits', p.id);
  execFileSync('git', ['-C', root, 'check-ignore', '-q', dir]); // the repository is public
  if (command === 'prepare') {
    const made = worksheets(sample(root, p), p);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const write = (f, x) => fs.writeFileSync(path.join(dir, f), `${JSON.stringify(x, null, 1)}\n`, { flag: 'wx', mode: 0o600 }); // never over a filled one
    write('key.json', Object.fromEntries(made.map((m) => [m.sheet.reviewer, m.key])));
    for (const { sheet } of made) write(`worksheet-${sheet.reviewer}.json`, sheet);
    return print(`${made.length} worksheets with ${p.size} statements each: ${path.relative(root, dir)}`);
  }
  if (command === 'compare' && files.length === 2) {
    const r = compare(p, json(path.join(dir, 'key.json')), ...files.map(json), codes());
    fs.writeFileSync(path.join(dir, 'to-settle.json'), `${JSON.stringify(r.private, null, 1)}\n`, { flag: 'wx', mode: 0o600 });
    return print(JSON.stringify(r.public, null, 1));
  }
  throw new Error(USAGE);
}
if (process.argv[1] && import.meta.filename === fs.realpathSync(process.argv[1])) {
  try { main(process.argv.slice(2)); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
