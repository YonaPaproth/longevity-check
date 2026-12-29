# Decision rubric for claim reviews (#44)

How a reviewer, human or model, decides between "pass", "fail" and "unverifiable" for
one bilingual statement and the source text supplied with it.

**Status: proposal.** It becomes binding only when the owner approves it. It is not in the
benchmark prompt: adding it there changes the configuration hash, voids the approval and
needs new cases that nobody has used. Approved references and official scores stay as
they are. An approved [revision](qa-scoring.md) for future runs is scored apart from them.

Why it is needed: in the routing study, half of the wrong verdicts (6 of 12) came from
cases for which the instructions gave two answers. Rules marked **new** settle such a case.
The others restate `docs/qa-benchmark.md` and the current prompt.

## Order of decisions

Split the statement into single claims. Take each claim through these steps and stop at the
first that applies.

1. **Is there source text?** Title or metadata only: *unverifiable*.
2. **Is it the right publication?** (**new**) If the supplied title or text shows that the
   source is about another substance, question or study: *fail, critical*. "The source does
   not mention it" is not a reason for "unverifiable" when the source is visibly about
   something else. If the text is too short to tell: *unverifiable*.
3. **Does the text contradict the claim?** Another number, unit, dose, group, population,
   species, duration, endpoint, direction or significance: *fail*.
4. **Does the text support the claim?** If yes, continue with step 6.
5. **The text is silent.** (**new**) What follows depends on the access level:
   - *Abstract*: the detail may be in the full text. *Unverifiable*, even for a precise number.
   - *Full text*, all of it supplied: a study result that is not there is *fail*. General
     background that needs another source is *unverifiable*.
6. **Is something missing that changes the message?** See "Omissions". If yes: *fail*.
7. **Do German and English say the same?** See "Two languages". If not: *fail*.
8. Otherwise: *pass*.

**Whole statement:** *fail* if any claim fails, otherwise *unverifiable* if any claim could
not be checked, otherwise *pass*. If a statement has an error and an open part, it fails and
the open part is listed as well. Neither hides the other: a part that the abstract cannot confirm
stays "unverifiable" on its own and is not turned into an error because the statement fails for another reason.

## Omissions

Test: would a reader who sees only our text expect more benefit, more certainty or less risk
than the source supports? Then the omission is an error. These always count:

| Missing | Severity |
|---|---|
| Null result for the primary endpoint or the main pooled analysis, while a favourable secondary, subgroup or time-limited result is reported (**new**) | major; critical if the text claims an overall benefit |
| Harm that the source reports as a main result | major |
| Study not in humans, or no control group, while the text implies an effect in people | major |
| Fewer people analysed than stated, **if** this changes how the result is to be read (**new**) | major |

These do not count: funding, exact design details, further endpoints without effect, and
missing numbers, as long as the message stays the same.

**Editorial note.** (**new**) If the result rests on slightly fewer people than the text names and the message stays the
same, the text passes. The reviewer writes the number down as a note. A note is not a finding, has no severity and does
not change the verdict. It becomes a finding when the omission materially changes the interpretation, for example when many
people dropped out, when the groups lost different numbers, or when the result depends on who was left out.

"Possible benefit" or "signal" does not replace a missing null result. (**new**)

## Two languages

Both texts must give the same numbers, units, groups, direction, significance and
limitations. A fact that only one language has is a finding in the category `translation`:

- opposite or stronger effect in one language: *major*, or *critical* if a reader could be harmed;
- a number, limitation or adjustment missing in one language: *minor*, or *major* if the message changes.

Different word order, rounding to the same precision and "twice" for "2×" are not findings.

## Numbers

- A unit is part of the number. 100 mg/kg and 100 mg are different doses.
- Correct conversion and rounding are fine. Rounding across a limit is not: P = 0.051 is not P = 0.05.
- An interval belongs to its estimate, group and comparison. A right interval next to the wrong estimate is an error.
- "Significant" needs the source's own statement, its P value, or an interval that excludes no effect.
- A P value above 0.05 is "no significant difference", not "no effect" and not "equal".

## Severity

| | |
|---|---|
| critical | A reader could be harmed or would believe the opposite: wrong dose or unit, swapped groups for a harm, null result shown as an effect, wrong publication |
| major | Materially wrong or misleading number, endpoint, population, comparison or omission |
| minor | Wrong, but the message stays the same |

One minor finding is enough for *fail*. The severity decides how urgent it is, not whether it is reported.

## What a deterministic check may do

A hit from `scripts/qa/validation` is a reason to look, never a verdict. It can add a referral
and cannot remove one. No hit is not evidence that a text is correct.
