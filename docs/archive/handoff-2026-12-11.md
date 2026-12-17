# Handoff — 2026-12-11

For the agent picking this project up in a new chat. Read [../AGENTS.md](../AGENTS.md) first (rules),
then this file (where things stand and what to do next), then [roadmap.md](roadmap.md) and
[quality/process.md](quality/process.md). History and reasons are in [decisions.md](decisions.md).

## 1. Why the workflow changed

The previous sessions improved the app by running one real assignment, patching what the run
exposed, and running it again. The owner stopped this on 2026-12-11: it does not raise overall
quality and it is not "global". The evidence agreed: live course-material lookup on ECON 320 scored
5 PASS · 1 WARN · 1 FAIL before the grounding judge and 5 · 1 · 1 after two more live captures and
four more guard rails.

Three causes, in order of weight:

1. **No harness-only measure.** One scorecard counted pages reaching the writer on 7 assignments;
   the other ([quality/benchmark.md](quality/benchmark.md)) graded the cheap model's finished writing
   on 7 tasks, which mixes harness and model. Neither answers the two questions in section 2.
2. **Too small a sample.** 7 assignments in one course, with model choices varying run to run: one
   assignment flipping is noise.
3. **Wrong approach to course material.** The app finds material by clicking through the portal one
   step at a time (rules → ranker → navigator → judge, each patched). Other projects ask the portal
   for the course as data.

## 2. What is measured: the harness, not the model (owner, 2026-12-11)

The app calls a cheap Gemini model while developing. **How well that model writes is not the work.**
It can be swapped for a better one later. The work is the harness around it, and only two questions
count:

1. **Context (input side):** did the harness get the right information to the model? The task's own
   instructions and rubric, the course material it names or depends on, the full requirement list,
   and little else.
2. **Delivery (output side):** did the harness take the model's answer and fill the assignment
   properly? Every part in the right field or file, complete, nothing submitted or saved.

In bucket terms (AGENTS.md): **A (context) and D (delivery) are the work. B (model wrote weakly from
a correct package) is recorded and left alone.** C counts only where the harness owns the arithmetic
(`calc-engine.ts`). The package the harness sends — instructions to the model, requirement list,
material — is harness work and is judged by reading the package, not the cheap model's prose.

To tell A from B when an output looks bad: send the **same package** to a strong model
(`npm run bench:models`). Good output from the strong model means the harness did its job.

Out of current work as a result: tuning writing style, voice or "specificity" of the cheap model's
prose, and grading app output against the copy-paste baseline as the main measure. "Beat copy-paste"
stays the product goal (goals.md) and is checked again when the model is chosen for launch.

## 2a. The new workflow (owner approved)

1. **One frozen eval set**: 20–30 real assignments from 2–3 courses, each saved offline (its pages,
   its course) with an expected sheet: task type, the sources the model must receive, the
   requirement list, and where the answer must land.
2. **One command, two scores**, with no dependence on the cheap model's writing:
   - **Context score** — per case, the share of expected sources and requirements present in the
     package sent to the model, and how much of the package is noise.
   - **Delivery score** — per case, with a fixed stand-in answer in place of the model, the share
     of answer parts that land in the right field or file intact, with nothing submitted or saved.
3. **Fix by failure type**: read every failing case, group the failures into fewer than about 10
   types, count them, fix the most common one, rerun the whole set. A change that does not raise a
   score on the whole set is dropped, however sensible it looks.
4. **Live portal runs only confirm a milestone.** They are not how we learn.

**Do not** re-run a single assignment and patch what it shows. If you catch yourself doing it, stop
and widen to the set (AGENTS.md "How to work").

## 3. Scope and status

| # | Scope area | Where it stands | What the new work aims to do |
|---|---|---|---|
| 1 | Find the work (sweep → dated checklist) | Live on Lamaku (D2L) only; some due dates wrong; embedded tools proven offline only | Not targeted yet; a connector could later supply due dates |
| 2 | Classify the task | Live on Lamaku | No change |
| 3 | Get the course material | Weakest area; 5·1·1 on ECON 320, unchanged across several rounds | **Main target (R2)**: course as data + read once + one model call to pick |
| 4 | Package for the model (instructions, requirement list, material) and delivery of its answer into posts, decks, papers, scripts | Live; several past losses were package problems (missing Week 6 material, no research sources), others were the cheap model's writing | Context and delivery scores on the eval set (R1). The cheap model's prose is not tuned |
| 5 | Online homework questions | Mock portals and older live runs only | Put homework in the eval set: right question text and figures sent (context), each answer in its own field (delivery) |
| 6 | Check the work (coverage, references, honest status) | Live; automatic repair never triggered on a real run | The eval set shows whether the checks change results |
| 7 | Safety (Review First, never submit, no autosave typing) | Review First live; pop-up and autosave guards in tests only | No change; fewer live runs |
| 8 | Any portal | Only Lamaku (D2L) and Cengage pages tried | Connectors for major portals, browser navigation as fallback |
| 9 | Measurement | 7 hand-graded tasks that mix harness and model quality; no harness-only number | **Second main target (R1)**: context and delivery scores. Beating copy-paste is re-checked when the launch model is chosen |
| 10 | Install and go | macOS + Chrome only | Not targeted |

Full capability list with evidence levels: [product/capabilities.md](product/capabilities.md).

## 4. Owner decisions made on 2026-12-11

- **Portal connectors are allowed** (amends principle 2): one universal interface for course
  material, a small read-only connector per major portal behind it, and today's generic browser
  navigation as the fallback for every other site. The generic path still takes no per-site patches.
- **Reading a course once is allowed** (amends principle 4): the first time the app works on a
  course it may read that course's material (read-only) and save it. Never every class up front.
- **One read-only request on Lamaku was approved** to confirm the course table of contents comes back
  as data. **Run later the same day: it works** (section 5, R0). Further
  read-only requests (a topic's file, a second course) are covered by the standing authorization below.

- **Work autonomously** (AGENTS.md "How to work"): go through R1 → R3 without asking permission to
  continue, to run read-only captures, to use subagents or to commit locally. Report at the end of
  each milestone. Two hard limits: **never submit the owner's real assignments** (nothing that saves
  on the real account) and **never do anything that costs money**. Stop only for a hard limit, a
  step the owner must do (sign in), a refused tool permission, or an irreversible deletion.

- **AI-use statements are not requirements**, and **outside boards are read, or the student is asked
  for the question** (both in AGENTS.md principle 8; decisions.md, entry "AI-use statements, outside boards, …").

Everything else in AGENTS.md still holds, in particular: **submit nothing and change nothing that
persists on the owner's real account**, say what you're about to do on the owner's screen, never call
`/student/reset`, never print keys or URL query strings, keep captured pages and student text out of
the repo and out of the conversation (snippets of 60 characters at most), close your own tabs.

## 5. Next steps, in order (details and exit criteria in [roadmap.md](roadmap.md))

**Where things stand (end of 2026-12-11, second session):** R0 done. R1's measure is built and the
whole-set baseline is taken ([quality/benchmark.md](quality/benchmark.md) Part 1: 20 cases, context
2/20, delivery 13/20). The owner switched the plan to **course-first** with five conditions
(decisions.md, entry "Course-first plan"). **R2 is built and wired in**: mean recall 53% → 78%,
delivery 13/20 → 19/20, no call over the budget (benchmark.md "R2 result"; decisions.md "R2 built").
Confirmed live the same day, read-only (benchmark.md "Live confirmation").

**Next 0 — finish R2's exit** (roadmap R2 "Status"). Live confirmation is done (benchmark.md "Live
confirmation": a read-only probe on 4 cases in 3 courses matched the replay exactly, and one Review
First run in the app passed every scorecard stage). Three ECON 320 cases were copied as course-first
cases (`econ320-cf-*`; the set is 23 cases). **State on 2026-12-11, end of day: context pass 3/23,
recall 78%, noise 2%, delivery 22/23** (benchmark.md "The student's own part of a split" and
"Outside pages"). Done since: the student's own group, board and question are worked out by the app
(`portal/course/student-share.ts`; owner rule "course facts are found, not asked"); the outside pages the
cases link are saved (`not-captured` 8 → 3; the 3 left are not outside reading). Open, in order:
local text recognition for scanned readings (a builder branch is in progress: review it, merge it,
run the whole set — it is the one source still missing in every ECON/WGSS 361 reflection case); a
whole-course selection rule that does not add noise (tried once and reverted — benchmark.md "A rule
tried and not kept" says what a kept version needs); mark the ranker, navigator and judge
fallback-only; a visible "the question could not be read, type it here" step; a live run of the
split step inside the app (only the name reading was confirmed live).

**Update, later on 2026-12-11 (third session) — state: 24 cases · context pass 5/24 · recall 81% ·
noise 2% · delivery 23/24; sources arrived 67/113, requirement lines 206/221** (benchmark.md
"Scanned readings read"). Text recognition is merged and measured on real scans (96–99.7% word
agreement with a second reader); the syllabus is packed before the readings; readings of one rank
share the room; a stamp-only text layer no longer hides a scan; a reading named by its title alone
is picked; the eval saves recognised scans (`eval-ocr-cache`). Still open from the list above:
the whole-course rule (now the largest loss: final project slides, both papers), fallback-only
marking, the visible "type the question" step, a live run of the split step. New, from a live
Review First run of the final project by a side session: the app's own in-run scorecard passed
"ground" with none of the named readings packed, and its citation check counted an invented
reference as verified because the syllabus's reading list shares its words (roadmap R2 status,
items f–g). An outside audit's proposals are in section 9, item 8.

**From 2026-12-11 the order of work is roadmap "Approved order" (A1–A7, G).** A1 is done. A2: the
eval round is updated; the messy-format stand-in and the two scorecard checks were handed to two
builders in worktrees (review each diff, merge, run the whole set, list the faults the messy mode
finds). A3 (transport spike) is done (2026-12-12, see below).
Messy mode is merged and run: delivery 3/24 with formatted answers against 23/24 with plain ones,
one root cause (benchmark.md "Messy-format stand-in"). The two scorecard checks are merged too (the
whole set caught and fixed one fault in the reference rule: benchmark.md "Scorecard checks merged");
A2 is done. The rendering step is built too (`format/markup.ts`, `format/markup-office.ts`): messy
delivery is 23/24, the same as the plain run, with no formatting fault in any target; what is left
is one live Review First look at a real rich-text editor (nothing posted). **Spike done (A3,
2026-12-12): the app-owned browser is the transport, no extension.** University sign-in works in
it; the sign-in survives restarts once the app keeps the session-only cookies; Cengage WebAssign
launches from the portal into its own window with no click; course data and files (one of 142 MB)
read through the session with no tab; pages draw in a window that is never shown
(decisions.md "Transport spike result", `apps/desktop/scripts/spike/transport-spike.cjs`). Next
is A4: build it behind `GroundingBrowser`, eval parity before AppleScript goes.

**Update, 2026-12-11 (fourth session) — state: 24 cases · context pass 11/24 · recall 89% · noise
2% · delivery 23/24 (plain and messy); sources arrived 92/113, requirement lines 209/221**
(benchmark.md "The course so far", "A page that only points at its document" and "Works listed by
two words of their titles"). Built and kept,
each judged on the whole set: a work named by a name alone; the course so far added whole in the
room left (`course-select.ts` `courseSoFarFor`, `titleNameParts`; `course-first-grounding.ts` step
6b); a read page brings the documents it points at (`documentLinksOf`, `isDocumentAddress`; decks
of earlier weeks are fetched as documents only and saved with the course); a document named after
an activity is that activity's handout, not teaching material (`activityHandoutOf`). Tests:
`scripts/tests/course-so-far.test.ts`. **Merged 2026-12-12:** the app's own browser as a second transport (`f115f70`, not the
default) and the execution-policy gates with Prepare Only, never-pay and no-submit-in-test-builds
(`2cac961`); gate on the merged tree: tests, types, transport self-test 34/34, whole set 14/24
and 23/24 plain and messy, synthetic 10/10 (decisions.md "Transport and mode gates merged").
**Delivery 24/24 (2026-12-12, plain and messy):** the prepared-answers file now carries a
choice as the option's text and a checkbox as its label with "Tick this box" (it wrote the app's
option id, and nothing at all for a checkbox).
**State after the night round of 2026-12-12: 24 cases · context pass 22/24 · sources 105/113 ·
requirement lines 219/221 · noise 0% · delivery 24/24 plain and messy · synthetic 13/13 ·
transport self-test 42/42 + 3/3 (47/47 + 3/3 since the sign-in fix)** (decisions.md "Night round"). Merged, all local, nothing
pushed: the sign-in step and wiring for the app's own browser (`4f5706f`, A4 part 2); what a
homework page says only to assistive technology, and its own instructions, reach the model
(`40a12f3`, `5fcfedd` — ECON 321 ×3 now pass); Step-by-Step never makes the final submit, read
from structure (`c66d4cb`); a "next" that posts a form of answers counts as saving (`410ea07`);
the task asks the student for a question it could not read (`8138e92`); readings pointed at by
topic get the course-so-far room first (`topicShareOf`, paper 2 passes); the fallback path's
package is no longer cut to 8,500 characters and leaves out another unit's material
(`FALLBACK_WRITER_BLOCK_CHARS`, `offNamedUnit`). **First look at the sign-in card in the real app (same morning):** it read
"Signed in" on a session that had never signed in (the real sign-in form is folded away on the
portal's own site); the rule now also counts a password field that is not shown and compares the
page with what a visitor with no session gets — the card reads "Signed out" on the real portal,
self-test 47/47 + 3/3 (decisions.md, entry above "Night round"). **A6's page-script package, step 1, merged (`6e7d29a`):** page code is a TypeScript package
compiled into one checked-in module; the field extractor moved first, identical on 164 pages,
whole set unchanged; **step 2 merged (`b96a092`)**: action map, step navigation, scout, the
answer writer and the autosave probe, identical on every run compared, whole set unchanged;
the comparison suites retired afterwards (decisions.md, top entry). **Two still fail context: the two final projects
of the click-navigation set** (the material they draw on is never opened by that lookup); every
course-first case passes. **What needs the owner next:** sign in once in the app's own
browser (Settings → Your School, then "Use AutoFill Desk's browser") so the whole set can be
captured through it and one Review First run made; a signed-in Canvas user and the file-read
decision for A5. **A7 done (`5e80bd9`, `27445e0`):** `portal/` is split into `course/`, `documents/`,
`fallback/`, `writing/`, `deliver/`, `safety/`, `mission/`; `apps/api` is parked. The click gate now classes toggles
(saving) and disclosures (reveal) from their ARIA state — measured on 78 saved pages: structure
cannot replace the label lists there, only add (decisions.md). **ARIA widgets are answer fields
(`c413b94` + review fixes):** custom radios, checkboxes, listboxes, list-only comboboxes and
key-only textboxes are read and answered by role and state, each answer read back. Proven on
invented pages only: the 78 saved real pages hold no such answer widget, only chrome with these
roles, and a check before merging found two pieces of it wrongly read — fixed by structure (a
link stays a link, a lone toggle is not an answer, command bars, read-only display boxes); the
writer presses Enter only in an open combobox and a multi-line textbox (decisions.md, top entry).
**Page scripts, step 3 merged 2026-12-12** (`3e23bbe`, `4164069` picked): every string script but
the one-line reads is in the compiled package (28 new entries; 5,425 parity runs identical). The
merge first dropped the whole eval to 17/24 with every other check green: saved clicks were keyed
by the script's text. Now keyed by script name and arguments; the private capture got the new
keys beside the old (decisions.md). **The working list is now docs/product/polish-plan.md**
(approved by the owner 2026-12-12).
**Update 2026-12-12 (earlier): context pass 14/24, sources 95/113, noise 2%, delivery 23/24** after the
package budget was set from the measured limit (the three cut-readings cases pass). Ten still
fail: the six click-navigation cases, ECON 321 ×3, and paper 2. The list below is the earlier
state. **What still fails context (13 cases), by root cause:** the
click-navigation regression cases (6, the fallback path); requirement lines inside the homework
tool (ECON 321 ×3); units larger than one call (modules 7 and 8); topical pointers ("the three
pieces on …", "the ethics readings"). The older lookup's ranker, navigator and judge are
fallback-only and the eval enforces it (`fallback-helper`: 0 calls in the 16 course-first cases).
Not yet run live: the linked-document step (a Review First
run of an ECON 320 item would show it; nothing is posted). **A5 Canvas connector is built** by a builder against the
documented API and merged (`d41a589`): read-only tree and items, registered after D2L. Before it
is trusted: run it on a real Canvas course (free instructor account, a synthetic course), and
check the assumptions listed in decisions.md "Canvas connector" — first whether file bytes
arrive through the tab (hosted Canvas redirects downloads to another origin) and whether a page
or file read changes anything the student or instructor sees.

**Next 1 — Owner confirms a sample of expected sheets.** The review file is
`<app data>/eval-set/_review/sheets-to-confirm.md` (4 sheets, one per kind of case; regenerate with any
case ids using the script in section 7). Apply the owner's corrections to the `expected.json` files,
set `ownerConfirmed`, re-run `npm run eval`, update benchmark.md. The owner answered the sample with
two corrections (AI-use statements are not requirements; the board question must be read or asked
for), both applied to the sheets; an explicit "confirmed" has not been given, so `ownerConfirmed`
stays unset. Condition 1 (sheets drafted and shown before the build) is met, so R2 may proceed;
later sheet corrections change the scores, not the design.

**Next 2 — R2, course-first — DONE except the exit items in "Next 0"; kept for the design notes**
(roadmap R2 has the design: place the assignment in the course tree,
take instructions from where they are, send the week's material whole, select by rule with no extra
model request).
- Orchestrator first writes the contract: `CourseSource` (list the course tree, read one item) and
  how an eval case names its course snapshot (add `courseSnapshot?: string` to `EvalCase`; the
  snapshots are already saved under `eval-set/_courses/<slug>/` as the portal returned them:
  `toc.json`, topic pages, files, upload-folder and forum lists).
- Builders in parallel on disjoint files: the D2L connector (reads the same JSON the snapshots hold,
  through the signed-in tab) · the snapshot store and the "place and select" step · the adapter that
  puts today's navigation behind the interface as the fallback · a document reader that returns the
  whole text (a standard PDF reader in place of the built-in one; a plan for image-only files).
- In eval mode `CourseSource` is served from the saved snapshot, so the 12 course-first cases run
  offline; the 8 regression cases keep running through the navigation fallback.
- Judge on the whole set: context must rise, delivery must not fall, no call over the budget.

**Next 3 — R3, error-analysis loop.** `.claude/workflows/eval-round.js` is saved (run eval → for
failing cases only, one `context-auditor` then one `loss-analyst` on a cheaper model → one deep read
per failure code shared by two or more cases). The owner starts it by asking to
"run the eval round workflow". Group the notes into failure types, count, fix the most common, rerun.
The open product items already seen are listed in decisions.md (same entry).

**R1 exit items still open:** owner confirmation of sheets; capabilities.md evidence levels reviewed
against the baseline.

## 6. What the research found (2026-12-11)

| Source | Use | Note |
|---|---|---|
| D2L Brightspace API `content/toc` ([docs](https://docs.valence.desire2learn.com/res/content.html)) | Yes | Whole course tree in one GET: modules, topics, titles, URLs, type. No due dates in the tree. Topic file: `content/topics/{topicId}/file`. Official auth is OAuth; cookie auth is not documented |
| [brightspace-mcp-server](https://github.com/RohanMuppa/brightspace-mcp-server) (MIT, TypeScript) | Read its `src/api` for endpoints | Accepts pasted session cookies as auth, which suggests the signed-in tab can call the API. Read-only by design |
| Canvas `GET /api/v1/courses/:id/modules?include[]=items` ([docs](https://developerdocs.instructure.com/services/canvas/file.all_resources/modules)), [canvas-mcp](https://github.com/vishalsachdev/canvas-mcp) | Later connector | Token auth documented; cookie auth from the tab unverified |
| [moodle-dl](https://pypi.org/project/moodle-dl) | Later connector reference | Uses the mobile-app API; fails where a school disabled it |
| [promptfoo](https://www.github.com/promptfoo/promptfoo) | **Install** | `llm-rubric`, `select-best`, side-by-side view; also has grounding checks (context recall / faithfulness) |
| [Error analysis](https://hamel.dev/blog/posts/evals-faq/why-is-error-analysis-so-important-in-llm-evals-and-how-is-it-performed.html) (Hamel Husain) | Adopt as the process | Read outputs first, name failure types from the data, count, fix the biggest |
| Ragas | Definitions only | Python; promptfoo covers the same checks |
| browser-use, Stagehand, Skyvern | No | They drive their own browser; this app drives the student's signed-in Chrome with zero setup |
| MarkItDown, Docling | No | Python (Docling about 1 GB); the app's own readers handle PDF/DOCX/PPTX |
| Gemini File Search | No | Indexing costs money; a course (about 16 decks of 7k characters) fits in one prompt |

The four big portals (Canvas, Brightspace, Blackboard, Moodle) cover over 84% of North American
higher education, so a handful of connectors plus the fallback covers most students.

## 7. State of the code and data

- **Branch** `refactor/modular-architecture`, not pushed. Commits after the previous handoff
  (`6e6d23d`): `9487ef7` eval command and scorers · `9770080` model-use measurement and 8-case
  baseline · the commit that holds this file (replay fixes, whole-set baseline, docs, workflow).
  Commit locally at milestone ends; push only when asked. Keep tags
  `snapshot/pre-audit-2026-12-09` and `snapshot/post-audit-2026-12-09`.
- **R2 code** (all under `apps/desktop/electron/services/autofill/portal/`): `course-source.ts`
  (the contract) · `connectors/d2l.ts` · `connectors/canvas.ts` (A5, unverified on a real site) · `portal-fetch-tab.ts` (read-only GET through the signed-in
  tab) · `course-select.ts` (place and select by rule) · `course-first-grounding.ts` (read, pack
  whole, budget) · `course-snapshot-store.ts` · `document-reader.ts` (whole text, pdf.js) ·
  `outside-page-reader.ts` + `screen-page-reader.ts` (reading ladder) · `course-context.ts` (wires
  them to the browser). Controller entry: `gatherCourseContext()` (course-first, else the older
  lookup) and the second-chance classification in the launch loop.
- **Gate:** `npm run test:autofill` · `npm run typecheck` · `npm run eval -- --synthetic` (6 cases,
  all pass both scores). The measure for a product change: `npm run eval` (20 cases, about 40 s, 0 model calls).
- **Eval code:** `apps/desktop/electron/services/autofill/eval/` (contract `types.ts`; scorers;
  runner; `act-probe.ts` explains in the run log why a saved editor was or was not found),
  `apps/desktop/scripts/eval/` (CLI, synthetic set). Product seams are marked `// eval seam`. An eval
  run refuses to start unless the app-data folder is a temporary one.
- **Private data** (never commit, never print; `~/Library/Application Support/@copilot/desktop/`):
  - `eval-set/<caseId>/` — `case.json`, `expected.json`, `cassette.json` (recorded helper replies),
    `_src/` (page text and the anchor map used to check the sheet)
  - `eval-set/_courses/<slug>/` — course snapshots for ECON 320, ECON 321, ECON/WGSS 361,
    ANTH/SUST 335: `toc.json`, `outline.txt`, module descriptions (`desc/`), files (`files/`), text of
    each (`reftext/` from a standard PDF reader, `docs/` from the app's reader), lists of upload
    folders, forums, quizzes, grade items
  - `eval-set/_derived/` — homework pages with the saved answers cleared offline (the live pages
    were never changed) · `eval-set/_review/` — the sheet review file · `eval-set/_parked/`
  - `eval-runs/<time>/` — per case: `package.json` (every model request), `delivery.json`,
    `result.json`; `app.log`; `summary.json`
  - `benchmark/course-capture/econ-320-351/` — the regression capture, now with the six saved
    editor states (`capture.before-item-acts*.json` are backups of the index);
    2026-12-11: the four lecture decks the capture lacked were added by a read-only fetch of
    their public links (`capture.before-linked-docs.json` is the index before that)
  - `page-corpus/` — saved single pages (the new cases' entry pages are here)
- **Scratch tools used this session** (session scratch folder, may be gone; all are small and easy to
  rewrite): a course snapshot script (GETs through the signed-in tab), a file downloader, the sheet
  verifier (every anchor must be found in its source text) and the review-file writer. The sheet
  brief given to the drafting agents is summarised in quality/process.md §0.
- **Live facts:** ECON 321's only open item in the outside homework tool on 2026-12-11 was a quiz
  (never opened). Its 11 homework sets are past due and view-only, which is why the homework cases
  are derived from saved pages. The term ends 2026-12-17: after that no new open homework exists on
  this account, so more homework cases need another account or next term.
- **Running app:** stopped. Check `ps` for `Electron.app/Contents/MacOS/Electron .` before launching.
- **Sessions expire:** before any live step confirm the owner is signed in (Lamaku and, for ECON
  321, the homework tool opened from the course link).

## 8. How the work is run (orchestration)

The main chat is the **orchestrator**, on the strongest model available (Fable). It delegates
bounded work to subagents and keeps the judgment calls.

| Role | Runs on | Does | Never does |
|---|---|---|---|
| Orchestrator (main chat) | Fable | Plans; writes the contracts (eval case format, `CourseSource` interface) before any parallel work; talks to the owner; everything that touches the real portal; groups failure notes into types; decides keep/drop; commits locally at milestone ends | Grade outputs itself (it knows which arm is which) |
| Builder (general-purpose agent, `isolation: "worktree"`) | Opus | One module against a written contract, with its tests, passing `npm run test:autofill && npm run typecheck` | Touch the real portal or the owner's data folder; change the contract |
| Reviewer (`/code-review high`, or a fresh agent given only the diff) | Fable or Opus | Independent read of each builder's diff before it is merged | See the builder's reasoning first |
| `context-auditor` | Sonnet (pinned; failing cases only) | Reads the package sent to the model for one case and says whether a strong writer could do the assignment from it alone: what is missing, what is noise | Judge the model's output |
| `loss-analyst` | Sonnet per case; Opus for a failure code shared by 2+ cases | One note per failing case: what went wrong, first bad stage, bucket (A or D is ours; B is recorded only) | Propose a one-assignment fix |
| `eval-grader` | Opus (pinned) | Occasional only: blind rubric grade of outputs written by a **strong** model from the app's package, to confirm the package is good | Grade the cheap model's prose as the measure |
| Explore agent | default | Find code across the repo | Edit |

Rules that keep the numbers trustworthy:
- **Rules first, agents second.** Both scores are computed by code from the expected sheets. Agents
  add judgment (auditor) and explanation (analyst); they do not produce the score.
- **Pin the auditor.** Same agent definition and model every round, or re-audit the earlier round.
- **Batch to control cost (owner, 2026-12-11).** Rule checks run first. Agents read failing cases
  only (one auditor and one analyst each, on Sonnet); one Opus read per failure code shared by two
  or more cases. A passing case is never read by an agent.
- **Parallel only on disjoint files.** Builders get separate worktrees; the orchestrator merges.
- **Live portal work is never delegated.** It needs the owner's OK and stays in the main chat.

Per milestone:
- **R0** — orchestrator alone (one request, needs the owner).
- **R1** — orchestrator fixes the case and expected-sheet format → three builders in parallel
  (convert the existing private tasks into cases with drafted expected sheets · context scorer that
  captures the package before the model call · delivery scorer with stand-in answers) → reviewer →
  first full round = today's two scores.
- **R2** — orchestrator writes `CourseSource` → builders in parallel (D2L connector · course snapshot
  and the "pick what applies" call · adapter that puts the existing navigation behind the
  interface) → reviewer → full round, compared with R1.
- **R3 — the eval round, as a saved workflow.** Run the eval command (both scores) → fan out
  `context-auditor` over the changed packages → fan out `loss-analyst` over the failing cases →
  orchestrator groups the notes into failure types and reports the scores plus counts. Save it as `.claude/workflows/eval-round.js` at the
  end of R1, when the files it reads exist (load the `workflow-authoring` skill first). The owner
  starts it by asking to "run the eval round workflow"; multi-agent workflows need that explicit ask.

## 9. Open questions for the owner (ask when you reach them)

1. ~~How to run the R0 check.~~ Done 2026-12-11.
2. ~~Which second course and homework tasks go into the eval set.~~ Decided 2026-12-11: ECON 321 and
   ECON/WGSS 361 required, ECON 320 not the majority.
3. **Sheets to confirm** — 4 sample sheets were given to the owner on 2026-12-11; the owner corrected
   them (items 4, 5, 7) but has not said "confirmed", so `ownerConfirmed` stays unset.
4. ~~An assignment whose instructions restrict AI use.~~ Decided 2026-12-11: such statements are not
   requirements and change nothing about what the app prepares (AGENTS.md principle 8).
5. ~~Video reflections whose question is on an outside board.~~ Decided 2026-12-11: read the board
   (page text → visible tab → screenshot read), and ask the student for the question when nothing can
   be read (AGENTS.md principle 8 and Generalization rule). R2 builds this ladder.
6. ~~The free key's real per-minute token limits.~~ Measured 2026-12-12 from the provider's own
   refusal of an oversized request: 250,000 input tokens a minute on each model. The budget is now
   100,000 tokens a call (benchmark.md "Model use"). Still unknown: the per-day token allowance.
7. ~~From the sheet drafts (ECON/WGSS 361): which group's board, one or five questions, written or
   video, readings without text, module 3's topic on module 4's boards.~~ Answered 2026-12-11, with a
   rule: **these are not questions for the owner** (AGENTS.md "Course facts are found, not asked").
   Every module takes video responses only (the "written reply" case was a capture mistake, now
   `econ361-mod7-video-reflection`); the module 4 titles are the instructor's slip. The group, board
   and question are now worked out by the app (`portal/course/student-share.ts`) and checked by the eval
   (`studentOwn`). The readings without text stay a harness gap (scanned files, unsaved outside pages).
8. ~~Outside audit, 2026-12-11 — three decisions.~~ **Decided the same day** (decisions.md "Outside
   audit"; roadmap "Approved order"): transport = app-owned browser profile first, extension only if
   sign-in blocks it; money = free for plumbing, router kept ready for a frontier writer and paid
   search at milestone checks and launch (the owner switches them on); quality = a 10-case
   real-output graded set at major milestones and before launch. The questions as asked: (a) Replacing the AppleScript browser control: attaching to
   the student's own Chrome over its debugging port is believed blocked for the default profile
   (check first), so the choice is an extension (an install step) or an app-owned browser the
   student signs in to once. (b) Whether any paid service is allowed (search, text recognition, a
   stronger writer model) — today's rule is no. (c) Whether a small set graded on the real writer's
   output is wanted before launch, given the rule that the harness is the measure. Agreed without a
   decision needed and not yet done: stand-in answers with messy formatting; the eval round's
   reviewers only on failing cases and on a cheaper model; more connectors (Canvas next); one
   compiled page script; `portal/` split into folders.