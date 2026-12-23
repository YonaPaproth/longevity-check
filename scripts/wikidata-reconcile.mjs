// Wikidata reconciliation pipeline (read-only review queue).
//
// Compares every ingredient dossier with Wikidata, PubChem, ChEBI and GBIF and writes a JSON and CSV review report.
// It NEVER modifies dossiers, the knowledge graph, the reviewed registry or Wikidata. The only files it writes are the
// report and the HTTP cache. Nothing it reports is approved or published; see data/reconciliation/README.md.
//
// Usage: pnpm reconcile:wikidata [-- options]
//   --out <dir>            report directory (default reports/wikidata-reconciliation, git-ignored)
//   --cache-dir <dir>      response cache (default .cache/reconcile, git-ignored)
//   --slugs a,b,c          reconcile only these dossiers
//   --offline              use the cache only; a cache miss makes the row 'incomplete' (never 'unmatched')
//   --refresh              ignore cached responses and fetch again
//   --concurrency <1..4>   in-flight requests (default 3)
//   --advisory <file>      JSON { "<slug>": { "qids": ["Q.."], "source": "..." } }; advisory suggestions are verified by
//                          the same identifier test, recorded as 'advisory', and can never produce 'exact'
//   --exceptions <file>    explicit duplicate-QID exceptions (default data/reconciliation/exceptions.json)
//   --allow-incomplete     exit 0 even if some rows could not be fully retrieved
//   --root <dir>           repository root override (tests)
// Exit codes: 0 ok, 1 incomplete rows (source errors), 2 usage or input error.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
import { CachedHttp } from './lib/reconcile/http-cache.mjs';
import { ChEBI, GBIF, PubChem, Wikidata } from './lib/reconcile/sources.mjs';
import { finalize, reconcileOne } from './lib/reconcile/match.mjs';
import { buildReport, digestInputs, summarize, toCsv } from './lib/reconcile/report.mjs';
import { ingredientIdentity, reviewedIdentity, reviewedSlugs } from '../src/lib/external-ids.ts';

const ARGV = process.argv.slice(2);
const FLAGS = new Set(['--offline', '--refresh', '--allow-incomplete']);
const VALUES = new Set(['--root', '--out', '--cache-dir', '--slugs', '--concurrency', '--advisory', '--exceptions']);

function fail(message, code = 2) {
  console.error(`  ✗ ${message}`);
  process.exit(code);
}

for (let i = 0; i < ARGV.length; i++) {
  const a = ARGV[i];
  if (VALUES.has(a)) {
    if (!ARGV[i + 1] || ARGV[i + 1].startsWith('--')) fail(`Option ${a} requires a value`);
    i += 1;
  } else if (!FLAGS.has(a)) {
    fail(`Unknown argument: ${a}`);
  }
}

const root = resolveRoot(ARGV);
const outDir = path.resolve(root, optionValue(ARGV, '--out') ?? 'reports/wikidata-reconciliation');
const cacheDir = path.resolve(root, optionValue(ARGV, '--cache-dir') ?? '.cache/reconcile');
const only = (optionValue(ARGV, '--slugs') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
const concurrency = Number(optionValue(ARGV, '--concurrency') ?? 3);
if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 4) fail('--concurrency must be an integer from 1 to 4');

// ── Inputs ─────────────────────────────────────────────────────────────────────────────────────────────────────
const matter = createRequire(import.meta.url)('gray-matter');
const dir = path.join(root, 'data/sources/ingredients');
if (!fs.existsSync(dir)) fail(`Ingredient sources not found: ${dir}`);
const sources = [];
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.yaml')).sort()) {
  const data = matter(fs.readFileSync(path.join(dir, file), 'utf8')).data;
  const slug = file.replace(/\.yaml$/, '');
  if (data.id !== slug) fail(`${file}: id "${data.id}" does not match the file name`);
  sources.push({
    slug,
    titleEn: data.meta?.title?.en ?? '',
    titleDe: data.meta?.title?.de ?? '',
    aliases: [...(data.meta?.aliases ?? [])],
    category: data.meta?.category ?? '',
    externalIds: data.meta?.external_ids,
  });
}
const unknown = only.filter((s) => !sources.some((x) => x.slug === s));
if (unknown.length) fail(`Unknown slug(s): ${unknown.join(', ')}`);
const selected = only.length ? sources.filter((s) => only.includes(s.slug)) : sources;

// Reuse the existing identity validation: any identity already recorded in a source must match the reviewed registry.
for (const s of sources) {
  if (s.externalIds === undefined) continue;
  const check = ingredientIdentity.safeParse({ slug: s.slug, external_ids: s.externalIds });
  if (!check.success) fail(`${s.slug}: external_ids do not match the reviewed registry (${check.error.issues[0]?.message ?? 'invalid'})`);
}

function readJson(file, label) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    fail(`Cannot read ${label} ${file}: ${error.message}`);
  }
}
const exceptionsFile = path.resolve(root, optionValue(ARGV, '--exceptions') ?? 'data/reconciliation/exceptions.json');
const exceptions = fs.existsSync(exceptionsFile) ? readJson(exceptionsFile, 'exceptions') : { version: 1, duplicate_qid_allowed: [] };
if (exceptions.version !== 1 || !Array.isArray(exceptions.duplicate_qid_allowed)) fail(`Invalid exceptions file: ${exceptionsFile}`);
for (const x of exceptions.duplicate_qid_allowed) {
  if (!/^Q[1-9][0-9]*$/.test(x.qid ?? '') || !Array.isArray(x.slugs) || x.slugs.length < 2 || !x.reason) fail(`Invalid duplicate exception (needs qid, >=2 slugs and a reason): ${JSON.stringify(x)}`);
}
{
  const seenQids = new Set();
  for (const x of exceptions.duplicate_qid_allowed) {
    if (new Set(x.slugs).size !== x.slugs.length) fail(`Duplicate exception for ${x.qid} lists a slug more than once: ${x.slugs.join(', ')}`);
    const unknownSlugs = x.slugs.filter((s) => !sources.some((src) => src.slug === s));
    if (unknownSlugs.length) fail(`Duplicate exception for ${x.qid} names unknown slug(s): ${unknownSlugs.join(', ')}`);
    if (seenQids.has(x.qid)) fail(`More than one duplicate exception for ${x.qid}; list every affected slug in a single entry`);
    seenQids.add(x.qid);
  }
}
const advisoryFile = optionValue(ARGV, '--advisory');
const advisory = advisoryFile ? readJson(path.resolve(root, advisoryFile), 'advisory file') : {};

// ── Run ───────────────────────────────────────────────────────────────────────────────────────────────────────
const http = new CachedHttp({ cacheDir, offline: ARGV.includes('--offline'), refresh: ARGV.includes('--refresh'), concurrency });
const ctx = { wd: new Wikidata(http), pc: new PubChem(http), chebi: new ChEBI(http), gbif: new GBIF(http), advisory };

const rows = new Array(selected.length);
let next = 0;
let done = 0;
async function worker() {
  while (next < selected.length) {
    const i = next++;
    rows[i] = await reconcileOne(selected[i], ctx);
    done += 1;
    if (done % 10 === 0 || done === selected.length) console.error(`  … ${done}/${selected.length} dossiers (${http.stats.network} requests, ${http.stats.cacheHits} cache hits, ${http.stats.errors} errors)`);
  }
}
await Promise.all(Array.from({ length: Math.min(concurrency + 1, selected.length || 1) }, worker));

// Current revisions of the reviewed registry items (drift detection only; the registry is never changed here)
const registrySlugs = reviewedSlugs().filter((s) => selected.some((x) => x.slug === s));
const regQids = registrySlugs.map((s) => reviewedIdentity(s).qid);
const regEntities = regQids.length ? (await ctx.wd.entities(regQids)).entities : new Map();
const currentRevisions = new Map([...regEntities].map(([q, e]) => [q, e.revision]));

finalize(rows, {
  exceptions,
  registryOf: (slug) => reviewedIdentity(slug),
  validateIdentity: (slug) => {
    const s = sources.find((x) => x.slug === slug);
    return ingredientIdentity.safeParse({ slug, external_ids: s?.externalIds }).success;
  },
  currentRevisions,
});

const report = buildReport(rows, {
  inputsDigest: digestInputs(selected),
  responsesDigest: http.responsesDigest(),
  mode: only.length ? `subset:${only.join(',')}` : 'all',
});

fs.mkdirSync(outDir, { recursive: true });
const write = (name, text) => {
  const file = path.join(outDir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
};
write('wikidata-review-report.json', `${JSON.stringify(report, null, 2)}\n`);
write('wikidata-review-report.csv', toCsv(report.rows));

const s = summarize(report.rows);
console.log('\n─────────────────────────────────────────────────────');
console.log('  Wikidata reconciliation (review queue, nothing approved)');
console.log('─────────────────────────────────────────────────────\n');
console.log(`  Dossiers        : ${s.total}`);
console.log(`  exact           : ${s.by_match_class.exact ?? 0}`);
console.log(`  ambiguous       : ${s.by_match_class.ambiguous ?? 0}`);
console.log(`  unmatched       : ${s.by_match_class.unmatched ?? 0}`);
console.log(`  verified (registry, preserved): ${s.verified_slugs.join(', ') || 'none'}`);
console.log(`  incomplete rows : ${s.incomplete}`);
console.log(`  Report          : ${path.relative(process.cwd(), outDir) || '.'}/wikidata-review-report.{json,csv}`);
console.error(`  HTTP: ${http.stats.network} requests, ${http.stats.cacheHits} cache hits, ${http.stats.retries} retries, ${http.stats.errors} errors`);
if (s.incomplete > 0 && !ARGV.includes('--allow-incomplete')) {
  console.log(`\n  ✗ ${s.incomplete} row(s) could not be retrieved completely; they are listed as incomplete, not as unmatched. Re-run or use --allow-incomplete.\n`);
  process.exit(1);
}
console.log('');
process.exit(0);
