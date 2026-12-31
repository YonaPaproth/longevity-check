# Public full-text links for the cited studies

`fulltext-links.csv` and `fulltext-links.json` list, for every study the content **cites** (study registry, ingredient sources and pages), where a **legal, public full text** can be read, with license, version and the source of that information. They contain **links only**: no full text is downloaded, stored or committed, and there is no local database or index.

Reviewers (and the citation audit) use the links to read the original publication behind a statement. Studies without a free full text keep their abstract and DOI/PubMed links.

## Columns

| Column | Meaning |
|---|---|
| `pmid`, `doi`, `pmcid` | identifiers (a DOI without PMID appears when Europe PMC does not index it) |
| `title`, `year`, `journal`, `dossiers` | bibliographic data and the dossiers that cite the study |
| `access` / `access_label` | `xml` Full text XML available · `pdf` Full text PDF available · `restricted` Restricted access · `abstract_only` Abstract only · `invalid` Invalid or unresolved reference |
| `link_kind`, `link_url` | best public full text: `xml` (Europe PMC open-access JATS), `pdf`, or `html` (an open landing page when no PDF URL exists); `none` if there is no legal free full text |
| `license`, `version` | license and publication version (`publishedVersion`, `acceptedVersion`, `submittedVersion`) as reported by the source |
| `link_source`, `oa_status` | `europepmc`, `unpaywall` or `openalex`; open-access status (gold, hybrid, green, bronze, closed) |
| `pubmed_url`, `doi_url`, `europepmc_url` | landing pages, always listed when the identifier exists |
| `notes` | for example "free to read, no explicit open license", "PMC copy without an open reuse license", "no DOI and no PMCID" |

`access` is decided in this order: open-access XML in Europe PMC → another free, legal full text (Unpaywall, OpenAlex, Europe PMC links) → restricted (a DOI or PMCID exists, no legal free copy) → abstract only (neither DOI nor PMCID) → invalid (the PMID/DOI cannot be resolved, or a source was unreachable: rerun).

## What the links are not

- **Not legal advice.** License and version come from Europe PMC, Unpaywall and OpenAlex. "Free to read" without an explicit open license (for example bronze open access or an accepted manuscript) is listed so you can read it, but it is not necessarily free to copy or redistribute.
- **Not a verification.** A link says where the text is, not what it says. Whether a publication supports a statement is a human review (see the claim-review schema and `AGENTS.md`).
- **A snapshot.** Access changes (embargoes end, publishers change licenses). Regenerate before relying on it.

## Regenerating and checking

```bash
pnpm fulltext:links -- --email <contact address>   # writes data/audit/fulltext-links.{csv,json}
pnpm fulltext:links -- --check-coverage            # offline: cited references missing from the file
```

The contact address is used for the "polite" pools of Unpaywall and OpenAlex (it can also be set with `FULLTEXT_LINKS_EMAIL`) and is never written to the output. Answers are cached in `.cache/fulltext-links/` (git-ignored); a rerun makes almost no requests. `--offline` uses the cache only and reports a miss as "unresolved", never as "no full text".

`--check-coverage` is a manual check, not a CI gate: regenerating needs network access, so CI only checks the structure of the committed file. Run it after adding a citation.

## Integrity audit across all dossiers

`scripts/audit-dossier-integrity.py` (Python 3 with PyYAML) counts how often known defect types occur across all ingredient dossiers and products. It is read-only, uses no language model, approves nothing and is not a CI gate. Its tests run with `pnpm test:validators`.

```bash
python3 scripts/audit-dossier-integrity.py --fetch-pubmed     # network: eutils.ncbi.nlm.nih.gov
python3 scripts/audit-dossier-integrity.py --metadata reports/integrity-audit/pubmed.json --summary --details --queue
```

**Private output.** The printed summary and `--summary` hold counts only. `--details`, `--queue` and the PubMed file (with abstracts) are private review material. A flag without a file name writes to `reports/integrity-audit/`. Inside a Git repository the script accepts only paths below `reports/` or `audit-private/` that Git confirms as ignored and untracked. It resolves symbolic links and `..` first and refuses other destinations before it reads or fetches anything.

**How to read a hit.** Every hit is a reason to look, never a verdict. Each check states its kind:

| Kind | Meaning |
|---|---|
| `confirmed-conflict` | Two metadata records disagree on identifier, title, year or study type |
| `structural` | A field is missing, shared or contradictory by plain comparison |
| `heuristic` | Word, number or threshold match, with many false positives |
| `review-candidate` | A scientific judgement is needed, for example on an evidence level |
| `unavailable` | No metadata to compare with |

**How to read no hit.** The coverage table counts records as `checked` (a comparison took place, not that the record is right), `unverifiable` (the data cannot answer the question) or `unchecked` (unreadable, not loaded, or outside a curated table). The summary also records the audited commit, uncommitted content changes, the script hash and how many studies have a title, DOI, authors, publication types and abstract.

**Citation identity.** A title that differs strongly from the paper behind the identifier is a conflict even if the first author matches. DOIs are compared where the record states one.

**Evidence levels.** The script separates meta-analyses, systematic reviews, randomized, non-randomized and uncontrolled trials, and keeps a plain "Clinical Trial" as unclear. Listed designs can contradict a level but never confirm it.

**Product scores.** The highest score per evidence level is a triage heuristic, not a scoring rule. For a product with several ingredients, the strongest one does not count as evidence for the combination. The verdict calculation is tested against `src/utils/scoring.ts`.

**Queue.** Dossiers without a recorded content review are in the track `first-review`. Reviewed ones are in `regression` and go through the same checks, because a merged review is not a lasting verification. Add new review pull requests to `PRIOR_REVIEWS` in the script.
