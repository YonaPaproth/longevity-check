# Research behind the reliability design

Read on 2026-12-28. Most are preprints without peer review, several by a single author. "In part" means that the opening sections were read in the original and
the rest only as a summary; nothing below rests on such a summary unless it says so. Check a paper before quoting it elsewhere.

| Paper | Read | What it found | What we took |
|---|---|---|---|
| Rabanser et al., [Towards a Science of AI Agent Reliability](https://arxiv.org/abs/2602.16666), v2, 2026 | in part | Twelve measures in four dimensions: consistency, robustness, predictability, safety. 14 models. More capable models brought only small gains in reliability. Five runs per task, 20% tool failures, five rewordings | The four dimensions. Safety kept out of any average, as in the paper |
| Milletarì, Kundu, [A Hierarchical Statistical Framework for Evaluating Agent Reliability](https://arxiv.org/abs/2611.19614), 2026 | in part | Uncertainty has two sources, between tasks and between runs. More runs shrink only the second. Unbiased formulas for pass@k and pass^k. In one example the honest standard error is 0.073, the pooled one 0.025 | Formulas, intervals by dossier, cases before runs |
| Kim et al., [Towards a Science of Scaling Agent Systems](https://arxiv.org/abs/2512.08296), v3, 2026 | in part | 260 configurations of single and multiple agents. From +81% on a financial task to −70% on planning. Once one agent alone exceeds about 45%, adding more brought negative returns. Independent agents amplified errors 17.2 times, a central one 4.4 times | No multi-agent arm. A new workflow has to prove itself for each model |
| Gumus, [EvidenceAgentBench](https://arxiv.org/abs/2611.37125), 2026 | in part | 65 clinical questions from 50 new Cochrane reviews, four open models. Results from a summary: 2.3% failures when the review was opened, 29.8% when it was not; overstated certainty was a frequent loss. No physician has confirmed the rubrics yet, and no frontier model was tested | Closed library with a date limit, citations checked in the trace, search and judgement scored apart |
| Lee et al., [How to Correctly Report LLM-as-a-Judge Evaluations](https://arxiv.org/abs/2511.21140), v4, 2026 | in part | The raw rate of an imperfect judge is biased. Correction with sensitivity and specificity from labelled answers | The correction and its uncertainty |
| Rizzuto et al., [From Judge Scores to Assurance Evidence](https://arxiv.org/abs/2612.25066), 2026 | in part | A published 34.0% becomes 27.0% (15.1 to 39.0) after correction. High agreement alone proves little | Report sensitivity and specificity, not agreement alone |
| Li, [Frozen Judges, Moving Agents](https://arxiv.org/abs/2609.34198), 2026 | in part | The same judge errs differently on different versions of an agent. Reusing an old calibration raised the error of a comparison from 3.8 to 19.5 points | Calibrate per system and again after each change |
| Im, [When Evaluators of AI Agents Disagree](https://arxiv.org/abs/2611.14581), 2026 | in part | A judge agreed with itself in 98.2% of episodes and with the benchmark's own scoring in 56.2% | A consistent judge is not a right one |
| Kaynar et al., [When Tools Fail, Agents Fabricate](https://arxiv.org/abs/2611.28341), 2026 | abstract | 2,100 runs with failures: 19% to 68% recovered correctly, 6% to 26% ended in a confident invention. Partial data were the worst | Silent failures as their own group, "unnoticed" as an outcome |
| Kraishan, [Loud Failures, Quiet Failures](https://arxiv.org/abs/2610.10062), 2026 | in part | Failures noticed in 91.3% of trials with an error message, in 58.8% with a plausible wrong value. An added "check each result" did not help | Checks by code instead of an instruction |
| Malkani, [Silent Failures in Tool-Using LLM Agents](https://arxiv.org/abs/2612.26750), 2026 | abstract | With the needed text removed unnoticed, agents answered in 33.9% of episodes, and 78% of those answers were wrong | Wrong or missing source as a planned failure |
| Peters, Chin-Yee, [Generalization bias in LLM summarization](https://arxiv.org/abs/2504.00025), 2025 | abstract | 4,900 summaries. Some models overgeneralised in 26% to 73% of cases; odds 4.85 times those of human summaries | Pairs with widened scope and raised certainty |

## Two observations of our own

- **One consistency formula does not suit us.** Table 2 of the first paper divides the variance of the runs by p(1 − p). For results that are only right or wrong this is always
  K/(K − 1) unless all runs agree. The value therefore says only in how many cases all runs agree, so we report that share directly.
- **pass^k mixes two problems.** A case that always fails and one that fails now and then both lower it. So the shares "always", "sometimes" and "never" stand beside it.

## Models

Each vendor's own pages, read on 2026-12-28: [Anthropic](https://platform.claude.com/docs/en/models/overview) calls Claude Fable 5.2 its most capable model open to all customers.
[Google](https://aistudio.google.com/docs/pricing) calls Gemini 4 Carbon its most capable reasoning model. For OpenAI only third-party pages were read
([DataCamp](https://www.datacamp.com/blog/gpt-6-3-astra)); GPT-6.3 Astra is the newest of its top line in the gateway catalog. Prices come from that catalog.
