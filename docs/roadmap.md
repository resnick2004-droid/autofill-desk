# Roadmap — milestones with exit criteria

Ordered by what most reduces risk to [the goals](product/goals.md). A milestone is done only when its
exit criteria are met and [capabilities.md](product/capabilities.md) is updated. Work outside these
milestones needs a failing scorecard line or an owner request.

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
