# Job Monitor — desktop app

A desktop version of the architecture in [Plan.md](../Plan.md). It runs the search system from [research/dfw-employers](../research/dfw-employers/README.md).

- **Desktop app** (Electron, TypeScript + React). The job-search server runs inside the app.
- **Keeps running in the tray.** Closing the window doesn't stop scheduled searches. Use the tray icon to reopen the window or to quit.
- **Android app (optional).** `release/JobMonitor.apk` shows your PC's Job Monitor on the phone, with its own autofill apply screen. The PC does the searching, so it must be on.
- **Storage.** JSON files by default. Uses MongoDB when `MONGODB_URI` is set.

## Use it (PowerShell, in `C:\Work\Job_Monitor\sample-app`)

```powershell
npm.cmd run desktop      # build and open the app
npm.cmd run package      # make release\JobMonitor-win32-x64\JobMonitor.exe (copy that whole folder to install)
npm.cmd run android      # make release\JobMonitor.apk (needs the Android SDK and a JDK 17+)
npm.cmd test             # offline tests
```

If PowerShell refuses `npm`, use `npm.cmd`.

**Where data is kept:**
- From source: `sample-app\.data`.
- Packaged app: `%APPDATA%\Job Monitor\data`.

On first start the app loads the employer research automatically if it can find `.local\dfw-research`. Settings → "Reload employer research" loads it again after a research refresh.

## What you see

1. **First launch: your resume.** Drop in a PDF or Word (.docx) file. The app reads these details:
   - contact details and summary
   - skills
   - each position: title, company, dates and bullet points
   - education, projects and certifications

   You check and correct them, then save. You can change them any time from **My resume** in the sidebar.

2. **Search.** Describe the roles you want in plain words, for example "entry level software engineer, data analyst". The app shows how it read your prompt and how many jobs already found would match. Then you choose:
   - **Experience level.** This is set from your wording, and you can change it.
   - **Location.** Choose any city, region or country, or leave the list empty for all locations. Choose remote, hybrid, on-site or any arrangement. Set defaults and add employer boards in Settings.
   - **How often to search.** From every 15 minutes to once a week.
   - **Initial lookback** covers 1 hour to 30 days. An optional start date overrides it and includes that UTC day. Backfill is limited to available listings and recent local observations. Expired, deleted or inaccessible jobs may be unavailable.
   - **Automatically score new matches with AI** is off by default. Enable it per search to send a resume summary and shortlisted job details to your configured provider. This may consume subscription usage or API credits.

   Your searches are listed next to the form. Each one can be paused, edited, run now or deleted.

3. **Previous searches.** Every run of every search, with the jobs it found:
   - A job appears only once per search, and the same posting found on two sites is shown once.
   - Each run lists skills the jobs ask for that your resume doesn't mention.
   - **Score fit with AI** rates each job 0–100 against your resume, with a one-line reason, and can list the best fits first.
   - Choosing one search shows its statistics across all runs: most requested skills (and which are missing from your resume), jobs per week, posting locations and remote share, levels, top employers, median years of experience asked, and how many matching jobs are open right now.
   - You can save any job.

4. **Saved jobs.** The jobs you saved, each with a status (saved, applied, interviewing, offer, not selected) and notes.

For employment timing, try **New grad SWE, start in Summer 2027 strictly**. Reports show the matching start or program timing from the job title or description. The posting lookback is independent.

**Rework resume** ranks existing projects and skills against the listing and previews a supported single-page Jake’s Resume PDF. Choose **Apply with this resume**, then **Attach reviewed resume** at the upload step. Verify the upload before submitting.

**Apply · autofill** (desktop app and Android app) opens the employer's application inside Job Monitor and fills empty fields from Settings → Application details. It fills:
- name, email, phone, address, links, salary and start date
- yes/no questions on work authorization, sponsorship, age and living in the US
- dropdown lists such as Greenhouse's country, city and yes/no pickers: it clicks each one open and picks the matching choice.

It keeps filling as new pages and fields appear (Workday and other multi-page forms). If a page clears a field while loading, it fills it again, at most 3 times. Use **Fill this page** to retry. Voluntary answers use only choices you saved. **Draft with AI** sends the question, posting and resume evidence to the configured provider for an editable draft. You control navigation and final submission. Fields you type in or click are left alone. The apply window keeps its own sign-ins (for example your Workday accounts). **↗** opens the page in your normal browser instead.

Tested on live application pages, filled with made-up details and never submitted:

| Site | Filled |
|---|---|
| Greenhouse | name, email, phone, phone country, city (picked from its list), LinkedIn, "do you live in the US", sponsorship |
| Lever | full name, email, phone, LinkedIn, GitHub. Its "current location" list didn't load in testing, so that field is left for you. |
| Ashby | name, email, phone, LinkedIn |
| Workable | first and last name, email, phone |

Workday wasn't tested because it needs an account. Free-text questions ("why this role?") are always left for you.

## Android app

1. On the PC, open Settings → Phone and other devices. Switch on **Allow devices on my home network**, then press **Show pairing code**.
2. Copy `release\JobMonitor.apk` to the phone and open it. Android asks once to allow installing apps from your file manager.
3. In the app, type the PC address shown in Settings (for example `192.168.1.20:3100`) and the 6-digit code. The code works once and expires after 10 minutes. Five wrong tries cancel it.

The phone app works like the PC: searches, results, statistics, saved jobs and your resume.
- **Apply · autofill** opens the employer's page in the app's apply screen and fills it the same way, dropdowns included. **Browser** continues in Chrome. Use the reviewed PDF or choose a file from your phone.
- **Away from home:** addresses starting with `100.` are Tailscale. With Tailscale on the phone, the app works away from home too.
- **Signing:** the apk is signed with this PC's Android debug key. It is for your own phone, and later builds from this PC install over it.
- **Privacy on the phone:** autofill runs inside the employer's page, so that page could read the details being filled in. An employer can read any information entered into its form on either device.

## Title wordings (AI agent)

Employers title the same job differently. A software engineer posting might be called "Application Developer", "Programmer Analyst" or "SDE I". When you create a search, or press "Find other job titles", an agent reads your request plus the role part of your resume and writes three lists:

- **Same work:** titles employers use for what you asked for. These are matched as exact phrases.
- **Related roles your resume fits:** off until you switch them on.
- **Skip titles containing:** words that mark a different kind of work, such as "sales engineer" or "field engineer".

All three lists can be edited in the search form, and every run of that search uses them. Runs also collect jobs whose titles match these wordings even when the titles aren't on the built-in tech list.

Choose your AI provider at first launch. To change it later, open your profile or use the AI button. Job Monitor reuses the selected program’s session on the PC. Follow the [Claude and ChatGPT sign-in instructions](../README.md#connect-claude-or-chatgpt) if you need to connect an account.

| Option | Cost | Notes |
|---|---|---|
| Claude Code, your Claude subscription | Counts toward your plan's usage limits | Uses the `claude` program, including the one bundled with the VS Code extension. Sign in with `claude auth login`. |
| Claude API key | Pay per use; billed separately from a subscription | Model `claude-opus-5-5`. The key is stored encrypted for your Windows account (DPAPI) and never shown again. |
| Codex CLI, your ChatGPT subscription | Counts toward your ChatGPT plan's limits | Install with `npm install -g @openai/codex` and run `codex login`. Runs read-only in an empty temporary folder. |
| Ollama (local) | Free | Start Ollama and choose Find models. |
| Local server | Local | Start an OpenAI-compatible server on this PC and enter its loopback address. Select a chat model that supports structured JSON. |
| Off | Free | Built-in title variants only. |

If the chosen option fails, the built-in list is used and the search shows why. Only role details are sent: headline, skills, past job titles, degree and certifications. Never your name, email, phone, links or location.

## How searching works

- A run reads the employers' own job sources directly, then checks every search that is due:
  - job-board APIs: Greenhouse, Lever, Ashby, SmartRecruiters, Workable, BambooHR, Paylocity, Recruitee, Rippling, Jobvite, and Workday
  - Oracle's career API and Amazon's job search
  - career-site sitemaps with schema.org JobPosting data (AT&T, Walmart, FedEx, UPS, Raytheon, Capital One, State Farm…)
  - startups: Y Combinator company job pages, and the portfolio job boards of Techstars, Khosla, Menlo, General Catalyst and Accel
  - remote-job feeds: Remotive, Remote OK, Himalayas, Jobicy. Their jobs show **via …** and link to the feed's listing, as their terms ask, and each feed is read at most every 6 hours.
- Each run reads for up to the time limit in Settings (20 minutes by default) and continues where it stopped on the next run.
- Due searches share a crawl. The monitor applies filters locally and reports each ID once per search. Rolling searches extend their lookback across missed runs and source failures. A fixed date also admits date-only listings. Unknown publication times count only when newly observed after the source baseline.
- Reports are saved before automatic scoring. Unscored jobs with descriptions are batched across enabled searches, up to 25 per batch. Matching job, description and resume inputs reuse saved scores. Reports preserve their original scores. Missing details wait for later crawls. Pausing a search pauses its queue.
- The queue runs after collection and checks every minute while idle. Provider errors delay automatic attempts for an hour. Pending work survives a restart. Manual scoring remains available.
- Posting times are shown only as precisely as the employer gives them.
- **Politeness:**
  - one honest User-Agent
  - one request per site every 1.5 s
  - robots.txt respected
  - one shared slow lane for all Workday sites
  - sites that refuse are left alone for 6 hours
- No logged-in sessions, proxies, LinkedIn or Indeed.

## Not done yet

- **Resume formats:** only PDF and .docx. Scanned image PDFs can't be read, and old .doc files must be saved as .docx first. Parsing is rule-based, which is why the review step exists.
- **Matching:** rules-based, so it is fast and you can see what will match. Fit scoring can be manual or automatic.
- **Autofill:**
  - Fills text fields, standard and custom dropdowns, and yes/no questions. File uploads and free-text questions are left for you.
  - Not tested on Workday, which needs an account.
  - The Android apply screen was tested by running its script in a phone-sized desktop window. The app itself was built but not run on a phone here.
- **Android app:** needs the PC to be on, because the PC runs the searches. There is no iPhone app.
- **Packaging:** both builds are for personal use.
  - The Windows app is an unsigned folder containing JobMonitor.exe, and SmartScreen asks once.
  - The apk is signed with the debug key.
- **Privacy:** the desktop app encrypts the resume and settings (which hold the autofill details) for your Windows account (`resume.json.enc`, `settings.json.enc`), and an older plain file is converted the first time it is opened. The server started on its own (`npm start`) cannot read them, and it never overwrites them. Jobs, searches and reports are not encrypted. With MongoDB, nothing is encrypted.
- **Codex (ChatGPT) provider** uses the Codex CLI. Installation detection alone cannot verify an active subscription.
- **MongoDB:** the storage code is written but not tested against a live database.
