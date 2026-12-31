# Independent review of a correcting pull request (#44)

`pnpm qa:pr` builds a review packet from the commits of a pull request, checks the review that comes back, and compares
it with earlier reviews finding by finding. Its purpose is narrow: show that a scientific correction does what it says and
breaks nothing else.

It calls no model, starts no agent, and has no merge, deploy or GitHub write access. It is **not a merge gate**: a confirmed
correction never waits for it. It uses the network for the pull request's commits (`git fetch`, `git ls-remote`) and, with
`--texts`, for public texts from PubMed, Europe PMC and PMC.

## Two commands, two questions

| | [`qa:round`](qa-round.md) | `qa:pr` |
|---|---|---|
| Question | Is this published statement right? | Did this pull request fix it, without a new error? |
| Unit | One study summary (`key_studies`), DE and EN | Every source file the pull request changes |
| Covers | Study summaries only | Also page text, safety rating, EU status, evidence level, relations, products, removed statements |
| Bound to | Commit, claim, evidence, prompt, model | Base and head commit |
| Compares | Reviewers with each other in one round | Successive reviews of one pull request |
| Reviewer | Two low-cost models, then blind frontier reviews | One independent reviewer who sees the diff after the sources |
| Person decides | Whether a **finding** is true (`decisions.json`) | Whether a **commit** is acceptable with its open findings |

They follow each other: a round finds errors, a person confirms them, a pull request corrects them, `qa:pr` checks the result.

## Reconciliation with `main` (2026-12-31)

An earlier version of this tool was written before `qa:benchmark` and `qa:round` existed. What both had is now used from there:

| Part | On `main` | Decision |
|---|---|---|
| Evidence cache | `scripts/qa/benchmark/literature.mjs` keeps every reply of PubMed, Europe PMC and PMC | Own store and `qa evidence` removed. `--texts` reads the shared store, so a paper is fetched once for all tools |
| Budgets | `scripts/qa/benchmark/budget.mjs` reserves and settles every paid call | Own budgets, reservations, `api` mode, leases and slots removed. This tool makes no paid call, so it has nothing to limit |
| Review format | `scripts/qa/review.mjs` (sidecar for pull requests, phase one) and `round/frontier.mjs` (blind answer about one statement) | No new format. The sidecar stays, because it can name a file, a line and an earlier finding. Categories and severities are the same in both |
| Human decisions | `decisions.json` confirms or rejects single findings | Both stay, because they answer different questions (table above). Neither can be set by a model, and they never replace each other |
| Correction limit and independence | `round/correction.mjs` (two corrections, other provider), called by nothing | Its limit and provider rule are now used here. Own copies removed |
| Private folder, refusals, hashes, owner | `qa:benchmark` | Reused |
| Sealed sample | `qa:round` leaves sealed statements out | Same check here: an untouched sealed statement stays out of the packet, and only the number is printed |

Missing on `main`, and therefore kept: packets bound to a pull request's commits, the check of the returned review against that
packet, corrections measured from commits, earlier findings that must be answered, and the regression report.

Also removed: owner authorization before a packet, the kill switch, `start`, `fail` and dry-run states. They belonged to an automatic
dispatcher. If #9 ever gets one, it brings its own.

## Run it

Run from a trusted checkout of `main`, never from the branch under review. Everything is written below `reports/`, which Git ignores. A path
inside a repository that Git does not ignore is refused.

```bash
pnpm qa:pr packet --pr 60 --issue 86 --out reports/qa-pr/packets/60-1 --texts --text-copies
pnpm qa:pr record --pr 60 --review review.json
pnpm qa:pr regression --pr 60
pnpm qa:pr status --pr 60 --public
pnpm qa:pr decide --pr 60 --actor YonaPaproth --decision accept --head SHA --reference URL --accept-finding ID
```

A dossier may have been reviewed as published, before the pull request exists. Give that sidecar to the first packet with
`--prior FILE`. Its findings then need an answer, and the regression report starts with it. That first fix is not one of the two counted
corrections. Findings of a `qa:round` are not read automatically; the regression report covers only findings from sidecars.

**The packet** comes from Git objects only; the same commits and inputs give the same `packet_id`. It lists every study of a changed dossier and every
other claim that changed. Generated files and baselines are listed, not shown, because CI compares them with their sources. Files known to
drift from their generator stay in the diff. It holds no conclusion of the author. It only goes into an empty directory; `SHA256SUMS`
and `qa:pr verify` show later changes. `--text-copies` adds `.txt` copies, because Google Drive hides `.json` from some readers.

**The next packet** carries over a claim if its wording, study record and the criteria are unchanged, its evidence was at least an abstract, and no
finding is attached. Everything else is checked again.

## Results

| State | Meaning |
|---|---|
| `ready-for-review` | A packet exists, no review yet |
| `independent-pass` | Valid review of this head, every claim read at least as an abstract, no open finding |
| `independent-fail` | An open finding |
| `independent-unverifiable` | Something could not be checked. Not a pass |
| `review-refused` | Review missing, malformed, for another commit, or from the author's provider. It is kept and may be sent again |
| `stale` | The pull request has moved |
| `escalated` | No pass, and findings are still open after two corrections |
| `human-accepted`, `human-rejected` | The owner's decision on this head, with a link to their own statement |

The check can lower a result and never raises it. A pass with gaps counts as unverifiable. An unverifiable review with an open major finding
that was checked against a source counts as fail. Earlier findings must come back with the same id, file and claim.

Corrections are measured, not declared: a changed source file after a review with open findings counts, once per round. A third one gets no packet.
Merging `main` can count as a correction if it changed a file of this pull request; the rule errs towards asking a person.

The regression report shows each finding as new, still open, resolved, regressed, disputed or missing, and marks a finding that is called resolved although its file did not change.

## How a review runs

Codex runs in its cloud app and is started by Yona. It shares only Google Drive and GitHub with this project.

1. Build the packet and upload it to a new private Drive folder.
2. Yona starts Codex with that folder and the pull request. Codex works read-only and puts the sidecar into the same folder.
3. Download the sidecar, run `record` and `regression`, and tell Yona the result.

Codex must not post the review on GitHub, and no GitHub Action is used: comments and logs of this repository are public. Packets, sidecars, source
texts and reports stay out of the repository, issues and pull requests. Only the output of `status --public` may be posted.

## Operational pilot

There is no separate pilot and no dossier is chosen for testing. The pilot is the **next scientific correction under #86**, the second
batch of study links, once its pull request is open and its author calls it finished.

- **It does not hold up the correction.** If the review takes too long, the pull request can be merged without it. The packet stays bound to its commits,
  so a later review of the same commits still counts and its findings go into the next correction.
- **Measured on the way:** findings and false alarms, unverifiable share, corrections needed, regressions, human minutes.
- **Stop if** private text becomes public or a critical error is found that the review had passed.
- One pull request shows whether the process works, not how reliable the reviewer is.

## Limits

- `--actor` is a claim, not a login. Anyone who can write the store can pose as the owner. The record shows edits in the middle, but not a cut-off
  end or a file rewritten from scratch. Treat it as a record, not as proof of approval.
- Reviewer name and access level are what the reviewer states.
- The author is taken to be Claude. A pull request written by Codex needs a reviewer from another provider, which the tool does not check.
- Retractions are not looked up by the tool. Checking them is one of the reviewer's criteria.
- After a merge or a deleted branch, pass `--base` and `--head` to `packet` and `--current-head` to the other commands.
- `AGENTS.md` is unchanged. Making this workflow binding needs Yona's approval.
