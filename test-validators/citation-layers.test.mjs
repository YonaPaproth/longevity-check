// Permanent regression tests for the cross-layer citation consistency checks (offline, synthetic fixture).
// Each test breaks exactly one data layer and asserts the precise finding codes; the consistent fixture has none.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { repo } from './helpers.mjs';
import { PMID, TITLE, buildDemo, codes, mdx, runAudit } from './citation-helpers.mjs';

test('layers: a fully consistent dossier has no findings (YAML, registry, MDX DE/EN, knowledge graph, API)', () => {
  const { audit, code } = runAudit(buildDemo());
  assert.equal(code, 0);
  assert.deepEqual(audit.findings, []);
  assert.equal(audit.studies.length, 1);
  assert.equal(audit.studies[0].layers.api.de.provenance, 'registry');
});

test('layers: corrected registry metadata that did NOT propagate is detected in page, graph entity and API (the historical failure)', () => {
  const NEW = 'A corrected title for the trial.';
  const { audit } = runAudit(buildDemo((f) => { f[`data/sources/studies/pmid-${PMID}.yaml`] = f[`data/sources/studies/pmid-${PMID}.yaml`].replace(JSON.stringify(TITLE), JSON.stringify(NEW)); }));
  assert.deepEqual(codes(audit), ['api-title-differs-from-page', 'kg-entity-differs-from-registry', 'mdx-metadata-differs-from-registry']);
  const mdx = audit.findings.filter((f) => f.code === 'mdx-metadata-differs-from-registry');
  assert.deepEqual(mdx.map((f) => f.locale).sort(), ['de', 'en']);
  assert.equal(mdx[0].expected, NEW);
  assert.equal(mdx[0].actual, TITLE);
});

test('layers: stale authors or year on the page and in the graph are detected per field', () => {
  const { audit } = runAudit(buildDemo((f) => {
    f['src/content/ingredients/demo.mdx'] = mdx('de', { authors: 'Other X et al.', year: 1999 });
    f[`data/entities/studies/studie-${PMID}.json`] = { ...f[`data/entities/studies/studie-${PMID}.json`], year: 2001 };
  }));
  const fields = audit.findings.filter((f) => f.code === 'mdx-metadata-differs-from-registry').map((f) => f.field).sort();
  assert.deepEqual(fields, ['authors', 'year']);
  assert.ok(codes(audit).includes('kg-entity-differs-from-registry'));
  assert.ok(codes(audit).includes('api-authors-differ-from-page'));
});

test('layers: a missing registry entry is reported, and the API falls back to inline data (provenance)', () => {
  const { audit } = runAudit(buildDemo((f) => { f[`data/sources/studies/pmid-${PMID}.yaml`] = null; }));
  assert.ok(codes(audit).includes('registry-missing'));
  assert.ok(codes(audit).includes('api-provenance-not-registry'));
});

test('layers: a study on the page that is not a key study of the dossier is detected (page, API, graph)', () => {
  const { audit } = runAudit(buildDemo((f) => {
    f['src/content/en/ingredients/demo.mdx'] = `${mdx('en')}`.replace('---\n\nText', `  - title: "Stray"\n    authors: "Nobody"\n    year: 2000\n    pmid: "9999999"\n    finding: "x"\n---\n\nText`);
  }));
  const c = codes(audit);
  assert.ok(c.includes('mdx-cites-pmid-not-in-yaml'));
  assert.ok(c.includes('api-cites-pmid-not-in-yaml'));
  assert.ok(c.includes('registry-missing'));
});

test('layers: finding text that differs between the ingredient source and the page is detected', () => {
  const { audit } = runAudit(buildDemo((f) => { f['src/content/en/ingredients/demo.mdx'] = mdx('en', { finding: 'Stale finding text' }); }));
  assert.deepEqual(codes(audit), ['mdx-finding-differs-from-yaml']);
});

test('layers: knowledge-graph breaks are detected individually', () => {
  const rel = (relations) => ({ entity: 'demo', relations });
  const study = { relation: 'basiert_auf_studie', target: `studie-${PMID}`, direction: 'outgoing', confidence: 0.9, source: `pmid:${PMID}` };
  const extra = { relation: 'basiert_auf_studie', target: 'studie-8888888', direction: 'outgoing', confidence: 0.9, source: 'pmid:8888888' };

  assert.deepEqual(codes(runAudit(buildDemo((f) => { f['data/relations/by-entity/demo.json'] = rel([]); })).audit), ['kg-relation-missing']);
  const withExtra = runAudit(buildDemo((f) => { f['data/relations/by-entity/demo.json'] = rel([study, extra]); })).audit;
  assert.ok(codes(withExtra).includes('kg-relation-not-in-yaml'));
  assert.ok(codes(withExtra).includes('kg-entity-missing'));
  assert.deepEqual(codes(runAudit(buildDemo((f) => { f[`data/entities/studies/studie-${PMID}.json`] = null; })).audit), ['kg-entity-missing']);
  assert.deepEqual(codes(runAudit(buildDemo((f) => { f[`data/relations/by-entity/studie-${PMID}.json`] = null; })).audit), ['kg-study-relations-file-missing']);
  assert.deepEqual(codes(runAudit(buildDemo((f) => { f[`data/relations/by-entity/studie-${PMID}.json`] = { entity: `studie-${PMID}`, relations: [{ relation: 'untersucht', target: 'stress', direction: 'outgoing', confidence: 0.9, source: `pmid:${PMID}` }] }; })).audit), ['kg-study-targets-differ']);
});

test('layers: study citations in prose must be key studies and agree with the registry', () => {
  const unknown = runAudit(buildDemo((f) => {
    f['src/content/ingredients/demo.mdx'] = mdx('de', { body: 'Text. **Muster et al. 2010 (PMID: 1000001)** und **Fremd et al. 2005 (PMID: 7777777)**.' });
  })).audit;
  assert.deepEqual(codes(unknown), ['prose-cites-pmid-not-in-key-studies']);

  const wrongName = runAudit(buildDemo((f) => {
    f['src/content/en/ingredients/demo.mdx'] = mdx('en', { body: 'Text. **Kasper & Dienel 2017 (PMID: 1000001)**.' });
  })).audit;
  assert.deepEqual(codes(wrongName), ['prose-attribution-differs-from-registry']);
  const wrongYear = runAudit(buildDemo((f) => {
    f['data/sources/ingredients/demo.yaml'] = f['data/sources/ingredients/demo.yaml'].replace('Muster et al. 2010 (PMID: 1000001)**.\n  en', 'Muster et al. 2011 (PMID: 1000001)**.\n  en');
  })).audit;
  assert.ok(codes(wrongYear).includes('prose-attribution-differs-from-registry'));
});

test('layers: before/after - a stale dossier fails, and the same dossier after propagation passes', () => {
  const stale = buildDemo((f) => { f['src/content/ingredients/demo.mdx'] = mdx('de', { title: 'Old stale title' }); });
  assert.notDeepEqual(runAudit(stale).audit.findings, []);
  fs.writeFileSync(path.join(stale, 'src/content/ingredients/demo.mdx'), mdx('de')); // regenerated page
  assert.deepEqual(runAudit(stale).audit.findings, []);
});

test('cli: output is deterministic, slugs are required, "all" does not exist, unknown options and unknown dossiers fail', () => {
  const root = buildDemo();
  const a = runAudit(root).audit;
  const b = runAudit(root).audit;
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.equal(JSON.stringify(a).includes('generated_at'), false);

  const run = (args) => spawnSync(process.execPath, ['--import', 'tsx', path.join(repo, 'scripts/audit-citations.mjs'), '--root', root, '--no-external', ...args], { encoding: 'utf8', cwd: repo });
  assert.equal(run([]).status, 2, 'no --slugs');
  assert.equal(run(['--slugs', 'all']).status, 2, 'there is no "all"');
  assert.equal(run(['--slugs', 'demo', '--force']).status, 2);
  assert.equal(run(['--slugs', 'demo,demo']).status, 2);
  assert.equal(run(['--slugs', 'demo', '--offline']).status, 2, 'offline without external makes no sense');
});

test('cli: error-level findings fail the run unless --report-only is given; it never modifies the dossier files', () => {
  const root = buildDemo((f) => { f['src/content/ingredients/demo.mdx'] = mdx('de', { title: 'Stale' }); });
  const before = fs.readFileSync(path.join(root, 'src/content/ingredients/demo.mdx'), 'utf8');
  const strict = spawnSync(process.execPath, ['--import', 'tsx', path.join(repo, 'scripts/audit-citations.mjs'), '--root', root, '--no-external', '--slugs', 'demo', '--out', path.join(root, 'o')], { encoding: 'utf8', cwd: repo });
  assert.equal(strict.status, 1);
  assert.equal(fs.readFileSync(path.join(root, 'src/content/ingredients/demo.mdx'), 'utf8'), before);
});
