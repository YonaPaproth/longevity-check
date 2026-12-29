# Quality management for MikroScore (#44)

**Status: proposal.** It becomes binding when the owner approves it. It changes no page, score, reference, threshold or
routing, and `qualified: false` stays. The method is Lean Six Sigma, reduced to what a very small team can keep up.

| Document | Content |
|---|---|
| This page | Charter, quality characteristics, what we need first, what is missing |
| [defects.md](defects.md) | Defect codes, severities, opportunities |
| [measurement.md](measurement.md) | Metrics, first values, production audit, reviewer agreement, dashboard |
| [improvement.md](improvement.md) | FMEA, corrective action, mutation tests, experiment |
| [baseline-audit.md](baseline-audit.md) | First random audit: 30 statements, two separate judges |
| [reliability.md](reliability.md) | Repeated runs, frontier baseline, 2 × 2 experiment, evaluators, cost |
| [reliability-research.md](reliability-research.md) | Papers behind the reliability design |

Data: `data/quality/` (taxonomy, FMEA, dated measurements). Code: `scripts/quality/`, run with `pnpm quality`.

## The short version

- **We do not know how accurate the site is.** Every number we have comes from selected dossiers, planted errors or
  benchmark cases. A random audit of published pages is the most important missing step.
- **We do not know how good our reviewers are.** Not one has been measured against qualified people.
- **The highest-ranked risk has no control:** a contraindication or interaction that should be on a page and is not.

So the order is: measure the reviewers, measure the site, fix the largest causes, then compare new review methods.

## Charter (DMAIC)

| Phase | Question | Done when | State |
|---|---|---|---|
| Define | What counts as a defect, for whom, and how bad is it? | Taxonomy and characteristics approved | Proposed here |
| Measure | How often does it happen, and can we trust the measurement? | Reviewer agreement known, first random audit finished | Metrics built, audit not started |
| Analyse | Which few causes produce most critical and major defects? | Causes recorded for all audited defects, FMEA rated from data | Draft FMEA |
| Improve | Which change lowers the rate? | A change beats the present process on new cases | Plan only |
| Control | Does it stay that way? | Checks block repeats, sources are watched, the audit is repeated | CI checks exist, no repeat audit |

**Problem.** In December 2026, independent AI reviews of eight selected dossiers found at least one major defect in each. In four of
them the pages were live. How far this holds for the other dossiers is unknown.

**Goal, proposed.** Fix the targets after the first audit, not before. Until then one rule applies: no known critical defect stays online.

**Scope.** Ingredient dossiers, product pages, both languages, calculated values, knowledge graph and data feed.
Not in scope: design, speed, search ranking.

**Roles.** The owner approves definitions, limits, corrections and releases. Sarah, named by the owner on 2026-12-28 as
second reviewer, judges independently of the owner. AI may propose, count and check. It never approves and never settles a dispute.

## Critical-to-quality characteristics

| | Area | What readers need | Requirement |
|---|---|---|---|
| CTQ-1 | Scientific content | What the page says about a study is what the study found | Right publication; number, unit, group, endpoint and direction as in the source; null results and limitations that change the message are stated |
| CTQ-2 | Safety | Nobody is harmed by trusting the page | Documented contraindications, interactions, side effects and upper limits are present and right; dose and unit are right |
| CTQ-3 | Products | The product is the one on the label, and the score is earned | Label data match the manufacturer on the stated date; each score follows the published rubric |
| CTQ-4 | Translations | German and English readers get the same message | Same numbers, units, groups, direction, significance and limitations |
| CTQ-5 | Calculations | Every value can be recalculated | Price per day, total score and verdict follow from stored fields and the published formula |
| CTQ-6 | Regulation | The legal status is right | EFSA, BfR, EMA and Novel Food statements match the current official document |
| CTQ-7 | Consistency | Page, graph and data feed agree | All layers come from the same source version |

## What we really need, and when

| # | Requested | Verdict | Reason |
|---|---|---|---|
| 1, 2 | Charter, characteristics | **Now** | Without them nobody can count the same thing twice |
| 3 | Taxonomy | **Now** | Reuses the categories and severities of the review format |
| 4 | Opportunities, DPMO | **Now, limited** | Per kind of opportunity only. One figure for the site would mostly reflect how many easy opportunities we list. No sigma level: it adds an assumed shift of 1.5 and no information |
| 5 | Yield, escapes, false rejections | **Now** | Calculated from audits and reviews |
| 5 | Cost of quality | **Start recording** | Human time and reviewer usage were never written down, so there is no value yet |
| 6 | FMEA | **Now, short** | Twelve entries. Sorted by severity, not by the product of the three ratings |
| 7 | Corrective action | **Now** | Critical and major defects only. A minor one is just fixed |
| 8 | Reviewer agreement study | **Next, first** | Every later number depends on it |
| 9 | Mutation tests | **Later, small** | Number errors are already tested. Omissions and swaps are worth adding |
| 10 | Experiment on review methods | **Later** | Needs new cases, a budget and a measured reference panel |
| 11 | Dashboard | **Specification only** | With one point in time there is no trend. `pnpm quality report` is enough until there are three audits |

## What was missing from the list

1. **A random audit of published pages.** The only way to a statement about the site. Protocol in [measurement.md](measurement.md).
2. **A human reference standard.** Nearly all references so far were proposed by AI and approved by one person. Two qualified people
   have to judge the same items without seeing each other's answer.
3. **Containment.** What happens in the first hours after a critical defect is found, before the cause is known. See [improvement.md](improvement.md).
4. **A watch on sources.** A right page becomes wrong when a paper is retracted, a limit changes or a product gets a new recipe. Nothing checks this today.
5. **Reports from readers.** The transparency page invites them, but they are not logged, so external failures are invisible.
6. **The origin of each defect.** Second reviews found 10 further errors. Nobody recorded whether the first review missed them or the correction caused them.
   The defect record now asks for it.

## Decisions for the owner

1. Approve taxonomy 1.0.0 and the characteristics.
2. ~~Name the second qualified person for the reference standard.~~ Sarah, 2026-12-28.
3. Approve the time for the agreement study and the first audit. The size is in [measurement.md](measurement.md).
4. Decide whether a page with an unresolved critical defect is corrected within 24 hours or has the passage removed.
