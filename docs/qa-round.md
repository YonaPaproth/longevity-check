# One review round in shadow mode (#44)

**Status: shadow mode.** A round approves, merges, deploys and changes nothing. Every statement goes to a frontier review
and every finding to a person. Results about real statements are private and stay below `reports/`, which Git ignores.

```bash
pnpm qa:round NAME --dossiers magnesium,kreatin     # start; offline
pnpm qa:round NAME                                  # resume, read new answers, show what is missing
pnpm qa:round NAME --live                           # ask the two low-cost candidates; needs an approved configuration
```

`--statements a#1,b#2` selects single statements. `--set DIR --commit SHA` takes over a development set that is already
frozen. The command is always the same; the files decide what is left to do.

## What happens

| Step | By | Result in `reports/qa-rounds/NAME/` |
|---|---|---|
| 1. Audit and evidence | code | `round.json`, `set/`: statements as committed, frozen source texts, audit signals, marks of the right-study check |
| 2. Two independent answers | GLM 5.4, DeepSeek V4.1 Flash | stored by `qa:benchmark` |
| 3. Blind review of **every** statement | frontier model, in a fresh session | `packets/review-*.md` out, `answers/*.json` in |
| 4. Check of each finding | another provider | `packets/verify-*.md` out, `answers/*.json` in |
| 5. Comparison | code | `report.md`, `report.json`, `reviews.json` |
| 6. Decision | a named person | `decision-packet.md`; `decisions.template.json` becomes `decisions.json` |
| 7. Correction tasks | code | `corrections.json`, an interface only |

Each packet file holds its prompt and data, so one file can be given to a chat without access to anything else. Step 4
starts for a statement only after all first answers are in. The checker sees neither author nor severity of a finding.

## Rules in code

**Binding.** Each review carries commit, claim hash, evidence hash, prompt version with hash, and model. The claim is the
German and English text together with the linked publication.

- If the published claim changes, its reviews, checks and decisions stop counting. They stay on file.
- A new commit that leaves the claim alone invalidates nothing. A claim that only moves in its dossier stays valid.
- A changed prompt, schema, model pin, limit or threshold ends the round (`workflow-changed`). Start a new one.
- Statements are read from the commit, not from the working tree.

**Resuming.** A stored answer is found by the hash of configuration, case and model, so it is never requested again. A call
that started but left no answer counts as `lost`: it stays open and is not repeated, because it may have been charged.
Packets are never rebuilt. The same files always give the same report.

**Interpretation.** A quote that exists can still be misread. A frontier review therefore compares population, intervention,
comparator, endpoint and statistics one by one, with a quote from both sides. Code rejects an answer that leaves one out,
or passes a part that could not be checked. A number called a match
but missing from the quote becomes a warning, and so does an aspect that is called a match and faulted at the same time: a finding
with a real quote always reaches a person. The checker then judges for each finding whether these five were read right.
Code can only test that a reading is complete and consistent. **Whether it is right is decided by the independent checker
as a proposal, and by a person for good.** The low-cost candidates keep the prompt they were measured with, so they give no
such table; their findings go through step 4 like all others.

**Right study?** With supplied evidence, a reviewer compares a text with the linked paper and easily overlooks that the text
means *another* paper. Correcting the text would then be the wrong repair. So the question is asked twice, independently:

- Code (`scripts/qa/round/study.mjs`) compares what identifies a study: `title-differs`, `author-differs`, `year-differs`,
  `topic-missing`, `names-another-study`, `design-differs`, `species-differs`, `result-contradicts`, `numbers-from-elsewhere`.
  Two marks, or another title, count as "probably another study"; one mark is a reason to look.
- The blind reviewer answers `right_study` with `yes`, `doubtful` or `no`, without seeing the marks. `no` needs a finding.

Both only raise a question. These statements come first in the decision packet, and a person settles which study is meant.
Silence proves nothing: a related paper by the same authors with similar numbers passes. An abstract often lacks numbers
that the full text has, so `numbers-from-elsewhere` is the weakest mark.

**Single findings.** Two findings count as the same error if at least two of three signs agree: the words of the statement,
the words of the source, the category. A German and an English quote count as the same words if they hold the same numbers.
The report shows for each finding who reported it, who missed it, each severity and the result of the check. Equal outcomes do not hide different reasons.

**No consensus as truth.** Agreement is counted and never turned into a result. `severity` and `verified` come only from
`decisions.json`. "Nothing reported" is not "approved".

**Sealed samples.** At the start code compares the chosen statements with the private list of every sample in
`data/quality/heldout/` and leaves matches out, printing only their number. If a list is missing, the round does not start.
Sets that are not development sets are refused. A sealed sample opens only with `--sealed ID`, and only if everything still is as
in its freeze, which a person has merged: see [the rules of the sealed test](qa-heldout.md). `workflow_sha256` covers both prompts, the
version of the right-study check, the answer schemas, models, limits and thresholds. The freeze also covers the code.

## Measures

| Measure | Source | If unknown |
|---|---|---|
| Human time | `minutes` in `decisions.json` | not recorded |
| Model latency, tokens, list price, amount taken from the pass | each stored answer | `null` |
| Paid amount | change of the paid balance in the runs used | `null` |
| Retrieval success | statements with an abstract or full text | |
| Frontier time, tokens and cost | what the reviewer reports | `null`, never estimated |
| Cost per verified finding | low-cost models, divided by findings **confirmed by a person** | `null` until there is one |

Costs cover statements that are still current. The ledger of `qa:benchmark` holds the total.

## Correction loop: interface only

`corrections.json` has one task per statement with findings confirmed by a person. `scripts/qa/round/correction.mjs` fixes
the rules for a later loop and is not called by anything:

- at most two corrections,
- after each one a review of the whole new statement by another provider than the one that wrote it,
- bound to the hash of the new text,
- after success a person approves, after two failures a person takes over.

## Provisional references for a held-out sample

Two frontier reviewers from different providers answer the same `review` packets, each in a fresh session, with
[`review.md`](../scripts/qa/round/prompts/review.md). This happens only after workflow and criteria are frozen. The result is
provisional: it can reject a workflow, but it cannot qualify one. Order, rules and gates: [qa-heldout.md](qa-heldout.md).

## Limits

- A reviewer states provider, model and whether the statements were known. Code cannot prove either.
- Grouping findings is a proposal. A checker can join two groups with `same_as`; a person decides on each finding.
- Without PubMed metadata the automatic audit runs its offline checks only. `--audit FILE` takes a complete result.
