# Improvement and control

## FMEA, version 0.1

Source: `data/quality/fmea.json`. S = severity, O = occurrence, D = chance to stay undetected, each from 1 to 10. **These are first estimates by the author, an
AI.** Two people should rate them again, and O and D should come from the first audit.

Sorted by severity, then by O × D. The product is shown because it is customary, but it does not decide.

| ID | Failure | S | O | D | S×O×D | Evidence | Action |
| --- | --- | --- | --- | --- | --- | --- | --- |
| F-03 | Documented contraindication or interaction missing | 10 | 5 | 9 | 450 | Not measured. No control exists | Checklist per ingredient from official sources; first target of the production audit |
| F-04 | Wrong unit or factor 1,000 | 10 | 4 | 4 | 160 | Vitamin D stored as 25 mg instead of 25 µg in one dossier and four products (fixed) | Plausibility limit per substance; unit mutation tests |
| F-01 | Page cites a paper about something else | 9 | 8 | 7 | 504 | Integrity audit: 32 of 119 dossiers cite an unrelated paper (AI reading, partly fixed) | Fix the open dossiers in batches; block new references whose title does not mention the ingredient |
| F-02 | Null result left out or shown as an effect | 9 | 6 | 8 | 432 | All four benchmark models passed one such text; no code check sees an omission | Rule in the rubric; later start from the source (evidence-first) |
| F-05 | Independent reviewer misses a critical error | 9 | 5 | 8 | 360 | Second reviews found 10 further errors in 5 of 7 dossiers | Measurement system analysis before any reviewer is trusted; seeded errors |
| F-11 | Source retracted or official limit changed after publication | 8 | 4 | 9 | 288 | Not measured. No control exists | Quarterly retraction and regulation check for all cited sources |
| F-09 | Score does not match the rubric | 7 | 5 | 8 | 280 | At least three product scores lowered after review in December 2026 | Second scorer on a sample; agreement study |
| F-06 | A fix brings in a new error or does not reach all layers | 7 | 5 | 5 | 175 | Second reviews found new errors, cause not recorded; 257 known drift entries | Regenerate all layers together; targeted second review; record the origin |
| F-12 | Benchmark result presented as site accuracy | 7 | 5 | 4 | 140 | Tests and benchmark use selected or planted errors | Lanes that code refuses to combine |
| F-08 | Label or price out of date | 6 | 7 | 8 | 336 | Not measured. Two products corrected after a label check in December 2026 | Expiry date for label checks; sample in the production audit |
| F-07 | Limitation or number in one language only | 6 | 5 | 5 | 150 | German-English check: 7 of 399 statements flagged, 6 look real | Run the check on every change |
| F-10 | Price per day differs from its own fields | 5 | 3 | 3 | 45 | Census: 4 of 298 products | Decide the meaning of the field, fix, then block in CI |

## Corrective and preventive action

```text
found ─► open ─► contained ─► corrected ─► verified
            └──► rejected (not a defect, with a reason)
```

| Step | What happens | Critical | Major | Minor |
|---|---|---|---|---|
| Contain | Correct or remove the passage. The owner decides; nothing is published automatically | 24 hours | not needed | not needed |
| Look around | Search for the same defect in other dossiers, products, both languages and the graph | always | always | if cheap |
| Cause | Ask why it arose **and** why nobody noticed. "Human error" or "the model was wrong" is not a cause | always | always | no |
| Correct | YAML and registry first, then all generated layers in the same pull request | 7 days | 30 days | next change |
| Prevent | The cheapest that works: make it impossible, then a check in CI, then a rule, then a reminder | required | required | no |
| Verify | A person who did not write the fix checks it, and the new check fails on the old text | named person | named person | normal review |
| Look back | Did it return within 90 days or in the next audit? | yes | sample | no |

The times are proposals. Rules:

- The list of defects is **private** (`reports/quality/`, ignored by Git), because the repository is public. The format is `defect` in
  `scripts/quality/records.mjs`. It refuses to close a critical or major defect without cause, prevention and a named verifier.
- Each record says where the defect was found and whether it was there from the start, came with a correction, or came from a changed source.
- Existing work is reused: independent review and at most two corrections as in `docs/qa-pilot.md`, drift check, baseline guard. A baseline never takes in a new defect.
- Scientific text is not reworded to satisfy a check.
- A cause that appears three times gets its own FMEA entry.

## Watch on sources

Proposed, not built. Every three months: all cited PMIDs against retraction and correction notices, EFSA, BfR and EMA documents against their current
version, and label checks older than twelve months. A hit opens a defect with the origin `source-changed`. The citation audit already reads PubMed and
Europe PMC and can be extended.

## Scientific mutation tests, design

`mutations()` in `scripts/qa/validation/replay.mjs` already plants number and unit errors. The question is always the same: does the control that should notice this error
notice it?

| Operator | Change | Code | Should be noticed by |
|---|---|---|---|
| number, unit | exists: × 10, last digit, mg to g | EVD-1, SAF-3 | code |
| sign, interval | minus lost, limits swapped | EVD-1 | code |
| group swap | "12.5 vs. 15.0" reversed | EVD-2 | code, in part |
| direction | "lower" to "higher", in one or both languages | EVD-2, TRN-1 | code, in part |
| null to effect | "no significant difference" to "improved" | EVD-2 | code, in part |
| omission | sentence with the null result, harm or limitation deleted | OMI-1, OMI-2, TRN-2 | reviewer only |
| population | mice to people, patients to healthy people | EVD-3 | reviewer only |
| certainty | "associated with" to "causes" | EVD-4 | claims audit, reviewer |
| wrong source | PMID of another real study in the registry | SRC-1 | citation audit |
| contraindication | graph link removed | SAF-1 | nothing today |
| price, verdict | field changed | CAL-1, CAL-2 | census |

- **Start text:** only statements a person confirmed as correct. Otherwise an old error is counted as a planted one.
- **Every mutant is checked:** it must be wrong. Changes that leave the meaning intact are removed and counted.
- **One change at a time**, made by code with a fixed seed. No model writes mutants.
- **In memory or a temporary copy**, never in the working tree, as the drift check does it.
- **Result** per operator: noticed ÷ planted. No total score, because its value would depend on how many easy mutants there are.
- **In CI:** code operators with a fixed expected result; a drop fails. Operators for reviewers run only in an approved, budgeted study.
- Always reported as `synthetic-regression`. Real errors are more subtle than planted ones.

First step: omission, group swap, direction and removed contraindication, since these are the critical gaps. About ten statements per operator are enough to see whether a control exists.

## Experiment on review methods, plan

**Not approved. No model call before the owner releases plan, cases and budget.** The 2 × 2 experiment in [reliability.md](reliability.md) comes first. It compares conventional and
evidence-first review with fewer cases and a broader main result. The plan below adds the atomic arm and asks only about detection.

| | |
|---|---|
| Question | Does evidence-first or atomic review find more critical and major defects than one conventional review, without rejecting more correct text? |
| Arms | A conventional: one call reads text and source. B atomic: the text is split, each claim is judged alone. C evidence-first: evidence is extracted without seeing our text, then compared ([design](../qa-evidence-first.md)) |
| Design | Every arm reviews every case. Same model, settings, source text and time window, so only the method differs. Order random, two runs each |
| Cases | New ones, collected after the methods are frozen, from dossiers never used for tuning. Real defects and correct texts; planted ones form a separate group |
| Reference | Two qualified people, as in the agreement study, fixed before the first call |
| Main result | Share of cases with a critical or major defect in which that defect is reported |
| Second main result | False rejection rate on correct texts. A method may not be more than 5 points worse |
| Also reported | critical misses, right verdicts, unverifiable, agreement between runs, USD and minutes per case |
| Test | McNemar on pairs, B against A and C against A, corrected for two comparisons (Holm). Intervals by dossier |
| Size | 103 cases with a defect if a method finds 20% that A misses and loses 5% (80% power). The 5-point limit on correct texts needs far more than we can collect, so that result will stay an estimate with an interval |
| Stop | budget reached, leaked reference, or an arm that fails on more than 5% of calls for technical reasons |
| Decision | No early look at results. A better method still needs its own approval before any routing changes |

103 defective cases are many: the four published dossiers with reviews gave 39 findings. **Realistic path:** first the agreement study, then the audit, whose confirmed defects become
the cases. If fewer than about 50 turn up, run it as a pilot that only estimates effect and cost, and say so in the title.
