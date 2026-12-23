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

### Mandatory review

No class, however confident, is an approval. Every row with `review_status: pending-review` has `review_required: true`, and `mandatory_review` lists what the reviewer has to look at:

| Reason | Trigger |
|---|---|
| `stereochemistry` | any `stereo-*` flag: stereoisomer not stated, unspecified, mismatching or contradictory |
| `element-or-molecule-scope` | `element-scope`: the identity is an element or homonuclear molecule |
| `salt-or-form-scope` | salts, hydrates or vitamers named in the dossier, or a title naming a specific form |
| `extract-or-trade-name-scope` | extracts or trade names in the title or aliases |
| `label-differs-from-dossier-wording` | the proposed Wikidata label is plausible but not literally a dossier name |

`verified` rows (the reviewed registry) and rows without any candidate have `review_required: false` and an empty list. `exact` therefore means "identifier-consistent for the dossier's wording", nothing more.

### Disqualifying flags (a row with any of these is never `exact`)

`multi-entity`, `title-names-specific-form`, `title-names-extract`, `strain-specific`, `genus-level`, `multiple-species`, `species-from-aliases-only`, `stereo-unspecified`, `stereo-not-stated`, `stereo-mismatch`, `stereo-expectation-conflict`, `element-scope`, `alias-conflict`, `title-terms-disagree`, `registry-conflict`, `chebi-disagrees`, `label-implausible`, `duplicate-candidate`, `no-independent-registry-confirmation`, `no-wikidata-item-with-identifier`, `only-variant-items`, `multiple-wikidata-items`, `resolved-compound-is-salt-or-mixture`, `source-error`.

### Advisory flags (shown to the reviewer, not disqualifying)

`salt-forms-in-scope` (salts/hydrates/vitamers named in the dossier; the mapping covers the parent identity only, each form is listed in `forms_in_scope` with whether it is a distinct compound), `extract-or-trade-name-in-aliases`, `label-differs-from-dossier-wording` (the proposed item's label is plausible but not literally a dossier name, e.g. element versus molecule), `charged-species-resolved`, `synonym-resolved`, `chebi-name-search-differs`, `advisory-candidate-present`, `duplicate-candidate-excepted`.

### Priorities encoded in the rules

- **Exact chemical identity and stereochemistry:** the full InChIKey, including the stereo layer, is compared. A dossier that does not say which stereoisomer is meant is **never `exact`** if the compound has stereocentres: if the record has undefined stereocentres (`stereo-unspecified`) the other stereoisomers are listed, and if the registry merely returns a single defined default isomer (`stereo-not-stated`) choosing it is left to the reviewer. A stereoisomer stated in the title or an alias (for example `L-`) removes the ambiguity.
- **Element versus molecule:** if the resolved record is a chemical element or a homonuclear molecule (formula such as `Mg`, `Fe`, `I2`), the row is never `exact` (`element-scope`). A dietary dossier usually concerns the nutrient in its compounds, so whether the identity is the element, the molecule or an ion is an explicit decision (it was made for magnesium in the reviewed registry; the same row stays `verified` and is reported with `agreement`, but its derived class is `ambiguous`).
- **Salt forms:** forms are never inherited by the parent mapping; a title that names a specific form is `ambiguous`.
- **Botanical species and extracts:** only a GBIF *species* hit counts; genus-level titles, several species, strains and species found only in aliases are `ambiguous`; extracts and trade names are recorded.
- **Same QID for several dossiers** is `ambiguous` unless `exceptions.json` lists **exactly** the slugs that share that QID with a reason. The slug set must be equal: a broader or a narrower list, a repeated slug, a different QID or an unknown slug never applies (the CLI rejects malformed entries).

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

## Cache refresh policy

- **No expiry.** A cache entry is a faithful copy of the answer at the time it was fetched and is reused forever until you refresh it. There is deliberately no TTL: reproducibility (a cache-only rerun gives byte-identical output) matters more than silent freshness.
- **Local only.** The cache lives in `.cache/reconcile/` (git-ignored). It is not shared, not present in CI, and it disappears with a fresh checkout or a removed worktree.
- **What is cached.** Successful answers and definitive "not found" (HTTP 404). Errors (network failure, 5xx or rate limit after the retry cap) are never cached, so an outage cannot become a cached "no result". If a registry later adds a record, a cached "not found" stays until you refresh.
- **How to refresh.** `pnpm reconcile:wikidata -- --refresh` ignores the cache and overwrites every entry it fetches again (a full run takes a few minutes; limit it with `--slugs`). Deleting `.cache/reconcile/` has the same effect.
- **When to refresh.** Always before preparing an approval PR for a row: the Wikidata revision recorded in the report comes from the cached response, and the revision a reviewer pins must be the one they actually inspected. Also refresh before regenerating the committed snapshot.
- **Offline.** `--offline` never calls an API. A cache miss produces an `incomplete` row, not an empty result.

## Snapshot freshness and limits

- The committed report is a **point-in-time snapshot** of external registries. Wikidata items are edited, merged and sometimes vandalised; PubChem, ChEBI and GBIF change as well. Nothing refreshes it automatically.
- CI has no network and does **not** compare the snapshot with live data. The tests check only that the set of dossiers equals the snapshot's rows and that the report invariants hold (no approvals, review required, exact rows identifier-backed and flag-free). They do **not** detect changed titles or aliases, or changed registry content, so a stale snapshot can look consistent.
- `inputs_digest` (dossier titles, aliases and identities), `responses_digest` (the cached responses used) and `rules_version` identify what a snapshot was computed from.
- To check freshness: `pnpm reconcile:wikidata -- --refresh --out /tmp/check` and compare with the committed files. To update: `pnpm reconcile:wikidata -- --refresh --out data/reconciliation` in a dedicated, reviewed PR.
- Do not approve a mapping from the snapshot alone. Re-verify the row against live sources at review time and pin the current revision.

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
