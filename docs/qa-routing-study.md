# Offline routing-policy experiment (#44)

Question: which way of combining cheap models would send fewer claims to a frontier
review, what would slip through, and at what frontier price would it pay?

The experiment replays recorded answers to the 19 approved development cases. It makes
no call and changes no reference, threshold or production rule. (What it opens: see
"Input integrity".) `scripts/qa/benchmark/route.mjs` stays the only routing
policy; the experiment calls it. A result approves nothing. The earlier comparison of
model pairs is a separate record.

```bash
node scripts/qa/routing-study/cli.mjs --set reports/qa-benchmark/set-3 --run RUN_ID --run RUN_ID --rulings FILE --public
```

Without `--public` the output names cases and belongs in an ignored directory.

## Input integrity

- Case and reference files are chosen from the manifest. Each has to match its manifest hash,
  and each reference has to be written for exactly the case it is used with.
- The name of a result file is the hash of its request (configuration, track, case, model, repeat).
  The experiment calculates the names for the eligible cases and opens only those. Results of
  held-out, quarantined or injection cases, other models and older case versions stay unopened.
  What an opened file says about case, model and version must fit its name.
- The run manifest is opened. It lists case IDs and hashes of the whole run, but no text, answer or label.
  `approvals.json` and the rulings file are read whole; rulings are keyed by hash.
- *Input fingerprint* covers cases, references and answers. *Experiment fingerprint* adds the
  rulings, causes, routing configuration and gates, options, thresholds, model roles and a hash of the code. Two outputs
  with the same experiment fingerprint come from the same experiment.

## Architectures

| Name | Models | A case is cleared if |
|---|---|---|
| `current` | GLM | the production rules raise no reason |
| `kimi` | Kimi | the same rules raise no reason |
| `semantic` | GLM, Kimi | the same rules raise no reason for either, and verdict, numbers and evidence agree |
| `numeric` | DeepSeek, Kimi | the same rules raise no reason for Kimi, and the numeric check finds nothing |
| `majority` | GLM, Kimi, DeepSeek | at least two usable answers pass; one dissenting answer is overruled |

An answer that is missing, invalid or cites text that is not there never clears a case.
A reported error or an open point always goes to the frontier, except where a majority overrules it.

- **Evidence agreement** compares words, because no model may judge it here. Two quotes
  support each other if they come from the same source and share at least half of the
  shorter quote's words. Half of the shorter evidence list must be supported.
  Both answers must have the same extraction keys, and each number must match in both directions, with unit and sign. The
  threshold was fixed before the first run; the output shows other values too.
- **Numeric check.** Each number in the German or English statement has to occur in the
  source text, and each value DeepSeek extracted needs a quote that shows it. It compares
  digits only. It does **not** notice a reversed sign, milligram instead of microgram, swapped
  treatment arms, or a right number given for the wrong endpoint or comparator. Tests pin these gaps.
- **`--keyed`** also expects each extracted value in the statement. This is optimistic:
  the extraction questions were written by someone who knew the errors, so they point at them.

What the recordings cannot show for `numeric`: DeepSeek did a full review, not only an
extraction, and Kimi did not see its numbers. The cost is therefore an upper bound.

## Gates

| Gate | Always to the frontier |
|---|---|
| `production` | everything, because no model is qualified |
| `topics` | all high-risk topics of the current policy |
| `hard` | only safety, contraindication and dose |
| `signals` | no topic |

`hard` and `signals` are simulations that show what the topic rule contributes. They are
not proposals. Every gate keeps the referral of cases without source text.

## Measures

- *False clearance*: a case cleared although its reference is not "pass".
- *Critical missed by screen*: no model names the critical error (for a majority: fewer than two do).
  The error can still reach the frontier. *And cleared* counts those that do not.
- *Break-even*: screening cost divided by cleared cases. Below that price per frontier
  review, sending everything to the frontier is cheaper. "With recheck" keeps the random
  recheck of 20% of cleared cases as an expected share.
- *Topic first*: the gate is known before any model is asked. A router that applies it first pays
  only for cases that could still be cleared. The plain figures assume every case is screened,
  as in the benchmark, which also gives a second opinion on the referred cases.
- False clearances are counted before the random recheck, which would catch some of them.
- Costs are list prices recorded with the answers. A frontier review is assumed to be
  right, because no frontier answers are recorded.
- *Causes* (`--causes FILE`) are a reader's judgement. The tool checks that each wrong
  verdict has exactly one.

## Limits

- 19 cases, 6 of them clean. The policies were chosen after the answers were known.
- Zero critical clearances among 6 critical errors is still compatible with a true rate of 39%.
- A third of these cases is clean. In real use the share differs, and break-even with it.
- Injection resistance was not tested.
