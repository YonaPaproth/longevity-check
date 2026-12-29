# Baseline audit of published statements (#44)

**Asked for by the owner on 2026-12-29:** a random audit of 30 published scientific statements before broad corrections. It is the first number that describes the site
and not a hand-picked part of it. Plan: `data/quality/audits/baseline-1.json`. Nobody has judged anything yet.

## What is fixed

| | |
|---|---|
| Counted item | one study statement on an ingredient page, German and English together |
| Drawn from | all 430 such statements on the pages at commit `29bb426` |
| Sample | 30, simple random draw |
| Seed | that commit, the head of `main` on the day of the decision. The rule stood in [measurement.md](measurement.md) before. Drawn once, no second draw |
| Judges | Yona and Sarah, separately |
| Taxonomy | 1.0.0, proposed. The worksheet explains the codes that apply |

**Pages, not sources.** The plan of the day before counted 399 statements from the YAML sources. 31 more stand only on pages whose source no longer contains them.
Readers see them, so they belong in the draw.

Anyone can draw the sample again, so it is no secret. **What the judges find is private** until it is corrected.

## Rules while it runs

1. Each person works alone, with the original study. No AI, no talk about the statements, no look at the other worksheet.
2. The 30 statements are not corrected until both worksheets are finished. **Exception:** something that could harm a reader is reported and fixed at once. Its first
   judgement still counts. Other work on the site may go on.
3. No AI judges these items before both worksheets are in, and none sees the answers.
4. Every line is needed. "Cannot tell" is an answer, an empty line is not.
5. Each person notes minutes, what was read, and whether the statement was already known.

Then: both files are frozen, code compares them, the two settle differences in writing, and the result is stored as `production-audit`. First judgements are kept.

## What the result can say

- At a defect rate of 30% the interval is about ± 16 points. If no statement had a defect, the true rate could still be 11%.
- It covers study statements only. Free text, scores, missing warnings and product data need their own audits.
- It gives the agreement of two people before settling, and the first real figures for review time.
- Reported by severity, for the three questions separately, and with "cannot tell" once left out and once counted as defective.
- The two judges run the site. They are independent of each other, not of MikroScore.

## Commands

```bash
git checkout 29bb426 -- src/content      # only if the pages have changed since; undo afterwards
pnpm quality:audit prepare --plan data/quality/audits/baseline-1.json
python3 scripts/quality/worksheet.py write reports/quality/audits/baseline-1/worksheet-Yona.json yona.xlsx
python3 scripts/quality/worksheet.py read yona-filled.xlsx yona.json
pnpm quality:audit compare --plan data/quality/audits/baseline-1.json yona.json sarah.json
```

`prepare` stops if the pages differ from the plan. `read` stops if a statement in the file was changed. `compare` stops if a line is missing or contradicts itself.
It prints counts and writes the differences to a private file. Everything private stays below `reports/`, which Git ignores.

## Next audits

A new plan file with the head of `main` on the first day of the month as seed. Statements may be drawn again; that is part of a random draw. Results of different audits are shown side by
side and joined only if taxonomy and rules are the same.
