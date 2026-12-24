// Link inventory of public full texts for every study the content cites.
//
// For each cited PMID/DOI (study registry, ingredient sources, pages) it records the best LEGAL public full-text link
// (Europe PMC open-access XML, otherwise a free PDF or page found through Europe PMC, Unpaywall or OpenAlex), with
// license, version and source, plus an access category. It downloads and stores no full text and uses no model.
//
// Usage: pnpm fulltext:links -- --email <contact address> [options]
//   --email <addr>       contact address for the Unpaywall/OpenAlex "polite" pools (or env FULLTEXT_LINKS_EMAIL)
//   --out <dir>          output directory (default data/audit): fulltext-links.csv and fulltext-links.json
//   --cache-dir <dir>    HTTP cache (default .cache/fulltext-links, git-ignored); reruns make no repeated requests
//   --offline            use the cache only (a miss is reported, never treated as "no result")
//   --refresh            ignore the cache
//   --limit <n>          process only the first n references (testing)
//   --check-coverage     do not fetch anything: list cited references missing from / orphaned in the committed file
//   --root <dir>         repository root override (tests)
// Exit codes: 0 ok, 1 coverage gap (--check-coverage), 2 usage or input error.
import fs from 'node:fs';
import path from 'node:path';
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
import { CachedHttp } from './lib/reconcile/http-cache.mjs';
import { extractRefs } from './lib/fulltext-links/refs.mjs';
import { ACCESS_LABEL, buildRow, sortRows, summarize, toCsv } from './lib/fulltext-links/links.mjs';

const ARGV = process.argv.slice(2).filter((a) => a !== '--');
const FLAGS = new Set(['--offline', '--refresh', '--check-coverage']);
const VALUES = new Set(['--root', '--email', '--out', '--cache-dir', '--limit']);
const fail = (m, code = 2) => { console.error(`  ✗ ${m}`); process.exit(code); };
for (let i = 0; i < ARGV.length; i++) {
  if (VALUES.has(ARGV[i])) {
    if (!ARGV[i + 1] || ARGV[i + 1].startsWith('--')) fail(`Option ${ARGV[i]} requires a value`);
    i += 1;
  } else if (!FLAGS.has(ARGV[i])) fail(`Unknown argument: ${ARGV[i]}`);
}

const root = resolveRoot(ARGV);
const outDir = path.resolve(root, optionValue(ARGV, '--out') ?? 'data/audit');
const jsonFile = path.join(outDir, 'fulltext-links.json');
const { pmids, dois } = extractRefs(root);

if (ARGV.includes('--check-coverage')) {
  if (!fs.existsSync(jsonFile)) fail(`No link file yet: ${path.relative(root, jsonFile)}`);
  const have = JSON.parse(fs.readFileSync(jsonFile, 'utf8')).rows;
  const havePmids = new Set(have.map((r) => r.pmid).filter(Boolean));
  const haveDois = new Set(have.map((r) => r.doi).filter(Boolean));
  const missingPmids = [...pmids.keys()].filter((p) => !havePmids.has(p)).sort((a, b) => a - b);
  const missingDois = [...dois.keys()].filter((d) => !haveDois.has(d)).sort();
  // A PMID found only through a cited DOI is not an orphan.
  const orphans = have.filter((r) => r.pmid && !pmids.has(r.pmid) && !dois.has(r.doi)).map((r) => r.pmid).sort((a, b) => a - b);
  console.log(`  cited PMIDs: ${pmids.size}, DOIs: ${dois.size}; in the file: ${have.length} rows`);
  console.log(`  missing from the file: ${missingPmids.length} PMID(s)${missingPmids.length ? ` (${missingPmids.slice(0, 15).join(', ')}${missingPmids.length > 15 ? ', …' : ''})` : ''}, ${missingDois.length} DOI(s)`);
  console.log(`  no longer cited (orphans): ${orphans.length}`);
  if (missingPmids.length || missingDois.length) {
    console.log('  → run `pnpm fulltext:links -- --email <address>` to update the file (cached answers are reused).');
    process.exit(1);
  }
  process.exit(0);
}

const email = optionValue(ARGV, '--email') ?? process.env.FULLTEXT_LINKS_EMAIL;
if (!email && !ARGV.includes('--offline')) fail('--email <contact address> (or FULLTEXT_LINKS_EMAIL) is required for Unpaywall/OpenAlex');
const limit = optionValue(ARGV, '--limit') ? Number(optionValue(ARGV, '--limit')) : Infinity;
if (!(limit > 0)) fail('--limit must be a positive number');

const http = new CachedHttp({
  cacheDir: path.resolve(root, optionValue(ARGV, '--cache-dir') ?? '.cache/fulltext-links'),
  offline: ARGV.includes('--offline'), refresh: ARGV.includes('--refresh'), concurrency: 2,
  minIntervalMs: { 'www.ebi.ac.uk': 120, 'api.unpaywall.org': 250, 'api.openalex.org': 120, default: 250 },
});

const order = [...pmids.keys()].sort((a, b) => Number(a) - Number(b)).slice(0, limit);
const rows = [];
for (let i = 0; i < order.length; i++) {
  rows.push(await buildRow({ pmid: order[i], info: pmids.get(order[i]) }, { http, email: email ?? '' }));
  if ((i + 1) % 50 === 0) console.error(`  … ${i + 1}/${order.length} PMIDs (${http.stats.network} requests, ${http.stats.cacheHits} cache hits)`);
}
const seenDois = new Set(rows.map((r) => r.doi).filter(Boolean));
for (const [doi, info] of [...dois].sort(([a], [b]) => a.localeCompare(b))) {
  if (seenDois.has(doi)) continue;
  const r = await buildRow({ doi, info }, { http, email: email ?? '' });
  if (r.pmid && rows.some((x) => x.pmid === r.pmid)) continue;
  rows.push(r);
}

const sorted = sortRows(rows);
const payload = {
  schema_version: 1,
  note: 'Public full-text LINKS for the studies the content cites. Nothing is downloaded or stored; licenses and versions come from Europe PMC, Unpaywall and OpenAlex and are not legal advice. Regenerate with `pnpm fulltext:links`.',
  access_categories: ACCESS_LABEL,
  summary: summarize(sorted),
  rows: sorted,
};
fs.mkdirSync(outDir, { recursive: true });
const write = (name, text) => { const f = path.join(outDir, name); const tmp = `${f}.${process.pid}.tmp`; fs.writeFileSync(tmp, text); fs.renameSync(tmp, f); };
write('fulltext-links.csv', toCsv(sorted));
write('fulltext-links.json', `${JSON.stringify(payload, null, 1)}\n`);

const s = payload.summary;
console.log(`\n  ${s.references} cited references`);
for (const [k, label] of Object.entries(ACCESS_LABEL)) console.log(`  ${label.padEnd(34)} ${String(s.by_access[k]).padStart(4)}   (5-HTP/Rhodiola: ${s.priority_5htp_rhodiola[k]})`);
console.log(`  HTTP: ${http.stats.network} requests, ${http.stats.cacheHits} cache hits, ${http.stats.retries} retries, ${http.stats.errors} errors`);
console.log(`  Output: ${path.relative(process.cwd(), outDir) || '.'}/fulltext-links.{csv,json}\n`);
process.exit(0);
