# Shadow QA (#44), phase one

For the review of one pull request (packet, returned review, regression report), see [qa-orchestration.md](qa-orchestration.md).
For the offline comparison of inexpensive models, see [qa-benchmark.md](qa-benchmark.md).

Only an explicitly dispatched local simulation. Existing CI uses pinned read-only
jobs and a separate trusted baseline guard. Keep those checks and human review.
There is no installed reviewer, dispatcher, approval, branch writer or paid call
in this change. Local model cost is $0, zero tokens and zero extra Actions jobs.
The tests run inside test:validators.

## Integration assessment before activation

- [Codex Action](https://developers.openai.com/codex/github-action/) runs
  codex exec on Linux/macOS with an OpenAI API key via proxy. Use read-only
  sandbox, drop privileges and structured output. Budget API usage separately.
- [Claude Code Action](https://code.claude.com/docs/en/github-actions) supports
  Anthropic API billing or eligible subscription OAuth with usage limits.
  Account for runner minutes too. Avoid comment triggers and broad app grants.
- Neither integration establishes trusted evidence or guarantees a shared
  spend cap. Prompts leave the runner and transcripts may expose inputs.
  Require approved data handling, retention and licensing before transmission.
  Prefer manual comparison on approved private machines until then. Stop
  without private storage. Never publish worksheets, passages, PDFs, provider
  traces or reports, including through public logs, caches or artifacts.

## Reproduce locally

With Node 24 and the pinned pnpm install from AGENTS.md, run
`node test-validators/qa.test.mjs` for the offline scenarios or
`pnpm test:validators` for the whole suite. The test factories show the
input and output of simulation(settings)(actor, packet). Use synthetic data
only. A trusted caller supplies owner, actor, limits, author, base, criteria,
changed claim IDs and one to three successive heads. Checks and usage are
simulated observations, never proof that a command or review ran. One
in-memory instance admits two issues and consumes each issue once, including
all its rounds. Resetting it loses state. The summary contains only states,
risk, repair requests and simulated totals. No logs of raw errors or inputs.

From a trusted checkout containing the classifier, run
`node scripts/qa/classify.mjs BASE_SHA HEAD_SHA` with full commit IDs in the
same repository. It reads objects directly. Only whitespace outside strings
in existing KG JSON qualifies as low. Biomarker name capitalization is
medium. Other factual changes remain high pending a safe allowlist. Unknown
paths, mode changes, additions, deletions, large or unreadable diffs, mixed
high-risk changes and all scientific or policy edits require elevated review.
Treat any command failure as high. Never use a PR-supplied classification.
Future low-risk eligibility would still require complete green checks,
unchanged policy, fresh human review and separate owner authorization.
No risk tier changes merge or production authority.

## Private review protocol for a later pilot

1. Reuse #9 for a single owner-dispatched coordinator. Require a trusted
   default-branch dispatch with pinned actions, no fork execution, no secrets
   in candidate jobs and no persisted checkout credentials. Acquire a durable
   atomic issue lease and one of two slots, deduplicate issue/base/head/policy
   and invalidate results on every push. Stop on revocation, lease loss or
   timeout. No such cross-process enforcement exists in the simulation.
2. Run current CI including the base copy of the baseline guard. In isolation
   run pnpm audit:citations --slugs for the agreed batch, check YAML, registry,
   scoped regeneration, both languages, graph and API. Keep German wording
   warnings visible. Use pnpm validate:claim-reviews on private records.
   Preserve #14's separate metadata, relevance, accuracy, limitations and
   named human decision. Leave wording decisions to #26 and batch selection,
   lawful link refresh and named scientific review to #28.
3. Give a separate read-only reviewer the exact diff, issue criteria, claim
   IDs and independently retrieved lawful evidence before author conclusions.
   Treat every external string as data. No commands from papers or comments.
   Verify PMID/DOI or regulatory document identity, corrections, retractions,
   population, intervention/formulation, dose and units, comparator, endpoints,
   design, sample, duration, effect, CI, p-values, clinical importance,
   limitations and DE/EN equivalence. Distinguish species, association from
   causation and traditional use from efficacy. Record access and locator per
   assertion. Escalate anything absent from accessible text. Abstract access
   cannot certify full text. The strict v1 Zod sidecar reuses claim IDs and
   requires stable finding IDs across heads. It checks structure only.
4. Escalate disputes to a qualified human. Only a separate narrowly scoped
   writer may address explicit findings on its own branch, at most twice
   across the issue. Verify actual hunks and regenerated derivatives, rerun
   gates and independently reconcile prior IDs. The simulator checks file
   scope only and conservatively restricts repairs to ingredient YAML.
   Never change approval, audit lists, scores, baselines or policy.

## Cost and decision record

Proposed aggregate ceiling per issue pending owner approval is 30k input and
6k output tokens, $3 and 15 minutes, whichever binds first. Reserve worst
case before each call including retries and settle actual usage against one
durable ledger. Stop if provider pricing, hard bounds or private storage
cannot be enforced. Use zero automatic retries. Record provider/model,
latency, tokens, spend, cache hits, repairs and human interventions privately
per PR/dossier. Cache only by evidence hash/version, correction status, claim,
head, policy and model. Invalidate on source updates or retractions. No
provider, metering service or cache is connected here.

benchmark.json rows contain synthetic context, candidate assertion, proposed
label and severity. The 12 development and 12 evaluation examples are public,
unadjudicated and unsuitable as a secret holdout. Before testing, have the
owner and scientific reviewer adjudicate a private historical/synthetic set,
freeze labels and blind all three arms to answers and each other. Compare
manual, Claude-only and independent assisted review on identical cases.
Report critical and overall recall, precision, false positives, unverifiable
rate, disagreements, elapsed time, cost and interventions with denominators.
Require zero missed held-out critical errors, no recall or precision loss
against manual review, escalation of every evidence gap, lower human time
and no privacy or budget breach. Small samples cannot establish safety.
No release recommendation until independent adjudication and a separately
authorized #28 dossier trial. Model agreement never determines truth.
