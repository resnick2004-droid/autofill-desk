# Decisions Log (Active)

> Architectural and product decisions, newest first.
> Full pre-cleanup history (Dec 2026 audit, R0–R2, transport spike, Canvas/Moodle testbeds, page-scripts, OCR) is archived at [archive/decisions-2026-12-pre-cleanup.md](archive/decisions-2026-12-pre-cleanup.md).

## 2026-12-17 — Review of the structure cleanup (fixes)
- **Every test file runs in the gate:** 17 standalone test scripts (the click-gate audit `walk-safety.test.ts` among them) were in no npm script. `scripts/tests/run-standalone.mjs` now runs every `*.test.ts` that `suites.ts` does not import, at the end of `npm run test:autofill`.
- **Pre-commit key scan:** it missed a key in a large commit (`grep -q` ending a pipeline under `pipefail`). Fixed, with `pre-commit-hook.test.ts` running the real hook in a throwaway repo.
- **Owner rules the AGENTS.md trim dropped** are back in [product/goals.md](product/goals.md) §5 (references pulled not supplied, rate limits pause, real portals are the proof, instructor AI statements, course facts found not asked, what the eval set must hold) and the unrestorable-action stops are back in `AGENTS.md` How to Work 3.
- **`B6` moved ahead of `S2`** in [../PLAN.md](../PLAN.md): the two failing cases are fixed before more Study work, since `S4` is judged on "zero eval regression". Full eval after the controller split: context 28/30, delivery 30/30, unchanged.
- **File-size rule made mechanical:** the "~800 lines" alert fired on 39 existing files, so it is now `file-size-ratchet.test.ts` (no new product file past 800 lines; a recorded oversized file grows by at most 200).
- **CI cost guards:** one run per branch (push and pull-request events no longer both run), 30-minute cap. Git hooks install themselves on `npm install` (`prepare`).
- **Stale worktrees:** the three `wt/*` folders from 2026-12-10 were removed after checking all their exports exist on this branch; the branches are kept.
- **Controller split described as it is:** one class across six files joined by inheritance, not six independent modules ([../ARCHITECTURE.md](../ARCHITECTURE.md) §5).

## 2026-12-17 — v1 Rescope: Automate + Adaptive Study Engine & Shared Course Brain
- **Product scope:** Added Stage 2B (`S1–S5` in [../PLAN.md](../PLAN.md)) to build a local Adaptive Study Engine + shared Course Brain before Stage 4 packaging/Windows/proxy work, since local automation mechanics are proven.
- **Shared Course Brain flywheel:** Course units are distilled once into structured, source-cited JSON (`concepts`, `formulas`, `definitions`, `keyArguments`, `examTopics`, `studentNotes`) with deterministic local BM25/keyword retrieval—powering adaptive study guides/timelines and feeding cleaner, bounded context back into Automate with zero vector-DB infrastructure.
- **Clean 4-tab UX (`Automate · Study · Stealth · Settings`):** Top-level navigation maps to daily student jobs (`Automate` = one-button homework autopilot, `Study` = adaptive exam plans/sessions/guides, `Stealth` = isolated sidecar, `Settings` absorbs `My Voice` under Writing & Voice). Max 2 levels deep.

## 2026-12-17 — Repo Structure Cleanup & Launch-First Discipline
- **Lean root instructions:** Trimmed `AGENTS.md` from 516 lines (44 KB, truncating in system prompts) to <140 lines acting as a table of contents + non-negotiable guardrails. Moved the full universal generalization catalog and gotchas to [engineering-patterns.md](engineering-patterns.md) (loaded on demand).
- **Single source of truth (`PLAN.md`):** Consolidated overlapping status docs (`handoff.md`, `roadmap.md`, `polish-plan.md`, archived in `docs/archive/`) into root [../PLAN.md](../PLAN.md) with a strict Two-Bucket rule (**Blocks v1 Launch** vs. **Parking Lot**) and a v1 Feature Freeze until `D-1` (launch-model quality proof) and `C11` (cold friend test) are complete.
- **Sidecar isolation:** Documented Stealth HUD in [stealth.md](stealth.md) to keep off-roadmap features cleanly separated from core AutoFill context.
- **Mechanical guardrails & portable workflows:** Added `npm run check`, GitHub Actions CI (`.github/workflows/ci.yml`), optional pre-commit hook (`.githooks/pre-commit`), portable workflow playbooks (`.agents/workflows/`), and specialist `code-reviewer` + `doc-syncer` agent definitions.
- **Workspace hygiene & monolith split:** Pruned 30 stale Dec 11–13 `.claude/worktrees/agent-*` directories (all already merged) and extracted focused modules out of the 10,522-line `controller.ts` monolith.
