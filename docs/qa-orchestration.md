# Review orchestration (#44), increment two

Builds packets, checks returned reviews and keeps a ledger. It is offline: it calls no model, starts no agent and has
no merge, deploy or GitHub write access. The only network use is `git fetch` and `git ls-remote` for the pull request's
commits. `docs/qa-pilot.md` still holds the review protocol and the benchmark rules.

## What the pilots showed

Seven independent reviews came back for L-Tyrosine (3), Fisetin (2) and Omega-3 (2). Four more, on the published pages of vitamin B12, silicon, L. reuteri
6475 and copper, came back later and all pass the format check. Spermidine and Urolithin A were
merged without one on file, so they only inform the packet.

| Observed | Answer here |
|---|---|
| Packets were built by hand, with changing fields and version numbers | `qa packet` builds them from Git objects, same input gives the same bytes |
| Packets went stale after merges of `main` or owner decisions | Packet, review and acceptance are each tied to one commit; `status`, `start`, `record` and `decide` ask the remote for the current head |
| A reviewed packet folder was overwritten | A packet only goes into an empty directory; `SHA256SUMS` and `qa verify` show later changes |
| The reviewer could not see `.json` files in Google Drive | `--text-copies` |
| Diffs held generated pages and baselines | Generated files are listed, not shown. Files known to drift from their generator stay in the diff |
| Author's access notes and proposed scores sat in the packet | The generator has no field for them |
| Merging `main` had to be told apart from a correction | Corrections are measured: a changed source file after a review with open findings counts |
| One review said "unverifiable" while a finding was still open | Findings are tracked beside the outcome |
| An owner decision settled a point the reviewer could not check | `human` is separate from `independent` and never changes it |
| The cap of 30k input and 6k output tokens did not fit | See Budgets |
| Token figures came from session logs, or were missing | Unknown usage is charged at the full reservation |

Packet size, first packet of each pilot, same commits, without papers (bytes):

| Pilot | By hand | Generated |
|---|---:|---:|
| Spermidine | 134,740 | 75,382 |
| Urolithin A | 269,633 | 150,048 |
| L-Tyrosine | 233,874 | 106,759 |
| Fisetin | 227,952 | 98,102 |
| Omega-3 | 133,570 | 150,328 |

Omega-3 grew because its handmade diff left out study entities and backlinks. The generator keeps them, because some are
written by hand. Generated claims are fewer than the hand-picked ones for graph and product details: they cover each
study, the evidence level, safety, EU status, prose, relations and each changed product as a whole.

## Run it

Run from a trusted checkout of `main`, never from the branch under review. `reports/qa` (Git-ignored) is the default store.
Pass `--store` to keep it elsewhere; a path inside the repository that Git does not ignore is refused.

```bash
pnpm qa authorize --pr 60 --issue 44 --actor YonaPaproth
pnpm qa packet --pr 60 --out reports/qa/packets/60-1
pnpm qa start --pr 60 --packet PACKET_ID --mode manual --reserve '{"input":200000,"cached":2000000,"output":20000,"cents":0,"seconds":1800}'
pnpm qa record --pr 60 --review review.json --usage '{"input":0,"cached":0,"output":0,"cents":0,"seconds":0}'
pnpm qa regression --pr 60
pnpm qa status --pr 60 --public
pnpm qa decide --pr 60 --actor YonaPaproth --decision accept --head SHA --reference URL --accept-finding ID
```

`manual` means a person takes the packet to the reviewer, as in the pilots. `dry-run` marks everything as simulated.
`api` is refused until the budget is approved, and nothing here could make such a call anyway.

A dossier can be reviewed as published, before a pull request exists. Give that review to the first packet of the correcting pull
request with `--prior FILE`. Its findings then need a disposition, and `qa regression` starts with it. That first fix is not one of the two
counted corrections. Building the packet for the published dossier itself is not supported yet.

## Review results

| State | Meaning |
|---|---|
| `independent-pass` | Valid review of this head, every claim read at least as an abstract, no open finding |
| `independent-fail` | An open finding |
| `independent-unverifiable` | Something could not be checked. Not a pass |
| `human-accepted`, `human-rejected` | The owner's decision on this head, with a link to their own statement |
| `escalated` | Findings are still open after two corrections |
| `review-failed` | Review missing, malformed, stale, written by the author, or timed out |
| `stale`, `budget-exhausted` | Head moved, or a limit was reached |

The check can lower a result and never raises it. A pass with gaps counts as unverifiable. An unverifiable review with an
open major finding that was checked against a source counts as fail. Prior findings must come back with the same id, file
and claim. The cited source may change, as it did once in the pilots, and is reported.

Accepting needs every open finding named. The sidecar has no approval field, so a reviewer cannot approve.

## Corrections

At most two per pull request. In #44 the limit reads "across the whole issue", but the pilots used one pull request per
dossier and Yona applied the limit to each. A third correction cannot get a packet. The rule may count a correction when
merging `main` changed a source file this pull request also changes; it errs towards asking a person.

## Budgets

`scripts/qa/policy.json` holds limits per pull request and per issue for uncached input, cached input, output, cents and
seconds. A run reserves its worst case first and is refused if any limit would be passed. Going over a reservation blocks
all further reviews of that pull request.

The limits in the file are **proposals**: `approved_by` is null. Only Yona sets it, through a reviewed pull request. They
replace the proposal in phase one. The Omega-3 author session logged about 156,000 output, 1.0 million cache-write and
23.6 million cache-read tokens over two rounds; L-Tyrosine 41,000, 257,000 and 4.5 million up to its first packet. Those are
author sessions. **Reviewer usage was never recorded**, so the first live run has to measure it.

## Evidence cache

Implemented: a content-addressed private store (`scripts/qa/evidence.mjs`). `qa evidence --add` files a lawfully obtained text
with source, license, origin and dates; `qa packet` puts a stored text into the packet with its hash.

- **Key:** source id (`pmid:…`, `doi:…`, `url:…`) to SHA-256 of the text. The same text is stored once.
- **Reuse:** only if the bytes match and the retraction status was checked within 30 days. Otherwise `recheck-status`,
  `retracted` or `corrupt`, and no text is handed out.
- **Checked claims:** a claim is carried over to the next round if its wording, study record, stored text and status, and the
  policy are unchanged, its evidence was an abstract or full text, and no finding is attached. Everything else is checked again.

Not implemented: retrieval. It should go through the existing `CachedHttp` client and `data/audit/fulltext-links.json`, for open
texts only, and fill in `status` from PubMed. Across all review folders, 93 stored papers are 67 different files.

## Execution interfaces

Official documentation, read on 2026-12-27. Check again before a live run. The Codex pages now redirect to `learn.chatgpt.com`.

| | Codex | Claude Code |
|---|---|---|
| Non-interactive | [`codex exec`](https://developers.openai.com/codex/noninteractive) | [`claude -p`](https://code.claude.com/docs/en/headless) |
| Structured result | `--output-schema`, `--output-last-message` | `--output-format json`, `--json-schema` |
| Usage | Token counts in the `--json` stream, no dollar figure | `total_cost_usd`, an estimate that can differ from the bill |
| Built-in limit | No budget or turn flag found | `--max-turns`; `--max-budget-usd`, which can be passed slightly |
| Read-only | `--sandbox read-only` | No read-only mode. `dontAsk` with a short tool list; `plan` can still run commands |
| Isolation | `--ephemeral`, `--ignore-user-config`, `--ignore-rules` | `--bare`, `--no-session-persistence` |
| Sign-in for automation | API key recommended for CI; plan login has its own allowance | API key, or a subscription token outside bare mode |
| GitHub Action | [codex-action](https://developers.openai.com/codex/github-action/) | [claude-code-action](https://code.claude.com/docs/en/github-actions) |

Consequences:

- **No GitHub Action for now.** This repository is public, so run logs are too. Codex's own GitHub review also posts publicly.
  Both would expose findings that must stay private.
- **Codex runs in its cloud app, started by Yona.** It shares only Google Drive and GitHub with this project, as in the pilots. So the
  packet goes to a private Drive folder, Codex reads the pull request from GitHub, and the review comes back through Drive. This is
  `manual` mode. `codex exec` stays an option for later; `qa schema` prints a JSON Schema for it, untested with Codex.
- **Codex must not post the review on GitHub.** Pull request comments are public.
- **Neither tool gives a hard spending cap.** The ledger can refuse the next run, not stop a running one. With the cloud app the plan's
  allowance is the only outer limit.
- Put open texts in the packet. Codex could not open some official pages in the pilots; expect "unverifiable" for those.

## Relation to #9

#9 stays the place for a dispatcher. This is the part it would call: owner-only authorization, one review per packet, two reviews
at a time, a lease (24 hours), budgets, correction limit and kill switch (`enabled` in the policy). There is no polling, queue, label
handling, worktree or agent start here, and none should be added.

## Limits

- `--actor` is a claim, not a login. Anyone who can write the store can pose as the owner. The ledger shows edits in the middle, but not
  a cut-off end or a file rewritten from scratch. Treat it as a record, not as proof of approval.
- Reviewer name, access level and usage are what the reviewer states.
- The lock relies on exclusive file creation. Use one machine; network drives are untested.
- "Generated" means that a source file exists for it. That the two match is checked by `pnpm validate:drift` in CI, not here.
- CI status, `validate:claim-reviews` and `audit:citations` are not read by the ledger. A person checks them.
- `AGENTS.md` is unchanged. Making this workflow binding needs Yona's approval.

## Proposal: first live pilot

Nothing below is authorized. Every step except starting Codex can be done by the tool or the coordinating thread.

1. **Dossier:** the correcting pull request for one of the four dossiers above, chosen by Yona. Its first packet starts from the
   review that already exists, so the pilot tests whether known findings get resolved.
2. **Send:** `qa packet --text-copies`, then upload the packet to a new private Drive folder and compare checksums. A reviewed folder is
   never changed.
3. **Review:** Yona starts Codex in the cloud app with the folder and the pull request. Codex works read-only and files the sidecar in the
   same folder, as a `.json.txt` file.
4. **Return:** the thread downloads the sidecar, runs `qa record` and `qa regression`, and reports the result. The upload and download use the
   Drive connector; the tool itself has no Drive access.
5. **Limits:** two corrections, and the per-PR token and time limits in the policy. The app may show no token count. Then the full reservation is
   charged and the real use stays unknown; time can be measured by hand. No API key and no paid API call.
6. **Comparison:** Yona or Sarah reviews the same packet without seeing the result. Planted errors go into a separate private packet, never
   into the pull request.
7. **Stop if** a planted critical error is missed, private text becomes public, or a limit is passed.
8. **Report:** findings by type, false alarms, unverifiable share, time and human steps. One dossier shows whether the process works, not how
   reliable the reviewer is.

Needed from Yona first: approval to start this dossier. Starting Codex stays a manual step, so this pilot automates everything around the
review, not the start.
