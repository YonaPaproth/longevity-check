# MikroScore

**Evidence-based supplement and longevity information for informed decisions.**

[Visit mikroscore.com](https://mikroscore.com) · [Issues](https://github.com/YonaPaproth/longevity-check/issues) · [Pull requests](https://github.com/YonaPaproth/longevity-check/pulls)

MikroScore is a bilingual (German and English) platform for evaluating supplement ingredients, products and health claims, with a focus on scientific evidence, transparency and the European regulatory context (including EFSA and BfR).

The platform is educational and does not provide personalized medical advice. Evidence quality, uncertainty and limitations matter as much as reported benefits.

## What we build

- Ingredient dossiers, product reviews and claim checks.
- A structured study registry and evidence knowledge graph.
- Nutrition checks, a stack builder and research exploration tools.
- An evidence API and reproducible data-quality checks.

## How to get involved

You do not need to be a developer to contribute. Scientific and product contributors can use GitHub issues to review publications, report evidence gaps, propose improvements and define acceptance criteria. Technical contributors can implement reviewed changes through pull requests. Start with [CONTRIBUTING.md](CONTRIBUTING.md).

Use the existing **MikroscoreDevOps** GitHub Project to coordinate priorities, ownership and progress. An issue is the unit of work; a pull request is the unit of proposed change.

**English is the default working language** for new issues, pull requests, project planning, repository documentation, code comments and AI-agent handovers. Preserve original publication titles, stable identifiers and German/English website content. Historical documentation may remain German until translated and reviewed.

## Architecture

| Layer | Technology |
| --- | --- |
| Website | Astro 6, MDX, Tailwind CSS 4 |
| Data and validation | YAML, TypeScript, Zod |
| Knowledge graph | File-based JSON entities and relations, Cytoscape |
| Tooling | Node.js, pnpm, Playwright |
| Hosting | Vercel |

### Source of truth

Ingredient and product YAML files are the authoritative content sources. Generated pages and graph files must not be edited manually.

```text
data/sources/ingredients/    Ingredient YAML
data/sources/products/       Product YAML
data/sources/studies/        Central publication registry
data/scripts/                Content and graph generators
src/content/                 Generated bilingual content
data/entities/               Knowledge graph entities
data/relations/              Knowledge graph relations
src/                         Website and application code
scripts/                     Validation and audit tools
tests/                       Browser tests
```

Source changes and their generated outputs must be reviewed together. See [source schemas](data/sources/schema.md) and [repository instructions](AGENTS.md).

## Scientific quality

A citation identifier or a successful metadata lookup does not prove a claim. Reviews distinguish publication metadata, relevance, fidelity to reported findings, limitations and human approval.

- Check publication identity and study design, population, intervention, outcome and limitations.
- Document whether the abstract or full text was reviewed; never invent citations, effect sizes or sample sizes.
- Use lawful full-text links when available. Do not commit unauthorized copies of publications.
- Keep unreviewed audit findings in the private working locations specified in AGENTS.md.
- Human approval is required; automated reconciliation and citation audits do not approve scientific claims.

See [audit documentation](data/audit/README.md) and [claim-review schema](data/schema/claim-review.schema.json).

## Local development

Requirements: Node.js 22.12 or newer (use the version in `.nvmrc` for CI alignment) and pnpm 10.30.3.

```bash
git clone https://github.com/YonaPaproth/longevity-check.git
cd longevity-check
pnpm install --frozen-lockfile
pnpm dev
```

Before submitting a code or data change, follow the applicable checks in AGENTS.md:

```bash
pnpm exec playwright install chromium
pnpm validate:all
pnpm validate:drift
pnpm test:validators
pnpm build
pnpm test
```

Additional audits include `pnpm audit:health-claims:baseline`, `pnpm audit:citations --slugs a,b` and `pnpm validate:claim-reviews`. The current health-claims audit has limited English coverage; passing checks is not equivalent to scientific or regulatory approval.

## Safe contribution workflow

1. Agree on an issue, scope and acceptance criteria.
2. Work on a dedicated branch; agents use separate worktrees and the branch convention in AGENTS.md.
3. Make scoped changes and run the relevant checks.
4. Open a pull request against `main` with a linked issue, test results, evidence sources where applicable and known risks.
5. Obtain human review and production approval before merging.

Do not push directly to `main`, bypass quality gates, expand regression baselines to conceal new findings, or expose secrets. Agents must not merge or deploy. Merging may trigger a Vercel production deployment.

[AGENTS.md](AGENTS.md) remains the detailed authoritative operational guide, including concurrency limits, baseline rules, audit procedures and generation commands.

## Project status

MikroScore is actively developed. Use the GitHub Project and issues for current priorities rather than treating historical documentation as an active backlog.

## License

MikroScore uses two licenses. Copyright 2026 Yona Paproth and Sarah Rahmati, and contributors.

| What | License |
| --- | --- |
| Code: everything not listed below, including website templates, scripts, tests and configuration | [MIT](LICENSE) |
| Content and data: `src/content/`, `data/` (except `data/scripts/`), `research-cache/`, `backlog/`, `public/llms.txt`, `public/llms-full.txt`, and the text published on the website | [CC BY-SA 4.0](LICENSE-CONTENT) |

To reuse content, credit "MikroScore (mikroscore.com)", link to the source page and the license, say if you changed anything, and share adaptations under the same license.

Not covered by these licenses:

- The MikroScore name and logo.
- Third-party material, such as publication titles and quotations, linked full texts, records from external databases, and product and brand names. The rights and terms of their owners apply.
