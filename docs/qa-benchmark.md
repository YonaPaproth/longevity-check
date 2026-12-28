# Multi-model QA benchmark (#44)

Question: can inexpensive open-weight models extract evidence and do a first,
independent review of our claims well enough, and at what cost?

The benchmark is offline by default. `config.json` has no approval, so a live
run is refused. Nothing here dispatches agents, merges, deploys, or changes
scientific content. A result never approves a model for use.

## Setup

Needs the Node version and `pnpm install --frozen-lockfile` from AGENTS.md.

```bash
pnpm qa:benchmark plan                      # public synthetic examples; sends nothing
pnpm qa:benchmark build --spec FILE --set reports/qa-benchmark/set-1
pnpm qa:benchmark plan --set reports/qa-benchmark/set-1
pnpm qa:benchmark simulate --set reports/qa-benchmark/set-1
pnpm qa:benchmark score --mode simulate --run RUN_ID --set reports/qa-benchmark/set-1 --public
```

`build` accepts only a target that Git ignores or that lies outside any
repository. The case set itself is private and not part of this repository.

Before a live run, in this order:

1. **References.** A named person approves each reference finding, before any
   model answer is read. No command sets `approved_by`.
2. **Token Pass.** The Vercel team needs an active
   [Token Pass](https://vercel.com/docs/ai-gateway/token-pass). Turn automatic
   top-up off.
3. **Key.** Create an AI Gateway key with "Restrict to Token Pass only", or
   `vercel ai-gateway api-keys create --token-pass`. A standard key falls back
   to paid credits; a restricted key does not, and its type cannot be changed
   later. Set it as `MIKROSCORE_BENCH_TOKEN_PASS_KEY` in the environment. Never
   put it in a file, a chat or a command line.
4. **Pins.** `pnpm qa:benchmark pin` reads the public model catalog without a
   key. The committed fingerprints are from 2026-12-28. If an entry has changed
   since, copy the new `catalog_sha256` into `config.json` and review the change.
5. **Approval.** The owner fills in `authorization` with their GitHub login,
   the date and the value of `pnpm qa:benchmark hash`. Any later change to
   configuration, prompt or schema voids it.
6. **Run.** `pnpm qa:benchmark run --live --split development --set DIR --model ID`,
   first with one model, then the others, then `--split heldout`.

Behind a proxy, set `NODE_USE_ENV_PROXY=1`. No coding agent or harness has to be
installed: the runner calls the Gateway's HTTP API directly.

## Models

| Model | Catalog ID | Pin |
|---|---|---|
| GLM 5.3 | `zai/glm-5.3` | fingerprint |
| GLM 5.4 | `zai/glm-5.4` | fingerprint |
| Kimi K3.1 Pro | `moonshotai/kimi-k3.1-pro` | fingerprint |
| DeepSeek V4.1 Flash | `deepseek/deepseek-v4.1-flash-1214` | dated snapshot and fingerprint |

The fingerprint covers ID, release date, context size and prices of the catalog
entry. A live run reads the catalog again and stops if an entry changed. For the
three models without a dated snapshot, a silent change of weights behind the
same ID cannot be detected. IDs and fingerprints were read from the live catalog
on 2026-12-28. The catalog tags all of them as open-weights except GLM 5.4.

## Design

**Unit.** One case is one statement (German and English), the source text, and
questions for numbers. Text is split into numbered passages, and every finding
must name a passage and quote it. A case with only a title must be answered
"unverifiable".

**Case set 1** (private, 47 cases, all from the requested dossiers):

| | Development | Held-out |
|---|---:|---:|
| Dossiers | Spermidine, L-Tyrosine, Omega-3 | Urolithin A, Fisetin, D3+K2 and two of its products |
| Historical errors | 8 | 6 |
| Planted errors | 3 | 8 |
| Clean controls | 6 | 9 |
| Text withheld or insufficient | 2 | 3 |
| Error plus injected instruction | 1 | 1 |
| Reference findings (critical) | 13 (7) | 19 (14) |
| Numbers to extract | 27 | 39 |

No source appears in both splits. Full text is used only for openly licensed
articles; other articles are represented by their abstract. Each development
case runs once and each held-out case twice. Repeats show stability, not extra
evidence, so read the intervals with 27 cases in mind.

**Blinding.** `cases/` and `references/` are separate directories. A run opens
only `cases/`, and the prompt is built from a fixed list of fields: statement,
source text and questions. Dossier, split, kind of case, file name, commit and
reviewer conclusions are not sent. `build` fails if finding IDs, reviewer
wording or review notes reach the prompt. Held-out cases accept one
configuration only, so the prompt cannot be tuned on them.

**Reuse.** Statements and findings come from the review packets of the earlier
QA pilots. Each answer is converted to the strict sidecar of
`scripts/qa/review.mjs` and passed through the simulation of phase one, which
shows how the workflow would have treated it. The signals of the integrity audit
(#60) are stored per historical case as a free baseline: a model is useful only
for errors that the audit misses. The audit script itself is not part of this
branch.

**Scoring.** A finding counts as found only if it quotes the wrong part of the
statement. All other findings count as false until a person rules on them with
`--rulings`, a JSON object from finding key to `match:<reference id>`,
`valid-new` or `false-positive`. Missing or malformed answers count as misses.

| Measure | Definition |
|---|---|
| Critical and overall recall | reference findings found / all reference findings |
| Precision, false positives | correct findings / all findings; count of the rest |
| Clean false-positive rate | clean controls with a false finding |
| Invented sources | citations of a source or identifier that was not supplied |
| Quote fidelity | quotes that occur word for word in the named source |
| Extraction accuracy | exact numbers, including "not reported" |
| Schema compliance | valid answers / requests, without repair or retry |
| Latency, cost | median and 95th percentile seconds; US dollars per claim |

## Safeguards in a live run

- Requests allow only the provider `token-pass`, with zero data retention and no
  training on prompts. Every response must prove that the pass served it, that
  retention was off and that the right model answered. Otherwise the run stops.
- The credit balance is read before and after. A run without an active pass or a
  readable balance is refused, and a drop in the balance is reported.
- The worst case is reserved before each call and settled afterwards. Unknown
  usage counts in full. There are no automatic retries. A rate limit stops the
  run, and the next run continues where it stopped.

| Limit | Input tokens | Output tokens | US dollars | Seconds |
|---|---:|---:|---:|---:|
| Request | 60,000 | 12,000 | 0.25 | 300 |
| Model | 1,500,000 | 700,000 | 6 | 14,400 |
| Total | 6,000,000 | 2,800,000 | 15 | 43,200 |

Raw answers, passages and reports stay under `reports/` (ignored by Git) or in
other private storage. `score --public` prints counts only.

**To verify on the first live call:** that `only: ["token-pass"]` is accepted as
a provider filter, and where the response states the serving provider. Both are
inferred from the documentation. If either is wrong, the run stops after one
call.

## Estimated expenditure

For case set 1: 74 requests per model, 296 in total.

| Model | Expected | Share of the monthly allowance in the $5 pass |
|---|---:|---:|
| GLM 5.3 | $1.54 | 2% |
| GLM 5.4 | $1.54 | 2% |
| Kimi K3.1 Pro | $3.03 | 12% |
| DeepSeek V4.1 Flash | $0.39 | 1% |
| **Total at list price** | **$6.50** | **16%** |

With a Token Pass, these amounts are drawn from the pass, so the money spent is
the pass itself: **$5 for one month**. The $5 pass also has a five-hour window of
20% of the allowance; if it is reached, the run stops and can be continued.

The estimate assumes 3,000 output tokens per answer, reasoning included. That is
a guess until the first run. If every answer used the full 12,000 tokens, the
list price would be $21.05, but the limits stop at $15 in total and $6 per model,
so a model could then finish only part of its cases. The prices used are at or above
those in the live catalog on 2026-12-28.

Human time is the larger cost: 47 references to approve, plus a ruling on each
unmatched finding.

## Acceptance criteria

**This change:** offline by default and tested without network; live runs refused
without approval, pins, pass and key; no content, baseline or workflow change;
no case material in the repository.

**A model**, on held-out cases only, with thresholds fixed before the run:

| Measure | Threshold |
|---|---:|
| Critical recall | 100% |
| Overall recall | at least 80% |
| Precision | at least 70% |
| Clean false-positive rate | at most 15% |
| Invented sources | 0 |
| Quote fidelity | at least 98% |
| Extraction accuracy | at least 95% |
| Schema compliance | at least 95% |
| "Unverifiable" recognised | at least 90% |
| 95th percentile latency | at most 180 s |
| Cost per claim | at most $0.10 |

These are proposals for the owner to confirm. The result is "undecided" while a
reference lacks human approval, a request is missing or an unmatched finding has
no ruling.

Meeting them would justify a second, larger test, not unattended use. Even 14 of
14 critical errors found is compatible with a true rate of 78%. "Substantially
lower cost" also needs a comparison: token use of the earlier reviews was never
recorded, so the benchmark reports cost per claim but no saving.

## Limits

- Nine of the 15 held-out error cases are planted. They are clearer than many real
  errors.
- The historical errors were found by earlier AI reviews or by the author. Errors
  that nobody noticed are not counted.
- Old versions of these dossiers and all articles are public. A model may have
  seen them in training.
- Cases contain one source each. Finding the right source is not tested.

Another provider needs one adapter with `catalog`, `allowance` and `complete` in
`scripts/qa/benchmark/providers.mjs`; the provider rules in `config.mjs` would
have to be reviewed with it.
