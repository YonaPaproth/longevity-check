// Content-addressed store for lawfully obtained source texts, so a paper is retrieved once per version instead of once
// per packet. It never downloads anything. Keep the directory private: the texts are not ours to publish.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { z } from 'zod';

export const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex');
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

export const evidenceEntry = z.strictObject({
  source: z.string().regex(/^[a-z]+:\S+$/), // pmid:123, doi:10..., url:https://...
  access: z.enum(['abstract', 'full-text']),
  sha256: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().regex(/^[A-Za-z0-9._-]+$/),
  origin: z.url(),
  license: z.string().min(1),
  retrieved_at: day,
  // Retraction/correction status. Must be rechecked after evidence_status_max_age_days, even if the text is unchanged.
  status: z.enum(['current', 'corrected', 'retracted', 'unknown']),
  status_checked_at: day,
});

export class EvidenceStore {
  constructor(dir, { maxAgeDays, today = new Date().toISOString().slice(0, 10) }) {
    Object.assign(this, { dir, maxAgeDays, today, index: path.join(dir, 'evidence.jsonl') });
  }

  entries() {
    if (!fs.existsSync(this.index)) return [];
    return fs.readFileSync(this.index, 'utf8').split('\n').filter(Boolean).map((l) => evidenceEntry.parse(JSON.parse(l)));
  }

  objectPath(hash) { return path.join(this.dir, 'objects', hash); }

  /** Adds a text or a newer status for it. Identical content is stored once; history is kept. */
  add(file, meta) {
    const content = fs.readFileSync(file);
    const entry = evidenceEntry.parse({ ...meta, name: path.basename(file), sha256: sha256(content) });
    const target = this.objectPath(entry.sha256);
    fs.mkdirSync(path.dirname(target), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(target)) fs.writeFileSync(target, content, { flag: 'wx', mode: 0o600 });
    fs.appendFileSync(this.index, `${JSON.stringify(entry)}\n`, { mode: 0o600 });
    return entry;
  }

  /** Newest entry for a source with a reuse verdict. Only `reuse` may be handed to a reviewer without a new check. */
  find(source) {
    const entry = this.entries().filter((e) => e.source === source).at(-1);
    if (!entry) return { verdict: 'miss' };
    const file = this.objectPath(entry.sha256);
    if (!fs.existsSync(file) || sha256(fs.readFileSync(file)) !== entry.sha256) return { verdict: 'corrupt', entry };
    if (entry.status === 'retracted') return { verdict: 'retracted', entry };
    const age = (Date.parse(this.today) - Date.parse(entry.status_checked_at)) / 86_400_000;
    if (entry.status === 'unknown' || !(age >= 0 && age <= this.maxAgeDays)) return { verdict: 'recheck-status', entry };
    return { verdict: 'reuse', entry, file };
  }
}
