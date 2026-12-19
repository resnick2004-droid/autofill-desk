# Product goals — what "done" means

Owner-approved end goals for AutoFill Desk. Every feature, fix and test traces back to this page.
Status of each capability: [capabilities.md](capabilities.md). Order of work: [../../PLAN.md](../../PLAN.md).
How quality is measured: [../quality/process.md](../quality/process.md).

## 1. Premise

Take workload off students — any student, any school, any portal or external tool, any kind of task.
Where a task needs the student (present, record, sit an exam), the app still does every part it can
(the deck, the script, the study guide) and says plainly what is left for the student.

## 2. The bar: beat the 30-minute copy-paste

The alternative is a student pasting the assignment into a chatbot for ~30 minutes. Both sides have
access to the same models, so **the product cannot win on model intelligence**. It wins only on:

| Advantage | What it means | Why the student can't easily match it |
|---|---|---|
| **Find** | Every assignment across the portal and external tools, dated and sorted | A chatbot can't see the portal |
| **Ground** | The spec, rubric, linked instruction docs and course material the task depends on | Students paste the visible description and miss the linked doc / rubric / readings |
| **Do** | Fill the real fields; build real files (.pptx/.docx); prepare the student-only parts | Copy-paste gives text to retype and reformat |
| **Check** | Every requirement covered, nothing lost in the file, sources real, honest status | Students rarely audit chatbot output |

**Success test (objective):** on a set of real tasks, the app's output is graded *at least as well*
as the copy-paste baseline against the instructor's own rubric, and the student's total time (start →
reviewed, ready to submit) is lower. Measured by the baseline benchmark (`D-1` in [PLAN.md](../../PLAN.md)).
Until measured, "better than a chatbot" is a hypothesis, not a claim.

Student time includes **review time**: output that takes 20 minutes to check barely beats 30.

## 3. Task types (finite) — the unit of universality

Portals are countless; kinds of task are few. Each task type has one universal handler; a new portal
needs no new code, only a new task type does.

| Task type | App does | Student does |
|---|---|---|
| Auto-graded questions (MC, numeric, short text) | Solve & fill; submit only if the student chose submit mode | Review |
| Open writing in a text box (discussion post, short answer, essay box) | Draft in place | Review & post |
| File deliverable (paper, deck, spreadsheet, code) | Build the file from spec + course material | Review & upload |
| Presentation / recording | Deck, speaker script, cue sheet | Present / record |
| Proctored or in-person exam | Study guide & formula sheet (page untouched) | Take it |
| Reading / video to consume | Summary notes | — |
| To-do list / self-tracking checklist | Resolve to the real tasks; never tick boxes | Tick their own progress |
| External tool launch (LTI: Cengage, WebAssign, …) | Follow it in, classify again | — |
| Peer review, group work, sign-ups, surveys | Draft where possible | Mostly the student |

## 4. How universality is achieved (no per-site fixes)

1. **Perceive generically** — accessibility roles/labels, shadow DOM, same-origin frames; a
   cross-origin embedded tool is opened at its own address. Never per-site selectors.
2. **Act through a small universal action set** (open, click, type, select) chosen by the model
   from labelled elements, behind one safety gate: *does this control persist anything?* (submit,
   post, save, autosave checkbox). In Review First every such control is blocked.
3. **Handle work by task type** (§3), not by portal.
4. **Gather context by universal rules** — follow what the task points to (linked docs, numbered
   material like "Week 16"), read any document format, resolve share links.
5. **Validate outcomes at every stage** — the scorecard ([quality process](../quality/process.md)).
   A failure names the stage and the universal rule to fix, on any portal.

When something fails on one site: name the pattern, fix it generically, add a synthetic regression
case, prove it on the real page ([engineering-patterns.md](../engineering-patterns.md) "Generalization rule").

## 5. Non-negotiables

From AGENTS.md product principles: zero setup, free while developing, no manual navigation, reactive
course grounding, student picks Review First or submit, always-visible status, honest status (never
"ready" when nothing was done). Out of scope: anything that conceals use in proctored/live exams,
bypasses lockdown/proctoring, or defeats AI-detection or instructor monitoring.

### Standing owner rules (carried over from the pre-trim AGENTS.md)

Stated by the owner on the dates shown. AGENTS.md was cut from 516 to 85 lines on 2026-12-17 and
these were in no other live doc afterwards. Original wording: `git show 2b1a059:AGENTS.md`.

- **References are pulled, never supplied** (2026-12-11). Class-specific material is found by the
  app. The in-app *Refine* box is optional polish only, never how references get in.
- **A rate limit pauses and resumes a task, never cancels it.**
- **Real portals are the test bed.** Mock portals and synthetic fixtures are regression guards
  only, not proof that a fix works. A fix is proven on the real pages, with read-only probes or
  Review First runs.
- **An instructor's statement about AI use is not a requirement** (2026-12-11). It does not change
  what the app prepares; the student decides what to do with it. This does not widen the out-of-scope
  line above: nothing that hides use or defeats detection is built.
- **Course facts are found, not asked** (2026-12-11). Which group, board or question is the
  student's is stated by the course, so the app and the eval sheets work it out. A fact the app
  cannot work out is a context gap (bucket A) to fix generally, not a question for the owner.
- **What the eval set must hold** (2026-12-11): expected sheets are drafted before a build is
  judged against them and the owner confirms a sample; the click-navigation captures stay as the
  fallback regression set; every case has a delivery check, not only a source list; the set spans
  courses and platforms; package size is measured against the free key's real limits.
- **A retry that succeeds by exhausting attempts is not an improvement.**
- **Only the status bar is always-on-top.** Its X toggles it and never quits the app.

## 6. Known risks to the premise (owner to decide; tracked in [PLAN.md](../../PLAN.md))

- **Model gap:** students paying for a chatbot use frontier models; development uses free Gemini
  Flash. Hard writing may show the gap. The benchmark (`D-1`) measures it.
- **Free-tier limits:** ~20 requests per model per day cannot cover a full week of work — a launch
  economics question, not a development blocker.
- **One school tested:** universality is unproven until a second and third LMS run on a real school (PLAN.md live verification backlog; Canvas and Moodle pass on local testbeds only).
- **macOS + Chrome only:** browser control is AppleScript; "any student" includes Windows (`G1`).
- **Academic-integrity / terms-of-service exposure** of auto-submitting graded work: decide product
  positioning early (Review First as default).
- **Sign-in variety:** SSO, MFA, expired sessions need one universal handler.
