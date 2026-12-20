# Download page: privacy note and terms (DRAFT for the owner to approve)

Not legal advice and not yet published. Every sentence under "Privacy note" is tied to the code in the
table below; if the app's behavior changes, this page changes first. Items in [brackets] are the
owner's to fill or decide.

## Privacy note (plain words)

**AutoFill Desk saves your schoolwork on your computer.** Your courses, assignments, answers, notes,
writing samples and history are saved on the computer you installed it on. We run no servers that
receive them, and there are no accounts, ads or usage tracking in the app. Some of it is sent to your
AI service when you run a task, as point 1 says.

**What does leave your computer:**

1. **Your AI service.** You paste in a key from an AI service (Gemini, Groq, OpenRouter, OpenAI or
   Claude). For each task, the assignment page and the course material it needs are sent to that
   service so it can write the answer. So can your pinned notes and your writing samples (past posts
   the app learned your voice from), when a task uses them. With Stealth, pictures of your screen are
   sent too. That service's own privacy rules apply to what it receives; pick
   one you are comfortable with.
2. **Your school's website.** The app opens your school's portal in its own window, as you would. Your
   school password is typed into your school's sign-in page and goes nowhere else.
3. **Public lookups for outside sources.** When an assignment asks for outside sources, and in the
   background on the Study page for concepts your course covers thinly, the app searches open databases
   (OpenAlex, Wikipedia and MIT OpenCourseWare) using only topic words. It then opens each link it finds
   (on openstax.org, ocw.mit.edu, Wikipedia and open-paper sites) to check that it works. It may also fetch a
   lead picture from Wikipedia for slides. If a course page links a Google Doc or Slides that is shared
   publicly, the app downloads that file to read it. No name, course name or answer is sent in these
   requests.
4. **Update check.** On start, the app asks `github.com` for the newest version number. That request
   carries nothing about you, but like any web request it shows your internet address to that site.
5. **A problem report only if you send it.** The report is shown to you first and saved as a file. It
   leaves your computer only if you attach it yourself. It leaves out keys, tokens, web addresses, your
   name, course and task names, and quoted text.

**What we do not do:** we do not sell or share your data, we do not read your coursework, and the app
sends it only to the AI service you chose (point 1) and the public lookups and link checks above, which
carry topic words only.

**Your control:** delete the app and its data folder and everything is gone. Remove your AI key in
Settings at any time. The optional local activity log is off by default and never leaves your computer.

## Terms (plain words)

1. **For your own studying.** AutoFill Desk helps you find, understand and prepare your coursework. You
   decide what to hand in. Nothing is submitted for a task unless you choose "Submit for me" for that
   task and confirm it. New tasks start on "Review first".
2. **You follow your school's rules.** Your school and instructors decide what help is allowed. Check
   the rules for each course before you use the app on a graded task. You are responsible for what you
   hand in.
3. **Not for proctored exams.** The app refuses proctored exams. Its optional Stealth window hides itself
   from screen capture, so do not use it where your school or instructor does not allow that.
4. **Check the work.** AI can be wrong. Read every answer before you hand it in; the app shows where
   each answer came from so you can check.
5. **Your AI service, your cost.** The app does not charge you and does not provide an AI service. Your
   AI service may have limits or charges of its own.
6. **Not signed yet.** This early version is not yet signed by Apple or Microsoft, so your computer shows
   a warning the first time you open it. Download only from this page. [Update: remove once signed.]
7. **No warranty.** The app is provided as is, free, without promises that it will always work or suit a
   purpose. [Owner: choose liability wording with a lawyer if you want more than this.]
8. **Not affiliated.** AutoFill Desk is not made by or endorsed by any school or portal vendor
   (D2L, Instructure, Moodle or others) or any AI company.
9. **Contact:** [owner's contact address or issues page on the releases repository].

## Claim-to-source check

| Claim | Where the code does this |
|---|---|
| Data saved on this computer only | Settings, "What leaves this computer" text; no upload code in `electron/` for state, history or voice samples |
| AI key from Gemini, Groq, OpenRouter, OpenAI or Claude; page and course material sent to it | `services/autofill/llm-router.ts`, `services/ai/local-gemini.ts` (direct calls to each provider) |
| Hosted AI not offered | `hosted-proxy` runs only for a key beginning `afd_live_`/`afd_test_`; none is issued yet |
| Outside sources: only topic words to OpenAlex, Wikipedia and MIT OpenCourseWare; each found link opened to check it is live | `portal/writing/open-research.ts` header ("no student data sent, only the assignment's topic words"); `portal/study/outside/` (Study page background look-ups and link checks, see `docs/decisions.md`) |
| Wikipedia lead picture lookup for slides | `portal/deliver/visual-renderer.ts` `fetchWikimediaFigure` |
| Public Google Docs/Slides/Drive file downloaded | `portal/course/connectors/shared-documents.ts` |
| Update check asks only for the version file | `services/diagnostics/update-check.ts` (no body; the header says it carries nothing about the student) |
| Problem report saved, never sent; hides keys, names, quotes | `services/diagnostics/problem-report.ts`, tested in `diagnostics.test.ts` |
| No analytics or accounts | no analytics, telemetry or error-reporting library in `electron/` (searched; the "telemetry" in `llm-router.ts` is a local cost log) |
| Submit only on the student's choice per task; Review first default | AGENTS.md hard limit 1; `policy/execution-policy.ts` |
| Proctored exams refused | AGENTS.md hard limit 1 |
| Stealth hides its window from screen capture; screen pictures go to the AI service | `services/window.ts`, `services/capture.ts` (`setContentProtection`) |
| Writing samples and pinned notes go to the AI service | `portal/writing` and `voice-engine.ts` (`<writing_voice>` block), study grounding |
| Crossref and Semantic Scholar lookups | NOT claimed: the functions exist in `citation-engine.ts` but nothing calls them |

## Gaps found while drafting

- Settings, "What leaves this computer", used to omit the public lookups, the update check, writing
  samples, pinned notes and Stealth screen pictures. The Settings text now lists them, matching this
  note.
- The captain approves the final words. After approval they are published as the releases repository's
  README, linked from each release's notes. That step is not done yet.
