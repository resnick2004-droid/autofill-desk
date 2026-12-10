@AGENTS.md

## Claude Code specifics

- Run-and-verify workflow for real portal tests: see [docs/live-testing.md](docs/live-testing.md).
- Long-running waits (app launch, a mission run) go in background shells; tail the app log with a
  filtered Monitor instead of polling.
