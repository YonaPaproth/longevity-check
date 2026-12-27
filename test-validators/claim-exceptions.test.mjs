import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const AUDIT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'scripts', 'audit-health-claims.mjs');
const FILE = 'src/content/ingredients/a.mdx';
const SENTENCE = 'Bei erhöhten Werten gehört die Behandlung in ärztliche Hand.';
const ENTRY = {
  file: FILE, rule: 'disease-treatment', match: 'Behandlung', sentence: SENTENCE,
  reason: 'Referral to a doctor.', approvedBy: 'Test Person', approvedAt: '2026-12-27',
};

function audit(body, exceptions, file = FILE) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claim-exceptions-'));
  try {
    for (const [p, text] of [[file, body], ['data/validation/claim-exceptions.json', JSON.stringify({ exceptions })]]) {
      fs.mkdirSync(path.dirname(path.join(root, p)), { recursive: true });
      fs.writeFileSync(path.join(root, p), text);
    }
    const r = spawnSync('node', [AUDIT, '--root', root, '--json', '--report-only'], { encoding: 'utf8' });
    return { status: r.status, stderr: r.stderr, out: r.status === 0 ? JSON.parse(r.stdout) : null };
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
const words = (r) => r.out.findings.map((f) => f.match);

test('claims exceptions: an approved exact sentence is exempt and listed', () => {
  const r = audit(`Text davor. ${SENTENCE} Text danach.\n`, [ENTRY]);
  assert.deepEqual(words(r), []);
  assert.equal(r.out.excepted[0].approvedBy, 'Test Person');
});

test('claims exceptions: front matter fields match on the sentence alone', () => {
  assert.deepEqual(words(audit(`    finding: "${SENTENCE}"\n`, [ENTRY])), []);
});

test('claims exceptions: the sentence reported by --json can be copied into the list', () => {
  const body = `  finding: "RCT, n=10. ${SENTENCE}"\n`;
  const { file, rule, match, sentence } = audit(body, []).out.findings[0];
  assert.deepEqual(words(audit(body, [{ ...ENTRY, file, rule, match, sentence }])), []);
});

test('claims exceptions: an unapproved proposal changes nothing', () => {
  const r = audit(SENTENCE, [{ ...ENTRY, approvedBy: null, approvedAt: null }]);
  assert.deepEqual(words(r), ['Behandlung']);
  assert.equal(r.out.pendingExceptions, 1);
});

for (const [name, body, entry, file] of [
  ['edited sentence', 'Bei erhöhten Werten gehört die Behandlung in deine Hand.', ENTRY],
  ['longer sentence around the approved text', `Super: ${SENTENCE}`, ENTRY],
  ['other file', SENTENCE, ENTRY, 'src/content/ingredients/b.mdx'],
  ['other rule', SENTENCE, { ...ENTRY, rule: 'unapproved-effect' }],
  ['other word', SENTENCE, { ...ENTRY, match: 'Therapie' }],
]) {
  test(`claims exceptions: still flagged - ${name}`, () => assert.deepEqual(words(audit(body, [entry], file)), ['Behandlung']));
}

test('claims exceptions: other sentences on the same line stay flagged', () => {
  assert.deepEqual(words(audit(`${SENTENCE} Es heilt Arthrose.`, [ENTRY])).sort(), ['Arthrose', 'heilt']);
});

test('claims exceptions: an approved sentence that no longer exists is reported', () => {
  assert.equal(audit('Neutraler Text.', [ENTRY]).out.unusedExceptions.length, 1);
});

for (const [name, entry] of [
  ['approver without a date', { ...ENTRY, approvedAt: null }],
  ['date without an approver', { ...ENTRY, approvedBy: null }],
  ['empty approver', { ...ENTRY, approvedBy: ' ' }],
  ['missing reason', { ...ENTRY, reason: '' }],
]) {
  test(`claims exceptions: malformed list is an error - ${name}`, () => assert.equal(audit(SENTENCE, [entry]).status, 3));
}
