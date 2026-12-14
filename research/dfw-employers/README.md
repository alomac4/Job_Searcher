# DFW employer research

Finds employers in the Dallas–Fort Worth area that hire, or have hired, entry-level tech / product / project management / software engineering staff, plus employers hiring remote within the US. All output goes to `.local/dfw-research/` (git-ignored).

```powershell
node research/dfw-employers/run.mjs          # refresh open jobs, re-rank, rebuild report (run daily or weekly)
node research/dfw-employers/run.mjs --full   # rebuild everything (monthly)
```

## Area

The 11 counties of the Dallas–Fort Worth–Arlington metro (Collin, Dallas, Denton, Ellis, Hunt, Kaufman, Rockwall, Johnson, Parker, Tarrant, Wise) plus an outer ring (Hood, Grayson, Somervell, Navarro) tagged `outer`. Boundaries and every city/CDP come from US Census TIGERweb (`01_scope.py`). Matching is by county, not radius.

## Sources

| Step | Source | What it proves |
|---|---|---|
| `02_discover_boards.mjs` | Common Crawl URL index | Which companies have public Workday / Greenhouse / Lever / Ashby job boards |
| `05_poll_ats.mjs` | Public job APIs: Greenhouse, Lever, Ashby, SmartRecruiters, Workable, BambooHR, Paylocity, Recruitee, Rippling, Jobvite (HTML list, robots.txt checked) and Amazon (amazon.jobs search JSON, Texas) | Jobs open **now** in DFW or remote-US, with role family, level, citizenship/clearance flag. Appends to `history/ats-jobs-seen.jsonl` so "hires entry-level in general" builds up across runs |
| `03_wikidata_osm.mjs` | Wikidata, OpenStreetMap | Companies headquartered in the counties; office locations |
| `03b`, `03c` | Wikidata | Employee counts and official websites, so big employers with DFW campuses (JPMorgan, State Farm, Goldman, Schwab, Lockheed…) are recognised |
| `04_overture.py` | Overture Maps places | Tech businesses and large-employer types on the map, by county and city |
| `07_import_lca.py` | DOL H-1B/PERM disclosure files | Past tech/PM filings at DFW **worksites**, with wage Level I = entry level. dol.gov blocks automated downloads: download the LCA and PERM `.xlsx` files from https://www.dol.gov/agencies/eta/foreign-labor/performance in a browser and put them in `.local/dfw-research/raw/dol/` |
| `data/dfw-major-employers.json` (in `06`) | Dallas Regional Chamber 2026 Economic Development Guide: Top Employers and Centers of Excellence | DFW headcount band for the region's ~200 largest employers, and which of them run a DFW tech/innovation hub. These employers are at least tier B |
| (in `06`) | Greenhouse/Lever/Ashby boards with any DFW job | Startups and smaller companies with a DFW office, even when no tech/PM role is open today (`dfw-office-on-job-board`) |
| (in `06`) | yc-oss open dataset of Y Combinator companies (`raw/yc/all.json`, from https://yc-oss.github.io/api/companies/all.json) | Active YC startups located in DFW |
| `13_major_employers.mjs` | All of the above | Top-down check, largest first: chamber employers by DFW headcount, then other 1,000+ and 500+ companies with DFW sites. For each one it gives a verdict (tech hub / hires tech/PM / no DFW tech jobs seen / unknown) and the next step. Writes `major-employers-check.csv` and `major-employers-gaps.json`. Run `DOMAINS_FILE=major-employers-gaps.json node 08_detect_careers.mjs` to look for the missing careers pages |
| (in `06`) | USCIS H-1B Employer Data Hub FY2023 | Employers headquartered in DFW cities that hire professional staff |
| `08_detect_careers.mjs` | Employer websites | Careers page URL and which hiring platform it uses (robots.txt respected, ≤4 requests per site) |
| `11_career_sites.mjs` | Employer career sites (Phenom, Radancy, Avature, iCIMS, SuccessFactors, Eightfold) and Oracle Recruiting Cloud | Jobs at big employers that don't use the platforms above. Reads each site's sitemap and fetches only job pages whose title looks tech/PM (and whose URL city, when present, is in DFW). Then reads the schema.org `JobPosting` data on the page. Oracle tenants are read through the public candidate API. Hosts come from `08` plus a seed list of major DFW employers and staffing firms. robots.txt and Crawl-delay are respected, with one request per host every 1.5 s and at most 250 job pages per host per run. `raw/site-cache/` keeps what was read, so later runs fetch only new postings. Hosts that answer 403/429 are left alone |

| `14_startups.mjs` | Y Combinator, VC portfolio job boards, Hacker News, remote-job feeds | Startups in DFW or hiring remote in the US. (1) YC companies marked hiring in the yc-oss dataset: their public jobs pages on ycombinator.com, with minimum experience. (2) Getro portfolio boards of Techstars, Khosla, Menlo, General Catalyst and Accel: job sitemaps + JobPosting pages, one page per company first, because it links the company's own job board. (3) The last three Hacker News "Who is hiring?" threads (Algolia HN API): posts naming DFW or remote US. (4) Remotive, Remote OK, Himalayas and Jobicy APIs, read at most every 6 hours, with credit and links back as their terms ask. Every job-board link found this way goes to `startup-tokens.json`, which 05 polls in full. Writes `ats-jobs-startups.json`, `hn-hiring.json` |
| `data/career-sources.json` (in 05, 11) | Hand-checked | Career hosts of big DFW employers that 08 could not detect (AT&T, Walmart, FedEx, UPS, 7-Eleven, Raytheon, L3Harris, McKesson, Baylor Scott & White, PepsiCo, Ericsson...), and the Amazon job search. 11 also tries the `careers.` and `jobs.` subdomains of every big employer still listed in `major-employers-gaps.json` (own subdomains only, so a hit is the employer itself; `GUESS=0` turns this off) |

H-1B/PERM data is used only as evidence that an employer hires junior tech staff in DFW; it says nothing about visa needs. Defense and aerospace employers that hire only US citizens barely appear in it, which is why jobs mentioning citizenship or clearance are flagged separately.

Not used: **Wellfound** (terms forbid scraping; bot protection), **Built In** (aggregator; not needed once the companies' own boards are read), **UKG/UltiPro job lists** (robots.txt disallows the listing endpoint), **Microsoft careers API** (answers 429 to automated requests), **Getro's search API** (private; the public pages and sitemaps are used instead), **Hiring Cafe** (every page, including its sitemaps, is behind a Cloudflare bot challenge), **LinkedIn/Indeed** (terms forbid scraping). Hiring Cafe itself aggregates the same platform job boards polled here.

## Tiers (`06_merge.mjs`)

- **A — entry-level evidence:** an entry-level/intern tech or PM job open in DFW now, seen in an earlier run, or a wage Level I tech/PM filing at a DFW worksite.
- **B — hires tech/PM in DFW:** tech/PM jobs open in DFW at any level, repeated filings, a large DFW-headquartered company, or a 5,000+ employee company with DFW sites.
- **C — likely:** tech business with a website, entry-level remote-US jobs, DFW-headquartered company, 1,000+ employees, or 20+ DFW locations.
- **D — possible:** other large-employer types (banks, insurers, hospitals, manufacturers…) without further evidence.

`employers.json` includes a Lincoln–Petersen coverage estimate from the overlap between independent lists. Treat it as rough: imperfect name matching lowers overlap and inflates the estimate.

## Limits

- Workday rate-limits across all its customer sites. Workday is polled separately (`ATS=workday`): one request every 15 s overall, a 5-minute pause after any 429, a 2-hour budget per run, sites linked from DFW employers' careers pages first. Results accumulate in `ats-boards-workday.json`; each run continues with the sites polled longest ago, so full Workday coverage takes several runs.
- Career sites without a job sitemap or without JobPosting data on their job pages (and sites that refuse automated requests, such as Fidelity) are not read. `sites.log` lists each host's outcome.
- Federal jobs (`12_usajobs.mjs`) need a free key from https://developer.usajobs.gov/apirequest/. Put `USAJOBS_API_KEY` and `USAJOBS_EMAIL` in `.env`; without them the step is skipped. GS-9 or lower and Pathways (Recent Graduates / Student) postings count as entry level. All federal jobs are flagged as citizenship-required.
- Small employers that hire through referrals or LinkedIn only will not appear anywhere public.
