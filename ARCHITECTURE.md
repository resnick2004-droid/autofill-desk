# ARCHITECTURE.md — Module Map

> Root rules: [AGENTS.md](AGENTS.md). Current plan: [PLAN.md](PLAN.md). Detailed universal patterns & gotchas: [docs/engineering-patterns.md](docs/engineering-patterns.md).
> **Revert tags (keep intact):** `snapshot/pre-audit-2026-12-09` (`66ff8e5`) · `snapshot/post-audit-2026-12-09`.

---

## 1. Monorepo Layout

| Workspace | Role | Status |
|---|---|---|
| `apps/desktop` | **AutoFill Desk** — Electron + React + TypeScript (`electron-vite`) | **Active** |
| `packages/shared` | Shared IPC channels & types (`@copilot/shared` resolves to `dist/` — run `npm run build:shared` after edits) | **Active** |
| `apps/api` | Hono AI proxy + auth/billing scaffold | **Parked** until Stage 4 `G0` (`apps/api/README.md`) |
| `apps/web`, `packages/db` | Future hosted storefront & DB schema | **Parked** |

---

## 2. AutoFill Pipeline → Modules

Paths under `apps/desktop/electron/services/autofill/` unless noted. New code goes in its stage folder; new task types get a handler module, never a per-site branch.

| Stage | Modules |
|---|---|
| **Find** (sweep → checklist) | `portal-autopilot.ts`, `portal/course/course-discovery.ts`, `portal/course/course-due-list.ts`, `portal/mission/course-due.ts`, `portal/mission/mission-dedup.ts`, `portal/mission/upcoming.ts`, `portal/course/instructor-contacts.ts`, `portal/course/email-sweep.ts` (inbox page script: `page-scripts/src/course/email-inbox.ts`), `portal/deliver/calendar-export.ts`, `portal/course-model/route-store.ts` (where each class's work lives), `portal/course-model/portal-memory.ts` (what is learned per school site), `storage/mission-store.ts` |
| **Perceive & Navigate** | `browser/transport.ts` (router) → `browser/transport-owned.ts` (app browser + `request-hub.ts` + `app-browser-start.ts` + `page-popup-relay.ts`) & `browser/transport-applescript.ts` (legacy macOS Chrome), `browser/dom-extractor.ts`, `browser/page-script-call.ts`, `portal/mission/page-scripts.ts`, `portal/fallback/tab-matching.ts`, `portal/fallback/embedded-frames.ts`, `portal/fallback/embedded-tool-follow.ts` |
| **Classify & Safety** | `portal/deliver/deliverable-engine.ts` (lane/page classification), `portal/course/hand-in.ts`, `policy/execution-policy.ts` (single policy table for all 4 completion modes), `portal/safety/self-tracking.ts`, `portal/safety/persist-gate.ts`, `portal/safety/action-gate.ts` (tickets + action log decisions), `action-log.ts`, `portal/mission/submit-approval.ts` (the student's confirm, run modes), `portal/mission/graded-assessment.ts`, `browser/autosave-guard.ts`, `browser/save-watch.ts`, `browser/typing-save-watch.ts`, `browser/page-dialog.ts`, `browser/reading-tabs.ts` |
| **Ground** (context) | **Course-first:** `portal/course/course-source.ts`, `portal/course/connectors/` (`d2l.ts`, `canvas.ts`, `moodle.ts`, `moodle-pages.ts`, `shared-documents.ts`, `portal-addresses.ts`), `portal/course/outline-source.ts`, `portal/course/course-context.ts`, `portal/course/course-select.ts`, `portal/course/course-first-grounding.ts`, `portal/course-model/course-model.ts` (the one store both Automate and Study read: its `coveredNodeIds` tells `course-select.ts` which saved sources hold the concepts a task covers), `portal/course/student-share.ts`, `portal/course/portal-fetch-tab.ts`. **Documents & OCR:** `portal/documents/document-reader.ts`, `text-recognition.ts`, `page-picture.ts`, `page-glyphs.ts` (a file's text drawn into its page pictures when no font in it can be decoded), `page-picture-worker.ts`, `pdfjs-node.ts`, `outside-page-reader.ts`, `screen-page-reader.ts`, `document-extractor.ts`, `scanned-document-reader.ts`. **Fallback:** `portal/fallback/reactive-grounding.ts`, `relevance-ranker.ts`, `ai-course-navigator.ts`. **Missing prompt:** `portal/writing/question-ask.ts`. **Voice:** `portal/writing/voice-learning.ts` |
| **Do** (solve, write, build) | `dom-solver.ts`, `calc-engine.ts`, `figure-loader.ts`, `vision.ts`, `browser/dom-writer.ts`, `browser/field-restore.ts`, `browser/step-submit.ts`, `format/markup.ts`, `format/markup-office.ts`, `portal/deliver/deliverable-engine.ts`, `pptx-builder.ts`, `pdf-exporter.ts`, `stated-format.ts`, `visual-renderer.ts`, `portal/writing/open-writing.ts`, `writing-style.ts`, `writing-coverage.ts`, `draft-refine.ts`, `voice-store.ts`, `voice-engine.ts` |
| **Check** (verify) | `portal/deliver/output-integrity.ts`, `spec-coverage.ts`, `file-format-check.ts`, `format-faces.ts`, `portal/writing/prose-metrics.ts`, `quality/quality-grader.ts`, `quality/honest-status.ts`, `quality/scorecard.ts`, `quality/live-scorecard.ts`, `quality/case-file.ts` |
| **Course Model** (one store, `<userData>/course-model/`) | `portal/course-model/course-model.ts` (the interface: `refresh`, `coverageOf`, `coveredNodeIds`, `linkTask`, `addCalendarFeed`, `addStudentFile`, `sourcesOf`) over `tree-store.ts` (saved course trees and documents, `tree.json` + `items/`), `source-store.ts` (saved readings and student files, `sources.json`), `concept-store.ts` (units, learning objectives, concepts with page anchors, links from each task to its concepts, calendar events, student notes and stars, `model.json`), `route-store.ts`, `portal-memory.ts`, `structure.ts` (units, objectives, coverage), `ical.ts` (the LMS calendar feed as text the student gave; never fetched), `model-distiller.ts` (the model checks each source once through `llm-router.ts`: background learning makes one attempt and leaves a refused source for a later ask, a caller can ask it to pause and resume on rate limits; an entry is kept only if its anchor is found in the source), `migrate-legacy.ts` (the five older files, moved to `course-model-legacy/`), `read-hygiene.ts` |
| **Study** | `portal/study/course-knowledge-store.ts` is gone: the Course Brain is `course-model/concept-store.ts` (S1: structured, source-cited unit distillation, local BM25 retrieval, student notes) · `portal/study/study-planner.ts` + `study-timeline-store.ts` (S2: exams from the checklist, the syllabus's grading scheme and the student; plans counted back from each exam; missed days rebalanced) · `portal/study/learner-profile.ts` + `learner-profile-store.ts` (S3: kind of course from the Course Brain's entry kinds; spaced-repetition mastery `unseen / shaky / solid` that fades; what to study next; format mix per kind of course and per one-click adaptation) · `portal/study/study-engine.ts` + `study-export.ts` (S4: source-cited sessions built by rule from the Course Brain, weakest topic first; one-page weak-spot cheat sheet as `.pdf` and `.docx`) · `portal/study/study-grounding.ts` (S4: the student's pinned notes and starred entries join Automate's course material as a last, never-cited `student-notes` source) · `portal/study/study-service.ts` + `ipc/study-handlers.ts` (S5: what the Study tab asks for, answered from the local stores; contract in `packages/shared/src/study.ts`, bridge `window.studyApi`) · `portal/study/practice/` (practice on the Course Model: `question-writer.ts` the model writes each unit's questions answer-first, `question-check.ts` drops any whose anchor is not word for word in its source or whose answer the quoted passage does not support, `unit-practice.ts` counts what was dropped and fills with rule-made cards when few survive, `fsrs-schedule.ts` FSRS (`ts-fsrs`) per question, `concept-mastery.ts` mastery per concept, `practice-session.ts` answers, graded results from the portal, formats that suit the student and a quiz per test, `practice-service.ts` joins them for `study-service.ts`; Canvas grades reach it through `CourseDueItem.result` → `CourseModel.recordResults`) · `storage/json-file.ts` (the one atomic JSON read/write the local stores share) |
| **Orchestrate & Observe** | `controller.ts` (facade/state/IPC entry) + extracted controller runners under `controller/` (see §5), `progress-position.ts`, `llm-router.ts`, `rate-limit.ts`, `flight-recorder.ts`, `dev-harness.ts`, `deadline-notifier.ts` |
| **Desktop UI** (`apps/desktop/src/autofill/`) | `AutoFillApp.tsx`, `constants.ts`, `components/`, `tabs/` (`HomeTab.tsx` [Today] + `HomeworkTab.tsx` [Homework] over `homework/` [row, side panel, Check page, run starter, page models], `CoursesTab.tsx` + `tabs/courses/` + `tabs/study/` [Plan · Session · Guide & Cheat Sheet; `pending-answers.ts` holds a session's unsent answers], `CalendarTab.tsx`, `VoiceTab.tsx` [My Voice], `StealthTab.tsx` [sidecar], `SettingsTab.tsx`), `setup/` (first-run setup), `schedule-model.ts` + `useUnifiedSchedule.ts` (one read-only schedule for Home, Courses, Calendar), `design/tokens.css` + `design/bento.css` (UI v2: every main-window page, scoped to `.dash`), `progress-words.ts`, `study-words.ts`, `study.css` |
| **Quality Tooling** (`apps/desktop/scripts/`) | `test-autofill.ts`, `tests/`, `eval/`, `quality/`, `page-corpus/`, `page-scripts/build.mjs`, `package-check/`, `testbeds/` (Canvas & Moodle), `mock-portal-server.ts`, `simulate-student.ts`, `bench-models.ts`, `bench-prose.ts` |

---

## 3. Browser Transports & Compiled Page Scripts

- **Transport routing (`browser/transport.ts`):** All browser calls go through the 13-op transport seam (`engine: 'app'` → `transport-owned.ts` Electron windows on `persist:portal`; otherwise → `transport-applescript.ts` legacy Chrome / mock browser). New installs default to the app-owned browser.
- **Page scripts (`apps/desktop/page-scripts/src/`):** All in-page browser code is TypeScript compiled by `npm run build:page-scripts` (esbuild IIFE, ES2017, ASCII) into `browser/page-bundle.generated.ts` (checked in, verified by `npm run check:page-scripts`). Key areas: `entries/`, `field-extractor/`, `portal/`, `writer/`, `autosave/`, `course/`, `browser/`, `shared/` (`aria.ts`, `payment.ts`, `answer-post.ts`, `change-request.ts`, `chrome.ts`, `shown.ts`, `attributes.ts`). No new inline string scripts except one-line reads.

---

## 4. Execution Policy & Verification Buckets

- **Execution policy (`policy/execution-policy.ts`):** Single frozen boolean table for `Prepare Only`, `Review First`, `Step-by-Step`, and `Auto-Fill & Submit`. Enforced by `persist-gate.ts` and `action-gate.ts` (every click, type and submit asks the gate, the email sweep and course reading included; the page-touching helpers refuse without its ticket; field restore, which puts the student's own earlier text back, is the one exception), `autosave-guard.ts`, `save-watch.ts`, and the controller runners (`controller/`). Test builds always clamp submit modes to `Review First` unless the owner starts with `AUTOFILL_DEV_ALLOW_SUBMIT=1`.
- **Failure buckets (always separate harness vs. model):**
  - **A (`A-wrapper`):** Missing/clipped context, figure, or course material → fix extraction/grounding.
  - **B (`B-model`):** Clean context delivered, weak reasoning/prose → test on stronger model (`npm run bench:models`).
  - **C (`C-math-format`):** Right method, wrong arithmetic/rounding → enforce `calc-engine.ts`.
  - **D (`D-dom-submit`):** Right answer, lost during fill/render/format/submit → fix `dom-writer.ts` / renderers.

---

## 5. Controller Modularization & Guardrails

- `controller.ts` is the facade the rest of the app talks to. `AutoFillController` extends `ControllerCore`
  (the shared state and lifecycle) and owns four runners built with `new`. Each runner takes a narrow context
  instead of inheriting the controller: `controller/contexts.ts` lists, per runner, exactly which
  `ControllerCore` members it may use (`Pick<ControllerCore, …>`), so a member not listed does not
  type-check. The facade hands every runner the controller itself, so there is one set of state and
  nothing is copied; its public methods only forward to the runner that owns them. Two runners also
  take one narrow peer: sweep and mission read the course-due readers of bench-and-refine, and
  quick-fill calls the sweep. Three files are still over 2,000 lines; the next split goes inside a
  runner (its long methods), not back to inheritance.
  - `controller/helpers.ts` — pure utilities, error formatting, `StealthHudBridge`
  - `controller/core.ts` — shared state, lifecycle, app-browser auth, grounding/writing helpers, mission & course-map CRUD
  - `controller/contexts.ts` — the narrow context type of each runner
  - `controller/bench-and-refine.ts` — grounding bench capture/replay, deliverable & writing refinement
  - `controller/sweep-runner.ts` — portal discovery, class mapping, daily sweep
  - `controller/mission-runner.ts` — autonomous multi-step mission execution
  - `controller/quick-fill-runner.ts` — screen/DOM quick-fill & quick deliverables
- **UX Simplicity Gate:** 6 flat tabs (`Home · Courses · Calendar · My Voice · Stealth · Settings`) + always-on-top Status Bar (`layer=1001`); zero raw model names; one-line task clarity.
- **Sidecar boundary:** Stealth HUD (`tabs/StealthTab.tsx`, `StealthHudBridge`) is strictly isolated — see [docs/stealth.md](docs/stealth.md).
