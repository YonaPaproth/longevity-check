# Search Console baseline — 2026-12-25

Issue #30. Snapshot for maintainer review; technical remediation is tracked in #33 and traffic attribution in #29.

## Sources and access

The maintainer has access to the mikroscore.com Search Console property, evidenced by exported Web search performance and page indexing reports and the Sitemaps screen. Four exports dated December 25, 2026 were reviewed: three-month performance, all-known-pages coverage, crawled-not-indexed drilldown and alternate-canonical drilldown. Vercel production Web Analytics screenshots cover the last 30 days. Raw exports, private Drive links and screenshots are not committed to this public repository.

## Organic search performance

| Metric | Baseline |
|---|---:|
| Property-level impressions, last three months | 2,825 |
| Clicks | 12 |
| CTR (clicks / impressions) | 0.42% |
| Desktop clicks / impressions | 6 / 1,566 |
| Mobile clicks / impressions | 6 / 1,237 |
| Tablet clicks / impressions | 0 / 22 |

The complete landing-page export contains 128 URLs. Classify paths starting with /en/ or exactly /en as English; all other observed paths are classified as German.

| Locale | URL rows | Clicks | Page-level impressions | CTR |
|---|---:|---:|---:|---:|
| DE | 61 | 10 | 1,443 | 0.69% |
| EN | 67 | 2 | 1,694 | 0.12% |
| Total | 128 | 12 | 3,137 | 0.38% |

Page-level impressions and property-level impressions use different aggregation and must not be added or treated as identical. URL rows are not counts of indexed pages. The language split is URL-based, not a measure of visitor language. The sample of clicks is too small to establish market demand. Some exported position values were interpreted as dates by Sheets; do not use them in ranking calculations. Branded versus non-branded attribution is not reliable with sparse and anonymized query data.

### Selected country metrics

| Country | Clicks | Impressions |
|---|---:|---:|
| Germany | 7 | 1,108 |
| Austria | 3 | 95 |
| Switzerland | 0 | 49 |
| Russia | 2 | 47 |
| United States | 0 | 298 |
| United Kingdom | 0 | 118 |

DACH accounts for 10 of 12 clicks, not necessarily 10 unique people.

### Selected page opportunities

| Page path | Clicks | Impressions |
|---|---:|---:|
| /en/ingredients/mangan | 0 | 287 |
| /en/ingredients | 0 | 231 |
| /wirkstoffe/fucoidan | 2 | 213 |
| /en/ingredients/myo-inositol | 0 | 199 |
| /wirkstoffe/5-htp/ | 0 | 133 |
| /wirkstoffe/lutein-zeaxanthin/ | 0 | 105 |
| /wirkstoffe/safran | 1 | 77 |

These are candidates for technical and editorial investigation, not justification for unsupported claim changes.

## Indexing and sitemap

Coverage snapshot dated December 21, 2026: 171 indexed, 129 not indexed, 300 known URLs, 57% indexed among known URLs. This is not the fraction of all intended production pages indexed.

| Exclusion reason | URLs |
|---|---:|
| Crawled, currently not indexed | 98 |
| Alternate page with proper canonical | 25 |
| Redirect | 3 |
| Not found (404) | 2 |
| Excluded by noindex | 1 |

The drilldowns contain 98 and 25 URL rows respectively. Important ingredient pages are affected, and both slash variants appear for creatine, spermidine, choline and other pages. Alternate canonical examples include /en, /en/ingredients/kollagen and /wirkstoffe/mangan. The maintainer reports duplicate classifications in language-pair URL inspections; exact Google-selected canonical URLs have not been independently recorded.

Sitemaps screenshot on December 25: https://mikroscore.com/sitemap-index.xml; type sitemap index; submitted June 1, 2026; last read May 29, 2026; status Successful; discovered pages 0. Preserve this as the pre-remediation snapshot. The zero count is a warning, not proof of an empty or broken live sitemap. Child sitemap contents, current HTTP responses and production HTML are not verified here.

## Comparison with Vercel

Last 30 days: 3,045 visitors, 3,306 page views (1.09 per visitor), 70% Singapore, 18% China, 96% desktop, 92% Windows. The Google report covers three months, and clicks are not equivalent to visitors. Geographic/device differences and low engagement motivate #29 but do not prove automated traffic.

## Prioritized follow-up

1. P0 (#33): verify sitemap index/children, generated indexable URL inventory, live HTTP responses and Search Console processing; investigate the zero-discovery snapshot.
2. P0 (#33): verify self-referencing canonical URLs, reciprocal language alternatives, normalized slash variants, redirects, internal links and indexability for representative DE/EN pairs. Distinguish expected duplicates from unexpected locale consolidation. Preserve routes, identifiers and scientific content. Add regression tests for confirmed defects.
3. (#33, #28): classify crawled-not-indexed pages by route type and locale, then assess quality and differentiation after technical checks. Prioritize safety and evidence integrity over impression counts.
4. (#31, #32): evaluate mobile usability and privacy-preserving engagement measurements.
5. (#29): investigate audience attribution independently. No blanket geographic or crawler blocking.

Separate locale sitemaps may improve monitoring; they are not required by Google and do not guarantee indexing. No ranking or growth promises.

## Weekly review procedure

Every Friday, the maintainer exports Search Console Web performance for a rolling 28-day period (and preceding 28 days for comparison when available), plus the rolling three-month view for continuity. Record report end date, export date, property, filters, clicks, impressions, CTR, device/country breakdown, and page-level DE/EN metrics. Use exact URL prefix classification above, keep property/page aggregation separate, flag corrupted values and incomplete exports. Review query opportunities and branded/non-branded metrics only when data permits.

Capture indexing counts by exclusion reason, submitted sitemap and child status, last read and discovered pages. Record the count of intended indexable URLs from production build/sitemap when available. Compare with Vercel for the same date window, keeping clicks, visitors and requests distinct. Record changes and decisions, not personal data. Store raw exports privately; publish aggregate summaries only with maintainer approval.

First strategic review: January 8, 2027 (proposed). Review whether confirmed technical defects have been addressed, whether sitemap discovery and locale coverage are improving, and whether evidence supports changing priorities. Do not treat indexing latency as failure without investigation.

## Completion and limitations

Baseline documented; remediation and ongoing monitoring are separate work. The maintainer should review and approve this snapshot before closing #30. No Search Console settings, DNS, production code, analytics collection or credentials were changed. No live sitemap or canonical inspection was performed as part of this documentation task.
