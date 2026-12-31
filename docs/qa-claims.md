# Review of published statements by several reviewers (#44)

**Status: shadow mode.** Nothing here dispatches a review, changes content, merges, deploys or
approves. Results about real statements are private and are not part of this repository.

`pnpm qa:claims` supports one round of review: freeze the evidence, collect blind answers from
people and models, check what matters against the publications, and hand a person short packets.
The models themselves run through [`pnpm qa:benchmark`](qa-benchmark.md).
[`pnpm qa:round`](qa-round.md) connects these steps in one command that can be resumed.

## Rules

1. **Same evidence.** In the fixed track every model gets the same frozen passages. The case hash
   proves it. Review notes such as "abstract only" are removed from the statement first.
2. **Blind.** A model sees the statement, the citation shown on the page and the passages. It never
   sees another reviewer's answer, an audit signal or a reference.
3. **Agreement is not truth.** All statements on which reviewers differ, all reported defects and a
   random part of the jointly accepted ones are checked against the publication.
4. **Provisional.** A finding of the check carries source, passage, exact quote, access level and
   uncertainty. Code rejects a quote that is not in the frozen text. The field `approved_by` accepts
   only `null`; a person approves references through `approvals.json` (see the benchmark guide).
5. **Two outcomes.** `supplied` is what the frozen text allows, `publication` is what is known after
   everything that could be read. Models are measured against the first, so nobody is blamed for a
   detail that only the full text shows.

## Steps

```bash
pnpm qa:claims prepare --items FILE --name NAME      # NAME-fixed and NAME-search, private
pnpm qa:benchmark run --live --set DIR/NAME-fixed --split development --model ID
pnpm qa:benchmark run --live --track retrieval --pubmed --set DIR/NAME-search --split development --model ID
pnpm qa:claims worklist --set DIR/NAME-fixed --run ID --people FILE --seed TEXT --share 0.5
pnpm qa:claims packets --set DIR/NAME-fixed --adjudication FILE --audit details.json
pnpm qa:claims queue --set DIR/NAME-fixed --run ID --audit details.json
```

A live run needs the owner's authorization and a Token Pass, as described in the benchmark guide.
`--config FILE` names a private copy of `config.json`, for example when a model's catalog entry has
changed. The safeguards cannot be changed there: only the provider `token-pass` is accepted.

**Source search.** `--pubmed` gives the model three actions: search PubMed, open a record, answer.
It starts from the citation only and does not see which study is linked. Full text comes from the
open-access part of PMC. General web search is left out because it would find our own pages.
Replies are stored, so each model gets the same reply to the same query.

## Proposed integration

```text
statement ─► 1 deterministic ─► 2 evidence frozen ─► 3 two low-cost ─► 4 frontier review ─► 5 person
             audit                by code              reviewers          sees statement and   decides on
                                                       GLM 5.4 and        evidence, not 1      packets
                                                       DeepSeek V4.1      or 3
                                                       Flash
```

1. **Audit first.** The audit of #60 compares titles, authors, years and numbers with PubMed. It
   costs nothing and answers a question that small models often leave open: is this the right paper?
   A signal is a reason to look, not a verdict.
2. **Evidence by code.** Code fetches and freezes the linked publication, so finding the source is no
   task for a model. Search is for the case that the linked paper is wrong and a better one is needed.
3. **Two reviewers, independent of each other.** GLM 5.4 and DeepSeek V4.1 Flash are the candidate
   configuration for a preliminary review (owner decision, 2026-12-30). They are not qualified as
   final reviewers, and their agreement approves nothing. A missing or invalid answer stays open.
4. **Frontier review.** Every statement still goes there. `queue` sets the order only: signals for a
   wrong publication, then critical and major findings, other signals, open answers, minor findings.
   `escalate` treats a signal as one more reason for a frontier review; it can never remove one.
5. **Person.** Packets are written for critical findings, open or uncertain cases and questions of
   judgement. Corrections go through the normal pull request.

**When selective escalation may start.** The owner sets `escalation.qualified` in a reviewed change,
and only after a held-out sample with references checked by people was answered once and all
thresholds in `config.json` are met. Safety, dose, efficacy and the other listed topics keep their frontier review even then.

## Held-out sample

`data/quality/heldout/heldout-1.json` commits to a sample without showing it: 40 published
statements from 331 eligible ones, one per publication. Statements, dossiers and publications of
earlier reviews were left out. The salt, the list and the texts are private.

- Nobody opens it, no model sees it and no correction is derived from it before the workflow is final.
- References come before any low-cost model runs. A second human reviewer is not available for now, so
  two frontier models from different providers propose them blind and independently, each with a quote
  and a locator that code finds in the frozen text. The owner decides all critical, high-risk and
  disputed cases and a random part of the agreed ones (owner decision, 2026-12-30).
- These references are labelled **provisional**. They can reject a workflow. They cannot qualify
  selective escalation, because the reviewers may share errors that no second person has checked.
- It is used once. If a statement in it changes in the meantime, the frozen version counts. Statements that the owner decided to
  correct before the test are left out instead; a private list names them (owner decision, 2026-12-31).
- The full rules, the gates and the freeze are in [qa-heldout.md](qa-heldout.md).
- If someone or something opens it early, that is added to `looked_at_by`, and it no longer counts
  as held-out.

Check: `sha256sum` of `draw.json`, `fixed/manifest.json` and `search/manifest.json` must give the
values in the file.

## Limits

- The check against the publications was made by an AI. It is no second human review.
- A set of 30 statements gives wide intervals. It can reject a workflow, not qualify one.
- "Cannot tell" on a wrong statement counts as not found, but not as a false approval.
- Whether a gateway key is itself restricted to the pass cannot be read through the API. Each request
  therefore allows only the provider `token-pass`; Vercel documents that such a request fails with
  `429` or `403` when the pass is used up and does not fall back. The code also checks each response
  and compares the paid balance after a run. Create the key with "Restrict to Token Pass only" as well.
