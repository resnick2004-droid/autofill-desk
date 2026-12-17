# Roadmap — milestones with exit criteria

Ordered by what most reduces risk to [the goals](product/goals.md). A milestone is done only when its
exit criteria are met and [capabilities.md](product/capabilities.md) is updated. Work outside these
milestones needs a failing scorecard line or an owner request.

**Current work is the "Approved order" below** (owner directive 2026-12-11 after an outside audit;
decisions.md). R0–R2 are done except R2's open items, which stay listed under R2; R3 (the eval
round) runs when the owner asks. M1–M3 are done or absorbed; M4–M6 wait.

**Approved by the owner 2026-12-12 and now the working list:** [product/polish-plan.md](product/polish-plan.md)
— the path to a polished product: D2L end to end, the interface and workflow redesign, the quality
proof, then Canvas, Blackboard, Moodle and shipping. Where each task stands is the table at the top
of that file (2026-12-12: B1–B3, B7 and C1–C9 merged; B4 live runs next; builders on B8 and on faster
text recognition).

## Approved order (owner, 2026-12-11)

| # | Milestone | Exit |
|---|---|---|
| A1 | Finish and commit the scanned-readings work | Done 2026-12-11 (`fa8e83c`) |
| A2 | Quick wins: eval round reads failing cases only on a cheaper model · messy-format stand-in answers (markdown, curly quotes, LaTeX, bullets) with delivery checks · two in-run scorecard checks (material the instructions name is missing from the package; a reference matches no sent source) | Eval round updated (done 2026-12-11); messy mode merged and run on the whole set 2026-12-11: delivery 23/24 → 3/24, one root cause in 20 cases (the writer's markup is never turned into the target's formatting — benchmark.md "Messy-format stand-in"), fix = one markup-to-target rendering step, then messy delivery must return to the default figure; the two checks are merged (2026-12-11; they would have failed the 2026-12-11 live final-project run). The whole set caught one fault in the new reference rule on the day it merged (delivery 23/24 → 21/24: a title-first reference to a course document named mostly by numbers was kept off the References); fixed, 23/24 again. **A2 is done.** The rendering step is built (2026-12-11, `format/markup.ts`): messy delivery 3/24 → 23/24, equal to the plain run, no formatting fault left in any target (benchmark.md "Markup rendered per target"); not yet confirmed on a live editor; gate passes |
| A3 | Transport spike, 1–2 days: an **app-owned browser profile** (one download, no extension, the student signs in once inside the app) tried against Lamaku and Cengage sign-in. Extension only if their sign-in blocks it | Written result: sign-in works or not on each, what the transport can do (read a page, accessibility tree, pop-ups, downloads, frames of outside tools), and the choice **Done 2026-12-12: both sign-ins work; the choice is the app-owned browser, no extension** (decisions.md "Transport spike result") |
| A4 | Build the chosen transport behind `GroundingBrowser` / the browser seam | Whole-set eval at parity with AppleScript before AppleScript is removed; Windows build runs. **Part 1 merged 2026-12-12** (`f115f70`): the app's own browser beside AppleScript, routed per tab, AppleScript still the default; session fetch built, not yet wired into the connectors; self-test 34/34 on local pages; eval unchanged. Read check on 11 real assignment pages through it, never shown: 96–99% of the words of the Chrome-saved page read, same fields. **Part 2 merged 2026-12-12** (`4f5706f`): Settings → Your School (which browser, the portal's address, "Sign in to your school", signed in / signed out / not set up); a sweep or run starts from the app's own tab on the portal, or a new one never shown, with no tab of the student's open; signed out → nothing starts and the status bar offers the sign-in; connectors read an app tab's course through the session with no tab; a page pop-up in an app window is shown on the status bar and only the student's click answers it. Self-test 42/42 + 3/3 on local pages; whole set unchanged. First read of the real portal in the real app said "signed in" on a signed-out session (sign-in form folded away on the portal's own site): the rule now counts a password field that is not shown and compares the page with a visitor's, self-test 47/47 + 3/3, the real card reads "Signed out". **Parity, part (2026-12-12, read-only, owner signed in):** course-first through the app's own browser equals the offline eval on ECON 320 (3/3 identical) and ECON/WGSS 361 (8/8: course files identical, outside pages mostly fuller); ECON 321 tree read, homework-tool pages never opened; ANTH 335 2/2 identical after a real page read as a sign-in wall was fixed (decisions.md). A first sweep ran through it (found and mapped the four classes; its checklist is being rebuilt on course data). **Fallback parity (2026-12-12):** the click-navigation lookup captured again through the app's own browser for the 7 ECON 320 assignments; replayed with the same code, both captures give identical sources and verdicts on 7/7. **Default 2026-12-13:** a new install works in the app's own browser (`config-store.ts` `DEFAULTS`; a saved choice is kept; first run shows the sign-in step and offers "Use my own browser instead"). The Review First runs asked for here were done through it on the real portal (discussion, deck, paper) and on the local Canvas and Moodle. **Left:** AppleScript removed once nothing needs it; Windows |
| A5 | Canvas connector (read-only, free instructor account), same `CourseSource` contract | Synthetic course on a real Canvas instance read as a tree; course-first cases for it in the eval set **Built 2026-12-11, not yet run against a real Canvas site** (`connectors/canvas.ts`, tests on invented answers; decisions.md "Canvas connector"). The exit still needs a signed-in Canvas user: the owner will not open a teacher account (2026-12-12). Run anonymously on a real site's public courses 2026-12-12: course record, pages and files hold; the signed-in lists are unverified |
| A6 | One compiled page-script package + accessibility tree for perception; submit / save-on-click / autosave rules become **mode-aware policy gates** (Auto-Fill & Submit · Review First · Prepare Only + feature toggles) | The inline page walkers are replaced by one package; the gates read the mode; delivery score does not fall; Review First and Prepare Only never save anything (regression cases) **Gates half merged 2026-12-12** (`2cac961`): one policy table every mode decision reads (`policy/execution-policy.ts`), Prepare Only as a fourth mode, the autosave rule as a gate, payments never in any mode, no submitting from a test build; synthetic set 10/10 with three new cases. **2026-12-12, later:** Step-by-Step's "no final submit" is enforced at the gate from the page's structure (`c66d4cb`, derived cell `persistScope`), and the submit control of a POST form that holds answer fields counts as saving whatever its label (`410ea07`). Perception by accessibility structure started (`40a12f3`, `5fcfedd`: descriptions named by `aria-describedby` / `aria-details`, a figure's own description, page instructions outside the question blocks). **Page-script package, step 1 merged 2026-12-12** (`6e7d29a`): code that runs inside a page is TypeScript in one package (`apps/desktop/page-scripts/`), compiled by the esbuild already in the repo into one checked-in module that every runner checks for staleness; the field extractor moved first and is identical to the old string script on 164 pages (recorded test pages, mock portal, invented pages; output and page stamps), half the size on the wire; whole set unchanged (22/24, 24/24). **Step 2 merged 2026-12-12** (`b96a092`): the action map, step navigation, the portal scout, the answer writer (four scripts) and the autosave probe moved the same way — identical to the old strings on every run compared (return value, page state, control values, event order; 126 to 505 runs a script), whole set unchanged; the comparison suites were then retired (19 minutes a run; kept in git at `b96a092`). Two slips the move exposed are fixed: the final-submit step never matched "Grade my work" style labels (its pattern had lost its backslashes inside the string), and one answer with a non-text id stopped the whole fill. **ARIA widgets as fields merged 2026-12-12** (`c413b94` + review fixes): radios, checkboxes, listboxes, list-only comboboxes and key-only textboxes are read and answered by role and state, each answer read back; a check on the 78 saved real pages before merging found no such answer widget there and two pieces of chrome wrongly read (a filter chip that is a link with the checkbox role, a read-only display box), fixed by structure (a link stays a link, a lone toggle is not an answer, command bars, display boxes) — same 261 fields on those pages before and after; Enter is pressed only in an open combobox and a multi-line textbox (decisions.md). Still to do: the last small string scripts (`browser/step-submit.ts`, probes); in the click gate, structure first with the label lists kept as the floor — measured 2026-12-12 on 78 saved real pages: structure alone cannot tell what saves there (decisions.md), so toggles and disclosures got a structural class (done the same day: 37 toggles on those pages now class as saving, 902 disclosures as reveal) and the lists stay **Step 3 merged 2026-12-12:** every remaining string script but the one-line reads is in the package; saved clicks in captures are keyed by script name and arguments (decisions.md) |
| A7 | Split `portal/` into subfolders; park or archive `apps/api` | No behaviour change; gate passes. **`apps/api` parked 2026-12-12:** `apps/api/README.md` says what it is, that only the old screen-capture path can call it (`HUD_MODE=cloud`), and that it only stays in the typecheck. **`portal/` split merged 2026-12-12** (`5e80bd9`): 45 files moved into `course/`, `documents/`, `fallback/`, `writing/`, `deliver/`, `safety/`, `mission/` (`types.ts` stays); renames, import lines and path comments only; gate and whole set unchanged. **A7 done** |
| G | Real-output graded set (~10 cases: discussion post, deck, paper, math/outside-tool quiz, scanned reading), production writer model, graded blind against a student pasting the assignment into Gemini | Run at major milestones and before launch, not per commit; the owner switches on any paid model or search |

Kept from the audit's pushback: pdf.js and tesseract.js stay; no paid service during development.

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
- One command, `npm run eval`, computes offline and by rule: the **context score** (expected sources
  and requirements present in the package sent to the model; noise share), the **delivery score**
  (a fixed stand-in answer lands in the right fields/files intact; nothing submitted or saved) and
  **model use** (requests and estimated tokens per assignment against the free key's limits).
- The set (owner conditions, decisions.md 2026-12-11 "Course-first plan"):
  - **Fallback-navigation regression set** — the 8 cases captured through today's click-navigation
    lookup (7 ECON 320, 1 ECON/WGSS 361). Baselined; kept as the guard for the fallback path.
  - **Course-first cases** — each is the assignment's own saved page plus the saved course snapshot:
    ECON/WGSS 361 (2 papers, 4 weekly video reflections, 1 written reply), ECON 321 (3 homework sets
    in the outside homework tool), ANTH/SUST 335 (2 assignments given as files). Every case has a
    delivery target. No course is the majority of the set.
  - Expected sheets are drafted before R2 is built; the owner confirms a sample.

**Status 2026-12-11:** command, scorers, runner and baseline done ([benchmark.md](quality/benchmark.md):
context 0/8, delivery 2/8 before the post editor could open offline). Course-first cases saved; sheets
in draft.

**Exit:** both scores per task type and per-failure-type counts for today's app in
`docs/quality/benchmark.md` for the **whole** set (regression + course-first); the owner has confirmed
a sample of sheets; the command documented in AGENTS.md "Commands"; the eval round saved as a workflow
(`.claude/workflows/eval-round.js`, [handoff.md](handoff.md) §8).

## R2 — Course-first: the course as data, each assignment placed in it

One `CourseSource` interface (list the course tree, read one item). Behind it: a read-only connector
per major portal (D2L first — R0 passed), and the existing browser navigation as the fallback for
every other site. The first time the app works on a course it reads the course once and saves it on
the student's computer.

For each assignment the package is then **selected, not searched for**:
1. place the assignment in the course tree (its module/week, its siblings);
2. take its instructions from where they really are (its page, its module's description, its upload
   folder, the same series' earlier instance when its own text is empty, the syllabus section);
3. take the material of its own week/unit and any document the instructions name;
4. send each chosen source **whole**, up to a measured per-call budget — selection by rule, costing no
   extra model request (benchmark.md "Model use": requests per day is the tight limit, and today's
   packages use a tenth of the room there is).

Known gaps R2 must close because the baseline shows them (all bucket A): sources cut to a few thousand
characters by fixed caps; the built-in PDF reader returning almost nothing for a third of one course's
text PDFs; image-only (scanned) readings; instructions that live in a module description rather than
on the assignment's page; a question that lives on an outside board, which most boards draw only in a
visible tab (owner, 2026-12-11: page text → visible tab → screenshot read → ask the student for the
question; AGENTS.md Generalization rule).

**Exit:** the context score is higher than the baseline on the whole set (both parts), the delivery
score has not fallen, and no call is over the budget; the ranker, navigator and judge are
fallback-only or removed; capabilities.md updated.

**Status 2026-12-11:** built and wired into the assignment run. Whole set: recall 53% → 78%, delivery
13/20 → 19/20, no call over the budget ([quality/benchmark.md](quality/benchmark.md) "R2 result").
Confirmed live the same day (read-only probe on 4 cases in 3 courses, and one Review First run in
the app; benchmark.md). Three ECON 320 cases were added as course-first
copies (set of 23; 2026-12-11 end of day: context pass 3/23, recall 78%, noise 2%, delivery 22/23,
after the student's-own-part rules and saving the outside pages). Still open before the exit: (a) ~~material for
prompts about the whole course or "the readings so far"~~ done 2026-12-11 (two structural rules: a
work named by a name alone, and "the course so far" added whole in the room left; context pass
5/24 → 8/24, sources 59% → 70%, noise 2%; benchmark.md "The course so far") — a page
that only points at its document now brings the document (ECON 320's week pages; context pass
8/24 → 11/24, sources 80%; benchmark.md "A page that only points at its document"); a bracketed
list of works called by two words of their titles is read (benchmark.md "Works listed by two
words"); what is left of it is a topic named in prose ("the ethics readings"); (b) ~~the ranker,
navigator and judge are not yet marked fallback-only~~ done 2026-12-11: they run only when
course-first hands over nothing, the three modules say so, and the eval fails a course-first case
that calls one (`fallback-helper`; 0 calls in the 16 course-first cases); (c) ~~scanned readings~~ done 2026-12-11 (local text recognition measured on real scans; benchmark.md "Scanned readings read"; set now 24 cases: context pass 5/24, recall 81%, delivery 23/24); (d) ~~outside pages saved for the
eval~~ done 2026-12-11 (`not-captured` 8 → 3, none of them outside reading); (e) ~~the app has no visible "ask the student for the question" step~~ done 2026-12-12 (`8138e92`: the task stops before
writing, the checklist row and status bar ask, the given question goes first in the package; not yet seen rendered); (f) the app's own in-run scorecard passes "ground" when the instructions name
course material that is not in the package (live final-project run, 2026-12-11): it should fail or
warn; (g) the citation check counts a reference as verified when its words appear anywhere in the
evidence, so an invented title passed because the syllabus lists the author: a reference must match
a source that was sent (title or author of a packed source) — a delivery check for the eval too;
(h) packages are bounded by the free key's budget: a unit whose readings total more than one call
holds arrives in parts (modules 7 and 8).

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
