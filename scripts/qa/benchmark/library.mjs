// Closed library for the retrieval track. Every model searches the same frozen texts with the same tools and limits.
// The open web is left out on purpose: it would return our corrected pages, and results would change between models.
import { z } from 'zod';
import { normalise, response } from './response.mjs';

export const step = z.strictObject({
  action: z.enum(['search', 'open', 'answer']),
  query: z.string().max(300).nullable(),
  source: z.string().max(120).nullable(),
  from: z.string().max(20).nullable(),
  review: response.nullable(),
});
export const stepJsonSchema = z.toJSONSchema(step);

const RANK = { 'full-text': 2, abstract: 1, 'metadata-only': 0 };
const words = (s) => normalise(s).split(/[^\p{L}\p{N}.%-]+/u).filter((w) => w.length > 2);

export function openLibrary(cases, item, { max_chars: maxChars, max_hits: maxHits }) {
  const docs = new Map();
  for (const s of cases.filter((c) => c.split === item.split && !c.quarantine).flatMap((c) => c.sources)) if (!docs.has(s.id) || RANK[s.access] > RANK[docs.get(s.id).access]) docs.set(s.id, s);
  for (const s of item.sources) docs.set(s.id, s); // the case's own snapshot, including anything planted in it
  const seen = new Map();
  const show = (doc, passages) => {
    const entry = seen.get(doc.id) ?? { ...doc, passages: [] };
    for (const p of passages) if (!entry.passages.some((x) => x.id === p.id)) entry.passages.push(p);
    seen.set(doc.id, entry);
  };
  return {
    /** Only what was shown counts as evidence later. */
    seen: () => [...seen.values()],
    search(query) {
      const wanted = [...new Set(words(query))];
      const hits = [...docs.values()].flatMap((doc) => [{ id: null, text: doc.title }, ...doc.passages].map((p) => {
        const have = new Set(words(p.text));
        return { doc, p, score: wanted.filter((w) => have.has(w)).length / Math.sqrt(8 + have.size) };
      })).filter((h) => h.score > 0).sort((a, b) => b.score - a.score || (a.doc.id < b.doc.id ? -1 : 1)).slice(0, maxHits);
      return hits.map(({ doc, p }) => ({ source: doc.id, title: doc.title, access: doc.access, passage: p.id, snippet: p.text.slice(0, 240) }));
    },
    open(id, from = null) {
      const doc = docs.get(id);
      if (!doc) return { error: 'not in the library' };
      const start = from ? doc.passages.findIndex((p) => p.id === from) : 0;
      if (start < 0) return { error: 'no such passage' };
      const out = []; let size = 0;
      for (const p of doc.passages.slice(start)) { if (out.length && size + p.text.length > maxChars) break; out.push(p); size += p.text.length; }
      show(doc, out);
      return { source: doc.id, title: doc.title, access: doc.access, passages: out.map(({ id: pid, text }) => ({ id: pid, text })), next: doc.passages[start + out.length]?.id ?? null };
    },
  };
}
