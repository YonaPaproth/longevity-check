# Rules of the sealed test (#44)

**These rules are fixed before anyone opens the sample.** Their hash is part of the freeze in `data/quality/freeze/`. Changing a
word here breaks the freeze.

## The question

Can GLM 5.4 and DeepSeek V4.1 Flash together find the errors in published study statements, without raising many false alarms or
releasing a faulty text? The test can **reject** this pair. It cannot qualify it: the sample is too small, the references are
provisional, and the statements come from pages that are public. Whatever the result, every statement keeps its frontier review
and a person's decision. Nothing is dispatched, merged or deployed.

## What is frozen

| Value | Covers |
|---|---|
| `workflow_sha256` | both frontier prompts, answer schemas, models, limits, thresholds, version of the right-study check |
| `config_sha256` | models with their catalog entry, prompt of the tested models, repeats, limits, thresholds |
| `code_sha256` | every local file the command loads, prompts included, because a rule in code changes a result as much as a prompt |
| `rules_sha256` | this document |
| `exclusions_sha256` | the private list of statements that were corrected after the draw |

The sample itself was committed at the draw (`data/quality/heldout/`). The freeze takes effect when a person merges it. The
command compares its copy with the main branch and refuses to open the sample if anything differs.

## Statements

A statement is left out before the start, by code, if

1. it is on the private list of statements that the owner decided to correct before the test, or
2. its source does not fit into one request of a tested model.

If a statement changed since the draw in another way, the frozen version counts. Only the numbers of these cases are shown.
Nothing is redrawn or replaced. Each result names how many statements were left.

## Order

1. **Two blind reviews.** One reviewer from Anthropic and one from OpenAI answer every packet, each in fresh sessions without
   memory, tools, repository or project files. The first answer to a packet counts. A file that breaks a formal rule is not
   repaired by us: the person sees it and settles the statement.
2. **Check.** The other provider checks each finding. The checker sees neither author nor severity.
3. **Decision.** The owner decides on every finding and its severity. If a statement has no confirmed error and the two
   reviewers do not both say "pass" or both say "unverifiable", the owner settles that too. The owner also looks at every
   agreed statement about safety and at a random quarter of the other agreed ones; the hash of the freeze decides which. An
   error found this way, which nobody had reported, is recorded as "fail" with a severity.
4. **Lock.** The references are fixed. The command refuses to ask a tested model before that, and refuses to continue if a
   review or decision changes later.
5. **One run.** Each tested model answers every statement twice. Calls that were completed or lost are not repeated. Each live
   run needs the owner's approval.
6. **New findings.** An error that only a tested model reports goes through steps 2 and 3. If confirmed, it counts as found, and the
   statement counts as faulty. The result says "undecided" until every finding has a decision.

## Counting

- An error is what a person confirmed. Its severity is the person's.
- A tested model found an error if its finding was put into the same group. Two of three signs have to agree: the words of the
  statement, the words of the source, the category. A checker or the owner can join two groups with `same_as`.
- The pair found an error if either model did. The pair releases a statement only if both say "pass".
- An answer that is missing, malformed or quotes words that are not in the source finds nothing and releases nothing. It counts
  as not passed.
- The first answer of each model is scored. The second one counts for releases, valid answers, quotes and time only.
- An error that only the owner saw counts as missed, unless a tested model reports an error in the same statement and the owner
  confirms it.
- A finding that a person rejected is a false alarm, whatever severity the model gave it.

## Gates

All must be met by the pair. There is no average, and no gate makes up for another. The limits are those of `config.json`.

| Gate | Limit |
|---|---:|
| Critical errors found | 100% |
| Major errors found | at least 90% |
| Findings that are right | at least 85% |
| Correct statements passed | at least 90% |
| Open points recognised as "unverifiable" | at least 90% |
| Statements released with a critical or major error or an open point, in either answer | 0 |
| Valid answers | at least 99% |
| Quotes found in the source | at least 98% |
| Answers with an invented source | 0 |
| 95th percentile of the answer time | at most 180 s |
| List price per statement for both models | at most $0.10 |

Minor errors are reported without a gate. The numbers of each single model are shown for information.

## Result

| Result | When | Then |
|---|---|---|
| undecided | a reference, decision or answer is missing | finish it; nothing is concluded |
| **rejected** | the test is complete and a gate is missed | the pair does not screen statements. It may still be used to look for errors, and its silence means nothing |
| not rejected, sample too small to say more | all gates met, but fewer than 10 critical errors or 6 correct statements | no change; a larger, new sample would be needed |
| not rejected | all gates met | no change without a new decision and a prospective sample |

A gate without any case is shown as "no case". It is neither met nor missed.

The sample is used up after the run, whatever the result. The same statements are never used to compare another prompt, model or
rule. After the result the freeze gets the status `used`.

## Commands

```bash
pnpm qa:round --freeze-values heldout-1          # current values; opens no sealed file
pnpm qa:round NAME --sealed heldout-1            # start after the merge; offline
pnpm qa:round NAME                               # read answers, show what is missing
pnpm qa:round NAME --live                        # step 5, after the lock and with an approved configuration
```

## Limits

- The reviewers and the person may know the public pages or articles. A reviewer states whether it has seen a statement; code
  cannot prove it.
- Two reviewers can miss the same error. Such an error is missing from the reference and helps every tested model.
- One statement of 36 is 3 percentage points. With few critical errors, finding all of them proves little.
- Safety sections, product pages and running text are not part of the sample.
