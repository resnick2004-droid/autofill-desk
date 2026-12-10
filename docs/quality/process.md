# Quality process — measure by stage, fix by pattern, confirm live

Replaces "run it again and hope". Goals: [../product/goals.md](../product/goals.md).
Live-run mechanics: [../live-testing.md](../live-testing.md).

## 1. Why

On 2026-12-10, five live runs found five bugs one at a time (checkboxes treated as a form → cached
syllabus skipped the lookup → a "Due Dec 12" link counted as success → linked instructions doc not
followed → mission statement dropped from a slide). Each stage failed silently and hid the next.
Live runs are slow, spend the free AI quota and need the owner's screen. So: measure every stage,
replay real pages offline, and use live runs only to confirm.

## 2. The scorecard (one line per stage)

| Stage | Question | Evidence source |
|---|---|---|
| Find | Right assignments, due dates, no duplicates? | sweep result vs. case expectations |
| Classify | Right task type (goals.md §3)? Nothing persistent touched? | page-intent result, action log |
| Ground | Did it read the documents this task depends on? | grounding log / course cache vs. case's required sources |
| Write | Every requirement covered? No invented sources? Consistent facts/names? | spec coverage (M2), reference check |
| Render | Everything the model wrote reached the file? | `.integrity.json` |
| Status | Does the status the student sees match what happened? | mission item status/note |

A run's verdict is the scorecard, not a look at the final file. Failures are labelled with the
stage and the bucket (A context · B model · C math · D output — AGENTS.md).

## 3. Case files (real tasks as permanent tests)

A case = one real task, captured once:
- saved pages (`capture.mjs` → private corpus in app data, **never committed**)
- expected answers the owner confirmed: task type, documents that must be found, requirement list,
  what the student must do themselves

Cases live in app data with the corpus; the repo holds only the format, the runner and synthetic
cases. (Format and runner: roadmap M1.)

## 4. The testing ladder (cheapest first)

1. **Unit / synthetic** — `npm run test:autofill`. Every bug gets a synthetic regression case of
   its *pattern*. Required before anything else.
2. **Replay** — real pages offline (`npm run corpus:replay`; case replay in M1). Zero API calls,
   zero portal contact. A fix must pass here on the real page that exposed it.
3. **Live confirm** — one Review First run, with the expected scorecard written down *before* the
   run. A surprise means a missing replay check: add one.

## 5. Fix protocol

1. Name the failing scorecard line and bucket.
2. Name the universal pattern (AGENTS.md "Generalization rule"); never fix one site's markup.
3. Add a synthetic regression case → fails before, passes after.
4. Pass replay on the real page.
5. Confirm live once; update [capabilities.md](../product/capabilities.md) and, if a rule changed,
   [decisions.md](../decisions.md).

A fix that "worked after a few more runs" is not a fix.

## 6. Reporting

Every report to the owner states: scorecard by stage, evidence level (Live / Replay / Mock / Unit),
bucket of each remaining problem, and what was *not* verified.
