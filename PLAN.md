# PLAN.md — Single Source of Truth

> **Status (2026-12-17):** Rescoped v1 around two connected student workflows in 4 clean tabs (**`Automate · Study · Stealth · Settings`**):
> 1. **Automate** — locally proven one-button homework & deliverable autopilot.
> 2. **Study** — adaptive exam timelines, interactive study sessions, cheat sheets, and a shared **Course Brain** flywheel feeding cleaner context back into Automate.
>
> Older planning logs archived under `docs/archive/` (`handoff-2026-12-11.md`, `roadmap-2026-12-13.md`, `polish-plan-2026-12-13.md`).

## Two-Bucket Rule

Every task must belong to one bucket before work starts:
1. **Blocks v1 Launch** — work here in order (`S1–S5`, `B6`, `D-1`, `C11`, `D-2`, `G0–G4`).
2. **Parking Lot / Isolated Sidecar** — do **not** touch unless the owner explicitly asks.

---

## Stage Progress Overview

| Stage | Goal | Status |
|---|---|---|
| **Stage 1 — Local Core (Automate)** | Desktop autopilot works end-to-end on D2L + mocks | Done |
| **Stage 2 — Hardening & Evals (Automate)** | Course-first grounding, OCR, compiled page scripts, app browser, offline evals | Nearly done (1 open item: `B6`) |
| **Stage 2B — Adaptive Study Engine & Course Brain** | Shared local knowledge index, exam timelines, adaptive learner profile, study sessions/cheat sheets, clean 4-tab UX | **Active** (`S1–S5`) |
| **Stage 3 — Launch Proof** | Prove copy-paste bar on launch model + cold friend test across Automate & Study | Next (`D-1`, `C11`, `D-2`) |
| **Stage 4 — Distribution & Ops** | Zero-setup hosted proxy, Windows build, signed installers, auto-update | After Stage 3 (`G0–G4`) |

---

## Bucket 1 — Blocks v1 Launch (Ordered Micro-Goals)

### Phase A — Adaptive Study Engine & Course Brain (`S1–S5`, local)

| ID | Micro-Goal | Binary "Done" Check | Status |
|---|---|---|---|
| **S1** | **Shared Course Brain (`portal/study/course-knowledge-store.ts`)** — Distill cached course units into structured, source-cited knowledge (`concepts`, `formulas`, `definitions`, `keyArguments`, `examTopics`, `studentNotes`) + deterministic local BM25/keyword retrieval. | Unit tests prove structured extraction, source citation fidelity, BM25 ranking, persistence, and student-note overrides; `npm run check` green. | **Done** |
| **S2** | **Exam Detector & Auto-Rebalancing Timeline (`portal/study/study-planner.ts`)** — Detect upcoming exams/quizzes from sweep + syllabi (+ manual add), schedule backward day-by-day study blocks, auto-rebalance missed days. | Unit tests prove exam detection, syllabus weight prioritization, backward scheduling, and missed-day rebalancing. | **Next** |
| **S3** | **Adaptive Learner Profile & Mastery Tracker (`portal/study/learner-profile.ts`)** — Course subject DNA detection (quant vs. seminar vs. memorization), spaced-repetition mastery (`unseen / shaky / solid`), and 1-click in-flow adaptation (*Simpler / Example / Quiz me / session length*). | Unit tests prove mastery decay, spaced-repetition prioritization, and format adaptation per course type. | Pending |
| **S4** | **Study Sessions, Cheat Sheet Export & Automation Flywheel (`portal/study/study-engine.ts`)** — Generate adaptive study blocks + 1-page weak-spot `.pdf`/`.docx` cheat sheets, and wire Course Brain + student notes into Automate grounding (completing the flywheel). | Synthetic eval + unit tests prove source-cited sessions, valid `.pdf` cheat-sheet round-trip, and Automate grounding using Course Brain with zero eval regression. | Pending |
| **S5** | **Clean 4-Tab UX (`Automate · Study · Stealth · Settings`)** — Build 2-level `Study` tab (Exam countdowns → Plan / Session / Guide & Cheat Sheet), rename Today → `Automate` with subtle study prompt, fold `My Voice` into `Settings → Writing & Voice`. | `npm run check` + headless Chromium layout audit (720–1200 px, light & dark) + local walkthrough. | Pending |

### Phase B — Close Automation Eval Gap & Launch Proof

| ID | Micro-Goal | Binary "Done" Check | Owner Action Needed? |
|---|---|---|---|
| **B6** | Fix the 2 remaining context-failing eval cases on the generic outline fallback (unknown entry kinds, address mismatch, named page lookup, stop-on-abort). | `npm run eval` passes **100%** on context & delivery with zero fallback regressions. | No |
| **D-1** | **Quality proof:** Run ~10 real assignments on the launch-quality writer model; blind-grade against a student copy-pasting into a chatbot for 30 min. | Results table recorded in [docs/quality/benchmark.md](docs/quality/benchmark.md); clear go/fix verdict per task type. | **Yes** — owner enables paid writer model |
| **C11** | **Cold friend test:** 2–3 friends install AutoFill Desk and complete 5 Automate + Study tasks unaided. | Every friction point logged and fixed; fresh install works with zero guidance. | **Yes** — owner runs test with friends |
| **D-2** | **Submit-mode live check:** Exercise `Auto-Fill & Submit` once on a real assignment. | Single named item submits cleanly end-to-end; nothing unintended touched. | **Yes** — owner names exact item or practice course |

### Phase C — Stage 4 Distribution & Ops

| ID | Micro-Goal | Binary "Done" Check | Owner Action Needed? |
|---|---|---|---|
| **G0** | **Zero-setup AI proxy:** Un-park minimal `apps/api` (auth + rate-limited LLM router proxy) so students never paste API keys or hit 20/day free-tier caps. | Fresh desktop install runs Automate + Study tasks through hosted proxy with zero local API key. | **Yes** — owner approves hosting / API budget |
| **G1** | **Windows build:** Run app-owned browser transport + OCR + packaging cleanly on Windows (retire AppleScript once parity holds). | Packaged Windows installer runs `--self-check` and completes mock E2E cleanly. | No (CI / test machine) |
| **G2** | **Signed installers:** Code-sign & notarize macOS DMG/ZIP and sign Windows NSIS installer. | Installers open on clean Mac & Windows without OS malware warnings. | **Yes** — owner certificates |
| **G3** | **Updates & safe diagnostics:** Auto-updater, plain privacy note, and secret-redacted "Send problem report" button. | Tested update check + problem report verified free of tokens/coursework. | No |
| **G4** | **Clean-machine ship check:** Stranger installs signed build and runs end-to-end. | Passes without developer intervention. | **Yes** |

---

## Bucket 2 — Live Verification Backlog (Verify Already-Built Features)

- Real-school Canvas & Moodle live checks (currently verified on local Docker testbeds only).
- School Email Scanner (`instructor-contacts.ts`, `email-sweep.ts`) on a real student inbox (read-only).
- Direct `.pdf` export (`pdf-exporter.ts`) on a real paper assignment.
- Cengage / LTI self-healing sweep on a real embedded external tool.
- In-app Academic Calendar & macOS Deadline Reminders across a full semester schedule.

---

## Bucket 3 — Parking Lot & Sidecars (Frozen Until v1 Ships)

Do **not** invest tokens here unless explicitly requested by the owner:
- **Blackboard connector (`F1`)** — wait until v1 ships on D2L / Canvas / Moodle (requires owner test account).
- **Additional automation task types** — spreadsheets (`.xlsx`), coding assignments.
- **Extra visual/prose polish** — no new slide themes, chart engines, or prose analyzers until `D-1` says output quality needs them.
- **Hosted web storefront (`apps/web`, `packages/db`)** — stays parked until `G0` is live.
- **Stealth HUD** — isolated sidecar owned solely by the product owner (see [docs/stealth.md](docs/stealth.md)).
