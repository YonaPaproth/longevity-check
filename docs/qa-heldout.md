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
command compares its copy of the freeze and of the public draw record with the main branch of the project itself, not of a fork,
and refuses to open the sample if anything differs.

## Statements

A statement is left out before the start, by code, if

1. it is on the private list of statements that the owner decided to correct before the test, or
2. its source does not fit into one request of a tested model.

If a statement changed since the draw in another way, the frozen version counts. Only the numbers of these cases are shown.
Nothing is redrawn or replaced. Each result names how many statements were left.

## Order

1. **Two blind reviews.** One reviewer from Anthropic and one from OpenAI answer every packet, each in fresh sessions without
   memory, tools, repository or project files. Each answer is saved unchanged as `PACKET-anthropic.json` or `PACKET-openai.json`.
   Its receipt is noted before it is read, and the first one counts, even if it is unusable: then the owner settles the
   statements. Only a code fence around the JSON is removed. A session that says it has seen the statements and gives no answers
   is no submission: its file is kept under `answers/declined`, and a new session can take the packet. The same holds for step 2.
2. **Check.** The other provider checks each finding. The checker sees neither author nor severity. An unusable check is noted like
   an unusable review, and the owner decides without it.
3. **Decision.** The owner decides on every finding and its severity. If a statement has no confirmed error and the two
   reviewers do not both say "pass" or both say "unverifiable", the owner settles that too. The owner also looks at every
   agreed statement about safety and at a random quarter of the other agreed ones; the hash of the freeze decides which. An
   error found this way, which nobody had reported, is recorded as "fail" with a severity. A confirmed finding contradicts the
   outcomes "pass" and "unverifiable"; such a statement stays open. Each finding counts by its own decision.
4. **Lock.** No tested model is asked before both providers have answered every packet, every finding was checked, every
   statement has a reference and the decision file names the owner. Then the computed references, all submissions, checks and decisions are fixed. The command
   refuses to continue if any of them changes, or if the lock is gone after a call was started.
5. **One run.** Each tested model answers every statement twice. A completed call is never repeated. A call that was started but
   left no complete answer, for example after a crash, is asked again only with `--retry-lost`, for both models alike: nobody has
   seen its answer. The remains of a half-saved answer are set aside unread; an answer that was saved completely counts. Each
   live run and each such retry needs the owner's approval. `retries.json` records it with the calls and the reason, and the
   result shows their number, price and time, which are in no gate.
6. **New findings.** Every finding of a tested model is checked by one of the two providers. One that fits no error of the
   reference also needs the owner's decision. If confirmed, it is added as an error. It can add to a reference and never lowers one.
   The result says "undecided" until all of this is complete.

## Counting

- An error is what a person confirmed. Its severity is the person's.
- A tested model found an error if its finding was put into the same group. Two of three signs have to agree: the words of the
  statement, the words of the source, the category. A checker or the owner can join two groups with `same_as`. A finding of a tested
  model joins the error it fits best and never makes one error out of two of the reference.
- A rejected finding is never in the group of an error. A finding of a tested model that resembles a rejected one needs its own decision.
- The pair found an error if either model did. The pair releases a statement only if both say "pass".
- An answer that is malformed or quotes words that are not in the source finds nothing and releases nothing. It counts as not
  passed, and its findings are not used at all. The same holds for a call that the provider answered with an error or not in time, and for an answer
  without proof that the named model gave it through the Token Pass with zero retention. None of them is asked again. A missing answer leaves the
  result undecided.
- The first answer of each model is scored. The second one counts for releases, valid answers, quotes and time only.
- An error that only the owner saw counts as missed. If a tested model reports that very error, the owner marks its finding with
  `owner_error`: it counts once, as found, with the severity the owner gave before. Any other finding in that statement is separate.
  The mark is refused, and the finding stays open, unless the owner had recorded such an error for the statement.
- A statement with an open point stays one, also if a tested model adds an error to it: the point is recognised only if the pair says
  "unverifiable".
- A finding that a person rejected is a false alarm, whatever severity the model gave it.
- The price is the list price of the first answers of both models, divided by the number of statements.
- A call that reported no use, for example after a timeout, has no known price. It lies between zero and the amount reserved for it.
  The gate is met only if the highest possible price meets it, and missed only if the lowest possible one misses it. Otherwise the
  result is undecided. One unknown answer time leaves the result undecided.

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
| undecided | a reference, check, decision, answer, price or time is missing | finish it; nothing is concluded |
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
pnpm qa:round NAME --live --retry-lost "WHO, WHEN, WHY"   # only after a crash
```

## Limits

- The reviewers and the person may know the public pages or articles. A reviewer states whether it has seen a statement; code
  cannot prove it.
- If the catalog entry of a tested model changes after the sample was opened and before the run, the command refuses to run. Going on
  then needs its own reviewed change.
- Two reviewers can miss the same error. Such an error is missing from the reference and helps every tested model.
- One statement of 36 is 3 percentage points. With few critical errors, finding all of them proves little.
- Safety sections, product pages and running text are not part of the sample.
