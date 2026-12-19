# PLAN.md — Single Source of Truth

> **Status (2026-12-17):** Rescoped v1 around two connected student workflows in 6 flat tabs (**`Home · Courses · Calendar · My Voice · Stealth · Settings`**, UI v2 from 2026-12-18; `S6`):
> 1. **Automate** — locally proven one-button homework & deliverable autopilot.
> 2. **Study** — adaptive exam timelines, interactive study sessions, cheat sheets, and a shared **Course Brain** flywheel feeding cleaner context back into Automate.
>
> Older planning logs archived under `docs/archive/` (`handoff-2026-12-11.md`, `roadmap-2026-12-13.md`, `polish-plan-2026-12-13.md`).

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
| **Stage 3 — Launch Proof** | Prove copy-paste bar on launch model + cold friend test across Automate & Study | Next (`D-1`, `C11`, `D-2`) |
| **Stage 4 — Distribution & Ops** | Zero-setup hosted proxy, Windows build, signed installers, auto-update | After Stage 3 (`G0–G4`) |

---

## Bucket 1 — Blocks v1 Launch (Ordered Micro-Goals)

### Phase A — Close the automation eval gap first (`B6`)

`B6` goes before `S2`: a failing case is fixed, never parked (AGENTS.md), and `S4`'s done-check is "zero eval regression", which needs a baseline with nothing failing.

| ID | Micro-Goal | Binary "Done" Check | Status |
|---|---|---|---|
| **B6** | Fix the 2 context-failing eval cases on the generic outline fallback. **Fixed in code (2026-12-17):** page text read through open shadow roots; an opened entry that turns out to be a quiz, to-do list, discussion or hand-in is never packed as material and has its own read limit; an assignment is placed by the title of the page it opens; a name a whole series of items shares names none of them; replay no longer hangs on a saved browser-error page. `econ320-pm-13-1` now passes. Full set: context **29/30**, delivery 30/30, sources 133/134, requirement lines 256/256. **Closed (2026-12-18):** the re-capture on the current code showed `mod2-slides` was never a capture gap: a whole-course project read the course nearest unit first and the 40-read limit stopped before Module 2. The topic is now asked of the assignment's own page unless it is a menu, the course so far is read in the order it is packed (topic first), and packing goes in two tiers of topic, shortest first within a tier ([decisions](docs/decisions.md)). | `npm run eval` passes **100%** on context & delivery with zero fallback regressions. | **Done** (2026-12-18, **Eval** context **30/30**, delivery 30/30, sources 134/134; Live read-only re-capture of the ECON/WGSS 361 outline walk) |

### Phase B — Adaptive Study Engine & Course Brain (`S1–S5`, local)

| ID | Micro-Goal | Binary "Done" Check | Status |
|---|---|---|---|
| **S1** | **Shared Course Brain (now `portal/course-model/concept-store.ts`, part of the one Course Model)** — Distill cached course units into structured, source-cited knowledge (`concepts`, `formulas`, `definitions`, `keyArguments`, `examTopics`, `studentNotes`) + deterministic local BM25/keyword retrieval. | Unit tests prove structured extraction, source citation fidelity, BM25 ranking, persistence, and student-note overrides; `npm run check` green. | **Done** |
| **S2** | **Exam Detector & Auto-Rebalancing Timeline (`portal/study/study-planner.ts`)** — Detect upcoming exams/quizzes from sweep + syllabi (+ manual add), schedule backward day-by-day study blocks, auto-rebalance missed days. | Unit tests prove exam detection, syllabus weight prioritization, backward scheduling, and missed-day rebalancing. | **Done** (2026-12-17, Unit: `study-planner.test.ts`) |
| **S3** | **Adaptive Learner Profile & Mastery Tracker (`portal/study/learner-profile.ts`)** — Course subject DNA detection (quant vs. seminar vs. memorization), spaced-repetition mastery (`unseen / shaky / solid`), and 1-click in-flow adaptation (*Simpler / Example / Quiz me / session length*). | Unit tests prove mastery decay, spaced-repetition prioritization, and format adaptation per course type. | **Done** (2026-12-17, Unit: `learner-profile.test.ts`) |
| **S4** | **Study Sessions, Cheat Sheet Export & Automation Flywheel (`portal/study/study-engine.ts`)** — Generate adaptive study blocks + 1-page weak-spot `.pdf`/`.docx` cheat sheets, and wire Course Brain + student notes into Automate grounding (completing the flywheel). | Synthetic eval + unit tests prove source-cited sessions, valid `.pdf` cheat-sheet round-trip, and Automate grounding using Course Brain with zero eval regression. | **Done** (2026-12-17, Unit: `study-engine.test.ts`; Eval: synthetic 20/20 with `syn-course-first-study-notes`, whole set context 29/30 · delivery 30/30, unchanged — the one failing case is `B6`'s open re-capture). Automate gets the student's own notes and starred entries, not the distilled entries ([decisions](docs/decisions.md)) |
| **S5** | **Clean 4-Tab UX (`Automate · Study · Stealth · Settings`)** — Build 2-level `Study` tab (Exam countdowns → Plan / Session / Guide & Cheat Sheet), rename Today → `Automate` with subtle study prompt, fold `My Voice` into `Settings → Writing & Voice`. | `npm run check` + headless Chromium layout audit (720–1200 px, light & dark) + local walkthrough. | **Done** (2026-12-17, Unit: `study-service.test.ts`; Mock: `npm run audit:layout` 14 screens × 5 widths × light/dark clean, walkthrough of the built app on a throwaway profile with a made-up course; Eval unchanged: synthetic 20/20, whole set context 29/30 · delivery 30/30). Not yet seen in the built app: the one study line in Automate (the throwaway profile stops at set-up). Used on the owner's real courses through the service (Bucket 2a, 2026-12-17) |
| **S6** | **Study practice on the Course Model (NOT-2 study-v2)** — model-written, anchored, checked questions in the test's format; FSRS; mastery per concept; Canvas grades read back; a practice quiz per upcoming test; dropped-for-no-anchor counts and a rule-made fallback. | Unit: a scripted model's sound and invented questions, counts, fallback, answers, a Canvas grade. | **Done (engine, 2026-12-19, Unit: `study-practice.test.ts`)**; no screen yet, no real-model measurement (needs the writer model key), outside resources and D2L grades not built |
| **S6** | **UI v2: Bento redesign, six flat tabs (owner request, branch `ui-v2`)** — Light/Dark/System tokens; one read-only schedule (`schedule-model.ts`, `useUnifiedSchedule`) for Home, Courses and Calendar. 3A: tokens, shell, Home, Courses, Calendar. 3B: My Voice, Stealth, Settings, first-run set-up, CSS cleanup (one fixed indigo accent, dead `.af-cal-*` rules gone). | Typecheck + build + `unified-schedule.test.ts` + `calendar-and-reminders.test.ts` + file-size check + `npm run audit:layout` (30 screens × 720–1200 px × Light/Dark/System) clean, then the owner's screenshot review. | **3A + 3B done** (2026-12-18, Mock + Unit); the owner's screenshot review next |

### Phase C — Launch Proof

| ID | Micro-Goal | Binary "Done" Check | Owner Action Needed? |
|---|---|---|---|
| **D-1** | **Quality proof:** Run ~10 real assignments on the launch-quality writer model; blind-grade against a student copy-pasting into a chatbot for 30 min. | Results table recorded in [docs/quality/benchmark.md](docs/quality/benchmark.md); clear go/fix verdict per task type. | **Yes** — owner enables paid writer model |
| **C11** | **Cold friend test:** 2–3 friends install AutoFill Desk and complete 5 Automate + Study tasks unaided. | Every friction point logged and fixed; fresh install works with zero guidance. | **Yes** — owner runs test with friends |
| **D-2** | **Submit-mode live check:** Exercise `Auto-Fill & Submit` once on a real assignment. | Single named item submits cleanly end-to-end; nothing unintended touched. | **Local test bed passed (2026-12-18, Testbed):** "Week 1 Response" on the local Moodle (invented course and student) typed, saved, submitted and confirmed; the course data reads it back as handed in, nothing else on record changed. A real school portal waits for an active course: the owner names the item. On D2L, confirm that a dropbox hand-in reads back as handed in (the folder's own record now overrides a lagging completion record, Unit only). |

### Phase D — Stage 4 Distribution & Ops

| ID | Micro-Goal | Binary "Done" Check | Owner Action Needed? |
|---|---|---|---|
| **G0** | **Zero-setup AI proxy:** Un-park minimal `apps/api` (auth + rate-limited LLM router proxy) so students never paste API keys or hit 20/day free-tier caps. | Fresh desktop install runs Automate + Study tasks through hosted proxy with zero local API key. | **Yes** — owner approves hosting / API budget |
| **G1** | **Windows build:** Run app-owned browser transport + OCR + packaging cleanly on Windows (retire AppleScript once parity holds). | Packaged Windows installer runs `--self-check` and completes mock E2E cleanly. | No (CI / test machine) |
| **G2** | **Signed installers:** Code-sign & notarize macOS DMG/ZIP and sign Windows NSIS installer. | Installers open on clean Mac & Windows without OS malware warnings. | **Yes** — owner certificates |
| **G3** | **Updates & safe diagnostics:** Auto-updater, plain privacy note, and secret-redacted "Send problem report" button. | Tested update check + problem report verified free of tokens/coursework. | **Built (2026-12-19, Unit + Mock):** Settings → Updates & help: version, update check against electron-builder's version file (newer / up to date / could not reach, tested on a local release folder; a download is opened only inside the update address), a once-per-launch check with a system notice; a problem report the student reads, then saves (exactly as shown) or copies: no key, token, web address, home-folder name, name the app knows (student, course, task, portal) or quoted text; tested with names the log prints both quoted and bare. Plain "What leaves this computer" note. **Waits on the owner:** the update address stays empty (`UPDATE_FEED_URL`) until releases are published somewhere students can reach (the repo is private); installing an update by itself needs signed builds (`G2`). |
| **G4** | **Clean-machine ship check:** Stranger installs signed build and runs end-to-end. | Passes without developer intervention. | **Yes** |

---

## Bucket 2a — Live Verification Backlog (Verify Already-Built Features; Needs a Real Account)

- Real-school Canvas & Moodle live checks (currently verified on local Docker testbeds only).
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
  - The rule-made entries on real readings still carry some OCR noise.
  - One course's slides were never read, so its cards are only the weeks' overviews.

---

## Bucket 2b — Parking Lot & Sidecars (Frozen Until v1 Ships)

Do **not** invest tokens here unless explicitly requested by the owner:
- **Blackboard connector (`F1`)** — wait until v1 ships on D2L / Canvas / Moodle (requires owner test account).
- **Additional automation task types** — spreadsheets (`.xlsx`), coding assignments.
- **Extra visual/prose polish** — no new slide themes, chart engines, or prose analyzers until `D-1` says output quality needs them.
- **Hosted web storefront (`apps/web`, `packages/db`)** — stays parked until `G0` is live.
- **Stealth HUD** — isolated sidecar owned solely by the product owner (see [docs/stealth.md](docs/stealth.md)).
