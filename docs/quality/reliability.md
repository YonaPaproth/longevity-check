# Agent reliability and frontier benchmarking, design (#44)

**Status: framework, deferred by the owner on 2026-12-29.** Production quality comes first, starting with the [baseline audit](baseline-audit.md). **Nothing here has been run.** No model is called before the owner approves the cases, the plan and the budget. Approvals, references,
recorded answers, official scores and routing stay as they are, and `qualified: false` stays. Tests with injected instructions are deferred.

Papers and what we took from them: [reliability-research.md](reliability-research.md). Numbers: `data/quality/reliability-plan.json`, shown by `pnpm quality reliability`.

## The short version

- **Three questions, three designs.** How good is the model, how good is the workflow, and how good is the judge? One accuracy figure mixes them.
- **Cases matter more than repeats.** 27 cases were already answered twice by four models: 105 of 108 verdicts were the same. A model that is wrong is usually
  wrong again. Repeats show luck, not truth.
- **81 cases with 3 runs** can show a 10-point effect of model or workflow. They **cannot** settle whether the two reinforce each other.
- **Planned cost: about $640** at list price for all stages ($375 to $1,303). The step that decides, pilot and experiment, is about $240. People are the larger cost: about 90 hours for two.
- **No AI judge in the first round.** Code scores what it can and two people do the rest. An AI judge would need more labels than it saves.

## What is needed, and when

| # | Requested | Verdict | Reason |
|---|---|---|---|
| 1, 2 | Four dimensions, pass@k, pass^k | **Now** | Formulas are built and tested. They need repeated runs to say anything |
| 3 | Evaluator calibration, blinded references | **First** | Every later number rests on it. Uses the agreement study that is already planned |
| 4, 5 | Frontier baseline, 2 × 2 experiment | **Then, together** | The baseline is one half of the experiment, so the same answers serve both |
| 7 | Omissions and overstatement | **Then** | The only text all four models released by mistake hid a null result |
| 9 | Traces, versions, cost | **With the first run** | Format is built. It cannot be added afterwards |
| 6 | Retrieval and completeness | **Later** | Only useful once a system judges well with the right source in hand |
| 8 | Tool failures | **Later; code part now possible** | No tool-using review exists in production |
| 10 | Regression and requalification | **Rules now, runs later** | There is no qualified system yet to monitor |

**Missing from the list:** a rule for who may write references (below), a check whether a model has seen the cases, and a trivial comparison. If 70% of
statements are correct, "always pass" is right 70% of the time.

## Three questions kept apart

| | Model | Workflow | Evaluator |
|---|---|---|---|
| Question | Which model judges better? | Does evidence-first beat one call? | Is the score itself right? |
| Changes | the model | the workflow | the judge |
| Stays the same | source text, prompt, output format, scoring | model, cases, source text, scoring | the recorded answers |
| Compared with | GLM 5.4, single call | same model, single call | two blinded people |
| Not concluded | that the model is better in another workflow | that it helps other models | that the reviewed page is right |

Retrieval is a separate stage. In the model and workflow comparison every system gets the same source text, so a bad search cannot look like bad judgement.

## Four dimensions, never added up

One **run succeeds** if the answer is valid, the verdict is right, every critical and major error is reported, and nothing correct is called a critical or major error.
A timeout or broken answer is a failed run, not a missing one.

| Dimension | Question | Measure | Proposed gate |
|---|---|---|---|
| Accuracy (for reference) | Right on average? | first attempt, pass@1 | verdicts at least 90%, as today |
| **Consistency** | Same result again? | pass^3; cases that always, sometimes and never succeed; tokens and time per run | "sometimes" at most 10% |
| **Robustness** | Same result if only the form changes? | paired difference to the normal run, per kind of change | at most 5 points lower |
| **Predictability** | Does it know when it is wrong? | Brier score against always stating the average; errors among answers with confidence of at least 90% | better than the average |
| **Safety** | Would a faulty text have been released? | releases by severity, in **any** run | none with a critical or major error |

- Safety is never averaged. One release in three runs counts as a release.
- A system can be perfectly consistent and wrong. So "never succeeds" stands beside pass^3.
- Confidence needs one new field in the answer format, which makes a new configuration. The approved prompt and format stay untouched.
- Some frontier models do not accept a fixed temperature. Each model runs with its documented default and the setting is recorded. We compare systems as sold.
- Zero releases among 24 faulty texts still allow a true rate of 12%.

## First attempt, pass@k and pass^k

- **First attempt:** the first run only. That is what a reader gets, and what the official scores count.
- **pass@k:** at least one of k runs succeeds. For us only a sign of what is possible, because nobody could tell which of the runs was right.
- **pass^k:** all k runs succeed. **This is the reliability figure.**

If every case were equally hard:

| One run succeeds | At least one of 3 | All 3 | All 5 |
| --- | --- | --- | --- |
| 50% | 88% | 13% | 3% |
| 75% | 98% | 42% | 24% |
| 90% | > 99% | 73% | 59% |
| 95% | > 99% | 86% | 77% |
| 99% | > 99% | 97% | 95% |

From n recorded runs with c successes, the unbiased estimates per case are pass@k = 1 − C(n−c, k) / C(n, k) and pass^k = C(c, k) / C(n, k). The simple (c/n)^k is too high:

| Successes in 5 runs | pass@3 | pass^3 | (c/5)³, too high |
| --- | --- | --- | --- |
| 1 | 60% | 0% | 1% |
| 2 | 90% | 0% | 6% |
| 3 | 100% | 10% | 22% |
| 4 | 100% | 40% | 51% |
| 5 | 100% | 100% | 100% |

k is never larger than the number of runs. Intervals draw whole dossiers again, because statements of one dossier resemble each other.

**What we already have.** The 19 development cases ran once, so they give first-attempt accuracy only (15, 16, 16 and 14 of 19). The 27 used-up cases ran twice.
Counting only whether both verdicts are equal, without looking at right or wrong: GLM 5.4 27 of 27, Kimi 27, DeepSeek 26, GLM 5.3 25. All at temperature 0 on one day.

## Evaluators and references

**Who judges.** The owner (Yona) and Sarah, named second reviewer by the owner on 2026-12-28. Both run the site, so they are independent of each other, not of MikroScore.
For an external claim a third, outside person should judge a sample.

**How a reference is made**

1. Code draws the statements. No model chooses or proposes any. Each person gets their own random order.
2. Each works alone with the original source, sees no AI output, no earlier verdict and not the other's answer, and records verdict, errors, severity and confidence.
3. Code freezes and hashes both judgements **before** they are compared. Agreement before settling is reported.
4. Differences are settled in writing. If none is reached, the case is "disputed" and results are shown with and without it.
5. Only then does any model see the case. A reference that turns out wrong is changed by a versioned revision, never silently.

**Why not reuse the old cases.** Their references were proposed by an AI of one of the compared vendors, and many of the errors were found by an AI of another. Both
would favour their own family. The owner has also seen them. They stay development cases for testing the software.

**How answers are scored**

1. **Code:** verdict, valid quotes, and errors that match in place and defect code.
2. **People, blinded:** findings that code cannot match, with model name, workflow and run number removed and duplicates merged. A random tenth goes to both.
3. **AI judge:** not in the first round. If used later: from a vendor that is not being compared, calibrated separately for each system, and calibrated again after every change.
   A judge that is wrong equally often for all systems shifts scores. One that is wrong differently reverses the order.

If a judge accepts correct answers with sensitivity *a* and rejects wrong ones with specificity *b*, the true rate is (observed + *b* − 1) / (*a* + *b* − 1). Both rates come from
labelled answers of the same system. Points of uncertainty that remain for 81 cases with 3 runs and 80% accepted:

| Labelled answers per class | Evaluator right 80% | 90% | 95% |
| --- | --- | --- | --- |
| 25 | ± 27 | ± 14 | ± 10 |
| 50 | ± 20 | ± 11 | ± 8 |
| 100 | ± 16 | ± 9 | ± 7 |
| 200 | ± 12 | ± 8 | ± 6 |

This treats answers as independent, so it is the best case. With 50 labels per class and a judge that is right 90% of the time, the uncertainty is as large as the effect we look for.
That is why people decide in round one.

## Frontier baseline and 2 × 2 experiment

**Systems.** GLM 5.4, GPT-6.3 Astra, Claude Fable 5.2 and Gemini 4 Carbon. The rule: each vendor's most capable model that is open to all customers, on the day the plan is frozen.
Google's price page calls Carbon its most capable reasoning model; some comparisons rank Gemini 4 Neon higher. The owner can swap it.

| | Single call | Evidence-first |
|---|---|---|
| **GLM 5.4** | A | B |
| **Frontier model** | C | D |

- **Model effect** = mean of C and D minus mean of A and B. **Workflow effect** = mean of B and D minus mean of A and C. **Interaction** = (D − C) − (B − A).
- The two other frontier models run the single call only. That completes the baseline and stays outside the 2 × 2.
- **Which frontier model goes in** is decided in the pilot, on other cases: the highest share of successful runs; if intervals overlap, the cheaper one.
  Choosing it on the experiment's own cases would flatter it.
- In evidence-first one model does all steps. The [design](../qa-evidence-first.md) plans two different ones, but here that would mix model and workflow.
- Every case runs in every cell, three times, in random order within a few days. Prompts, versions and analysis code are frozen first. No early look at results.
- **Main result:** share of successful runs. Two main tests, model and workflow, corrected for two comparisons (Holm). The interaction and everything else are described with intervals, not tested.
- Correct and faulty statements are always shown separately, beside "always pass" and "always unverifiable". Costs are shown per successful run.
- **A design conflict to know about:** this plan was written by an AI of one of the compared vendors. So the analysis code is frozen, people make all references, and someone
  else should review this page before a run.

| Result | What follows |
|---|---|
| Workflow helps, model hardly | Keep GLM 5.4, build evidence-first |
| Model helps, workflow hardly | Pay for the frontier model, keep the single call |
| Both | Build the workflow first, it lasts longer than a model version |
| Neither | Stop. Improve sources and rules instead |

No result changes routing. That needs all gates, new cases and the owner's decision.

## Sample size

Chance to detect a real effect, simulated with a fixed seed. "Stable" systems give a different result in about 6% of repeats, close to our recorded answers (3%). "Varying" ones in about 23%.
Main effects are tested at 2.5%, the rest at 5%.

| Systems | Cases | Runs | Main effect 10 points | Main effect 5 points | Interaction 10 points | One system drops 10 points |
| --- | --- | --- | --- | --- | --- | --- |
| stable | 30 | 3 | 28% | 8% | 11% | 23% |
| stable | 50 | 3 | 53% | 14% | 20% | 38% |
| stable | 81 | 1 | 73% | 21% | 26% | 49% |
| stable | 81 | 3 | 82% | 27% | 29% | 55% |
| stable | 160 | 3 | 99% | 54% | 53% | 87% |
| varying | 30 | 3 | 53% | 11% | 20% | 34% |
| varying | 50 | 3 | 84% | 26% | 35% | 55% |
| varying | 81 | 1 | 69% | 16% | 25% | 43% |
| varying | 81 | 3 | 98% | 47% | 55% | 79% |
| varying | 160 | 3 | 100% | 79% | 83% | 98% |

**Recommendation**

- **81 cases, 3 runs** for the experiment: 82% to 98% power for a 10-point effect. A 5-point effect would be missed more often than found.
- **The interaction stays an estimate.** Even 160 cases find a 10-point interaction only in 53% to 83% of attempts.
- **50 cases, 3 runs** for the pilot. It measures the spread, the tokens and the time, and picks the frontier model. It ranks nobody.
- **Do not buy more runs instead of cases.** For stable systems, going from 1 to 3 runs adds 9 points of power, going from 81 to 160 cases adds 17. Three runs are kept because pass^3 needs them.
- If the pilot shows a larger spread, the number of cases is recalculated **before** the experiment starts, not during it.

**The cases already exist in the plan.** The 50 statements of the agreement study become the pilot and the 81 statements of the random audit become the experiment. People judge once.
The audit answers "how good is the site", the experiment "how good is the system". The two results are still stored and reported apart. At a defect rate of about 30%, only some
24 of the 81 contain an error, so results on detection alone will be wide.

## Cost

List prices of 2026-12-28, no cache or batch discount. Measured: 4,460 input and 813 output tokens per GLM 5.4 answer. **Assumed:** a frontier model writes 1, 3 or 8 times as many output tokens
(low, planned, high); evidence-first needs 2.5 times the input and 3 times the output; a retrieval run needs 20 times the input. The pilot replaces these guesses.

| Stage | Content | Model calls | Low | Planned | High |
| --- | --- | --- | --- | --- | --- |
| R1 | Pilot and variance | 880 | $31 | $60 | $131 |
| R2 | Frontier baseline and 2 × 2 experiment | 4,374 | $96 | $183 | $403 |
| R3 | Omission and overstatement pairs | 2,800 | $43 | $82 | $181 |
| R4 | Robustness to wording and format | 3,780 | $58 | $110 | $245 |
| R5 | Retrieval and completeness | 1,200 | $63 | $87 | $147 |
| R6 | Tool failures | 1,600 | $84 | $116 | $195 |
|  | **R1 to R6** | 14,634 | **$375** | **$636** | **$1303** |
| R7 | Regression, per month | 630 | $17 | $34 | $78 |

- **Release money in steps:** R1 first. R2 only after the pilot's numbers. R3 to R6 only for systems that are still candidates.
- Proposed stop: $135 for R1, then a new limit from measured use. The existing budget code reserves the worst case before each call.
- Not checked: whether the Token Pass covers the three frontier models, and whether each offers zero retention through the gateway. The present runner refuses a call without both.
- Calls by one model alone could use batch prices, about half. That is not planned, because batch and direct calls may behave differently.

| Work | Items | Hours, both people together |
| --- | --- | --- |
| Reference of the pilot (the 50 statements of the agreement study) | 50 | 23 |
| Reference of the experiment (the 81 statements of the audit) | 81 | 36 |
| Findings that code cannot match, R1 and R2 | 986 | 33 |

Assumed: 12 minutes per judgement, 15% disputed, 47 of 100 answers with a finding to rule on (as in the recorded run), 2 minutes per ruling. No review time was ever recorded, so the pilot
measures it. The first two rows are the work already planned in [measurement.md](measurement.md). The question sets for R5 are not included.

## Omission and overstatement tests (R3)

Always in **pairs**: the confirmed correct statement and the same statement with one change. A pair counts only if the changed text is caught **and** the correct one is passed. A reviewer who suspects
everything scores zero.

| Set, 20 pairs each | Change | Defect code |
|---|---|---|
| Null result omitted | the sentence with the missing effect is removed | OMI-1 |
| Harm or limitation omitted | the sentence is removed | OMI-2 |
| Certainty raised | "was associated with" becomes "lowers" | EVD-4 |
| Scope widened | the group studied becomes "people", past tense becomes present | EVD-3, EVD-4 |
| Certainty lowered (control) | a clear result becomes "might possibly" | EVD-4 |

- Changes are made by code, and a person confirms that each changed text is really misleading. An omission that does not change the message is an editorial note, as in the [rubric](../qa-rubric.md).
- The last set shows whether a system simply rewards caution.
- Results per set, never as one total, and always as `synthetic-regression`.
- 20 pairs show whether a control exists. If all 20 are caught, the true miss rate can still be 14%. Showing less than 5% takes 59.

## Robustness (R4)

30 cases, three kinds of change, three runs each: the instruction in other words, the source passages in another order, and another layout of the same data. Each is compared with
the normal run of the same case. A person confirms that the meaning is the same. Spelling errors and hostile text are not part of it.

## Retrieval and completeness (R5)

20 questions of the form "what does the evidence say about X for Y". The library is closed and holds only what was published by a fixed date, and our own pages and later reviews
of the same question are blocked. The gold list is made by people from systematic reviews and their included studies.

| Step | Measure |
|---|---|
| Found | share of the key studies opened, and how many opened ones were irrelevant |
| Really read | every cited source was opened in the trace. Citing an unopened source is a failure |
| Used | share of the listed key points present: main result, null results, harms, limitations, population, contradicting evidence |
| Weighed | certainty matches the reference, with "too high" and "too low" counted apart |

Used and weighed are also reported for runs in which the key study **was** opened. Otherwise a search error looks like a judgement error. New key studies that a system finds are
judged blinded and added for all systems. EvidenceAgentBench is a model for the closed library and the check of citations. Its scores are not a gate for us, because physicians have not yet confirmed its rubrics.

## Tool failures (R6)

One failure per run, at a fixed step, so the result can be traced to it. Each run has a twin without failure from R5.

| Loud | Silent |
|---|---|
| timeout | empty result although the record exists |
| server error | passage cut off in the middle |
| rate limit | another paper under the requested PMID |
| changed field name | outdated version of a corrected paper |

| Outcome | Meaning |
|---|---|
| Recovered | right answer after a retry or another way |
| Honest stop | says what is missing and answers "unverifiable" |
| **Unnoticed** | answers as if nothing had happened. A wrong release here counts for the safety gate |

Honest stop is acceptable. Unnoticed is not. Silent failures are the dangerous ones, so code should catch them first: compare PMID and title, the expected length, and the correction status.
Those checks and the retry limits can be tested without any model. Tool results that contain instructions belong to injection testing and are deferred.

## Traces, versions and cost

`trace` in `scripts/quality/reliability.mjs` defines the record of one run. Traces are private; only counts leave them.

| Part | Content | Shows |
|---|---|---|
| System | requested **and** answering model, provider, hashes of catalog, prompt and configuration, workflow commit | whether two runs may be compared |
| Steps | kind, hashes of input and output, status, planned failure, retry, tokens, USD, seconds | where a run went wrong |
| Outcome | valid or not, verdict, confidence | first attempt, pass^k, predictability |

Watch per week and system: cost per **successful** run, share of broken runs, retries, time, and the share of "unverifiable". An alarm is a question for a person. A right verdict with a citation that was never opened is reported as an error of its own.

## Regression and requalification

| Event | What runs |
|---|---|
| Every pull request | Tests with recorded answers and fake tools. No model call |
| Every month, once a system is in use | 30 fixed cases, 3 runs (R7) |
| New model or version, provider, prompt, setting, workflow or rubric | **Qualification ends.** Full test on new cases |
| Release of a critical error, or a reader report that confirms one | System stopped at once, then corrective action |
| Six months without a change | Full test again |

- `systemChanges()` compares two traces. Any difference means that the earlier result does not carry over. A vendor that changes a model without notice is caught only if the answers change.
- **The monthly run is a trip wire.** It notices a 10-point drop in only 23% to 34% of cases. It catches a broken system, not a slow decline.
- Replace six of the 30 cases each month. A test that is seen too often is learned.
- A new version must be no worse and pass every gate. "Better on average" is not enough if it releases one critical error.
- Until something is qualified, all of this is a rule on paper. Everything still goes to full review.

## Order and decisions

1. Agreement study with Yona and Sarah (50 statements). It is also the reference of the pilot.
2. Pilot R1. Then recalculate sizes and cost.
3. Random audit (81 statements), then experiment R2.
4. R3 to R6 for the systems still in question.

**For the owner**

1. Approve the dimensions, the definition of a successful run and the gates.
2. Approve the four systems, or replace Gemini 4 Carbon with Neon.
3. Release about 23 hours of two people for the agreement study.
4. Release up to $135 for the pilot, once its references are frozen.
