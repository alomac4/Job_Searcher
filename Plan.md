# PLATFORMS
Mobile:
    - Andoid
    - IOS
Desktop:
    - Mac OS
    - Windows

# Tech Stack

* Frontend: Typescript, + React Native for mobile 
* Backend: Typescript, Node JS
* Database: MongoDB

# Functionality
- Every "selected time" starts agentic powered job monitor
- show search estimate for each new search after first run
- searches directly on employer website
- before first run during setup stage user defines location radius or areas of cities( search for all cities first within that radius), make a long time research on ALL business in that location and which hire fully remote in user's country which may hire or have records of hiring for roles i need. it may require a lot of computation to analyze tens of thousands of businesses.
- after that search all those business selected for updates
- Job Monitor: find all jobs which fit my job search criterion based on my resume which were created within 3h. It gathers job name, Description, how minutes ago posted(either it written or), and link to apply.
- Keywords gather: Gather keyword from job post and suggest what keywords can be added to my current resume
- Autofill: At first app start, ask user to import resume. Parse resume and also ask additional info about user to autofill applications like workday type. When application opened inside app, apply button is clicked on website, app autofills page, when next page turned it also autfill that page too.
- JOB LIST: list of parcered jobs with job name, company, how many minutes/hours ago posted(dynamically update)
- Ability to connect claude, chat gpt sub or local model as your agentic AI to complete functions
- Send notification with short summary of the report
- Each report should not contain repeated jobs from previous reports(check by job id)
- List of previous reports.
- Summary of most in demands skills for specific role search tab and descriptive statistics from all reports done for this role.
- Using PC as server, have desktop and mobile apps connected to that server. User setup server on his own personal PC, have a easy script to install, and then have descriptive guide how to connect mobile/desktop app to this server.

# FrontEnd Design
- Use current trends from Google/Apple for design. 

# Implementation
- Use subagents for generating vectoral database for search/Analysing application and resume for keywords/Check all gathered applications for correctness/Generate descriptive statistics for specific search based on reports.

# Clarified M4/M5 public-job workflow
- Gather the selected employer's unfiltered public inventory before applying personal role, geography, keyword or resume criteria. Public recruitment platforms linked by the employer are in scope only through an explicitly approved tenant/path; no employer login or application submission.
- Traverse pagination, detail pages and supported dynamic load-more/infinite-scroll controls. Bounded batches pause durable enumeration rather than silently truncate it. Unsupported platforms, access controls, result windows, missing details and unresolved counts remain blocked/incomplete.
- Preserve full parsed published descriptions, stable employer IDs, all established locations and remote restrictions, listing/apply links, posting observations and fetched-page evidence. Unknown posting time remains visible and is never labeled posted within three hours.
- After observed inventory traversal, deliver matching and needs-review jobs with evidence-based keywords and conditional resume suggestions. Never infer candidate qualifications. Suppress previously reported employer job IDs.
- Durable local report files and authenticated dashboard receipt are the implemented delivery channels. Email/mobile push require a separately configured destination and receipt validation; do not claim them from a local outbox count.
- AI subscription sign-in, production credential storage and native MongoDB Search are optional independent workstreams, not prerequisites for public inventory collection, deterministic matching or report delivery.
- Existing checkpoint 062 sources/evidence remain historical sealed evidence. Current block requirements, implementation boundaries and validation are documented in C:\Work\Job_Monitor\docs\M4-M5-public-inventory.md.

# Locally testable device-client continuation
- Byte-bounded whole-record legacy/history/discovery and ready-only inventory readers; expanded report disclosure requires a fresh owner-approved v2 scope, never a silent upgrade.
- Windows CurrentUser DPAPI device vault with explicit new-file plaintext import and no plaintext fallback; pinned TLS identity and source files preserved during confirmed offline certificate re-trust.
- Separate exact-host/token loopback companion reader with no owner token, arbitrary proxy, enrollment, acknowledgment, employer navigation or application actions.
- Implementation/usage/limits: C:\Work\Job_Monitor\docs\Device-connection.md. Native apps, other OS providers, real-device and independent production-security acceptance remain open in C:\Work\Job_Monitor\docs\Project-completion.md. Historical release/evidence paths must not be modified or resealed.