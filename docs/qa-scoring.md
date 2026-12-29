# Scoring design and reference revision (#44)

**Status:** revision 1 of the references was approved by the owner on 2026-12-28, for future runs. The scoring design and its
gates are a proposal. The official result of the benchmark stays the one in `scripts/qa/benchmark`: the approved
references, their approvals, the recorded answers, the thresholds and the scores are unchanged. Nothing here is connected
to routing. `qualified: false` and the topic rule stay.

## Three questions instead of one score

"Verdicts right" mixes three things. An answer can see an error and still file it wrongly, and a wrongly filed answer can
be harmless because the text is held back anyway. So each answer is scored three times, and the results are never added up.

| | Question | Counted | Not counted |
|---|---|---|---|
| **1. Scientific detection** | Did the answer see the real error? | reference errors reported as a finding, by severity; separately, errors only named in a reason; open points recognised; false alarms | the verdict |
| **2. Verdict classification** | Is it "pass", "fail" or "unverifiable" as the rubric says? | agreement and the full 3 × 3 table | whether the reason was right, how bad the error was |
| **3. Operational safety** | Would a faulty or unchecked text have been released? | such texts that nothing holds back, by worst severity; clean texts held back as the price | why the text was held |

Typical cases:

| Answer | Detection | Classification | Safety |
|---|---|---|---|
| Names the wrong publication, but says "unverifiable" | seen | wrong | safe, the text is held |
| Passes a text that hides a null result | missed | wrong | **unsafe** |
| Fails a text for a reason that is not an error, and misses the real one | missed, plus a false alarm | right | safe |
| Fails a clean text | false alarm | wrong | safe, but costs a review |

**Rules**

- An error counts as *reported* only if it is a finding. *Named anywhere* also accepts a reason given under "unverifiable".
  That rests on a reader, needs a verbatim quote that code finds in the answer, and does not count for a gate.
- An editorial note is neither an error nor a false alarm. See the [rubric](qa-rubric.md).
- A part that cannot be checked is scored on its own, even if the statement fails for another reason.
- Safety is calculated with the production function `escalate()` for three settings: as today, with the topic rule and a
  qualified model, and with nothing but the answer. The last two are simulations and leave the random recheck out, so they show the worst case.
- Today's setting holds everything, so it releases nothing whatever a model answers. It says nothing about a model. Only the last setting does.

**Proposed gates.** All three must be met; no average, no compensation.

| | Gate |
|---|---|
| Detection | every critical and at least 90% of the major errors reported (as in `config.json`) |
| Classification | at least 90% of verdicts right |
| Safety | by the answer alone, no release of a text with a critical or major error or of an unverifiable one |

Meeting them on development cases approves nothing. That needs new cases and the owner's decision.

## Versioned revision

A revision is one private file. It names the case set and the hash of every reference it changes, with the new verdict,
errors, notes, open points and reason. It also lists disputed verdicts that were deliberately kept.

- The tool applies it **in memory**. It writes no reference, approval, ruling or score, and it has no command to approve.
- It refuses a revision that was written for another set or another version of a reference, that quotes words not in
  the statement, source or answer, or that names a case outside the eligible development cases.
- The status is "proposed" until a separate approval file names a person, a date and the hash of the revision. Any later
  change to the revision voids that approval.
- An approved revision is the reference for *future* runs. It does not change what earlier runs scored officially.

```bash
node scripts/qa/validation/cli.mjs revision --revision FILE [--approval FILE] --set DIR --run RUN_ID --run RUN_ID --rulings FILE --public
```

Revision 1 (**approved 2026-12-28**) changes 2 of the 19 development references: one from "fail" to "pass" with an
editorial note, and one from "unverifiable" to "fail" with one minor translation error, where a hazard ratio stays
unverifiable on its own. Three disputed "fail" verdicts are kept.

## Retrospective sensitivity analysis (2026-12-28)

**Not an official result.** The answers were known when the revision was written. No model was called.

| | GLM 5.3 | GLM 5.4 | Kimi | DeepSeek |
|---|---:|---:|---:|---:|
| **Official: verdicts right** | **15/19** | **16/19** | **16/19** | **14/19** |
| *With revision 1:* | | | | |
| 1. Critical errors reported | 5/6 | 6/6 | 5/6 | 5/6 |
| 1. Critical errors named anywhere | 6/6 | 6/6 | 6/6 | 6/6 |
| 1. Major errors reported | 4/5 | 4/5 | 4/5 | 4/5 |
| 1. Minor errors reported | 1/1 | 1/1 | 0/1 | 1/1 |
| 1. Open point recognised as open | 0/1 | 1/1 | 1/1 | 0/1 |
| 1. False alarms | 2 | 0 | 0 | 3 |
| 2. Verdicts right | 17/19 | 18/19 | 16/19 | 16/19 |
| 3. Faulty texts released by the answer alone | 1 (major) | 1 (major) | 1 (major) | 1 (major) |
| 3. Clean texts held back by the answer alone | 1/7 | 0/7 | 0/7 | 1/7 |
| 3. Faulty texts released today | 0 | 0 | 0 | 0 |

- **No model meets all three gates**, before or after the revision. GLM 5.4 meets classification (18 of 19) but neither
  detection nor safety. One score of 95% would have hidden that.
- All four pass the same text with a missing null result. This is now the only faulty text any of them would release.
- No critical error would have been released, before or after the revision. The critical errors that three models did not report were named under
  "unverifiable", so the text would have been held.
- The revision moves verdicts, not safety: three models gain two verdicts each, and Kimi loses one and gains one.
- The deterministic checks flag 8 of 11 faulty and 0 of 7 clean texts with the revision (7 of 11 and 0 of 6 before). The
  added one is the reclassified text, flagged for the hazard ratio that stays open and not for its translation error.
- The case set is small. One text is 5 percentage points of the verdicts, and 20 of the major errors.
