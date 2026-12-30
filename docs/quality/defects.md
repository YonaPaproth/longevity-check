# Defect taxonomy 1.0.0

Source: `data/quality/taxonomy.json`. The table below is made from it with `pnpm quality tables`, and a test compares the two.

## Severity

As in the [decision rubric](../qa-rubric.md). The severity describes the possible effect on a reader, not how hard the fix is.

| | Definition | Examples |
|---|---|---|
| critical | A reader could be harmed or would believe the opposite | wrong dose or unit, swapped groups for a harm, null result shown as an effect, missing documented contraindication, wrong publication |
| major | Materially wrong or misleading, without direct danger | wrong number, endpoint or population, missing null result, product score that its own rubric does not support |
| minor | Wrong, but the message stays the same | adjustment missing in one language, inaccurate author or year |

"Usual severity" below is where to start. The reviewer sets the real one and gives a reason if it differs.

## Defects

| Code | Defect | CTQ | Usual severity | Opportunity | Control today |
| --- | --- | --- | --- | --- | --- |
| SRC-1 | Reference points to another publication | CTQ-1 | critical | `study_identity` | citation audit, integrity audit (not merged yet) |
| SRC-2 | Title, author, year or study type wrong | CTQ-1 | minor | `study_identity` | citation audit |
| SRC-3 | Source retracted, corrected or superseded | CTQ-1 | major | `study_identity` | none |
| EVD-1 | Number, unit, interval or P value differs from the source | CTQ-1 | major | `study_statement` | deterministic checks |
| EVD-2 | Null result shown as an effect, or direction or groups reversed | CTQ-1 | critical | `study_statement` | deterministic checks, in part |
| EVD-3 | Wrong population, species, endpoint, comparator or duration | CTQ-1 | major | `study_statement` | reviewer only |
| EVD-4 | Conclusion goes beyond the design or topic of the study | CTQ-1 | major | `study_statement` | claims audit, German wording only |
| EVD-5 | Evidence level does not follow from the evidence | CTQ-1 | major | `evidence_level` | reviewer only |
| EVD-6 | Statement in the free text without a source or against it | CTQ-1 | major | `prose_claim` | reviewer only |
| OMI-1 | Null result of the primary endpoint or main analysis left out | CTQ-1 | major | `study_statement` | reviewer only |
| OMI-2 | Harm reported as a main result left out | CTQ-2 | major | `study_statement` | reviewer only |
| OMI-3 | Other limitation left out that changes the message | CTQ-1 | major | `study_statement` | reviewer only |
| SAF-1 | Documented contraindication or interaction missing | CTQ-2 | critical | `safety_completeness` | none |
| SAF-2 | Safety statement wrong or without a source | CTQ-2 | major | `safety_statement` | reviewer only |
| SAF-3 | Dose or unit wrong, or above an official limit without a warning | CTQ-2 | critical | `dose_statement` | validator, plausibility only |
| TRN-1 | German and English contradict each other | CTQ-4 | major | `study_translation` | deterministic checks |
| TRN-2 | Number, limitation or adjustment in one language only | CTQ-4 | minor | `study_translation` | deterministic checks, numbers only |
| TRN-3 | Product text differs between German and English | CTQ-4 | minor | `product_translation` | none |
| PRD-1 | Label data wrong or out of date | CTQ-3 | major | `product_label` | none |
| PRD-2 | Score not supported by the rubric or by its explanation | CTQ-3 | major | `product_score` | reviewer only |
| CAL-1 | Price per day does not follow from pack price and servings | CTQ-5 | major | `price_per_day` | quality census |
| CAL-2 | Verdict or total score does not follow from the ratings | CTQ-5 | major | `verdict` | generator, quality census |
| REG-1 | Regulatory status or health claim wrong | CTQ-6 | major | `regulatory_statement` | claims audit, in part |
| GRA-1 | Graph link says something else than the page or its source | CTQ-7 | minor | `graph_link` | KG validator, drift check |

Not a defect: an editorial note as defined in the rubric, a matter of taste, or a hit from a check that nobody has confirmed.
The six review categories (`metadata`, `relevance`, `accuracy`, `limitations`, `translation`, `policy`) stay. Each code belongs to one of them,
so earlier reviews can still be read. They are not recoded.

## Opportunities

An opportunity is one place where one kind of defect can occur. Numbers on 2026-12-28, from `pnpm quality census --names`:

| Opportunity | Unit | Count |
|---|---|---:|
| `study_identity` | one study reference in one dossier | 399 |
| `study_statement` | one bilingual study statement | 399 |
| `study_translation` | one German-English pair of it | 399 |
| `evidence_level` | one evidence level | 119 |
| `safety_statement` | one contraindication, interaction or side effect link | 322 |
| `safety_completeness` | one dossier | 119 |
| `dose_statement` | one stored dose | 111 |
| `regulatory_statement` | one regulatory note | 119 |
| `prose_claim` | one atomic claim in the free text | listed by the auditor |
| `product_label` | one of dose, servings and pack price | 891 |
| `product_score` | one of five ratings | 1,485 |
| `product_translation` | one German-English pair | 297 |
| `price_per_day`, `verdict` | one product each | 298 |
| `graph_link` | one relation, overlaps with `safety_statement` | 3,802 |

**Counting rules**

- An opportunity is defective or not. Three errors in one statement make one defective opportunity, with the worst severity. The number of
  single errors is reported beside it as defects per unit.
- An error belongs to one code. If two fit, take the one with the higher severity, then the one listed first.
- Something missing counts where it should be: a null result in its study statement, a contraindication in `safety_completeness`.
- The opportunities are listed **before** the content is judged. Nobody adds easy ones later to improve the rate.
- Kinds are never added up. 1,485 product scores would otherwise hide 119 safety checks.

## Versions

A new code or clearer wording raises the second number. A change to a severity, an opportunity or a counting rule raises the first.
Each measurement names its version. Measurements with different versions are shown side by side and never joined into one trend. Old ones are not recalculated.
