# Workflow: Build → Verify → Review (`build-verify-review`)

Standard execution loop for any micro-goal from `PLAN.md` or any root-cause fix from `.claude/workflows/eval-round.js`.

## Steps

1. **Scope & Plan (read-only first):**
   - Read `PLAN.md`, relevant files in `ARCHITECTURE.md`, and `docs/engineering-patterns.md` if touching portal/browser/grounding/OCR code.
   - State the micro-goal, files to change, and exact binary verification check.
2. **Implement cleanly:**
   - Keep modules focused; do not grow monoliths (`controller.ts`, `AutoFillApp.tsx`).
   - Add a synthetic regression test in `apps/desktop/scripts/tests/` for every bug fixed.
   - If you edit `packages/shared`, run `npm run build:shared`.
   - If you edit `apps/desktop/page-scripts/src`, run `npm run build:page-scripts`.
3. **Run the deterministic gate:**
   - Always run: `npm run check` (`check:page-scripts && test:autofill && typecheck && build:desktop`).
   - If touching `eval/` or AutoFill seams: also run `npm run eval -- --synthetic`.
   - If changing AutoFill product behavior: run full `npm run eval` and **keep the change only if context/delivery scores hold or rise with zero regressions**.
   - If touching packaging, `electron.vite.config.ts`, or OCR assets: run `npm run package:check`.
4. **Independent Review (`code-reviewer`):**
   - Review `git diff` against `AGENTS.md` (no per-site hacks, no secrets, no ungated clicks, no monolith bloat, tests included). Fix any blockers and re-run `npm run check`.
5. **Sync Docs (`doc-syncer`):**
   - Update `PLAN.md`, `docs/product/capabilities.md`, and (if a durable rule changed) `docs/decisions.md`.
6. **Commit locally** (push only when asked) and report: files changed, verification output, evidence level, remaining bucket/gaps, **whether any touched file needs refactoring**, and **whether to move to a fresh chat** (with a short handoff prompt).

