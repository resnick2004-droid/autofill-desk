# apps/api — parked

**Status (2026-12-12): parked.** Nothing in AutoFill Desk uses this service. It is kept so the
hosted product can pick it up later; it is not developed, tested or deployed now (roadmap A7).

## What it is

A small Hono server from the earlier hosted-product plan: an analyze route that streams a model
answer (`src/routes/analyze.ts`), a billing route (`src/routes/billing.ts`), sign-in and rate-limit
middleware. About 430 lines.

## How it relates to the desktop app

- The desktop app calls it in one place only: the earlier screen-capture analysis in
  `apps/desktop/electron/main.ts`, and only when the app is started with `HUD_MODE=cloud`
  (`services/ai/cloud-proxy.ts`). The default is `local`.
- No AutoFill flow (sweep, checklist, run, course reading, delivery) goes through that provider:
  every AutoFill model call goes through `services/autofill/llm-router.ts`.
- `apps/web` and `packages/db` belong to the same hosted-product plan and are in the same state.

## What "parked" means here

- It stays in the workspace and in `npm run typecheck`, so it keeps compiling against
  `@copilot/shared`. That is the only upkeep it gets.
- No feature work, no tests, no deploys. A change here needs an owner request (AGENTS.md "Goals,
  roadmap and how work is chosen").
- The billing route is not connected to anything. Agents never configure or call a payment
  service (AGENTS.md hard limit 2).

## Picking it up again

Before any use: review the sign-in and rate-limit middleware, decide whether the hosted product
still wants a proxy for model calls, and replace the analyze route's direct model call with the
router's rules (key rotation, pause and resume on rate limits).
