# Roadmap — milestones with exit criteria

Ordered by what most reduces risk to [the goals](product/goals.md). A milestone is done only when its
exit criteria are met and [capabilities.md](product/capabilities.md) is updated. Work outside these
milestones needs a failing scorecard line or an owner request.

**Current work is R0 → R3** (workflow reset, owner decision 2026-12-11; background in
[handoff.md](handoff.md)). M1–M3 below are done or absorbed; M4–M6 wait until R1 gives a number to
prioritise them with.

## R0 — Confirm course-as-data on the owner's portal

One read-only request from the signed-in tab: the portal's API version list, then the course's table
of contents (`/d2l/api/le/{version}/{orgUnitId}/content/toc`). Report counts only.

**Exit:** recorded in decisions.md: works (R2 starts with a D2L connector) or refused (R2 starts with
"read the course once through the existing navigation").

**Done 2026-12-11: works.** The signed-in tab's session cookie returns the whole ECON 320 tree as
JSON (20 modules, 58 topics). R2 starts with a D2L connector. Details in
[decisions.md](decisions.md), entry 2026-12-11.

## R1 — Eval set, one command, today's two harness scores

Build the measure before changing the product. The measure is the harness, not the cheap model's
writing (quality/process.md §0).
- 20–30 real assignments from 2–3 courses across task types (discussion, deliverable, homework),
  each saved offline with an expected sheet: task type, sources the model must receive, requirement
  list, answer targets. Private data stays in app data.
- One command computes, offline and by rule: the **context score** (expected sources and
  requirements present in the package sent to the model; noise share) and the **delivery score**
  (a fixed stand-in answer lands in the right fields/files intact; nothing submitted or saved).

**Exit:** both scores per task type and per-failure-type counts for today's app in `docs/quality/benchmark.md`; the
command documented in AGENTS.md "Commands"; the eval round saved as a workflow
(`.claude/workflows/eval-round.js`, [handoff.md](handoff.md) §8).

## R2 — Course material as data

One `CourseSource` interface (list the course tree, read one item). Behind it: a read-only connector
per major portal (D2L first if R0 passed), and the existing browser navigation as the fallback for
every other site. The first time the app works on a course it reads the course once and saves it;
each assignment is then one model call that picks what applies.

**Exit:** the context score is higher than with the current lookup, on the whole set, and the
delivery score has not fallen; the ranker, navigator and judge are fallback-only or removed;
capabilities.md updated.

## R3 — Error-analysis loop

Read every failing case in the eval set, group into fewer than about 10 failure types (buckets A and
D only), count, fix the most common, rerun the whole set. Keep a change only if a score rises.

**Exit:** context and delivery scores per task type at an agreed bar (owner sets it after R1), backed
by the eval set, not by single runs.

## M1 — Scorecard & case files (stop "run again and hope")

Build the measurement before more features ([quality process](quality/process.md)).
- Case-file format: a real task's saved pages + expected answers per stage (task type, documents it
  must find, requirement list). Private data stays in app data, never in the repo.
- Stage-by-stage replay of a case, offline, zero API calls for Find/Classify/Ground/Render.
- End-of-run scorecard for live runs (one line per stage: pass / fail / why).
- First two cases from real tasks: ECON 320 Final Project (to-do list → linked Google Doc spec) and
  ECON/WGSS 361 Final Project (dropbox → syllabus + readings).

**Exit:** both cases replay offline with a scorecard; a live run prints the same scorecard; one past
bug from 2026-12-10 is reproduced as a failing line on the pre-fix code.

## M2 — Spec coverage

Extract the requirement list from the instructions/rubric once (one model call, cached), then check
the output addresses each item; show the student "covers 11/12 — missing: …".

**Exit:** ECON 320 case reports per-requirement coverage; a deliberately incomplete deck is caught.

## M3 — Baseline benchmark (is it better than copy-paste?)

10–20 real tasks across task types. For each: the copy-paste baseline (assignment text pasted into a
chatbot, as a student would) vs. the app. Blind grading against the instructor's rubric; student
time recorded including review.

**Exit:** a results table in `docs/quality/benchmark.md`; a go / fix decision per task type.

## M4 — Close task-type gaps (by type, not by site)

Priority from M3 results. Known now:
1. External tools embedded in cross-origin frames (open the frame's address; re-classify).
2. Open writing in text boxes (reveal the editor behind its button; draft; never post in tests).
3. Universal "does this control persist?" gate before every click.
4. Reading/video → notes.

**Exit:** each type has a case file passing replay and one Live confirmation.

## M5 — Second and third LMS

Real systems with accounts the owner controls as teacher *and* student (e.g. Canvas Free-for-Teacher,
a Moodle sandbox, a self-hosted LMS). Lets submit-mode be tested safely, never on the real account.

**Exit:** the M1 case set has equivalents on two more LMSs, all passing without site-specific code.

## M6 — Cross-platform browser layer

Replace macOS-only AppleScript control with a layer that works on Windows and other browsers while
keeping zero setup.

**Exit:** the case set passes on Windows.

## Later (launch decisions, owner to make)

Model choice vs. frontier chatbots (from M3), free-tier economics, academic-integrity positioning,
sign-in variety (SSO/MFA) handler.
