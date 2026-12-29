# Measurement

## Five kinds of evidence, never combined

| Kind | What it answers | What it cannot answer |
|---|---|---|
| `development-benchmark` | Which reviewer does better on known cases? | How good the site is |
| `synthetic-regression` | Does a check still notice planted errors? | Whether real errors are noticed |
| `retrospective-review` | What kinds of errors occur? | How often, because the dossiers were chosen |
| `deterministic-census` | Which stored values contradict each other? | Whether the values are true |
| `production-audit` | **How often is published content wrong?** | |

Code enforces this: `pool()` refuses records of different kinds, taxonomy versions or opportunities, and only a random production
audit may be quoted for the site. CI status, benchmark scores and audit results never appear in one figure.

## Metrics

| Metric | Formula | Note |
|---|---|---|
| Defect rate, DPMO | defective opportunities ÷ opportunities, × 1,000,000 | per kind of opportunity and per severity |
| Defects per unit | single errors ÷ units | can exceed 1 |
| First-pass yield | units with no open finding at their first independent review ÷ units submitted | a pass after a correction does not count |
| Escape share | defects found after publication ÷ all known defects of the same cohort | knows only what was found; the live defect rate comes from the audit |
| False rejection rate | correct units that were rejected ÷ units that adjudication found correct | needs adjudication, not the opinion of a second model |
| Miss rate | defective units that were passed ÷ units that adjudication found defective | critical defects separately |
| Cost of quality | prevention + appraisal + internal failure + external failure, in USD and minutes | one unknown part makes the total unknown |

**Intervals.** 95% Wilson for shares. If items come in groups, such as statements in dossiers, whole groups are drawn again (`clusterInterval`).
A census gets none, because it covers everything. Hand-picked content gets none either, because it is no sample.
With zero defects the upper limit is reported, never "0%".

**Cost classes.** Prevention: rules, checks, training. Appraisal: reviews, audits, model calls. Internal failure: corrections before publication.
External failure: corrections after publication, reader reports. Record minutes and USD when the work is done, not from memory.

## First values, 2026-12-28

From `data/quality/measurements/`, shown by `pnpm quality report`. **None describes the accuracy of the site.**

| Kind | Result |
|---|---|
| Census | Price per day contradicts its own fields for 4 of 298 products. The stored verdict contradicts the ratings for 1 of 298. Product numbers in German and English agree for all 297 pairs. In 7 of 399 study statements the languages may differ; an AI reader found 6 of these real |
| Reviews of four published dossiers | First-pass yield 0 of 4. 38 of 62 checked claims had a finding: 3 critical, 33 major, 3 minor findings. All corrected |
| Reviews of four changes before merging | First-pass yield 0 of 4. 21 of 74 checked claims had a finding: 0 critical, 18 major, 10 minor. 19 of 20 with a second review were resolved there |
| Synthetic | Planted number errors in one language: 1,278 of 1,279 noticed |
| Benchmark | Official scores 15, 16, 16 and 14 of 19 |
| Production audit | **none** |
| Escape share, false rejection rate, cost of quality | **not measurable from the existing records** |

The census values are signals. Nobody has checked them against the products.

## Production audit, protocol

The first one is the [baseline audit](baseline-audit.md) with 30 statements.

1. **Fix the plan first.** Taxonomy version, sizes and seed are written down before anyone looks at the content.
2. **Draw at random** with `pnpm quality draw`. The seed is the commit hash of `main` on the agreed day, so nobody can choose the items.
   Items corrected recently stay in. An item is replaced only if it no longer exists.
3. **List opportunities**, then judge. Two qualified people work separately, with the original source, and do not see AI results.
4. **Adjudicate** differences. The first judgements are kept.
5. **Report** by kind and severity with intervals, including what could not be checked. "Unverifiable" is its own result and never counts as correct.
   The rate is given twice: unverifiable items left out, and all of them counted as defects.

| Sample | Size | Gives |
|---|---:|---|
| Pilot: study statements | 30 | about ± 16 points at a rate of 30%; tests the procedure |
| Audit: study statements | 81 | ± 10 points at a rate of 30% |
| Safety completeness | 59 dossiers | if none has a defect, the true rate is below 5% with 95% confidence |
| Product labels | 40 products | about ± 14 points at a rate of 30% |

Showing a critical rate below 1% would need 299 items without a single defect. Our 119 dossiers cannot give that by sampling; there it takes a check of all of them.
Repeat the audit after three months with a new seed. Findings go into the private defect list, and only counts are published.

## Measurement system analysis, protocol

Purpose: find out whether a judgement depends on the content or on who judges. Applies to people and models.

- **Items:** 50 statements, about half with a defect, with critical, major and minor ones, omissions and at least 10 that cannot be verified. Taken from
  dossiers nobody used for tuning.
- **Reference:** two qualified people judge separately and settle differences in writing. Their agreement *before* settling is a result of its own. If they do not
  agree, the rubric is unclear and no model can be measured with it.
- **Reviewers:** each judges every item, in random order, without seeing other answers. People repeat 20 items after at least two weeks, models all of them.
- **Independence:** a reviewer that has seen the references is excluded. This already applies to two AI systems used in this project.

| Question | Measure | Proposed limit |
|---|---|---|
| Same answer twice? | share of equal verdicts | at least 90% |
| Same answer as another reviewer? | agreement, Cohen's kappa and Gwet's AC1, with intervals | kappa at least 0.7 |
| Right answer? | miss rate and false rejection rate against the reference, by severity | no critical miss; false rejection at most 10% |
| Right for the right reason? | defect code matches | reported, no limit |

Kappa is shown with AC1, because it can be near zero although two reviewers agree on 49 of 50 items when defects are rare.
As in the [scoring design](../qa-scoring.md), detection, verdict and safety stay apart. Ten critical items without a miss still allow a true miss rate of 26%, so
passing the study means "usable with a human check", not "safe".

## Dashboard, specification only

Build it after the third measurement of one kind. Until then `pnpm quality report` prints the tables.

- **Input:** only `data/quality/measurements/*.json`. Stored: counts, selection, commit, taxonomy version. Shares and intervals are calculated when shown.
- **One page per kind of evidence.** No total score, no traffic light across kinds, no sigma level.
- **Each value** shows count, denominator, share, interval, date, and how the items were selected. Below 20 opportunities only the count is shown.
- **Trend:** points with interval bars per metric, no smoothing. A line breaks where the taxonomy, the rules or the selection changed.
  Corrections to an old measurement are a new record that names the old one.
- **Control limits** (p-chart) only from 20 comparable points. Before that, a change counts only if the interval of the difference excludes zero.
- **First panels:** live defect rate by characteristic and severity; open critical and major defects with age; first-pass yield; reviewer miss and false rejection rate; signals
  of the census; cost by class. Existing baselines (KG, claims, drift) appear as known signals, not as defects.
- **Access:** private while it could show open defects. A public version shows counts only.
