// Link inventory of public full texts: extraction of cited references, link selection and license rules, access
// categories, CSV safety, CLI behavior and invariants of the committed data file. Offline: scripted API responses.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { cleanDoi, extractRefs } from '../scripts/lib/fulltext-links/refs.mjs';
import { permittedLicense, pickLocation } from '../scripts/lib/fulltext-links/sources.mjs';
import { ACCESS_LABEL, COLUMNS, buildRow, csvCell, sortRows, summarize, toCsv } from '../scripts/lib/fulltext-links/links.mjs';
import { fakeFetch, makeHttp } from './reconcile-helpers.mjs';
import { repo, tmpRoot, write } from './helpers.mjs';

const TSX = pathToFileURL(createRequire(import.meta.url).resolve('tsx')).href;
const CLI = path.join(repo, 'scripts/fulltext-links.mjs');

// ── scripted APIs ─────────────────────────────────────────────────────────────────────────────────────────────────
const epmc = (pmid, o = {}) => [`EXT_ID%3A${pmid}%20`, { resultList: { result: o.missing ? [] : [{ id: pmid, pmid, title: o.title ?? 'A trial of demo in volunteers', doi: o.doi ?? '', pmcid: o.pmcid ?? '', isOpenAccess: o.oa ? 'Y' : 'N', license: o.license ?? '', inPMC: o.inPMC ? 'Y' : 'N', abstractText: 'abs', journalInfo: { journal: { title: 'J Demo' } }, pubYear: '2020', fullTextUrlList: { fullTextUrl: o.urls ?? [] } }] } }];
const epmcDoi = (doi, found) => [`DOI%3A%22${encodeURIComponent(doi)}`, { resultList: { result: found ? [{ id: '1', pmid: '1', doi, title: 't' }] : [] } }];
const uwRoute = (doi, o) => [`api.unpaywall.org/v2/${doi}`, o === null ? { status: 404 } : { is_oa: o.oa, oa_status: o.status ?? '', title: 'Demo title', year: 2020, journal_name: 'J', best_oa_location: o.locs?.[0] ?? null, oa_locations: o.locs ?? [] }];
const oaRoute = (doi, o) => [`api.openalex.org/works/doi:${doi}`, o === null ? { status: 404 } : { doi: `https://doi.org/${doi}`, title: 'Demo title', publication_year: 2020, open_access: { is_oa: !!o.locs?.length, oa_status: o.status ?? '' }, locations: o.locs ?? [], best_oa_location: o.locs?.[0] ?? null }];
const uwLoc = (o) => ({ url_for_pdf: o.pdf ?? '', url: o.landing ?? '', license: o.license ?? '', version: o.version ?? '', host_type: o.host ?? '' });
const oaLoc = (o) => ({ is_oa: true, pdf_url: o.pdf ?? '', landing_page_url: o.landing ?? '', license: o.license ?? '', version: o.version ?? '', source: { type: o.host ?? '' } });

async function row(ref, routes) {
  const f = fakeFetch(routes);
  const r = await buildRow({ ...ref, info: ref.info ?? { dossiers: new Set(['demo']) } }, { http: makeHttp(f), email: 'test@example.org' });
  return { r, calls: f.calls.map((c) => c.url) };
}

// ── extraction ────────────────────────────────────────────────────────────────────────────────────────────────────
test('refs: only cited sources are scanned; PMIDs and DOIs are deduplicated, cleaned and mapped to dossiers', () => {
  const root = tmpRoot('ftl-');
  write(root, 'data/sources/studies/pmid-111111.yaml', "---\nid: pmid-111111\npmid: '111111'\n---\n");
  write(root, 'data/sources/ingredients/5-htp.yaml', '---\nid: 5-htp\nbody: Olsson et al. 2009 (PMID: 222222), https://doi.org/10.1000/abc.1). And 10.2903/j.efsa.2026.1?af=r\n---\n');
  write(root, 'src/content/en/ingredients/5-htp.mdx', '---\nkey_studies:\n  - pmid: "111111"\n---\nSee https://pubmed.ncbi.nlm.nih.gov/333333/\n');
  write(root, 'research-cache/5-htp.json', '{"pmid": "999991"}');
  write(root, 'data/entities/studies/studie-999992.json', '{"pmid": "999992"}');
  write(root, 'data/study-index.json', '{"pmid": "999993"}');
  const { pmids, dois } = extractRefs(root);
  assert.deepEqual([...pmids.keys()].sort(), ['111111', '222222', '333333']);
  assert.equal(pmids.get('111111').registry, true);
  assert.deepEqual([...pmids.get('111111').dossiers], ['5-htp']);
  assert.deepEqual([...dois.keys()].sort(), ['10.1000/abc.1', '10.2903/j.efsa.2026.1']);
});

test('refs: DOI cleaning removes queries, fragments, trailing punctuation and file extensions', () => {
  assert.equal(cleanDoi('10.1371/Journal.Pone.1).'), '10.1371/journal.pone.1');
  assert.equal(cleanDoi('10.2903/j.efsa.1?af=r'), '10.2903/j.efsa.1');
  assert.equal(cleanDoi('notadoi'), '');
});

test('license rule: only an explicit open license counts; location ranking prefers PDF, license and version', () => {
  for (const l of ['cc-by', 'CC BY-NC-ND', 'cc0', 'public-domain']) assert.equal(permittedLicense(l), true, l);
  for (const l of ['', 'other-oa', 'implied-oa', undefined]) assert.equal(permittedLicense(l), false, String(l));
  const best = pickLocation([
    { pdf: '', landing: 'https://l', license: 'cc-by', version: 'publishedVersion', host: 'publisher', source: 'u' },
    { pdf: 'https://a.pdf', landing: '', license: '', version: 'submittedVersion', host: 'repository', source: 'u' },
    { pdf: 'https://b.pdf', landing: '', license: 'cc-by', version: 'acceptedVersion', host: 'repository', source: 'u' },
  ]);
  assert.equal(best.pdf, 'https://b.pdf');
  assert.equal(pickLocation([]), null);
});

// ── access categories ─────────────────────────────────────────────────────────────────────────────────────────────
test('xml: an open-access record with a PMCID links the Europe PMC XML (and asks for nothing else)', async () => {
  const { r, calls } = await row({ pmid: '1' }, [epmc('1', { doi: '10.1/x', pmcid: 'PMC9', oa: true, license: 'cc by', inPMC: true })]);
  assert.deepEqual([r.access, r.link_kind, r.license, r.link_source], ['xml', 'xml', 'cc by', 'europepmc']);
  assert.equal(r.link_url, 'https://www.ebi.ac.uk/europepmc/webservices/rest/PMC9/fullTextXML');
  assert.equal(r.pubmed_url, 'https://pubmed.ncbi.nlm.nih.gov/1/');
  assert.equal(r.europepmc_url, 'https://europepmc.org/article/MED/1');
  assert.equal(r.doi_url, 'https://doi.org/10.1/x');
  assert.equal(calls.some((u) => /unpaywall|openalex/.test(u)), false, 'no fallback lookup when the XML is available');
  assert.equal(calls.some((u) => u.endsWith('/fullTextXML')), false, 'the XML itself is never requested or downloaded');
});

test('xml: an open-access record without a stated license is still linked but flagged', async () => {
  const { r } = await row({ pmid: '1' }, [epmc('1', { pmcid: 'PMC9', oa: true, license: '' })]);
  assert.equal(r.access, 'xml');
  assert.match(r.notes, /no explicit license stated/);
});

test('pdf: Unpaywall/OpenAlex locations are linked with license, version and source, and no file is ever requested', async () => {
  const { r, calls } = await row({ pmid: '2' }, [
    epmc('2', { doi: '10.1/oa' }),
    uwRoute('10.1/oa', { oa: true, status: 'hybrid', locs: [uwLoc({ pdf: 'https://pub.example/p.pdf', license: 'cc-by-nc-nd', version: 'publishedVersion', host: 'publisher' })] }),
    oaRoute('10.1/oa', { locs: [oaLoc({ pdf: 'https://repo.example/q.pdf', version: 'acceptedVersion', host: 'repository' })] }),
  ]);
  assert.deepEqual([r.access, r.link_kind, r.link_url, r.license, r.version, r.link_source, r.oa_status], ['pdf', 'pdf', 'https://pub.example/p.pdf', 'cc-by-nc-nd', 'publishedVersion', 'unpaywall', 'hybrid']);
  assert.equal(calls.some((u) => u.includes('pub.example') || u.includes('repo.example')), false, 'a link is recorded, the file is never fetched');
  assert.equal(r.notes, '');
});

test('pdf: a free-to-read copy without an open license is linked and marked; an open landing page without PDF is "html"', async () => {
  const green = await row({ pmid: '3' }, [epmc('3', { doi: '10.1/green' }), uwRoute('10.1/green', { oa: true, status: 'green', locs: [uwLoc({ pdf: 'https://repo.example/a.pdf', version: 'acceptedVersion', host: 'repository' })] }), oaRoute('10.1/green', null)]);
  assert.equal(green.r.access, 'pdf');
  assert.match(green.r.notes, /free to read, no explicit open license/);
  const html = await row({ pmid: '4' }, [epmc('4', { doi: '10.1/html' }), uwRoute('10.1/html', { oa: true, status: 'gold', locs: [uwLoc({ landing: 'https://efsa.example/x', license: 'cc-by-nd', host: 'publisher' })] }), oaRoute('10.1/html', null)]);
  assert.deepEqual([html.r.access, html.r.link_kind, html.r.link_url], ['pdf', 'html', 'https://efsa.example/x']);
});

test('restricted, abstract only and invalid are told apart', async () => {
  const closed = await row({ pmid: '5' }, [epmc('5', { doi: '10.1/closed', inPMC: true }), uwRoute('10.1/closed', { oa: false, status: 'closed' }), oaRoute('10.1/closed', null)]);
  assert.equal(closed.r.access, 'restricted');
  assert.match(closed.r.notes, /PMC copy without an open reuse license/);
  assert.equal(closed.r.link_kind, 'none');
  assert.equal(closed.r.link_url, '');
  const old = await row({ pmid: '6' }, [epmc('6'), [/api\.openalex\.org\/works\/pmid:6/, { status: 404 }]]);
  assert.equal(old.r.access, 'abstract_only');
  const gone = await row({ pmid: '7' }, [epmc('7', { missing: true })]);
  assert.equal(gone.r.access, 'invalid');
  assert.match(gone.r.notes, /check the number/);
});

test('a DOI without a PMID is resolved through Unpaywall/OpenAlex before it is called invalid; a source outage is "unresolved", not "closed"', async () => {
  const known = await row({ doi: '10.2903/j.efsa.1' }, [epmcDoi('10.2903/j.efsa.1', false), uwRoute('10.2903/j.efsa.1', { oa: true, status: 'gold', locs: [uwLoc({ landing: 'https://efsa.example/1', license: 'cc-by-nd' })] }), oaRoute('10.2903/j.efsa.1', null)]);
  assert.deepEqual([known.r.access, known.r.pmid, known.r.link_kind], ['pdf', '', 'html']);
  assert.match(known.r.notes, /not indexed in Europe PMC/);
  const unknown = await row({ doi: '10.9999/none' }, [epmcDoi('10.9999/none', false), uwRoute('10.9999/none', null), oaRoute('10.9999/none', null)]);
  assert.equal(unknown.r.access, 'invalid');
  const down = await row({ pmid: '8' }, [[/europepmc/, { status: 503 }]]);
  assert.equal(down.r.access, 'invalid');
  assert.match(down.r.notes, /rerun/);
});

// ── outputs ───────────────────────────────────────────────────────────────────────────────────────────────────────
test('csv: documented columns, all five category labels, formula cells neutralised, rows ordered by PMID', () => {
  const mk = (pmid, access, extra = {}) => ({ ...Object.fromEntries(COLUMNS.map((c) => [c, ''])), pmid, access, access_label: ACCESS_LABEL[access], link_kind: 'none', ...extra });
  const rows = sortRows([mk('30', 'invalid'), mk('4', 'xml', { title: '=HYPERLINK("x")' }), mk('20', 'pdf'), mk('10', 'restricted'), mk('', 'abstract_only', { doi: '10.1/z' })]);
  assert.deepEqual(rows.map((r) => r.pmid), ['4', '10', '20', '30', '']);
  const csv = toCsv(rows);
  assert.equal(csv.split('\n')[0], COLUMNS.join(','));
  assert.ok(csv.includes(`"'=HYPERLINK(""x"")"`));
  for (const label of Object.values(ACCESS_LABEL)) assert.ok(csv.includes(label));
  assert.equal(csvCell('+1'), "'+1");
  const s = summarize(rows);
  assert.equal(s.references, 5);
  assert.equal(Object.values(s.by_access).reduce((a, b) => a + b, 0), 5);
});

test('cli: strict arguments, email required online, deterministic offline output, read-only for the content', () => {
  const root = tmpRoot('ftl-cli-');
  write(root, 'data/sources/studies/pmid-111111.yaml', "---\nid: pmid-111111\npmid: '111111'\n---\n");
  write(root, 'data/sources/ingredients/x.yaml', '---\nid: x\nbody: DOI 10.1000/abc.1\n---\n');
  const run = (args) => spawnSync(process.execPath, ['--import', TSX, CLI, '--root', root, ...args], { cwd: os.tmpdir(), encoding: 'utf8' });
  assert.equal(run(['--force']).status, 2);
  assert.equal(run(['--out']).status, 2);
  assert.equal(run([]).status, 2, 'no --email');
  assert.match(run([]).stderr, /--email/);
  assert.equal(run(['--email', 'a@b.c', '--limit', '0']).status, 2);

  const before = fs.readFileSync(path.join(root, 'data/sources/ingredients/x.yaml'), 'utf8');
  const out = path.join(root, 'out');
  const args = ['--offline', '--out', out, '--cache-dir', path.join(root, 'cache')];
  assert.equal(run(args).status, 0);
  const first = fs.readFileSync(path.join(out, 'fulltext-links.json'), 'utf8');
  assert.equal(run(args).status, 0);
  assert.equal(fs.readFileSync(path.join(out, 'fulltext-links.json'), 'utf8'), first, 'identical output for identical input');
  const data = JSON.parse(first);
  assert.equal(data.rows.length, 2);
  assert.ok(data.rows.every((r) => r.access === 'invalid' && /rerun/.test(r.notes)), 'offline cache misses are "unresolved", never silently "no full text"');
  assert.equal(fs.readFileSync(path.join(root, 'data/sources/ingredients/x.yaml'), 'utf8'), before);
});

test('cli: --check-coverage reports cited references missing from the link file (and passes when complete)', () => {
  const root = tmpRoot('ftl-cov-');
  write(root, 'data/sources/studies/pmid-111111.yaml', "---\nid: pmid-111111\npmid: '111111'\n---\n");
  write(root, 'data/sources/studies/pmid-222222.yaml', "---\nid: pmid-222222\npmid: '222222'\n---\n");
  const run = () => spawnSync(process.execPath, ['--import', TSX, CLI, '--root', root, '--check-coverage'], { cwd: os.tmpdir(), encoding: 'utf8' });
  assert.equal(run().status, 2, 'no link file yet');
  write(root, 'data/audit/fulltext-links.json', { rows: [{ pmid: '111111', doi: '' }] });
  const gap = run();
  assert.equal(gap.status, 1);
  assert.match(gap.stdout, /missing from the file: 1 PMID\(s\) \(222222\)/);
  write(root, 'data/audit/fulltext-links.json', { rows: [{ pmid: '111111', doi: '' }, { pmid: '222222', doi: '' }, { pmid: '333333', doi: '' }] });
  const ok = run();
  assert.equal(ok.status, 0);
  assert.match(ok.stdout, /no longer cited \(orphans\): 1/);
});

// ── committed data file ───────────────────────────────────────────────────────────────────────────────────────────
const dataFile = path.join(repo, 'data/audit/fulltext-links.json');
test('data file: a well-formed, link-only inventory (no downloads, no private paths, consistent summary and CSV)', { skip: !fs.existsSync(dataFile) }, () => {
  const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));
  const csv = fs.readFileSync(path.join(repo, 'data/audit/fulltext-links.csv'), 'utf8').trimEnd().split('\n');
  assert.equal(data.schema_version, 1);
  assert.equal(csv[0], COLUMNS.join(','));
  assert.equal(data.rows.length, data.summary.references);
  assert.ok(csv.length > data.rows.length, 'CSV has a header and at least one line per row');
  const seen = new Set();
  for (const r of data.rows) {
    assert.deepEqual(Object.keys(r), COLUMNS, `${r.pmid || r.doi}: column set`);
    assert.ok(r.pmid || r.doi, 'every row has a PMID or a DOI');
    const key = r.pmid || r.doi;
    assert.equal(seen.has(key), false, `duplicate row ${key}`);
    seen.add(key);
    assert.ok(Object.hasOwn(ACCESS_LABEL, r.access), `${key}: access`);
    assert.equal(r.access_label, ACCESS_LABEL[r.access]);
    if (r.access === 'xml' || r.access === 'pdf') {
      assert.match(r.link_url, /^https?:\/\//, `${key}: a public link`);
      assert.equal(/^http:\/\/(www\.)?europepmc\.org/.test(r.link_url), false, `${key}: Europe PMC links use https`);
      assert.ok(['xml', 'pdf', 'html'].includes(r.link_kind));
      assert.equal(r.access === 'xml', r.link_kind === 'xml');
    } else {
      assert.equal(r.link_url, '', `${key}: no full-text link for ${r.access}`);
      assert.equal(r.link_kind, 'none');
    }
    for (const col of ['pubmed_url', 'doi_url', 'europepmc_url', 'link_url']) assert.ok(r[col] === '' || /^https?:\/\//.test(r[col]), `${key}: ${col}`);
    assert.equal(/\/Users\/|onedrive|Volltexte/i.test(JSON.stringify(r)), false, 'no local paths');
  }
  for (const k of Object.keys(ACCESS_LABEL)) assert.equal(data.summary.by_access[k], data.rows.filter((r) => r.access === k).length);
});
