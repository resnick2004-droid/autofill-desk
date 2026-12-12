# Capabilities — what works, and how we know

Living status of every capability against [goals.md](goals.md). **Update this table in the same change
that alters a capability or its evidence.** Evidence levels, strongest first:

- **Live** — verified on a real portal (Review First, nothing persisted), with date
- **Replay** — verified offline against saved real pages (`npm run corpus:replay`)
- **Eval** — measured by `npm run eval` on the private eval set: the real mission on saved real pages,
  two harness scores (context, delivery); numbers in [../quality/benchmark.md](../quality/benchmark.md)
- **Mock** — verified only against the mock portals (not evidence of real-world behaviour)
- **Unit** — logic covered by `npm run test:autofill` only
- **None** — not built / not working

Last reviewed: 2026-12-11 (eval baseline added; rows below not yet re-graded against it).

## Pipeline stages

| Stage | Capability | Evidence | Known gaps |
|---|---|---|---|
| Find | Daily Sweep → dated checklist, dedupe, soonest-first | Live 2026-12-10 (D2L) | Email; other LMSs untested |
| Find | Tools embedded in frames (incl. inside shadow roots) are opened and swept | Replay 2026-12-10 (real D2L→Cengage pages: CH11 H.W. found with due date) | Needs live sweep; found items can lack a direct link |
| Find | Due-date accuracy per item | Live (partial) | A to-do list item took the list's earliest due date, not the project's |
| Classify | App / prepare / student-only lanes; proctored-exam guard | Live | — |
| Classify | File-upload deliverable detection (Comments-box trap) | Live | — |
| Classify | To-do / self-tracking checklists (never ticked) | Live 2026-12-10 | — |
| Classify | Discussion post / text-box writing (search, sort, page-number controls never treated as answers) | Live 2026-12-10 (D2L) | — |
| Ground | Course material lookup (index, script-driven TOC, folders) | Live | — |
| Ground | AI navigator fallback (read-only) | Live 2026-12-10 | — |
| Ground | Linked instruction docs (Google Docs/Drive, Dropbox, labelled files) | Live 2026-12-10 | Non-public docs need sign-in (reported, not read) |
| Ground | Numbered references ("Week 16") must be found, not just "something" | Live 2026-12-10 | — |
| Ground | Documents: text PDF, scanned PDF (AI page reader), garbled fonts, DOCX, PPTX | Live | Spreadsheets |
| Ground | Whole-course prompts ("biggest takeaway from this course"): lecture/reading material spread across the term; syllabus, to-do lists and instructions are background only, never cited | Live 2026-12-10 (ECON 320 run 10, all stages PASS: Weeks 3/7/8/12 read, 145-word post grounded in a real lecture; Slides read as text — Unit only) | Live run 12: decks read (Weeks 1/7/12/13, ~36k chars), picks spread across the term, post cites Weeks 1/7/13 with every detail traced to the slides. Open: AI still picks intro weeks (Week 1) |
| Ground | Relevance by meaning: a cheap AI ranking picks which course pages/sections to open and which saved sources reach the writer (rules stay as filters; any failure keeps the word-match order; ≤2 Lite calls per run) | Live 2026-12-10 (runs 11–12, ECON 320) | Whole-course picks spread by term thirds after the model bunched them |
| Ground | Prior feedback/grades, student's own past work | None | — |
| Do | Question filling: multi-part, answer walls, per-question submit | Mock (+ earlier live WebAssign runs) | Re-verify on real external tools |
| Do | .pptx / .docx / speaker script | Live 2026-12-10 | Spreadsheets, code |
| Do | Formatting carried into the target: the writer's markdown (headings, bold, italic, lists, links, tables) becomes the target's own formatting in a rich-text box, a Word file and slides; plain boxes take the text as written; math stays literal; text that cannot be carried whole is written unchanged (`format/markup.ts`) | Unit + whole eval set 2026-12-11 with formatted stand-in answers (delivery 3/24 → 23/24; 231 landings, no markup leak, no lost structure, no altered characters) | Not yet seen in a live editor (an editor that keeps its own document model may re-read the box); math is not rendered; a slide link is text with its address, not live |
| Do | Text-box writing in place: open the editor (page shown on screen first), fill subject + body, never post | Live 2026-12-10 (D2L discussion; filled, run stopped before review, nothing posted) | Draft quality not yet judged; other LMS editors untested |
| Do | Writing requirements: requirement list from the prompt only (no classmates' posts), stated length honored, student-only steps ("reply to 2 classmates") listed for the student | Unit + Replay 2026-12-10 | Needs live run |
| Do | Writing specificity: names 1–2 course items it actually read (lectures/slides/readings — naming the syllabus or a to-do list doesn't count); generic posts flagged (scorecard WARN, bucket B) | Unit + offline replay + Live 2026-12-10 (W2: post names the Week 6 lecture and deck) | Open: when asked for a real-world example it can still give a generic category ("boutique eco-resorts") instead of a named one (B) |
| Do | Zero-setup writing voice: learns from the student's own past posts in that course (read-only, cached per course, removable in the Voice tab) | Replay 2026-12-10 (real D2L: 3 of 3 own posts, 0 of 30 classmate posts) + synthetic Canvas/Moodle-like | Needs live run |
| Do | Writing-style templates per kind (discussion, reply, reflection, journal, short answer); length = prompt > student's past posts > default | Unit | Output quality not yet judged |
| Check | Output integrity (everything the model wrote reached the file) | Live 2026-12-10 | — |
| Check | Reference check: a reference stays in the References only when it matches a source that was SENT to the writer (a packed course source or a retrieved research record) by that source's own identity: its listed title, the first 800 characters of its own text (readings, slides, transcripts only), a record's authors, year and DOI. A reference with no author that puts the document's name first is matched on that name, numbers included ("ECON 210 Syllabus. (2026)."). A name found only inside another source (a syllabus reading list, a reading's bibliography, a board post, the assignment page) does not count. Outcomes counted: verified / title mismatch (author matches a sent source, title does not) / no sent source; the last two are kept off the References and listed in the review steps; the scorecard's write stage FAILS on a title mismatch and WARNS on no sent source (no longer hidden by a full requirement coverage) | Unit (invented sources) 2026-12-11; whole eval set 2026-12-11 (stand-in references to sent sources stay on the References: delivery 23/24). Earlier word-overlap version: Live | Not yet confirmed live; a textbook chapter cited by the book's title reads as a title mismatch; a reference the student names in Refine is not verified |
| Check | Spec coverage (every requirement of the instructions addressed) | Live 2026-12-10 (ECON 320 final project deck: caught a missing References slide 12/13 → after fixes 13/13). Benchmark D1 showed the word rule passing a one-sided "positive and negative effects" answer; multi-part and verdict requirements now go to the judge (unit tests; live re-run answered every part, 13/13) | ≤2 extra Lite calls per deliverable |
| Fix | Automatic coverage repair (one revision for ≤5 requirement gaps or any empty labelled part; kept only if better, else first draft restored byte-for-byte) | Unit tests only. Not triggered live yet (D1 re-run and D2 first drafts covered every requirement; D2's empty column came before the empty-part check existed) | +1 writer call + 1 judge call, only when gaps exist |
| Ground | Outside research (articles/data the instructions ask for): one Google-search call, only retrieved pages cited | Unit tests + router test. **Live: refused on the free key**: Google's search tool is "Not available" on the free tier for Gemini 3.x, and 2.5 Flash-Lite (the one free-tier search model) is "no longer available to new users". Falls back to free open-database research (next row), then to course material with a note to the student; after one refusal the app doesn't ask again for 12 h | 1 call per deliverable that asks for research (none after a refusal) |
| Ground | Free outside research (fallback when Google search is refused): the model plans ≤3 queries, searches OpenAlex (scholarly abstracts) + Wikipedia, picks ≤5 sources; each fact must be supported by the source text (numbers must appear in it); citations built from the database record, never by the model | Unit tests + **Live 2026-12-10** (benchmark D1: 5 real papers with DOIs reached References) | Open: the writer sometimes attaches a real citation to a claim it doesn't support (B) |
| Ground | Named units are read for any task type ("discuss the Week 6 lecture"): a thin overview page, a to-do list or another admin page named after the unit never counts as having it; the lookup goes inside to the lecture and its linked deck; the assignment's own content-tree entry is never saved as material; discussion-page noise (sort labels, classmates' stylized thread titles, nav widgets) kept out of search cues | Unit tests + **Live 2026-12-10** (benchmark W2: Week 6 lecture page + Google Slides deck, 7,736 chars, read; post graded 19/25, was 16) | — |
| Check | Honest status (nothing filled ≠ ready for review) | Unit + Live 2026-12-10 | — |
| Check | Per-task scorecard (7 stages, PASS/WARN/FAIL + bucket) in log, flight recorder and `.scorecard.json` | Unit + Replay 2026-12-10 | Needs live confirmation |
| Check | Scorecard ground stage on course-first runs: a course item the instructions name (by title or part of a listed title, link, author + year) that is not in the package FAILS (bucket A, naming the item and why); one given only in part WARNS; a deliverable whose package holds no course material at all (only instructions, rubric, syllabus) WARNS. Structural (roles and the course tree), no wording rules; n/a on the click-navigation fallback | Unit (invented course) 2026-12-11; `npm run eval -- --synthetic` unchanged | Not yet confirmed live; material a deliverable needs but the instructions do not name is only caught when none at all was packed |
| Check | Offline case replay of saved real pages (`npm run quality:replay`) | Replay 2026-12-10 | Find stage not replayed (no sweep capture yet) |
| Check | Course grounding benchmark: capture a course once (live, read-only), replay grounding for every assignment offline and score it (named unit read, real content, own page excluded) | Live capture + replay 2026-12-10 (ECON 320, 7 assignments; rules-mode replay = live 7/7). Current: 5 PASS · 1 WARN · 1 FAIL | One course so far; writing quality not yet batch-graded |
| Check | Grounding judge (model decides "enough? missing? what goes to the writer?", rules as guard rails) | Two live judged captures 2026-12-11 (ECON 320): latest 5·1·1 (= live AI 5·1·1) with no to-do/thin pages sent (AI sent 2), whole-course prompts 4–5 weeks of slides (AI 4 and 2), final project PASS (AI WARN); Week 15 lost a content source (WARN, AI PASS) | Bench only, not in the app; syllabus-stub fix unit-tested, not yet live |
| Safety | Page pop-ups ("Leave site?", alert/confirm): app-filled tabs never navigated away; frozen tabs detected and reported, never answered | Unit 2026-12-10 | Needs live confirmation |
| Safety | Pages that save answers while you type (autosave scripts, "saved at" status, autosave elements): never typed into during the test phase — answers prepared in a file, task flagged | Unit + Replay (17 real pages: only the WebAssign homework flagged) + live read-only probe 2026-12-10 (WebAssign homework flagged; D2L discussion editor not) | Not yet exercised in a full mission run |
| Safety | Review First; save-on-click controls never touched; persist gate classifies every click (persist / reveal / navigate) | Live (persist gate: Unit + Replay + Live reveal 2026-12-10) | — |
| Reliability | Rate limits pause & resume; daily caps skipped/paused until reset; key failover; causes logged | Unit + Live 2026-12-10 | — |
| Check | Harness eval: one command scores what reached the model (context) and where the answer landed (delivery) for 20 real assignments in 4 courses, offline, plus model requests and tokens per assignment | Eval 2026-12-11 (baseline: context 2/20, recall 53%, delivery 13/20; after R2: recall 78%, delivery 19/20) | Expected sheets not yet confirmed by the owner; one portal family (D2L) plus one outside homework tool and one outside board |
| Ground | Course-first lookup (R2): the course read once as a tree through a read-only connector (D2L), the assignment placed in it, its instructions taken from where the course holds them (module description, upload folder, a file handed out), its unit's material and named documents sent whole inside one measured budget; no model request for selection; click-navigation lookup stays as the fallback for other portals | Eval 2026-12-11 (12 course-first cases offline from saved course snapshots: recall ANTH 6% → 69%, ECON/WGSS 361 32% → 79%). Live read-only 2026-12-11: connector through the signed-in tab on 4 cases in 3 courses gave the same tree and the same package as the replay; one Review First run in the app passed every scorecard stage | A topical pointer ("the three pieces on …") is not selected; a unit whose readings exceed one call's budget arrives in parts; one portal connector |
| Ground | Whole-course material: a listed work named by its author's name alone is picked (every name of it, capitalised, standing on one listed work); an assignment with no teaching unit of its own, or whose package holds almost no teaching material, gets the documents of the counted units up to its place, whole, in the room left after everything else | Unit (invented course listed newest first) + whole eval set 2026-12-11: context pass 5/24 → 8/24, sources arrived 59% → 70%, noise 2% → 2%, no case fell (benchmark.md "The course so far"). Not yet run live | A thin page that only links or frames its document arrives as the page, not the document (ECON 320's week decks: next root cause); documents that do not fit the room left are left out whole |
| Ground | Whole-document reader (pdf.js): full text with page marks, tells text / scanned / unreadable apart | Measured on 98 real course files 2026-12-11 (all 64 text PDFs within 10% of a standard reader, where the old reader lost most of the text on some; 34 scans detected) | — |
| Ground | Scanned PDF readings read by local text recognition (Tesseract in WebAssembly, English model shipped as a package; free, no key, no download, no model request): page pictures taken from pdf.js without a canvas (JPEG, 1-bit, stencil masks, CCITT tested; JBIG2 / JPEG 2000 go through the same pdf.js decoders, untested), the outcome judged by the reader's text checks | Eval 2026-12-11 on real scans: 10 readings (205 pages) read whole, 96.4–99.7% word agreement per file with a second, independent reader; the three reflection cases that lacked them now pass context. A scan whose only text layer is a stamp on every page is recognised too (3 real readings). Unit: synthetic 4-page scan 98.7% word accuracy; ≈0.6–1.9 s per page | 24 of the 34 real scans not yet read (no case selects them); English only; at most 60 pages / 3 min per document; does not load in a packaged build yet (the build ships no node_modules); image-only PPTX slides not read |
| Ground | Outside pages the instructions point at (post boards, shared docs): page text → visible tab → screenshot read → ask the student | Unit tests; boards read from saved copies in the eval | Live visible-tab and screenshot steps not yet confirmed; asking the student is a log line, not a screen |
| Ground | When the course splits the class (group lists, "assigned to" lists, a question written beside each student's name on a board), the app finds the student's own group, board and question itself, puts them first, does not open other students' boards once it is sure, and sets anything of theirs it did read last | Replay on real saved pages 2026-12-11 (3 cases, one course); synthetic regression | Needs the portal page to hold the signed-in name near its sign-out control (reading it confirmed live, read-only, 2026-12-11); the whole step not yet run live in the app |
| Classify | A page with nothing to act on is classified from the item's title and the course's instructions, not the page's wider text (often the course menu) | Eval 2026-12-11 (5 cases that were unrecognised or built as the wrong kind now land right) | A task with two parts (recording + written replies) gets one part |
| Do | Delivery into a real post editor (subject + rich-text body), decks, papers, scripts, and a prepared-answers file for a homework page that saves while typing | Eval 2026-12-11 (19/20; 6/6 post editors) | Checkbox answers missing from the prepared-answers file (the one failing case) |
| Platform | macOS + Chrome (AppleScript) | Live | Windows, other browsers (M6) |

## Task types (see goals.md §3)

| Task type | Status |
|---|---|
| Auto-graded questions | Mock / earlier live; needs real re-verification |
| Open writing in a text box | Live (fill only; quality not yet judged) |
| File deliverable (deck / paper) | Live |
| Presentation / recording prep | Live (deck + script) |
| Proctored exam → study guide | Unit / Mock |
| Reading / video → notes | None |
| To-do list | Live |
| External tool launch (LTI) | Replay — iframe/shadow-root embedded tools followed; needs live sweep |
| Peer review / group / sign-ups | None |

## Measured against the bar (goals.md §2)

| Measure | Status |
|---|---|
| Rubric-graded quality vs. copy-paste baseline | **Not measured** (M3) |
| Student time incl. review vs. 30 min | **Not measured** (M3) |
