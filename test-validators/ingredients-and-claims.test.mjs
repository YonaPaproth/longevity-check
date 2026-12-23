import assert from 'node:assert/strict';
import test from 'node:test';
import { dossier, run, tmpRoot, write } from './helpers.mjs';

const ING = 'scripts/validate-ingredients.mjs';
const AUDIT = 'scripts/audit-health-claims.mjs';

function fixture() {
  const root = tmpRoot();
  write(root, 'src/content/ingredients/a.mdx', dossier());
  write(root, 'src/content/en/ingredients/a.mdx', dossier());
  return root;
}

test('ingredients: valid DE and EN dossiers pass from a neutral working directory', () => {
  const r = run(ING, fixture());
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Checked 1 German and 1 English/);
});

test('ingredients: a German dossier without title fails', () => {
  const root = fixture();
  write(root, 'src/content/ingredients/a.mdx', dossier({ title: null }));
  const r = run(ING, root);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /a\.mdx: missing title/);
});

test('ingredients: an English dossier without title fails (EN is validated too)', () => {
  const root = fixture();
  write(root, 'src/content/en/ingredients/a.mdx', dossier({ title: null }));
  const r = run(ING, root);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /en\/a\.mdx: missing title/);
});

test('ingredients: a missing English counterpart is reported as a warning, not hidden', () => {
  const root = fixture();
  write(root, 'src/content/ingredients/b.mdx', dossier({ slug: 'b' }));
  const r = run(ING, root);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /'b' has a German dossier but no English dossier/);
});

test('ingredients: a missing content directory fails instead of passing on nothing', () => {
  const r = run(ING, tmpRoot());
  assert.equal(r.code, 1, r.out);
});

const RISKY = 'Dieses Präparat heilt Krebs und ist ein Wundermittel.\n';

function claimsFixture(text = RISKY) {
  const root = tmpRoot();
  write(root, 'src/content/ingredients/a.mdx', `${dossier()}\n${text}`);
  return root;
}

test('claims: a risky claim blocks without a baseline', () => {
  const r = run(AUDIT, claimsFixture());
  assert.equal(r.code, 2, r.out);
});

test('claims: baseline accepts known findings but blocks new high findings', () => {
  const root = claimsFixture();
  const b = ['--baseline', 'data/validation/health-claims-baseline.json'];
  assert.equal(run(AUDIT, root, [...b, '--update-baseline']).code, 0);
  const known = run(AUDIT, root, b);
  assert.equal(known.code, 0, known.out);
  assert.match(known.out, /new: 0/);

  write(root, 'src/content/ingredients/a.mdx', `${dossier()}\n${RISKY}Dieses Mittel heilt Diabetes garantiert.\n`);
  const regression = run(AUDIT, root, b);
  assert.equal(regression.code, 2, regression.out);
});

test('claims: --report-only never fails on findings but still reports them', () => {
  const root = claimsFixture();
  const r = run(AUDIT, root, ['--report-only']);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Findings: [1-9]/);
});

test('claims: a missing baseline file is an error, not a pass', () => {
  const r = run(AUDIT, claimsFixture(), ['--baseline', 'data/validation/none.json', '--report-only']);
  assert.equal(r.code, 3, r.out);
});

test('claims policy: a NEW medium finding is reported but does not block (only new high findings block)', () => {
  const root = claimsFixture();
  const b = ['--baseline', 'data/validation/health-claims-baseline.json'];
  assert.equal(run(AUDIT, root, [...b, '--update-baseline']).code, 0);
  write(root, 'src/content/ingredients/a.mdx', `${dossier()}\n${RISKY}Das Mittel ist perfekt.\n`);
  const r = run(AUDIT, root, b);
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /new: 1 \(high: 0\)/);
  assert.match(r.out, /only NEW high-severity findings fail/);
});

test('claims language: rules are German; English files are scanned but English-only wording is NOT detected (known gap)', () => {
  const root = fixture();
  write(root, 'src/content/en/ingredients/a.mdx', `${dossier()}\nThis supplement cures cancer and is a miracle treatment.\n`);
  const r = run(AUDIT, root, ['--report-only']);
  assert.equal(r.code, 0, r.out);
  // Pins the current limitation. When English rules are added (separate issue) this test must be updated on purpose.
  assert.match(r.out, /Findings: 0/);
  assert.match(r.out, /English-only wording is NOT detected/);
});

test('claims language: English text is only caught through terms it shares with German', () => {
  const root = fixture();
  write(root, 'src/content/en/ingredients/a.mdx', `${dossier()}\nResearch on depression and diabetes.\n`);
  const r = run(AUDIT, root, ['--report-only']);
  assert.match(r.out, /Findings: [1-9]/);
  assert.match(r.out, /src\/content\/en\/ingredients\/a\.mdx/);
});
