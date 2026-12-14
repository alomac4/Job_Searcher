# Job_Searcher

Job Monitor is a Windows app that checks employer websites for new jobs in Dallas–Fort Worth and remote roles in the US. You can save searches, tailor your resume and fill out applications.

## Start on Windows

Install Node.js 24 and pnpm 10.12.4. Open PowerShell in the repository root and run these commands once.

```powershell
pnpm install --frozen-lockfile
npm.cmd ci --prefix sample-app
```

The employer list is generated locally. For a quick start with Amazon, startup boards and remote job feeds, run this once from the same folder. It keeps any existing employer list.

```powershell
$dir = ".local/dfw-research"
New-Item -ItemType Directory -Force -Path $dir | Out-Null
if (!(Test-Path "$dir/employers.json")) {
    '{"employers":[{"name":"Amazon","tier":"A","score":1,"ats":["amazon:amazon"]}]}' |
        Set-Content "$dir/employers.json" -Encoding ascii
}
```

Launch the app from the repository root.

```powershell
npm.cmd run desktop --prefix sample-app
```

## Find and apply for jobs

1. **Set up your profile.** Upload your resume and review the details you want to reuse, or skip this step to start searching.
2. **Create a search.** Try `New grad software engineer, start in Summer 2027 strictly`. Choose locations, how far back to check postings and how often to search.
3. **Review results.** Open **Previous searches** to read postings and save jobs. Closing the window keeps searches running in the system tray.
4. **Apply.** Use **Rework resume** to preview a tailored version of a supported resume PDF. **Apply · autofill** fills recognized fields. Review the answers and submit the application yourself.

For broader coverage, follow the [DFW employer research guide](research/dfw-employers/README.md), then choose **Settings → Reload employer research**. The [desktop and Android guide](sample-app/README.md) covers phone pairing and optional AI features.
