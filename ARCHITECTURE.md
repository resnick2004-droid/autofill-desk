# AutoFill Desk & Stealth HUD — Architecture Guide

> **Pre-Audit Revert Point:** `snapshot/pre-audit-2026-12-09` (commit `66ff8e5`).
> Roll back at any time with: `git checkout snapshot/pre-audit-2026-12-09`

---

## 1. Product Mission

A calm, stealth-capable academic desk assistant:
1. **Map & Collect:** One click maps active courses across any campus LMS / external platform and organizes upcoming tasks & alerts (filtering past/future terms and deduplicating announcements).
2. **Solve Accurately on Attempt #1:** Universal DOM extraction, visual figure reading, sandboxed exact math (`calcExpr`), W3C-compliant dirty-tracking, per-question & answer-wall submission, and safe multi-attempt correction.
3. **Prepare Non-Form Deliverables:** Never misfill Dropbox `"Comments"` boxes on file-upload projects; instead, read the rubric and generate ready-to-review `.pptx` slide decks, `.docx` drafts, and Stealth Teleprompter speaker scripts.
4. **Stealth HUD:** Lightweight always-on-top Status Bar & Stealth Teleprompter for exams and live presentations.

---

## 2. UX Simplicity Gate (Anti-Bloat Rules)

Every new feature or UI change must pass all 3 checks:
- **Zero surface sprawl:** Fits inside the 4-tab layout (`Workspace`, `Quick-Fill`, `Voice`, `Settings`) + floating Status Bar. Never add raw model names (keep `Turbo` / `Deep`) or unnecessary tabs/toggles.
- **Removes manual friction:** Eliminates real student steps rather than introducing new settings to babysit.
- **One-line clarity:** Every task's state (filled, submitted, deliverable ready, paused for rate limit, or needs review) is readable at a glance.

---

## 3. Core Engineering Guardrails

- **Universal / Software-Wide Only:** Zero hardcoded LMS/courseware templates (no Cengage/WebAssign/Lamaku-only selectors or special-casing). Every DOM, navigation, and deliverable fix must work generically across portals.
- **Zero Secret Leakage:** Never log, commit, or print API keys, `.env` values, or URL query session tokens (`UserPass`, etc.). Always redact URLs via `redactUrlForTrace()`.
- **Always launch Electron dev mode with:** `env -u ELECTRON_RUN_AS_NODE npm run dev`
- **Only the floating Status Bar stays always-on-top** (`layer=1001`); the main dashboard behaves like a normal movable desktop window.

---

## 4. Autonomous 3-Layer Verification Workflow

Before committing any change, run the automated verification gate (0 external API calls, 0 live homework touched):

```bash
npm run test:autofill && npm run typecheck && npm run build:desktop
```

- **Layer 1 (Unit):** `calc-engine.ts` exact precision & injection defense, JSON truncation repair, URL redaction, semantic announcement deduplication, LLM router provider failover.
- **Layer 2 (Mock Multi-Portal E2E):** Headless Electron runs production DOM scripts against [mock-portal-server.ts](apps/desktop/scripts/mock-portal-server.ts) (`npm run mock:portals` on `http://127.0.0.1:17930`) covering 4 archetypes from a clean `0%` reset (`POST /api/reset`) with a strict **Attempt-1-only Scorecard** (`GET /api/scorecard`):
  1. `/portal/quant-hw` — Multi-part STEM homework, strict dirty-tracker, embedded chart, Answer Wall Part B unlock, per-question POST submit.
  2. `/portal/single-page-quiz` — Timed 1-attempt quiz + header `"Grades"` decoy link guard.
  3. `/portal/step-wizard` — 3-page wizard navigation (`Next Question` → `Finish & Submit`).
  4. `/portal/project-dropbox` — Non-form presentation/paper file-upload portal + Dropbox `"Comments"` trap guard.
- **Layer 3 (Workspace Build & Typecheck):** `tsc --noEmit` across `@copilot/shared`, `@copilot/desktop`, `@copilot/api`, `@copilot/web` + `electron-vite build`.

### Product Design Testing vs. Output Quality Control (Bucket A / B / C / D)
Always separate **product/wrapper mechanics** (Buckets A, C, D — tested at \$0 locally!) from **LLM reasoning strength** (Bucket B — tuned via 1-line model routing):
- **Bucket A (`A-wrapper`):** Missing figure/table/context or clipped DOM payload → fix `dom-extractor.ts` / `figure-loader.ts`.
- **Bucket B (`B-model`):** Clean context + figure delivered & submitted properly, yet model reasoned wrong → replay same payload on stronger model in `llm-router.ts`.
- **Bucket C (`C-math-format`):** Right formula/logic, wrong mental math or rounding → enforce `calcExpr` in `calc-engine.ts`.
- **Bucket D (`D-dom-submit`):** Model returned right answer, but browser fill/dirty-tracker/submit dropped it → fix `dom-writer.ts` / `step-submit.ts`.

**Commands:**
- Zero-cost Bucket A Wrapper Audit (0 API calls): `npm run bench:models`
- Live Same-Payload Attempt-1 A/B Model Comparison: `BENCH_API_KEY="sk-or-v1-..." npm run bench:models -- --models openai/gpt-6.1-terra,google/gemini-4-neon,anthropic/claude-sonnet-5.5`

---

## 5. Before-Audit vs. After-Audit Structure

### Before Audit (`snapshot/pre-audit-2026-12-09`)
- **Total source lines:** `26,665` (`.ts`, `.tsx`, `.css`)
- **Top 5 monoliths (16,629 lines = 62% of repo):**
  - `apps/desktop/electron/services/autofill/controller.ts`: `5,120` lines
  - `apps/desktop/src/autofill/AutoFillApp.tsx`: `3,533` lines
  - `apps/desktop/electron/services/autofill/browser-dom.ts`: `2,767` lines
  - `apps/desktop/src/autofill/autofill.css`: `2,763` lines
  - `apps/desktop/electron/services/autofill/portal-autopilot.ts`: `2,446` lines

### After Audit (`snapshot/post-audit-2026-12-09` on `refactor/modular-architecture`)
| Before-Audit Monolith | Before | After | Extracted Modules |
| :--- | ---: | ---: | :--- |
| `browser-dom.ts` | 2,767 | **5** (barrel) | `browser/types.ts` (147), `browser/transport-applescript.ts` (711), `browser/dom-extractor.ts` (807), `browser/dom-writer.ts` (661), `browser/step-submit.ts` (482) |
| `portal-autopilot.ts` | 2,446 | **755** | `portal/types.ts` (50), `portal/page-scripts.ts` (499), `portal/mission-dedup.ts` (367), `portal/course-discovery.ts` (711), `portal/calendar-export.ts` (81), `portal/deliverable-engine.ts` (591) |
| `AutoFillApp.tsx` | 3,533 | **2,098** | `constants.ts` (296), `components/UiPrimitives.tsx` (80), `tabs/StealthTab.tsx` (194), `tabs/VoiceTab.tsx` (512), `tabs/SettingsTab.tsx` (773) |
| `public/campus-lab/` | 604 (17 files) | **0** (deleted) | Superseded by `scripts/mock-portal-server.ts` (983 lines, 4-archetype local sandbox) |
| New Core Capabilities | — | Added | `llm-router.ts` (242 — Gemini/OpenRouter/OpenAI/Claude + instant 429 failover), `storage/mission-store.ts` (51), `portal/deliverable-engine.ts` (591 — `.pptx`/`.docx`/Teleprompter script + Comments-trap guard) |

**Remaining Next-Pass Modularization Targets:** Extract `portal/mission-runner.ts` from `controller.ts` (currently 5,167 lines) and `tabs/WorkspaceTab.tsx` from `AutoFillApp.tsx` (currently 2,098 lines) in a fresh chat.

**Instant Rollback Commands:**
- Pre-audit exact state: `git checkout snapshot/pre-audit-2026-12-09`
- Post-audit verified state: `git checkout snapshot/post-audit-2026-12-09`
