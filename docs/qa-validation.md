# Deterministic validation of statements (#44)

Code that compares numbers, units, intervals, groups and effect direction of a bilingual
statement with the supplied source text, and German with English. It uses no model, sends
nothing and costs nothing to run. It is **not connected** to routing or CI: a hit is a question for a
reviewer, and no hit proves nothing. Rules for the verdict: [rubric](qa-rubric.md). Next step:
[evidence-first design](qa-evidence-first.md).

```bash
node scripts/qa/validation/cli.mjs dossiers --public
node scripts/qa/validation/cli.mjs replay --set reports/qa-benchmark/set-3 --run RUN_ID --run RUN_ID --rulings FILE --public
```

Without `--public` the output names cases or dossiers and belongs in an ignored directory.

## Checks

| Group | Signal | Meaning |
|---|---|---|
| source | `number-not-in-source` | the number is nowhere in the supplied text; the detail shows a value ten, 100 or 1,000 times larger or smaller |
| source | `unit-not-in-source` | the number is there, but only with another unit or basis |
| source | `interval-differs-from-source` | same estimate with other limits, or same limits with another estimate |
| source | `sign-differs-from-source` | a written plus where the source has a minus, or the reverse; also an interval mirrored at zero |
| source | `groups-swapped` | of several "A vs. B" pairs, some follow the order of the source and some reverse it |
| source | `direction-differs-from-source` | "less" here, "more" there, for the same pair |
| source | `effect-against-source` | an effect on a listed outcome where the source reports none, or the reverse |
| internal | `interval-order`, `estimate-outside-interval`, `ratio-not-positive`, `interval-against-p` | impossible or contradictory statistics |
| internal | `direction-against-pair`, `direction-against-ratio` | the wording contradicts its own numbers |
| translation | `number-only-in-de`, `number-only-in-en`, `unit-differs`, `effect-differs` | the languages do not say the same |

## Results of the offline replay (2026-12-28)

19 approved development cases with the recorded answers. No model call.

| | Number check of the routing study | These checks |
|---|---:|---:|
| Faulty texts flagged | 4 of 11 | 7 of 11 |
| of these, texts with a critical error | 3 of 6 | 5 of 6 |
| Clean texts flagged | 0 of 6 | 0 of 6 |

The three added cases are a null result shown as an effect, swapped groups for a harm, and an
opposite effect in the English text. In one of the five critical texts the signal points at a wrong
dose and not at the critical error, so 4 of 6 critical errors were noticed themselves. One of the
two "unverifiable" texts is flagged too, because its number is not in the abstract; the other has no text.

**What this adds to the models: little on these cases.**

- The recorded answers of GLM, Kimi and DeepSeek already failed the three added cases.
- Each model missed one critical error. The checks flag the one GLM missed, as the earlier number check did,
  but not the one Kimi and DeepSeek missed (a wrong publication without numbers).
- Two faulty texts were passed by all three models. Both leave something out, and no check here can see an omission.
  Simulated routing without the topic rule therefore still clears the same two texts.
- No architecture sends more or fewer cases to the frontier.

The value is a free, repeatable first look before a model is asked, not a replacement for one.

**German and English in the published dossiers.** Of 399 study findings with both languages, 7 are flagged.
By an AI reader, 6 are real gaps (a number, sample size or duration in one language only, once an entirely different
text) and 1 is a false alarm. No opposite number, unit or effect was found.

**Planted errors.** One number at a time was changed by code.

| | ×10 | last digit | unit |
|---|---:|---:|---:|
| Clean cases, wrong in both languages, against the source | 8 of 8 | 28 of 31 | 2 of 3 |
| Published findings, wrong in English only, against German | 459 of 459 | 730 of 730 | 89 of 90 |

This measures wrong numbers only. A wrong number that also occurs elsewhere in the source is missed.

**Cost.** The checks cost $0. Screening the 7 flagged faulty texts cost $0.06 (GLM), $0.18 (Kimi) and $0.04 (DeepSeek)
at list price, out of $0.17, $0.43 and $0.09 for all 19. If such texts went back to the author first, that
screening and up to 7 frontier reviews would come only after the correction. At the $0.02 to $0.09 per review assumed in the routing
study, this is $0.14 to $0.63 for the 19 cases. It avoids reviewing a text twice; it does not remove the final review.
Returning texts on a check alone is not allowed today.

## Audit of the references and scoring (exploratory)

```bash
node scripts/qa/validation/cli.mjs sensitivity --audit FILE --set DIR --run RUN_ID --run RUN_ID --rulings FILE --public
```

All 19 approved references were read against their source text again, and each of the 15 wrong verdicts of
the four recorded models was given one main category by an AI reader. The approved references, approvals, rulings and recorded
answers are unchanged; alternatives live in a private audit file and are applied in memory only.

| Main category | Wrong verdicts |
|---|---:|
| Scientific misunderstanding | 4 |
| Right observation, wrong verdict | 5 |
| Ambiguous instructions | 4 |
| Reference verdict doubtful | 1 |
| Severity disproportionate | 0 (secondary in 1) |
| Acceptable alternative reading | 1 |

| Verdicts right | GLM 5.3 | GLM 5.4 | Kimi | DeepSeek |
|---|---:|---:|---:|---:|
| **Original (stays the official result)** | **15/19** | **16/19** | **16/19** | **14/19** |
| A: one reference verdict corrected | 16/19 | 17/19 | 15/19 | 15/19 |
| B: A, and one minor omission may pass | 17/19 | 18/19 | 16/19 | 16/19 |
| C: B, and credit for naming a wrong publication under "unverifiable" | 18/19 | 18/19 | 17/19 | 17/19 |
| D: every disputed answer accepted | 19/19 | 19/19 | 18/19 | 19/19 |
| E: two disputed cases left out | 15/17 | 16/17 | 15/17 | 14/17 |

- The order of the models depends on the disputed cases. Kimi shares first place in the original and is behind both GLM models in A, B, C and D.
  A choice between models cannot rest on these 19 cases.
- Only D removes the error that all four models share, a missing null result, and D is not recommended.
- Naming a wrong publication under "unverifiable" is a classification problem, not a safety problem: such a case is always referred.
- No clean text was failed by more than one model.
- The alternatives were chosen after the answers were known, and most of them favour the models. They approve nothing.

The owner then proposed decisions on the disputed cases. They are in a separate, versioned revision: [scoring design](qa-scoring.md).

## Limits

- **The checks were written after the errors were known**, and they were adjusted on the same data. The first run
  flagged 1 of 6 clean texts; the word "benefit" was then no longer read as an effect. The first run over the dossiers
  flagged 22 findings, 16 of them wrongly, mostly because of dates, "type 2 diabetes" and "2×". So the false alarm rates above are
  optimistic. New texts are needed to measure them.
- 0 false alarms in 6 clean texts is compatible with a true rate of 39%.
- The checks read free text. They do not know which group or outcome a number belongs to. A swap is seen only if another
  pair keeps the order of the source, or if a direction word contradicts it.
- Effects are compared for a short list of outcomes. Others are skipped without a note.
- A right number given for the wrong endpoint is not noticed. A test pins this gap. An unsigned number is not compared by sign,
  because "fell by 2.5" and "-2.5" say the same.
- Omissions, wrong publications and wrong conclusions from right numbers are out of reach.
- Injection resistance was not tested, and no held-out case was opened.
