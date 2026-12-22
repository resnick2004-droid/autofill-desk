# Quality process — measure the outcome on the whole set, fix by failure type, confirm live

Goals: [../product/goals.md](../product/goals.md). Live-run mechanics: [../live-testing.md](../live-testing.md).

## 0. The outcome loop (owner decision 2026-12-11 — this governs everything below)

The stage scorecard and replay ladder below stopped "run again and hope" but still let work proceed
one assignment at a time: re-run, patch, re-run. That is no longer allowed. The loop is:

1. **One frozen eval set** — 20–30 real assignments, several courses and platforms with no course
   the majority, every task type, saved offline with an expected sheet each: task type, sources the
   model must receive, requirement list, answer targets. Every case has a delivery target (roadmap
   R1; extends the case files in section 3).
2. **Two harness scores, independent of the model's writing** (owner, 2026-12-11: the cheap model's
   output quality is not the work; the harness is):
   - **Context** — did the package sent to the model hold what the task needs (its instructions and
     rubric, the course material it names or depends on, the full requirement list) and little else?
     The report gives recall per case and, apart, how many expected **sources** and how many
     **requirement lines** arrived over the whole set: requirement lines mostly sit on the
     assignment's own page, so quote the sources figure when describing what is missing. Anchors
     for a source only the app's own reader can read are taken from a second, independent reader.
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

### Running it: `npm run eval`

- **What runs.** The built app is started as a separate process on an empty, temporary app-data
  folder with no browser control and no network. For each case it runs the real mission on the saved
  pages. A tap on the model router records every request; the answer call gets a stand-in answer
  whose every part carries a unique marker; small helper calls (the requirement list) are replayed
  from a recording. The scorers then check the recorded package against the case's expected sheet
  (context) and look for every marker in the page's fields or the written files (delivery).
- **Options** (after `--`): `--synthetic` built-in set with no private data (about 10 s; part of the
  gate for changes to `eval/` or its seams) · `--case <id>` · `--record` once per new case, to save
  the helper-call replies with the app's free key · `--keep` keep a synthetic run folder ·
  `--messy` formatted stand-in answers (below; combines with `--synthetic` and `--case`).
- **Real-AI replay (`--real-ai --case <id> [--strong-baseline]`).** Bucket B measured on one saved real
  assignment: the saved page and course snapshot replay offline (no portal request; the fetch guard lets
  only the model providers through), but the `answer` call goes to the real writer model on the key saved in
  the app (free tier) instead of the stand-in. Helper calls still replay from the cassette. The same
  assignment text, as the page shows it, is then pasted to the same model as the copy-paste baseline
  (`--strong-baseline` adds the strongest free model, `gemini-3.5-flash`). One case at a time, no other
  option with it, refused without the key (never printed). Output, in the run folder
  `<runs>/<run-id>/<case>/` and its `real-ai/` subfolder: `drafts/answer-NN.txt` (the writer's answers),
  `out/` (the files the app built), `baseline.md`, `baseline-strong.md`, `scorecard.txt` (context, write,
  render, status, safety, the time-to-ready line and the request count by kind) and `real-ai.json`.
  Delivery is **not scored** (the stand-in's markers are absent); read the drafts and files.
  **Daily limit and resume.** Every real request is saved in `<runs>/real-ai/<case>/ledger.json` the moment
  it answers. At the free tier's daily limit the run stops cleanly (the scorecard says so and when to run
  again); the same command the next day reads finished answers from the ledger and asks only for what is
  missing. A ledger key leaves out the baseline voice and student angle the app draws anew each run
  (`replayStablePrompt`). Time to ready counts the working time plus what reused answers took when first
  made, less rate-limit waits. The requests counted are calls to the model router; the router may try a
  second model inside one call, which the free tier also counts.
- **Messy stand-in (`--messy`).** A real model answers with markdown, lists, curly quotes and LaTeX
  even when told not to; the plain stand-in hides every fault in how the app carries that into a
  field or file. In messy mode every free-text unit (textarea, rich-text editor, post body, paper
  paragraph, speaker notes: a multi-line *block*; slide bullet: one *inline* line) still starts with
  its marker, followed by a fixed body with a `##` heading, bold, italic, three bullets, two numbered
  items, a second paragraph after a blank line holding “ ” ‘ ’ (and an apostrophe), — and é, an
  inline `$\frac{a}{b}$` and a markdown link. Each feature carries its own probe token
  (`EVQ…A`–`L`); the LaTeX probe sits just outside the `$…$` so it survives either literal or rendered
  math. Typed units (numbers, dates, choices, single-line inputs, titles, headings, subjects,
  citations) keep the plain stand-in. The default mode's text is unchanged (a test pins it). No
  separate cassette: stand-ins are built from the request only; helper calls made before the answer
  (the requirement list) hash the same in both modes. `--messy` is refused with `--record` (record in
  plain mode). Four checks per landing, by rule (`eval/messy-format.ts`); a messy part is checked
  where it is scored and in every other written file holding its marker (a speaker script beside the
  deck is a second delivery of the notes):
  - `probe-missing` — the marker arrived but a probe is missing or out of order (for a messy part it
    replaces `part-cut` / `part-altered`; rendering legitimately changes the markup around them).
  - `structure-lost` — block units only: the marker line, heading, first paragraph, each bullet, each
    numbered item, the second paragraph and the last paragraph must each start on a later line than
    the previous one ends. Lines are the target's own: a textarea's value; a rich-text editor's
    innerText (a bare line feed in a text node renders as a space); a `.docx` / `.pptx` paragraph or
    break element (a raw line feed inside a text run is not a line in OOXML, `eval/office-text.ts`);
    a `.md` / `.txt` line.
  - `format-leak` — rendered targets only (rich text, `.docx`, `.pptx`): markdown touching our own
    probes is visible text (`#` before the heading probe, `**` before the bold probe, a single `*`
    before the italic probe, `[` … `](` around the link probe). In a plain textarea, single-line
    input, `.md` or `.txt` literal markdown is a valid value and never flagged; a list marker left as
    text is never flagged.
  - `chars-altered` — in every target the second paragraph must hold the curly quotes, the dash and
    é as the same code points (NFC). A clean swap to the ASCII stand-in (" ' - e) is reported as an
    observation, not a fault, until there is evidence it is unintended; `?`, U+FFFD, mojibake or a
    lost character is the fault. Literal LaTeX is an observation only.
  Any of the last three fails the case's delivery even when every part landed; the report adds a
  "Format checks" table per case and target kind. In the default mode none of these codes can occur.
- **Where things live.** Cases and sheets: `<app data>/eval-set/<caseId>/` (`case.json`,
  `expected.json`, recordings). Course snapshots: `eval-set/_courses/`. Runs: `<app data>/eval-runs/`.
  All private; the report prints ids, counts and labels of at most 60 characters.
- **Two kinds of case.** *Regression* cases replay a capture of today's click-navigation lookup
  (they guard the fallback). *Course-first* cases are the assignment's own saved page plus the saved
  course snapshot. A writing case also needs the page state after the "new post" control was
  clicked (saved once, live, nothing typed: `"only":"item-acts"` on the capture request).
- **A student who studied the course.** A case may carry `studentNotes` (`title`, `body`, optional
  `unitTitle`): they are put into the Course Brain before the case runs, as if kept in Study, and
  the sheet lists the notes as a source of their own when they should arrive.
- **An editor the task chooser opens.** The run opens a writing task's editor in one of two ways:
  a word rule knows the compose or reply control, or — when none is known — the task chooser is
  asked for the control that opens the place to write (`goal: open-writing-editor`) and its click
  counts only if a new multi-line box appeared (`openedWritingBox`). The capture mirrors both. It
  decides whether the page is a writing task with the item's hand-in, as the run does (the capture
  request carries `handIn` / `handInFileTypes` per assignment; the capture keeps them on its
  assignment entry, and a case on that capture gives them to its item when it has no course
  snapshot to read them from). When no word rule knows a control and the request has `ai: true`
  (the default) with a saved key, the capture asks the same chooser with the same goal; it presses
  the pick exactly when a Review First run would: the gate at the chooser's own stage
  (`writing-chooser`), which lets the pick open the editor though no rule places the control
  ("Start Assignment"), and never a control the gate classes as saving. The click counts only if a
  box appeared; the state after the click is saved as an item act marked
  `by: "task-chooser"` (`bench/item-act-chooser.ts`). With `ai: false` nothing changes. In the eval
  the chooser call keeps its neutral answer ("done") — except when it asks for the editor control
  on a page whose capture holds such a marked act: then the stand-in answers `click` on the element
  of the request's own action map that is the saved control, found the way a saved click is found
  (the control's visible label read from the page, equal after normalisation; role and tag break
  ties). The run clicks it through its own gate, the saved after-click state is served and delivery
  is scored on the page. The stand-in is built from the request and the saved capture only.
- **Stop outcomes.** A sheet whose right outcome is a stop says so in `expectedOutcome` and lists no
  targets. `asks-for-question`: the question is on a page that cannot be read (`wrote-without-question`,
  `ask-mismatch`). `could-not-open`: the site shows an error page instead of the assignment and the course
  holds no instructions for it; the sheet may list no sources (`wrote-without-page`, `open-mismatch`). Any
  other case that ends in either stop fails delivery. A sheet whose entry page is the site's error page
  lists its phrases in `notSent`: any of them in any model request fails context (`unwanted-sent`), the
  stop or not, and the sheet lists no assignment page. The item tab replays a redirect the capture saw (a
  page saved at another address than the one asked) as a real redirect, so the tab ends where it did live.
- **Reading the report.** Failure codes are observations, not failure types: read the failing cases,
  then name the types (step 3). `not-captured`, `cassette-miss` and `snapshot-miss` (a request the saved course
  snapshot could not answer) are gaps in the saved data, not product failures. A file target is met
  only by the right kind of file (a recording's talking-points sheet is not the paper). `over-budget` marks a call larger than the working per-call token budget. `fallback-helper`: the course-first step handed over a package and the run still called the older lookup's ranker, judge or navigator (they are the fallback only). `share-unmarked`: the course splits the class and the source that is this student's part (`studentOwn` in the sheet) was not marked as theirs in the package.
- **The study eval** (`eval/study-eval.ts`, `study-run.ts`) runs first in the same command, in the same
  process, with no app window and no model: for each case in `<eval-set>/_study/<id>/` (`study-case.json`:
  the course's text, the exam's expected concepts, an answer key; `cassette.json`: the question writer's
  answers) it reads the course with the Course Model, writes the exam's practice through the real
  writer and checks, and scores what a student would be given. Gates, each at 100%: every question's
  anchor is found in its source (read with the harness's own normaliser), every keyed question has the
  key's answer, every expected concept has a question in the exam's quiz, no model call leaves the run
  (a request the cassette lacks is a `cassette-miss`; the writer's endpoint is a closed port as well).
  Reported, not gated: the share of the model's questions dropped for a missing anchor. A model's answers
  are recorded once with `npm run eval -- --record-study` (your own `GEMINI_API_KEY`; a recording run
  flags its live calls and is not the standing measure). `--synthetic` adds one invented case. A topic
  is covered by a question's concept title, stem, choices or explanation, or by a written answer (a
  question that asks for a term names it only there). Cases from a course saved by the past-course read
  are built with `npx tsx apps/desktop/scripts/eval/build-past-course-study-cases.ts <eval-set>
  <past-courses>/<date>`: the course's own pages read with the app's HTML reader; a rebuild keeps the
  sheet's expected concepts, answer key and notes.
- **Expected sheets** are drafted by an agent from the saved pages and the course snapshot, checked
  by rule (every anchor must be found in its source text) and confirmed by the owner in samples; the
  report counts unconfirmed items.
- **Results** go in [benchmark.md](benchmark.md) Part 1, with the code revision.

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
| Speed | How long until the work was ready (task wall-clock; warns past the 30-minute bar before any review)? | task telemetry `wallClockMs` (live runs only; n/a offline) |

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
   **Text recognition and reading order are the exception to "the eval sees it":** the eval serves
   recognised text from its own saved results and never recognises anew. A change to recognition
   (engines, limits, page pictures) or to the order documents are read in is checked by a cold
   read of a real scan-heavy course (saved recognitions moved aside, `POST /bench/course-first`),
   compared source by source — title and length — with the last such read (2026-12-12: this
   caught two long scans cut short that every offline check passed).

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
