// Citation audit: deterministic metadata verification and cross-layer consistency check for chosen dossiers.
//
// It compares, per study, what the ingredient YAML, the study registry, the generated MDX pages (DE/EN), the knowledge
// graph and the Evidence API say, and verifies registry metadata against PubMed and Europe PMC. It writes an audit JSON
// and a human worksheet. It does NOT judge scientific relevance, the accuracy of findings or limitations, it does NOT
// approve anything and it never modifies dossiers, the registry, the graph or any score.
//
// Usage: pnpm audit:citations -- --slugs 5-htp,rhodiola [options]
//   --slugs a,b          dossiers to audit (required; no "all" on purpose: audit in reviewed batches)
//   --out <dir>          output directory (default reports/citation-audit, git-ignored)
//   --no-external        local layer checks only (offline, no API calls)
//   --offline            external data from the cache only; a miss is reported as an error, not as "not found"
//   --refresh            ignore the cache for external data
//   --cache-dir <dir>    cache (default .cache/citations, git-ignored)
//   --candidates a,b     also look up these PMIDs (metadata and abstract only; for replacement candidates, nothing is linked)
//   --init-claims        also write <out>/<slug>.claims.yaml, an all-"unreviewed" claim-review skeleton (never overwrites)
//   --report-only        exit 0 even if error-level findings exist
//   --root <dir>         repository root override (tests)
// Exit codes: 0 no error-level findings, 1 error-level findings, 2 usage or input error.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { optionValue, resolveRoot } from './lib/repo-root.mjs';
import { CachedHttp } from './lib/reconcile/http-cache.mjs';
import { EuropePmc, PubMed } from './lib/citation-audit/external.mjs';
import { loadRegistry } from './lib/citation-audit/layers.mjs';
import { auditSlug, TOOL_VERSION } from './lib/citation-audit/audit.mjs';
import { renderWorksheet } from './lib/citation-audit/worksheet.mjs';
import { emptyClaim, SCHEMA_VERSION, validateReview } from './lib/citation-audit/claim-review.mjs';

const matter = createRequire(import.meta.url)('gray-matter');
const ARGV = process.argv.slice(2);
const FLAGS = new Set(['--no-external', '--offline', '--refresh', '--init-claims', '--report-only']);
const VALUES = new Set(['--root', '--slugs', '--out', '--cache-dir', '--candidates']);

function fail(message, code = 2) {
  console.error(`  ✗ ${message}`);
  process.exit(code);
}
for (let i = 0; i < ARGV.length; i++) {
  if (ARGV[i] === '--') continue; // pnpm passes a bare -- through
  if (VALUES.has(ARGV[i])) {
    if (!ARGV[i + 1] || ARGV[i + 1].startsWith('--')) fail(`Option ${ARGV[i]} requires a value`);
    i += 1;
  } else if (!FLAGS.has(ARGV[i])) fail(`Unknown argument: ${ARGV[i]}`);
}

const root = resolveRoot(ARGV);
const slugs = (optionValue(ARGV, '--slugs') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (slugs.length === 0) fail('--slugs is required (audit in reviewed batches; there is deliberately no "all")');
if (new Set(slugs).size !== slugs.length) fail('--slugs contains duplicates');
const outDir = path.resolve(root, optionValue(ARGV, '--out') ?? 'reports/citation-audit');
const external = !ARGV.includes('--no-external');
if (!external && (ARGV.includes('--offline') || ARGV.includes('--refresh'))) fail('--offline/--refresh only make sense with external verification');

const termsFile = path.join(root, 'data/audit/target-terms.json');
const targetTerms = fs.existsSync(termsFile) ? JSON.parse(fs.readFileSync(termsFile, 'utf8')) : { targets: {} };
const registry = loadRegistry(root);

let http = null;
let pubmed = null;
let epmc = null;
if (external) {
  http = new CachedHttp({ cacheDir: path.resolve(root, optionValue(ARGV, '--cache-dir') ?? '.cache/citations'), offline: ARGV.includes('--offline'), refresh: ARGV.includes('--refresh'), concurrency: 2, minIntervalMs: { 'eutils.ncbi.nlm.nih.gov': 350, 'www.ebi.ac.uk': 150, default: 150 } });
  pubmed = new PubMed(http);
  epmc = new EuropePmc(http);
}

fs.mkdirSync(outDir, { recursive: true });
const writeFile = (name, text) => {
  const file = path.join(outDir, name);
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
};

let errors = 0;
for (const slug of slugs) {
  let audit;
  try {
    audit = await auditSlug({ root, slug, registry, pubmed, epmc, targetTerms });
  } catch (error) {
    fail(error.message);
  }
  if (http) audit.external_responses_digest = http.responsesDigest();
  writeFile(`${slug}.audit.json`, `${JSON.stringify(audit, null, 2)}\n`);
  writeFile(`${slug}.worksheet.md`, renderWorksheet(audit));
  errors += audit.summary.errors;

  if (ARGV.includes('--init-claims')) {
    const target = path.join(outDir, `${slug}.claims.yaml`);
    if (fs.existsSync(target)) {
      console.log(`  · ${slug}.claims.yaml exists; not overwritten`);
    } else {
      const doc = {
        schema_version: SCHEMA_VERSION,
        dossier: slug,
        provenance: { generated_by: 'tool', tool_version: TOOL_VERSION },
        claims: audit.studies.filter((s) => s.layers.yaml).map((s) => emptyClaim({
          id: `${slug}:ks:${s.pmid}`,
          location: { layer: 'yaml', path: `key_studies[ref=pmid-${s.pmid}].finding`, locale: 'both' },
          statement: { ...(s.layers.yaml.finding.de ? { de: s.layers.yaml.finding.de.trim() } : {}), ...(s.layers.yaml.finding.en ? { en: s.layers.yaml.finding.en.trim() } : {}) },
          targets: s.targets,
          citations: [{ pmid: s.pmid, role: 'primary' }],
          metadata: {
            status: s.metadata.status === 'verified' || s.metadata.status === 'mismatch' || s.metadata.status === 'unverifiable' ? s.metadata.status : 'unchecked',
            method: 'tool', tool_version: TOOL_VERSION, checked_against: external ? ['pubmed', 'europepmc'] : [],
            issues: audit.findings.filter((x) => x.pmid === s.pmid && /^(registry-(title|authors|year)-differs|pubmed-record-not-found|retracted|sources-disagree)/.test(x.code)).map((x) => x.code),
          },
          signals: Object.keys(s.signals).length ? s.signals : undefined,
        })),
      };
      const problems = validateReview(doc);
      if (problems.length) fail(`Generated claim skeleton is invalid: ${problems.join('; ')}`);
      const yaml = matter.stringify('', doc).replace(/^---\n/, '').replace(/\n---\n?$/, '\n');
      writeFile(`${slug}.claims.yaml`, `---\n${yaml}---\n`);
    }
  }

  const s = audit.summary;
  console.log(`  ${slug}: ${s.studies} studies, ${s.errors} error(s), ${s.warnings} warning(s)`);
  for (const [code, n] of Object.entries(s.by_code)) console.log(`      ${String(n).padStart(2)} × ${code}`);
}
const candidates = (optionValue(ARGV, '--candidates') ?? '').split(',').map((s) => s.trim()).filter(Boolean);
if (candidates.length) {
  if (!external) fail('--candidates needs external verification');
  const rows = [];
  for (const pmid of candidates) {
    if (!/^\d{1,9}$/.test(pmid)) fail(`Invalid PMID in --candidates: ${pmid}`);
    const pm = await pubmed.summary(pmid);
    const ep = await epmc.core(pmid);
    rows.push({
      pmid,
      pubmed: pm.ok && pm.found ? { title: pm.title, firstAuthor: pm.firstAuthor, authors: pm.authors.slice(0, 8), journal: pm.journal, years: pm.years, doi: pm.doi, pubtypes: pm.pubtypes, retracted: pm.retracted, url: pm.url } : { status: pm.ok ? 'not-found' : 'error', error: pm.error ?? null },
      europepmc: ep.ok && ep.found ? { title: ep.title, authorString: ep.authorString, journal: ep.journal, year: ep.year, doi: ep.doi, pmcid: ep.pmcid, pubTypes: ep.pubTypes, meshHeadings: ep.meshHeadings, abstract: ep.abstract, retracted: ep.retracted, isOpenAccess: ep.isOpenAccess, url: ep.url } : { status: ep.ok ? 'not-found' : 'error', error: ep.error ?? null },
    });
  }
  writeFile('candidates.json', `${JSON.stringify({ tool: 'audit-citations', tool_version: TOOL_VERSION, note: 'Replacement candidates: metadata and abstract only. Their relevance is a human review question; nothing is linked to any dossier.', candidates: rows }, null, 2)}\n`);
  console.log(`  candidates: ${rows.map((r) => r.pmid).join(', ')} -> candidates.json`);
}
if (http) console.error(`  HTTP: ${http.stats.network} requests, ${http.stats.cacheHits} cache hits, ${http.stats.retries} retries, ${http.stats.errors} errors`);
console.log(`\n  Output: ${path.relative(process.cwd(), outDir) || '.'}  (audit.json, worksheet.md${ARGV.includes('--init-claims') ? ', claims.yaml' : ''})\n  Nothing was approved; relevance, accuracy, limitations and approval stay "unreviewed" until a person reviews them.\n`);
process.exit(errors > 0 && !ARGV.includes('--report-only') ? 1 : 0);
