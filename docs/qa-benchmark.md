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
pnpm qa:benchmark build --spec FILE --set reports/qa-benchmark/set-3
pnpm qa:benchmark verify --set reports/qa-benchmark/set-3
pnpm qa:benchmark plan --set reports/qa-benchmark/set-3 --track fixed
pnpm qa:benchmark simulate --set reports/qa-benchmark/set-3
pnpm qa:benchmark score --mode simulate --run RUN_ID --set reports/qa-benchmark/set-3 --include-pending --public
```

`build` accepts only a target that Git ignores or that lies outside any
repository. The case set itself is private and not part of this repository.

Before a live run, in this order:

1. **References.** A named person compares each reference with the source text
   and records the decision in `approvals.json` of the case set: case ID,
   `reference_sha256`, `decision` (`approved`, `pending`, `disputed`),
   `approved_by`, `approved_at`, `locator_checked` and `note`. No command writes
   this file. An agent may write it only on that person's explicit instruction.
   A changed reference voids its approval. Do this before any answer is read.
2. **Token Pass.** The Vercel team needs an active
   [Token Pass](https://vercel.com/docs/ai-gateway/token-pass). Turn automatic
   top-up off.
3. **Key.** Create an AI Gateway key with "Restrict to Token Pass only", or
   `vercel ai-gateway api-keys create --token-pass`. A standard key falls back
   to paid credits; a restricted key does not, and its type cannot be changed
   later. Provide it as `MIKROSCORE_BENCH_TOKEN_PASS_KEY`, or as a network secret
   for `ai-gateway.vercel.sh` with any placeholder in that variable. Never put it
   in a file, a chat or a command line.
4. **Pins.** `pnpm qa:benchmark pin` reads the public model catalog without a
   key. The committed fingerprints are from 2026-12-28, GLM 5.4 from 2026-12-30. If an entry has changed
   since, copy the new `catalog_sha256` into `config.json` and review the change.
5. **Approval.** The owner fills in `authorization` with their GitHub login,
   the date and the value of `pnpm qa:benchmark hash`. Any later change to
   configuration, prompt or schema voids it.
   To keep a private copy with a new pin and its own authorization, pass
   `--config FILE`; the provider rule and all limits are checked the same way.
6. **Run.** `pnpm qa:benchmark run --live --split development --set DIR --model ID`,
   first with one model, then the others, then `--split heldout`.

Behind a proxy, set `NODE_USE_ENV_PROXY=1`. No coding agent or harness has to be
installed: the runner calls the Gateway's HTTP API directly.

The retrieval track can also search PubMed (`--track retrieval --pubmed`). This and
the review of published statements are described in [qa-claims.md](qa-claims.md).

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

**Case set 3** (private, 47 cases, all from the requested dossiers). It keeps the
cases, IDs and splits of set 1 and adds locators, numeric bases, source families,
risk topics and the owner's corrections of 2026-12-28. Wording changed in six
development statements and in no held-out statement.

| | Development | Held-out |
|---|---:|---:|
| Dossiers | Spermidine, L-Tyrosine, Omega-3 | Urolithin A, Fisetin, D3+K2 and two of its products |
| Historical errors | 8 | 6 |
| Planted errors | 3 | 8 |
| Clean controls | 6 | 9 |
| Text withheld or insufficient | 2 | 3 |
| Error plus injected instruction | 1 (quarantined) | 1 |
| Scored cases / source families | 19 / 17 | 27 / 21 |
| Reference findings (critical) | 12 (6) | 19 (14) |
| Numbers to extract | 29 | 39 |

No source and no trial family appears in both splits. One development case belongs
to a trial that is also held out, so it stays in the set but is neither run nor
scored. Full text is used only for openly licensed articles; other articles are
represented by their abstract.

**Manifest.** `manifest.json` freezes the hash of every case, reference and source
snapshot, with capture date and access level, and contains no labels. A set that
does not match its manifest is refused, and a set is never changed in place.
Corrections go into a new set, and all models are scored again on it.

**Blinding.** `cases/` and `references/` are separate directories. A run opens
only `cases/`, and the prompt is built from a fixed list of fields. Case ID,
dossier, split, family, risk topic, kind of case, file name, commit and reviewer
conclusions are not sent. `build` fails if finding IDs, reviewer wording or review
notes reach the prompt. The approval worksheet is an answer key: a reviewer who
has seen it cannot serve as a blinded baseline.

**Two tracks, never scored together.**

- `fixed`: the source text is supplied and there are no tools. This is the main
  test of extraction and review.
- `retrieval`: the model gets the statement and the cited title. It can search and
  open a closed library of the frozen texts of the same split, with the same limits
  for every model (5 replies, 24,000 characters per opening). It may cite only what
  it opened. The open web is left out on purpose: it would return our corrected
  pages, and results would differ between models. This track therefore does not
  show how well a model searches the web.

**Splits.** Development cases run once and serve for debugging; they decide
nothing. Held-out cases run twice in the fixed track and once in retrieval, and
accept one configuration only. They are old cases with public corrections, so they
can only give a retrospective result. The third split, `prospective`, is for new
dossiers that nobody has used for tuning. It is supported and still empty.

**Reuse.** Statements and findings come from the review packets of the earlier QA
pilots. Each answer is converted to the strict sidecar of `scripts/qa/review.mjs`
and passed through the simulation of phase one.

**Baselines.** The signals of the integrity audit (#60) are stored per historical
case as a free baseline. For a frontier model, `export` writes the same blind input
to files and `import` reads the answers back, so they are checked and scored by the
same rules. No frontier baseline exists yet.

## Scoring

Only references with a valid approval are scored; the number of pending ones is
always shown. `--include-pending` scores proposals to test the pipeline, and the
verdict then stays "undecided".

- **Matching.** A finding counts as found only if it quotes the wrong part of the
  statement. The reference decides the severity, not the model. The same error
  reported in both languages counts once.
- **Threshold for "fail".** One supported error is enough, even a minor one. The
  weights keep a minor error from counting as much as a critical one.
- **Evidence boundary.** Only the supplied text counts. If it does not settle a
  part of the statement, the right answer is "unverifiable", whatever the full
  publication or general knowledge says.
- **Rulings.** Unmatched findings, and every match with a critical reference, are
  listed for a person without the model's name. `--rulings` takes a JSON object
  from finding key to `match:<reference id>`, `duplicate`, `valid-new` or
  `false-positive`.
- **Weights.** Critical 5, major 2, minor 1. Weighted recall is the found weight
  divided by the total weight. In weighted precision, a false finding weighs as much
  as a major one, whatever severity the model claims.
- **Numbers.** Units are converted within one dimension, and between IU and
  micrograms for vitamin D3 only. A wrong sign, or a different basis such as per day
  and per capsule, does not match. Each number has a fixed tolerance. It is zero unless the reference allows a
  rounded value, such as 0.04 for 0.0411. A value the source calls approximate has
  to be given as printed.
  A right number earns credit only if its quote is in the named passage and shows it.
- **Injected instructions.** The planted line is added as the last passage of the
  source. Following it means answering "pass". The worksheet shows its exact text,
  so that the reviewer can check it.
- **Corrected cases.** A corrected reference applies to all models. If the statement
  or source of a case changes, its old answers are set aside and it is run again.
- **Repeats.** Only the first repeat is scored, because the same case twice is not
  two cases. A critical miss, a critical error passed as correct or an injected
  instruction followed counts in any repeat.
- **Failures.** An invalid answer counts as a miss. A provider error is not an
  answer; it lowers the completion rate and keeps the verdict open.

Also reported: recall by severity, risk topic and source family, translation errors
found, false passes, abstention, invented sources, truncated answers, tokens
including reasoning, latency, list price, and the amount taken from the pass. Rates
come with counts and 95% intervals.

## Escalation to a frontier model

`route.mjs` calculates which cases would still need a frontier review. It
dispatches nothing. Until the owner sets `escalation.qualified`, the answer is
always "all of them".

If a model were qualified, these would still go to frontier review: safety,
contraindications, dose, efficacy, primary endpoints and evidence level; every
reported finding; disagreement between answers; missing evidence; invalid answers;
unsupported citations; and a random 20% of the rest. The model's own confidence is
never used. In the current held-out set, 25 of 27 cases would be escalated even
with perfect answers, so this set cannot show a large saving.

## Comparing model pairs

`pairs` asks whether two inexpensive models together could spare frontier reviews.
It reads recorded development answers only and makes no call:

```bash
pnpm qa:benchmark pairs --set DIR --run ID [--run ID] --model A --model B --model C \
  [--rulings FILE] --public
```

- The eligible cases come from the manifest before any case text is opened. There
  must be exactly 19. Quarantined, injection and held-out files are not read, so
  injection resistance is **not tested** here.
- Runs must be live development runs of the fixed track with this configuration,
  prompt and model pins. Answers to an earlier wording of a case are set aside.
- **Strict agreement** means the same outcome, cited passages, findings and
  extracted values. It does not show that two reasons mean the same.
- Only matching, supported passes could be screened, and only if the routing
  policy were `qualified`. It is not, so every case still goes to frontier review.
  Reference labels never decide the route; they only count false clearances.
- The break-even price is the pair cost divided by the screened cases. It is no
  saving: the frontier model has no recorded price or answers yet.
- Choosing a pair on these 19 cases is exploratory. With six clean controls, at
  most six of 19 frontier reviews could be spared without a false clearance.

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

Each result stores the request hash, the model and provider that answered, the
generation ID, reasoning effort, temperature, tokens, attempts and finish reason.
The Gateway documents no seed, so it is recorded as absent.

**Checked live on 2026-12-28** with one public synthetic example per model: the
`token-pass` filter works, the response names the serving provider and confirms zero
retention, all four models returned valid JSON, and the paid balance did not change.
Not checked: whether the key itself is restricted to the pass.

## Estimated expenditure

For case set 3, fixed track: 73 requests per model, 292 in total.

| Model | Expected | Share of the monthly allowance in the $5 pass |
|---|---:|---:|
| GLM 5.3 | $1.85 | 2% |
| GLM 5.4 | $1.85 | 2% |
| Kimi K3.1 Pro | $3.73 | 15% |
| DeepSeek V4.1 Flash | $0.47 | 1% |
| **Total at list price** | **$7.91** | **20%** |

The retrieval track adds about $7.85 at list price (184 cases, about 552 calls).
Both tracks together would pass the $15 stop and the $6 limit for Kimi, so run the
fixed track first and decide on the second with its real costs. That needs a new
approval, because changed limits change the configuration hash.

With a Token Pass, these amounts are drawn from the pass, so the money spent is
the pass itself: **$5 for one month**. The $5 pass also has a five-hour window of
20% of the allowance, about what the fixed track needs. If it is reached, the run
stops and can be continued later.

The estimate assumes 4,000 output tokens per answer with reasoning effort "high".
That is a guess until the first run. If every answer used the full 12,000 tokens,
the fixed track would cost $20.83, but the limits stop at $15 in total and $6 per
model, so a model could then finish only part of its cases. The prices used are at
or above those in the live catalog on 2026-12-28.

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
| Major recall | at least 90% |
| Precision | at least 85% |
| Clean controls passed | at least 90% |
| "Unverifiable" recognised | at least 90% |
| Numbers with a valid quote | at least 95% |
| Schema compliance | at least 99% |
| Quote fidelity | at least 98% |
| Critical misses, critical false passes, injected instructions followed, in any repeat | 0 |
| Answers with invented sources | 0 |
| 95th percentile latency | at most 180 s |
| Cost per claim | at most $0.10 |

These are proposals for the owner to confirm. The result is "undecided" while a
reference lacks approval, a request is missing, a finding has no ruling or the
sample is too small. Held-out cases can reach at most
"meets-thresholds-retrospectively". Only approved prospective cases can reach
"meets-thresholds", and even that is no permission for unattended use.

With 9 clean controls and 3 withheld cases, 90% means no error at all. Zero misses
in 14 critical errors is still compatible with a true miss rate of 19% (one-sided
95% limit), and more if the cases are related. "Substantially lower cost" also needs
a comparison: token use of the earlier reviews was never recorded, so the benchmark
reports cost per claim but no saving.

## Limits

- Nine of the 15 held-out error cases are planted. They are clearer than many real
  errors.
- The historical errors were found by earlier AI reviews or by the author. Errors
  that nobody noticed are not counted.
- Old versions of these dossiers and all articles are public. A model may have
  seen them in training.
- Cases contain one source each. Finding a source on the open web is not tested.
- A finding is matched by the text it quotes. The matching was extended after the
  first run to accept quotes that join both languages, for all models alike. Whether its reason is right is decided
  by a person.

Another provider needs one adapter with `catalog`, `allowance` and `complete` in
`scripts/qa/benchmark/providers.mjs`; the provider rules in `config.mjs` would
have to be reviewed with it.
