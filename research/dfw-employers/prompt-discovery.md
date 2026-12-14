# Finding employers from a role prompt

Research and local snapshot audit, December 11, 2026

Build a searchable history of employer activity independently of saved searches. Each prompt produces a watchlist with evidence, plus a separate queue of promising employers to investigate. Only verified open positions enter new-job alerts. Even an exhaustive search of public sources misses private recruiting, unadvertised openings and inaccessible sites.

## What the current system misses

The local research export contains 36,173 candidate records. The desktop data folder contains 1,065 monitoring records. Their populations and refresh dates can differ. Run `node research/dfw-employers/audit-discovery.mjs --list` from the repository root to reproduce the comparison.

| Research signal | Rows | Same domain | Board ID only | Unresolved |
|---|---:|---:|---:|---:|
| DFW entry-level | 63 | 43 | 12 | 8 |
| US remote entry-level | 301 | 22 | 223 | 56 |
| Entry-level history | 412 | 68 | 281 | 63 |

Groups overlap. The audit matches exact domains or platform and tenant tokens. Shared boards, alternate brands, site versus sitemap identifiers and stale snapshots can distort the result. A match does not establish a successful recent scan. The historical field can include still-open jobs. These are existing tech/PM classifier signals, not verified results for a new prompt.

Investigate Amazon, CVS Health (recorded under aetna.com), FedEx, Ericsson, Humana, AmpThink, myit and OctaPulse first. Check snapshot dates, ownership, source support and latest successful read before adding duplicates.

Three places constrain recall today. The research merge in `06_merge.mjs` ranks employers for tech/PM. The career-site step in `11_career_sites.mjs` screens page titles before reading details. The desktop importer in `sample-app/server/src/import.ts` drops unselected tiers and records without supported sources. Changing the title prompt alone cannot recover discarded evidence.

## How a prompt becomes a watchlist

1. Extract duties, titles, seniority, must-haves, preferences, exclusions, location and work arrangement. Preserve the original text and show ambiguous terms. The current parser maps PM to product manager. Keep project and program management as separate possibilities when context is unclear.
2. Expand each role using [O*NET alternate titles and tasks](https://www.onetcenter.org/database.html). Allow several occupations per role. Use AI to suggest additional wording and require supporting text for every match. Keep different seniority levels distinct.
3. Search historical and current postings by title and duties. For example, for “entry-level software developer in DFW or fully remote from Texas, no internships,” retrieve Software Engineer I, Applications Developer, Programmer Analyst and new-grad technology programs. For Programmer Analyst require development duties. For rotational programs verify a software track. A mandatory five years conflicts with entry level. Missing experience goes to review.
4. Verify each opening independently. Map all worksites to the 11 DFW counties. For remote work check [JobPosting location and applicant restrictions](https://developers.google.com/search/docs/appearance/structured-data/job-posting) plus description text. Reject Texas exclusions. Route vague “remote” and contradictory evidence to review. A Dallas office and a developer posting in Boston do not jointly prove local developer hiring.
5. Group by verified employer and keep subsidiaries, staffing firms and clients distinct. Store aliases, official domain, employer-linked career URLs, platform tenants and paths. Save job ID, source URL, title, supporting excerpt, worksite, restrictions, published date if known, first/last seen and scan status. Version the prompt so new searches can re-evaluate old postings.

## Where to expand coverage

| Channel | Practical use | Limit |
|---|---|---|
| Employer sites, public recruiting boards and existing startup feeds | Discover new tenants from official links. Collect the permitted public inventory before applying role rules. Save pagination progress and revisit incomplete scans. | A blocked scan cannot establish zero openings or close old jobs. |
| [CareerOneStop Business Finder guide](https://cloudfront.careeronestop.org/TridionMultimedia/tcm24-50399_PDF_changeoccupationuserguideACC.pdf#page=3), Overture, chamber lists, school districts, universities and public agencies | Sample by occupation, industry and city. Include regional branches and employers outside tech. Check permitted reuse before bulk imports. | Business presence alone is weak evidence. |
| [Census County Business Patterns](https://www.census.gov/data/developers/data-sets/cbp-zbp/cbp-api.html) | Compare local establishment counts by county and industry to identify underrepresented sectors. | Counts establishments, not unique employers or openings. |
| [Labor Department disclosure files](https://www.dol.gov/agencies/eta/foreign-labor/performance) | Search by occupation, title and worksite across years. Keep filing date and employer identity. | Filings do not establish hires, junior eligibility or current openings. |
| [Lightcast US postings](https://docs.lightcast.io/data-shares/docs/us-job-postings) | Optional licensed pilot. Compare company counts by role, region and time against local history. | Confirm historical depth, remote filters, record access and retention rights before buying. Aggregate results need verification. |

Run national remote discovery independently of local offices. Retain employers outside DFW when a matching job explicitly allows Texas residents. Search employer pages and authorized search indexes for title variants combined with “United States remote”, “Texas remote” and early-career program terms. Use results to locate original sources.

## Priorities and validation

Keep evidence strength separate from monitoring health. Display **open match**, **previously advertised**, **possible fit** or **insufficient evidence** alongside **complete**, **partial**, **blocked**, **stale** or **source unknown**. Show the supporting link and date. Rank verified matches first, then repeated recent historical matches, then weaker leads. Use a configurable 24-month lookback as a starting point, with actual history depth visible.

First reconcile the eight local gaps and preserve unmonitorable employers in a discovery table. Next collect role-independent history and re-evaluate it for each prompt. Then expand the weakest county and industry combinations and run national remote discovery weekly. Keep frequent job checks separate from this slower research.

Test a software role, a management role and a non-tech role against an independently assembled set of known employers. Measure recovered known employers, verified matches among the top 25, false remote eligibility, successful inventory scans and additional verified employers per source. Review rejected examples too. Report coverage relative to the benchmark only. No public denominator exists for every employer willing to hire for a particular prompt.
