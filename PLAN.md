# PLAN.md — Single Source of Truth

> **Status (2026-12-21):** A study platform with two connected products, in 6 flat tabs (**`Home · Courses · Calendar · My Voice · Stealth · Settings`**, UI v2 from 2026-12-18; UI is out of scope this round). Goals and owner answers: [docs/product/goals.md](docs/product/goals.md).
> 1. **Automate** — one click finds a student's homework, quizzes, tests and deliverables in the portal and any browser resource, and completes them or prepares them. Built and proven locally (eval context 30/30, delivery 30/30). Gaps to close are listed under the build sequence below.
> 2. **Study** — self-study built from the course's own material: practice written in the test's format and checked against its source, scheduled review, explanations for misses, and a practice quiz for each upcoming test. Today's Course Brain is built by rules and has no checked practice yet; the build sequence closes that.
>
> Older planning logs archived under `docs/archive/` (`handoff-2026-12-11.md`, `roadmap-2026-12-13.md`, `polish-plan-2026-12-13.md`).

## Merged since 2026-12-19, testing rule and writer model pick (2026-12-21)

**Merged on local `main` (nine tasks, all `local-only`):**

| Task | Merge | What it changed | Evidence |
|---|---|---|---|
| NOT-41 | `ade0f91` | In-house blind test of homework output against copy-paste into a chatbot, at three model tiers. The app beat paste on every task at every tier. Source of the model pick below | Eval (in-house stand-in, not live) |
| NOT-42 | `f9e1f6b` | Four real-model study cases recorded on free Gemini. The test's own length and words reach the question writer. Anchors 124/124 found word for word, answer keys 122/124 judged right, anchor drop 5.6% | Eval (replayed from cassettes) |
| NOT-78 | `a87482e` | Practice questions weighted by the concepts the test is about, thin test pages filled with their linked reading. Expected test topics covered 20/33 → 31/33 (30/33 on main when measured; study eval 4/4 after the in-house re-recording) | Unit + Eval (offline replay) |
| NOT-75 | `1286332` | Screenshot quick-fill held off pages that save as you type or cannot be watched | Unit |
| NOT-79 | `ac866f7` | True AI cost meter: dated price table, one log line for every model call, cost per eval case | Unit |
| NOT-80 | `bc632e5` | Daily check sends only new or changed items to the model. Estimated saving about 18% of a student's month, not measured live | Unit |
| NOT-69 | `c3454cc` | PDFs drawn in bitmap fonts are read as text (MIT 14.01 Exam 1: 0 → 8,352 characters) | Unit |
| NOT-81 | `a217bdd` | A PDF render waits for its page however busy the computer is; ends the intermittent "renderer unavailable" failure in the full check | Unit |
| NOT-45 | `8213f8e`, `15699b0` | First-week rehearsal (`npm run rehearsal`), tester kit (`npm run tester:kit`), hidden mode and an in-house AI stand-in (no key, no spend); plain words when the free allowance is used up; discussion post button found on Canvas | Mock + Testbed (practice school). Not a `C11` friend test |

**Testing in two stages (owner rule, 2026-12-21):**
1. **Infrastructure first, in house, no live AI key, no spend.** Capture what the app hands to the model; a crewmate writes the reply itself or recorded replies are reused; check that the app handles it.
2. **Output quality second.** Until a production model and a paid key are chosen, test quality in house with crewmate models from light to strong (Haiku, Sonnet, Opus), to learn whether the model is what limits quality. Free Gemini keys are for testing only and never ship in the product.
3. **Cost per student on every AI change.** Each change states what it does to AI requests, tokens and cost per student.

**Writer model pick (crew's recommendation, 2026-12-21; not yet chosen by the owner):** Sonnet 5.5 at about **$6.68 per student per month** (list prices of 2026-12-21, every step on that model, the NOT-77 usage model). Opus costs $15.12, Flash-Lite $1.00, Haiku $0.45.
- Sonnet is within grader noise of Opus. Flash-Lite scores 6 points below Opus, outside noise. Haiku declined most writing tasks, so it cannot be scored as a writer here.
- The ranking is measured on the in-house stand-in: its ranking across tiers and the app's gap over paste are usable; its absolute scores are not. Details: [docs/quality/benchmark.md](docs/quality/benchmark.md).
- Choosing the model and paying for a key waits for the owner. The first real check is `D-1`.

## Owner's answers and the build sequence (2026-12-19)

The owner answered the audit's questions on 2026-12-19. The answers set the plan:
- **Student's choice per task.** The student picks review or auto-submit for each task, graded quizzes and non-proctored tests included. New tasks start on Review First unless the student sets their own default. The app never picks auto-submit itself. This reverses the earlier "no submission without an explicit named item" rule for students' own accounts; agents and developer runs keep Review First / Prepare Only (AGENTS.md limit 1, restated).
- **Proctored exams stay refused.**
- **Stealth HUD kept as built**, with no new work this round. The owner asked to remove AGENTS.md limit 4 for it; that removal is not planned, and the limit stays until the owner decides it in the open.
- **Practice:** a model writes questions in the test's format once per unit; each is checked against its source and saved.
- **Careful review** on the authority gate and the course model.
- **Humanization** means the student's own voice and course specifics. 
- **Everything stays free while developing.**

The build is six separate parts, each with its own risk. They run in this order; a part starts when the part it needs is done.

| Part | Scope | Needs | Review |
|---|---|---|---|
| **land-ui-v2** | Push `ui-v2` and open its pull request into `main` | none | none |
| **authority-gate** | One gate on every click, type and submit path (final submit, quick-fill, screenshot fallback, input driver, vision, step-submit). A test fails if a new path skips it. Unknown controls are blocked in Prepare Only and Review First. The student's mode is enforced in the main process and on retries. Quizzes and tests are detected and labelled. The student can read the action log. The course AI-use rule is shown and never blocks. | land-ui-v2 | Careful |
| **course-model** | One store replacing the four course stores: concepts, objectives, iCal feeds and student files. Distillation is model-checked. The eval stays 30/30 and 30/30. **Landed on main** (`9732a82`). | land-ui-v2 | Careful |
| **study-v2** | Practice written by a model in the test's format, with anchors checked. Answers are checked, scheduled with FSRS, and mastery is tracked per concept. Explanations for misses, grades read back, formats that suit the student learned, open resources linked, and a practice quiz built for each upcoming test. | course-model | none |
| **proof-metrics** | Time to ready, review minutes, and a study eval. **Study eval built (2026-12-19):** part of `npm run eval` (anchors, answer key, exam coverage, anchor drop rate, offline replay). **Real-model cassettes recorded (2026-12-21, free `gemini-3.5-flash-lite`, 4 cases: 2 practice courses, 2 saved real courses; Eval):** anchors 124/124 found word for word, 122/124 answer keys judged right by a blind check (98.4%), anchor drop rate 5.6% (8/144). **Quiz weighted by what the test is about (2026-12-21; Eval, offline replay):** topics covered 31/33 (was 20/33; main alone scored 30/33, 31 was a miscount). **Study eval 4/4 (2026-12-21; Eval, in house, no live key):** the writer's true/false and multiple-choice pick is a boolean and a choice number (no quote can fill it), a calculator allows numeric questions without making all of them numeric, a thin test page ranks topics by its whole linked reading, and a model question with no answer-key entry now fails its case. Re-recorded once with a Sonnet 5.5 stand-in (the Flash-Lite recording is kept as `cassette.flash-lite.json`), the answer key rebuilt blind by an Opus stand-in: anchors 127/127, keys 127/127, topics 33/33, no model call left the run. The blind match-up against a chatbot on the same model was not re-graded (no live key; was 1 of 4 won). The quality stage needs a stronger model than the free tier. **Study cases from the owner's saved course (2026-12-21; Eval, in house, no live key):** five more cases from the saved Fall 2026 statistics course (its orientation quiz, quizzes 3 to 5 and the final, on the course's own prep pages), recorded with Sonnet 5.5 stand-ins and keyed blind by an Opus stand-in: study eval 9/9, anchors 220/220, keys 220/220, topics 57/57, no model call left the run. A written answer now counts toward the topic it names, as a right choice does | study-v2 | none |
| **code-health** | Model-name check; splits of `deliverable-engine.ts` and its neighbours under the file-size ratchet; prose checks re-anchored to the rubric and the student's own samples rather than human-versus-AI statistics; docs restated around Automate and Study | authority-gate | none |

**Known gaps the build closes** (verified on `ui-v2` at 2026-12-18, before the gate work): the final submit skipped the click gate and the flight log; quick-fill, the screenshot fallback, input driver and vision had no gate; controls the classifier could not place were allowed in every mode; the Fill and Submit confirm lived only in the window, and the retry path skipped it; a Settings default of Fill and Submit was stamped onto quizzes; timed or one-attempt quizzes were not detected; the action log was for developers only.

## Two-Bucket Rule

Every task must belong to one bucket before work starts:
1. **Blocks v1 Launch** — work here in order (`B6`, `S2–S5`, `D-1`, `C11`, `D-2`, `G0–G4`). `D-1` depends on none of the Study work: it can run as soon as the owner enables the writer model.
2. **Does not block launch** — two lists: **2a** live checks waiting on a real account, **2b** Parking Lot / Isolated Sidecars. Do **not** touch 2b unless the owner explicitly asks.

---

## Stage Progress Overview

| Stage | Goal | Status |
|---|---|---|
| **Stage 1 — Local Core (Automate)** | Desktop autopilot works end-to-end on D2L + mocks | Done |
| **Stage 2 — Hardening & Evals (Automate)** | Course-first grounding, OCR, compiled page scripts, app browser, offline evals | Done (`B6` closed 2026-12-18: context 30/30) |
| **Stage 2B — Adaptive Study Engine & Course Brain** | Shared local knowledge index, exam timelines, adaptive learner profile, study sessions/cheat sheets, clean 4-tab UX | Done (`S1`–`S5`, 2026-12-17; run on the owner's real courses through the service, fixes in) |
| **Stage 2C — Build sequence (2026-12-19)** | Land `ui-v2`; authority gate; one course store; study-v2; proof metrics; code health (see above) | In progress: `code-health` is the change under review; the other five parts are queued in their order |
| **Stage 3 — Launch Proof** | Prove copy-paste bar on launch model + cold friend test across Automate & Study | Next (`D-1`, `C11`, `D-2`) |
| **Stage 4 — Distribution & Ops** | Zero-setup hosted proxy, Windows build, signed installers, auto-update | After Stage 3 (`G0–G4`) |

---

## Bucket 1 — Blocks v1 Launch (Ordered Micro-Goals)

### Phase A — Close the automation eval gap first (`B6`)

`B6` goes before `S2`: a failing case is fixed, never parked (AGENTS.md), and `S4`'s done-check is "zero eval regression", which needs a baseline with nothing failing.

| ID | Micro-Goal | Binary "Done" Check | Status |
|---|---|---|---|
| **B6** | Fix the 2 context-failing eval cases on the generic outline fallback. **Fixed in code (2026-12-17):** page text read through open shadow roots; an opened entry that turns out to be a quiz, to-do list, discussion or hand-in is never packed as material and has its own read limit; an assignment is placed by the title of the page it opens; a name a whole series of items shares names none of them; replay no longer hangs on a saved browser-error page. `econ320-pm-13-1` now passes. Full set: context **29/30**, delivery 30/30, sources 133/134, requirement lines 256/256. **Closed (2026-12-18):** the re-capture on the current code showed `mod2-slides` was never a capture gap: a whole-course project read the course nearest unit first and the 40-read limit stopped before Module 2. The topic is now asked of the assignment's own page unless it is a menu, the course so far is read in the order it is packed (topic first), and packing goes in two tiers of topic, shortest first within a tier ([decisions](docs/decisions.md)). | `npm run eval` passes **100%** on context & delivery with zero fallback regressions. | **Done** (2026-12-18, **Eval** context **30/30**, delivery 30/30, sources 134/134; Live read-only re-capture of the ECON/WGSS 361 outline walk) |

**Practice courses (NOT-39, 2026-12-20):** both test beds hold two full-size open-textbook courses and 12 eval cases (`practice-*`, context and delivery 12/12; **Eval** + **Testbed**), so later checks need no live school portal. Found and fixed: long course names never matched (48-letter cut) and glyph-noise PDF layers were read as empty; NOT-69 (2026-12-21): a PDF drawn in bitmap fonts is read (Exam 1: 0 → 8,352 characters).

### Phase B — Adaptive Study Engine & Course Brain (`S1–S5`, local)

| ID | Micro-Goal | Binary "Done" Check | Status |
|---|---|---|---|
| **S1** | **Shared Course Brain (now `portal/course-model/concept-store.ts`, part of the one Course Model)** — Distill cached course units into structured, source-cited knowledge (`concepts`, `formulas`, `definitions`, `keyArguments`, `examTopics`, `studentNotes`) + deterministic local BM25/keyword retrieval. | Unit tests prove structured extraction, source citation fidelity, BM25 ranking, persistence, and student-note overrides; `npm run check` green. | **Done** |
| **S2** | **Exam Detector & Auto-Rebalancing Timeline (`portal/study/study-planner.ts`)** — Detect upcoming exams/quizzes from sweep + syllabi (+ manual add), schedule backward day-by-day study blocks, auto-rebalance missed days. | Unit tests prove exam detection, syllabus weight prioritization, backward scheduling, and missed-day rebalancing. | **Done** (2026-12-17, Unit: `study-planner.test.ts`) |
| **S3** | **Adaptive Learner Profile & Mastery Tracker (`portal/study/learner-profile.ts`)** — Course subject DNA detection (quant vs. seminar vs. memorization), spaced-repetition mastery (`unseen / shaky / solid`), and 1-click in-flow adaptation (*Simpler / Example / Quiz me / session length*). | Unit tests prove mastery decay, spaced-repetition prioritization, and format adaptation per course type. | **Done** (2026-12-17, Unit: `learner-profile.test.ts`) |
| **S4** | **Study Sessions, Cheat Sheet Export & Automation Flywheel (`portal/study/study-engine.ts`)** — Generate adaptive study blocks + 1-page weak-spot `.pdf`/`.docx` cheat sheets, and wire Course Brain + student notes into Automate grounding (completing the flywheel). | Synthetic eval + unit tests prove source-cited sessions, valid `.pdf` cheat-sheet round-trip, and Automate grounding using Course Brain with zero eval regression. | **Done** (2026-12-17, Unit: `study-engine.test.ts`; Eval: synthetic 20/20 with `syn-course-first-study-notes`, whole set context 29/30 · delivery 30/30, unchanged — the one failing case is `B6`'s open re-capture). Automate gets the student's own notes and starred entries, not the distilled entries ([decisions](docs/decisions.md)) |
| **S5** | **Clean 4-Tab UX (`Automate · Study · Stealth · Settings`)** — Build 2-level `Study` tab (Exam countdowns → Plan / Session / Guide & Cheat Sheet), rename Today → `Automate` with subtle study prompt, fold `My Voice` into `Settings → Writing & Voice`. | `npm run check` + headless Chromium layout audit (720–1200 px, light & dark) + local walkthrough. | **Done** (2026-12-17, Unit: `study-service.test.ts`; Mock: `npm run audit:layout` 14 screens × 5 widths × light/dark clean, walkthrough of the built app on a throwaway profile with a made-up course; Eval unchanged: synthetic 20/20, whole set context 29/30 · delivery 30/30). Not yet seen in the built app: the one study line in Automate (the throwaway profile stops at set-up). Used on the owner's real courses through the service (Bucket 2a, 2026-12-17) |
| **S6** | **Study practice on the Course Model (NOT-2 study-v2)** — model-written, anchored, checked questions in the test's format; FSRS; mastery per concept; Canvas grades read back; a practice quiz per upcoming test; dropped-for-no-anchor counts and a rule-made fallback. | Unit: a scripted model's sound and invented questions, counts, fallback, answers, a Canvas grade. | **Done (engine, 2026-12-19, Unit: `study-practice.test.ts`; Study page and practice screens 2026-12-19, Mock: `npm run audit:layout`, Unit: `study-page.test.ts`)**; real-model cases recorded on a free key 2026-12-21 (NOT-42; see the proof-metrics row), outside sources built 2026-12-20 (Unit: `outside-sources.test.ts`; Live on two saved courses), D2L grades not built |
| **S6** | **UI v2: Bento redesign, six flat tabs (owner request, branch `ui-v2`)** — Light/Dark/System tokens; one read-only schedule (`schedule-model.ts`, `useUnifiedSchedule`) for Home, Courses and Calendar. 3A: tokens, shell, Home, Courses, Calendar. 3B: My Voice, Stealth, Settings, first-run set-up, CSS cleanup (one fixed indigo accent, dead `.af-cal-*` rules gone). | Typecheck + build + `unified-schedule.test.ts` + `calendar-and-reminders.test.ts` + file-size check + `npm run audit:layout` (30 screens × 720–1200 px × Light/Dark/System) clean, then the owner's screenshot review. | **3A + 3B done** (2026-12-18, Mock + Unit); the owner's screenshot review next |

### Phase C — Launch Proof

| ID | Micro-Goal | Binary "Done" Check | Owner Action Needed? |
|---|---|---|---|
| **D-1** | **Quality proof:** Run ~10 real assignments on the launch-quality writer model; blind-grade against a student copy-pasting into a chatbot for 30 min. | Results table recorded in [docs/quality/benchmark.md](docs/quality/benchmark.md); clear go/fix verdict per task type. | **Yes** — owner enables paid writer model (the crew's pick is Sonnet 5.5, about $6.68 per student per month; see above) |
| **C11** | **Cold friend test:** 2–3 friends install AutoFill Desk and complete 5 Automate + Study tasks unaided. | Every friction point logged and fixed; fresh install works with zero guidance. | **Yes** — owner runs test with friends |
| **D-2** | **Submit-mode live check:** Exercise `Auto-Fill & Submit` once on a real assignment, as the student's own per-task choice (owner, 2026-12-19). | Single named item submits cleanly end-to-end; nothing unintended touched. | **Local test bed passed (2026-12-18, Testbed):** "Week 1 Response" on the local Moodle (invented course and student) typed, saved, submitted and confirmed; the course data reads it back as handed in, nothing else on record changed. A real school portal waits for an active course: the owner names the item. On D2L, confirm that a dropbox hand-in reads back as handed in (the folder's own record now overrides a lagging completion record, Unit only). **Completed needs evidence (2026-12-21, Testbed + Unit):** a Submit for me run with nothing pressed, an error the page shows, or a course record saying not handed in now ends as "Needs you"; on the practice Canvas the Week 2 Discussion is now posted: the app presses the open editor's own Reply and the course reads it back as handed in (2026-12-21, Testbed + Unit; [decisions](docs/decisions.md)). |

### Phase D — Stage 4 Distribution & Ops

| ID | Micro-Goal | Binary "Done" Check | Owner Action Needed? |
|---|---|---|---|
| **G0** | **Zero-setup AI proxy:** Un-park minimal `apps/api` (auth + rate-limited LLM router proxy) so students never paste API keys or hit 20/day free-tier caps. | Fresh desktop install runs Automate + Study tasks through hosted proxy with zero local API key. | **Yes** — owner approves hosting / API budget |
| **G1** | **Windows build:** Run app-owned browser transport + OCR + packaging cleanly on Windows (retire AppleScript once parity holds). | Packaged Windows installer runs `--self-check` and completes mock E2E cleanly. **Status 2026-12-20:** the unsigned NSIS installer builds on a Mac (`package:win` needed the exact Electron pin and a fixed publish target); `npm run package:win:check` and `.github/workflows/windows.yml` install it silently and run `--self-check` + `sim:student` on Windows, but neither has run on real Windows yet (Actions has no free minutes; Wine cannot run Chromium here). Confirmed only by the owner's Windows PC. | No (CI / test machine) |
| **G2** | **Signed installers:** Code-sign & notarize macOS DMG/ZIP and sign Windows NSIS installer. | Installers open on clean Mac & Windows without OS malware warnings. | **Yes** — owner certificates |
| **G3** | **Updates & safe diagnostics:** Auto-updater, plain privacy note, and secret-redacted "Send problem report" button. | Tested update check + problem report verified free of tokens/coursework. | **Built (2026-12-19, Unit + Mock):** Settings → Updates & help: version, update check against electron-builder's version file (newer / up to date / could not reach, tested on a local release folder; a download is opened only inside the update address), a once-per-launch check with a system notice; a problem report the student reads, then saves (exactly as shown) or copies: no key, token, web address, home-folder name, name the app knows (student, course, task, portal) or quoted text; tested with names the log prints both quoted and bare. Plain "What leaves this computer" note. **Built (2026-12-20, Unit + local installer build):** `npm run release:local -- <version> [--publish]` builds ad-hoc-signed Mac and Windows installers and uploads them to the public downloads repository `autofill-desk-releases` (created); the same steps sit in `release.yml` for when Actions minutes exist. `UPDATE_FEED_URL` points at that repository and the check offers the right .dmg. Privacy note and terms drafted in `docs/product/privacy-and-terms-draft.md`. **Waits on the owner:** approving the draft, which is then published as the releases repository's README and linked from each release; the first real `--publish` run; installing an update by itself needs signed builds (`G2`). |
| **G4** | **Clean-machine ship check:** Stranger installs signed build and runs end-to-end. | Passes without developer intervention. | **Yes** |

---

## Bucket 2a — Live Verification Backlog (Verify Already-Built Features; Needs a Real Account)

- **The owner's own courses as private test material (2026-12-21, Live, read-only, hidden; [live-testing](docs/live-testing.md) "Past and closing courses").** Lamaku lists 21 courses for the owner. The 11 past ones are closed to students: every read answers 403. Four Fall 2026 courses are open until 2027-01-08; six Spring 2027 courses open on 2027-01-06. The four open courses are saved in the owner's data folder as course snapshots (`benchmark/past-courses/2026-12-21/`) and page captures (`benchmark/course-capture/<course>--past-read-2026-12-21/`), with the owner's name, everyone else's names and the owner's grades taken out. They were saved again the same day with Word and PowerPoint files kept whole and the scores on assignment lists taken out; two slide decks over the size limit for one download are not saved. Each snapshot replays offline exactly as the live read went. Replaying their pages showed a quiz page and most list pages read as a video assignment because the course menu links a Video Assignment tool; that is fixed.
  - Eval cases built on them (2026-12-21, Eval, in house, no live key): five study cases from the statistics course, whose own prep pages hold what its quizzes cover ([benchmark](docs/quality/benchmark.md)). The other three courses give no new case: two list no test, one tests slides, video and an e-book the read could not save, and their end-of-term pages show quizzes already done and folders closed.
  - An assignment case on them (2026-12-21, Eval, in house, no live key): the statistics course's closed "Quiz #3 short answer upload" folder, whose page is the school's "Not authorized" page and whose course data holds no instructions. The app used to write a paper from that page; it now stops with "Couldn’t open" and nothing written, asking no model ([decisions](docs/decisions.md)).
  - Still open: the Spring 2027 courses saved before they close.
- Real-school Canvas & Moodle live checks (currently verified on local Docker testbeds only).
  - A course hidden from students (2026-12-21, Testbed, local Moodle 5.0, hidden app, stand-in AI): Moodle answers each activity's own address with status 200 and a one-line notice. The app now stops "Couldn’t open" with nothing written ([decisions](docs/decisions.md)). Still open: the same on a real school's Moodle, and a hidden activity in a visible course, which redirects to the course page and is not caught.
- School Email Scanner (`instructor-contacts.ts`, `email-sweep.ts`) on a real student inbox (read-only).
- Direct `.pdf` export (`pdf-exporter.ts`) on a real paper assignment.
- Cengage / LTI self-healing sweep on a real embedded external tool.
- In-app Academic Calendar & macOS Deadline Reminders across a full semester schedule.
- ~~Study on a real course of the owner's~~ **Done (2026-12-17, Replay: the real Study service on the owner's 2 saved courses, offline, read-only; Unit: `study-real-course.test.ts`).** Exams found (two quizzes due the next day, from the course's own data), the plan, a session, the guide, a one-page PDF + Word cheat sheet, and the Automate line all work. Fixed by root cause ([decisions](docs/decisions.md)):
  - Study saw only the last sweep's courses, so a course the app had read was missing.
  - A grading row was shared among the remaining quizzes only, not all of them.
  - Two same-minute quizzes got two plans.
  - The Course Brain distilled prompts, welcomes, a roster and the syllabus.
  - The distiller read PDF lines as statements.

  Still open:
  - See the same screens in the built app once the owner's dev app runs the current code.
  - The rule-made entries on real readings still carry a few non-terms (a slide's bare label such as "Context", a reference's subtitle) and a claim led by a running header glued to its sentence.
  - One course's slides were never read, so its cards are only the weeks' overviews.

---

## Bucket 2b — Parking Lot & Sidecars (Frozen Until v1 Ships)

Do **not** invest tokens here unless explicitly requested by the owner:
- **Blackboard connector (`F1`)** — wait until v1 ships on D2L / Canvas / Moodle (requires owner test account).
- **Additional automation task types** — spreadsheets (`.xlsx`), coding assignments.
- **Extra visual/prose polish** — no new slide themes, chart engines, or prose analyzers until `D-1` says output quality needs them.
- **Hosted web storefront (`apps/web`, `packages/db`)** — stays parked until `G0` is live.
- **Stealth HUD** — isolated sidecar owned solely by the product owner (see [docs/stealth.md](docs/stealth.md)). Kept as built (owner, 2026-12-19); no new work this round. It stays bound by AGENTS.md limit 4 (no concealment from proctors, instructors or detectors).
