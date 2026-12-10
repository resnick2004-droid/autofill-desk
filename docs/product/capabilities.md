# Capabilities — what works, and how we know

Living status of every capability against [goals.md](goals.md). **Update this table in the same change
that alters a capability or its evidence.** Evidence levels, strongest first:

- **Live** — verified on a real portal (Review First, nothing persisted), with date
- **Replay** — verified offline against saved real pages (`npm run corpus:replay`)
- **Mock** — verified only against the mock portals (not evidence of real-world behaviour)
- **Unit** — logic covered by `npm run test:autofill` only
- **None** — not built / not working

Last reviewed: 2026-12-10.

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
| Do | Text-box writing in place: open the editor (page shown on screen first), fill subject + body, never post | Live 2026-12-10 (D2L discussion; filled, run stopped before review, nothing posted) | Draft quality not yet judged; other LMS editors untested |
| Do | Writing requirements: requirement list from the prompt only (no classmates' posts), stated length honored, student-only steps ("reply to 2 classmates") listed for the student | Unit + Replay 2026-12-10 | Needs live run |
| Do | Writing specificity: names 1–2 course items it actually read (lectures/slides/readings — naming the syllabus or a to-do list doesn't count); generic posts flagged (scorecard WARN, bucket B) | Unit + offline replay | Needs live run (does the model follow it?) |
| Do | Zero-setup writing voice: learns from the student's own past posts in that course (read-only, cached per course, removable in the Voice tab) | Replay 2026-12-10 (real D2L: 3 of 3 own posts, 0 of 30 classmate posts) + synthetic Canvas/Moodle-like | Needs live run |
| Do | Writing-style templates per kind (discussion, reply, reflection, journal, short answer); length = prompt > student's past posts > default | Unit | Output quality not yet judged |
| Check | Output integrity (everything the model wrote reached the file) | Live 2026-12-10 | — |
| Check | Reference check (citations traced to material actually read) | Live | — |
| Check | Spec coverage (every requirement of the instructions addressed) | Unit 2026-12-10 | Needs live run; ≤2 extra Lite calls per deliverable |
| Check | Honest status (nothing filled ≠ ready for review) | Unit + Live 2026-12-10 | — |
| Check | Per-task scorecard (7 stages, PASS/WARN/FAIL + bucket) in log, flight recorder and `.scorecard.json` | Unit + Replay 2026-12-10 | Needs live confirmation |
| Check | Offline case replay of saved real pages (`npm run quality:replay`) | Replay 2026-12-10 | Find stage not replayed (no sweep capture yet) |
| Safety | Page pop-ups ("Leave site?", alert/confirm): app-filled tabs never navigated away; frozen tabs detected and reported, never answered | Unit 2026-12-10 | Needs live confirmation |
| Safety | Pages that save answers while you type (autosave scripts, "saved at" status, autosave elements): never typed into during the test phase — answers prepared in a file, task flagged | Unit + Replay (17 real pages: only the WebAssign homework flagged) + live read-only probe 2026-12-10 (WebAssign homework flagged; D2L discussion editor not) | Not yet exercised in a full mission run |
| Safety | Review First; save-on-click controls never touched; persist gate classifies every click (persist / reveal / navigate) | Live (persist gate: Unit + Replay + Live reveal 2026-12-10) | — |
| Reliability | Rate limits pause & resume; daily caps skipped/paused until reset; key failover; causes logged | Unit + Live 2026-12-10 | — |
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
