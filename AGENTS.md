# AGENTS.md — AutoFill Desk

Root instructions for every AI coding agent (Antigravity/Gemini, Claude Code, Codex, …).
Keep this file under 150 lines—put detailed rules in linked docs under `docs/`.

## Product Vision

**AutoFill Desk** (`apps/desktop`, Electron + React + TypeScript, `electron-vite`) is a study platform
for university students with two products in one app:
- **Automate:** one click scans the student's portal(s), builds a dated checklist, grounds each task
  in that course's own materials, and completes homework, quizzes, tests and deliverables or prepares
  them (`.docx`/`.pptx`/`.pdf`/script). The student picks the completion mode per task
  (**Review first · Submit for me · Prepare only · Step by step**).
- **Study:** self-study built from the course's own material. Practice is written in the format of the
  student's own quizzes and tests, every answer is checked against its source, and outside resources
  are open sources labelled as outside.

The bar for both is the 30-minute copy-paste into a chatbot: faster, less manual work, and better,
more personal output. New tasks start on Review first unless the student sets their own default; the
app never picks auto-submit itself.

Other workspaces: `packages/shared` (IPC types — desktop imports its `dist/`), `apps/api`,
`apps/web`, `packages/db` (hosted product — **parked** until Stage 4 `G0` in [PLAN.md](PLAN.md)).

## Hard Limits (Non-Negotiable)

1. **Submit only on the student's own choice, per task.** No submission, post, quiz start, or
   save-on-click control runs unless the student picked Submit for me for that task and confirmed
   it; graded quizzes and tests follow the same rule. Agent and developer runs on the owner's real
   account use Review first / Prepare only (`AUTOFILL_DEV_ALLOW_SUBMIT=1` is owner-only). Never call
   `/student/reset`. Proctored exams are refused, never run.
2. **Never spend money.** No paid API keys, credits, plans, certificates, or paid services.
3. **Never leak secrets or private coursework.** Never commit/log `.env`, keys, or URL session tokens
   (use `redactUrlForTrace()`). Keep captured pages/student text out of git and quote ≤60 chars in reports.
4. **Out of scope:** Never build features meant to conceal use in proctored/live exams, bypass
   lockdown/proctoring, or defeat AI-detection/instructor monitoring. Decline those parts and continue.

## Core Principles & Engineering Rules

- **Beat the 30-minute copy-paste bar:** If it isn't faster and better than pasting into a chatbot, it isn't done ([docs/product/goals.md](docs/product/goals.md)).
- **Structure first, never per-site hacks:** Use ARIA roles, accessibility trees, course data connectors (D2L/Canvas/Moodle), and generic outline/browser fallback. Never hardcode site selectors or new English-only regexes.
- **Course-first reactive grounding:** Read a course once as a tree when worked on, cache it, send selected sources whole inside budget. Never pre-crawl every class.
- **Harness is the work, not cheap-model prose:** Measure **Context** (bucket A) and **Delivery** (bucket D) on the frozen offline eval set (`npm run eval`). Fix failures by shared root cause, never single-assignment patch loops. Never accept a failing eval case.
- **Zero setup & UX Simplicity Gate:** Fits the left side menu (`Today · Homework · Study · Courses · Calendar`, then Tools: `My Voice · Stealth · Settings`) + always-on-top Status Bar, and the screen rules in [docs/product/ux-rules.md](docs/product/ux-rules.md) (one main button per screen; the layout audit enforces them). Plain student words (never raw model names). Always show concrete live progress (course, task, step, page N of M, why it's slow).
- **Mode-aware safety floor:** Submit, save-on-click, autosave, and payment rules live in `policy/execution-policy.ts`. Payments are never clicked in any mode; page pop-ups are never auto-answered. Target (`authority-gate` in [PLAN.md](PLAN.md)): one gate on every click, type and submit path, with the student's mode enforced in the main process and on retries.
- **Humanization is the student's own voice and course specifics:** drafts are shaped by the student's own past writing and the course's material. Detector evasion is excluded by limit 4.
- **Study is tied to the course (target, `study-v2`):** every study item traces to a source in the course's own material. The app learns how a student studies from their results, not from a questionnaire.
- **Zero custom infra where free OSS exists:** Keep `pdf.js` and local `tesseract.js` WebAssembly OCR.

## How to Work

1. **Check [PLAN.md](PLAN.md) first.** Respect the Two-Bucket rule (**Blocks v1 Launch** vs. **Parking Lot**). Work outside active launch blockers requires an explicit owner request.
2. **Plan before editing:** For non-trivial changes, align on a short plan with a binary verification check first (see `.agents/workflows/goal-to-plan.md`).
3. **Work autonomously within Hard Limits:** Run tests, read logs, fix, re-run, and commit locally when green. Push only when asked. Keep `snapshot/pre-audit-2026-12-09` and `snapshot/post-audit-2026-12-09` tags intact. Stop and tell the owner instead of: rewriting or force-pushing history, deleting the private data folder, or working around a refused tool permission.
4. **Verify every change:** Run `npm run check` (`check:page-scripts && test:autofill && typecheck && build:desktop`). While iterating, `AUTOFILL_TEST_SUITES` runs only the named suites (the fixed sections and standalone files are skipped); the full `npm run check` still runs every suite. Run `npm run eval -- --synthetic` when touching `eval/` or its seams, and `npm run eval` on the whole set for AutoFill behavior changes. Add a synthetic regression test for every bug fixed.
5. **Report plainly:** State evidence level (**Live / Eval / Replay / Mock / Unit**), bucket (**A** context · **B** model · **C** math · **D** delivery), and update [PLAN.md](PLAN.md) / [docs/product/capabilities.md](docs/product/capabilities.md) / [docs/decisions.md](docs/decisions.md) when state or rules change.
6. **Proactive hygiene alerts (always speak up):**
   - **Fresh-chat alert:** At the end of a completed micro-goal, before switching to an unrelated domain/sidecar, or when a session gets long/noisy, explicitly recommend starting a fresh chat (or `/compact`) and give a 3-line handoff prompt.
   - **Refactor / architecture alert:** A new product file may not pass 800 lines and a file already past it may grow by at most 200 (`file-size-ratchet.test.ts`, part of `npm run check`). When that check stops you, or a file mixes unrelated concerns, or a pattern repeats 3+ times, extract a focused module first and tell the owner; never raise the recorded sizes to get the gate green.

## Commands (Repo Root)

```bash
npm run check                # GATE: check:page-scripts + test:autofill + typecheck + build:desktop
AUTOFILL_TEST_SUITES="scorecard,autosave guard" npm run test:autofill  # iterate: run only named suites (title substrings; unset = all)
npm run dev                  # launch desktop app (if ELECTRON_RUN_AS_NODE is set: env -u ELECTRON_RUN_AS_NODE npm run dev)
npm run build:shared         # REQUIRED after editing packages/shared
npm run build:page-scripts   # REQUIRED after editing apps/desktop/page-scripts/src (commit generated file)
npm run eval                 # offline harness measure (flags after --: --synthetic, --messy, --case <id>)
npm run package:check        # verify bundled app starts and runs OCR with no node_modules
npm run sim:student          # simulated-student E2E on local mock portals (npm run mock:portals)
npm run audit:layout         # every page + first-run setup drawn headless; fails 2+ main buttons, rows with 4+ controls, low contrast at 720–1200 px, Light/Dark/System, measured
npm run testbed:canvas       # verify Canvas connector on local Canvas testbed (GET only)
npm run testbed:moodle       # verify Moodle connector on local Moodle testbed (GET only)
```

## Critical Gotchas

- **Single-instance lock & main-process reload:** A tray instance blocks new launches (`ps` for `Electron`). Restart `npm run dev` after editing `apps/desktop/electron/`.
- **Page scripts:** All non-trivial in-page JS lives in `apps/desktop/page-scripts/src/` (TypeScript → `browser/page-bundle.generated.ts`, never edited by hand).
- **Packaged app has no `node_modules`:** Any new main-process runtime dep or OCR asset change must pass `npm run package:check`.
- **OCR cache versioning:** Bump `SAVED_RESULT_VERSION` in `portal/documents/text-recognition.ts` whenever page-picture or OCR settings change.
- **Capture identity:** Saved eval clicks key on compiled script name + args (`actIdentity`), so only full `npm run eval` detects capture drift.

## Context Map (Load On Demand)

| Read when you need… | File |
|---|---|
| Current stage, launch blockers, parking lot | [PLAN.md](PLAN.md) |
| Module map by pipeline stage & transports | [ARCHITECTURE.md](ARCHITECTURE.md) |
| Full universal patterns catalog & detailed gotchas | [docs/engineering-patterns.md](docs/engineering-patterns.md) |
| Product bar, finite task types & standing owner rules | [docs/product/goals.md](docs/product/goals.md) |
| Capability evidence matrix | [docs/product/capabilities.md](docs/product/capabilities.md) |
| Eval harness, scorecards, fix protocol & results | [docs/quality/process.md](docs/quality/process.md) · [docs/quality/benchmark.md](docs/quality/benchmark.md) |
| Live portal testing & local Canvas/Moodle testbeds | [docs/live-testing.md](docs/live-testing.md) |
| Stealth HUD (isolated sidecar, owner-only) | [docs/stealth.md](docs/stealth.md) |
| Active decision log (history in `docs/archive/`) | [docs/decisions.md](docs/decisions.md) |
| Reusable playbooks (`goal-to-plan`, `sidecar-feature`, `build-verify-review`) | `.agents/workflows/` |
| Specialist agents & eval diagnosis graph | `.claude/agents/` · `.claude/workflows/eval-round.js` |
