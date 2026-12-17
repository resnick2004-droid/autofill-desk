# PLAN.md — Single Source of Truth

> **Status (2026-12-17):** **Feature Freeze on v1 Core.** Core desktop engine + offline eval harness are mature. Focus is strictly on proving launch quality and shipping v1 to real students.
> Older planning logs archived under `docs/archive/` (`handoff-2026-12-11.md`, `roadmap-2026-12-13.md`, `polish-plan-2026-12-13.md`).

## Two-Bucket Rule

Every task must belong to one bucket before work starts:
1. **Blocks v1 Launch** — work here in order.
2. **Parking Lot / Isolated Sidecar** — do **not** touch unless the owner explicitly asks.

---

## Stage Progress Overview

| Stage | Goal | Status |
|---|---|---|
| **Stage 1 — Local Core** | Desktop autopilot works end-to-end on D2L + mocks | Done |
| **Stage 2 — Hardening & Evals** | Course-first grounding, OCR, compiled page scripts, app browser, offline evals | Nearly done (1 open item: `B6`) |
| **Stage 3 — Proof & UX** | Prove copy-paste bar on launch model + cold install by real students | **Active** (`D-1`, `C11`, `D-2`) |
| **Stage 4 — Distribution & Ops** | Zero-setup hosted proxy, Windows build, signed installers, auto-update | Next (`G0–G4`) |

---

## Bucket 1 — Blocks v1 Launch (Ordered Micro-Goals)

| ID | Micro-Goal | Binary "Done" Check | Owner Action Needed? |
|---|---|---|---|
| **B6** | Fix the 2 remaining context-failing eval cases on the generic outline fallback (unknown entry kinds, address mismatch, named page lookup, stop-on-abort). | `npm run eval` passes **100%** on context & delivery with zero fallback regressions. | No |
| **D-1** | **Quality proof:** Run ~10 real assignments on the launch-quality writer model; blind-grade against a student copy-pasting into a chatbot for 30 min. | Results table recorded in [docs/quality/benchmark.md](docs/quality/benchmark.md); clear go/fix verdict per task type. | **Yes** — owner switches on paid writer model |
| **C11** | **Cold friend test:** 2–3 friends install AutoFill Desk and complete 5 set tasks unaided. | Every friction point logged and fixed; fresh install reaches checklist & completes a task with zero guidance. | **Yes** — owner runs test with friends |
| **D-2** | **Submit-mode live check:** Exercise `Auto-Fill & Submit` once on a real assignment. | Single named item submits cleanly end-to-end; nothing unintended touched. | **Yes** — owner names exact item or practice course |
| **G0** | **Zero-setup AI proxy:** Un-park minimal `apps/api` (auth + rate-limited LLM router proxy) so students never paste API keys or hit 20/day free-tier caps. | Fresh desktop install runs a full task through hosted proxy with zero local API key. | **Yes** — owner approves hosting / API budget |
| **G1** | **Windows build:** Run app-owned browser transport + OCR + packaging cleanly on Windows (retire AppleScript once parity holds). | Packaged Windows installer runs `--self-check` and completes mock E2E cleanly. | No (CI / test machine) |
| **G2** | **Signed installers:** Code-sign & notarize macOS DMG/ZIP and sign Windows NSIS installer. | Installers open on clean Mac & Windows without OS malware warnings. | **Yes** — owner certificates |
| **G3** | **Updates & safe diagnostics:** Auto-updater, plain privacy note, and secret-redacted "Send problem report" button. | Tested update check + problem report verified free of tokens/coursework. | No |
| **G4** | **Clean-machine ship check:** Stranger installs signed build and runs end-to-end. | Passes without developer intervention. | **Yes** |

---

## Bucket 2 — Live Verification Backlog (Verify Already-Built Features)

These features have unit/mock/testbed coverage and need live confirmation before relying on them for v1 claims:
- Real-school Canvas & Moodle live checks (currently verified on local Docker testbeds only).
- School Email Scanner (`instructor-contacts.ts`, `email-sweep.ts`) on a real student inbox (read-only).
- Direct `.pdf` export (`pdf-exporter.ts`) on a real paper assignment.
- Cengage / LTI self-healing sweep on a real embedded external tool.
- In-app Academic Calendar & macOS Deadline Reminders across a full semester schedule.

---

## Bucket 3 — Parking Lot & Sidecars (Frozen Until v1 Ships)

Do **not** invest tokens here unless explicitly requested by the owner:
- **Blackboard connector (`F1`)** — wait until v1 ships on D2L / Canvas / Moodle (requires owner test account).
- **Additional task types** — spreadsheets (`.xlsx`), coding assignments, video/reading summary notes.
- **Extra visual/prose polish** — no new slide themes, chart engines, or prose analyzers until `D-1` says output quality needs them.
- **Hosted web storefront (`apps/web`, `packages/db`)** — stays parked until `G0` is live.
- **Stealth HUD** — isolated sidecar owned solely by the product owner (see [docs/stealth.md](docs/stealth.md)).

