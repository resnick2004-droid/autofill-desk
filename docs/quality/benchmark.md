# Benchmark results

Two parts. **Part 1** is the current measure: the two harness scores from `npm run eval`
([process.md](process.md) §0). **Part 2** is the earlier copy-paste comparison (roadmap M3), kept for
when the launch model is chosen.

## Part 1 — Harness scores (`npm run eval`)

Cases, expected sheets, saved pages and run folders are the student's data: they live in
`~/Library/Application Support/@copilot/desktop/eval-set/` and `eval-runs/`, never in the repo.

### Baseline 2026-12-11 — today's app on the whole set (20 cases)

Code `9770080` plus the replay fixes committed with this file. Requirement lists recorded once with the
app's free key; the run repeats exactly in replay (0 model calls). 104 + 12 sheets drafted by agents,
every anchor checked by rule; the owner has not confirmed them yet.

The set: **regression** = 8 cases captured through today's click-navigation lookup (7 ECON 320: 5
discussions, a whole-course reflection, the final project; 1 ECON/WGSS 361 final project).
**Course-first** = 12 cases, each the assignment's own saved page plus the saved course snapshot:
ECON/WGSS 361 (2 papers, 4 weekly video reflections, 1 written reply), ECON 321 (3 homework sets in an
outside homework tool), ANTH/SUST 335 (2 assignments given as files).

| Task type | Cases | Context pass | Mean recall | Mean noise | Delivery pass | Mean landed |
|---|---|---|---|---|---|---|
| auto-graded (homework) | 3 | 0/3 | 88% | 0% | 2/3 | 79% |
| file-deliverable (papers) | 3 | 0/3 | 53% | 0% | 2/3 | 89% |
| open-writing | 8 | 2/8 | 63% | 5% | 7/8 | 88% |
| presentation / recorded video | 6 | 0/6 | 22% | 0% | 2/6 | 44% |
| **All** | 20 | 2/20 | 53% | 2% | 13/20 | 73% |

| Course | Cases | Context pass | Mean recall | Delivery pass | Mean landed |
|---|---|---|---|---|---|
| ECON 320 | 7 | 2/7 | 76% | 7/7 | 100% |
| ECON 321 (outside homework tool) | 3 | 0/3 | 88% | 2/3 | 79% |
| ECON/WGSS 361 | 8 | 0/8 | 32% | 4/8 | 58% |
| ANTH/SUST 335 | 2 | 0/2 | 6% | 0/2 | 33% |

| What the scorer saw | Cases |
|---|---|
| requirement-missing | 9 |
| source-missing | 8 |
| not-captured (a page today's lookup asked for is not saved — expected for course-first cases) | 8 |
| part-missing | 7 |
| source-partial (a source arrived cut short) | 5 |
| target-unfilled | 4 |
| wrong-landing | 4 |
| no-answer-call (the app wrote nothing) | 3 |

First reading of the failing cases (a full loss analysis is R3; these are observations, not yet
counted failure types). All are bucket A unless marked D:
- **Material arrives cut.** ECON 320: the right decks are found and then cut to a few thousand
  characters (5 cases); the final project's named weeks and its upload-folder instructions are not
  pulled at all.
- **Instructions that are not on the assignment's own page are not found.** ECON/WGSS 361 weekly
  video reflections: the instructions sit in the module's description, the question on an outside
  board, the rules in the syllabus. For 3 of 4 the app did not recognise the page as a task and
  wrote nothing; the fourth got none of its sources.
  *Later the same day:* the boards of three modules were saved and added to those cases as required
  sources (11 boards; most drew their posts only in a visible tab — about 850 characters in a
  background tab, 7–12 thousand in a visible one), and one requirement about AI use was removed from
  a paper's sheet (owner decisions, decisions.md). The table above is the re-run with those sheets:
  totals unchanged, two rows moved by one point. Two modules' pages hold no board link; for those
  the expected behaviour is to ask the student for the question.
- **An assignment given as a file is not read.** ANTH/SUST 335: the app saw the document viewer's
  buttons instead of the file's text, took both assignments for recorded talks and built a slide
  script (recall 5–7%; wrong kind of file, D).
- **Readings the app cannot read.** Image-only PDFs, and text PDFs its reader returns almost
  nothing for (see "Model use" below, points 4–5).
- **Homework pages reach the model almost whole** (recall 80–93%); what is missing is the page's
  own rules in the requirement list (rounding, "every part").
- **D — checkbox answers are dropped from the prepared-answers file.** One homework set: all 43
  checkbox parts missing, all 25 single-choice parts present.
- **Delivery into a real post editor works** (subject line and rich-text body, 6 of 6 discussions)
  and decks, papers and scripts hold every part when the right kind of file is built.

Measurement notes:
- An earlier run of the 8 regression cases, before the post editor could open offline, scored
  context 0/8 and delivery 2/8: the app fell back to a draft file and that path lost the instructor's
  prompt. That path still exists in the product (editor not found → draft file) and is not covered
  by a case any more; the synthetic set keeps one.
- Saved pages needed three fixes to replay faithfully (all general, all with tests): markup-like text
  inside attribute values was being edited by the "make inert" step; hidden-on-screen marks were not
  taken inside web components; and an element shown live although its own inline style hides it (a
  stylesheet overrode it) was hidden in the copy. Editor states must be saved after the page's
  fields stop changing.
- `not-captured` on course-first cases is by design: today's lookup clicks through pages that were
  not saved. R2 reads the course snapshot instead.

### R2 result 2026-12-11 — course-first lookup wired into the assignment run (same 20 cases)

Same set, same sheets, same stand-in answers; replay, 0 model calls. The 12 course-first cases read the
saved course snapshot through the D2L connector; the 8 regression cases still run through the
click-navigation fallback. Synthetic set: 6 cases, context 6/6, delivery 6/6.

| Task type | Cases | Context pass | Mean recall (was) | Mean noise | Delivery pass (was) | Mean landed (was) |
|---|---|---|---|---|---|---|
| auto-graded (homework) | 3 | 0/3 | 88% (88%) | 0% | 2/3 (2/3) | 79% (79%) |
| file-deliverable (papers) | 3 | 0/3 | 78% (53%) | 0% | 3/3 (2/3) | 100% (89%) |
| open-writing | 8 | 2/8 | 77% (63%) | 5% | 8/8 (7/8) | 100% (88%) |
| presentation / recorded video | 6 | 0/6 | 74% (22%) | 0% | 6/6 (2/6) | 100% (44%) |
| **All** | 20 | 2/20 | **78% (53%)** | 2% | **19/20 (13/20)** | **97% (73%)** |

| Course | Cases | Mean recall (was) | Delivery pass (was) |
|---|---|---|---|
| ANTH/SUST 335 | 2 | 69% (6%) | 2/2 (0/2) |
| ECON 320 (regression, fallback path) | 7 | 76% (76%) | 7/7 (7/7) |
| ECON 321 (outside homework tool) | 3 | 88% (88%) | 2/3 (2/3) |
| ECON/WGSS 361 | 8 | 79% (32%) | 8/8 (3/8) |

Largest single call about 42,000 tokens (working budget 50,000); mean 5.2 requests per case; selection
costs no model request. No call over the budget.

What moved the scores (each a general rule with a synthetic regression test, none tied to a site):
1. Instructions are taken from where the course holds them (the item's module description, its
   upload folder, a file handed out as the assignment), and the unit's material is sent whole.
2. A page with nothing on it to act on is classified from the item's own title and the course's
   instructions, not from the page's wider text, which is often the course menu naming every other
   assignment. Three cases never reached the writer before this (context 0%).
3. The writer no longer cuts course material to 18,000 characters; the package is sized once, where
   it is selected (160,000 characters).
4. An assignment that opens in an outside tool keeps its place in the course (the address the
   checklist listed), instead of losing it when the tab moves.
5. A recording's talking points are written into its sheet (they were written by the model and
   dropped); "short paper" and "writing exercise" titles are recognised.
6. The delivery check now needs the right kind of file, not only the right format (a recording's
   sheet no longer counts as the paper). This made one case fail honestly before fix 5 landed.

Context still passes only 2/20 (a pass needs recall 100%). What is still missing, by count of cases:
- **source-missing 11** — readings that are scanned pages (no text; 34 such files in two courses,
  local text recognition is not built) · outside pages the instructions link that were never saved
  for the eval (`not-captured`, 8 cases: videos and articles) · "the lectures and readings so far" in
  two papers (nothing by rule selects "so far") · the regression cases' decks (fallback path).
- **requirement-missing 7** — requirement lines the sheet expects and the package does not hold.
- **source-partial 5** — all on the fallback path (ECON 320), which still sends excerpts.
- Delivery, 1 case: one homework set (43 parts) where checkbox answers do not land (known, bucket D).

**Live confirmation, read-only (same day).** The connector read the real portal through the signed-in
tab for four of the cases in three courses (GET requests only, nothing opened, typed or saved). Tree
sizes and packages were identical to the offline replay:

| Case | Course tree, live = saved | Package, live = replay | Time (tree + documents) |
|---|---|---|---|
| ECON/WGSS 361, module 12 reflection | 183 items | 3 sources, 23,016 chars | 2.7 s + 9.6 s |
| ECON/WGSS 361, paper 1 | 183 items | 2 sources, 18,881 chars | 3.9 s + 3.9 s |
| ANTH/SUST 335, short paper | 65 items | 2 sources, 15,881 chars | 2.3 s + 4.3 s |
| ECON 321, chapter 3 homework | 45 items | 1 source, 1,374 chars | 3.7 s + 4.3 s |

Every request answered 200; the largest file read was 3 MB. Outside pages (boards, articles) were not
part of this probe.

**One run in the app itself (Review First, same day):** ECON/WGSS 361 final project presentation, a
file-upload page. The app read the course tree through the tab (183 items), placed the item by its
address, sent a 2-source package (19,689 chars: the item's instructions and the syllabus), and built
a deck, a script and a paper. Scorecard: find, classify, ground, write (12/12 requirements), render
(148/148 items intact), status and safety all PASS; nothing was typed, submitted or saved; the tab
the run opened was closed. Two things this run does not show: the outside-page steps (this item
links none), and the model's writing (not judged).

**The set is now 23 cases.** In the eval the 8 regression cases run through the fallback lookup on
purpose (owner condition 2), but in the product the same courses now go course-first, because their
portal has a connector. Three of the ECON 320 cases were therefore copied as course-first cases
(`econ320-cf-*`: same saved pages and sheets, plus the saved course snapshot; three, so that course
stays under half the set). Course-first is not worse than the fallback on them:

| Case | Recall, fallback | Recall, course-first |
|---|---|---|
| whole-course reflection (discussion) | 50% | 50% |
| question of the week (discussion) | 50% | 50% |
| final project presentation | 63% | 83% |

Whole set of 23: context 2/23, mean recall 76%, noise 2%, delivery 22/23 (landed 97%), no call over
the budget.

**A rule tried and not kept.** Two of those copies and both ECON/WGSS 361 papers ask about the course
as a whole or "the readings so far". A rule that added up to two documents from each of six units
spread across the term was run on the whole set: recall 76% → 77%, noise 2% → 8%, two cases gained
a noise failure (long readings filled the package; one false trigger from a module description).
Reverted. What a kept version needs: a trigger taken from the assignment's own instructions only, a
size cap per added document, and the course's own lecture decks before readings (most of the readings
it picked were scans with no text). This is the first item for the error-analysis round.

The owner has not confirmed the sheets.

### The student's own part of a split, 2026-12-11 (23 cases)

Owner rule: course facts are found, not asked (decisions.md). Three ECON/WGSS 361 cases split the
class (group lists, a reading "assigned to" a list of students) and write each student's question
beside their name on a shared board. Before, the package held every group's board and never said
which was the student's; in module 10 another student's 128,000-character reading filled the package
and pushed the syllabus out.

Change: `portal/course/student-share.ts` (general rules, no site named) plus one sheet field, `studentOwn`
(the package must mark that source as the student's; a miss is `share-unmarked`). The sheets changed
with the code, so this is not a pure before/after: three sources gained the `studentOwn` check, and
the module 7 case was corrected to a video reflection (it had been saved as a written reply by
mistake).

| | Before | After |
|---|---|---|
| Whole set: mean recall · noise · delivery | 76% · 2% · 22/23 | **77%** · 2% · 22/23 |
| ECON/WGSS 361 (8 cases) mean recall | 79% | **82%** |
| Module 10 reflection: recall | 71% (syllabus and 3 requirements cut out) | **94%** (13/13 requirements) |
| Module 4 and 7 reflections: the student's board marked | no (first run with the check: `share-unmarked` ×3) | yes, by list and by the line written to the student |
| Largest single call | about 41,964 tokens | about 27,774 tokens |
| `requirement-missing` cases | 7 | 6 |

In all three cases the one source still missing is the student's assigned reading: a scanned file or
an outside page that was never saved. A first attempt read the name from the page's visible text and
found nothing (the account menu is hidden until opened); the name is now read from the container
around the sign-out control, hidden parts included. Live, read-only (2026-12-11): the same script
run in an open portal tab returned the menu, and exactly one name in it is the one the saved group
lists name. The whole step has not yet been run live inside the app.

### Outside pages: found, saved, and read in the right order, 2026-12-11 (23 cases)

Follow-up to the section above, same day. Checking what the eval had never saved showed four more
general gaps, each fixed with a rule and a synthetic regression case:

- **Other students' boards used up the limit of outside pages.** Six group boards filled the limit
  of 8, so the link to the student's own assigned reading was never opened. Now the selection lists
  up to 24 links, the student's part is read first, other students' boards are *not opened* once the
  split is certain (the student is named with more than a first name, or their own board holds a
  line written to them), and only pages actually opened count toward the limit of 8.
- **A board embedded in the instructions was not followed.** Descriptions that only embed their
  board (a frame, no link) yielded no link; frames are now links to what they show.
- **The portal's own wrapper page hid the board's address.** An address on the course's site that
  carries a whole outside address in a parameter is now read as that outside address.
- **One page packed twice, and a web-search link read as material.** A page reached through two
  addresses is kept once (nine in ten lines shared); a search-results address is not material.

Then 29 public outside pages the courses link were saved read-only into the private set (articles,
video pages, five boards), and the sheets were updated to check them (module 4's assigned reading,
the boards of modules 8 and 12 and their question; the modules' films and resources as acceptable).

| | Start of day | After `student-share` | Now |
|---|---|---|---|
| Whole set: context pass | 2/23 | 2/23 | **3/23** |
| Whole set: mean recall · noise | 76% · 2% | 77% · 2% | **78% · 2%** |
| Delivery pass | 22/23 | 22/23 | 22/23 |
| ECON/WGSS 361 (8 cases) mean recall | 79% | 82% | **86%** |
| Module 4 reflection | 92% | 93% | **100%** (first full pass of a recording case) |
| Modules 7 · 8 · 10 · 12 reflections | 93 · 82 · 71 · 67% | 92 · 82 · 94 · 67% | **92 · 92 · 94 · 77%** |
| `not-captured` cases | 8 | 8 | **3** |
| Largest single call | 41,964 tokens | 27,774 | **26,055** |
| Outside pages not opened because they are other students' | 0 | 0 | **12** across 3 cases |

What is still missing in every reflection case is one thing: the scanned readings (text recognition
is being built). Module 10 also carries two boards from another course that its module links by
mistake (11,000 characters of real noise, under the limit; one case, no rule built). The three
remaining `not-captured` cases are a homework set's plot images, a course home page and a sign-in
app, none of them outside reading.

### Scanned readings read; rules before readings; readings share the room, 2026-12-11 (24 cases)

Local text recognition was merged and run on the real scans. Its first whole-set run *lowered* the
score (recall 78% → 74%, ECON/WGSS 361 86% → 72%): a recognised chapter is 50,000–115,000
characters, three of them fill the package, and the syllabus (packed last) fell out with the
rules it holds. Fixed generally, each with a synthetic regression case:

- **Rules before readings.** The syllabus is one bounded document; readings are unbounded. It is
  now packed after the boards and before the material.
- **Readings of one rank share the room.** When a unit's readings do not all fit, each gets a
  share (short ones whole, long ones as whole passages from start, middle and end) instead of the
  first taking everything; the last are dropped only when a share would be under 4,000 characters.
- **A scan whose only text layer is a stamp.** One reading carried the same two-line library stamp
  as text on each of its 17 pages and nothing else, so it was judged a text PDF and reached the
  model as 17 stamps. Lines that repeat on at least half the pages are page furniture; a page with
  nothing else is a picture page. Over the 101 saved PDFs of the four courses the rule changes
  exactly 6 files (3 readings, each listed twice), all scans; no text PDF changes class.
- **A reading named by its title alone.** A live run of the final project (side session, Review
  First) packed only the instructions and the syllabus: the instructions name a reading by title,
  the course lists it as "Title - Author (25 pp)" and "“Title” by Author". A part of a listed title
  (between " - ", " by ", ": " or in quotes, 3+ significant words) now names the work.
- **Recognised scans are saved for the eval** (`<app data>/eval-ocr-cache`, by file content and
  engine version), so a whole-set run is back to about 80 s from about 550 s.

**How good is the recognised text.** Checked against a second, independent reader (the one built
into macOS) on the 10 real scans the eval read (7–33 pages each, 205 pages): word agreement
96.4–99.7% per file (8 of 10 at 98.6% or more); every asked page was read; 48 of 50 anchors taken
from the second reader are found in the app's text. The sheets' anchors for the scanned readings
come from that second reader, not from the app's own output.

Sheets changed first: the scanned readings have anchors (15 sources in 7 sheets); module 8's four
chapters are four sources; the final project has a course-first copy (`econ361-cf-final-project`,
set of 24) and its unnamed framework reading moved from expected to acceptable.

| | Before (23 cases) | Recognition alone | Now (24 cases) |
|---|---|---|---|
| Whole set: context pass | 3/23 | 2/23 | **5/24** |
| Whole set: mean recall · noise | 78% · 2% | 74% · 2% | **81% · 2%** |
| Sources arrived · requirement lines arrived | not reported | not reported | **67/113 (59%) · 206/221 (93%)** |
| Delivery pass | 22/23 | 22/23 | 23/24 |
| ECON/WGSS 361 mean recall | 86% (8 cases) | 72% | **91%** (9 cases) |
| Modules 4 · 7 · 8 · 10 · 12 reflections | 100 · 92 · 92 · 94 · 77% | — | **100 · 92 · 93 · 100 · 100%** |
| Final project, course-first | not in the set (live: 2 sources) | — | **95%** (3 of 4 sources) |
| Largest single call | 26,055 tokens | 41,805 | 42,178 (budget 50,000) |

The report now gives sources and requirement lines apart: requirement lines mostly sit on the
assignment's own page, so the pooled recall hid that **4 in 10 expected sources still do not
arrive** (ECON 320 32%, ANTH 36%, ECON/WGSS 361 71%, ECON 321 100%).

What is left in ECON/WGSS 361: module 7's two readings total 200,000 characters and module 8's four
chapters 200,000, more than one call holds, so one source in each arrives in part (a limit of the
free key's budget, not a lookup fault); the final project's "frameworks we've covered in class"
(Module 2 slides) and both papers' "readings so far" are not named by title — the open
whole-course rule. Recognition is English only, at most 60 pages or 3 minutes per file; 24 of the
34 real scans have not been through it (their cases do not select them).

### Messy-format stand-in, first whole-set run, 2026-12-11 (24 cases)

`npm run eval -- --messy` (roadmap A2): every free-text stand-in answer carries markdown (heading,
bold, italic, bullets, numbered steps, a link), curly quotes, an em dash, an accented letter and
inline LaTeX, each with its own probe token, and four rule checks read what landed. Default mode
is unchanged by the merge (24 cases · context 5/24 · recall 81% · delivery 23/24).

| | Default stand-in | Messy stand-in |
|---|---|---|
| Delivery pass | 23/24 | **3/24** |
| Mean landed (content) | 97% | 97% |
| Cases with markdown left as visible text (`format-leak`) | — | **20** |
| Cases with lists and paragraphs merged (`structure-lost`) | — | **10** |
| Probes missing · characters altered | — | 0 · 0 |

By target (every landing of a formatted part): rich-text editor 9 of 9 leak markup; `.pptx` 48 of
48 leak; `.docx` 12 of 12 leak **and** lose structure (a whole section, line breaks included, goes
into one paragraph); `.md` and `.txt` files and plain text boxes are clean. Nothing is cut and no
character is damaged. LaTeX arrives literal everywhere (recorded, not judged: whether math is
rendered is a product choice).

**One root cause (bucket D), 20 cases:** the app has no step that turns the writer's markup into
the target's own formatting. `writeRichText` writes it as plain text nodes; the `.docx` builder puts
each section into one run; the `.pptx` bullet and notes builders pass it through. The plain
markers hid all of it. The fix is one capability — read the writer's markup once into paragraphs,
headings, lists, emphasis and links, then render that per target (editor nodes, Word paragraphs and
runs, slide paragraphs and runs, clean text for plain boxes) — not three patches.

### Scorecard checks merged: what the whole set caught (2026-12-11)

The two in-run checks (named material missing from the package; a reference that matches no sent
source) change what the app does with a reference: one that matches nothing sent is kept off the
References and listed for the student. Whole set, plain stand-in answers:

| Build | Context pass | Mean recall | Delivery pass |
|---|---|---|---|
| Before the checks | 5/24 | 81% | 23/24 |
| Checks merged | 5/24 | 81% | 21/24 |
| Reference rule fixed | 5/24 | 81% | 23/24 |

The two lost cases (a short paper and a reflection paper, two courses) shared one cause, bucket D:
the stand-in's second reference names the syllabus title-first with no author, the syllabus's
listed name is mostly numbers (a course number, a year, a file prefix), and the rule dropped
numbers when it compared the words before the year with the source's name — so a correct reference
to a sent source was removed. The rule now counts every word written there, and a reference with
nothing in the title's place ("ECON 210 Syllabus. (2026).") is matched on those words against the
source's listed name (three or more, 80% as a phrase). Messy mode is unchanged (3/24).

### Markup rendered per target (2026-12-11)

The one root cause of the messy run is fixed as one capability. The writer's text is read once
(markdown-it; math, money and asterisks inside words kept literal; raw HTML is text) into blocks and
runs, and each target renders them: a rich-text box gets its own elements built node by node, a
Word file gets paragraphs, real lists, links, tables and bold/italic runs, a slide gets runs (a
link's address follows its text), speaker notes get paragraphs. A plain box, `.md` and `.txt` take
the text as written. If the structure does not hold every letter and digit of the source, the text
is written unchanged.

Whole set, 24 cases:

| Stand-in answers | Delivery before | Delivery after |
|---|---|---|
| Plain | 23/24 | 23/24 |
| Messy (markdown, lists, curly quotes, LaTeX, a link) | 3/24 | 23/24 |

Format checks after, messy run: 231 landings of formatted parts (Word 120, slides 64, `.md` 36,
rich-text boxes 8, `.txt` 3) — probes missing 0, structure lost 0, markup leak 0, characters
altered 0. LaTeX is literal in all of them (recorded, not a fault). The one case still failing
delivery is the checkbox homework, unrelated. Context scores did not move (5/24, recall 81%).
Synthetic set 7/7 in both modes. Evidence level: unit + whole eval set on saved real pages; not yet
seen in a live editor (editors that keep their own document model may re-read the box differently).

Still open in the rule: a book chapter cited by the book's title reads as a title mismatch (the
write stage fails and the reference is kept off); a reference the student names in Refine is not
verified. Neither appears in the eval set yet — each needs a case before the rule is changed.

### The course so far; a work named by a name alone (2026-12-11, 24 cases)

The largest context loss left was material the instructions point at without a title: "the readings
so far", a final project or paper on the whole course, a reading called by its author's name. Two
selection rules, both from the course's own structure (no keyword decides anything):

- **A work named by a name alone.** A listed document whose title carries names ("Name - Title",
  "Title by Name and Name") is picked when the instructions write every name of it, capitalised as
  in the listing and never as an ordinary lower-case word, and that name stands on one listed work
  only. Two names written together name their joint work, not each one's solo work.
- **The course so far.** When the assignment has no teaching unit of its own (a course-level paper
  or project), or its package holds almost no teaching material (under 1,500 characters apart from
  instructions, rubric, syllabus and boards), the documents of the counted units (Week 1…, Module
  1…) up to the assignment's place are listed, nearest unit first, and added **whole** in whatever
  room is left after everything else — shortest first, so the most documents fit; one that does not
  fit is left out, never cut. The count comes from the modules' own titles; a listing given newest
  first is read in its own direction; a title with a slip in it takes its number from its
  neighbours. This rank is below every other and never displaces a pick.

Whole set, same 24 cases, before → after:

| | Before | After |
|---|---|---|
| Context pass | 5/24 | 8/24 |
| Mean recall | 81% | 84% |
| Sources arrived | 67/113 (59%) | 79/113 (70%) |
| Requirement lines arrived | 206/221 (93%) | 209/221 (95%) |
| Mean noise share | 2% | 2% |
| Delivery pass (plain and messy) | 23/24 | 23/24 |
| Largest single call | about 42,200 tokens | about 42,200 tokens (budget 50,000) |

Cases that moved (none fell): ANTH 335 short paper 0.79 → 1.00 (passes), ANTH 335 writing exercise
0.60 → 0.80, ECON/WGSS 361 paper 1 0.76 → 1.00 (passes), paper 2 0.84 → 0.95, final project
(course-first) 0.95 → 1.00 (passes). Synthetic set 7/7.

The first attempt at these rules scored **lower** than before (context pass 4/24, noise 6%) and
was not kept as it stood; the whole set named four faults, each fixed as a rule and not for its
case: a name standing on two listed works brought an unrelated one (now: one work only); a unit
whose only document was the assignment's own handout counted as "the unit has material" (now: the
assignment's own instruction documents do not count); an assignment's description counted as
teaching material (now: activity items never do); a line break before a name hid it.

What the set still showed after this change, by root cause:
- **A page that only points at its document (ECON 320, 3 course-first cases).** Fixed next: see
  "A page that only points at its document" below.
- **A topical pointer** ("the three pieces on …", "the ethics readings"): 3 sources in the ANTH
  writing exercise, 1 group in paper 2. Not a name and not a unit; needs the unit's own topic
  line, not keywords.
- **Units larger than one call** (modules 7 and 8): unchanged.
- **Requirement lines in the homework tool** (ECON 321, 5 lines) and the checkbox delivery: unchanged.

### A page that only points at its document (2026-12-11, 24 cases)

Root cause (bucket A), seen in every ECON 320 course-first case: a week's page in the course is a
few hundred characters — a line of text, a video link and a link to the lecture deck on a document
host. The course-first step read the page and stopped there. Two rules:

- **A read page brings the documents it points at.** Links and frames in a read page's own markup
  whose address is itself a document (a file, a shared-document link the app can fetch as a file)
  are read and sent under the page's title and the link's text; at most three per page. A link
  that is not a document (a video, a site) is not followed. For the assignment's own unit the full
  reading ladder is used; for the course so far the decks are fetched as documents only — no tab
  is opened for them — and each one read is saved with the course, a failed fetch is not saved and
  is tried again on the next run.
- **A document named after an activity is that activity's handout.** When a document's name
  carries the whole title of one of the course's assignments, discussions or quizzes ("Final
  Project Instructions & Grading Rubric" for the upload folder "Final Project"), it is
  instructions for that work, so it does not count as teaching material when the step asks
  whether the package holds almost none. Without this the unit's project guide (10,000
  characters) looked like material and the course so far was not added.

Whole set, same 24 cases:

| | Start of the day | After "the course so far" | After this change |
|---|---|---|---|
| Context pass | 5/24 | 8/24 | 11/24 |
| Mean recall | 81% | 84% | 89% |
| Sources arrived | 67/113 (59%) | 79/113 (70%) | 90/113 (80%) |
| ECON 320 sources arrived | 12/37 | 12/37 | 23/37 |
| Mean noise share | 2% | 2% | 2% |
| Delivery pass (plain and messy) | 23/24 | 23/24 | 23/24 |
| Largest single call | about 42,200 tokens | about 42,200 | about 42,200 (budget 50,000) |

Cases that moved (none fell): the three ECON 320 course-first cases, 0.50 → 1.00, 0.83 → 1.00 and
0.50 → 1.00; all three now pass context. Their packages grew to about 41,000 tokens (the whole
term's decks), still inside one call.

Eval data: four of the course's fourteen decks had never been opened by the click-navigation
capture, so the first run of this change reported them as not captured. They were saved with a
read-only fetch of the public links (the same request the app makes; no sign-in), into the ECON 320
capture (`capture.before-linked-docs.json` is the index before that).

Still failing context, 13 cases, by root cause: the click-navigation regression cases (ECON 320 ×5
and one ECON/WGSS 361: the fallback path, kept as the regression set); requirement lines inside
the homework tool (ECON 321 ×3); units larger than one call (modules 7 and 8); topical pointers
("the three pieces on …", "the ethics readings": ANTH writing exercise, paper 2).

### Works listed by two words of their titles (2026-12-11, 24 cases)

An instructor's list in brackets — "the three pieces on religion (climate change and religion,
sacred groves, the Balinese subak system)" — names three listed readings by neither title nor
author. Rule kept: a bracketed list of short phrases names works when **every** item carries two
adjacent significant words of a listed title that stand on one listed work only (and on no
module's title), each item a different work.

| Version | Context pass | Sources arrived | Noise | Kept |
|---|---|---|---|---|
| Before | 11/24 | 90/113 | 2% | |
| Any such word pair anywhere in the instructions | 9/24 | 91/113 | 4% | No |
| Only a bracketed list whose every item resolves | 11/24 | 92/113 | 2% | Yes |

The loose version was measured and dropped: a topic mentioned in passing ("climate change",
"economic policy") stands on one listed title often enough to bring a 20,000- or 70,000-character
reading nobody asked for (one case 40% noise; another lost ten lecture decks to the room it took).
A whole list that resolves item by item is not chance.

One case moved: the ANTH writing exercise, 0.80 → 0.93 (all three listed pieces arrive whole). Its
six named readings now total more than one call holds, so the two longest arrive in part and one
of them no longer meets its anchor count: the "larger than one call" cause, not this rule.
Delivery unchanged (23/24 plain and messy); synthetic 7/7.

### What the page says only to assistive technology (2026-12-12, 24 cases)

Whole set, offline, same sheets. Each row is the set after that change.

| Change | Context pass | Requirement lines | Noise | Delivery (plain / messy) |
|---|---|---|---|---|
| Before (after the prepared-answers fix) | 14/24 | 209/221 | 2% | 24/24 / 24/24 |
| Descriptions named by `aria-describedby` / `aria-details`; page instructions on pages with per-question submits (`40a12f3`) | 15/24 | 210/221 | 2% | 24/24 / 24/24 |
| Opacity does not hide page instructions | 15/24 | 210/221 | 2% | 24/24 / 24/24 |
| Question blocks without per-question submits (the fields' common container) | 16/24 | 212/221 | 2% | 24/24 / 24/24 |
| A description named by the `figure` itself (`5fcfedd`) | 17/24 | 214/221 | 2% | 24/24 / 24/24 |
| Step-by-Step scope, a "next" that saves, the ask for the question | 17/24 | 214/221 | 2% | 24/24 / 24/24 |
| Course-so-far room goes first to documents that share the assignment's topic words (see below) | 18/24 | 214/221 | 2% | 24/24 / 24/24 |
| The fallback path's package: sources as saved, not cut to 8,500 characters (see below) | 21/24 | 219/221 | 2% | 24/24 / 24/24 |
| …and another unit's material not offered by word match | 22/24 | 219/221 | 0% | 24/24 / 24/24 |

The second row moved nothing on its own: the two pages it was meant for have no per-question
submit control left, so the instructions were never collected there; the third row's rule is what
reads them once they are. Largest single call unchanged (about 80,500 tokens of the 100,000
budget). The seven requirement lines still missing are all in the click-navigation cases.

**Readings pointed at by topic (same day).** Paper 2 asks for "the ethics-focused readings of this
course": no title is named, and the room left for the course so far was filled shortest first, so
the two long readings on the topic that have text stayed out. The course-so-far documents are now
scored by the words their own title or their unit's title shares with the assignment's
instructions in the course (not the page's text), each word counting by how few of the course's
documents carry it (`course-select.ts` `topicShareOf`); the room goes to the highest score first,
then the shortest. Sources arrived 95/113 → 96/113, context pass 17/24 → 18/24, no case lost,
largest call about 81,800 tokens. **Still failing context: the six click-navigation regression
cases only** (ECON 320 ×5, the final project) — every course-first case passes.

**The fallback path's package (same day).** The six click-navigation cases shared one cause: the
lookup by navigation gave the writer a course block of 8,500 characters in all, and saved at most
14,000 characters of any source — limits from before the free key's real limit was measured — so
every deck arrived in part (2 of 5 marks). The block now has the measured package budget
(`FALLBACK_WRITER_BLOCK_CHARS` = `COURSE_PACKAGE_CHAR_BUDGET`) and a source is saved as the
reader read it (60,000). Sources arrived 96/113 → 105/113, requirement lines 214 → 219 of 221,
context pass 18/24 → 21/24. One passing case then failed on noise: a discussion naming
"Module 10" got a whole "Week 6" deck the word match had always picked (it used to be a sliver).
When the assignment names numbered units, a saved source whose title carries another number is no
longer offered by word match (`offNamedUnit`; sources with no number stay) → 22/24, noise 2% → 0%.
The helper calls (ranking, judge) are neutral stand-ins in the eval, so this measures the rule
path only. **Still failing context (2): both final projects of the click-navigation set**, and neither can
pass from what is saved: `econ361-final-project` holds its entry page only (the course lookups
were never captured for it), and `econ320-pm-13-1` was captured through the rule lookup, which
never opened the upload folder whose text names the weeks the project draws on. Both have a
course-first twin that passes (`econ361-cf-final-project`, `econ320-cf-pm-13-1`) — the path the
app takes on this portal. They stay in the set as the fallback's regression cases; passing them
needs a new read-only capture of those two lookups.

### First Canvas cases (2026-12-12, 26 cases)

Two cases from the local open-source Canvas (invented course, docs/live-testing.md "Canvas test
bed"): a paper handed in as a file (`canvas-hist210-paper`: handout, rubric, two readings, stated
format) and a discussion with a classmate's post (`canvas-hist210-discussion`). Pages were captured
through the app's own signed-in tab, the course's data saved once with the read-only probe, helper
calls recorded once with the free key. Sheets drafted from the seed, before any run was scored.

| | Context | Delivery |
|---|---|---|
| Paper, first run | 5/5 sources, 9/9 lines | 12/13 parts: one stand-in citation dropped |
| Discussion, first run | 3/3 sources, 4/4 lines | 0: "clicked Reply but no text editor appeared" |
| Both, after the two fixes below | pass | pass |

Both misses were the eval's own (the saved state and the stand-in), not the product's. The live
discussion run has its own, different gap — the page read before its thread was drawn — which a
saved page cannot show and which is fixed and checked in the transport self-test instead:

- **A frame its page's script wrote** (a rich-text editor's) is reported under its page's own
  address by a browser that reports frame addresses. The capture saved it as a frame to fetch, so
  the replayed after-click page had no editor. Such a frame now has no address and goes back by
  its place (`frameOwnAddress`, `bench/course-capture.ts`); states saved earlier are read the same
  way.
- **The stand-in cited a listed title of two own words** ("Final Paper Handout": "final" is a
  version word). The reference check traces such a title only in the shapes a real reference takes,
  not in the stand-in's line. The stand-in now asks the product's own check which listed titles it
  can cite (`eval/stand-in.ts`).

Whole set, tree `20c9bba` (the structural safety floor merged): **context 24/26, delivery 26/26**
in all three modes (plain, messy, typing on saved saving pages); sources 113/121, requirement lines
232/234. The two context failures are the same two as before (`econ320-pm-13-1`,
`econ361-final-project`). The 24 earlier cases are unchanged by the safety floor.

### A typed-text Canvas case (2026-12-12, 27 cases)

`canvas-hist210-response`: an assignment the course data says is handed in as typed text, 300 to
400 words, whose editor opens only after a button no word rule knows ("Start Assignment"), with a
comments box beside the editor. The capture asked the task chooser for that control as a run does,
clicked it through the Review First gate and saved the editor state as the chooser's pick
(`ItemAct.by`); the eval answers the chooser's request from that saved pick
(docs/quality/process.md §0 "An editor the task chooser opens"). Sheet drafted from the seed before
the run: three sources (the assignment, the ledger, the week's lecture notes), four requirement
lines, one rich-text field written and the comments box left empty.

First run: context 3/3 sources and 4/4 lines, delivery 1/1 landed in the editor, comments box empty.
Whole set, tree `03638bd`: **context 25/27, delivery 27/27** in all three modes; sources 116/124,
requirement lines 236/238; the two context failures are the same two (`econ320-pm-13-1`,
`econ361-final-project`). The 26 earlier cases are unchanged.

One capture of this task failed first, and the reason is a product gap, not the eval's: an earlier
test fill had left the editor's own auto-save entry in the browser profile, so the portal opened a
"restore auto-saved content?" dialog over the editor and no place to write was seen. A second run
of a Review First task the student did not send meets the same dialog; today the piece is then
prepared for pasting (safe, but not in the editor). Recorded in docs/decisions.md as an open
pattern: a dialog the page opens over itself.

### First Moodle cases (2026-12-12, 29 cases)

Two cases from the local Moodle test bed (the invented course of the Canvas test bed, same seed
texts, so the Canvas sheets are used as drafted): `moodle-hist210-paper` (a file hand-in with a
handout, a rubric and a stated format) and `moodle-hist210-discussion` (a forum with a due date and
one classmate's discussion; the editor saves drafts while typing, so the target is the draft file).

First score, before any fix: paper — sources 4/5 (the first week's reading missing: the course has
two counted weeks and the whole-course rule needed three), lines 9/9, delivery passes; forum —
sources 2/3 (the classmate's post is on the discussion's own page, one link from the forum's),
lines 4/4, delivery passes. Both gaps were fixed generally (docs/decisions.md "Moodle, first runs":
two counted units are a count; a forum's posts are read by the reader). After: both cases pass
context and delivery.

Whole set: **context 27/29, delivery 29/29** in all three modes; sources 124/132, requirement lines
249/251; synthetic 19/19. The two context failures are the same two (`econ320-pm-13-1`,
`econ361-final-project`); the 27 earlier cases are unchanged. In a `--type-on-saving-pages` run the
forum case first failed delivery on a "subscribe" checkbox beside the editor: on an open-writing
sheet that mode now counts the page's text fields only.

Not in the set: the typed-text assignment. Moodle does not say how an assignment is handed in
before something is handed in, the run opens its editor through the task chooser as a form step,
and the capture mirrors only the writing path's click.

### A Canvas quiz case (2026-12-12, 30 cases)

`canvas-hist210-quiz`: the local Canvas's classic quiz with its attempt open (a test student of its
own; the attempt was opened through Canvas's API as test setup), five questions on one page — a
choice, a one-word answer, true or false, a number, a short essay. The page was saved read-only.

First score: context passes (sources 2/2: the questions and the reading they are about; lines 5/5).
Delivery, against a sheet that expected the answers in a file: the five answers landed whole in the
page's five controls. The reason is the measure's, not the app's: live, Canvas sends each answer a
moment after it changes and shows no sign of it beforehand, so only the save watch sees it (the
request is held, the field put back, the answers prepared in a file — seen live). A saved page sends
nothing. The sheet's target is therefore the page's own controls, with the reason written beside it:
offline the fill is measured on every kind of control; the hold is measured live and in the save
watch's own checks. Whole set: context 28/30, delivery 30/30 in all three modes.

Seen, not changed: the essay box is labelled by its field name, not its question (the question still
reaches the model with the block).

### Outline reader: entry kinds learned from the page, page-title placement (2026-12-17, 30 cases)

Code `211673d` + the `B6` change. Before: context 28/30, delivery 30/30, sources 126/134,
requirement lines 254/256 (failing: `econ320-pm-13-1`, `econ361-final-project`). Both cases now
replay their course's outline capture (the walk of the table of contents saved 2026-12-13/14), the
reader a portal with no connector gets.

| | Context | Delivery | Sources | Requirement lines |
|---|---|---|---|---|
| Before | 28/30 | 30/30 | 126/134 | 254/256 |
| After | **29/30** | 30/30 | **133/134** | **256/256** |

- `econ320-pm-13-1` passes (sources 7/7, lines 23/23, noise 1%): the task is known to the checklist
  under a name and address its table of contents does not carry; it is placed by the title of the
  page it opens, in the workshop week, and the 15 weekly to-do lists and the quizzes are no longer
  named or packed as material.
- `econ361-final-project`: lines 16/16, sources 3/4. The lecture slides (web components, read as
  empty before) now arrive for modules 5–12; `mod2-slides` is missing because the saved capture
  never opened that page (run-side `not-captured`: 24 addresses the current reader asks for). The
  case needs a new read-only capture of the walk, not a product change that can be seen offline.
- No other case changed. Run-side codes: `not-captured` 7 cases (as before), `cassette-miss` 3
  before the ECON 320 helper reply was recorded again, 2 after.
- Synthetic set: all pass.

### The student's study notes in the package (2026-12-17, 30 cases)

`S4`: the notes a student kept for assignments in Study, and the entries they starred, arrive as
the last source of the course material (kind `student-notes`, never cited). No case in the saved
set has notes, so the measure here is that nothing moved:

| | Context | Delivery | Sources | Requirement lines |
|---|---|---|---|---|
| Before | 29/30 | 30/30 | 133/134 | 256/256 |
| After | 29/30 | 30/30 | 133/134 | 256/256 |

The synthetic set gains `syn-course-first-study-notes` (a case may now carry `studentNotes`, put
into the Course Brain before it runs): the whole-course note and the note about the task arrive,
the note about another module does not; 20/20 context and delivery.

### `B6` closed: the final project re-captured, the course read by topic (2026-12-18, 30 cases)

The ECON/WGSS 361 outline walk was captured again, read-only, with the app on the current code
(`econ-wgss-361--outline-b6-2`; the case points at it, helper replies recorded once with the free
key). The new capture showed what the old one hid: `mod2-slides` was never a capture gap. The
final project has no unit of its own, so it reads the course so far, nearest unit first, 40 new
reads at most; Module 2 is the second-oldest of twelve, so its slides sat at place 48 of 52 and
were never read. The old capture only reached them because reads of pages it lacked did not count.

- **The topic is asked of the assignment's own page** unless that page is a menu (`pageIsMenu`,
  the rule naming already follows). The project's instructions are only on its hand-in page, so
  no document shared its topic and the order was nearest unit first alone.
- **The course so far is read in the order it is packed:** documents sharing the topic first,
  nearest unit first among equals. A read limit stops before off-topic documents, not before an
  early unit's on-topic ones. The Module 2 slides moved from place 48 to 18.
- **Packing goes in two tiers of topic:** a document sharing at least half as much as the most,
  then the rest, the shortest first within a tier. By score alone one 150,000-character reading
  filled the room (8 documents in, the slides out); with "shares it or not" only, `econ361-paper2`
  lost the two ethics readings its instructions point at.

| | Context | Delivery | Sources | Requirement lines |
|---|---|---|---|---|
| Before | 29/30 | 30/30 | 133/134 | 256/256 |
| After | **30/30** | 30/30 | **134/134** | 256/256 |

The same in `--type-on-saving-pages` and `--messy`. Noise per case unchanged. Synthetic 20/20.
Regression cases in `course-so-far.test.ts` (page text asked unless a menu, read order by topic,
the top tier shortest first; the last fails on score-only packing).

**Messy delivery, found on the way: 26/30 → 30/30.** All four presentation cases failed
`structure-lost, format-leak` in `--messy`, unrecorded since the PptxGenJS deck builder replaced
the hand-written one (Dec 13–15): speaker notes were read as one line of inline markup ("## "
stayed, lines were joined) and PptxGenJS writes a slide's notes as one paragraph. Notes are now
read as blocks (`notesPlainText`) and each notes page's lines are written as paragraphs
(`portal/deliver/pptx-notes.ts`). Regression: `pptx-notes.test.ts` builds a real PptxGenJS deck and
reads it back as PowerPoint does.

### The typed-text Canvas case lands in its editor again (2026-12-21, 42 cases)

`canvas-hist210-response` failed delivery (`wrong-landing`, `target-unfilled`): the app typed the
piece into the editor, and the sheet expected a draft file. The sheet had been changed on
2026-12-19, when Review First refused "Start Assignment". The writing chooser has been allowed to
press that control since 2026-12-20 ([decisions](../decisions.md)). The sheet is back to its first
target: one rich-text field written, the comments box empty. With the chooser's exception switched
off, the app drafts a file and the case fails.

| | Context | Delivery | Sources | Requirement lines |
|---|---|---|---|---|
| Before (tree `a595fa6`) | 42/42 | 41/42 | 171/171 | 318/318 |
| After (tree `59f0d62`, this sheet) | 42/42 | **42/42** | 171/171 | 318/318 |

The case also passes in `--messy` and `--type-on-saving-pages`; synthetic 20/20. The data-gap codes
are the same as before: `not-captured` on 7 cases and one `cassette-miss`, on cases that pass.

### Study cases from the owner's saved statistics course (2026-12-21, 9 study cases)

The four Fall 2026 courses saved on 2026-12-21 ([PLAN](../../PLAN.md) Bucket 2a) were read for eval
cases. One gives study cases: the statistics course's prep pages say what each quiz covers and teach
it, and the course lists an orientation quiz on its four orientation pages. Five cases, built by
`scripts/eval/build-past-course-study-cases.ts`: the orientation quiz, quizzes 3, 4 and 5 (one prep
page each) and the final (the three prep pages; the course no longer holds the earlier ones).
Expected topics are each prep page's own topic list (the orientation quiz's are a judgement, below),
chosen before any answer was recorded.

Recorded in house with no key: the Course Model's reading requests (7) and the question writer's
requests (7) went to Sonnet 5.5 stand-ins that saw only the request. An Opus stand-in wrote the answer
key blind: each question, its choices and its passage, never the writer's answer.

| | Cases | Questions kept / written | Anchors found | Keys right | Topics covered |
|---|---|---|---|---|---|
| The five new cases | 5/5 | 93/98 | 93/93 | 93/93 | 24/24 |
| Whole study set (tree `a33cece`) | 9/9 | 220/232 | 220/220 | 220/220 | 57/57 |

What the first pass found:
- Quiz 4's continuity correction was asked as a short answer ("which step…?"). The scorer read a
  question's concept title, stem, choices and explanation, not a written answer, so the topic counted
  as missing. A written answer now counts as a right choice does (`study-eval.ts`;
  `study-eval.test.ts` fails without it). The other four cases are unchanged.
- The orientation quiz's "Academic Honesty" was taken out of its sheet after the first pass: the pages
  name it only in how to hand in the statement, which the course reader skips by design. That quiz's
  own questions were not saved, so its four topics are a judgement, not the course's list.
- The blind key and the writer agreed on 78 of 93 answers as written. The other 15 were all short
  answers saying the same thing in other words (a list joined differently, "four" for 4). Each was
  read against its passage and judged right, and its key reworded to the answer's words. None was a
  real disagreement.

Why no new assignment case: the courses were saved at the end of term. The quiz pages show the one
attempt already used (the app leaves them flagged, nothing pressed); folders past their end date answer
"Not authorized" and the course data no longer holds their instructions; the read does not open
discussions, by design. The three hand-in pages that still open (the feminist economics course) already
have cases from earlier saves. A draft run on a closed folder's page found the app writing a paper from a "Not
authorized" page (NOT-99). The first saved copies held damaged Word and PowerPoint files and grades on
two list pages; the courses were saved again the same day with both fixed, and the five cases rebuild
from the new save with the same content.

`npm run eval` on tree `a33cece`: study 9/9, context 42/42, delivery 42/42; `--synthetic` 20/20 and its
study case 1/1.

### A closed folder's error page ends the task (2026-12-21, 43 cases)

The statistics course's "Quiz #3 short answer upload" folder is closed after its end date: its address
lands on the school's "Not authorized" page, and the saved course data holds no instructions for it. On
main the app took the error page as the assignment and built a paper (4 model calls). The new case
`econ321-quiz3-upload-closed` expects the stop (`expectedOutcome: 'could-not-open'`): no answer call,
nothing landed, the task says it could not open the assignment. It passes with 0 model calls. The
synthetic `syn-closed-folder` is the same shape with the error page in Spanish.

For the case to see what a live run sees, the item tab now follows a redirect the capture saw. Two
existing cases start from an address the site redirected (`econ320-pm-13-1`, `econ320-cf-pm-13-1`, to the
week's checklist); both still pass, with the same observation codes as on main.

`npm run eval` on this change: study 9/9, context 43/43, delivery 43/43; `--synthetic` 21/21.

### An error shown at the asked address with an OK status (2026-12-21, synthetic 23 cases)

On the local Moodle test bed, a course hidden from students answers its activities' own addresses with
a one-line notice, status 200, no redirect; the closed-folder stop above did not catch it. Two synthetic
cases: `syn-error-in-place` (that notice in Portuguese, nothing in the course: the stop) and
`syn-closed-folder-described` (a closed folder whose module describes the paper: written from the
description). Both sheets list the error page's phrases in `notSent`, so its words in any model request
fail context. Without the new rule, `syn-error-in-place` fails (`unwanted-sent`, `open-mismatch`: one
request carried the notice); with the error page's words kept, `syn-closed-folder-described` fails
(`unwanted-sent`).

`npm run eval` on this change: study 9/9, context 43/43, delivery 43/43, and the new rule stopped none of the
private cases; `--synthetic` 23/23 (ten runs in a row) and its study case 1/1.

### An activity hidden from students, sent on to the course page (2026-12-21, synthetic 24 cases)

On the local Moodle test bed, an activity hidden from students in a visible course redirects to the
course page, which shows an alert above the course's other activities; neither check above caught it.
The task now stops when its address lands on its course's own home page. New synthetic case
`syn-hidden-activity`: that course page in Portuguese, listing another field report with its
instructions, nothing describing the task. Its sheet lists the alert and the other report's
instructions in `notSent`. Without the new rule it fails (`unwanted-sent`, `open-mismatch`: one request
carried the course page).

`npm run eval` on this change: study 9/9, context 43/43, delivery 43/43, and the new rule stopped none of the
private cases; `--synthetic` 24/24 (ten runs in a row).

### Model use against the free key's limits (owner condition 5)

**Measured 2026-12-12.** The free key's per-minute allowance was read from the provider itself: one
request of filler text far over any plausible allowance (about 400,000 tokens, no course or student
text) was refused with the limit stated — **250,000 input tokens a minute, on each of the two
models the router uses**. The cautious working budget (50,000 tokens a call, 160,000 characters of
course material) was a fifth of that. It is now **100,000 tokens a call and 320,000 characters of
material**, so the two package-carrying calls of one assignment still fit in a minute.
Whole set, before → after: context pass **11/24 → 14/24**, sources 92/113 → 95/113, noise share 2%
→ 2%, delivery 23/24 → 23/24, largest call about 42,200 → 80,500 tokens. The three cases that
passed are the ones whose readings were being cut (two ECON/WGSS 361 module reflections, the ANTH
writing exercise). Not known: the per-day input-token allowance (never reached). Seen in the app's
own logs on 2026-12-10: the writer model allows **20 requests a day** on the free tier, which
bounds real use to roughly ten to twenty assignments a day whatever the package size.

Measured, not assumed. Tokens are estimates (4 characters a token, 258 per image).

| Fact | Value | Source |
|---|---|---|
| Model input limit per call | 1,048,576 tokens | provider's model page |
| Free-tier quotas that exist, per model | requests/minute, requests/day, input tokens/minute, input tokens/day | the app's own rate-limit errors |
| Requests per day seen on this key, deep model | 20 | the app's own rate-limit error |
| Per-minute input-token limit | not published; read it in the provider console | – |
| Requests per assignment today | 1–12 (homework 4–12, writing 5–7, deliverables 3–7); deep-tier 0–2 | eval run |
| Largest single call today | about 6,600 tokens | eval run |
| All calls of one assignment today | up to about 37,000 tokens (a 16-question homework set) | eval run |

| Course as saved | Readable text | Scanned pages (no text) | Whole course, rough tokens |
|---|---|---|---|
| ECON 320 (22 pages + 15 linked decks/docs) | 145k chars | 0 | 36k |
| ECON/WGSS 361 (66 PDFs, 1,671 pages) | 1.67M chars | 822 | 420k text + 210k if pages go as images |
| ANTH/SUST 335 (32 PDFs, 501 pages, 3 decks) | 1.23M chars | 14 | 310k |

Conclusions for R2:
1. **A whole course does not go in a call.** One small course would fit; the other two are 6–12
   times a cautious per-call budget (50,000 tokens, `EVAL_CALL_TOKEN_BUDGET`) and would use most of a
   minute's allowance in one request. The course is read once and saved **on the student's
   computer**; each assignment's package is *selected* from it.
2. **Today's packages are far too small, not too big.** About 5k tokens a call is a tenth of the
   cautious budget. Sources are being cut (course-material cap 18,000 chars, per-document cap 35,000,
   excerpt cap 14,000) with room to send every source an assignment needs in full.
3. **Requests per day is the tight limit, not tokens.** At 5–7 requests an assignment and 20 a day
   on the deep model, selection must cost zero model calls (course position and what the
   instructions name, by rule), not one more model call per assignment.
4. **Scanned readings are a context gap of their own.** 34 of 66 ECON/WGSS 361 PDFs are images
   (book chapters, lecture slides); the text extractor returns nothing for them. Reading them needs
   page images (about 258 tokens a page) or on-device text recognition.
5. **The built-in PDF text reader loses text a standard reader gets.** Checked against a standard
   PDF library on the same files: for 11 of 32 ECON/WGSS 361 PDFs that do have text, the app's reader
   returned under a tenth of it; for ANTH/SUST 335, 1 of 32 (an assignment description: 681 of 2,614
   characters). It also stops at 35,000 characters a document (11 and 14 files are longer).
6. The eval report now prints requests and tokens per case and notes any call over the budget
   (`over-budget`, an observation, not a pass rule).

## Part 2 — Copy-paste baseline (roadmap M3) — is the app better than copy-paste?

The product bar ([goals](../product/goals.md)): beat a student pasting the assignment into a chatbot
— on quality *and* on total time including review. This file holds the method, the task set and the
aggregate results. Assignment text, outputs and grades are the student's data: they live in
`~/Library/Application Support/@copilot/desktop/benchmark/<task>/`, never in the repo.

## Method

For every task, two outputs (three where the student's own submitted work exists):

| Arm | How it's produced |
|---|---|
| **App** | The real pipeline on the real portal, Review First, nothing submitted (sweep → run). |
| **Copy-paste baseline** | What a student would paste — the assignment text as shown, the course name, "can you write my post?" — sent to the **same model the app used** for that run (dev harness `POST /bench/baseline`, app's own free key). Same model, so the gap measures what the wrapper adds: course material, requirement checks, voice. |
| **Student** (when it exists) | The student's own submitted post/answers, as a human reference. |

- **Blind grading.** Arms are shuffled into A/B(/C) with the key stored separately; a grader agent
  (Claude — a different model family from the Gemini writers) scores each against a rubric without
  knowing which is which. The owner spot-checks a sample.
- **Rubrics.** The instructor's rubric when the assignment has one; otherwise the type rubric below.
  Homework is scored objectively against the platform's graded answers.
- **Time.** Two numbers per arm, kept apart because only one can be measured by the app:
  - *Time to ready* (app arm only): the task's wall-clock from start to finish, read from the
    `speed` line of the task's scorecard (`.scorecard.json`; it comes from
    `quality/task-telemetry.ts`). The baseline arm has none: pasting is instant.
  - *Review minutes* (every arm): the owner's stopwatch from "open the output" to "ready to
    submit" — reading, fixing placeholders and facts, adding anything missing. Whole minutes,
    written down at the time, never estimated afterwards.
  The bar is ≤ 30 min, *time to ready + review minutes*, for the app arm; for the baseline arm,
  its review minutes.
- **Leakage guard.** The app learns the student's voice from their past posts; for a task whose own
  post exists, that post is held out of the voice samples.

**Discussion rubric** (1–5 each, /25): answers the question · course-specific · accurate · authentic
student voice · ready to post (no placeholders or leftover instructions).

**Decision per task type:** *go* when the app beats the baseline by ≥ 3/25 on average with no task
worse, and the time to ready plus review minutes is ≤ 30 min; otherwise *fix*, with the failing criterion as the next
scorecard line.

## Task set (12, chosen across types)

| # | Task | Type | Course / platform | Reference |
|---|---|---|---|---|
| W1 | Week 16 — biggest takeaway from the course | Discussion (whole-course) | ECON 320 · D2L | — (pilot) |
| W2 | Week 6 — real-world example of product differentiation | Discussion | ECON 320 · D2L | student's post |
| W3 | Week 13 — tourism and the environment | Discussion (personal + course) | ECON 320 · D2L | student's post |
| W4 | Week 15 — your final-project business idea | Discussion | ECON 320 · D2L | student's post |
| D1 | Final Project Presentation (deck + script) | Deliverable | ECON 320 · D2L + Google Doc spec | instructions |
| D2 | Final Project Presentation (deck + script) | Deliverable | ECON/WGSS 361 · D2L | syllabus + readings |
| H1–H6 | CH11 + five earlier chapter homeworks | Online homework (autosaving) | ECON 321 · WebAssign | graded answers |

Homework pages save answers as they're typed, so the app prepares answers in a file
(`browser/autosave-guard.ts`); scoring needs a benchmark solve of already-submitted pages — not built
yet.

## Results

| # | App /25 | Baseline /25 | Student /25 | Preferred | App time to ready | App review min | Baseline review min | Notes |
|---|---|---|---|---|---|---|---|---|
| W1 | 20 (21 with its subject line, which the export missed) | 15 | — | App, clear | — | — | — | Baseline: generic takeaway, template tone, "[Your Name]" left in. App: one arguable point grounded in course concepts; cites weeks as pasted module titles ("Week 7: Market intervention") — reads mechanical (B). Both on gemini-3.5-flash-lite. |
| D1 | 15 / 14 (two blind grades) | 16 / 17 | — | **Baseline**, slight / clear | — | — | — | Slide text only (the app's speaker script and real .pptx count toward time, not content). Both graders: the app skipped the strong-dollar *positive effects* and the *overall verdict* (wrote "mitigations"; the coverage check's word rule passed it as 13/13: wrapper); market-structure table contradicts monopolistic competition (B); credits "UHERO data" / "Chapter 3" with one reference listed (B); corporate headings ("Operational Architecture") (B). Baseline: chat preamble, "[Your Name]" placeholders, two business names, wrong exchange-rate direction. Both on gemini-3.5-flash-lite. First grade's "HTML entities" note was my extraction bug (deck is clean): fixed and regraded. Fix: multi-part/verdict requirements go to the judge; one automatic repair revision kept only if coverage rises; writer rules for theory consistency, source attribution, plain headings. |
| D1 re-run | 15 | 17 | — | Baseline, slight | — | — | — | After the fix (live, Review First, all stages PASS, 13/13 on the first draft, no repair needed): strong-dollar positives, negatives and verdict now each have a slide; reasoning 3 (was 2); plain section headings. Still behind on **research**: Section 2 asks for articles on tourism growth and the app has none (the course material holds none, and the reference check rightly drops invented ones), so References = textbook + an irrelevant *Wealth of Nations* (A: missing context). The baseline lists plausible-looking but partly invented references and is still marked up for it. One weak "positive" (cheaper domestic travel) (B). Same baseline graded 16/17/17 across three graders: ±1 grader noise. |
| D1 + open research | 16 | 16 | — | Tie (grader: baseline, slight) | — | — | — | Live run with free open-database research (OpenAlex + Wikipedia): 5 real papers with DOIs reached References (e.g. Bonham, Edmonds & Mak 2006, J. Travel Research), all stages PASS, 13/13. Grader: references "look real with DOIs" but some are cited for claims they don't support (a loco-moco paper for Windward geography; B, the writer attaches citations loosely); Section 2 (geography/culture/why popular) thin; strong-dollar direction still wrong for US travelers (B). The "wrong course title" deduction is a rubric error on my side: the portal's course name is "Introduction to Tourism Economics". |
| D2 | 17 | 14 | — | **App, clear** | — | — | — | Slide text only; live run, Review First, all stages PASS, 10/10. App: concrete focus (SEWA childcare co-ops tied to SEWA Bank credit for women artisans in Gujarat), real course concepts (social provisioning, critique of homo economicus, unpaid care), references = course text + syllabus, no placeholders. Weak: the Economy Harm Profile's "Identified harms & who is harmed" column was a bare heading (model returned an empty list, B; no check caught it), thin Step 2 research (outside search refused on the free key, A), an old "70% of 1.3 billion" poverty figure from the course text presented as current (B). Baseline: generic (no place/organization/source), "[Your Name]", chat preamble. Fix: empty labelled parts now trigger the one-time repair revision (unit-tested; not triggered live yet). |
| W2 | 16 | 18 | 17 | Baseline, slight (app last) | — | — | — | Student's own post held out of the voice samples. App grounded in the syllabus, a Week 2 to-do list, Week 1 and Week 13, **not Week 6** (A): the "named unit must be looked up" rule applied to deliverables only, and a saved 663-char Week 6 overview counted as covering Week 6. So the post leaned on an off-topic "Week 1 scarcity and choice" frame and a mismatched snorkel-vs-whale-watch example. Baseline: a real, specific example (Aulani) but marketing-brief tone and "monopolistic competition … truly stands alone" (B). |
| W2 re-run | **19** | 18 | 17 | **App, slight** | — | — | — | After four grounding fixes (live, Review First, all stages PASS, 4/4): the lookup now reads the Week 6 lecture page and its linked Google Slides deck (7,736 chars), and the post ties differentiation to monopolistic competition, less elastic demand and pricing power (course concepts 4, accuracy 5). Weak: a generic category ("boutique eco-resorts") instead of a named real-world example, explained in one sentence; stiff opener "I'm thinking about how the Week 6 lecture covers…" (B). Student and baseline arms got identical scores from two separate graders (17, 18), so grader noise is small here. |


## Decisions

| Type | Decision | Why |
|---|---|---|
| Discussion | — (2 wins: W1 clear, W2 slight after the grounding fix) | Wins come from the course's own material; the remaining gap is naming a specific real example (B). W3/W4 still to run. |
| Deliverable | — (1 win, 1 loss so far) | D2 won clearly on a concrete case + course concepts; D1 lost on research the free key can't do. Need more tasks before deciding. |
| Online homework | — (answer key built; ch3 23/29 right on three models, ch7 and ch11 limited by missing pictures) | In-house round above. Real-key run still needed for time to ready. |

## In-house model-tier round (2026-12-21)

Why: the question was whether the writer model is the constraint, with no paid key and no extra spend.
Method: the app's own requests were captured (`AUTOFILL_EVAL_HANDOFF_DIR`) and answered by Claude Haiku 5.5,
Sonnet 5.5 and Opus 5.5 helpers that read only the request and its response schema; the same 12 cases, the
copy-paste arm per model (with instructions pasted for Sonnet and Opus), and the earlier Flash-Lite outputs
were shuffled into one blind packet per narrative case and graded /25 by two graders (Sonnet and Opus
graders, labels hidden). Homework is scored by the answer key (`npm run eval:homework`), rescaled to /25.
The decision rule was fixed before grading (NOT-77): best = highest mean; a model holds quality when its
paired difference from the best is no worse than minus grader noise and its 90% paired bootstrap (10,000
resamples, seed 20261221) includes 0.

| Arm (mean /25) | 9 narrative cases | All 12 (homework from key) |
|---|---|---|
| Flash-Lite app | 14.3 | 12.5 |
| Sonnet 5.5 app | 19.4 | 17.0 |
| Opus 5.5 app | 20.3 | 17.6 |
| Flash-Lite paste | 2.1 | — |
| Sonnet 5.5 paste | 9.7 | — |
| Opus 5.5 paste | 10.9 | — |
| Haiku 5.5 paste | 2.4 | — |

- Grader noise: 1.95 points (mean absolute difference, 63 outputs).
- Best is Opus. Sonnet is 0.9 below on narrative cases (interval −2.4 to +1.0) and 0.6 below on all 12
  (−1.9 to +0.8): it holds quality. Flash-Lite is 6.0 below (−7.7 to −4.2): it does not.
- The app beats the paste arm on 9 of 9 cases at every model level. Caution: most paste replies decline
  graded coursework or short-change it, so the gap overstates a determined chatbot user.
- Haiku declined to write the app's posts, papers, decks and quiz fields (21 requests); only ch3 and ch7
  homework were answered (22 and 3 keyed parts right against Sonnet's 23 and 3). It cannot be scored as a
  writer here. Whether the production Haiku API declines the same way is untested.
- Homework: key scores are low on ch7 and ch11 for every model (3 of 23, up to 9 of 42) because the saved
  requests carry no pictures (`imageCount` 0) and figure-only options were skipped. Alike for all arms.
- Cost per student per month (NOT-77 usage model, list prices of 2026-12-21, every step on that model, output
  scaled by measured reply length: Haiku ×1.22 from 13 shared requests, Opus ×1.30 over 34 shared requests):
  Flash-Lite $1.00, Haiku $0.45, Sonnet $6.68, Opus $15.12.
- Pick by the rule: cheapest that holds quality is Sonnet 5.5 at $6.68 a month on every step. Haiku is not
  in the pick because it produced no scorable output on most cases.
- Trust in the stand-in: ranking across tiers and the app-versus-paste gap are usable; absolute scores,
  speed and Gemini behaviour are not. Helpers saw no images, prompts are tuned for Gemini, graders are Claude.
