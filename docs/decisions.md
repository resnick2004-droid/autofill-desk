# Decisions Log (Active)

> Architectural and product decisions, newest first.
> Full pre-cleanup history (Dec 2026 audit, R0–R2, transport spike, Canvas/Moodle testbeds, page-scripts, OCR) is archived at [archive/decisions-2026-12-pre-cleanup.md](archive/decisions-2026-12-pre-cleanup.md).

## 2026-12-17 — Repo Structure Cleanup & Launch-First Discipline
- **Lean root instructions:** Trimmed `AGENTS.md` from 516 lines (44 KB, truncating in system prompts) to <140 lines acting as a table of contents + non-negotiable guardrails. Moved the full universal generalization catalog and gotchas to [engineering-patterns.md](engineering-patterns.md) (loaded on demand).
- **Single source of truth (`PLAN.md`):** Consolidated overlapping status docs (`handoff.md`, `roadmap.md`, `polish-plan.md`, archived in `docs/archive/`) into root [../PLAN.md](../PLAN.md) with a strict Two-Bucket rule (**Blocks v1 Launch** vs. **Parking Lot**) and a v1 Feature Freeze until `D-1` (launch-model quality proof) and `C11` (cold friend test) are complete.
- **Sidecar isolation:** Documented Stealth HUD in [stealth.md](stealth.md) to keep off-roadmap features cleanly separated from core AutoFill context.
- **Mechanical guardrails & portable workflows:** Added `npm run check`, GitHub Actions CI (`.github/workflows/ci.yml`), optional pre-commit hook (`.githooks/pre-commit`), portable workflow playbooks (`.agents/workflows/`), and specialist `code-reviewer` + `doc-syncer` agent definitions.
- **Workspace hygiene & monolith split:** Pruned 30 stale Dec 11–13 `.claude/worktrees/agent-*` directories (all already merged) and extracted focused modules out of the 10,522-line `controller.ts` monolith.
