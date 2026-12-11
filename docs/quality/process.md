# Quality process — measure the outcome on the whole set, fix by failure type, confirm live

Goals: [../product/goals.md](../product/goals.md). Live-run mechanics: [../live-testing.md](../live-testing.md).

## 0. The outcome loop (owner decision 2026-12-11 — this governs everything below)

The stage scorecard and replay ladder below stopped "run again and hope" but still let work proceed
one assignment at a time: re-run, patch, re-run. That is no longer allowed. The loop is:

1. **One frozen eval set** — 20–30 real assignments, 2–3 courses, every task type, saved offline with
   an expected sheet each: task type, sources the model must receive, requirement list, answer
   targets (roadmap R1; extends the case files in section 3).
2. **Two harness scores, independent of the model's writing** (owner, 2026-12-11: the cheap model's
   output quality is not the work; the harness is):
   - **Context** — did the package sent to the model hold what the task needs (its instructions and
     rubric, the course material it names or depends on, the full requirement list) and little else?
   - **Delivery** — with a fixed stand-in answer in place of the model, did every part land in the
     right field or file, intact, with nothing submitted or saved?
   Buckets A and D are the work; B is recorded and left alone. To tell A from B, send the same
   package to a strong model (`npm run bench:models`). Stage scorecards explain a failure; they are
   not the measure. Blind grading against the copy-paste baseline returns when the launch model is
   chosen.
3. **Fix by failure type** — read every failing case, name the failure types from what you read (not
   from a prepared checklist), count them, fix the most common one.
4. **Rerun the whole set.** A change is kept only if a score rises on the whole set. Never judge a
   change by one assignment or one course.
5. **Live runs confirm a milestone**; they are not used to find the next bug.

Sections 2–6 remain as the tools for diagnosing a loss and guarding against regressions.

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
   zero portal contact. A fix must pass here on the real page that exposed it. Grounding is replayed
   for **every assignment of a captured course at once** (course grounding benchmark,
   docs/live-testing.md §6): a grounding change is judged on the whole course, not one run.
3. **Eval set** — the outcome loop in section 0: the change must raise a harness score on the whole set.
4. **Live confirm** — one Review First run per milestone, with the expected scorecard written down
   *before* the run. A surprise means a missing case in the eval set: add one.

## 5. Fix protocol

1. Name the failing scorecard line and bucket.
2. Name the universal pattern (AGENTS.md "Generalization rule"); never fix one site's markup.
3. Add a synthetic regression case → fails before, passes after.
4. Pass replay on the real page.
5. Rerun the eval set (section 0); keep the fix only if neither harness score falls and the failure
   type's count drops.
6. Confirm live once per milestone; update [capabilities.md](../product/capabilities.md) and, if a
   rule changed, [decisions.md](../decisions.md).

A fix that "worked after a few more runs" is not a fix.

## 6. Reporting

Every report to the owner states: scorecard by stage, evidence level (Live / Replay / Mock / Unit),
bucket of each remaining problem, and what was *not* verified.
