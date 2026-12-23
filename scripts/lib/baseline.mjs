// Explicit regression baselines for validators and audits.
//
// A baseline lists the findings that are known and accepted for now. A run fails only for findings that are
// NOT in the baseline. Nothing is suppressed silently: known findings are still counted and reported, and
// baseline entries that no longer occur are reported as resolved (and can be enforced with --strict-baseline).
// Baselines are only written by an explicit --update-baseline run, never by CI.
import fs from 'node:fs';
import path from 'node:path';

export function readBaseline(file) {
  if (!fs.existsSync(file)) {
    throw new Error(`Baseline file not found: ${file} (create it explicitly with --update-baseline)`);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1 || !Array.isArray(data.entries)) {
    throw new Error(`Unsupported baseline format in ${file}`);
  }
  return data;
}

/**
 * Compares current findings with baseline entries as multisets of fingerprints.
 * @param {{fingerprint: string}[]} current
 * @param {{fingerprint: string}[]} baselineEntries
 */
export function compareToBaseline(current, baselineEntries) {
  const base = new Map();
  for (const e of baselineEntries) base.set(e.fingerprint, (base.get(e.fingerprint) ?? 0) + 1);

  const seen = new Map();
  const added = [];
  for (const c of current) {
    const n = (seen.get(c.fingerprint) ?? 0) + 1;
    seen.set(c.fingerprint, n);
    if (n > (base.get(c.fingerprint) ?? 0)) added.push(c);
  }

  const resolved = [];
  const sample = new Map(baselineEntries.map((e) => [e.fingerprint, e]));
  for (const [fp, n] of base) {
    const missing = n - (seen.get(fp) ?? 0);
    for (let i = 0; i < missing; i++) resolved.push(sample.get(fp));
  }

  return { added, resolved, known: current.length - added.length };
}

/** Writes a deterministic baseline file (sorted, no timestamps) so reruns produce no diff noise. */
export function writeBaseline(file, header, entries) {
  const sorted = [...entries].sort((a, b) => a.fingerprint.localeCompare(b.fingerprint));
  const data = { version: 1, ...header, entries: sorted };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(data, null, 2)}\n`);
}
