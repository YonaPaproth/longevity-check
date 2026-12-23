# Wikidata reconciliation (review queue)

This directory holds the output of `pnpm reconcile:wikidata`, a **read-only, deterministic review queue** that compares every ingredient dossier with Wikidata, PubChem, ChEBI and GBIF.

> **Status: nothing here is approved or published.** A row, even an `exact` one, is a *proposal for human review*. The only authoritative identities are the reviewed registry in `src/lib/external-ids.ts` and the `external_ids` blocks it admits (see `data/sources/schema.md`). The pipeline never edits dossiers, the knowledge graph, the registry, or Wikidata.

| File | Purpose |
|---|---|
| `wikidata-review-report.json` | Full report: one row per dossier with candidate, independent identifiers, source URLs, rationale, flags, alternates and review status. |
| `wikidata-review-report.csv` | Same rows as a flat sheet for reviewers (formula-safe). |
| `exceptions.json` | Explicit exceptions for *duplicate candidate QIDs* (initially empty). |

The snapshot is a point-in-time result. It is regenerated deterministically from the dossiers and the cached API responses; it is **not** a source of truth and a stale snapshot has no effect on the build or on any validator.

## What the pipeline does

For each dossier in `data/sources/ingredients/*.yaml` it derives identifiers from the **title** (aliases only corroborate or contradict, never create a match), in this order:

1. **Registry identifiers (deterministic).**
   - Compounds: PubChem name -> CID -> InChIKey (stereo layer included), ChEBI exact-name search -> InChIKey.
   - Taxa: GBIF strict species match -> accepted species key.
2. **Wikidata items carrying exactly that identifier statement** (`P235` InChIKey, `P662` PubChem CID, `P846` GBIF key). Charge/hydration variants ("creatine zwitterion", anions, cations, hydrates) are separated from the base entity.
3. **Label search (fallback only).** Used when no identifier route exists. It can produce at most `ambiguous`.

No model is used in any decision. An optional `--advisory <file>` accepts suggested QIDs from a person or a model; they are checked with the same identifier test, recorded with origin `advisory`, listed as alternates, and can never produce `exact` or `verified`.

## Classes

| `match_class` | Meaning |
|---|---|
| `exact` | A title-derived registry identifier agrees with exactly one eligible, non-variant Wikidata item, and no disqualifying flag applies. Still requires human review. |
| `ambiguous` | There is at least one candidate or alternate, but identifiers are missing or conflicting, or the dossier scope is not a single well-defined entity. |
| `unmatched` | No candidate from any source. |

`review_status` is `verified` **only** for the three entries in the reviewed registry (preserved exactly as reviewed), `pending-review` for rows with a candidate or alternates, and `no-candidate` otherwise. `data_status` is `incomplete` when a source could not be queried (network error, rate limit after retries, offline cache miss); such rows are never reported as plain "unmatched" and the CLI exits with 1 unless `--allow-incomplete` is given.

### Disqualifying flags (a row with any of these is never `exact`)

`multi-entity`, `title-names-specific-form`, `title-names-extract`, `strain-specific`, `genus-level`, `multiple-species`, `species-from-aliases-only`, `stereo-unspecified`, `stereo-mismatch`, `stereo-expectation-conflict`, `alias-conflict`, `title-terms-disagree`, `registry-conflict`, `chebi-disagrees`, `label-implausible`, `duplicate-candidate`, `no-independent-registry-confirmation`, `no-wikidata-item-with-identifier`, `only-variant-items`, `multiple-wikidata-items`, `resolved-compound-is-salt-or-mixture`, `source-error`.

### Advisory flags (shown to the reviewer, not disqualifying)

`salt-forms-in-scope` (salts/hydrates/vitamers named in the dossier; the mapping covers the parent identity only, each form is listed in `forms_in_scope` with whether it is a distinct compound), `extract-or-trade-name-in-aliases`, `label-differs-from-dossier-wording` (the proposed item's label is plausible but not literally a dossier name, e.g. element versus molecule), `stereo-implicit-in-registry`, `charged-species-resolved`, `synonym-resolved`, `chebi-name-search-differs`, `advisory-candidate-present`, `duplicate-candidate-excepted`.

### Priorities encoded in the rules

- **Exact chemical identity and stereochemistry:** the full InChIKey, including the stereo layer, is compared. A dossier that names no stereoisomer but resolves to a record with undefined stereocentres is `ambiguous` and the other stereoisomers are listed.
- **Salt forms:** forms are never inherited by the parent mapping; a title that names a specific form is `ambiguous`.
- **Botanical species and extracts:** only a GBIF *species* hit counts; genus-level titles, several species, strains and species found only in aliases are `ambiguous`; extracts and trade names are recorded.
- **Same QID for several dossiers** is `ambiguous` unless `exceptions.json` lists exactly those slugs with a reason.

## Running it

```bash
pnpm reconcile:wikidata                              # all dossiers, report in reports/wikidata-reconciliation/ (git-ignored)
pnpm reconcile:wikidata -- --out data/reconciliation # write the committed snapshot location
pnpm reconcile:wikidata -- --slugs magnesium,rhodiola
pnpm reconcile:wikidata -- --offline                 # cache only; a miss becomes an `incomplete` row
pnpm reconcile:wikidata -- --refresh                 # ignore the cache
```

- **Cache:** every answer (including "not found") is stored in `.cache/reconcile/` (git-ignored), so a repeated run makes no API calls.
- **Politeness:** descriptive `User-Agent`, at most 4 requests in flight (default 3), a minimum interval per host (PubChem 250 ms), exponential backoff honouring `Retry-After`, and a retry cap of 3. Wikidata calls send `maxlag=5`.
- **Determinism:** rows are sorted, there are no timestamps, and the report carries `inputs_digest` and `responses_digest`. The same dossiers and the same cache produce byte-identical files.
- **Writes:** only the report directory and the cache. Source dossiers, the knowledge graph, the registry and the validation baselines are never touched.

## From a row to a reviewed mapping

1. A reviewer checks the row (candidate, identifiers, rationale, alternates, forms in scope) against the cited source URLs, with a Wikidata permalink revision.
2. Approval is a **separate pull request** that adds the entry to the reviewed registry in `src/lib/external-ids.ts` together with `external_ids` in the dossier source, following `data/sources/schema.md` (pinned revision, independent corroboration, regeneration limited to the identity field).
3. This pipeline then reports that slug as `verified`.

The pipeline itself never writes step 2.

## Limitations

- Title parsing and scope rules are heuristic. German titles can collide with unrelated compounds in PubChem; the label-plausibility and alias checks catch many such cases, but a human must still verify every row.
- Wikidata, PubChem, ChEBI and GBIF contain errors and duplicates. Agreement between registries is evidence, not proof.
- GBIF does not cover every organism (for example some bacteria); such rows can only be `ambiguous`.
- ChEBI name search is a soft corroboration; disagreement is shown, not decisive.
- Mixtures, classes of compounds and polymers cannot be identified automatically; they are reported as found, and the multi-entity and scope flags only catch the patterns listed above.
- This tool makes no scientific, medical or legal statement about an ingredient.
