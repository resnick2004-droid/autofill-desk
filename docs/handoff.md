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

Everything else in AGENTS.md still holds, in particular: **submit nothing and change nothing that
persists on the owner's real account**, say what you're about to do on the owner's screen, never call
`/student/reset`, never print keys or URL query strings, keep captured pages and student text out of
the repo and out of the conversation (snippets of 60 characters at most), close your own tabs.

## 5. Next steps, in order (details and exit criteria in [roadmap.md](roadmap.md))

**R0 — Confirm course-as-data on Lamaku.** One request: the portal's API version list, then
`GET /d2l/api/le/{version}/{orgUnitId}/content/toc` from the signed-in tab. Report counts only
(modules, topics, topic types). If it works, R2 starts with a D2L connector. If it returns 401/403,
R2 starts with "read the course once through the existing navigation" and connectors wait.
**Done: works.** Both GETs returned 200 from the signed-in tab on the session cookie alone (`le`
1.100). ECON 320: 20 flat modules, 58 topics — 23 files (22 HTML pages, 1 DOCX), 15 discussion
topics, 15 checklists, 2 dropboxes, 2 quizzes, 1 LTI link. So **R2 starts with a D2L connector**.
Note for R2: decks and readings are not topics of their own; they sit inside the HTML pages, so
"read one item" must follow the documents a page embeds or links. Full record in decisions.md.

**R1 — Eval set, one command, today's two scores.** Build this before changing the product.
- Cases: extend the existing case files (`npm run quality:replay`, 3 cases; process.md §3) to 20–30.
  Start from what is saved (section 7): 7 ECON 320 assignments in the course capture and 4 benchmark
  tasks. Add a second course (ECON/WGSS 361) and homework tasks; capturing needs a live read-only
  run, so explain it to the owner first and check they are signed in.
- Expected sheet per case: task type, sources the model must receive, requirement list, answer
  targets. An agent drafts each sheet from the saved pages; the owner confirms a sample.
- Context score: run the pipeline offline up to the model call, capture the package, compare with
  the expected sheet by rule (source present, requirement present, noise share). The
  `context-auditor` agent adds a judgment read of each package (section 8).
- Delivery score: replace the model with a fixed stand-in answer per case and run fill/render on the
  saved page; check every part landed intact and nothing was submitted or saved. No model, no grader.
- promptfoo (open source, TypeScript, CLI) is optional here: useful as the runner and side-by-side
  viewer if it saves work, not required for either score.
- Output: both scores per task type and per-failure-type counts in `docs/quality/benchmark.md`.

**R2 — Course material as data.** `CourseSource` interface (list the course tree, read one item);
D2L connector if R0 passed; generic fallback = existing navigation; per-course snapshot; one model
call that picks what applies to the prompt. Judged only by the R1 context score on the whole set.
When it wins, the ranker, navigator and judge become fallback-only or are removed.

**R3 — Error-analysis loop** on the eval set (section 2, step 3), by failure type.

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

- **Branch** `refactor/modular-architecture`, clean at handoff. This session's work is in two commits
  after `b2898ef`: `7208dca` (code and tests) and `076451a` (docs, handoff, agents). Not pushed.
  Commit only when the owner asks. Keep tags `snapshot/pre-audit-2026-12-09` and `snapshot/post-audit-2026-12-09`.
- **Gate, run at handoff:** `npm run test:autofill` all passed · `npm run typecheck` 0 errors ·
  `npm run quality:replay` 3 cases, no FAIL · `npm run corpus:replay` ran clean.
- **Grounding judge** (`portal/grounding-judge.ts`): bench only (`"judge":true` on
  `POST /bench/course`), **off in the app**. Last live result tied the current setup. The fix that
  makes it require a real syllabus outline (not a stub page) is unit-tested only. Expect R2 to
  replace it; do not tune it further.
- **Course benchmark** (`bench/`, [live-testing.md](live-testing.md) §6): capture a course live
  (read-only), replay offline. Rules-mode replay matched live 7/7; AI and judged modes diverge
  because the model's path changes. It stops and keeps nothing if the portal shows a sign-in page.
  Useful in R1 as a source of saved course pages, not as the measure.
- **Private data** (never commit, never print): `~/Library/Application Support/@copilot/desktop/benchmark/`
  - `course-capture/econ-320-351/` — 7 assignments, page states for rules / ai / judged runs, replay reports
  - `course-capture/econ320-request*.json` — the capture requests (assignment ids, titles, links)
  - `w1-econ320-week16/`, `w2-econ320-week6/`, `d1-econ320-final-project/`, `d2-econ361-final-project/`
    — graded benchmark tasks: app output, baseline output, blind-grade keys
- **Running app:** the dev instance from this session was stopped at handoff. Still check `ps` for
  `Electron.app/Contents/MacOS/Electron .` before launching (single-instance lock), then start your
  own (`env -u ELECTRON_RUN_AS_NODE npm run dev`) with its log in your own scratch folder.
- **Sessions expire:** the owner's portal session timed out mid-session once. Before any live run,
  confirm with the owner that they are signed in.

## 8. How the work is run (orchestration)

The main chat is the **orchestrator**, on the strongest model available (Fable). It delegates
bounded work to subagents and keeps the judgment calls.

| Role | Runs on | Does | Never does |
|---|---|---|---|
| Orchestrator (main chat) | Fable | Plans; writes the contracts (eval case format, `CourseSource` interface) before any parallel work; talks to the owner; everything that touches the real portal; groups failure notes into types; decides keep/drop; commits locally at milestone ends | Grade outputs itself (it knows which arm is which) |
| Builder (general-purpose agent, `isolation: "worktree"`) | Opus | One module against a written contract, with its tests, passing `npm run test:autofill && npm run typecheck` | Touch the real portal or the owner's data folder; change the contract |
| Reviewer (`/code-review high`, or a fresh agent given only the diff) | Fable or Opus | Independent read of each builder's diff before it is merged | See the builder's reasoning first |
| `context-auditor` | Opus (pinned) | Reads the package sent to the model for one case and says whether a strong writer could do the assignment from it alone: what is missing, what is noise | Judge the model's output |
| `loss-analyst` | Opus | One note per failing case: what went wrong, first bad stage, bucket (A or D is ours; B is recorded only) | Propose a one-assignment fix |
| `eval-grader` | Opus (pinned) | Occasional only: blind rubric grade of outputs written by a **strong** model from the app's package, to confirm the package is good | Grade the cheap model's prose as the measure |
| Explore agent | default | Find code across the repo | Edit |

Rules that keep the numbers trustworthy:
- **Rules first, agents second.** Both scores are computed by code from the expected sheets. Agents
  add judgment (auditor) and explanation (analyst); they do not produce the score.
- **Pin the auditor.** Same agent definition and model every round, or re-audit the earlier round.
- **Batch to control cost.** A full round on 25 cases is about 5 auditor runs at 5 cases each, plus
  one loss-analyst per failing case. Re-audit only cases whose package changed.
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

1. ~~How to run the R0 check, given the permission block.~~ Resolved: run on 2026-12-11, passed.
2. Which second course (and which homework tasks) go into the eval set.
3. Which expected sheets the owner wants to confirm personally (a sample, or all of them).
