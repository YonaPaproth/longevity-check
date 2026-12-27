// Human-reviewed exceptions for the health-claims audit: accurate sentences that are neither claims nor negations,
// for example a trial population ("Diabetes plus Risikofaktoren") or a referral to a doctor.
//
// An exception covers ONE exact sentence, for one rule and one flagged word in one file. Editing the sentence voids it.
// It applies only with a named approver and a date. Tools and agents may propose entries (approvedBy: null) but must
// never fill in the approval. An unapproved entry changes nothing: the finding stays.

import fs from 'node:fs';

export const EXCEPTIONS_FILE = 'data/validation/claim-exceptions.json';
const REQUIRED = ['file', 'rule', 'match', 'sentence', 'reason'];

/** Whitespace, list and front matter syntax are not part of the sentence. Wording and punctuation are. */
export function normalizeSentence(text) {
  return text
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^(?:[-*] )?(?:[a-z_]+: ?(?=["']))?["']?/, '')
    .replace(/["']$/, '')
    .trim();
}

const keyOf = (e) => [e.file, e.rule, e.match.toLowerCase(), normalizeSentence(e.sentence)].join('\u0000');

/** Reads and validates the list. A missing file means no exceptions; a malformed one throws. */
export function loadExceptions(filePath) {
  if (!fs.existsSync(filePath)) return { approved: new Map(), pending: new Map() };
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!Array.isArray(data.exceptions)) throw new Error('"exceptions" must be an array');
  const approved = new Map();
  const pending = new Map();
  data.exceptions.forEach((e, i) => {
    for (const field of REQUIRED) {
      if (typeof e?.[field] !== 'string' || !e[field].trim()) throw new Error(`exception ${i}: "${field}" is missing`);
    }
    const hasName = typeof e.approvedBy === 'string' && e.approvedBy.trim() !== '';
    const hasDate = typeof e.approvedAt === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.approvedAt);
    if (!hasName && e.approvedBy != null) throw new Error(`exception ${i}: "approvedBy" must be a name or null`);
    if (hasName !== hasDate) throw new Error(`exception ${i}: approval needs both "approvedBy" and "approvedAt" (YYYY-MM-DD)`);
    const key = keyOf(e);
    if (approved.has(key) || pending.has(key)) throw new Error(`exception ${i}: duplicate entry`);
    (hasName ? approved : pending).set(key, e);
  });
  return { approved, pending };
}

export function exceptionKey(finding) {
  return keyOf(finding);
}
