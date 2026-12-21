# Engineering Patterns & Gotchas (Reference)

> Loaded on demand when changing portal perception, grounding, browser transport, OCR, packaging, or delivery.
> Root rules live in [../AGENTS.md](../AGENTS.md). Module map: [../ARCHITECTURE.md](../ARCHITECTURE.md).

## Generalization rule

When anything fails on any portal, ask *which universal pattern failed*, fix it generically, and add a
synthetic regression case so no other platform with that pattern can hit it again. Known patterns:

- Session/auth state (stale logout tabs, expired sessions, SSO/LTI launches; signed in or not is read
  from outcomes: the portal's home page is signed out when it settles on another site, carries a
  password field whether shown or folded away, or is the same page a visitor with no session gets —
  `browser/app-browser-start.ts`; on any other page a password field means a sign-in wall only when
  it is shown together with everything that contains it: portals keep one in a folded-away dialog
  on signed-in pages; no sign-in words are read, so it holds in any language —
  `page-scripts/src/shared/shown.ts`)
- Async navigation & SPA hydration (redirect chains, auto-POST forms, spinners, shadow DOM, iframes;
  a page still on its way is read from its structure — `aria-busy`, `role=progressbar`, a timed
  redirect, a page whose only text is a status or live region, an endless animation that is shown —
  never from loading words; a short page whose POST form holds only hidden fields is a hand-off
  and is let through — `page-scripts/src/browser/page-state.ts`; in the app's own browser a page
  is ready only once no request that can change what it shows — document, frame, data request,
  script — is in flight, a request open over 4 s excepted and waited for at most 6 s past stable
  text — `browser/request-hub.ts`)
- Self-tracking controls (to-do lists, "mark as done"/progress checkboxes — never fill; they can save
  on click, and a page made only of them is a to-do list, not a form)
- Script-driven navigation (content trees/collapsible modules whose entries are `javascript:`/onclick
  anchors or ARIA tree items — click, then read what appears)
- Embedded & linked documents (PDF viewers such as pdf.js `?file=`, `data-*` file attributes, iframes,
  cloud share links like Google Docs/Drive holding the instructions or rubric; a frame set into the
  instructions is a link to what it shows; a page on the portal that carries a whole outside address
  in a parameter stands for that address; a course page that is only a line of text and a link to
  its deck or handout stands for that document — the documents a read page points at are read too,
  as documents, never by opening a tab for each; the cloud share services and their export
  addresses are connector data passed to the page script as arguments
  (`portal/course/connectors/shared-documents.ts`), a portal's own address forms — course home,
  stored file, reminder folder, hand-off — live in `connectors/portal-addresses.ts`, and the
  generic reader finds a page's content by its main landmark)
- Handouts (a document named after one of the course's assignments, discussions or quizzes is that
  activity's instructions, not teaching material, wherever it sits in the course)
- Document formats (text PDFs, scanned PDFs, PDFs with undecodable fonts, DOCX, PPTX, HTML, transcripts;
  a scan can carry a text layer that is only page furniture — the same stamp or running head on
  every page — and is still a scan)
- Reading lists (a work is listed as "Title - Author (25 pp)", "“Title” by Author" or "Author: Title"
  and then called by its title alone or by its author's name alone: a part of the listed title names
  it; so does every name of it, written with its capitals, when that name stands on one listed work;
  a bracketed list of short phrases names works when every item carries two adjacent title words
  that stand on one listed work — one such phrase in running prose names nothing)
- Assignments about the whole course (a final project, a paper with no teaching unit of its own, "the
  readings so far", or a unit that holds almost no material): the documents of the counted units up
  to the assignment's place are added whole in the room left after everything else, never cut and
  never in place of a pick; the ones whose own or unit's title shares the words of the assignment's
  instructions go first ("the ethics-focused readings": a word counts by how few of the course's
  titles carry it), then the shortest. The count is read from the modules' own titles; two units
  numbered differently in one counting ("Week 1", "Week 2") are a count already
  (`portal/course/course-select.ts` `courseSoFarFor`)
- Package room (rules documents are bounded, readings are not: instructions, rubric, boards and the
  syllabus go in before readings, and readings of one rank share what is left)
- Page intent (interactive form/quiz · open-ended writing · file-upload deliverable · student-only):
  how the work is handed in is read from the course data first (typed text, a file, a post, a
  quiz: an assignment's submission types, an upload folder's submission type, a discussion or a
  quiz by its kind) and carried on the checklist item; typed text or a post is written on the
  page, a file only is a file to prepare, a quiz is answered, text-or-file keeps the page's own
  signs; only when the data says nothing do the item's words decide. A written piece goes into
  its subject and its body only: the body is the page's one rich-text editor, else its largest
  shown box, never a comments box beside it; the page is ready to write on only when that
  editor is on it (a board's search box or sort list is no place to write, in any language);
  when no control is known to open the editor, the task chooser is asked for the one that does
  and its click counts only if a place to write appears; no place to write = the piece is
  drafted for pasting (`portal/course/hand-in.ts`, `portal/writing/open-writing.ts`)
- Page pop-ups that freeze a tab ("Leave site?", alert/confirm such as "Start the quiz?"): while one
  is open no script runs in that tab. Never navigate away from text the app filled and the student
  hasn't sent (use a new tab); detect a frozen tab and tell the student what to click; never answer
  the pop-up for them (`browser/page-dialog.ts`)
- Dialogs a page opens over itself (a portal editor asking "restore your auto-saved text?" before it
  shows itself): everything behind one is out of the student's reach, so a place to write that sits
  there is not found. A shown dialog element (`<dialog>`, the dialog or alertdialog role) is modal
  when it says so (`:modal`, `aria-modal`, an alert dialog), when the page outside it is hidden from
  assistive technology or inert, or when the page behind it cannot be reached by the pointer; no
  words are read. The app says the page is asking a question and names the dialog, keeps the draft
  in a file, and never answers it: one of its answers can discard text the student has not sent
  (`page-scripts/src/browser/modal-dialog.ts`, `browser/page-dialog.ts`)
- A place to write that already holds text (the app's own from an earlier run in a tab still open,
  or the student's): the body is chosen among all the page's multi-line boxes, filled or not. A body
  that holds unsent text is left exactly as it is and no smaller box beside it (a comments box)
  takes the piece in its place; when that body is a rich-text editor nothing is clicked to open
  another. The new draft goes to a file and the note says why (`portal/writing/open-writing.ts`
  `heldWritingBody`)
- Pages that save answers while you type (autosave code in the page's scripts, "saved at 12:03" /
  "saved automatically" status, autosave-labelled elements): during the test phase never type into
  them — prepare the answers in a file and flag the task (`browser/autosave-guard.ts`). A page can
  show none of this and still send each answer a moment after it changes: in the app's own browser
  the outcome decides. While the app types, a request of that tab that changes something (not GET)
  and carries a value the app wrote is held back; then every field written is put back while the
  watch still holds requests, and the task takes the same file-and-flag path, saying what happened
  and naming any field it could not put back. Heartbeats and other requests pass. Only where the
  mode clicks no saving control, so the app's own click is never held (`browser/save-watch.ts`,
  `browser/typing-save-watch.ts`)
- Content that renders only in a visible tab (rich-text editors, post boards such as Padlet that draw
  their posts only when the tab is shown): a background tab returns a thin page. Judge the outcome
  (far less text than the page's structure promises), then read it again in a visible tab and put the
  student's tab back
- Instructions that live off the assignment's own page (module description, upload folder, an earlier
  instance of a series, the syllabus, an outside board the page links to): the reading ladder is page
  text → the same page in a visible tab → a screenshot read by the vision engine → ask the student
  for the missing piece (e.g. the question). Never write from a guess of what was asked
- Per-student splits (the instructor divides the class and writes who gets what: "Group 3: Ana, Ben…",
  "Reading A – assigned to: …", a question written beside each student's name on a shared board): the
  app finds the student's own part itself — the name the portal shows beside its sign-out control, the
  list that names them, the sources carrying that list's label, the lines written to them by name —
  puts it first, marks it, does not open other students' boards once the split is certain, and sets
  other students' parts last (`portal/course/student-share.ts`)
- Page chrome that names other tasks (a page's text can be mostly the course menu: "Reflection Paper",
  "Slides", a "Video Assignment" tool): the item's own title and the course's instructions for it
  decide what kind of task it is and what it names; the page's wider text decides only when they
  are silent, and then only the page's own text: the page reader keeps what it reads inside page
  chrome out of `contentText` (`page-scripts/src/shared/chrome.ts`), and the deliverable detector
  reads that, so a quiz or a list page under a menu that links a video tool is not a recording task.
  The proctored-exam gate still reads the menu: a wrong study guide costs less than a locked exam
  touched
- Links in a page's chrome (a navigation or search landmark, the page's own footer or header, a bar
  or menu of commands, an editor's own frame with its "powered by" line): still a way to walk the
  portal, never an outside source of the assignment. Read by structure and marked on each link the
  page reader returns (`page-scripts/src/shared/chrome.ts`)
- Boards whose posts sit one link from the board's page (a forum that lists its threads): the posts
  are the board item's own content, read by the portal's connector within bounds and handed on as
  posts, not instructions — a task that ends "reply to a classmate" needs them
  (`portal/course/connectors/moodle.ts`)
- A course's table of contents read as its outline on a portal with no connector (units that are
  script-driven entries — `javascript:` anchors, tree items, disclosure buttons — or headings with
  links under them): read through the browser in a new tab into the same course tree the connectors
  give, each entry opened once, so the course-first selection runs on every portal and the
  click-navigation lookup is the last resort. The safety rule is structural, never a word list: an
  entry is clicked only when it is one of at least three such entries in one list or tree, nothing
  that contains it is the page's banner or footer, a search landmark, a dialog, or a bar or menu of
  commands, it keeps no state (`aria-pressed`, `aria-checked`), opens no pop-up, declares no
  changing request and sends no form, it shows its own title (an icon named only for screen
  readers is a command), it is not named after another link of its own list item (a command on
  that item, "Dismiss <title>"), and the student can see it — so sign-out, a language switch
  and a "clear selection" command can never be reached, in any language; the click script re-reads
  the page and refuses anything the read does not list. A contents tree made of ordinary links is
  read where it stands and never clicked: a tree item that is a link to an address and says
  nothing about being open or closed is an item of the entry above it, and a unit that is a link
  is listed, not opened. With no table of contents on either page, the course page's own headed
  units count before an index page that has fewer. An address on the course's own site is asked
  for by GET first: it can answer with a file whatever it is called. A unit heading's own link is
  the unit's address, not one of its items. What a click reveals belongs to the narrowest view
  that showed it, so an entry that shows the whole course at once owns nothing a unit shows. The reader is measured against a connector's tree of
  the same course (`reader: "outline"` on the bench routes, docs/live-testing.md), never by one
  assignment (`page-scripts/src/course/outline.ts`, `portal/course/outline-source.ts`)
- What a listed entry is, when its address does not say (every entry of a table of contents can
  have the same kind of address): learned from the opened page, by structure. It is an activity
  when it lands on an activity's address, shows a frame of the course's site that is a quiz, a
  hand-in or a discussion (never an outside tool: that is how a lecture embeds its media), or holds
  nothing to act on but two or more boxes to tick with little text beside them; controls in page
  chrome, disabled or not shown do not count, and a file input alone says nothing (a comment box
  has one). An activity's page is packed as the assignment's own
  instructions or when named, never as a unit's or the course's material, and its read has a limit
  of its own. Text inside open shadow roots is the page's text. An assignment the table of contents
  lists under another name is placed by the title of the page it opens when exactly one entry
  carries it (never an entry called after the course, whose name page titles end with). A name a series of items shares ("Week N …") names none of them; the whole title
  names one (`page-scripts/src/shared/readable-text.ts`, `learnedActivityOf`,
  `portal/course/course-select.ts`)
- Writer markup (a model answers with markdown, lists and LaTeX whatever it is told): the app reads
  it once into one structure and renders it in each target's own formatting — elements in a
  rich-text box, paragraphs, lists, links and runs in a Word file, runs on a slide. A plain box takes
  the text as written; math stays literal; text that cannot be carried whole is written unchanged
  (`format/markup.ts`)
- Stated format (the instructions set the file's form: "double spaced, 12 point, 3–4 pages, submit
  as a PDF"): read once as typed fields from the requirement list's format lines, never by a wording
  rule; applied by the file builder (spacing, size, face, margins, title page — code keeps its own
  face), turned into the writer's word target by one words-per-page formula, and checked on the
  built file, which decides those requirements. A file type the app does not build is a step for
  the student (`convert-file`), never "covered". Nothing stated = today's file, byte for byte
  (`portal/deliver/stated-format.ts`, `portal/deliver/file-format-check.ts`)
- What a page says only to assistive technology (an input's format hint in a hidden tooltip, a
  figure's long description in a hidden part of its caption, described picture choices — named by
  `aria-describedby` / `aria-details` on the control, the image or its `figure`): read whether shown
  or not, carried at the field's or figure's marker. The page's own instructions outside the
  question blocks go into every answer call; hidden there means hidden from the accessibility tree
  (opacity alone does not hide: a panel caught before its opening animation ran is read)
  (`browser/dom-extractor.ts`)
- Controls that send answers whatever they are called (the submit control of a POST form that
  holds answer fields: a wizard's "Next", "Continue", an arrow): they save, so only a submit mode
  clicks them; and a mode that checks single questions clicks a submit control only when the
  page's structure shows it belongs to one question block (`portal/safety/persist-gate.ts`,
  `policy/execution-policy.ts` `persistScope`). The same for a control whose only job is to send a
  request that changes something on the page's own site: a link or button that declares POST, PUT,
  PATCH or DELETE on itself (`data-method`, `formmethod`), or the button of a POST form that holds
  only hidden inputs and buttons. HTTP says it is not a read, so it saves whatever its label says, in
  any language ("take the quiz" starts an attempt); one aimed at another site is a hand-off to an
  outside tool and stays navigation (`page-scripts/src/shared/change-request.ts`)
- Whether a hand-in went in (a click is no proof: the page can answer with an error, or the app may
  never have found the control that hands it in): a Submit for me run says Completed only when the
  course's own record says handed in, or something that hands work in was pressed and neither the
  record nor the page says otherwise. An error the page shows counts by structure and colour, never
  by its words: a text the page announces (role alert or status, aria-live), shown where the student
  sees it, in a box named as an error (a class or variant word part) or painted red; successes,
  warnings, screen-reader-only text and unannounced red text are not errors
  (`page-scripts/src/submit/page-error.ts`, `portal/mission/hand-in-check.ts` `notHandedInReason`)
- Reading tabs (a course entry that is the door to an outside tool looks like any other entry, at an
  address on the portal's own site, and hands the student over by sending the tool a form the moment
  it is opened — on a homework tool that can open an assignment or start an attempt): nothing tells
  the two apart before the page is opened, so the outcome is bounded. A tab a reader opens can send a
  changing request (anything but GET / HEAD / OPTIONS) only to the site it was opened on or the site
  of the page it shows; one to any other site is refused before it leaves, from the tab or a frame in
  it, and that site stays refused for the tab. The app's own browser only: the student's own browser
  gives no such control (`browser/reading-tabs.ts`, `request-hub.ts` `setTabGuard`)
- Controls that keep a state (a toggle — `aria-pressed`, `aria-checked` — such as a vote, a pin, a
  "done" mark): they save whatever their label says, in any language; a control that only shows or
  hides part of the page (`aria-expanded`) is reading. The label lists stay as the floor: on real
  pages structure alone cannot tell what saves (measured, docs/decisions.md 2026-12-12)
- A command on a listed item (a to-do list's "put away" button beside each item's link, a remove
  or hide button in a row, an announcement's dismiss icon): a button, or a link with no address,
  in an entry of a list or table, whose name holds the text of a link of that entry and more
  words. The link is the way to the item, so the button
  does something else to it and the page does not say what: it is taken to save, in any language,
  when the labels say nothing; a label that names opening or an editor still decides, and a control
  that opens a menu or part of the page says so itself (`page-scripts/src/portal/action-map.ts`
  `isItemCommand`)
- Walks that only read (the sweep crossing from the portal into an outside tool to see what is due
  there): the model's pick is never the last word. Every click and every address the walk opens
  asks the click gate as the strictest mode, whatever mode the student chose for tasks, and a pick
  the page read does not list is not clicked (`portal/safety/persist-gate.ts`
  `gateReadingWalkClick`, `gateReadingWalkAddress`)
- Custom widgets (a question built from elements with ARIA roles — `radio` in a `radiogroup`,
  `checkbox`, `listbox` / `option`, a `combobox` that only opens a list, `textbox` — instead of
  native inputs): read and answered by role and state like their native equivalents; every answer
  is read back and a widget that did not take it is reported, never assumed. The same roles on
  page chrome are not answers, by structure: a link stays a link whatever role it carries; nothing
  in a toolbar, menu or tab list is an answer; a lone checkbox outside a form, away from other
  answer controls, on a page with no control that sends answers is a toggle (it can save); a
  read-only textbox only shows a value. Enter is the one key a page may read as "send": pressed
  only in a combobox whose list is open and in a textbox that declares several lines
  (`page-scripts/src/shared/aria.ts`, `field-extractor/aria-widgets.ts`, `writer/aria.ts`)
- What is due (the checklist): for a class a connector serves it comes from the course's own data —
  the activities with a due date, and the student's own state of each where the portal gives it
  (done, exempt, still taken) — never from a model reading the class's pages; a model only adds
  importance and a one-line summary to items it cannot add, remove or rename. An overdue item is
  listed only while the portal says it is open and still taken. A page that fails to load is tried
  once more, then shown as "could not be checked": never "nothing due". A self-tracking list is
  never offered as work, at whichever of its addresses a page links it. A class the portal's home
  page names only through its work (no link to the course) gets its course address from one of its
  items' own pages (`CourseSource.courseOfItem`, at most one plain GET). What the home page lists
  for a served class is dropped when the course data holds that activity and does not list it
  (done, closed, not open). "Upcoming" is a fact of the date (due more than 14 days away), never a
  model's arithmetic: neither the annotation nor a reading of the home page can set aside work due
  sooner. Two entries of a numbered series are two pieces of work: when two titles both carry
  numbers and share none ("Week 1 Response" / "Week 4 Response"), they are never merged, whatever
  the number's length (`portal/course/course-due-list.ts`, `portal/mission/course-due.ts`,
  `portal/mission/upcoming.ts`, `portal/mission/mission-dedup.ts`)
- Progress the student can picture (principle 11): every update carries where the work is — course,
  task N of M, step, item and page N of M, why it is slow — as structure (`AutoFillProgressWhere`),
  and the screens build their words from that, never by matching progress text
  (`progress-position.ts`, renderer `progress-words.ts`)
- Unified LLM execution (all calls via `llm-router.ts`: 429 rotation, failover, pacing)

Prefer universal signals: ARIA roles/labels (school platforms must be accessible by law), standard
viewer parameters, file magic bytes, language statistics. Validate *outcomes* at runtime (is this real,
readable, relevant text?) and escalate or report honestly instead of passing junk downstream.


## Gotchas

- The app holds a **single-instance lock**: a stale instance (often still in the tray after ⌘Q) blocks
  a new launch silently. Check `ps` for `Electron.app/Contents/MacOS/Electron .` and its start time.
- `electron-vite dev` does **not** reload the main process on edits: restart the app after changing
  anything under `apps/desktop/electron/`, and confirm its start time is after your edit.
- Code that runs inside a web page lives in `apps/desktop/page-scripts/src/` (TypeScript, compiled to
  `browser/page-bundle.generated.ts`, never edited by hand); only one-line reads (an address, a ready state) are
  still strings. No new string scripts: add an entry to the package (ARCHITECTURE.md "Page scripts").
- A saved click in a capture is found by the compiled script's name and arguments, never by its
  text (`actIdentity`, `bench/course-capture.ts`). Unit checks and the synthetic set cannot see a
  stale capture: only the whole eval can, so a builder's "gate green" is never the last word.
- Browser control on macOS is AppleScript (`execute javascript` in Chrome tabs). Scripts must be a
  single expression returning a string; results travel through `osascript` (32 MB buffer, 15 s timeout).
- A test file under `apps/desktop/scripts/tests/` runs in the gate one of two ways: its `suite` is
  imported in `suites.ts`, or it is a standalone script (runs its checks when loaded, exits non-zero
  on a failure) and `run-standalone.mjs` picks it up at the end of `npm run test:autofill`. Before
  2026-12-17 the standalone files, the click-gate audit among them, ran in no npm script.
- Dev harness (dev builds only) on `http://127.0.0.1:17923` — see docs/live-testing.md.
  **Never call `/student/reset`** against the owner's real data.
- Secrets: never print, log or commit API keys, `.env` values or session tokens; redact URLs with
  `redactUrlForTrace()`. Keys are stored encrypted in the app config.
- The eval keeps recognised scans in `~/Library/Application Support/@copilot/desktop/eval-ocr-cache`
  (by file content and engine version; safe to delete, the next run takes about 8 minutes longer).
  The app keeps its own in `…/@copilot/desktop/ocr-results` (256 MB cap, least recently used go
  first). Change the page-picture code or the recognition settings and `SAVED_RESULT_VERSION`
  (`portal/documents/text-recognition.ts`) must change with them, or stale text is served. A
  picture made a new way only for some files is named by its own field in the saved result's name
  instead (`drawText`: a file whose text no font can decode has its text drawn into the picture; a
  scan's picture is the same byte for byte, so its saved result keeps its name).
- pdf.js turns a Type 3 font's bitmap glyph into an outline with `DOMMatrix`, which Node does not
  have: without it every such glyph is empty and a LaTeX export in bitmap fonts reads as blank pages.
  `loadPdfJs` (`portal/documents/pdfjs-node.ts`) puts a flat stand-in in place first; load pdf.js
  only through it.
  Because of those saved results the eval never recognises anew: a change to recognition or to
  the order documents are read in is checked by a cold read of a real scan-heavy course, compared
  source by source with the last one (docs/quality/process.md §4). A recognition time limit is a
  guard only (it follows the pages to read); the page limit is what bounds a long scan.
- **The packaged app has no node_modules.** Every package the main process loads at run time is
  folded into the bundle (`externalizeDepsPlugin` `exclude` in `electron.vite.config.ts`), and what
  cannot be folded in (the text-recognition engine's thread script, its WebAssembly cores, the
  English model) is copied beside the bundle and kept outside the archive (`asarUnpack`). The dev
  app, the tests and the eval all load from node_modules, so none of them can see a package left
  out: only `npm run package:check` can. An installed copy checks itself with
  `"<app>" --self-check` (no window, its own data folder, no key, no network).
  A folded-in package can ask for an optional add-on that is not installed (the Gemini client's
  WebSocket library does): the build gives it a stand-in that stops the dev app at start. Such an
  add-on is left outside the bundle (`rollupOptions.external`); `package:check` fails on a stand-in.
- Scanned pages are decoded in a worker thread built as its own file (`ocr-pictures-worker.js`,
  next to the main bundle; `npm run build:ocr-worker` for the test bundle). Without the file the
  pictures are made in the calling thread: slower to respond, same text.
- A scan's time budget (`OCR_LIMITS`, `documentBudgetMs`) counts each page's own picture time and
  its time on an engine, never waiting. A reading cut by that budget or a failed engine is saved
  with the course and read again once, the next time the course is read (`readAgainReason`,
  `readAgain` on the saved item); stopped at the page limit is kept. Read the log's own seconds per
  document, not the time a document waited for its turn in the reading order.
- Saved course material lives in `~/Library/Application Support/@copilot/desktop/course-model/` (one folder per course);
  generated deliverables in `~/Documents/AutoFill Deliverables/`.
