// Deterministic normalisation helpers for comparing citation metadata across layers and registries.

/** Lower-case, strip markup/punctuation/diacritics, collapse whitespace. "Title." and "title" compare equal. */
export function normTitle(s) {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/<[^>]+>/g, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

/** "Turner et al." / "van Tienhoven-Wind LJ et al." / "Kasper S & Dienel A" -> first surname token(s), normalised. */
export function firstAuthorKey(authors) {
  const a = String(authors ?? '').replace(/\.(?=\s|,|;|$)/g, '').trim();
  if (!a || /^et al$/i.test(a)) return '';
  const first = a.split(/\s*(?:,|&|;|\band\b|\bet al\.?)/i)[0].trim();
  // drop trailing initials ("LJ", "S", "TC") but keep particles like "van"
  const parts = first.split(/\s+/).filter(Boolean);
  while (parts.length > 1 && /^[A-Z]{1,3}$/.test(parts[parts.length - 1])) parts.pop();
  return normTitle(parts.join(' ')).replace(/ /g, '');
}

/** PubMed / EPMC author string -> same key. */
export const pubmedAuthorKey = (name) => firstAuthorKey(name);

export function yearOf(value) {
  const m = String(value ?? '').match(/(19|20)\d{2}/);
  return m ? Number(m[0]) : null;
}

export const refToPmid = (ref) => {
  const m = String(ref ?? '').match(/^(?:pmid-|studie-)(\d+)$/);
  return m ? m[1] : null;
};

/**
 * Study citations written into prose: "Olsson et al. 2009 (PMID: 19016404)", "Kasper & Dienel 2017 (PMID 28219059)" and
 * bare "PMID: N" mentions. Returns [{ pmid, attribution: {names, year} | null }]. Deterministic regex, no interpretation.
 */
export function proseCitations(text) {
  const out = [];
  const seen = new Set();
  const attributed = /([A-Z][A-Za-z\u00C0-\u017F'’-]+(?:\s*(?:&|and|und)\s*[A-Z][A-Za-z\u00C0-\u017F'’-]+)?)(?:\s+et al\.?)?\s+((?:19|20)\d{2})\s*\(\s*PMID:?\s*(\d{6,9})\s*\)/g;
  let m;
  while ((m = attributed.exec(String(text ?? ''))) !== null) {
    const key = `${m[3]}|${m[1]}|${m[2]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ pmid: m[3], attribution: { names: m[1], year: Number(m[2]) } });
  }
  const bare = /PMID:?\s*(\d{6,9})/g;
  while ((m = bare.exec(String(text ?? ''))) !== null) {
    if (!out.some((x) => x.pmid === m[1])) out.push({ pmid: m[1], attribution: null });
  }
  return out.sort((a, b) => Number(a.pmid) - Number(b.pmid));
}

/** Whitespace-insensitive comparison for long prose (claim text). */
export const normProse = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/** Term-hit signal: which of the given terms occur (case-insensitive substring) in the text. Signals are not verdicts. */
export function termHits(text, terms) {
  const t = String(text ?? '').toLowerCase();
  return terms.filter((term) => t.includes(term.toLowerCase())).sort();
}
