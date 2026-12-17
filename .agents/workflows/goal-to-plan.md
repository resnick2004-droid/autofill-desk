# Workflow: Goal → Micro-Goals (`goal-to-plan`)

Use this playbook whenever the owner states a broad goal, starts a new milestone, or wants to figure out what to build next. **Do not write code until Step 4 is approved.**

## Steps

1. **Read current state:** Read `AGENTS.md` and `PLAN.md` first.
2. **Interview the owner (3–5 crisp questions max):**
   - Who is the target user and what is the single end-to-end action they complete?
   - Does this **Block v1 Launch** (Bucket 1) or belong in the **Parking Lot / Sidecar** (Bucket 2b)?
   - What is the **thinnest local proof** before touching deployment/cloud?
   - What is the **binary "done" check** (test command, eval score, or concrete user test)?
   - What is explicitly **out of scope** for this pass?
3. **Break into micro-goals:** Split the work into small, independent micro-goals where each:
   - Fits cleanly in **1 focused agent session**
   - Touches a clear, bounded set of modules
   - Ends with a **binary verification command** (`npm run check`, `npm run eval`, or a concrete live check)
4. **Update `PLAN.md`:** Present the proposed micro-goals and update `PLAN.md` once confirmed.
5. **Hand off to execution:** Run each micro-goal one at a time via `.agents/workflows/build-verify-review.md` (or parallel isolated workspaces if micro-goals touch disjoint files).

