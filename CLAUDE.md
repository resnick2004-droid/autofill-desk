@AGENTS.md

## Claude Code specifics

- Run-and-verify workflow for real portal tests: see [docs/live-testing.md](docs/live-testing.md).
- Long-running waits (app launch, a mission run) go in background shells; tail the app log with a
  filtered Monitor instead of polling.
- Orchestration (who does what, which subagents, the eval round): [docs/handoff.md](docs/handoff.md) §8.
  The measure is the harness (context and delivery scores), not the cheap model's writing; live portal
  work is never delegated.
