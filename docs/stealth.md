# Stealth HUD — Isolated Sidecar Boundary

> **Classification:** Isolated Sidecar (Owner-Only). Not part of the AutoFill Desk core autopilot pipeline.

## Rules & Scope

1. **Owner-only extension:** The Stealth tab, its settings, and its shortcuts stay in the product, but coding agents do **not** extend, polish, or add features to Stealth unless explicitly instructed by the owner—and never add anything that conceals use in proctored/live exams, bypasses lockdown browsers, or defeats AI-content detection/monitoring (see [../AGENTS.md](../AGENTS.md) Hard Limits).
2. **Strict code isolation:**
   - UI lives in `apps/desktop/src/autofill/tabs/StealthTab.tsx`.
   - Main-process integration goes only through the narrow `StealthHudBridge` interface (defined in `apps/desktop/electron/services/autofill/controller/helpers.ts`, re-exported by `controller.ts`).
   - Stealth logic must **never** be mixed into `portal/`, `browser/`, `policy/`, or `eval/` modules.
3. **Working on Stealth:** Always use a fresh chat session following [.agents/workflows/sidecar-feature.md](../.agents/workflows/sidecar-feature.md) so core AutoFill context stays clean.
4. **Verification:** Any change touching Stealth must still keep `npm run check` green so core AutoFill is unaffected.

