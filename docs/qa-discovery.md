# Search for defects in published dossiers (#44)

**Read-only.** The search finds leads. It approves, merges, deploys and changes nothing, and it never changes a score.
Results about real texts are private and stay below `reports/`, which Git ignores.

```bash
pnpm qa:discover NAME --dossiers magnesium,kreatin   # start a batch; offline
pnpm qa:discover NAME                                # resume: read new answers, rebuild backlog and metrics
pnpm qa:discover NAME --live                         # ask the two finders; needs an approval of exactly this plan
pnpm qa:discover NAME --regression heldout-1         # the used sample as development material
```

`--config FILE` takes a reviewed configuration of `qa:benchmark` with current model pins.

## Why another command

The sealed test rejected GLM 5.4 and DeepSeek V4.1 Flash as a replacement for a frontier review. They stay useful as cheap
finders. `qa:round` reads only the study summaries. This command also reads safety sections, doses, efficacy text and products.

## One body of evidence at a time

| Unit | Claims | Sources |
|---|---|---|
| `study` | the study summary and every paragraph that names only this study | the publication, full text if it is open |
| `safety` | safety and dose text, side effects, interactions and contraindications in the knowledge graph | official opinions from `data/quality/official-sources.json`, start of each cited study |
| `efficacy` | all other text of the page | start of each cited study |
| `product` | label amount, evidence score, summary, pros, cons and usage of two products | official opinions, our ingredient page, our scoring rule, start of each cited study |

A paper is therefore read once with all claims that rest on it. Asking claim by claim would send the same text again for
each claim. Each claim keeps its own id and needs its own answer. A product belongs to its main ingredient; products that only
contain the ingredient are listed in `products_elsewhere`.

## Answers

Every claim gets exactly one status: `no_finding`, `finding` or `not_checkable`. A missing entry makes the answer invalid.
**`no_finding` is not a pass**, and the metrics have no number for passed claims.

Three things differ from the format of the benchmark, because it lost real errors there:

- "This is another paper" and "the source does not report this" are findings of their own. They need no passage.
- A quote that cannot be located marks only its own finding. The rest of the answer counts.
- The finder first states what the paper is: right paper, design, species, control group, population. "Not the right paper"
  always becomes a finding.

## Order

1. Code looks for marks of another study, numbers that are not in the source, and studies without a source.
2. Two finders answer each unit, if a live run is approved.
3. **Every** unit goes to one frontier reviewer in `packets/review-*.md`. The packet contains neither the marks from code nor
   a word about the finders. The answer goes into `answers/`. The first answer to a packet counts.
4. Only then the findings are combined. Until a unit has its frontier review, the findings of the finders are held back and
   only counted.
5. Another provider checks findings: `checks/*.json`. A provider never checks its own.
6. A named person decides in `decisions.json`. Nothing else sets `confirmed`.

## Backlog

`backlog.json` and `backlog.md` hold one item per error, with all places, exact quotes, claim ids, severity, reviewers,
proposed text and next action. `reports/qa-discovery/backlog.json` joins all batches.

- **P1:** critical, or major in safety, publication reference or dose. **P2:** other major errors. **P3:** the rest.
- Severity is a proposal until a person decides.
- If all places of an open item have changed since, its status is `text-changed`.

`metrics.json`: coverage, confirmed findings and who found them, cost per confirmed finding and per verified correction, human
minutes, unresolved items. An unknown value is `null`, never zero.

## Cost and approval

- Without `--live` nothing is sent. The command prints the number of calls, the expected and the highest list price, and the
  hash of the plan.
- A live run needs `approval.json` in the batch folder: `approved_by`, `approved_at`, `words`, `plan_sha256`, `max_usd`. It holds
  for this plan only. The run stops before a call that could exceed `max_usd`.
- The ledger and the money limits of `qa:benchmark` also apply. Only the token and time limits are higher, because a unit holds up to
  20 claims. A model at its own limit sits out and the other one goes on.
- A stored answer is found by what the model received. The same text is never requested again, on any day or in any batch.
- A run stops if the paid balance falls, after three errors in a row, or if the pinned model changed.

## PubMed numbers in running text

`node scripts/qa/discover/text-links.mjs` reads every page and compares each PubMed number in the text with the PubMed record.
Other checks only read the study lists. It marks a number that has no article record in PubMed (unknown, or a book chapter), a retracted paper,
a paper that never names the ingredient, and a cited author who is not an author of the paper. A mark is a lead, and **no mark is not a pass**: the subject is compared
on ingredient pages only, and a fitting paper can still fail to support the sentence. The list stays below `reports/`.

## The used sample

`--regression` accepts only a sample with the freeze status `used`. It shows whether a new question finds what an old one
missed. It qualifies no model, enters no backlog and can never be a sealed test again.

## Limits

- Of a long publication, `safety`, `efficacy` and `product` units show only the start, marked `excerpt`.
- `official-sources.json` is short. A dossier that is not listed there has no official opinion in its packets, which says
  nothing about its safety.
- Whether a paragraph names a study is decided by PubMed number or first author. A paragraph without either goes to `safety` or `efficacy`.
- A reviewer states provider, model and whether the texts were known. Code cannot prove either.
