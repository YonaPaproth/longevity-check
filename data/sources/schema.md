# MikroScore Ingredient Source Schema

Single Source of Truth design for ingredient content.  
Schema version: 2.0 — Last updated: 2026-06-28

---

## Overview

Each ingredient is authored once in a YAML file under `data/sources/ingredients/<slug>.yaml`.
The generator (`data/scripts/generate-from-source.ts`) derives four output files from it:

```
data/sources/ingredients/berberine.yaml          ← EDIT THIS
        │
        ├── src/content/ingredients/berberine.mdx          (DE dossier)
        ├── src/content/en/ingredients/berberine.mdx       (EN dossier)
        ├── data/entities/ingredients/berberine.json       (KG entity)
        └── data/relations/by-entity/berberine.json        (KG relations)
```

Generated files carry this marker on line 1 and must not be edited manually:

```
<!-- Generated from data/sources/ingredients/berberine.yaml — do not edit directly -->
```

---

## YAML Top-Level Structure

```
id                    string    kebab-case slug, matches filename
type                  string    always "ingredient"
meta                  object    language-neutral frontmatter facts
efsa_notes            object    per-locale EFSA status text
key_studies           array     up to 5 studies, findings per locale
locales               object    per-locale prose (summary, evidenceSummary, body)
relations             array     KG relations for this ingredient
```

---

## Section: `meta` — Language-Neutral Facts

These fields are identical across locales. They appear in both MDX frontmatter files
and in the KG entity JSON.

| Field                       | Type    | Constraints                                              |
|-----------------------------|---------|----------------------------------------------------------|
| `title.de`                  | string  | Required                                                 |
| `title.en`                  | string  | Required                                                 |
| `external_ids` | object | Optional reviewed identity, see below |
| `aliases`                   | string[] | Trade names, alternate spellings, common search terms   |
| `category`                  | string  | `nad-precursors \| senolytics \| antioxidants \| adaptogens \| metabolic \| other` |
| `evidenceLevel`             | string  | `"1"–"5"`: 1 = Multiple consistent RCTs in humans. Meta-analyses available. Effect is well-replicated. 2 = At least one solid RCT in humans. Effect is plausible but needs more replication. 3 = Observational studies or small RCTs only. Human evidence is preliminary. 4 = Animal or in vitro data only. No convincing human evidence. 5 = No relevant studies, or evidence is limited to testimonials and case reports. |
| `evidence_scope.de`, `evidence_scope.en` | string | Optional limit of the evidence level, shown next to it |
| `evidence_basis`            | string  | Optional class shown instead of the level: `essential-nutrient` = The body needs this nutrient. The class covers only this essential function, not trials of supplements. It does not say whether a supplement helps people with adequate intake. |
| `safety_rating`             | string  | `safe \| likely-safe \| caution \| insufficient-data`   |
| `safety_scope.de`, `safety_scope.en` | string | Optional limit of the safety rating, shown next to it |
| `efsa_health_claims_allowed`| boolean | Whether EFSA has approved any health claims              |
| `typical_dose_mg`           | number  | Single dose in mg as used in key studies; omit if they do not support one |
| `publishedAt`               | string  | ISO date YYYY-MM-DD                                      |
| `updatedAt`                 | string  | ISO date YYYY-MM-DD                                      |

### External identifier contract for issue #6

The optional source field `meta.external_ids` becomes `external_ids` at the
top level of both DE and EN ingredient frontmatter and the raw KG ingredient
entity. Consumers can use `ExternalIds` and `ingredientIdentity.safeParse` from
`src/lib/external-ids.ts` with `{ slug, external_ids }` (use the KG entity ID
as the slug). Preserve the complete object unchanged across locales. Omit the
field when absent or unverified. Never infer it from titles, aliases, product
ingredients or study links. Existing API endpoints are unchanged in #3.

```yaml
meta:
  external_ids:
    wikidata:
      qid: Q238544
      revision: 2584857958
      evidence_url: "https://pubchem.ncbi.nlm.nih.gov/compound/439280"
      reviewed_at: "2026-12-23"
      status: verified
```

All five fields are required together. Use a single canonical QID
(`^Q[1-9][0-9]*$`), positive integer Wikidata revision, independent HTTPS
record, quoted UTC calendar date (YYYY-MM-DD, no future dates) and literal
`verified`. The review date records the identity check only. It does not
update the dossier or indicate clinical approval. Resolve the item at
`https://www.wikidata.org/entity/{qid}` and the reviewed version at
`https://www.wikidata.org/wiki/Special:PermanentLink/{revision}`.

Compare structure including stereochemistry, stoichiometry and hydration,
or accepted species and rank, against the dossier and an independent registry.
Leave ambiguous candidates out. Record the comparison and add the exact
slug/QID/revision/evidence tuple to the review list in `src/lib/external-ids.ts`
for scientific review. A status label alone cannot authorize a mapping.
Recheck on scope or revision changes. Never accept arbitrary `sameAs` URLs,
propagate the mapping to extracts or salts, or import claims, scores or safety
information. Generation and tests are offline.

#### Pilot review, 2026-12-23

| Dossier | Wikidata revision | Independent check and scope |
| --- | --- | --- |
| 5-HTP | [Q238544](https://www.wikidata.org/wiki/Special:PermanentLink/2584857958) | The L-tryptophan pathway in the dossier identifies [5-hydroxy-L-tryptophan](https://www.ebi.ac.uk/chebi/searchId.do?chebiId=CHEBI:17780). [PubChem 439280](https://pubchem.ncbi.nlm.nih.gov/compound/439280) confirms (2S) and InChIKey `LDCYZAJDBXYCGN-VIFPVBQESA-N`. Exclude the D form, racemate and source plant *Griffonia simplicifolia*. |
| Magnesium | [Q660](https://www.wikidata.org/wiki/Special:PermanentLink/2583338720) | The dossier compares salts by elemental Mg dose. [PubChem 5462224](https://pubchem.ncbi.nlm.nih.gov/compound/5462224) matches Mg, InChIKey `FYYHWMGAXLPEAU-UHFFFAOYSA-N`. No salt inherits this identifier. |
| Rhodiola | [Q161665](https://www.wikidata.org/wiki/Special:PermanentLink/2583237444) | [GBIF 2985688](https://www.gbif.org/species/2985688) confirms the accepted species *Rhodiola rosea* L. Exclude other species, the genus and proprietary extract SHR-5. |

Distinct magnesium records checked and **excluded** from the parent mapping:
[Q214769](https://www.wikidata.org/wiki/Special:PermanentLink/2582243674)
is [MgO](https://pubchem.ncbi.nlm.nih.gov/compound/14792),
[Q19597808](https://www.wikidata.org/wiki/Special:PermanentLink/2567187744)
is [bisglycinate](https://pubchem.ncbi.nlm.nih.gov/compound/84645), and
[Q45044](https://www.wikidata.org/wiki/Special:PermanentLink/2555941085)
is [1:1 magnesium hydrogen citrate](https://pubchem.ncbi.nlm.nih.gov/compound/8949).
Generic citrate wording cannot establish that stoichiometry.

For an identity-only change on an existing dossier with known study drift,
run `pnpm exec tsx data/scripts/generate-from-source.ts --external-ids-only 5-htp`
(substitute one slug per invocation). This reads the YAML identity and updates
only its DE, EN and KG fields. Full generation remains the default. Run
`pnpm validate:drift` to check full generation against the existing baseline.
Review discrepancies separately before refreshing studies or relations.

---

## Section: `efsa_notes` — Per-Locale Regulatory Text

```yaml
efsa_notes:
  de: >-
    EFSA hat keine Health Claims für Berberin zugelassen …
  en: >-
    EFSA has approved no health claims for berberine …
```

Maps to MDX frontmatter field `efsa_notes` in each locale.

---

## Section: `key_studies` — Per-Locale Study Findings

Up to 5 studies. Study metadata lives in the **study registry** (`data/sources/studies/pmid-XXXXX.yaml`).
Ingredient YAMLs reference by `ref` and add an ingredient-specific `finding` per locale.

### Ref-based format (standard)

```yaml
key_studies:
  - ref: pmid-19800084
    finding:
      de: >-
        RCT (n=116): Berberin 500 mg 3x täglich senkte HbA1c um 2,0 PP …
      en: >-
        RCT (n=116): Berberine 500 mg three times daily reduced HbA1c by 2.0 PP …
```

The generator resolves `ref` → study metadata from the registry and outputs the same MDX
frontmatter (title, authors, year, pmid, url, finding) as before.

### Study registry file (`data/sources/studies/pmid-XXXXX.yaml`)

```yaml
---
id: pmid-19800084
type: study
pmid: "19800084"
title: "Efficacy of Berberine in Patients with Type 2 Diabetes Mellitus"
authors: "Yin J et al."
year: 2008
url: "https://pubmed.ncbi.nlm.nih.gov/19800084/"
---
```

**Adding a new study:**
1. Check if `data/sources/studies/pmid-XXXXX.yaml` already exists
2. If not, create it with the fields above
3. In the ingredient YAML, add `- ref: pmid-XXXXX` with a `finding:` block
4. Also add a `basiert_auf_studie` relation with `target: studie-XXXXX`

**Note:** KG entity IDs for studies use the `studie-XXXXX` prefix (not `pmid-`).
The registry file ID uses `pmid-XXXXX`. The generator handles the mapping.

### Inline format (for studies without PMID)

Studies without a PMID (e.g. EFSA documents, NIH fact sheets) stay inline:

```yaml
key_studies:
  - pmid: ""
    title: "Molybdenum"
    authors: "Office of Dietary Supplements, NIH"
    year: 2022
    url: "https://ods.od.nih.gov/factsheets/Molybdenum-HealthProfessional/"
    finding:
      de: >-
        Übersicht zu Funktionen, Bedarf und Sicherheit …
      en: >-
        Overview of molybdenum functions, requirements, and safety …
```

Maps to the `key_studies` array in both MDX files. The `finding.de` / `finding.en` is
selected per locale during generation.

---

## Section: `locales` — Per-Locale Prose

```yaml
locales:
  de:
    summary: "..."        # max 200 chars — shown in ingredient cards (Zod-validated)
    evidenceSummary: "..."  # 2-4 sentence evidence header
    body: |               # Full MDX body, 900+ words
      ## Section heading
      …
  en:
    summary: "..."
    evidenceSummary: "..."
    body: |
      …
```

`summary` and `evidenceSummary` map to MDX frontmatter fields.  
`body` becomes the MDX body below the closing `---`.

**MDX escaping:** The generator replaces bare `<` with `&lt;` in all prose output to
satisfy the Astro v6 / MDX JSX parser. Write `<5 %` in the YAML; the output MDX will
have `&lt;5 %`. Do not pre-escape in the source file.

---

## Section: `relations` — Knowledge Graph Relations

All KG relations are authored here and written verbatim to
`data/relations/by-entity/<slug>.json`.

```yaml
relations:
  - relation: wird_eingesetzt_fuer   # see data/schema/relation-types.json
    target: blutzucker               # target entity ID
    direction: outgoing              # outgoing (default) | incoming
    confidence: 0.85                 # 0.0–1.0
    evidence_strength: hoch          # hoch | moderat | niedrig
    source: "pmid:19800084"          # optional citation
    note: "..."                      # max 300 chars; human-readable context
```

Valid `relation` values (from `data/schema/relation-types.json`):
- `wird_eingesetzt_fuer` — ingredient → symptom/use-case
- `wirkt_ueber` — ingredient → mechanism
- `hat_interaktion_mit` — ingredient ↔ ingredient/drug
- `kontraindiziert_bei` — ingredient → formal contraindication
- `abgeraten_bei` — ingredient → condition for which an official body advises against it (name the body in `note`)
- `hat_nebenwirkung` — ingredient → side-effect
- `benoetigt_biomarker_check` — ingredient → biomarker
- `hat_regulatorischen_status` — ingredient → regulatory entity
- `basiert_auf_studie` — ingredient → study entity

---

## Field → Output Mapping

### → KG Entity JSON (`data/entities/ingredients/<slug>.json`)

| YAML path                        | JSON field          |
|----------------------------------|---------------------|
| `id`                             | `id`                |
| `type`                           | `type`              |
| `meta.title.de`                  | `name`              |
| `locales.de.summary`             | `summary`           |
| `meta.aliases`                   | `aliases`           |
| `meta.category`                  | `category`          |
| `meta.evidenceLevel` (as int)    | `evidenceLevel`     |
| `meta.safety_rating`             | `safety`            |
| `meta.efsa_health_claims_allowed`| `efsa_approved`     |
| `meta.typical_dose_mg`           | `typical_dose_mg`   |

### → KG Relations JSON (`data/relations/by-entity/<slug>.json`)

```json
{
  "entity": "<id>",
  "relations": [ /* verbatim copy of the relations array */ ]
}
```

### → MDX Frontmatter (both locales)

| YAML path                        | MDX frontmatter field  | Note              |
|----------------------------------|------------------------|-------------------|
| `meta.title.<locale>`            | `title`                |                   |
| `id`                             | `slug`                 |                   |
| `meta.aliases`                   | `aliases`              |                   |
| `meta.category`                  | `category`             |                   |
| `locales.<locale>.summary`       | `summary`              | max 200 chars     |
| `meta.evidenceLevel`             | `evidenceLevel`        |                   |
| `locales.<locale>.evidenceSummary` | `evidenceSummary`    | MDX-escaped       |
| `meta.efsa_health_claims_allowed`| `efsa_health_claims_allowed` |             |
| `efsa_notes.<locale>`            | `efsa_notes`           | MDX-escaped       |
| `meta.safety_rating`             | `safety_rating`        |                   |
| `meta.typical_dose_mg`           | `typical_dose_mg`      | omitted if absent |
| `meta.publishedAt`               | `publishedAt`          |                   |
| `meta.updatedAt`                 | `updatedAt`            | omitted if absent |
| `key_studies[*]` (locale finding)| `key_studies`          | finding per locale|

### → MDX Body

`locales.<locale>.body` is written verbatim (after MDX escaping) below the closing `---`.

---

## Abbreviated Berberine Example

Full source: `data/sources/ingredients/berberine.yaml`

```yaml
---
id: berberine
type: ingredient

meta:
  title:
    de: Berberin
    en: Berberine
  aliases: [Berberine, Berberinhydrochlorid, Berberine HCl, Natur-Metformin]
  category: metabolic
  evidenceLevel: "2"
  safety_rating: caution
  efsa_health_claims_allowed: false
  typical_dose_mg: 500
  publishedAt: "2026-05-14"
  updatedAt: "2026-06-13"

efsa_notes:
  de: >-
    EFSA hat keine Health Claims für Berberin zugelassen. In der EU ist Berberin
    als Supplement rechtlich uneinheitlich reguliert …
  en: >-
    EFSA has approved no health claims for berberine. Across the EU, berberine
    as a supplement is regulated inconsistently …

key_studies:
  - ref: pmid-19800084
    finding:
      de: >-
        RCT (n=116): Berberin 500 mg 3x täglich senkte HbA1c um 2,0 PP …
      en: >-
        RCT (n=116): Berberine 500 mg three times daily reduced HbA1c by 2.0 PP …
  # up to 4 more studies

locales:
  de:
    summary: >-
      Berberin zeigt in RCTs relevante Blutzucker- und LDL-Effekte bei Typ-2-Diabetikern.
      Erhebliche Wechselwirkungen mit Medikamenten und ungeklärter EU-Status erfordern Vorsicht.
    evidenceSummary: >-
      Mehrere RCTs und eine Meta-Analyse (14 Studien, n=1.068) belegen klinisch relevante
      Senkungen von HbA1c, Nüchternblutzucker und LDL-Cholesterin bei Typ-2-Diabetikern …
    body: |
      ## „Natur-Metformin" — Was steckt hinter dem Vergleich?
      …  # full 1000+ word dossier
  en:
    summary: >-
      Berberine shows clinically relevant blood glucose and LDL effects in RCTs for type 2
      diabetes. Significant drug interactions and unclear EU regulatory status require caution.
    evidenceSummary: >-
      Multiple RCTs and a meta-analysis (14 studies, n=1,068) document clinically relevant
      reductions in HbA1c, fasting blood glucose, and LDL-cholesterol …
    body: |
      ## "Nature's Metformin" — What Is Behind the Claim?
      …  # full 1000+ word dossier

relations:
  - relation: wird_eingesetzt_fuer
    target: blutzucker
    direction: outgoing
    confidence: 0.85
    evidence_strength: hoch
    source: "pmid:19800084"
    note: "RCT (n=116): HbA1c -2,0 PP, Nüchternblutzucker -3,5 mmol/L, vergleichbar mit Metformin"
  - relation: hat_interaktion_mit
    target: warfarin
    direction: outgoing
    confidence: 0.8
    note: "CYP2C9-Hemmung → erhöhte Antikoagulantien-Spiegel → Blutungsrisiko"
  - relation: hat_regulatorischen_status
    target: efsa-nicht-zugelassen
    direction: outgoing
    confidence: 1.0
  # … 19 more relations
---
```

---

## Adding a New Ingredient

1. Create `data/sources/ingredients/<slug>.yaml` following this schema.
2. For each study: check if `data/sources/studies/pmid-XXXXX.yaml` exists, create if not.
3. Run: `npx tsx data/scripts/generate-from-source.ts <slug>`
4. Run: `npx tsx data/scripts/build-index.ts` (if new studies or relations added)
5. Run: `pnpm build` to verify the Astro build passes.
6. Commit all files together (source YAML + study YAMLs + generated outputs).

Do **not** edit the generated files. Any prose or data corrections go into the YAML.

## Adding a New Study

1. Create `data/sources/studies/pmid-XXXXX.yaml` with: `id`, `type: study`, `pmid`, `title`, `authors`, `year`, `url`.
2. Reference in ingredient YAML: `key_studies: - ref: pmid-XXXXX` with `finding: {de, en}`.
3. Add relation: `basiert_auf_studie` with `target: studie-XXXXX` (note: `studie-` prefix, not `pmid-`).
4. Run generator + index builder.

---

## Machine-Readable Schema

The formal field-type schema is at `data/schema/ingredient-source.schema.yaml`.  
TypeScript interfaces are inlined in `data/scripts/generate-from-source.ts`.

### Reconciliation review queue

`pnpm reconcile:wikidata` proposes candidate Wikidata items for all dossiers and
writes a review report (`data/reconciliation/`). Its output is **not** a reviewed
mapping: nothing is added to `external_ids` or to the reviewed registry by the
tool. A proposal becomes a mapping only through a separate pull request that
follows the rules above (pinned revision, independent corroboration, scoped
regeneration). See `data/reconciliation/README.md`.

## Product safety cap

Optional top-level field in `data/sources/products/<slug>.yaml`. It limits the
verdict and leaves all scores unchanged. The generator copies it to the DE and
EN pages; the knowledge graph entity gets `safetyRule`, and the APIs return
`safetyCap` (or `null`).

```yaml
safetyCap:
  rule: upper-level        # eu-rule | eu-unconfirmed | upper-level | official-advice
  reason:                  # daily dose, limit and what the limit covers
    de: "..."
    en: "..."
  sourceLabel: "EFSA, UL summary report (2024)"
  sourceUrl: "https://..."
  checkedAt: "2026-12-31"  # day the source was read
```
