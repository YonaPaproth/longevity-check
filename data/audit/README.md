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

`scripts/audit-dossier-integrity.py` (Python 3 with PyYAML) counts how often known defect types occur across all ingredient dossiers: cited identifiers that belong to another paper, study types mapped too high, evidence levels that do not fit the listed studies, dose units and dose basis, aliases of distinct forms, safety ratings without scope, relations without a source, and product scores above their ingredient. It is read-only, uses no language model and is not a CI gate.

```bash
python3 scripts/audit-dossier-integrity.py --fetch-pubmed reports/pubmed.json   # network: eutils.ncbi.nlm.nih.gov
python3 scripts/audit-dossier-integrity.py --metadata reports/pubmed.json --details reports/details.json --queue reports/queue.csv
```

The printed summary and `--summary` contain counts only. `--details`, `--queue` and the PubMed file are private review material and belong in the git-ignored `reports/`. A hit is a reason to look, never a finding on its own. Signals that match words or numbers (`A6`, `A8`, `H2`, `H3`, `I1`) have many false positives.
