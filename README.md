# Job_Searcher

Job Monitor is a Windows app that checks employer websites for new jobs across occupations and locations. You can save searches, tailor your resume and fill out applications.

## Поиск работы в России

Нажмите **Русский** и откройте **Поиск**. Введите должности через запятую, например «бухгалтер, экономист». В поле региона введите «Москва» или «СПб» и нажмите Enter. Для поиска по всей России оставьте поле пустым. Отдельно выберите формат работы.

В разделе **Источники вакансий** выберите **Работа России** для поиска без ключа. Чтобы подключить **hh.ru**, в настройках приложения на ПК укажите токен доступа и контактную почту приложения из [кабинета разработчика](https://dev.hh.ru/). Без токена можно открыть поиск на hh.ru по ссылке. Для автоматической проверки двух площадок выберите **hh.ru + Работа России**.

Поисковые фразы и регион передаются выбранным площадкам. Не вводите личные данные в запрос. Используйте отдельные поиски для разных регионов и профессий. Широкие запросы могут давать неполную выдачу. За одну проверку приложение запрашивает до 20 страниц на запрос и до 30 страниц на площадку. На «Работе России» для ряда городов используется поиск по региону с последующей проверкой адреса, для остальных — поиск по стране с проверкой адреса.

Выбор языка сохраняется на устройстве. Источники для новых поисков можно изменить в **Настройках**. У существующих поисков источники сохраняются.

**Подключение ИИ.** Войдите в Claude Code (`claude auth login`) или Codex (`codex login`) на ПК, где запущен Job Monitor. Выберите соответствующий сервис при запуске или в профиле. Приложение автоматически использует сеанс выбранной программы. Входа только на сайт Claude или ChatGPT недостаточно. Отдельного окна входа в Job Monitor нет.

## Start on Windows

Install Node.js 24 and pnpm 10.12.4. Open PowerShell in the repository root and run these commands once.

```powershell
pnpm install --frozen-lockfile
npm.cmd ci --prefix sample-app
```

Launch the app from the repository root.

```powershell
npm.cmd run desktop --prefix sample-app
```

## Connect Claude or ChatGPT

Use the same Windows account that runs Job Monitor. If you already signed in through Claude Code or Codex on that PC, select the matching provider at startup or in **My profile**. Job Monitor automatically reuses that program’s session, including for requests from a paired phone.

For first-time setup, install the program for your subscription and run its sign-in command in PowerShell.

| Select in Job Monitor | Sign in on the PC |
|---|---|
| Claude | Install [Claude Code](https://code.claude.com/docs/en/quickstart) and run [`claude auth login`](https://code.claude.com/docs/en/cli-reference) with your Claude account. |
| ChatGPT | Install [Codex CLI](https://developers.openai.com/codex/cli/) and run [`codex login`](https://developers.openai.com/codex/auth/) with your ChatGPT account. |

Job Monitor has no separate login window. Signing in on the Claude or ChatGPT website alone is insufficient. **Detected** means Job Monitor found the program. The first AI request checks whether the session works. If it has expired, sign in again on the PC and retry.

Choose **Claude** or **ChatGPT** directly to use that program. **Automatic** tries Claude Code first and can fall back to a separately billed Claude API key if configured. You can also choose a local model or **No AI**.

## Find and apply for jobs

1. **Choose AI.** Use ChatGPT through Codex, Claude through Claude Code, a local model or no AI. For local models, start Ollama or an OpenAI-compatible server on this PC and select **Find models**. Change providers from your profile.
2. **Set up your profile.** Upload your resume and review the details you want to reuse, or skip this step to start searching.
3. **Create a search.** Enter any occupation or `Any role`. Set default titles and locations in **Settings**. Choose locations, how far back to check postings and how often to search.
4. **Review results.** Open **Previous searches** to read postings and save jobs. Closing the window keeps searches running in the system tray.
5. **Apply.** Use **Rework resume** to preview a tailored version of a supported resume PDF. **Apply · autofill** fills recognized fields. Review the answers and submit the application yourself.

A fresh install starts with remote feeds and startup boards. Coverage depends on connected sources. Add employer board links from Greenhouse, Lever, Ashby, Workable or SmartRecruiters in **Settings**. For Dallas–Fort Worth employers, follow the [DFW employer research guide](research/dfw-employers/README.md), then choose **Settings → Reload employer research**. The [desktop and Android guide](sample-app/README.md) covers phone pairing and optional AI features.
