# Workflow: Isolated Sidecar Feature (`sidecar-feature`)

Use this playbook whenever the owner wants to add or modify an optional/off-roadmap feature (e.g., Stealth HUD, an experimental tab, or a standalone utility) without polluting core AutoFill context or coupling into the main pipeline.

## Steps

1. **Start in a fresh session:** Never mix sidecar feature work into a core AutoFill bugfix/eval chat.
2. **Confirm Hard Limits:** Verify the feature does not cross `AGENTS.md` Hard Limits (no real-account submissions, no spend, no exam-concealment or detection-evasion functionality).
3. **Write a 10-line boundary spec in `docs/<feature>.md`:**
   - **Owns:** Dedicated folder/tab (e.g. `apps/desktop/src/autofill/tabs/<Feature>Tab.tsx`, `apps/desktop/electron/services/<feature>/`).
   - **Allowed bridge:** Narrow typed interface if main-process access is needed.
   - **Must NOT touch:** `portal/`, `browser/`, `policy/`, `eval/`, or core runner logic.
4. **Add at most ONE pointer line in `AGENTS.md`** (under Context Map) and list the feature under Bucket 2b (Parking Lot & Sidecars) in `PLAN.md`.
5. **Implement in isolation** with at least one unit test covering its behavior.
6. **Verify zero blast radius:** Run `npm run check` to prove core AutoFill is completely unaffected before committing.

