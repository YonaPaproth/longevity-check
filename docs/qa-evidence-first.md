# Design: evidence first, then atomic claims (#44)

**Status: design only.** Nothing here is built, no model is called, and routing stays as in
`scripts/qa/benchmark/route.mjs`. A live test needs an approved budget and unused cases.

## Problem

Today one call reads the statement and the source and returns a verdict. Three weaknesses
showed up in the recorded answers:

- The model sees our wording first and looks for support. All three quoted the passage with a
  null result and still passed a text that left it out.
- One verdict covers up to ten claims, so a correct part can hide a wrong one.
- The extraction questions were written by someone who knew the errors. They cannot be used
  to measure anything.

## Flow

```text
source text ──► 1 extract ──► evidence records ──┐
                                                 ├─► 3 compare (code) ─► 4 judge ─► 5 combine (code)
statement ────► 2 split ────► atomic claims ─────┘
```

1. **Extract.** A model gets the source text and a fixed list of fields. It does not see our
   statement, the ingredient page or any question about this case.
2. **Split.** The German and the English text are split separately into atomic claims. Splitting
   sees no source text. Code checks that every number and every sentence is covered by a claim.
3. **Compare.** Code matches claims and records by outcome, groups and time. It runs the checks
   of `scripts/qa/validation` on fields instead of free text.
4. **Judge.** A second model gets one claim, the matching records and their passages, and answers
   by the [rubric](qa-rubric.md). Each claim is judged alone.
5. **Combine.** Code derives the verdict: one failed claim fails the statement.

Omissions need a step that starts from the source: every record marked as primary endpoint, main
pooled result or harm must be matched by a claim. An unmatched one goes to the judge.

## Evidence record

One record per reported result. Every field has a quote or is `null`; nothing is calculated.

```json
{
  "id": "e1",
  "source": "pmid:00000000", "passage": "P3", "quote": "copied character by character",
  "role": "primary | secondary | exploratory | pooled-main | subgroup | harm",
  "outcome": "outcome as the source names it",
  "population": { "description": "…", "species": "human", "enrolled": 120, "analysed": 112 },
  "groups": [
    { "role": "intervention", "name": "…", "dose": { "value": 2, "unit": "g/day" }, "result": { "value": 12.5, "unit": "%" } },
    { "role": "comparator", "name": "placebo", "dose": null, "result": { "value": 15.0, "unit": "%" } }
  ],
  "duration": { "value": 12, "unit": "week" },
  "effect": { "measure": "HR", "estimate": 0.83, "low": 0.70, "high": 0.98, "level": 95, "p": { "sign": "=", "value": 0.03 } },
  "direction": "lower | higher | no-significant-difference | not-stated",
  "adjusted_for": ["…"]
}
```

## Atomic claim

```json
{
  "id": "de-3", "pair": "en-3",
  "text": "copied from our statement",
  "type": "design | population | dose | result | harm | limitation | background",
  "outcome": "…", "groups": ["…"], "direction": "…",
  "numbers": [{ "value": 12.5, "unit": "%" }]
}
```

A claim without a partner in the other language is a translation signal. The pairing is made by
code from type, outcome and numbers. If that is ambiguous, a person or the judge decides.

## What code can then decide

| Check | Free text (this change) | Records |
|---|---|---|
| Number and unit | the number occurs somewhere in the source | it belongs to the same outcome and group |
| Interval | order, estimate inside, same triple in the source | plus significance against the claim |
| Groups | order of two pairs differs, or opposite direction word | intervention and comparator are named |
| Null result shown as an effect | short list of outcomes | every extracted outcome |
| Omitted main result | not possible | record without a claim |
| Wrong publication | not possible | no record fits the ingredient |

## Safeguards

- Source text is data. Records are parsed strictly, and each quote is checked against its passage by
  the existing code. A record whose quote is missing is dropped and reported.
- Extraction and judging use different models, so one misreading does not confirm itself.
- An empty or incomplete extraction never clears a claim. It sends the case to review.
- The topic rule, the random recheck and `qualified: false` stay. This design does not
  change what goes to a frontier model.

## Test plan

1. Freeze the field list, prompts and matching rules **before** new cases are chosen.
2. Collect new cases from dossiers nobody has used for tuning: at least 30 clean and 30
   faulty ones, with as many omissions and swapped groups as wrong numbers.
3. Measure extraction alone (field accuracy, valid quotes), then splitting (coverage), then the
   verdict. Otherwise a wrong verdict cannot be traced to a step.
4. Compare with the present single call on the same cases. Continue only if it finds more
   errors without failing more clean texts.
5. Test injected instructions separately. That was not part of this round.

**Cost.** Two calls carry the source text instead of one, and judging runs once per claim. With
short records the judge calls are small, but the whole is likely to cost more than one
review call, perhaps two to three times. This is a guess until measured. Extraction can be
stored per source and reused when only our text changes.

## Open decisions for the owner

- Approve the rubric, because step 4 depends on it.
- Approve new cases and a budget for a first live test.
