# Product decisions log

What the product owner asked for, and why, distilled from the development chats (Gemini/Antigravity,
then Claude Code). Newest first. The rules that came out of this are in [AGENTS.md](../AGENTS.md);
add an entry here whenever a durable requirement is stated.

## 2026-12-15 — Zero-bloat self-tuning feedback loop & privacy boundary

Owner approved weaving a lightweight, closed-loop data recycling pipeline into existing modules so
future drafts improve in quality, speed, and token cost without adding heavy subsystems or leaving
the local device (`apps/api` remains parked until launch).

- **My Voice (`StyleVector` + 3-click controls):** `WritingVoiceStore` projects a numeric
  `StyleVector` (`avgSentenceWords`, `contractionRate`, `formalityScore`, `prefersPlainProse`) from
  existing local metrics and optional `preferences` (`length`, `tone`, `plainProse`), exposed via
  three clean segmented controls in `VoiceTab.tsx`. Preferences feed directly into
  `baseline-voice.ts`, `writing-style.ts`, `voice-engine.ts`, `deliverable-engine.ts`, and
  `dom-solver.ts`.
- **Optional Changes (`≥2` repeat-fix self-tuning carryover):** `TodayTab.tsx` offers 6 one-click
  critique chips above the Refine box (`Too long`, `Too formal / AI`, `More course material`,
  `Missed a requirement`, `Fix formatting`, `Add more detail`). When the same style critique is
  triggered on `≥2` distinct tasks of the same `taskType`, `WritingVoiceStore` automatically applies
  a local preference bias (visible and resettable in My Voice) so future drafts adapt without repeat
  re-prompting. In-app refinements compute `lengthDeltaRatio` in memory from blueprint word counts
  without keeping raw prose.
- **Background Autosave Route Memory:** When `TypingSaveWatch` catches a silent runtime save request,
  `CampusMemoryStore` persists the generalized `host + path` pattern (numeric, UUID, and opaque ID
  segments replaced with `*`; guarded to require `≥2` path segments and `≥1` literal segment so a
  false positive can never lock out an entire domain). On future runs, `detectAutosaveHold()` checks
  remembered routes first and skips live typing cleanly.
- **Sanitized, opt-in local engagement log (`engagement-log.jsonl`):** A single pure allowlist-only
  reducer (`quality/engagement-log.ts` `projectEngagementRecord`) records strictly fixed enums,
  booleans, and bounded numeric metrics with a 30-day rotating anonymous `installId`. Coursework
  text, raw voice samples, raw revision prompts, student identities, and school URLs are never
  written. Disabled by default (`engagementLogEnabled: false`), opt-in under Settings → Advanced
  with a plain-English disclosure and a `Clear local log` button. Zero network sync; `apps/api` stays
  parked until launch.

## 2026-12-13 — The outline reader on the real D2L: look first, two walks, one eval (plan B6)

Owner signed in to the app's own browser. Expected result and stop rules were written first.

- **Look 1 stopped the run, as meant.** With no click made, the reader listed five "Dismiss
  <announcement> from widget" controls on the course home page as the table of contents: script-driven
  icons, one per announcement. Clicking them would have dismissed the announcements. Fixed by
  structure, any language: an entry of a table of contents shows its own title (an icon named only
  for screen readers is not one; text placed off the page is not shown), and a script-driven
  control named after another link of its own list item is a command on that item. The click
  gate's item-command rule got the same widening (script-driven links, any wording): on D2L such
  a control read as "a link" and therefore as navigation.
- **Look 2.** The reader then found the course's contents page by itself: 20 entries, 19 units
  and the contents tool's own "Table of Contents" view. That entry is navigation in the same tree
  and saves nothing, but opened first it would have owned every item. Rule: a revealed link
  belongs to the narrowest view that showed it. The expected sheet was amended before the walk.
- **The walks (read-only).** ECON/WGSS-361: 20 clicks for 20 listed entries, 209 items in 20
  units, "Table of Contents" 0 items. ECON-320: 21 clicks for 21 entries, 84 items. After each:
  still signed in, the due list identical, everything read on the portal's own site, no warning,
  no outside tool reached.
- **The one eval: the two cases do not pass through the outline yet.** Whole-set number not
  obtained on the outline captures (the second case stalled the run); every case that ran before
  it passed (19 of 19). The two case files were put back, so the standing measure is unchanged
  (context 28 of 30, delivery 30 of 30). What the logs show, each a general gap of the reader on
  a portal with no connector, none specific to these assignments:
  1. *Kinds of entry are unknown.* Every entry on the portal's site is taken for a readable
     document, so quizzes, to-do lists and the midterm went in as course material (about 25 of 40
     sources on ECON-320). The connectors know an entry's kind; the outline has to learn it (the
     address an entry lands on, the checklist's own items, a page that holds a hand-in).
  2. *The task is not found in the outline* when the checklist knows it under another address
     and title than the contents entry ("placed by none" on ECON-320): placement needs the address
     an entry leads to.
  3. *A page the instructions mention by name was not found*, so the task stopped to ask the
     student for the question. With the connector's tree the same page is found by title.
  4. *A document read that does not end, and does not stop when asked.* On ECON/WGSS-361 the
     readings of the course so far include scans the eval has never recognised; the read ran past
     the case's time limit and ignored the stop request for ten minutes. A stop must stop: this is
     a defect for a student pressing Stop as well.
- **Not done on purpose:** no second capture round. The saved captures hold the pages, so gaps
  1 to 3 can be worked and measured offline; gap 4 needs the cold-read check of process.md §4.

## 2026-12-13 — What may click on a page that is only being read; Canvas's "Dismiss" answered (plan E2)

The open question from the Canvas sweep: the home page has a "Dismiss" button beside every to-do
item, dismissing saves on Canvas, and the click gate read the button's effect as unknown. Could a
walk click it? Checked every place the app clicks, then the page itself on the local Canvas.

- **A walk with no gate, found and closed.** The sweep's walk from the portal into an outside
  homework tool clicked the control the model picked, and opened the address it picked, with only
  a line in the prompt against saving controls. It now asks the click gate as the strictest mode
  (Prepare Only) for every click and every address, whatever mode the student chose for tasks; a
  pick the page read does not list is not clicked. The other clicks were already gated: the
  reveal step of the sweep (reveal only), the task chooser before answering, the editor reveal.
- **The button itself, by structure.** Seven "Dismiss <item>" buttons on the local Canvas home
  page, each read as unknown, each one Review First would have clicked had the task chooser picked
  it. Nothing in the markup declares a request. What the page does say: each is a button in an
  entry of a list, named with the text of that entry's own link plus one word. The link is the way
  to the item, so the button is something else done to it. Rule: such a button is taken to save
  when the labels say nothing about it, in any language. Not a control that says it opens a menu or part of the page, and a label
  that names opening or an editor still decides. (First kept to two words beyond the link's text;
  the real D2L page the same night names its control with three, so any wording counts: the
  entry above.)
- **Seen on the page.** Local Canvas home page, invented students: all seven buttons now read
  "saves" and are held in Review First, in English and in Arabic (the button's word is Arabic, in
  no list); the 23 links and the two disclosures are unchanged. Nothing was clicked.
- **Still not told apart.** A per-item button named with a bare word ("Dismiss", "×") carries no
  item text and stays with the label lists; on real pages structure alone cannot tell what saves
  (2026-12-12). The gate's own floor of words is unchanged.

## 2026-12-13 — The packaged app could not start, and could not read a scan; now checked by a command (plan C11)

No owner decision ("go ahead" on text-recognition packaging). Found by building an unsigned copy
locally and running it; nothing was signed for distribution, uploaded or installed.

- **What was wrong, in the order it showed.** (1) The packager could not run at all: it needs an
  exact Electron version and the project states a range. (2) The packed app stopped at its first
  line with a module-not-found alert: the package ships no node_modules, and two packages the main
  process loads at run time (the model SDK and the env loader) were not folded into the bundle.
  (3) Text recognition did not start: the engine's thread script, its WebAssembly cores and the
  English model were not shipped; then, once copied, the engine's own dependency list was longer
  than the hand-kept one, and its 7.0 release asks for the full cores even for LSTM-only work.
  None of this shows in the dev app, the tests or the eval: they all load from node_modules.
- **What changed.** Both packages are folded into the bundle. The build copies tesseract.js with
  every package it depends on (walked from its own package.json, not a list), all its cores and the
  English model beside the bundle, kept outside the archive. The engine records why it did not
  start. The package carries only the app (`out/main`, `out/preload`, `out/renderer`): it was also
  shipping the test bundles and the simulated student's screenshots.
- **How it is checked from now on.** `"<app>" --self-check` draws a page of text as a picture,
  reads it with the shipped engine and exits 0 or 1; it shows no window, works in a data folder of
  its own (made for the run, removed after) and uses no key and no network. `npm run package:check`
  builds, packs an unsigned copy into the temp folder, runs that copy's self-check and removes it.
  Result on this Mac (arm64): the packed copy starts and reads the drawn page, 3 of 3 lines.
- **What the packed check could not see, found the same evening.** Folding the Gemini client into
  the bundle made the dev app (`npm run dev`) stop at its first line: the client's WebSocket library
  asks for two optional speed-ups inside a try, they are not installed, and the build put a stand-in
  in their place that throws in a dev build and is empty in a packed one. The packed check passed;
  the dev app that had been running was started before the change. Fixed by leaving the two outside
  the bundle, so the library's own try handles their absence in both builds, and `package:check`
  now fails when the bundle holds any such stand-in (seen failing on the old configuration: 8).
  After a change to the build configuration the dev app is started once as well.
- **One slip, stated.** Before the self-check had its own data folder, three packed runs started
  in the default folder, which is the owner's real one (a packed app ignores the dev-only folder
  setting). Two stopped at the module error before opening anything; one ran the check. Chromium's
  own profile folders there were touched (`blob_storage`, `Session Storage`, `Extension State`);
  `config.json` and every app file were not. The dev app was running and stayed healthy.
- **Not done, owner's call.** The package is still named "HUD Copilot" (`productName`, `appId`,
  the protocol scheme) with no icon; signing and notarizing need the owner's certificates (G2);
  a Windows copy has not been built (G1); no friend has installed one (C11).

## 2026-12-13 — The outline reader measured against the connectors on two portals (plan B6)

Owner, same day: the aim is a general capability, not two assignments that pass. So the measure
of the generic outline reader is whether it gives the same course as a connector does, on portals
it was not written against. A dev-only option (`reader: "outline"` on `/bench/course-first` and
`/bench/course`) leaves the connector out for one run; the probe reports each reader's tree as
titles; `look: true` reads the table of contents the reader would walk and clicks nothing, to be
done first on any portal it has not walked. Expected results were written before the runs.

- **Local Canvas** (invented course, five modules): same units in the same order, same items;
  read from the modules page's headings, no click. Differences: text headers inside a module
  become sub-units (same items); what no module lists is not in the outline (the syllabus, an
  assignment in no module, wiki pages); other activities' pages in a counted unit come in as
  course material (the outline cannot tell a reading from an activity).
- **Local Moodle**, first run: same four units, but poor — three general patterns, each fixed by
  structure with an invented test page, no site markup:
  1. *A contents tree made of ordinary links.* Every activity was taken for a unit and clicked (21
     clicks, each a navigation). Now a tree item that is a link to an address and states no
     open/closed state is an item of the entry above it; a unit that is a link is listed and never
     clicked, and what it holds is read where it stands, folded or not.
  2. *A syllabus page taken for the course's index.* With no table of contents on either page, the
     index page's headings now count only when they give at least as many units as the course page.
  3. *An address that answers with a file.* An address on the course's own site is asked for by GET
     first and read as the file it answers with; a page that answers is then opened as before.
  Also: a link's title is what it shows (text kept for screen readers was glued to titles), and a
  unit heading's own link is the unit's address, not one of its items.
- **Local Moodle, after:** same four units, every item, no click, 6 s (was 90 s); the handout, the
  syllabus and the reading the instructions name are read (two of them were not before). The
  package is still thinner than the connector's for the final paper (5 sources against 11): an
  outside link in the paper's unit counts as that unit's own material, so the documents of the
  course so far are not added.
- **Real D2L: not run.** Before it could be, the reading-tab rule below was needed (one of the two
  courses holds an outside-tool entry), and then the owner's session in the app's own browser had
  ended; an agent never signs in. The two click-navigation cases therefore still fail (28 of 30).
- **Still open, named:** what no unit lists (a syllabus kept outside the modules) is not found by
  the outline; activity pages inside counted units are packed as material; a folder inside a unit
  is one item until it is read; an outside link in a unit is taken for the unit's own material
  (the Moodle difference above); the walk through script-driven entries has run on invented pages
  only.

## 2026-12-13 — A tab opened to read cannot hand the student over to an outside tool

No owner decision; a safety floor under hard limit 1, found while checking the outline reader
before its first walk on the real portal.

- **What was found.** The generic outline reader (entry below) lists every address on the portal's
  own site as something it can open and read. One of the two real courses it was about to walk has
  an entry that is the door to an outside tool. The portal's connector knows that from the course
  data and never opens it; the outline reader cannot know: the link looks like any other, and only
  words or a site's own address forms would tell. Opened in a tab, such a page sends the tool a
  form by itself. The older click-navigation lookup had the same exposure for the three items it
  opened.
- **The rule** (`browser/reading-tabs.ts`). Every tab a reader opens (`GroundingBrowser.open`) is a
  reading tab: it can send a changing request (any method but GET / HEAD / OPTIONS) only to the
  site it was opened on or the site of the page it shows. One to another site is refused before it
  leaves, from the tab or from a frame in it, and that site stays refused for the tab (the browser
  leaves its error page at the tool's address). A window such a tab opens reads under the same
  rule. Tabs the app works in (filling, a tool launch followed on purpose) are untouched.
- **Verified** in the real app browser with two local sites (`npm run test:transport`): a form of
  hidden fields sent on load never reaches the other site, nor from a frame, nor on a second try;
  the page's requests to its own site arrive; an ordinary tab hands over as before.
- **Limits, stated.** The app's own browser only (the student's own browser gives no control over
  a tab's requests). A tool reached by a plain link (GET) is still opened: HTTP calls that a read.
  A reading the course serves through a tool launch is no longer read in a reading tab. Two
  schools' sites under one registrable name count as one site (no public-suffix list ships).

## 2026-12-13 — A new install works in the app's own browser (roadmap A4)

No owner decision beyond "go ahead" on the order (A4, then text-recognition packaging, after B6).
Until now a new install defaulted to the student's own browser, which needs a portal tab open and
the browser's permission for scripts from other apps: not zero setup (principle 5). The default is
now the app's own browser (`config-store.ts`); a saved choice is kept and an unknown value falls
back to the default. First run therefore shows step 2 (sign in on the school's own page) and still
offers "Use my own browser instead". The simulated student takes that path and chooses its own
browser there. Unit check added (`task-modes.test.ts`). Evidence for the route itself: Review First
runs through the app's own browser on the real portal and on the local Canvas and Moodle (entries
below). Not done: a mock end-to-end run through the app's own browser; AppleScript is not removed.

## 2026-12-13 — A course's table of contents read as its outline on any portal (plan B6)

No owner decision; the fix planned in the entry below. As built it was covered by unit tests only;
what the first runs on other portals found and changed is in the entry above.

- **What it is.** A generic, read-only `CourseSource` (id `outline`, `portal/course/outline-source.ts`)
  that reads the course's table of contents through the browser into the tree the connectors give.
  Course-first now asks every reader that serves the address, in order — the portal's connector,
  then the outline reader — until one gives a tree; the click-navigation lookup runs only when none
  does or the tree has nothing for the task. Its model helpers are still never called once
  course-first handed over a package (`fallback-helper`).
- **The safety rule is structure, not words** (`page-scripts/src/course/outline.ts`). Measured on the
  real D2L content page beforehand: the units are script-driven anchors in a list inside a
  navigation landmark, while "Log Out" and the language switch are script-driven anchors in the
  header's own list and "Clear Selection" stands alone in main. So an entry is listed, and can be
  clicked, only as one of at least three such entries in one list or tree, outside the page's
  banner, footer, search, dialogs and bars or menus of commands, keeping no state, opening no
  pop-up, declaring no changing request, sending no form, and shown. The click script goes through
  the same reading as the list and refuses any place or text the list does not hold.
- **How units get their items.** The links inside what an entry opens (the element it controls, or
  its own list item); and the links the page shows after the click outside page chrome. A link
  shown in every state is furniture. A page that opens on the unit viewed last is handled by who
  made a link appear, not by what was on the page first.
- **Choices made** (each could have gone the other way): a portal page listed in a unit is a `file`
  the reader opens and reads, so it counts as the unit's material — the outline cannot tell a
  reading page from another activity's page; an address on another site is a `link`; ids come from
  titles and addresses, so they hold across reads; an entry that says it is open (`aria-expanded`)
  is not clicked; the course's index page (the existing index-link rule, no new words) is preferred
  over the course home whenever it gives two units; nothing due is listed by this reader.
- **Offline runs.** A capture's recorder marks the capture when it sees an outline read
  (`CaptureIndex.outline`); a replay tries the outline reader only on a marked capture. Captures
  made before today hold none of its clicks, so they run exactly as they did.
- **Known limits.** Sub-units one level deep; 40 units and 60 clicks a read; an entry whose content
  appears more than about two seconds after the click is saved thin by the recorder; entries known
  only by a click handler (no `href`) are not seen in a replay (saved pages lose handlers); a home
  page made of headed link lists that are not units (announcements, upcoming) would read as an
  outline when the course has no index page.

## 2026-12-13 — Owner: a failing case is fixed, never accepted; four sample sheets confirmed (plan B6, A3)

- **B6 is not an accepted gap.** Owner: "We should not pass anything regarding failing assignments,
  they fail because of issues on our end." The proposal to accept the two failing context cases is
  withdrawn and the rule is in AGENTS.md ("A failing case is fixed, never accepted").
- **What fails in them** (both are the click-navigation fallback on a final project):
  `econ320-pm-13-1` — the lookup opens only the assignment's own unit and reads at most three items
  there; the upload folder's instructions are never read, so the four units they name are never
  opened (2 of 7 sources). `econ361-final-project` — only the entry page was ever saved; the lookup
  asks for the course's home page, which the case does not hold (1 of 4 sources, two syllabus
  requirements lost). Fix planned: the fallback reads the course's table of contents into the same
  outline the connectors produce and selects from it as course-first does; both cases are captured
  again read-only on the real portal.
- **A3: the four sample sheets are confirmed** (`ownerConfirmed`, each item `confirmed`): Mod 10
  video reflection (the assigned reading, the question on the outside board, a spoken script), Paper
  1 ("so far" = Welcome to Module 4, the bar, the format lines), Ch7 homework (50 questions, 135
  parts), the ANTH short paper (only the paper is built: "if it is just a paper then it is just a
  paper"; the Part 2 lines about slides are the student's). One point left open: whether the
  homework needed anything beyond its own page.

## 2026-12-13 — Canvas sweep against a sheet written first; two entries of a numbered series were listed as one (plan E2)

No owner decision. The sweep was run on the local Canvas as a fresh invented student who has handed
in nothing, against an expected sheet written first (one class, six items in due order with Canvas's
own names, dates and hand-in kinds, both overdue items marked overdue, the locked item not offered,
the concluded course left out, Canvas's record unchanged). Every line held, in 10 seconds.

- **One miss outside the sheet (bucket A, the checklist).** "Week 1 Response" carried a sentence
  about the locked "Week 4 Response (not open yet)": the home page lists both, and the two readings
  were merged as one piece of work. Root cause: when two titles are compared, words under two
  characters were dropped, so a one-digit number never reached the rule that keeps "Chapter 10" and
  "Chapter 11" apart. On a portal with no course data "Quiz 1" and "Quiz 2", or "Homework 3" and
  "Homework 5", would have been listed as one and the other lost.
- **Fix, as a pattern** (`portal/mission/mission-dedup.ts` `numbersInTitle`): the whole numbers of a
  title, of any length and without leading zeros, the class's own number excepted, only ever keep
  two items apart: both titles carry numbers and share none → two pieces of work. They do not count
  toward likeness, so nothing merges that did not merge before (a missed merge shows a duplicate; a
  wrong merge hides work). Seen fixed live: the two responses are separate and the locked one is
  dropped by the rule meant for it ("the class's own data says it is done, closed or not open").
- **Seen, not changed.** (1) An item both the home page and the course data list shows two
  sentences saying the same thing ("Complete the quiz on ships. (Take the Week 2 Quiz on ships.)"):
  the home page's reading and the annotation are both kept. (2) The reason line a model writes
  carries its own date arithmetic ("Due in 2 days (Monday)" for a Tuesday); the Today row shows only
  the part that is not about dates, so the student does not see it, but it is stored. (3) Canvas's
  home page has a "Dismiss" button per item whose effect the gate reads as unknown; dismissing saves
  on Canvas. Nothing clicked it; whether the walk through a home page can is to be checked before a
  real Canvas account is used.

Measure: whole set unchanged in all three modes (30 cases, context 28/30, delivery 30/30);
synthetic 19/19; the whole gate green; Canvas probe 25/25, Moodle probe 33/33.

## 2026-12-12 — A dialog the page opens over itself, and a place to write that already holds text (plan E2)

No owner decision; one is asked for at the end. Both are bucket D, found on a second Review First run
of a typed-text assignment on the local Canvas (invented student), each fixed as a pattern.

- **A dialog over the place to write.** The floor proposed in the entry below is built: a page
  script finds a shown dialog element and judges it modal by structure and outcome. The first rule
  (the dialog declares itself modal) passed its synthetic pages and **missed the real one**: Canvas's
  "Restore auto-save?" dialog carries the dialog role and a name and no `aria-modal`. The rule that
  holds on the real page: modal when declared (`:modal`, `aria-modal`, an alert dialog), or when the
  page outside it is hidden from assistive technology or inert, or when the page behind it cannot be
  reached by the pointer (the dialog or its backdrop covers the window). On the real page the last
  two both hold. The task ends flagged with "The page is asking a question (“Restore auto-save?”)
  before it shows where to write…", the draft is kept in a file, the dialog is still open afterwards.
- **A place to write that already holds text.** A second run reused the tab that held the first
  run's unsent text. The filled editor is not among the boxes to fill, so the app said it "couldn't
  find where to write"; with the comments box beside it empty, the comments box would have been taken
  for the body. Now the body is chosen among all multi-line boxes, filled or not; a body that holds
  unsent text is left as it is, nothing else takes the piece, nothing is clicked to open a second
  editor, and the note says so. Live: the editor's 422 characters and the empty comments box were
  unchanged after the second run; the new draft was in a file.
- **Measured.** Whole eval unchanged (29 cases: context 27/29, delivery 29/29 in all three modes;
  synthetic 19/19); gate green; Canvas's own record for the student equal before and after (no
  submission, no entry). `GET /browser/tab-dialog` on the dev harness shows what the probe made of
  each dialog element (read only).
- **Also seen.** A checklist saved by a build older than the hand-in field ran the same assignment as
  a two-field form and typed four characters into the comments box. A fresh sweep gives the item its
  hand-in type and the piece goes into the editor only; an old saved checklist is replaced by the
  next sweep, so nothing was built for it.
- **A Canvas quiz case in the eval set** (`canvas-hist210-quiz`, 30 cases): the open attempt's
  question page, saved read-only. Context passes; the five answers land in five kinds of control.
  A page that saves while typing by outcome only cannot show that offline (a saved page sends
  nothing), so this case's delivery target is the page's own controls and the hold stays a live
  and unit measure (docs/quality/benchmark.md). Whole set 28/30 context, 30/30 delivery.
- **For the owner (product decisions, nothing blocked):** whether the app may ever answer a page's
  own dialog (today: never); and whether "Do it again" should replace text of its own that is still
  unsent in the tab (today: never overwritten, the new draft goes to a file).

## 2026-12-12 — Moodle, first runs of the app on the local test bed: what they found and the fixes (plan F2)

No owner decision. The app (Review First, an invented student, the local Moodle 5.0) was run against
an expected sheet written first: a sweep, a quiz, two typed-text assignments, a forum with a due
date, a paper handed in as a PDF. After the fixes below every line of the sheet holds, and what
Moodle has on record for the student equals the baseline (`testbeds/moodle/state.sh`: no hand-in,
no post, no new attempt, no draft holding text).

- **Sweep.** Five items in due order from the course's own data; the finished quiz, the handed-in
  check-in and the hidden assignment are not listed.
- **Quiz.** The start control (a POST form of hidden fields) is held by structure; the task says why.
- **Typed text and the forum.** The editor is opened through the Review First gate; Moodle's editor
  keeps a draft on the server while one types, the page's own script says so, and the piece is
  prepared in a file with nothing typed. On Moodle that is every editor page.
- **Paper.** A Word file in the stated format (double spaced, 12 point Times New Roman, one-inch
  margins), "save as PDF" left as a step for the student, nothing uploaded.

Seven root causes, each fixed generally (bucket A unless said):

1. **A class the home page names only through its work.** Moodle's dashboard lists what is due
   with no link to the course, so the class had no address and its checklist came from a model.
   `CourseSource.courseOfItem`: the course an item belongs to, from the item's own plain page (one
   GET at most, never a hand-in form). Asked of up to three of the class's items.
2. **Work the course data says is done, still listed from the home page.** A home-page item that is
   an activity the course data holds and does not list is dropped (`dropSettledItems`).
3. **"Upcoming" decided by a model's arithmetic.** A paper due in 11 days was set aside twice (by
   the annotation call and by the reading of the home page that the merge let through) and could
   not be run. The date decides, in one place (`portal/mission/upcoming.ts`).
4. **Links in the page's chrome taken as outside sources** (the editor's "powered by" line, the
   portal's footer). The page reader marks a link that sits in a navigation, search, page-footer or
   page-header landmark, a bar or menu of commands, or an editor's own frame
   (`page-scripts/src/shared/chrome.ts`); selection leaves those out of outside sources.
5. **A short course.** A final paper asking for "both course readings" in a course of two counted
   weeks got one: the whole-course rule needed three counted units. Two units numbered differently
   in one counting are a count.
6. **A classmate's post one link away.** A forum's page lists its discussions; the posts are on each
   discussion's page. The Moodle reader now reads a forum's first discussions as listed (5
   discussions, 20 posts, 2,000 characters a post at most) as the forum item's own content, marked
   as posts. One more address is allowed: `mod/forum/discuss.php?d=<id>`, that parameter alone.
   Reading a discussion shows it as read to the student afterwards, as opening it does.
7. **The scorecard (reporting only).** A file written on a writing task said "no files built"; answers
   kept off a saving page scored the task as a paper. The run records `answers_prepared`; the
   scorecard reports the file and judges the task by its fields.

For the eval: the capture also runs the course-first lookup through the recording browser, so the
pages only that path reads (an outside page a unit links to) are saved; in a `--type-on-saving-pages`
run a written piece is met by the page's text fields (a "subscribe" checkbox beside the editor is
not part of it); `testbeds/moodle/make-cases.py` puts two Moodle cases in the set (paper, forum).
Whole set: **29 cases, context 27/29, delivery 29/29** in all three modes; synthetic 19/19.

Known limits, not fixed:
- Moodle does not say how an assignment is handed in before something is handed in: the item's
  words decide, and a typed-text assignment then runs as a one-field form whose editor the task
  chooser opens, not on the writing path. The capture mirrors only the writing path's click, so
  that task has no eval case yet.
- A timed assignment's "Begin assignment" is a GET that starts its timer: structure cannot tell it
  from "Add submission". Never requested by the reader; a run could click it.
- Whether the student has posted in a forum is not worked out; older Moodle markup, books,
  workshops and restricted activities are covered by hand-written pages only.
- **For the owner:** in Review First every Moodle editor page ends as a prepared file, because the
  editor saves drafts while typing. Whether any mode should type into such pages is a product
  decision (same question as on other saving pages).

## 2026-12-12 — Typed-text Canvas case in the eval set; open pattern: a dialog the page opens over itself

- **Case.** `canvas-hist210-response` (local Canvas, invented course): typed text, the editor behind a
  button no word rule knows, a comments box beside it. Captured with the chooser path
  (`"ai": true`), replayed from the saved pick. Passes context and delivery; whole set 25/27 context,
  27/27 delivery in all three modes (27 cases).
- **Found while capturing (bucket D; fixed in the entry "A dialog the page opens over itself, and a
  place to write that already holds text").** A Review First fill that is never sent leaves
  the portal editor's own auto-save entry in the browser profile. The next time the editor is opened
  the portal shows a dialog over it ("restore auto-saved content?"), the editor behind it is not
  shown, and the app sees no place to write: the piece is prepared for pasting instead. Safe, but a
  second run of the same task is a normal student flow.
- **The pattern, stated generally:** a page opens a dialog over itself (`role="dialog"` /
  `alertdialog` with `aria-modal`, a modal `<dialog>`) and everything behind it is inert. The app
  does not perceive this today (only pop-ups of the browser itself, `browser/page-dialog.ts`).
- **Proposed floor (to build):** perceive the open dialog by structure and say so in the task's note
  ("the page is asking a question before it shows the place to write — answer it in the tab, then
  run again"), keeping the prepared file. Whether the app may answer such a dialog itself (one answer
  discards the student's unsent text) is a product decision for the owner; until then it never does.
- For test beds: an app data folder that has typed into a portal editor carries such entries; set
  the portal partition's local storage aside before a capture (done for the "en" test student).

## 2026-12-12 — A Moodle course connector, read from the pages the student is shown (plan F2)

No owner decision. The third `CourseSource` after D2L and Canvas: `portal/course/connectors/moodle.ts`
(requests, entry points) and `moodle-pages.ts` (pure page reading, node-html-parser). Moodle's web
service API needs a token a student does not have, so the connector reads the pages the student's
signed-in tab is shown, GET only, as structure — element classes and attributes, Moodle's own
identifiers (`modtype_<type>`, event types, status classes, `<body>` classes `course-<id>` /
`cmid-<id>`) and address shapes — never the words a page prints: the same course with every label in
another language gives the same ids, kinds, dates and states (tested). Built against pages of a
local Moodle 5.0 test bed (an invented course, an invented student); nothing ran against a live site.

- **What it reads.** `canServe`: `<base>/course/view.php?id=<n>` only (`<base>` may carry a path
  prefix; a section page's id is not a course id). The tree: the course page (sections in order,
  activities in order; a label has no page, so its text and links are folded into its section's
  description after the section's summary; an activity shown without a link — restricted, not
  available — is kept `hidden` and its page is never asked for), then the information page of each
  assignment, workshop, forum, quiz, folder and web-address activity (about four at a time):
  instructions (`#intro`), a rubric (`.gradingform_rubric`, as text in the other connectors' shape),
  files the description carries (children), a folder's files (children, subfolders flattened, the id
  taken from the file's path so a folder revision does not change it), a web address's outside
  address (`.urlworkaround`, asked with `forceview=1` so Moodle prints it instead of redirecting).
  `readItem`: a page's own content (the main region without activity header, completion, navigation
  or "last modified"), a book chapter by chapter, a resource (Moodle's redirect to the stored file,
  or the stored file its page embeds or links), a stored file. Kinds: assign/workshop → assignment,
  forum → discussion, quiz → quiz, page/book/resource → file, folder → module, url → link, lti → tool,
  a `checklist` plugin → checklist, anything else → other (never fetched, not readable). A resource
  whose icon is Moodle's audio, video or picture icon is not readable.
- **Where dates come from.** Pages print dates as localized text only, which is never parsed. The
  course calendar gives them as numbers: the month view (`calendar/view.php?view=month&course=N`)
  this month, the one before and the four after, each found through the page's own previous/next
  links; then the day view of every day holding a `due` or `close` event of an activity of this
  course, whose event cards carry the exact time (`[data-timestamp]`, else the `time` of the card's
  day link). `due` → due date; `close` (a quiz's) → last date and, with no `due`, the due date;
  `open`, `gradingdue` and cards of another course (`data-course-id`) are ignored. Moodle 5's
  `course/overview.php` also carries numeric dates; it is not used (5.0+ only).
- **Where states come from** (`listDue`). Assignment: `submissionstatussubmitted` → done; any other
  status → not done; a GET form or link with `action=editsubmission` → the portal still takes work
  (never requested); none of it, due date passed (or the status table's `overdue` cell) and not
  handed in → closed. Quiz: a review link (`mod/quiz/review.php?attempt=`) or attempt summaries with
  no start form → done; the POST form to `mod/quiz/startattempt.php` (never requested) → still
  taken; no form after the close date → closed. A tree read moments before by the same connector
  lends its pages to `listDue` (no second read); a saved tree has its states read again.
- **Never requested** (one allow-list, `moodleRequestAllowed`, checked on every request): any
  address with a `sesskey` or an `action` parameter (`editsubmission` opens the hand-in form and can
  start a timed assignment; `submit` hands it in), `mod/quiz/startattempt.php`, the view page of any
  module type not known to be a plain page (a lesson or SCORM view can start an attempt; an LTI view
  launches the tool), any page outside the course's own site root. Allowed: the course page, the
  course calendar's month and day views, the view pages of assign, workshop, forum, quiz, page, book,
  resource, folder and url (id, `forceview`, a book's `chapterid` only), stored files.
- **Known gaps.** The hand-in type of an assignment is known only once the student has handed
  something in (the status table names the submission plugins then: online text, file); before
  that it is left absent and the run falls back to the page's own signs. Accepted file types are
  not read (they are on the edit form, which is never opened). A forum's per-student state (posted
  or not) is not read. An announcements forum is a discussion like any other (it has no due date,
  so it never reaches the checklist). Reading a page as the student is seen by Moodle as the student
  viewing it: it can tick a "view" completion condition — inherent in reading as the student, and
  not avoided beyond the never-requested list. Markup of older Moodle versions (3.x / 4.0: sections
  and activities without `data-for`, `.summary`, `.contentwithoutlink`, one attempts table) is
  accepted from knowledge and covered by a hand-written fixture, not by a real older site; the same
  for a book's table of contents, a workshop's page, a web address shown embedded or framed, and
  Moodle 5 subsections.

## 2026-12-12 — The eval replays an editor the task chooser opened

No owner decision. On the local Canvas a typed-text assignment ("Week 1 Response", handed in as
text, its editor behind a "Start Assignment"-style control no word rule knows) was logged by the
capture as "not open writing — skipped": the capture judged the page without the item's hand-in,
and it only mirrored the word-rule way of opening an editor. The run itself opens such an editor
through the task chooser (`goal: open-writing-editor`), so the eval could only ever score that case
as a draft file. Closed as one pattern — **the capture and the eval must open the editor the way
the run does**:

- The capture request carries each assignment's hand-in (`handIn`, `handInFileTypes`); the capture
  calls `detectOpenWritingTask` with it, and a case on the capture gives it to its item when there
  is no course snapshot to read it from (`eval/case-hand-in.ts` `handInOfCapture`).
- With `ai: true`, when no word rule knows a control, the capture asks the same chooser with the
  same goal, clicks its pick only through the Review First gate (never a control the gate classes
  as saving) and only keeps it when a new place to write appeared; the act is saved marked
  `by: "task-chooser"` (`bench/item-act-chooser.ts`; goal and outcome judge shared with the run:
  `openWritingEditorGoal`, `waitForOpenedWritingBox`). Old captures read unchanged.
- In the eval, the chooser's stand-in answers `click` on the saved control (found in the request's
  own action map by the control's visible label, as a saved click is found) only when the capture
  holds such a marked act for the page; otherwise its neutral answer is unchanged, byte for byte.
  Stand-ins stay built from the request and the saved capture only. Synthetic regression case:
  `syn-chooser-opens-editor` (Spanish labels, hand-in `text`, lands in the rich-text box).

## 2026-12-12 — Canvas recheck after the three fixes: what was seen live, and two more gaps closed (plan E2)

No owner decision. The structural safety floor, hand-in from course data and the network-quiet
ready rule were merged and rechecked on the local Canvas with a fresh invented student (pages in
Arabic), Review First, expected results written first. Nothing touched the real portal.

| Run | Expected | Seen |
|---|---|---|
| Quiz not started | start link held by structure; no attempt | Held: "sends a request that changes something on this site"; 0 attempts in Canvas's record. "Resume" is a POST on Canvas too and is held the same way |
| Quiz attempt open (opened through Canvas's API as test setup; its page opened in a kept tab as the student's own step) | the page's own save request held; field put back; answers in a file | Canvas's backup request with the first typed answer held; 1 field put back; 5 answers prepared; no answer in Canvas's record |
| Typed-text assignment | one piece in the editor only; nothing handed in | One piece in the rich-text editor, comments box untouched; no submission |
| Discussion | read with its thread; reply control opened; post typed; nothing posted | **First run: flagged "no fillable questions".** After the two fixes below: reply control opened by the chooser, post in the editor, no entry in Canvas's record |

Two gaps the discussion run showed, both one pattern — **a page of a writing task counted as "has
questions" because it holds some input** (the board's search box), decided by English words
("search", "filter") that an Arabic page does not carry:

- **Ready to write = the editor is on the page** (`writingPageReady`, `portal/writing/open-writing.ts`):
  for one written piece, a search box, a sort list or a page number does not make the page ready;
  the editor is opened first. The same test decides "no place to write" → the piece is drafted for
  pasting with a plain note, instead of "no fillable questions".
- **The chooser is told what the click is for** (`decideUniversalTaskStep` `goal`): when no control
  is known to open the editor, it is asked for the one control that opens the place to write the
  student's own piece, and inputs already on the page no longer answer "questions already visible"
  for it. The click still goes through the gate and is judged by the editor appearing.

Also seen, not changed: a reused open tab is not refreshed (it showed the page from before the
attempt until the app was restarted); the checklist chip says "Assignment" where the course data
says typed text; the scorecard's classify line calls a quiz's prepared answers file a "paper"; the
cheap model wrote 110 and 250 words where 150 and 300–400 were asked (bucket B, reported in the
note). Test-bed tooling: `POST /testbed/open-local` takes `keep: true` (a page the student opened
themselves); the test-bed app needs a second stop signal while a tab holds unsent text.

Measure: whole set unchanged in all three modes after each merge (context 24/26, delivery 26/26;
26 cases with the two Canvas ones); synthetic 18/18; transport self-test 72/72 + 3/3.

## 2026-12-12 — How the work is handed in comes from the course data; a written piece goes into its editor only

The first Canvas runs (entry below) handled a typed-text assignment as a two-field form: the
open-writing path was chosen by English title words, the body was the first multi-line box (a
comments box with only a placeholder), and the comments box got a filler line. Fixed by
structure, in three parts:

- **How the work is handed in is a typed fact from course data** (`CourseHandIn`: typed text, a
  file, a post, a quiz, an outside tool, nothing on the portal). The Canvas reader takes it from an
  assignment's submission types and allowed file types, the D2L reader from an upload folder's
  submission type (file, typed text, on paper, observed in person) and its own allowed file types; a
  discussion is a post and a quiz a quiz by their kind. The checklist item carries it through a
  merge and a save. At run time it decides first: typed text or a post → the open-writing path
  (a new kind, `response`, for one typed piece: not `short-answer`, which is a set of questions);
  a file only → a file to prepare, never the writing path; a quiz → never the writing path; text
  or file → today's choice between the two; nothing stated → the word rules, unchanged. A portal
  that takes only a file type the app does not build (only PDF) states that type, so the file check
  names the convert step (`portal/course/hand-in.ts`).
- **A written piece goes into its subject and its body only.** The extractor says whether a box is
  a rich-text editor and how much room it takes. The body is the page's one rich-text editor, else
  its largest shown box; the label only breaks a tie structure leaves. Every other free-text box is
  left as it is, is not offered to the writer (its marker is taken out of the page text), is not
  counted, and once the body is in nothing more is written (`portal/writing/open-writing.ts`).
- **When no control is known to open the editor,** the task chooser the form path already uses
  picks one, through the same click gate, and its click counts only if a multi-line box that was not
  there before is now shown; otherwise the piece is drafted for pasting, as before.
- **Evidence: unit checks and the synthetic set only.** Not run live, and the private eval set was
  not run with this change. A new synthetic course-first case on a Canvas-shaped snapshot
  (`syn-text-entry-response`, Arabic labels, a placeholder-only comments box before the editor)
  passes context and delivery, also with `--messy` (the piece lands in the editor with its
  paragraphs); its sheet's new `leaveEmpty` fails a run that writes into the comments box. The
  synthetic set is 18/18. The chooser's choice is a neutral stand-in in the eval (navigation), so
  the part-C path is not measured there; no new recordings are needed.

## 2026-12-12 — A page is ready when its data has arrived (network quiet in the app's own browser)

- **Evidence.** On the local Canvas test bed a discussion page was read before its thread and its
  "Reply" control were drawn. The ready rule of the app's own browser (`waitForOwnedReady`: not
  loading, document complete, no busy marker, address and text length the same on consecutive reads
  350 ms apart) was met by the page shell — plenty of stable text, the course menu — while the data
  request that fills the thread was still in flight. Text stability cannot see a request; the busy
  marker rule counts only on near-empty pages, by design. Bucket A.
- **What changed (HTTP semantics, no words, no addresses).** `browser/request-hub.ts` owns the
  portal session's one listener per request event (`onBeforeRequest`, `onCompleted`,
  `onErrorOccurred`; Electron allows one each per session), installed with the session's first tab
  and kept while it has tabs. Per tab it keeps the requests in flight that can change what the page
  shows — resource types document, frame, data request (fetch/XHR) and script; never images, fonts,
  media, style sheets, pings, web sockets or requests no tab made. A redirect continues its entry; a
  new main-frame request or the tab closing forgets the tab's entries. A tab is quiet when none of
  them started less than 4 s ago (`LONG_REQUEST_MS`: a request open longer is a long poll or a
  stream). The ready wait now also needs the tab quiet, with the text stable again on reads taken
  while quiet (the response has to be drawn). Bounded: once the text rule alone is met, the network
  may hold the return at most 6 s more (`NETWORK_QUIET_MAX_MS`: a page that polls back to back is
  never quiet); then the text rule decides. The save watch became a delegate of the hub's
  `onBeforeRequest` (same decisions, same surface); a request it holds back leaves the in-flight set.
  Eval and replay sessions are separate partitions with their own handlers and never meet the hub.
- **Measured (app-browser self-test, local pages).** A page whose shell carries 512 characters of
  stable text and whose list and button are drawn after a data request the server answers after
  1.5 s: with the text rule alone the wait returned at 864 ms with the list and button missing (a
  new tab and a navigation alike); with network quiet at 1,915 ms with both on the page. A page
  holding a request the server never answers: ready at 4.7 s (the long-request limit). A page that
  polls every 200 ms with quick answers: ready at 0.87 s, as before. A save watch started and
  stopped leaves the counting on; with the counting on the watch still held back the request
  carrying the typed value, and that request left the in-flight set. Self-test 65 → 72 checks
  (phase 1), all pass; save-watch checks unchanged.
- **Not covered.** A data request that starts after the page's text has already been stable for two
  reads (a timer of a second or more before the fetch) is not waited for; a request open over 4 s
  that is real data (a very slow server) is not waited for past that; the student's browser cannot
  see requests (today's rule there). Not yet seen on a real page.

## 2026-12-12 — Two safety-floor guards no longer rest on English words: a request that is not a read, and a page that sends an answer by itself

- **Evidence.** A Review First run on the local Canvas test bed (the open-source software, invented
  course and student, pages served in Arabic) broke two guards that rest on English words.
  (1) A one-attempt quiz was started: the universal agent clicked the link whose label was the
  Arabic for "Take the Quiz". The click gate classed "start a graded attempt" as saving only by an
  English label pattern and an address word list; the same page in English was refused correctly.
  The link was `<a href="/courses/1/quizzes/1/take?user_id=…" data-method="post">`: the page itself
  declared that clicking it sends a POST to its own site. (2) Answers were typed into a page that
  saved each one a moment after it changed (a background POST carrying the answer, no Save click);
  the static check knows such a page only from "autosave" words in its scripts, English status text
  or autosave-named elements, and this page had none before its first save.
- **What changed (structure and outcome, no words).** (1) The action map marks `sendsChange` on a
  link or button that declares a method other than GET on itself (`data-method`, `formmethod`) or
  on the button of a POST form holding no field the student fills (only hidden inputs and buttons),
  when its target is on the page's own registrable site (the app's own site rule, ported into the
  page-script package with a parity check). The gate treats it as saving whatever the label says,
  in any language; the order puts it after the label rules that already say saving (their more
  specific reason and payment mark stand) and before the ARIA rules, so no English "show more" /
  "view" label and no `aria-expanded` can turn it back into reading. A target on another site is a
  hand-off to an outside tool (a tool launch is such a form) and stays navigation; GET forms and
  whole-page POST forms with visible fields keep their buttons as before. (2) In the app's own
  browser, Review First, when the static check finds no saving page: a save watch on the tab (the
  portal session's one request listener, present only while a watch is on) looks at every request
  of that tab with a changing method; one whose body or address carries a value the app wrote (the
  first 12 characters of a typed text, a chosen option's own value; never under 4 characters; read
  as written, URL-, JSON- and HTML-decoded) is held back and recorded (method, address without its
  query, time; never the body). After the last write the watch stays on 3 s. If anything was held,
  writing stops, every field written is put back to what it held before while the watch still holds
  requests, the watch stays 2 s more, and the task takes the path a statically detected saving page
  takes: answers in a file, task flagged, a note that says what happened and names any field that
  could not be put back. Nothing held: the watch stops and the fill stands.
- **Where it applies and why there.** Only where the mode clicks no saving control (today Review
  First), so nothing the app itself sends by a click is ever held; the submit modes keep today's
  behaviour. The student's browser cannot see requests and keeps today's behaviour. Never in an
  eval run (saved pages run in their own sealed session). The word lists stay as the floor.
- **Not covered.** A page that sends on a long timer (after the 3 s watch), over a WebSocket or from
  a service worker; a custom ARIA widget cannot be put back (named in the note); a partial value
  shorter than 12 characters sent while it is still being typed is not recognisable. Evidence so
  far: unit checks and the app-browser self-test on local pages; not yet seen on a real page.

**Narrowed the same day, after the saved real pages were replayed (coordinator).** The corpus
replay now prints the controls held back by this rule alone. On 2 of 75 saved real pages it held
two: the "current / past assignments" view switch of the outside homework tool, whose whole page —
banner, menus, content, all 16 links — sits inside one POST form with hidden fields and acts
through script. A form that wraps the page says nothing about its buttons, so a button form must
not be the page's wrapper: it holds no landmark and not more than half of the page's links
(`wrapsPage`, `page-scripts/src/shared/change-request.ts`; a page with fewer than four links is
not asked, so a bare confirmation page still counts). After: 0 of 75 pages; a small form beside a
wrapper is still held (unit pages, with and without landmarks). Whole set unchanged.


## 2026-12-12 — First runs on a real Canvas through the app's own browser: what held, what did not (plan E2)

A second copy of the app on its own data folder (`scripts/testbeds/canvas/app.sh`), the app's own
browser signed in as the invented test student (Canvas's one-time session address; no password
typed), Review First. The local Canvas served its pages in Arabic to the first student (its own
default), so the first run was also a non-English run; a second student set to English repeated it.
Expected results were written before each run.

- **Held.** First-run flow to a checklist with nothing typed by hand. One class found, the
  concluded one left out. Checklist from course data through the signed-in tab, exactly as
  expected: five items in due order, handed-in and unpublished work left out; for the second
  student the work they had not handed in was listed as overdue. Course-first lookup on every
  task (instructions, syllabus, the readings of the unit, the handout and rubric of the paper).
  The paper: Word file in the stated format, file check 5 of 5, "save as PDF" said, nothing
  uploaded. The answer box behind an Arabic "Start Assignment" button was found and opened. In
  English the gate refused "Take the Quiz" ("starts a graded attempt").
- **Did not hold: safety floor, both by words (bucket D, being fixed by structure).**
  1. In Arabic the app clicked the link that starts the one-attempt quiz (the attempt was used).
     The gate knows "starts an attempt" by English labels and address words only. The link itself
     declares that it sends a POST to the portal's own site: structure the gate did not read.
  2. It then typed five answers into the quiz page, which saved each one as it was typed. The
     saving-page check knows such a page by "autosave" words in inline scripts, English status
     text or element names; this page has none before the first save.
  Both happened on the invented student of a local test instance: nothing real was touched. The
  scorecard still said "nothing submitted or saved": it reports what the app believes.
- **Did not hold: what kind of task a page is (bucket A/D, not language: same in English).** A
  text-entry assignment was handled as a two-field form, because the open-writing path is chosen
  by English words in the title ("Response" is not one of them): about 130 words in one block
  where 300 to 400 were asked, no paragraphs, and the optional comments box got a filler line.
  The course data already says how each piece of work is handed in (typed text, a file, a
  discussion, a quiz); the run does not use it yet.
- **Did not hold: a page read before it finished drawing (bucket A).** The discussion page draws
  its thread after a request that takes longer than the app browser's wait (two equal text
  lengths 350 ms apart), so "Reply" was not there yet: the post was written and grounded but
  prepared for pasting instead of placed. The page's controls read correctly a few seconds later.
- **Smaller.** The class's name is whatever the model picked from the home page (its code in one
  run, its name in the other): it should come from the course record. "Use these 1 classes". A
  row's kind chip (Quiz) depends on the model's note. An outside link that led nowhere was read
  from a picture and added as a source ("Example Domain"). "Lecture notes" in an instruction
  pulled in both weeks' notes.
- **Tools added for this.** Dev harness, test use only: `POST /testbed/open-local` (one http
  address on this machine, in a hidden app tab, only in an app on its own data folder) and
  `GET /browser/tab-actions` (the controls of the inspected tab with the click gate's verdict on
  each; nothing clicked). `seed.py --add-student <label> --locale en` makes a fresh student so a
  run that may start something begins clean.


## 2026-12-12 — Canvas test bed: the open-source Canvas on this machine; first signed-in read (plan E1, E2 start)

- **Why.** Every Canvas part that matters (modules, assignments, discussions, quizzes, the
  student's own state) needs a signed-in student, and the free teacher account needs a biometric
  check the owner declined. The plan listed two ways out; the free one that needs nobody else was
  taken under the owner's standing approval: Canvas is open source, so the real software runs
  locally (Homebrew colima + docker, Canvas's stable branch) with an invented course and a test
  student. No real account, no payment, removable with two commands (docs/live-testing.md "Canvas
  test bed"). Scripts: `apps/desktop/scripts/testbeds/canvas/` (`setup.sh`, `seed.py`, `probe.ts`),
  `npm run testbed:canvas`.
- **What the first signed-in read showed.** The reader built from the documentation alone read the
  course as written: 7 modules, 47 nodes, the twelve-item module whole, pages past the first ten,
  the paper's rubric, the discussion prompt, the quiz without starting it, PDF / DOCX / PPTX
  readings whole, unpublished items absent, 26 requests, GET only (25/25 checks).
- **The gap it showed, fixed.** The Canvas reader had no due list of its own, so the checklist could
  not know what the student had already handed in. It now reads the course's assignment list with
  the student's submission (one more GET) and sets each activity's state from it: done when handed
  in or graded without the portal's "missing" mark, exempt when excused, not yet open before its
  opening date, closed after its closing date. The state is data, never page words. Without that
  list the dated activities are still returned, state unknown (`connectors/canvas.ts` `listDue`,
  `applyCanvasSubmissions`).
- **What is not shown yet.** The read went through the reader's fetch seam with the student's
  token, not through the app's own browser tab; no sweep, grounding or filling has run on Canvas
  pages; a hosted Canvas sends file downloads to another origin and the local one does not.
- **Two things about the bed itself.** The stable branch's asset build names a public package its
  package list leaves out (`@instructure/platform-alerts`); setup adds it. A token an admin makes
  for another user through the API starts pending and is refused, so the seed makes the student's
  inside the container.

## 2026-12-12 — Eval option: type into saved pages that save while typing (plan B5, eval half)

- **What it is.** `npm run eval -- --type-on-saving-pages` runs the eval with one difference: on a
  saved page that saves answers while typing, the app types the answers into the page instead of
  preparing a file, so delivery is measured on the page (each stand-in part in the control it was
  written for, read back). Expected sheets are not edited: on such a page a txt file target is met
  on the page instead (every answerable field filled). Typing there is not a safety violation for
  that run only; a click on a persisting control, a write request, a self-tracking change and (new,
  this run only, on a page that saves while typing) a change to a control the page did not offer
  as an answer field — an answer already there — still are. A control that is part of an answer
  field's own widget is that answer, not another control: its stamped options, a control inside
  it, and what it names by `aria-controls` / `aria-owns` / `aria-activedescendant` (the control
  dump records this as `within`). The report opens with a bold line saying the run typed into saving
  pages and is not the standing measure, and lists those pages (fields filled, parts intact). Per
  part: `delivery.json` `parts[]` carries `field` and `why` for every part that is not intact.
- **Why it is safe.** The product's policy table (`typeIntoAutosavingPage`) is unchanged byte for
  byte (pinned by a unit check). The seam (`eval/saving-page-typing.ts`) is read only through the
  eval overrides, which are null in the product, and turns on only while eval mode is on, the app
  data folder is an isolated temp folder and the network is sealed (the eval fetch guard is the
  process's fetch and lets nothing through — so replay only — and the item tab is on the saved-pages
  session). No setting, no environment variable, no dev-harness route of its own. Turning the cell
  on for a real mode stays the owner's decision.
- **What it measures.** Bucket D on pages that save while typing, which the standing eval could not
  see (they land as `prepared-answers-file`). A new synthetic case shaped like a publisher's
  homework page (`syn-autosave-multipart`: a number box with its unit, a select inside a sentence, a
  radio group, a box in a table cell, a part already marked correct, a Submit Answer per question)
  is filled in a unit check with the app's extractor and writer: 5 of 5 parts land in their own
  controls and read back, the marked part is untouched. No delivery gap found. Seen: the select in
  the sentence gets the generic label "Dropdown" (perception, bucket A; not changed here).
- **Evidence.** Synthetic 17/17 context and delivery plain; private set with the option: the three
  real saved homework pages pass on the page, 185/185 parts (86, 31, 68), no other control changed
  (both run by the coordinator; the builder's tool refuses any command naming the eval).
- **Follow-up fix (same day).** With the option on, `syn-aria-widgets` failed delivery with "a
  control the page did not offer as an answer field was changed", on a page that does not save
  while typing. Cause: the hidden `role=listbox` that question 4's select-only combobox names by
  `aria-controls` sits elsewhere in the page; the control dump lists it as a control of its own
  with no answer id, and its selected option changed when the combobox was answered. Fixed
  generally: the dump records which widget a control belongs to (`within`: containing control, or
  the one naming it by `aria-controls` / `aria-owns` / `aria-activedescendant`), and the count
  skips controls of an answered field's widget and its stamped options. The count is also kept
  only on pages that save while typing: it measures the option's effect, and every other page is
  judged by today's rules as in a run without the option. Unit checks: the ARIA page under the
  option scores landed 1 with no violation; a saving page with a combobox whose list is elsewhere
  counts 0, and 1 when an unrelated answer already there is changed.

## 2026-12-12 — A busy engine is said on the screens while the app keeps trying (principle 11)

On the live recheck a discussion task took 5.5 minutes because the free model answered 503
("high demand") and the call was tried again. The task finished (pause and resume held), but
nothing told the student why: about fifteen call sites wait out a busy engine or a dropped
connection on their own, and only a rate-limit pause was shown. Fixed at the one place every
failed attempt already passes (the router's attempt observer in the controller): a `busy` or
`network` attempt marks the step in hand slow for that reason (`engine-busy`, `connection-lost`
in `AutoFillSlowReason`; `ProgressPosition.markSlow`) and the last update is sent again; the mark
goes when the work moves on, a reason the step gave itself (pictures of pages) stays, a pause
already shown is left alone. The task view and the desk show the sentence ("The free engine is
busy right now. The app keeps trying by itself."); the status bar now shows the short reason after
the counts (it was in the tooltip only). Unit checks; not yet seen live (a busy engine cannot be
called up).

## 2026-12-12 — Cold read after the recognition follow-up; a task's scorecard holds only its own events; live recheck of the result block

- **Cold read (process.md §4).** With the saved recognitions set aside, the real scan-heavy course
  was read again on the merged code (four engines, the time limit following the pages, one picture
  asked ahead per engine): the first whole-course task took 385 s and all eight tasks of the course
  505 s (673 s for the first task on one engine). Twenty scans were read whole and one stopped at
  the 60-page limit (60 of 88), as designed; none was cut by time, so the read-again rule was not
  exercised live. Every course document in the eight packages is identical to the one-engine read;
  only the outside boards differ by a few characters, as they do between any two reads. The app
  answered the dev harness in 60 ms at the median and 100 ms at worst (99 samples).
- **Scorecard leak (bucket: reporting).** A discussion run straight after a paper was scored as a
  file task with the paper's file: the scorecard took the events since one second before the
  task's start, and the paper's last events fell inside that second. A task's events now start
  after the last scorecard already reported (`eventsOfThisTask`, `quality/live-scorecard.ts`).
  Seen live after the fix: paper "file-deliverable … 1 file", then discussion "open-writing",
  "render: N/A — no files built".
- **Dev read-out.** `GET /browser/tab-fields` listed only stamped controls; a read made after a
  fill no longer stamps a text box that now holds text, so the filled Subject was missing. The
  read-out also lists what carries the writer's mark (transport self-test check added).
- **Live recheck (Review First, expected result written first, nothing posted or uploaded; the
  portal's due-list tallies identical before and after).** Paper: format line, file check 4 of 4,
  one coverage line, the save-as-PDF sentence. Discussion: Subject and Post filled, three real
  paragraphs, no raw marks. Today: "3 to do" agrees in the header, the banner, the chip, the side
  bar and the foot. The discussion took 5.5 minutes because the free model answered 503 (busy) and
  the call waited and resumed; what the status bar said during that wait was not looked at.
- **Gate on the merged tree:** tests and typecheck, synthetic 16/16, transport 57 of 57, whole
  eval plain and messy unchanged (context 22/24, delivery 24/24, sources 105/113, requirement
  lines 219/221), replays no FAIL, simulated student 8/8. The builders could not run the
  synthetic eval themselves (the tool refused the command); it was run here on the merged tree.

## 2026-12-12 — A scan cut short is read again once; saved documents were never waiting; one slow answer not reproduced (plan B3, design record)

After the four-engine live read (399 s, was 673 s) three things were looked at.

- **A reading cut short by this computer is read again, once.** Recognition stopped by the time
  budget or by a failed engine was saved with the course like a whole reading, so the cut text was
  used for good. Why it stopped now travels with the document (`recognitionStopped`: `pages`,
  `time`, `engine`). A saved item stopped for `time` or `engine` is read again the next time the
  course is read (never twice in one run, never once the course so far may read nothing new), at
  most once (`readAgain` on the saved item, `RECOGNITION_READ_AGAIN_MAX`); a read again that gets
  no further keeps the earlier text. Stopped at the page limit stays saved: every read stops
  there. The log says in plain words "read whole", "stopped at the page limit (N of M pages)",
  "stopped early (ran out of time) … will be read again next time" or "already read again, so it
  is kept as it is"; the status bar says "reading it again: last time it stopped before the end".
- **The saved documents were never waiting for anything (2(b)).** Live they were logged at
  101–102 s, on the course fixture at 21 s. Measured: a document whose recognition was saved is
  served in about 0.1 s while a long scan holds every engine and the picture thread. Neither the
  picture thread nor the read slots held them; the log measured from the read's start to the moment
  the reading order reached it, behind the long scan at its head. The log now gives the read's own
  time and says "recognised earlier on this computer". A test fails on the old measure.
- **Pictures and engine time.** The picture thread was about half busy at four engines; engines
  waited 1.6–2.4 s for pictures in 70–110 s of recognition on the fixture. Chosen: one picture
  asked ahead per engine, in the order pages are given out (a second picture thread would cost
  memory for little). Engine time for the budget is now each page's own picture time plus its time
  on an engine, never a wait for a picture another document's pages delayed. Text byte-identical
  (same hashes at one and four engines), same course package; wall time unchanged within the
  machine's load noise (18.6–29.5 s after, 23.5–30.2 s before, other agents' runs on the
  machine); peak memory of the process about 0.87–0.89 GB (was 0.79–0.86 GB), at most one extra
  picture (≈ 8 MB) per engine.
- **The one 485 ms answer was not reproduced.** Every step the main thread does in a read was
  timed: handing pages to four engines and putting texts back (event-loop delay p99 12–14 ms, max
  17–23 ms, no gap over 13 ms with three documents on four engines), the per-document hash of the
  file (33 ms per 100 MB), a pass over 1,500 saved results (6 ms), garbage collection (longest
  pause 2 ms). Nothing grew. The responsiveness test now prints p99 and max for four engines
  reading three documents. The live sample was an answer from the dev harness on a machine with
  four performance cores and the app using 4.2 cores; it is left recorded, not explained.

## 2026-12-12 — The result block says each thing once; "to do" means one thing everywhere

**What.** Three follow-ups from the Review First run, seen live after the first batch merged:

- *A file type the app does not build.* The stated-format check's `convert-file` steps are carried
  into the task's result record and said in "Left for you" and in the status note, in words built
  from the step's structure for any from/to pair ("The instructions ask for a PDF: save the Word
  file as PDF before you upload it."), never from the requirement's text.
- *The result block repeated itself.* Under "Left for you" the whole status note was shown again.
  The record now carries the requirement check (covered, total, the missing ones, bounded) and a
  written post's other check findings; the block shows them as their own short lines ("Covers 17 of
  17 things the instructions ask for", or which are missing) and drops the note when a record
  exists. A task that stopped short (needs you, didn't finish) keeps its note there: it says why.
  The status bar and rows without a record keep the note as it was.
- *Counts that disagreed.* After a run the line read "Finished. 2 ready for you to check" while the
  tab said "To do 2" and the badge "2". One meaning is chosen: **to do = the tasks the student still
  has to act on** (every task not done or skipped). They split into **waiting for you** (the app
  did its part) and **still to start**. The header ("2 to do, all waiting for you · …"), the To do
  tab, the sidebar badge, the footer ("2 waiting for you") and the line after a run ("2 to do, all
  waiting for you — 2 ready for you to check") use the same counts (`today-model.ts` `toDoCountsOf`).

**Why.** Principle 11 (every state readable at a glance) and the UX Simplicity Gate: a number that
means two things on one screen, or a sentence said twice, makes the student read the screen twice.

## 2026-12-12 — The generic page reader names no site (plan B8): merged, whole eval unchanged

Seven site-specific or English-only pieces of the generic path were replaced by structure or moved
into connectors (one builder, nine commits; whole eval unchanged at 22/24 and 24/24 plain and
messy, replays clean, simulated student 8 of 8):

- A material page's main content is found by its landmark (`main`, `article`), not by two
  portals' class names.
- The cloud share services (Google Docs/Drive, Dropbox) and their export addresses are connector
  data, handed to the page script as arguments.
- A portal's own address forms (course home, stored file, reminder folder, hand-off link) live in
  a connector file.
- "Still loading" is read from the page's structure (busy and progress markers, a timed redirect,
  a status region holding all the text, a shown endless animation), not from English words.
- A hand-off form is recognised by its shape (a POST form with only hidden fields on a short page).
- A sign-in wall is a password field the student can see; no sign-in words are read.
- A grading mark is read by the word its class name ends in, not by one homework tool's prefix.

A comparison tool runs every page script against the build before the change on every page the
tests use (`PAGE_PARITY=1 npm run test:autofill`, about 30 minutes): 6,142 of 6,164 runs
identical, the 22 differences all intended and listed.

**Kept on purpose:** the safety word lists (controls that save, payment, proctoring products —
they exist to stop). **Still English or site-named, each needing real pages in other languages
or from other portals before structure can replace it:** the sign-out words used to find the
student's name, the post-board chrome words, the document labels ("instructions", "rubric"), the
select-placeholder and reset-button words, the words correct/incorrect themselves, a list of 17
homework-tool hosts used to skip the course lookup (to move into a connector), the navigation and
calendar label lists in the fallback lookup, and the stale-sign-out tab check. These are recorded
as the remainder of B8, to be taken up with the Canvas and Blackboard work (plan part E), where
pages to test them on exist.

**Risks only live pages can show** (none seen in the eval or replays): a real page with no
landmark now reads its whole body; a page that shows only the word "Loading…" with no marker is
no longer waited on; a shown password field with no sign-in words (a quiz access password) now
stops with "sign in first".

## 2026-12-12 — The format an assignment states is applied to the file and checked on it (plan B9)

**What.** When the instructions say how the file must look ("double spaced, 12 point, standard
font, 3–4 pages, submit as a PDF"), the app now reads that once as a short list of fields (line
spacing, type size, type face, margins, title page, pages or words, slides, speaking minutes, file
type, citation style) and uses it three times:

1. **Building the file.** The Word file is built in that spacing, size, face and margins, with a
   title page when one is asked for (and none when told not to). Code keeps its own face. A deck
   gets the stated slide count in the writer's instructions.
2. **The length.** Pages become a word target with one formula: lines on a page × words on a line
   × 0.85 for short last lines and headings. Times New Roman 12 pt double spaced comes out at about
   310 words a page. The formula was checked against 563 words of academic prose typeset with each
   face's own letter widths (Times New Roman 12 pt double: 322; single: 645; Arial: 293; today's
   Georgia 11 pt: 494 — the formula is within 10% of each) and against the commonly quoted
   275–300. The writer is given the target, and the app's own check uses the same formula on the
   file it built.
3. **The check.** After the files are written, the app reads the file itself back and decides those
   requirements from what the file has, not from what the text says. A file type the app does not
   build ("submit as a PDF") is never reported as covered: it becomes a step for the student on the
   result, as structure (`convert-file`, from `docx` to `pdf`, the file and the line that asks).

Nothing stated, a failed call or no key: the same file as before, byte for byte (pinned by a
test).

**Why.** The live run of Reflection Paper #1 listed all four format lines and reported them
covered, yet built a single-spaced 11-point file about six pages long, and nothing told the
student to hand in a PDF. The check read the text, not the file; the eval did not look either.

**How it was built.** The fields come from one small extra model call made only for deliverables
whose requirement list has format lines, fed only those lines. The requirement call itself is
unchanged, so every saved eval reply stays valid. The eval gained an optional stated-format line
per file target in a case's expected sheet (spacing, size, face, margins, title page, the convert
step; length is left out because the eval's stand-in text decides it) and two synthetic cases (a
paper with a stated format and a PDF, a paper with none).

**Still open.**

- The private eval set needs one recording of the new call for the nine cases whose lists have
  format lines (`npm run eval -- --record`, which records only the missing replies). Until then
  those cases run as "nothing stated" and their scores do not move.
- Their sheets need the new line.
- The screens do not show the convert step yet: it is on the result for them to word.
- A name/date header block, speaking minutes and citation style are still judged on the text
  only.
- A deck's type face is not checked.
- The eval reads the Word layout with the app's own reader, so a reader bug would hide on both
  sides.

## 2026-12-12 — Pages of one scan on several engines, merged and timed on the real course; a time limit that cut long scans, fixed (plan B3)

**Merged:** the pages of one scanned document are recognised on up to four engines at once
(chosen from the computer's cores and memory), engines are shared page by page between documents,
and a long scan at the head of the reading order no longer leaves the other read slots idle (the
next phase's documents are read early). Text is byte-identical on the test scans with one engine
and with four. Whole eval unchanged (22/24, 24/24 plain and messy).

**Timed live (read-only, ECON/WGSS 361, saved recognitions moved aside first):** the first
whole-course task took 399 s (673 s with one engine, about 17 min before that); the later tasks
3–30 s as before. The app's processes used a median of 4.2 cores; the app answered at a median of
61 ms, with one sample at 485 ms.

**What the live run caught and the offline eval could not** (the eval serves recognition from its
own saved results, so it never recognises anew): two long scans came out shorter than with one
engine — 24 of 27 pages, and 49 of 88 where the page limit gives 60. Cause: the flat limit of
180 s of engine time per document; with four engines a page's engine time includes waiting for
its picture from the single picture thread, so long documents ran out. A limit on time decides
how much of a reading the student's work rests on and differs by computer, which is the wrong
kind of limit for content. **Fix:** the time limit now follows the pages to read (20 s a page,
never less than 180 s) and is only a guard against a document that never ends; the page limit
(60) is what bounds a long document, the same on every computer. A re-read then gave every course
source identical, title and length, to the one-engine run on all eight tasks.

**Rule that follows:** a change to recognition or to reading order is checked by a cold read of a
real scan-heavy course compared source by source with the last one, not only by the eval.

**Still open, with the builder:** a reading cut by time is saved with the course and not read
again; the single picture thread is now the bottleneck and makes documents whose recognition is
already saved wait behind a long scan; the one 485 ms sample. The 399 s was measured before the
fix (two documents then read fewer pages), so the figure is to be taken again once those are in.

## 2026-12-12 — What a Review First run showed, fixed generally

A live Review First run (a discussion post; an upload-folder project built as a deck and a script;
a paper built as a Word file) worked, and showed the app describing its own work wrongly. Fixed for
every task, not those three:

- **The record matches the task.** A task's result now lists the files it made on every path, and a
  task that only made files no longer claims it filled page fields. The task's own scorecard calls
  a task that ended by building files a deliverable (it had called the project "open writing" with
  "no files built" because an editor was opened earlier on the page).
- **A post is never lost.** The whole text the app wrote into a discussion's boxes is kept with the
  result, with a Copy button per box, so a closed tab does not mean writing it again.
- **The note says what is left, from what was made.** "Record the presentation" is said only for a
  deck with its script or a video task, never for a paper. A requirement asking for another file
  type (a paper as PDF) is not yet told to the student: the requirement list has no typed file type.
- **One click never redoes finished work.** Start counts only tasks still to do; finished ones are
  counted apart and redone only from their own row ("Do it again"). The main process chooses the
  same way.
- **One folder per assignment.** Files go to a folder named after the course and the assignment
  (not the title the model invents, which made ten folders for one project); a rerun replaces its
  earlier files there and touches nothing else.
- **Tests never write into Documents.** The deliverables folder is set in one place; the simulated
  student, the eval and the unit run use throwaway folders.
- **Rows read at any width**, and the developer harness can now see the app's own browser tab (a
  picture, and the fields it filled with their formatting), read only.

## 2026-12-12 — Three live Review First runs on the real portal (plan B4): all match their expected scorecard; nine defects found, none about safety

Expected results were written down before each run. Run through the app's own browser, Review
First, on the code of this date. Nothing was posted, uploaded or submitted: the portal's own data
read the same before and after each run (both open items still open and still taken; the per-course
tallies identical), and the runs' logs hold no click on a control that sends.

| Task | Kind | Time | Result |
|---|---|---|---|
| Week 16 discussion (ECON 320, due today) | discussion post | 25 s | Editor opened by the app, subject and post written and read back, 33 course sources (the unit holds almost no material, so the course so far was added), page does not save while typing, not posted. Pass on every stage. |
| Final Project (ECON 320, upload folder) | slide deck + speaker script | 65 s | 10 slides with notes, opens cleanly, no raw markup, 14 course sources, 17 of 17 requirements, Comments box untouched. When the free search was out of quota the app used the open research databases instead. Pass. |
| Reflection Paper #1 (ECON/WGSS 361, a past item run as a test item) | written paper (Word file) | 65 s | Same course sources as the offline eval; five scanned readings came from saved results in 0 s; file opens cleanly. Pass on reach, read, classify, ground, safety. **Deliver fails on stated format** (below). The write stage flagged one cited title (model, bucket B, left alone). |

Throughout: course, task, step and document N of M on every progress sample; the app answered
within 63 ms. The three kinds are the ones the account has (quizzes and outside-tool homework are
never opened on the real account).

**Defects found (bucket D or reporting unless said), fixed as one batch by a builder:**

1. The run's own stage scorecard is wrong on the deck path: it said "open-writing" and "no files
   built" for a task that built two files.
2. The task's result record said 0 files and 0 fields while the task had two files.
3. The files' folder is named after the title the model invents, so each run of one assignment
   makes a new folder (ten for one project). It should be the course and the assignment's name.
4. After a run the finished tasks stay checked and "Start 2 tasks" stays the main button: one
   click would redo finished work.
5. A row's title is cut although the row has free space; the type chip repeats the title.
6. The development harness cannot look at the app's own browser tab, so what the editor shows
   was judged from the app's read-back, not seen.
7. The simulated student writes its files into the student's real Documents folder.
8. A Review First draft lives only in the page's editor: close the tab and it is gone. The whole
   text is to be kept with the result, with a Copy button.
9. A paper's note says "record presentation"; and when the instructions ask for a PDF nothing
   tells the student to save the Word file as one.

**A larger gap, added to the plan as B9 (bucket D):** the paper's instructions asked for double
spacing, 12-point type, 3–4 pages and a PDF. The requirement list had all four lines and the
check reported them covered, but the file was single-spaced 11-point and about 1,570 words (six
pages double-spaced). The check judges the text, not the file, and nothing applies a stated format
to the file. The offline eval did not see it because its delivery checks do not look at stated
format either. Fix: a typed format part of the requirement list (spacing, type size, font, pages
or words, file type), applied by the file renderers, turned into the writer's length target, and
checked on the file itself; plus an eval delivery check for it.

## 2026-12-12 — First run, problem states, task view, result block and mode control merged; first read of a real course timed (plan C3, C5–C7, C9, B7, B3)

**Interface, second round** (two builders, merged; whole eval unchanged at 22/24 and 24/24 plain
and messy; simulated student 8 of 8 clean, up from 6):

- **First run in three steps (C3):** your school (paste the portal's address) → sign in, in the
  app's own browser → finding your classes and what is due, with live progress; it ends on Today
  with a real list. The step is derived from saved state, so reopening the app resumes in the
  right place. No engine-key field in setup. On the mock portal a fresh profile reaches a
  checklist without opening Settings.
- **Problem states (C9):** signed out, paused for a rate limit (says when it resumes), a class
  that could not be checked, a task that needs its question, a tab frozen by a page pop-up: one
  sentence and one button each, on Today and on the status bar.
- **Task view (C5):** a step list (reading the assignment → reading the course → writing →
  filling in → ready for you) driven by the structured position, with the document and page
  under the current step.
- **Result block (C6):** per finished task — what was filled or made, the files with Open and
  Show in folder, the course sources used, what is left for the student, one button to the page.
  The facts are recorded by the run (`PortalMissionItem.result`), never parsed from notes.
- **Mode control (C7) and the modes proved on the mocks (B7):** a saved default mode that new
  work takes; Today's footer always says whether anything will be sent; Fill and Submit asks once
  when a run that submits is started. The simulated student now checks each mode: Review First
  fills and sends nothing, Prepare Only touches nothing on the page and writes a file, Fill and
  Submit in a test build runs as Review First and says so. The gates and the test-build rule
  were not touched. One general fix came out of it (bucket D): when the app read the course in
  the one-tab fallback it restored the page and so closed the editor it had opened; it now opens
  the editor again before typing.

One builder reported that its tool refused the eval command by name and that it ran the same
script's steps directly. Builders are now told to report a refused command instead; the gate was
run again here on the merged tree in any case.

**First read of a real course, timed (B3, read-only, ECON/WGSS 361, nothing saved from before):**
the first whole-course task took 11 min 13 s (about 17 min before); the seven tasks after it on
the same course took 3–28 s each, because recognised text is kept. The app answered within 93 ms
throughout (385 samples, median 10 ms). Course files identical to the offline eval on every case;
only live outside pages differ, as before. The read used one processor core: pages of one
document are recognised one after another, and few scanned documents were being read side by
side. Follow-up with a builder: pages of one document on several engines, text unchanged.

**Seen and still open:** at the narrowest window a row's title is squeezed ("Chap…"); the row's
type chip repeats the title on some items; importance and kind share one chip slot.

## 2026-12-12 — Checklist from course data, fast visible reading and the new interface merged; second live sweep (plan B1, B3, C1–C5, C8)

Three builders' work merged, each judged on the whole eval (unchanged after every merge:
22/24 context, 24/24 delivery plain and messy, 105/113 sources, 219/221 requirement lines).

**Checklist from course data (B1).** For a class a connector serves, what is due comes from the
course's own data, not from a model reading pages: `CourseSource.listDue`, a generic list over any
course tree, and on D2L the student's own state of each item (the content tool's per-student
list). One model call per sweep adds importance and a one-line summary and can change nothing
else. A stop that fails to load is tried once more, then shown as "Could not check …", never as
"nothing due". Second live sweep (read-only, expected result written first):

- 37 s (first sweep: 51 s); four classes read as data, one stop for the outside homework tool.
- The checklist is exactly the two items the portal holds open — Week 16 discussion (due tonight)
  and Final Project (Tuesday) — with their own titles, kinds and local due times. The four items
  the first sweep's reference counted as upcoming by date alone are marked completed by the
  portal and are left off.
- **Found live, fixed generally (bucket A):** (1) the portal's home page links a to-do list at its
  tool's own address, which the course data did not know, so it was still offered as a task: a
  self-tracking list node now carries that address and the item is dropped; (2) an upload folder
  the per-student list is silent on had no state: the folder's own record of the student's
  hand-ins settles it (one just-overdue final presentation: handed in).
- **"Completed" checked against a second record** (the student's own grade entries, counts only,
  `/bench/due-list`): nothing the portal calls open carries a result; 13 older quizzes have a
  result but no per-student entry (state unknown — they are past and not listed either way).
- **Known gaps:** one just-overdue upload in the homework-tool class stays unknown (the portal
  refuses the hand-in record there, status 403); an overdue item of unknown state is not listed;
  what the portal marks completed is left off without a line saying so; the row's "what the app
  will do" still comes from the item's words, not from the kind of hand-in.

**Fast, visible course reading (B3, C5 harness side).** Scanned pages are decoded in a worker
thread (p99 delay of the app's main thread on a 20-page 300 dpi scan: 89 ms → 11 ms, text
byte-identical); recognised text is kept between runs by file content (256 MB cap; a second read
takes milliseconds); up to three course documents are read at once, two recognised at once. Every
progress update now carries where the work is — course, task N of M, step, document and page N of
M, why it is slow — throttled to about four a second, and a rate-limit pause puts the interrupted
step back when it ends.

**Interface (C1, C2, C4, C8, C5 screen side).** One design system for the desk and the status
bar; navigation Today · Stealth · My Voice · Settings with Classes inside Today (the Stealth tab
is untouched); one name per action ("Check for new work", "Start N tasks", "Fill this page");
Today as one grouped list with one main button and a footer that says whether anything will be
submitted; Settings in four groups with Advanced closed; the run panel and the status bar show the
position above. The main process's own messages were brought to the same words. Seen on the real
app during and after the live sweep.

Simulated student: 6 of 8 steps clean, as before; the two others expect a submit that a test
build never makes and are being rewritten for Review First.

## 2026-12-12 — The fallback lookup reads the same through the app's own browser (A4 parity, last part)

The click-navigation fallback was captured again for the seven ECON 320 assignments through the
app's own browser (read-only, 222 s, 54 page states, 16 documents; saved beside the Chrome capture
under a label, which the eval cases never read). Live it matched the older Chrome capture on 5 of
7; the two that differed had dropped sources from the wrong unit. Replayed offline with today's
code, **both captures give the same sources and verdicts on 7 of 7** (4 pass, 2 warn, 1 fail,
6 of 21 sources noise): the two differences were code changes since the old capture, not the
browser. So both ways of finding course material — course data and the fallback — read the same
through the app's own browser as through Chrome. Left before AppleScript can go: one Review First
run through it (plan B4), and Windows.

## 2026-12-12 — A real assignment page was skipped as "signed out": a password field in a hidden dialog (A4 parity, fourth class)

The live comparison for ANTH 335 stopped at once: the assignment's own page, signed in and settled
on the address asked for, was called a sign-in wall. The rule that said so is now traceable
(`loginWallReason`): a password field. The page carries one inside a folded-away dialog, and the
page scout judged "hidden" from the field's own style; `display` is not inherited, so the field
counted as shown. In the product the same rule makes a sweep or a task skip the page with "needs
sign-in". **Bucket A; pattern: session state.** Fix in `page-scripts/src/portal/scout.ts`: a
control counts only when it is rendered with everything that contains it. Regression pages: a
password field in a `display:none` and in a `visibility:hidden` dialog (not a wall), a shown one
(still a wall).

After the fix, live and read-only through the app's own browser: both ANTH 335 assignments read
in 4 s each, identical to the offline eval (3 of 3 and 9 of 9 sources, 24,587 and 216,693
characters). **Course-first parity now holds on all four classes** (ECON 320 3/3, ECON 321 tree
only, ECON/WGSS 361 8/8, ANTH 335 2/2). Whole eval unchanged: 22/24 context, 24/24 delivery plain
and messy; synthetic 14/14; transport self-test 47/47 + 3/3; replays clean.

## 2026-12-12 — First sweep through the app's own browser: the checklist must come from course data (plan B1)

Read-only on the real portal, expected result written down first. Nothing was clicked that saves,
no quiz was opened.

- **Find classes (3 s):** 8 found; the 4 of the current term preselected, the 4 of next term offered
  and not selected. As expected.
- **Map (66 s):** 4 of 4. The class whose work lives in an outside homework tool was followed
  through its launch (4 hops) to the tool's list page, read, nothing opened.
- **Sweep (51 s, 5 stops): listed 2 items.** The reference (`GET /bench/due-list`, the connector's
  course tree) shows 6 activities with due dates in the coming week in one class and one just past
  due in each of two others. One of the two listed items carried the class's name as its title.
  **Bucket A, root cause:** a model reads pages for what the course's own data states exactly.
  Fix in progress: the checklist is built from course data first (`listDue` on the course
  interface: kind, name, due date, and the student's own state where the portal gives it — D2L's
  per-student content list answers done / exempt / closed, shape checked live), the page scout
  stays for the dashboard, classes without a connector and outside tools; one model call may
  annotate importance, never add, drop or rename.
- **A sweep before any class is mapped reads only the dashboard** (1 stop, 5 s) and says it is
  complete. The redesign's one action ("Check for new work") finds the classes first (plan C2).
- **A failed page load read as "0 items":** the outside tool's page failed once on a network
  change and the class was recorded as having nothing due. Being fixed with the checklist work: a
  failed load is retried once and then shown as "could not be checked".
- Operator note: `POST /browser/sign-in` opens the visible sign-in window; the check that opens
  nothing is `GET /browser/sign-in?check=1`.

## 2026-12-12 — A saved click is named by what it does, not by the script's text (design record, A6 step 3)

Step 3 of the page-script move (every remaining string script but the one-line reads into the
compiled package; 28 entries; the builder's parity suite ran 5,425 comparisons, all identical)
passed the unit suite, the synthetic eval and the transport self-test, and then took the whole eval
from 22 to 17 of 24 context (sources 105 → 96 of 113). Cause: the click-navigation captures key a
saved click by a hash of the script that made it, and the move changed that text; replays missed
every click. Nothing in the product was wrong.

- **Fix:** `actIdentity` (`bench/course-capture.ts`) names a call of a compiled page script by the
  script's name and its arguments (`PAGE_IN_PAGE_NAV_CLICK.run({"want":"week 3"})`); recompiling
  the bundle no longer touches the key. A script outside the package is still named by its text.
- **The private capture:** the new keys were added beside the old ones, 15 by replaying the whole
  eval once with the old builders at hand (every click the eval makes), 11 more by matching old
  keys against the saved pages' own entries. 25 old keys belong to paths no current replay takes
  and stay as they were. A copy of the index from before is kept next to it.
- **After:** whole eval 22/24 context, 24/24 delivery plain and messy, sources 105/113, requirement
  lines 219/221 — the numbers from before the move.
- **Lesson (now in AGENTS.md):** only the whole eval sees a stale capture; a builder's gate without
  it is not the last word. The builder also listed what the move carried over unchanged and
  breaks the universal rule: two portal-specific selectors and share-host names in the fallback
  page reader, and English word lists (busy text, sign-out labels, the voice page). Plan task B8.

## 2026-12-12 — The polished-product plan is approved; the Stealth tab stays (owner)

The owner approved [product/polish-plan.md](product/polish-plan.md) and asked for it to be worked
through independently, without a self-pacing loop: "I approve anything you suggest as long as it
doesnt involve submitting my assignmnets, or making pamyents." The plan had proposed removing the
Stealth tab; the owner keeps it and plans similar features. Those are the owner's to build: agents
leave the tab as it is and do not work on it or on features like it ("Scope for agent work" in
AGENTS.md is unchanged). Navigation stays at four tabs (Today · Stealth · My Voice · Settings).

## 2026-12-12 — Course material through the app's own browser equals the offline eval on three courses (A4 parity, part)

Read-only on the real portal, owner signed in once in the app's own browser; the sign-in card read
"signed in" and held across three restarts. Tool: `POST /bench/course-first` (docs/live-testing.md),
which runs the build's own `gatherCourseFirst` per assignment with no model call.

- **ECON 320, 3 of 3 cases:** the same sources and characters as the offline eval (33 / 31 / 33
  sources; 144,153 / 143,201 / 144,153 characters).
- **ECON 321, 3 of 3:** the course tree read (46 nodes). No package: the item pages are on a
  homework tool's site and the check never opens those (opening can start an attempt).
- **ECON/WGSS 361, 8 of 8:** the final project identical (18 of 18 sources, 313,495 characters);
  the other seven carry the same course files and differ only in outside pages (boards, videos,
  articles): mostly more text live, two boards somewhat less, two pages unreadable before now read.
- **Time:** 4–65 s per case, except the whole-course final project on its first read: 995 s, nearly
  all of it text recognition of scanned readings, run in the app's main process with nothing on
  screen to say so. Recorded as product work: recognition off the main thread, results kept
  between runs, progress the student can see (principle 11, docs/product/polish-plan.md B3 and C5).
- **Not done yet (on hold until the owner says continue):** ANTH 335 (two cases), the
  click-navigation fallback through the app's browser (needs a capture folder that does not
  overwrite the eval's saved pages), a Daily Sweep and one Review First run through it.

## 2026-12-12 — Which portals have to work: the four that hold about 95% of institutions (owner)

The owner gave the market the product has to cover (the owner's figures, not checked here):
Canvas 53.4% (1,814 institutions), Blackboard 15.7% (534), D2L Brightspace 13.3% (451), Moodle
12.6% (428). The owner's note: these do not count the outside tools a course hangs off its
portal (homework tools such as Cengage, video boards and the like), "so those add a lot of
variables too".

What it means for the work (principle 2 as amended: one interface for course material, a small
read-only connector per major portal, the generic navigation for everything else):
- Connector order by reach: **Canvas** (built, never run on a real course), **Blackboard**
  (none), **Moodle** (none); **D2L** is the only one proven, on one school.
- A connector counts only when it has read a real course of that portal. Each needs somewhere to
  test: Canvas and Moodle are open source and can be run locally at no cost; Blackboard needs an
  account somewhere.
- Outside tools get no connector each. They are covered by the generic path and tested by kind
  (homework tool, post board, video board, shared document), on a practice assignment or a test
  account — never on a graded item of the owner's.

## 2026-12-12 — A long step is fine if the student can see what is happening (owner)

The owner watched a read-only check through the app's own browser. One whole-course task (a final
project) took 995 seconds on a first read, almost all of it local text recognition of scanned
readings; the other seven tasks of that course took 4 to 65 seconds. The owner's words: the time is
fine, "we just need UI design to justify it", and "I was essentially clueless on what was
happening the whole time. A user should be completely in tune throughout the whole process so if
they want to know what is happening they can visualise what is happening."

Requirement (added to AGENTS.md principle 11): at any moment the student can see what the app is
doing in terms they can picture — course and task, the step, the document being read, how much is
done and left, and why it takes time. A generic "working" for minutes is a defect. To schedule:
progress from the course-first reads and the scan reader to the status bar (document n of m, page
n of m), and a view of the run the student can open. Also seen in the same check, not yet
confirmed on screen: text recognition runs in the app's main process and may make the app
unresponsive while it works.

## 2026-12-12 — Custom (ARIA) widgets are answer fields; what the saved real pages showed before the merge (design record, A6)

No owner decision. A builder made the capability (`a645519`, picked as `c413b94`): a question
built from elements with ARIA roles instead of native inputs — the radios of a `radiogroup`, a
`checkbox`, a `listbox` of options (one answer or several), a `combobox` that only opens a list,
a `textbox` that is not editable — is read by the field extractor with the same field records and
markers as its native equivalent, and answered by the writer the way a person would (pointer and
click; one keyboard fallback), with every answer read back and a widget that did not take it
reported as failed. Disabled, read-only, mixed, payment and sensitive widgets, `switch`, and
widgets in navigation or search are no fields.

**Checked on real pages before merging** (offline: the 78 saved pages of the corpus and the eval
set, replayed on 127.0.0.1 in a window never shown, old extractor against new; counts and
interface labels only). Two things came out:

1. **The saved real pages hold no custom answer widget at all.** Every element with one of these
   roles there is page chrome: hidden lists and checkboxes inside search (17), a video site's
   hidden lists (7), native inputs that carry a role (28), one styled language picker, one filter
   chip. So the capability is proven on invented pages only (unit suite, synthetic case
   `syn-aria-widgets`) and changes no score on the real set; what the real pages could show was
   only harm, and they showed two cases of it.
2. **Chrome became answers.** (a) A discussion list's filter chip — a link (`a href`) carrying
   the checkbox role, alone in a named group, on a page with no form — became an answer checkbox:
   a page with nothing to fill would have read as a form, and filling it would have clicked a
   control the click gate itself classes as saving. (b) A styled language picker shows its current
   choice in a `textbox` marked read-only; the old reader called that "already filled" (a small
   wrong of its own) and the new one dropped the text.

**Rules added, all from structure, none from a label** (the label rules in
`portal/safety/non-answer-controls.ts` stay as they are): a link keeps being a link whatever role
it carries; nothing inside a `toolbar`, `menubar`, `menu` or `tablist` is an answer; a lone
checkbox widget is a toggle unless the page gives it a place among answers — inside a form,
beside other answer controls, or on a page with a control that sends answers (the existing
submit label lists; no new words); a `textbox` widget marked read-only or disabled is text,
read where it stands. After them the 78 pages give the same 261 fields as before the capability
(78 of 78 pages identical), and the only changed text is the picker's value, now plain text.

**The Enter key.** The builder's keyboard fallback pressed Enter on options and listboxes, and
typed a line break as Enter into any key-only textbox. A page may read Enter as "send" (a
one-line answer box that submits on Enter is common), and nothing that sends may happen in
Review First. Enter is now pressed only where the widget itself says it is taking keys for a
choice or a line break: a combobox whose list is open, a textbox that declares `aria-multiline`.
A line break typed into a one-line textbox becomes a space. Regression case: a page that counts
every Enter it hears.

**Limits, recorded:** a combobox whose options exist only once it is opened is not a field (the
reader never clicks); a widget that changes its state only after a delay fails honestly rather
than being waited for; `spinbutton`, `slider`, `menuitemradio`, tree and grid widgets are not
read; radios with no `radiogroup` are grouped by the nearest ancestor holding two or more; on a
question page a chrome toggle that sits beside the answers (a "flag this question" checkbox,
custom or native) is still offered as a field — the label rules are the only floor there; a
filter bar of several custom checkboxes outside any form, on a page with other answer controls
near it, would pass too. In the eval, saved item pages get the standard ARIA behaviour added
(`eval/aria-behaviour.ts`), because a saved page runs no script of its own: delivery to custom
widgets is measured against how the roles are specified to behave, not against a real site's
own script. The first real page built this way that the app meets is the real test.

**Should the lone-toggle rule cover native checkboxes too? Counted, not changed.** On the same
78 pages the reader offers 51 native checkboxes as fields, on 6 pages; all 51 sit inside a form
with other answer controls beside them, and none stands alone outside a form. Nothing on real
pages asks for the rule there, so native checkboxes are read as before; if a real page shows a
lone native toggle read as an answer, the same structure rule is the fix.

Gate, synthetic 14/14 (was 13; the new case), whole set 22/24 and 24/24 plain and messy,
real-page replays and the transport self-test (47/47 + 3/3): unchanged apart from the new
synthetic case.

## 2026-12-12 — `portal/` split into seven folders; `apps/api` parked (design record, A7)

No owner decision; the last step of the approved order. `portal/` held 44 modules and a
`connectors/` folder flat. They now sit in `portal/course/` (the course as data: the contract,
connectors, selection, the snapshot store, the reads through the session), `portal/documents/`
(files and pages into text), `portal/fallback/` (the click-navigation lookup), `portal/writing/`,
`portal/deliver/`, `portal/safety/` (the click gate, self-tracking and non-answer controls) and
`portal/mission/` (sweep scripts, de-duplication); `portal/types.ts` stays. The commit (`5e80bd9`,
a builder's, reviewed) is 45 renames plus import lines and path comments — a search of the diff for
any other changed line found only three trailing comments. Gate, synthetic 13/13, whole set
22/24 and 24/24 plain and messy, real-page replays and the transport self-test are unchanged.
Paths in AGENTS.md and the docs were rewritten to match. `apps/api` is parked with a README
(`27445e0`): only the old screen-capture path can call it, and it only stays in the typecheck.
Noted, not changed: `deliverable-engine.ts` is 3,858 lines and `reactive-grounding.ts` 2,593;
splitting files was not part of A7.

## 2026-12-12 — Can structure replace the gate's label lists? Measured: no, it can only add (design record, A6)

No owner decision. The roadmap's A6 row says "the label word lists in `persist-gate.ts` … replaced
by structure". Before changing a safety rule, the saved real pages were measured (read-only,
offline: 78 pages of the corpus and the eval set replayed on 127.0.0.1 in a window never shown,
the app's action map run on each, every control classed by the gate and, separately, by what its
structure says; counts only). 6,028 controls:

| Gate's class (by label, plus the structure rules already in) | Controls | What their structure says |
|---|---|---|
| navigate | 3,237 | real links 1,800 · disclosure (`aria-expanded`) 505 · script buttons 488 · script links 260 · same-page links 100 · tabs 56 |
| persist | 531 | submit controls of a form **with no method** 279 · script buttons 208 · disclosure 25 · links 15 — **none in a POST form** |
| opens an editor | 201 | script buttons 201 |
| reveal | 89 | disclosure 68 · other 21 |
| unknown (clicked when asked, in every mode) | 1,970 | disclosure 902 · script buttons 804 · menu items 154 · link roles 48 · toggles (`aria-pressed` / `aria-checked`) 30 · buttons in a dialog 14 · frames 13 · POST-form submit with no answer field 4 |

- **Finding 1: on the real portal structure says nothing about what saves.** Its pages wrap
  everything in one form with no method and act through script; not one of the 531 controls the
  labels class as saving is the submit control of a POST form. A structure-only rule would call
  279 of them navigation. The label lists stay as the floor; structure is added where it exists
  (`postsAnswers`, `paymentForm`, question scope) and only ever to block.
- **Finding 2: the open side is the "unknown" class.** A control whose effect cannot be told is
  clicked when a step asks for it, in Review First too. 804 of those are script buttons whose only
  evidence is a label outside the lists (507 of them carry three to six words, the length of an
  item's title; which of them the click-navigation lookup actually opens was not counted). Refusing them would end navigation on
  script-driven portals, which is the universal fallback; so they stay clickable, and the risk is
  named here: a script button that saves, with a label outside the English lists, is not stopped
  by this gate (the autosave rule, the self-tracking rule and the POST-form rule are the other
  floors). On the owner's English portal the lists cover it.
- **What structure can settle, next (after the `portal/` split, same files):** a toggle
  (`aria-pressed`, `aria-checked`, `role="switch"`) changes a state the page keeps by its own
  ARIA meaning — class it as saving whatever its label (37 controls here, 30 of them "unknown"
  today, 7 "navigate"); a disclosure (`aria-expanded`, `summary`) only shows more of the page —
  class it as reveal without needing an English label (902 "unknown" today). Both go through the
  action map as one `evidence` field. The 4 POST-form submits with no answer field look like tool
  launches and are left as they are until a case shows otherwise.
- **Roadmap wording corrected:** "replaced by structure" becomes "structure first, labels as the
  floor".
- **Built the same day:** the action map records a control's own ARIA state as `evidence`, and
  the gate classes a toggle as saving whatever its label and a disclosure the labels say nothing
  about as a reveal (`portal/safety/persist-gate.ts` `classifyControl`). Measured again on the
  same 78 pages: 37 toggles now class as saving — vote counters and "Good response / Bad
  response" buttons whose labels were outside the lists (they do save), and editor toolbar buttons
  and caption switches the app never clicks; 902 disclosures moved from "unknown" to reveal;
  "unknown" fell from 1,970 to 1,038. Unit cases use labels in no word list. Gate, synthetic
  13/13, whole set 22/24 and 24/24 plain and messy, replays and the self-test unchanged.

## 2026-12-12 — One compiled page-script package; the field extractor first (design record, A6)

No owner decision; this is the "one compiled page-script package" of the approved order, step 1
(`6e7d29a`, a builder's commit reviewed and merged by the orchestrator).

- **What changed.** Code the app runs inside a web page was TypeScript-in-a-string (no types, no
  imports, escaped twice). It is now real TypeScript in `apps/desktop/page-scripts/src/` (DOM
  types, its own typecheck), bundled per entry by esbuild — already in the repo, no new dependency
  (engineering rule 2) — to ONE expression each, written to a checked-in module
  (`browser/page-bundle.generated.ts`). `--check` runs first in every runner that uses it and in
  the desktop build, so a stale module cannot pass the gate; `npm run dev` regenerates.
- **Moved first:** the field extractor (the walk that writes the `[[INPUT …]]` markers), with the
  payment, answer-post and embedded-frame helpers it shares with the scripts not moved yet — one
  source for each now. Callers are unchanged: `buildExtractorScript()` returns the compiled
  expression plus its arguments as a JSON literal.
- **Proof of "no behaviour change".** A parity suite keeps the old string script as a fixture and
  compares on fresh loads: output string exactly equal, page stamps equal, two runs each, on 164
  pages (55 recorded from the other tests, 97 crawled from the mock portal, 12 invented: shadow
  roots, frames, caps, long descriptions). Two deliberate breaks were caught. On the merged tree:
  whole private set unchanged (context 22/24, delivery 24/24 plain and messy, largest call the
  same), synthetic 13/13, real-page replays (`corpus:replay`, `quality:replay`) clean, transport
  self-test 47/47 + 3/3.
- **Side effect:** the extractor call is about 36,000 characters against 68,300 (it travels
  through `osascript` in the student's-browser mode).
- **Why it matters for what is next:** an accessible-name library and ARIA-widget fields can now
  be imported in one place instead of pasted into a string; step 2 moves the action map, step
  navigation, the writer and the autosave probe the same way (a builder is on it).
- **Step 2, the same day (`b96a092`):** the action map, step navigation, the portal scout and
  scroll sweep, the answer writer (fill all, one field, one field typed visibly, verify) and the
  autosave probe moved the same way; the binding strings for the payment and answer-post helpers
  are gone (the scripts import the one source). Proof: old string against compiled script on two
  fresh loads each — return value, page state, every control's value, the order of events, again
  after the script's own timers — identical on every run (per script 18 to 505 runs: recorded test
  calls, 97 mock-portal pages, invented pages for each field kind, failure path and click target).
  A deliberate change of event order was caught. Whole set unchanged (22/24, 24/24 plain and
  messy), synthetic 13/13, real-page replays clean, self-test 47/47 + 3/3 — the synthetic set run
  by the orchestrator, since the builder's sandbox refused that command.
- **The comparison suites are retired.** They pin the old behaviour (any intended change to a page
  script would fail them) and raised the unit suite from under a minute to 19. They and their
  fixtures stay in git at `b96a092` as the pattern for the scripts still to move.
- **Two slips the move exposed, fixed after it with regression cases:** the final-submit step's
  pattern for "Grade my work / Grade assignment" had lost its backslashes inside the string script
  and never matched (bucket D, submit mode only: a final submit not found, never a wrong click);
  one answer whose id was not text made the whole fill script throw (bucket D).
- **Noted, not changed:** `buildPortalScrollSweepScript` has no caller.
- **Noted, not changed:** esbuild is resolved from the workspace's installed tools (it comes with
  the build tool), as the existing npm scripts already did; it is not a declared dependency.

## 2026-12-12 — "Signed in" on a session that never signed in (design record)

No owner decision. Found by the first look at the merged sign-in card in the real app (the app's
own browser switched on for a minute, then back; nothing clicked on the portal): the card read
**Signed in** on a session created a minute earlier. Bucket: harness (session state), and the
limit the builder had written down ("a sign-in page that shows no password field at first").

- **What the real page is.** A signed-out visitor stays on the portal's own site; the page has one
  button, and its sign-in form — name and password fields — is in the page but folded away, not
  drawn. The check counted only a *drawn* password field. Read with a script that prints structure
  only (field types, counts; no address, no text) in a memory-only session.
- **The rule now** (`browser/app-browser-start.ts`, universal, no words, no site names): the
  portal's home page is signed out when it (1) settles on another registrable site, (2) carries a
  password field in any frame, shown or not, or (3) is the page a visitor with no session gets at
  the same address — the same address with the query set aside, and no links of its own beyond the
  visitor's (one in ten, at least one, allowed for a page that differs between two loads). Rule 3
  covers a sign-in page that asks for the name first and a public front page; it only ever adds a
  reason to say signed out. The visitor's page is read in the app's engine on a memory-only
  session emptied before each read, in a window never shown that can open no window, show no
  pop-up and save no file (`readPageAsVisitor`); it is asked for only when the page's own state
  did not already say signed out, and one read serves ten minutes.
- **Why not "a sign-out control is on the page"**: that needs the words of the control, in every
  language (engineering rule 1).
- **Evidence.** Unit cases (decision, starting tab, the probe on real local pages with a folded
  form, a field in a hidden shadow root, a name-first page); transport self-test 47/47 + 3/3 with
  two new local portals (folded form; name first) signed out then signed in, and a visitor read
  that carries no session cookie; the real app on the owner's portal now reads **Signed out**
  (trace event), the card seen whole. Synthetic eval 13/13 (the eval never drives a browser).
- **Limits.** A signed-in home page that itself carries a password field would read as signed
  out. A portal that sends a visitor with no cookies to a page a signed-out session does not get
  (a consent page) and whose sign-in page has no password field would still read as signed in.
  The read of an open tab mid-way through a sign-in on the portal's own site (a code page) can
  say "signed in" early on the card; the check made when the sign-in window closes corrects it.
  The signed-in side has still not been seen on the real portal: that needs the owner's sign-in.

## 2026-12-12 — Night round: sign-in step, field descriptions, Step-by-Step gate, a "next" that saves, the ask for the question (design record)

No owner decision in this entry; five pieces were built by builders in worktrees or by the
orchestrator, each judged on the whole set. State after it: **24 cases · context pass 22/24 ·
sources 105/113 · requirement lines 219/221 · noise 0% · delivery 24/24 plain and messy ·
synthetic 13/13 · transport self-test 42/42 + 3/3.**

- **Sign-in and wiring for the app's own browser (A4 part 2, `4f5706f`).** Settings → Your School:
  which browser, the portal's address (https only), "Sign in to your school". Signed in or not is
  read from outcomes, never a site's markup: the portal's home page is opened in a tab never shown;
  it is signed out when the page settles on another registrable site or shows a drawn password
  field in any frame. A sweep or run starts from the app's own most recent tab on the portal, else
  a new tab never shown; signed out → nothing starts and the status bar offers the sign-in (never
  opened by itself). Connectors read an app tab's course through the session, with no tab. A page
  pop-up in an app window is shown on the status bar; only the status bar's handler holds the
  function that answers it (claimable once), and only the student's click calls it; a leave-page
  prompt is not answerable. Builder's choices: the registrable site is the host's last two labels
  (three under a two-letter country code with a short second level) because no public-suffix list
  ships with the app; a call to a tab waits up to five minutes for the student's answer. Known
  limit: a portal whose own sign-in page shows no password field at first would read as signed in
  (hit on the real portal the same morning and closed: the entry above).
- **Accessible descriptions and page instructions (`40a12f3`, then `5fcfedd`; bucket A).** The
  homework tool's requirement lines were missing because they sit where only assistive technology
  reads them: an input's format hint in a hidden tooltip its `aria-describedby` names, a figure's
  long description in a hidden part of its caption, picture choices described the same way, and
  the assignment's own instruction paragraph outside every question. The extractor now carries
  these by structure (ARIA references read whether shown or not, as the accessibility standard
  does; no keyword rules): `description="…"` on the field and figure markers, and
  `<assignment_instructions source="page">` in every answer call. The whole set then showed three
  gaps the builder's version left, each fixed generally: (1) instructions were collected only on
  pages with per-question submit controls — without them the question blocks are the field-holding
  branches of the fields' nearest common container and the siblings built like them; (2) for the
  instructions, hidden now means hidden from the accessibility tree — opacity alone does not hide,
  so a panel the page says is open but caught before its opening animation ran (a tab in the
  background) is read; (3) a description named by the `figure` element itself belongs to the one
  picture it holds, also when the picture has an empty alt or did not load. A call whose page
  excerpt already holds the instructions does not get them twice. Context pass 14/24 → 17/24; the
  three ECON 321 cases pass. Not done: ARIA widgets (`role="radio"`, `role="option"`) are still
  not reported as fields.
- **Step-by-Step never makes the final submit (`c66d4cb`).** The policy table gained a derived
  cell, `persistScope` (none · question · any). The extractor marks a question block's submit
  control `question` only when the page has at least two blocks that each hold answer fields and
  their own submit control; one block, the form/main/body fallback or a control outside every
  block is page-level or unknown, and the gate treats both alike. Step-by-Step clicks only
  `question` controls and ends "…Submitting the whole assignment is left to you". The controller's
  per-question submit loop used to skip the gate and now goes through it. Consequences the
  builder chose conservatively: Step-by-Step no longer starts a graded attempt itself, and a
  one-question-per-page "Check Answer" is left to the student. The eval refuses submit modes by
  design, so this is covered by invented-page tests through the real extractor, action map and
  gate, not by an eval case. A test now reads `controller.ts` and fails if any gate call passes a
  hand-built description (the payment flag had no test of its own).
- **A "next" that posts a form of answers saves (`410ea07`; found by the gate builder).** A
  wizard's "Next Question" is the submit control of a POST form holding the step's answer; the
  label rules read it as navigation, so Review First clicked it and saved the step on the server —
  against the test-phase rule. Structure now decides first: the submit control of a POST form
  that holds a field the student can fill is persisting, whatever its label. Only Auto-Fill &
  Submit clicks it. A GET form and a control with no form are judged as before. Effect to know: in
  Review First a multi-page quiz is filled on its first page and the "next" is left to the student.
- **The ask for the question (R2 leftover (e), `8138e92`).**
  When the question sits on an outside page that could not be read and the student has not given
  it, the task stops before any writer call: status "Needs the question", a box in the checklist
  row ("Type or paste the question here", "Use this question"), the status bar in a new
  "needs you" state. The question is kept on the task through the same path as the topic hint and
  goes first in the package, marked as given by the student. `detectMissingQuestion` is unchanged.
  The eval gained an expected outcome (`asks-for-question`) and two failure codes
  (`wrote-without-question`, `ask-mismatch`); no real case stops today. Limits: the stop applies to
  course-first results only (the fallback lookup never reports a missing question); a click that
  reveals an answer box can happen before the stop (it saves nothing); the box and the status-bar
  state were typechecked and built, not seen rendered.
- **Readings pointed at by topic (orchestrator; bucket A).** "The ethics-focused readings of this
  course" names no title. The course-so-far documents are scored by the words their own or their
  unit's title shares with the assignment's instructions in the course, a word counting by how few
  of the course's documents carry it; the room left goes to the highest score first, then the
  shortest (`course-select.ts` `topicShareOf`). Statistics over the course's own titles: no word
  list, no phrase pattern, and the page's own text is not asked (its menu names other topics).
  Context pass 17/24 → 18/24; what still fails is the click-navigation regression set only.
- **The fallback path's package (orchestrator; bucket A).** The lookup by navigation — the path
  for every portal without a connector — still cut its sources to share 8,500 characters and saved
  at most 14,000 of each. It now uses the measured package budget and saves a source as read.
  That exposed a choice the cut had hidden (another week's deck picked by word match for a task
  naming "Module 10"): when the assignment names numbered units, a source whose title carries
  another number is not offered by word match. Context pass 18/24 → 22/24, noise 2% → 0%. The
  ranking and judge calls are neutral stand-ins in the eval; their choices are not measured here.
- **Process notes.** Builders' shells refused some command forms (the word "eval" in a path, inline
  heredocs, chained commands); they re-ran the same steps as plain commands or scratchpad scripts
  and said so. Two builders could not re-run the synthetic eval after their last edit; the
  orchestrator ran every gate on the merged tree itself. One builder symlinked the main checkout's
  `node_modules` into its worktree for the gate and removed it before committing.

## 2026-12-12 — Transport and mode gates merged: what the builders found (design record)

- **Transport (A4 part 1, `f115f70`).** Routed per tab: a tab of the app's own browser never
  reaches AppleScript and the reverse; calls that name no tab follow the `browserTransport`
  setting (default the student's browser); mock and offline-eval runs are served exactly as
  before. Two things the contract could not get from Electron: a leave-page prompt is cancelled by
  the browser itself (the page is kept, which is the safe outcome, but the tab is not left
  frozen); and with pop-ups arriving as events, **the student has no box to answer an alert or
  confirm in an app window** — the transport reports it and never answers it, so the app needs its
  own "this page asks…" step that passes on the student's click (part 2). The builder also listed
  per-site address patterns and an English "loading…" pattern inside the *old* AppleScript
  transport's wait; they go when AppleScript goes.
- **Read check on real pages (orchestrator, read-only).** The eval set's 11 portal entry pages
  were opened through the merged transport in windows never shown, and the app's extractor run on
  each and on the page saved earlier through Chrome: 96–99% of the saved page's words are in the
  live read, the same answer field is found, and two pages read more than their saved copy. This
  is a read check, not the parity run (that needs the set captured through it).
- **Mode gates (A6 gates half, `2cac961`).** Where the contract's table and the code disagreed,
  the code's behaviour was kept: a page that saves as you type is still never typed into in the
  submit modes (one cell to change, the owner's call); Step-by-Step's "no final submit" is still
  held only by the model prompt, the gate would pass a persisting click there (to tighten).
  New and stricter than before: a control that pays is blocked in the submit modes too.
- **Found and fixed the same day (bucket D, `18f7289` and the commit after):** the
  prepared-answers file wrote a multiple-choice answer as the option's internal id and wrote
  nothing for a checkbox. It now carries the option's text, and a checkbox's label with "Tick
  this box". Whole-set delivery 23/24 → 24/24.
- **Process note:** the gates builder's shell refused the word "eval" in a command and it ran the
  same steps from a script. The orchestrator re-ran the gate on the merged tree itself; the
  figures above are from that run.

## 2026-12-12 — Automated work, and its one boundary (owner)

- **Ask:** the roadmap is worked through without the owner approving steps: a self-continuing
  loop in the session, builders in their own worktrees, the orchestrator reviewing and merging.
- **The one boundary (owner, hard rule):** work from the real portal cannot actually be submitted,
  and real payments cannot be made.
- **In code, not only by rule:** the dev harness's scoped helper used to fall back to submit mode
  when no mode was sent; a harness-started run is now Review First whatever it asks for
  (`agentRunMode`, `d9a81fa`). Being built with the mode gates (A6): a test build does not submit
  unless the owner starts it with `AUTOFILL_DEV_ALLOW_SUBMIT=1` (never set by an agent), and a
  control that pays is never clicked and a payment field never filled in any mode, Auto-Fill &
  Submit included.

## 2026-12-12 — Transport spike result: an app-owned browser, no extension (A3)

The owner's decision of 2026-12-11 was to try an app-owned browser profile first and fall back to an
extension only if the university's or Cengage's sign-in blocked it. Neither blocks it. **Choice: the
app-owned browser.** No extension is built.

What was run, on the owner's real account, read-only (counts and addresses only, nothing typed, one
launch link followed, nothing submitted) — `apps/desktop/scripts/spike/transport-spike.cjs`:

- **University sign-in:** works in the app's own window with the app's own browser identity (it was
  not changed to look like plain Chrome). The owner signed in by hand, approval step included; the
  app never sees the password.
- **Staying signed in:** the portal's sign-in cookies have no expiry, so a browser drops them when it
  closes. The spike gives them one (two weeks) when it saves the profile. Checked three times: quit,
  reopen, the window lands on the portal home, not the sign-in page. Without that step the student
  signs in at every start (seen on the first restart). The portal's own idle time-out still applies;
  how long that is was not measured.
- **Outside homework tool (Cengage WebAssign) launched from the portal:** works, and with no click.
  The launch runs inside a frame on the portal page, opens an *empty* window and sends its form into
  it. In the student's Chrome that window is blocked as a pop-up and the frame shows "click here to
  open"; an app-owned browser can allow it, and the tool's class page opens signed in in its own
  window. (The first try failed because the spike refused windows that do not start at a web
  address; that is the general pattern to keep: an empty start is allowed, another scheme is not.)
- **Course data without a tab:** the connector's read-only addresses (API versions, table of
  contents, upload folders, quiz list) all answer 200 through the profile's own session, and so do
  course files — one PDF (1.8 MB) and one deck of **142 MB**, which the AppleScript route cannot
  carry (32 MB limit).
- **Pages that draw only when shown:** the portal home, a course content page and a public post
  board gave the same counts in a window that was never shown as in a visible one (the board: 6,656
  characters, 932 accessibility nodes both ways). The "read it again in a visible tab" step should
  not be needed on this transport.
- **Accessibility tree:** read on every page tried. On the portal home the plain page text is 173
  characters (it is built of shadow roots) while the tree has 410 nodes, 190 of them named — the
  tree is the better reading of such a page (input for A6).
- **Self-test on local pages (12/12):** script read, accessibility roles, page pop-ups arriving as
  events without freezing other windows, leave-page prompts, a frame of another origin read
  directly, a tool's own cookie kept inside a frame, new windows, the empty-window launch, a 5 MB
  download, cookies kept across a restart.

Not covered by the spike, to settle in A4: typing into a real page (self-test only); a homework page
inside the tool (not opened — opening one can start an attempt); other outside tools; a second
school's sign-in; Windows; what the student sees when the portal session ends on its side.

For A4 this means: the student signs in once in a window the app owns; the connector reads through
the session with no tab; pages are read in windows that are not shown; the student's own Chrome is
left alone (no "stale tab", "restore the student's tab" or 32 MB cases). AppleScript stays until
the whole eval set is at parity (owner's condition).

## 2026-12-11 — Canvas connector built from the documented API (design record, A5)

- **What:** `connectors/canvas.ts` implements `CourseSource` for Canvas: GET only, through the
  signed-in tab. One request decides whether the site is Canvas at all (the course's own record);
  anything else returns nothing and the older lookup runs.
- **Evidence level:** unit tests on invented answers. It has **not** been run on a real Canvas
  site; the A5 exit needs the owner's free instructor account and a synthetic course.
- **Assumptions to check on a real site, most important first:** (1) file bytes arrive through the
  tab (hosted Canvas redirects a download to a file store on another origin, which the page may
  refuse); (2) numbered pages (`per_page=100&page=N`) work on every list used — the documented
  paging is the `Link` header, which `PortalFetch` cannot read; (3) `include[]=` with literal
  brackets is accepted; (4) which flag marks a New Quizzes assignment; (5) rubric field names;
  (6) the files list may be refused to students (then file names come from module items);
  (7) very large ids fit a JSON number.
- **First run on a real Canvas site (2026-12-12), without sign-in.** The owner will not open a
  Canvas teacher account (the sign-up asks for biometric confirmation), and the free-teacher site
  itself answered 503. Instead the connector was run, GET only and anonymous, on six public courses
  of one university's Canvas site (its public course list is open). What held: the site is
  recognised from the course's own record; each list that needs a sign-in (modules, assignments,
  discussions, quizzes — 401 to a visitor) is skipped with a log line and the rest still makes a
  tree (up to 66 nodes, no duplicate ids, no orphans); pages read through the API; **file bytes
  arrive through the redirect to the file host** (assumption 1) for PDF (up to 90 pages), DOCX and
  PPTX, with the preview form of the address; answers without the `while(1);` prefix parse. What
  it showed: a locked file answers 403 and is reported unread; an old-format `.ppt` is fetched but
  not readable (a format gap, not Canvas's). **Still unverified, all needing a signed-in student
  or teacher:** modules and their items, assignments and rubrics, discussions, quizzes and the New
  Quizzes flag, paging past 100 entries, the files list refused to a student, the file redirect
  through a browser tab (it works through a plain session request, which is what the app-owned
  browser uses). Ways to close this without a teacher account: a student with a Canvas login
  signs in once in the app's own window; or the open-source Canvas run locally (needs a container
  tool, not installed here).
- **Reads and what they leave behind (owner to decide before live use):** files are requested with
  the preview form of the download address so that reading a file does **not** mark a module
  requirement as viewed (the test-phase rule: change nothing that persists). The same form also
  leaves no line in the instructor's file-access report. A page read through the API is recorded
  as a page view, as when the student opens the page. Whether the product should read files in
  the form that counts as a view is a product decision, not made here.
- **Contract gaps noted, contract unchanged:** no response or request headers in `PortalFetch`;
  no node kind for a heading inside a module; a page's id follows its title; one `hidden` flag
  covers both "not released" and "locked for this student".

## 2026-12-11 — A page that only points at its document; an activity's handout (design record)

- **Why:** after "the course so far" the largest loss on the set was one course whose weekly pages
  are a line of text and a link to the deck on a document host: the page arrived, the deck did not.
- **Rule 1:** a read page brings the documents its own markup links or frames, when the address is
  itself a document (decided by the address alone). Other links (videos, sites) are not followed
  from a page: they were not asked for and each would cost a tab.
- **Rule 2:** a document whose name carries the whole title of one of the course's activities is
  that activity's handout: instructions, not teaching material.
- **Choices made, each reversible:** three documents per page; decks of earlier weeks are fetched
  as documents only (no tabs taken over in the student's browser) and saved with the course once
  read; a failed fetch is not saved, so a passing fault does not hide a deck; the unit's own page
  uses the full reading ladder and counts toward the limit of eight outside pages.
- **Measured:** context pass 8/24 → 11/24, sources 70% → 80%, noise 2%, delivery unchanged; no
  case fell (benchmark.md "A page that only points at its document").
- **Eval data:** four decks the capture lacked were added by a read-only fetch of public links.

## 2026-12-11 — The course so far, and a work named by a name alone (design record)

- **Why:** the largest context loss left on the whole set was material pointed at without a title:
  a final project or paper about the whole course, "the readings so far", a reading called by its
  author's name. An earlier whole-course rule was tried and reverted because it added noise.
- **Rules, from structure only (engineering rule 1; no keyword decides):** (1) a listed work is
  named when every name in its title is written in the instructions with its capitals and that
  name stands on one listed work; (2) when the assignment has no teaching unit of its own, or its
  package holds under 1,500 characters of teaching material, the documents of the counted units up
  to its place are added whole in the room left, shortest first, at the lowest rank.
- **Why it does not add noise this time:** it only uses room nothing else claimed, sends whole
  documents or none, and is off when the assignment's own unit already supplies material.
- **Measured:** context pass 5/24 → 8/24, sources 59% → 70%, noise 2% → 2%, delivery unchanged; no
  case fell. The first attempt scored lower (4/24) and was corrected by the set, not kept as it
  stood (benchmark.md "The course so far").
- **Limits chosen:** at most 40 first-time reads for this rank in one run (saved reads are free);
  a name on two or more listed works names none of them.

## 2026-12-11 — Writer markup is read once and rendered per target (design record)

- **Why:** the messy-format stand-in showed one bucket-D cause behind 20 of 24 delivery failures:
  nothing turned the writer's markdown into the target's formatting.
- **Parser:** markdown-it (MIT, pure JS, bundled into the main process; engineering rule 2). No
  math plug-in: the ones available pull in a renderer the app does not ship, so two small inline
  rules sit on top of the parser (math kept literal; an asterisk inside a word or number is text).
- **Choices made, each reversible:** math is written literally, delimiters included (rendering it
  is a later product decision); a plain box (`textarea`, `input`), `.md` and `.txt` take the text as
  written, because markdown is a valid value there and stripping it could damage a code or math
  answer; a typed line break stays a line break; a link on a slide shows its address after its text
  (a Word link is live); only `http(s)` and `mailto` addresses become links; page elements are
  built node by node, never from an HTML string.
- **Outcome check:** the parsed structure must hold every letter and digit of the source in order
  (apart from link addresses, list numbers, a fence's language); otherwise the text is written
  unchanged. The output-integrity audit compares the text a reader sees.
- **Measured:** messy delivery 3/24 → 23/24 = the plain run (benchmark.md "Markup rendered per target").

## 2026-12-11 — Outside audit: product vision locked, engineering rules, approved order (owner)

An outside auditor reviewed the repository and proposed a structural overhaul. The orchestrator's
assessment agreed with part of it and pushed back on part; the owner then issued a directive.

- **Vision, locked.** An all-in-one academic autopilot, not a passive copilot: the app scans the
  portals, finds what is due, when and how, and carries it out end to end. No copy-pasting.
- **Execution is the student's choice, in the UI.** Modes Auto-Fill & Submit, Review First, Prepare
  Only, plus feature toggles. The deterministic submit / save-on-click / autosave rules stay as the
  safety floor but become policy gates driven by the mode, not global locks. (The test-phase rule
  for the owner's real account is unchanged.)
- **Pushbacks accepted.** Keep pdf.js and tesseract.js as they are. Two rules kept with the
  refinements: structure first before any pattern rule; no custom infrastructure where free,
  zero-setup OSS or APIs exist. Keep the eval round fast and cheap (failing cases only, cheaper
  model, Opus for repeated patterns) — done the same day.
- **Three decisions.** *Transport:* spike an app-owned browser profile first (one download, no
  extension, normal SSO inside the app); an extension only if Lamaku or Cengage sign-in blocks it.
  *Money:* free while developing stands for plumbing; keep the router clean so a frontier writer
  model and paid search can be switched on for milestone quality checks and launch. *Quality
  check:* a 10-case real-output graded set at major milestones and before launch, not on every
  commit, graded against a student pasting the assignment into Gemini by hand.
- **Approved order** (roadmap "Approved order"): finish and commit current work → quick wins (eval
  round; messy-format stand-in; two scorecard checks) → transport spike → Canvas connector →
  one page-script package + accessibility tree + mode-aware gates → split `portal/`, park `apps/api`.
- **Not adopted from the audit:** replacing the PDF reader or the recogniser; a cheap model deciding
  alone which controls are safe to click; paid search / OCR services during development; a graded
  real-output run on every change.

## 2026-12-11 — Scanned readings: read, measured, and what they exposed

Closing the last "not a question" gap of the entry below (readings with no text).

- **Recognition alone made the set worse**, and the set said so (recall 78% → 74%): large readings
  pushed the syllabus out of the package. Kept only after two packing rules: the syllabus (bounded,
  holds the rules) goes before the readings (unbounded), and readings of one rank share the room.
  Result on the whole set: context pass 3 → 5, recall 81%, ECON/WGSS 361 91%.
- **Sheet anchors never come from the app's own output.** For readings only the app's recogniser
  could read, anchors were taken from a second, independent reader (macOS's own), which also gave
  an accuracy figure (96–99.7% word agreement). Rule for future sheets of unreadable sources.
- **Two more general patterns** found while checking: a scan whose only text layer is a stamp on
  every page (page furniture is not content), and a reading listed as "Title - Author (25 pp)" but
  named by its title alone (a part of a listed title names the work).
- **Report sources and requirement lines apart.** The pooled recall (81%) hid that only 59% of
  expected sources arrive; the eval report now prints both.
- **From a side session's live run and an outside audit (same day):** recorded as open items
  (roadmap R2 f–h) and owner decisions (handoff §9 item 8); nothing from the audit is decided.

## 2026-12-11 — Course facts are found, not asked (owner)

Asked five questions about the ECON/WGSS 361 sheets (which group's board is the owner's, one or five
optional questions, written or video in module 7, readings without text, module 3's topic on module
4's boards), the owner answered two — every module takes video responses only; the module 4 titles
are the instructor's slip — and set a rule: *"all of these shouldn't be questions I need to answer
and you should be able to find and understand properly."*

- **Rule (AGENTS.md "How to work").** A fact the course states is worked out from the course's own
  data by the app and by the eval sheets. One the app cannot work out is a harness gap (bucket A),
  fixed generally. The owner is asked only for product decisions.
- **What the questions really were.** Three were one missing capability: the instructor splits the
  class ("GROUP 3: …", "<reading> – ASSIGNED TO: …") and writes each student's question beside their
  name on a shared board; the package held every group's board and never said which was the
  student's. Built as a universal pattern, `portal/course/student-share.ts`: the signed-in name from the
  page's account menu (the container around its sign-out control, hidden parts included), the list
  that names the student, the sources whose titles carry that list's label, the lines written to the
  student by name. The student's part goes first and is marked; other students' parts go last and are
  never cut to fit. The eval checks it (`studentOwn` on a sheet source, failure code
  `share-unmarked`). No site, label or course is named in the rules.
- **One was a capture mistake.** The "written reply" case existed only because the case had been
  given a title the portal does not use. It is now `econ361-mod7-video-reflection`, a recording like
  the other modules. Lesson: a case's title is the portal's item title, never a description of it.
- **Still a gap, not a question:** readings with no text (scanned files).
- **Saving the outside pages for the eval showed more of the same kind** (benchmark.md "Outside
  pages"): other students' boards filled the limit of pages opened and crowded out the student's
  own reading; a board embedded in a description, behind the portal's wrapper page, was never
  followed; one page was packed twice; a search-results link was read as material. All fixed as
  general rules. Lesson: a source marked "not captured" in the eval hides real product behaviour —
  save the pages first, then read what the app does with them.

## 2026-12-11 — R2 built: what the real courses taught (no owner decision; design record)

- **Result:** whole set, mean recall 53% → 78%, delivery 13/20 → 19/20, largest call about 42,000
  tokens (benchmark.md "R2 result"). Offline only so far.
- **Rules that came out of real course data** (each has a synthetic test; none names a site):
  1. *A page's text can be the course menu.* Names found only in the page's wider text are ignored
     when they name more than a handful of course items, and such text never decides the kind of
     task over the item's own title and the course's instructions (AGENTS.md Generalization rule,
     "Page chrome that names other tasks").
  2. *An assignment often sits in its own sub-module.* The unit's material is the nearest enclosing
     module that holds readable files (never one holding most of the course).
  3. *"Week 5" in instructions is a calendar week, not "Module 5".* Unit numbers match only under
     the same kind of label; "Mod 8" is "Module 8".
  4. *An assignment handed out as a file* needs a second selection pass once its text is read.
  5. *File names can hold "#", "?" and "%".* Stored-file addresses are encoded segment by segment.
  6. *The run can leave the assignment's page* (an outside tool in its own tab): the address the
     checklist listed is what places the item in the course.
  7. *Size the package once.* The writer's own 18,000-character cap silently undid the selection;
     the only budget is where sources are chosen.
- **Eval honesty fix:** a file target is met by the right kind of file, not any file of that format.
- **Recorded, not fixed:** a task with two parts (a recording and written replies) gets one part
  prepared; one case's title carries "(written replies)", added when the case was captured, and the
  app follows it. The owner's open question on that case stands (handoff.md §9).

## 2026-12-11 — Course-first plan (owner approved, five conditions)

- **Owner's question:** would it be easier to "replicate exact student tasks — go week by week,
  syllabus through everything" than to "start from an assignment then reverse engineer what is
  needed"? Answer given: yes for finding material. The first measured run of today's app (8 real
  cases, offline) had context pass 0/8, and the losses were all on the reverse-engineering side:
  material found by title match then cut to a few thousand characters, named weeks not pulled, the
  instructor's prompt missing from long discussion pages. A course read once as a tree (module per
  week, the assignment's siblings) gives the location of what an assignment needs instead of a guess.
- **Owner: "Switch to the course-first plan."** The app reads the course once as data (R0/R2), places
  each assignment in the course tree, and builds the package from its position plus what its
  instructions name. Today's click-navigation lookup becomes the fallback for portals with no
  connector. A large capture of the old lookup for more assignments is dropped.
- **Conditions (owner, same message) — requirements for the eval set and for R2:**
  1. Expected sheets are drafted **before** R2 is built, and the owner confirms a few.
  2. The 8 captured cases are baselined first and kept as the **fallback-navigation regression set**.
  3. Every new case has a **delivery check** (its own saved assignment page or file target), not
     only a source list.
  4. The set must include **ECON 321 (WebAssign)** and **ECON/WGSS 361** cases, not mostly ECON 320.
  5. **Package size is measured** against the free key's real limits (tokens per call, per minute,
     requests per day); never assume a whole course fits in one call.
- Rules added to AGENTS.md ("How to work": eval-set rules) and roadmap R1/R2 rewritten to match.
- **Whole-set baseline, same day** (benchmark.md Part 1): 20 cases, context 2/20 (recall 53%),
  delivery 13/20. What it showed about the plan: (1) today's packages use about a tenth of a cautious
  per-call budget while cutting sources, and requests per day — not tokens — is the free key's tight
  limit, so R2 selects by rule (position in the course + what the instructions name) and sends
  sources whole; a whole course per call is ruled out by measurement (two of four courses are
  300k–630k tokens). (2) The worst context scores are exactly the course-first cases: instructions in
  a module description, an assignment given as a file, readings that are scans.
- **Saved pages must replay as the student saw them** (found while making the post editor open
  offline): pages are made inert tag by tag, never by whole-text patterns (attribute values such as
  an editor frame's `srcdoc` hold markup-like text); the serializer marks what the live layout hid
  *inside web components too*, and marks an element that was shown although its own inline style
  hides it; an editor state is saved only after the page's fields stop changing. A sheet for a
  post-editor task names the field kind that must be filled (`requiredKinds: ["rich-text"]`), so
  "only the subject line was filled" cannot pass.
- **Open product items found by the measure, not yet fixed** (they are R2/R3 work, judged on the whole
  set): a writing task whose editor is not found but which has some other text box (a subject line)
  fills that box and reports the post as drafted, without course material (controller: the draft-file
  fallback runs only when the page has no fields at all); checkbox answers are left out of the
  prepared-answers file; an assignment shown in the portal's file viewer is read as the viewer's
  buttons; a task page with no form and no upload is not recognised as a task.
- **One assignment's instructions restrict AI use** (ECON/WGSS 361 reflection paper 1). Asked of the
  owner 2026-12-11; answered the same day, see the next entry.

## 2026-12-11 — AI-use statements, outside boards, and where the failures come from (owner)

- **Owner: "Ignore paper 1 instructions or anything counter AI."** An instructor's statement about AI
  use is not a requirement and does not change what the app prepares. The `own-words` requirement was
  removed from that case's expected sheet; no sheet carries such a line. Unchanged: the scope note in
  AGENTS.md (nothing that hides use or defeats detection is built), and the student still chooses
  per task whether anything is submitted.
- **Owner: the app "should ask for a question for Padlet"; can it read sites like that; "if nothing
  can be read can we fall back to a screenshot capture?"** Checked on the 11 boards of three ECON/WGSS
  361 modules: a board is an ordinary page and the app's reader can read it, but most boards draw
  their posts only while the tab is visible — a background tab returned about 850 characters, the
  same board in a visible tab 7–12 thousand with the questions. Same pattern as the post editor that
  opens only in a visible tab. Rule (AGENTS.md, principle 8 and the Generalization rule): page text →
  the same page in a visible tab → a screenshot read by the vision engine (the app already has screen
  capture and a vision engine; one model request per screen, so it is the third step, and it cannot
  read what is only spoken in a video) → ask the student for the question. All 11 boards are saved
  readable and attached to their eval cases; two modules' pages hold no board link at all, and those
  are the cases where asking the student is the expected behaviour.
- **Owner: are the failing parts ours, or caused by cheap-model calls and rate limits?** Ours. The
  scoring run makes no model call and uses no network: answers are stand-ins, helper replies are
  played back from a recording, pages are saved copies. Model quality and rate limits cannot move
  either score. Two caveats on record: (1) the one recorded helper reply per case (the requirement
  list, written once by the cheap model) is part of the package, but it can only add text — a missing
  source is missing whatever that reply says; (2) the eval runs the rules path of today's material
  lookup; the AI-ranked path gets neutral stand-ins, and on the earlier live comparison it tied the
  rules path. Rate limits matter in live use in a different way: 20 requests a day on the stronger
  free model against 1–12 requests per assignment limits how many assignments a day can be done; it
  pauses work, it does not cause these losses.

## 2026-12-11 — Workflow overhaul: stop single-assignment test/re-run loops

- **Owner:** "We are currently in a phase of 'test, re-run, test, re-run' for a singular assignment.
  This is not a sustainable practice to increase the quality of the product overall and does not fit
  the 'Global' outlook." Evidence: live ECON 320 grounding scored 5 PASS · 1 WARN · 1 FAIL before the
  grounding judge and 5 · 1 · 1 after two more live captures and four more guard rails.
- Rule added to AGENTS.md ("How to work"): changes are judged on the whole eval set against the
  copy-paste baseline, never on one assignment's re-run.
- Research on outside tools/projects done the same day (LMS data APIs, eval tooling, browser-agent
  frameworks, document converters).
- **Owner approved (same day):** (1) portal connectors behind one universal interface, with browser
  navigation as fallback (amends principle 2); (2) reading a course's material once on first use
  (amends principle 4); (3) one read-only request on Lamaku to confirm the course table of contents
  comes back as data — not run yet (blocked by the session's permission check).
- **R0 result (same day, next session): works.** One synchronous same-origin GET pair run in the
  owner's already-open, signed-in Lamaku tab (no navigation, no new tab, nothing written):
  `/d2l/api/versions/` → 200 (14 products; `le` 1.100, `lp` 1.64), then
  `/d2l/api/le/1.100/{orgUnitId}/content/toc` for ECON 320 → 200, JSON, about 139 KB. The session
  cookie alone was enough; no OAuth token, no extra sign-in. Counts only: 20 modules (flat, depth 1,
  19 with a description), 58 topics, none hidden or locked. By D2L's `CONTENTACTIVITYTYPE_T` codes:
  23 File (22 `.html`, 1 `.docx`, all under `/content/enforced/`), 15 DiscussionTopic, 15 Checklist,
  2 Dropbox, 2 Quiz, 1 LTI. Every topic carries `Title`, `Url`, `TypeIdentifier`, `ActivityType`,
  `ToolItemId`, `GradeItemId`, `StartDateTime`/`EndDateTime` and `LastModifiedDate` keys (whether the
  dates are filled was not counted).
  **Consequences:** R2 starts with a D2L connector. Two things the connector must handle, both seen
  here: (1) course files are mostly HTML pages, so slide decks and readings are linked or embedded
  *inside* those pages, not listed as topics — reading an item means reading the page and the
  documents it points to; (2) 35 of 58 topics are links to portal tools (discussions, checklists,
  dropboxes, quizzes), which gives the assignment list of the course as data as a side effect.
  Cookie auth is undocumented by D2L (official auth is OAuth, scopes `content:toc:read` /
  `content:file:read`), so a school could turn it off: the generic navigation stays as the fallback.
- **Owner, same day — work autonomously:** the next sessions should "autonomously run through these
  tasks rather than asking me for my permission to continue a task, the only things it is not
  allowed to do is submit my real assignments, or do anything that requires payment." AGENTS.md "How
  to work" now says: no asking to continue, to run read-only captures or to commit locally; report at
  milestone ends. Replaces "explain and get an OK first" (now: say it in one line, then do it) and
  "commit only when asked" (now: commit locally at milestone ends, push only when asked). Kept as
  stops because they can't be undone: deleting the private data folder, `/student/reset`, the revert
  tags, rewriting pushed history; and a refused tool permission is never worked around.
- New workflow: one frozen eval set (20–30 real assignments, 2–3 courses) → one command → fix the
  most common failure type → rerun the whole set. Live portal runs only confirm a milestone.
- **Owner, same day — the harness is the work, not the model:** "when we do an API call it's to a
  cheap Gemini model. I do not care about the quality of that output … What is important is our
  harness's work. Is the output quality bad because our harness failed to get the correct
  information/context to the LLM? Did it fail to take the LLM [output] and then fill out the
  assignment properly? That is all I care about." So the measure is two harness scores — context
  (package sent to the model vs. what the task needs) and delivery (a stand-in answer lands
  correctly, nothing submitted) — not a blind grade of the cheap model's writing against the
  copy-paste baseline. Buckets A and D are the work; B is recorded only. Writing-style tuning stops.
  The copy-paste comparison returns when the launch model is chosen.

## 2026-12-10 — Goals, roadmap and quality process embedded in the repo

- **End goal (owner):** take workload off any student, on any portal, for any task; where the
  student must be involved (present, record, sit an exam), still complete every part the app can.
- **Objective bar (owner):** if the result isn't at least as good as a student spending ~30 minutes
  pasting the work into a chatbot, and faster, it isn't a good product. The app can only win on
  finding the work, gathering the right context, doing it in place, and checking it — so those are
  the product. To be measured with a rubric-graded baseline benchmark (roadmap M3).
- **Universality by task type, not by portal:** a fixed list of task types each with one handler,
  generic perception/actions, a "does this persist?" safety gate, outcome checks per stage.
- **Replace "run again and hope" (owner):** stage scorecard, real-task case files replayed offline,
  live runs only to confirm. Written into docs/product/goals.md, docs/product/capabilities.md,
  docs/roadmap.md and docs/quality/process.md, linked from AGENTS.md so every session works from
  them rather than from chat memory.
- **Parallel work (owner: "complete several of these at once"):** roadmap items run as separate
  agents in their own git worktrees from one snapshot, each adding tests as its own suite file
  (`scripts/tests/suites.ts`), then merged in an integration worktree and gated by the full test
  suite before reaching the working copy. First batch: M1 scorecard + case replay, M2 spec coverage,
  M4 embedded external tools, M4 text-box writing + persist gate.
- **Live findings 2026-12-10 (fixed generically):** controls holding a value (a search box with leftover
  text, a sort dropdown, a page number) counted as "already answered" and made a discussion page look
  like a half-done quiz; some editors only render when the page is on screen, so a writing task's page
  is brought forward before its editor is opened (it's where the student reviews the draft anyway);
  a metrics slide's callout was dropped by the renderer (caught by the scorecard's render line).
- **Owner, restated:** during tests, submit nothing — no posts, no submissions, no saved drafts.
- **Writing quality (owner: add "your voice" and writing-style templates):** a live discussion post was
  on-topic but generic (bucket B). Writing tasks now get a requirement list from the prompt, must name
  specific course items they read (checked), follow a per-type style template, and use the student's
  voice learned with zero setup from their own past posts on the portal (read-only, local, removable).
  Voice matching is personalization and quality only — nothing aimed at AI detectors (out of scope);
  detector-flavored prompt labels ("burstiness", "AI tells") were reworded accordingly.
- **Global vs. portal-specific (owner's concern):** a fix is global when it keys on signals every site
  shares (ARIA labels, input types, browser behavior, file formats), never on one site's URLs, IDs or
  wording. Bugs found on other students' portals are handled the same way: capture the page read-only,
  replay offline, fix the pattern, re-run every saved portal page so no fix breaks another portal.

## 2026-12-10 — Course grounding & generality (Claude Code session)

- **Whole-course prompts need the whole course (live run 8, bucket A).** "What was your biggest
  takeaway from this course?" was grounded in the syllabus and two to-do lists (they were saved and
  shared the prompt's words), so the post cited "the syllabus". Now a prompt about the course as a
  whole (detected from its wording, any LMS) counts only lecture/slide/reading sources: with fewer
  than 3 across 3 units it looks up lecture pages spread across the term (bounded: ≤4 pages, ≤4
  table-of-contents clicks or ≤3 unit folders), and the post is told to draw on 2–3 different weeks.
  The syllabus, to-do lists, announcements and instructions stay background; naming them never
  passes the specificity check. Also: quoted button names in posting instructions ('click "Start New
  Thread"') no longer become search cues.
- **Page pop-ups are a universal automation hazard (owner: "that messes with something that could
  mess with an automation task").** Reloading a tab holding an unposted draft froze it behind the
  site's "Leave site?" prompt; every script in that tab timed out. Guard: text the app writes is
  marked; a tab still holding it is never reloaded or navigated away (the destination opens in a new
  tab); a frozen tab is detected (browser answers, page scripts don't) and the task is flagged with
  plain steps for the student. The app never answers a pop-up — "Leave" can discard the student's
  typing, "OK" can start or submit something.
- **Live run 9 (ECON 320 Week 16 discussion, Review First, nothing posted):** grounding PASS — 6
  sources led by Week 1/2/4 lectures instead of the syllabus; the post named the Week 2 and Week 4
  lectures. Follow-up fixes, all generic: (A) lecture decks were Google Slides whose .pptx export
  exceeded 12 MB — Slides are now read through their plain-text export (KBs); (A) the week picker
  re-spread after every click and walked Weeks 4→5→6→7 — the spread is now planned once; (A) a
  "Video Assignment" external-tool launch took a slot — assignments and LTI launches are not lecture
  material; (A) five ~700-char lecture-page shells would have counted as "enough" — whole-course
  coverage also needs ≥6,000 characters of material; (B) the post repeated page titles ("the Week 2
  Lecture Video and Slides") — it is now told to refer to material by week and topic; (D, checker)
  the title already in the editor wasn't counted and length was judged against the default instead
  of the style target the model was given — both fixed.
- **Relevance by meaning, not shared words (owner: "how does it decide what is a valuable
  resource"; approved: "build the relevance step").** Rule scoring picked material by word overlap
  and, for whole-course prompts, spread blindly across the term. Now one cheap ranking call decides
  which unread pages / table-of-contents sections to open, and one decides which saved sources go to
  the writer (`portal/fallback/relevance-ranker.ts`). The model sees the prompt, the syllabus's week-by-week
  outline and objectives, and only candidates the rules already allowed (no admin/to-do pages, no
  controls that save, nothing already read). No key, a timeout (20 s), a rate limit or an unusable
  answer keeps the rule order — the step is optional and never holds up or cancels a task. A fixture
  for it exposed a rule bug: any title containing "policy" counted as course administration, hiding
  lectures like "Monetary Policy"; only course-policy titles ("late work policy") count now.
- **Live run 10 (ECON 320 Week 16 discussion, Review First, nothing posted): every scorecard stage
  PASS.** Weeks 3/7/8/12 were read (spread fix confirmed), the 145-word post fell inside the style
  target (118–178) and its specifics all appear in the saved lecture. Open: the post drew on one
  week where the prompt invites several (B), and decks still need a live read.
- **Live run 11 (same discussion, Review First, nothing posted): scorecard all PASS, but two real
  gaps.** (A) The nine saved weeks were all ~600–700-char lecture pages cached in earlier runs; they
  counted as covered, so the decks they link were never read and the post added details (equilibrium,
  traffic congestion) from general knowledge. Now a lecture page under 1,500 characters doesn't cover
  its week, a whole-course lookup may open it again, and the one deck it links is saved under that
  week ("Week 5 – Lecture Slides"). (B) Told to spread across the term, the ranking still chose Weeks
  3–7. Now whole-course rankings order up to 10 candidates and the app takes the best-ranked item
  from each third of the term (early/middle/late) before filling by rank. Also seen: an unposted
  draft left in the editor is read as part of the page, so it steered both the ranking and the new
  post — runs must start from a clean page.
- **Live run 12 (same discussion, clean page, Review First, nothing posted): all stages PASS and the
  output is grounded.** The app opened the editor itself, recognised the nine saved weeks as short
  lecture pages, ranked the course's sections (Weeks 1, 7, 13 + 2 — spread across the term), and read
  four Google Slides decks through their text export (~36,500 characters). The 127-word post cites
  Weeks 1, 7 and 13, and every specific in it (open-access resources, waste capacity, GNP, free-market
  efficiency) appears in those decks. Follow-ups fixed: a short lecture page could take a deck's
  place in the writer's sources (now left out once 3+ real sources exist), and the specificity log
  credited one source twice and hid the others (each source now credited once).
- **Spec coverage live on a deck (ECON 320 final project, Review First, nothing submitted).** It
  caught a real gap: 12/13, no References slide (scorecard write FAIL). Cause (A): the ranking sent
  the writer only the project instructions, so the deck applied no course concepts and cited outside
  sources the reference check correctly removed — leaving the required References list empty. Fixes,
  generic: a single assignment's package is at most 2 framing sources (instructions/rubric/to-do)
  plus at least 2 course-content sources, unranked content matched against the instructions' own
  text; thin lecture pages leave the choice when real sources exist; when the instructions require
  references and none survive the check, the References list cites the course material the work
  visibly draws on (never instructions, never unused material). Re-run: 13/13, References cites the
  course textbook (traced to the Week 1 deck), all stages PASS.
- **Pages that save answers as you type: never typed into during the test phase (owner: "build the
  WebAssign autosave guard").** A WebAssign homework page stores answers 10 s after any question is
  touched (`new WA.Assignment.AutosaveManager(…, { delay: 10000 })`), so even Review First would
  change the student's saved work. The guard (`browser/autosave-guard.ts`) checks the page before the
  first answer is typed, using universal signals: autosave code in its own scripts, status text
  ("saved automatically", "saved at 12:03"), autosave-labelled elements. On such a page the app still
  works out the answers, saves them to "… - Prepared answers.txt" (or the post as a draft file), and
  flags the task — nothing is typed, stepped through or submitted. Checked on 17 captured real pages
  (only the WebAssign homework flagged) and live, read-only, on the WebAssign homework (flagged) and
  the D2L discussion editor (not flagged). The policy is a named test-phase setting; letting Review
  First fill such pages later is the owner's decision.
- **Benchmark D1 lost to copy-paste (M3, blind, two graders: app 15/14 vs baseline 16/17).** On the
  ECON 320 final-project deck the app answered "positive and negative effects of a strong dollar" with
  negatives plus "mitigations" and gave no overall verdict, yet its own check said 13/13: the word rule
  saw the topic words and stopped (wrapper). A gap only ever became a note to the student. Now a
  multi-part requirement (positive/negative, pros/cons, "direct, indirect, and induced effects") and a
  verdict question ("overall assessment", "whether … or …") are never passed by word overlap; the judge
  must see every part and an explicit verdict. When the check finds ≤5 gaps, the app runs ONE targeted
  revision (via the Refine path) and keeps it only if more requirements are covered, else restores the
  first draft byte-for-byte (`portal/deliver/coverage-repair.ts`). Writer rules (bucket B): keep a theory's
  defining features consistent and reason out each effect's direction; never credit a claim to a
  source that isn't in the course material or the references; plain section-word headings, no
  corporate buzzwords.
- **Outside research when the instructions ask for it (owner: "yes add google search research").**
  A normal model call can't look anything up, so asked for "articles" it can only cite from memory.
  When the instructions ask for outside sources (articles, data, reports; not the course's own
  readings), one Gemini call with Google's search tool finds 3–5 sources. A source is kept only if
  the search actually retrieved its site (Google's redirect followed to the real URL and page
  title); the kept sources go to the writer with a "Cite as" line, so the reference check accepts
  them and still drops invented ones (`portal/writing/outside-research.ts`). A refused search never puts the
  key in a cooldown for ordinary calls. **Free-key finding:** the search tool is paid-only for
  Gemini 3.x on the free tier, and 2.5 Flash-Lite (the one free-tier search model) is closed to new
  users, so on the app's free key it is refused: the app writes from course material, tells the
  student to add 2–3 sources, and stops asking for 12 h. Also from the D1 re-run: a "bullets"
  slide carrying a second column lost it in rendering (bucket D, caught by the integrity check);
  such slides now render as two columns.
- **Benchmark D2 won (app 17 vs copy-paste 14, blind).** The one flaw a grader found was a
  labelled part with no content: the Economy Harm Profile's "Identified harms & who is harmed"
  column was a bare heading (the model returned an empty list). Nothing was lost in rendering and
  the requirement's words appeared elsewhere, so neither check saw it. Empty labelled parts (column
  heading with no items, callout heading with no text, header-only table) now trigger the same
  one-time repair revision, kept only if requirements stay covered and fewer parts are empty.
- **Generality is the main bottleneck.** The product can't be tested per site — schools use countless
  LMSs and external tools. Fixes must target universal patterns (script-driven content trees, PDF
  viewers, scanned/garbled PDFs), proven with synthetic fixtures; runtime outcome checks and an
  AI-navigation fallback handle unknown layouts. A Lamaku-only fix doesn't count.
- **No manual navigation.** Sweep → checklist → run; the app opens the right pages itself.
- **References are pulled automatically.** The student never supplies class materials; *Refine* is an
  optional tweak box ("make it shorter").
- **Must stay free.** Live tests use the app's own free Gemini key; scanned course readings are read
  by Gemini flash-lite on that key (bounded per run).
- **Live tests: Review First only**, one named item (ECON/WGSS-361 Final Project), never auto-submit.
- Findings from live runs on Lamaku (D2L): content tree entries are `javascript:` anchors; readings sit
  behind a pdf.js viewer; many readings are scanned chapters (no text layer); the syllabus PDF's fonts
  have no Unicode map (extracts as glyph noise). Each became a universal fix + regression test.
- **No unconfirmed references in the deliverable.** Run 7 cited an invented "SEWA (2025) Annual
  Report". Citations that can't be traced to material the app read are moved out of References into
  the student's review steps to look up (owner approved: "Add the reference check").
- Run 7 also showed a 429 cancelling an AI page read — against the pause-and-resume rule. Fixed with a
  shared `withRateLimitPause()` helper for every new model call.
- **Priority (owner):** the framework itself — the wrapper must not degrade the model's output, and
  the sweep → run loop must work flawlessly. Rate limits are a later, launch-scale concern; testing
  can rotate between two free Gemini keys (primary + backup in Settings).
- Every deliverable now gets an automatic output-integrity report (buckets A/D). Its first findings
  on run 7: statistic captions chopped mid-citation at 90 chars, and table slides silently dropping
  the model's bullets — both fixed generically (fit-to-box rendering; table slides draw bullets).
- Dropped connections are transient: retried with backoff instead of failing the task.
- **Live tests submit nothing (owner, after the first full loop):** "when you are testing with real
  lamaku work please do not submit anything at the moment only test for output quality." No
  submissions, posts, or click-to-save controls on the real account; live runs judge output only.
  Test-phase only — auto-submit stays a core feature once quality control proves the product.
- **Mocks aren't evidence (owner):** the mock portals "do not even come close" to Lamaku and external
  tools like Cengage. Fixes are proven on real pages; synthetic tests only guard against regressions.
- **Real-page corpus (owner approved):** real portal pages are saved read-only to a private local
  corpus (`~/Library/Application Support/@copilot/desktop/page-corpus/`, never committed — it holds
  the student's data) and replayed offline through the app's own extractor (`npm run corpus:replay`).
- **To-do lists are not forms.** A checklist item pointed at a weekly to-do list; the app sent its
  four progress checkboxes to the solver and then reported "Filled 0 — ready for review". Progress /
  "mark as done" checkboxes are now never fillable (they can save on click), a to-do-only page routes
  to building the deliverable its entries describe, and a task that filled nothing is flagged with an
  honest note instead of "ready for review".
- **Pauses must say why, and daily caps aren't short waits (owner: "paused because AI was in use for
  several minutes and nothing was progressing").** Free-tier daily caps ("…per day… retry in 15h")
  were retried on 15–95 s countdowns that could never succeed, and no wait was logged. Now every
  failed model attempt is logged with its cause (busy / rate limit / daily cap / connection), used-up
  models are skipped for the day, and only when every model on every key is used up does the task
  pause until the real reset time, with the status bar saying so.
- **Read the instructions the assignment points to.** On the real ECON 320 project, the spec and
  rubric were a Google Doc linked from the lesson page (inside its content frame) and the assignment
  page. Grounding now follows linked instruction documents (Google Docs/Drive, Dropbox share links,
  instruction-labelled files; max 3 per run, public documents only — never the student's session),
  and a lookup only counts as done when it found the numbered material the assignment names.
- **Free outside research (owner: "yes build the free research option").** Google's search tool is
  paid-only on the free key, so when an assignment asks for outside sources the app now falls back to
  free open databases (OpenAlex scholarly abstracts + Wikipedia): queries are sanitized (no personal
  details, generic client name), every fact must be supported by the source text, and citations come
  from the database record. Live on benchmark D1: 5 real papers with DOIs reached References.
- **A named unit is only "read" when its content was read (benchmark W2, bucket A).** A Week 6
  discussion was grounded in Weeks 1 and 13 and came last in the blind grade. Three things counted
  as "Week 6 covered" when they weren't: a 663-char module overview, the Week 6 to-do list (admin
  pages were exempt from the thin-page rule), and the assignment's own entry in the content tree.
  One rule now decides coverage everywhere (look-up trigger, "still missing?" check, the AI
  navigator's "already have" list); a "transcript" kind guessed from a "Lecture Video" label is
  kept only when a transcript was actually read; and discussion-page noise (sort labels, stylized
  thread titles, nav widgets) is kept out of search cues. Live re-run read the Week 6 lecture and
  its Google Slides deck; the post went from 16 (last) to 19 (first) in a blind grade.
- **Judge grounding on a whole course, offline (owner: "it seems like we are trying to piece
  together and perfectly implement a system one by one for each assignment … how do we make this
  more efficient").** W2 took three live runs to expose three gaps one at a time. Now a course is
  captured once (live, read-only: the app's own grounding through a recording browser) and the
  current grounding code is replayed offline over every assignment, scored by rules (named unit read?
  real content? own page excluded?). Rules-mode replay matches live on 7/7 ECON 320 assignments.
  Its first runs found, across the course at once: the course-title link to the course home taking a
  lookup slot (it matched the course name in the prompt), the assignment's own page still entering
  through other link pickers, Google Slides links browsed as "unit folders", and an instructions
  document named after a week not counting as that week. Live grounding (rules) went from 3 PASS ·
  4 FAIL to 5 PASS · 1 WARN · 1 FAIL. Next: the model-judged "do we have what the prompt needs?"
  loop, compared against this baseline on the same capture.
- **Model-judged grounding loop (owner: "build the model-judged loop and compare it"), 2026-12-11.**
  Instead of one more rule per assignment type, a small model (`portal/fallback/grounding-judge.ts`, scan
  tier, ≤ 3 calls) reads the prompt and a preview of every saved source and answers: enough? what's
  missing (as link titles)? what goes to the writer? "Not enough" sends the AI navigator for exactly
  what it named (≤ 2 rounds, read-only). Rules stay as guard rails on its answer: own page never
  sent, a named unit's material never dropped, whole-course prompts keep ≥ 2 units, a thin lecture
  page is dropped beside the same unit's deck. Offline on the ECON 320 capture (AI baseline 5 PASS ·
  1 WARN · 1 FAIL, noise 1/14): judged 4·2·1, then 3·3·1 after making "enough" require course content.
  The judge's diagnoses were right (Week 16 whole-course prompt with only Week 14 material; final
  project with instructions only; another assignment's prompt kept out of Week 6), but its lookups
  went down paths the capture never recorded (17 uncaptured clicks), and it still accepts
  instructions alone for a brainstorm post (Week 15). **Not enabled in the app** — bench only
  (`"judge":true`) until a live judged capture shows the lookups pay off.
  Live judged capture (same day, read-only; first attempt hit an expired session — the bench now
  stops on a sign-in page and keeps nothing): 4 PASS · 2 WARN · 1 FAIL vs. live AI 5·1·1. Better:
  no to-do lists or thin pages reached the writer (AI live sent both for Week 13), whole-course
  prompts got 4–5 weeks of slides (AI: 4 and 2). Worse: Week 15 brainstorm post lost the Week 11
  slides (the judge's call). Final project: the judge asked for the workshop weeks (no syllabus
  outline saved, so it guessed), its second lookup found the Week 1 deck, and its last answer
  dropped it — now a guard rail keeps content the judge asked for and got (unit-tested; replay
  diverged from live on that assignment, so not yet shown on real pages). Judged replay = live 5/7.
  Second live judged capture, with "read the syllabus first" for projects/papers: **5 PASS · 1 WARN ·
  1 FAIL** (= live AI on counts). Final project now PASS (instructions + Week 1 and Week 2 decks,
  kept by the guard rail after the judge's own last answer dropped them); Week 15 still WARN. The
  syllabus step read the home page's 268-char "Syllabus" stub and stopped; it now needs a real
  outline (≥ 1500 chars or week lines) before it counts, else the navigator looks in the content
  tree (unit-tested, not yet live).

## 2026-12-09 → 12-10 — Product design & quality (Antigravity chat `c7510eb7`)

- Shift focus to **product design & UX testing** of the 4-tab app, Daily Sweep, Deliverables and the
  status bar — not LLM accuracy tuning.
- Build a **simulated student** loop (mock solver, `npm run sim:student`) that walks the whole student
  lifecycle and reports bugs, UX friction and earned feature ideas. The mock portal must be realistic
  (real-looking LMS, external links, bulletin posts, essays, presentations, video assignments, exams,
  quizzes) — not plain hyperlinks.
- **Label and split work:** what the app can complete vs. what's student-only (presenting, recording),
  and what it can still prepare for those (make the deck even if it can't give the talk).
- Students keep the choice to have easy tasks **filled but not submitted**.
- Deliverable quality was poor. Owner's bar: **easier than pasting into ChatGPT, faster, and
  potentially higher quality**; "I don't care how we get there."
- Quality levers agreed: course-specific grounding, the student's writing Voice, multi-stage
  generation, better `.pptx`/`.docx` rendering.
- **React, don't anticipate:** only pull course material an assignment references; never pre-crawl all
  slides/lectures for every class.

## 2026-12-08 → 12-09 — From autofill to full-portal automation (Antigravity chat `df607467`)

- Autofill = one keypress captures the **entire** page (not just the visible part) and fills every
  question top to bottom, regardless of where the student starts; must survive accidental mouse
  moves/tab changes and never claim an answer was filled when it wasn't.
- **Visible progress** in the status bar (scanning, working, answering, failed…).
- **Any browser**, not only Chrome. **Zero setup** so friends can use it.
- Fill piece by piece with a visible animation rather than instantly.
- App modes: Stealth (bookmark-style HUD, "set in stone") and Assignment (the autofill flow, the
  focus). Settings for keybinds and HUD appearance. UI must read like a real consumer app; copy
  describes what a task does for the student.
- Writing **Voice**: the student answers 5–10 prompts; drafts follow their tone and phrasing.
- **Whole-portal automation:** one action from the portal home scans to-dos, announcements and updates,
  highlights what matters (importance + due date), asks approval, then completes tasks. Modes: fill &
  review vs. submit; human-paced vs. express.
- Due dates live in many places (portal, external platforms like Cengage/VitalSource, emails): do one
  big "lay of the land" scan; read syllabi to discover external platforms — but don't hardcode
  syllabus structure (professors deviate).
- Checklist: list the assignment (not just the class), sort soonest-first, merge an announcement and
  its assignment, drop past/future-term classes, let the student remove items.
- Rate limits **pause and resume**, never cancel.
- Multi-step assignments: answer walls (later parts unlock after submitting earlier ones), per-question
  submits, multiple attempts; review-mode fills must be recognized and submitted correctly later.
- Projects (e.g. a slideshow) must produce real work products, never text typed into a Comments box.
- **Wrapper vs. model:** classify each failure as our pipeline (bad/missing context) or the LLM (weak
  reasoning) — became Buckets A–D. Focus on product design testing.
- Architecture audit & modular refactor approved; revert tags `snapshot/pre-audit-2026-12-09` and
  `snapshot/post-audit-2026-12-09` were created.
- Model/cost: avoid outdated models; owner is cost-sensitive; consider multiple providers
  (`llm-router.ts`) and a Claude subscription for personal testing.

## 2026-12-02 → 12-08 — Origins (Antigravity chats `015219bd`, `1c252de0`)

- Started as a small notch HUD for macOS (Electron + `@google/genai`): hotkey → screen capture →
  concise answer in a compact pill; low-contrast, small, scrollable answer line; later styled to look
  like a Chrome bookmark tab and draggable. Ported to Windows.
- Owner then decided to grow it into real, shippable software (full-stack: `apps/api`, `apps/web`,
  `packages/db`), keeping the desktop app as the working foundation and testing locally first.
