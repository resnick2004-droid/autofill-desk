@AGENTS.md

## Claude Code Specifics

- Live portal & local testbed mechanics: [docs/live-testing.md](docs/live-testing.md).
- Long-running waits (app launch, mission runs) go in background shells; tail logs rather than polling.
- Specialist subagents live in `.claude/agents/` (`context-auditor`, `loss-analyst`, `eval-grader`, `code-reviewer`, `doc-syncer`).
- Eval diagnosis graph: `.claude/workflows/eval-round.js`. Reusable playbooks: `.agents/workflows/`.
- Live portal work is never delegated to subagents.
