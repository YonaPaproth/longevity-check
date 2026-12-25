# Contributing to MikroScore

Thank you for helping. You do not need to be a developer: checking whether a
citation supports the sentence it is attached to is one of the most useful
things you can do.

## Ways to help

- **Check the evidence.** Compare a statement on the site with the publication
  it cites, and open a "Content correction" issue if they do not match.
- **Report a bug** or **suggest an improvement** with the matching issue form.
- **Write code or fix data.** Comment on an open issue before you start, so
  that two people do not do the same work.

Please write issues and pull requests in English. Website content stays in
German and English.

## Making a change

You do not need write access. Fork the repository, work on a branch and open a
pull request against `main`.

1. Follow the setup in the [README](README.md#local-development).
2. Edit sources, not generated files. Ingredients and products live in
   `data/sources/`; the pages in `src/content/ingredients`,
   `src/content/products` (and their `en` versions) and the graph files are
   generated from them. [AGENTS.md](AGENTS.md) lists the commands.
3. Run the checks listed in the README.
4. Fill in the pull request template. Say which checks you ran and which failed.

A maintainer reviews every pull request. Merging publishes to the live site, so
only maintainers merge.

## Rules for scientific content

- Every number and statement must come from the study you cite. Never invent or
  estimate citations, effect sizes or sample sizes.
- Give the PMID or DOI, and say whether you read the abstract or the full text.
- Report limitations as well as benefits.
- Do not commit full texts or copies of publications. Link to them.
- Disclose any connection to a supplement manufacturer or seller.

## Using AI tools

AI tools are allowed, and the maintainers use them too. Say in the pull request
if you used one. You are responsible for the result: check every citation
yourself before you submit it.

## Licensing of contributions

By contributing, you agree that your code is licensed under the
[MIT License](LICENSE) and your content and data under
[CC BY-SA 4.0](LICENSE-CONTENT), as described in the
[README](README.md#license). Only submit work you have the right to license.

## Security problems

Do not open a public issue. See [SECURITY.md](SECURITY.md).
