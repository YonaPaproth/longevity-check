// Pure helpers for the generated-output drift check (kept separate so they can be unit-tested).
import crypto from 'node:crypto';

// Generated files carry the date of the generator run. That is intentional metadata, not drift.
const DATE_KEY = /^\s*"?(updatedAt|lastUpdated|generated|generatedAt)"?\s*:/;

export function sha1(text) {
  return crypto.createHash('sha1').update(text).digest('hex').slice(0, 16);
}

/** Changed (+/-) lines of a `git diff -U0` text without diff headers and without date-stamp lines. */
export function significantDiffLines(diffText) {
  return diffText
    .split('\n')
    .filter((l) => (l.startsWith('+') || l.startsWith('-')) && !l.startsWith('+++') && !l.startsWith('---'))
    .filter((l) => !DATE_KEY.test(l.slice(1)));
}

/** Content of a newly generated file without date-stamp lines. */
export function significantContent(text) {
  return text.split('\n').filter((l) => !DATE_KEY.test(l)).join('\n');
}

export function modifiedEntry(file, diffText) {
  const lines = significantDiffLines(diffText);
  if (lines.length === 0) return null; // date stamps only
  return { fingerprint: `modified|${file}|${sha1(lines.join('\n'))}`, kind: 'modified', file, changedLines: lines.length };
}

export function newEntry(file, content) {
  return { fingerprint: `new|${file}|${sha1(significantContent(content))}`, kind: 'new', file, changedLines: 0 };
}
