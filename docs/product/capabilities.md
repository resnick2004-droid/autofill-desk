# Capabilities — Status & Evidence Matrix

> Concise living inventory of what AutoFill Desk can do and how it has been verified.
> Update this table in the same change whenever a capability or its evidence level changes.
> Full detailed Dec 2026 verification log archived at [../archive/capabilities-log-2026-12.md](../archive/capabilities-log-2026-12.md).

**Evidence levels (strongest first):** `Live` (real portal, Review First) · `Eval` (private offline eval set) · `Replay` (saved real pages) · `Testbed` (local open-source LMS) · `Mock` (mock portal server) · `Unit` (automated unit/headless tests) · `None`.

Last updated: 2026-12-17.

| Stage | Capability | Evidence | Open Gaps |
|---|---|---|---|
| **Find** | Daily Sweep → dated checklist from course data (D2L) with dedupe & soonest-first sort | **Live** (D2L) · **Testbed** (Canvas, Moodle) | Overdue unknown-state items omitted; real-school Canvas/Moodle unverified |
| **Find** | Embedded external LTI tools (Cengage/frames/shadow roots) + URL self-healing | **Replay** + **Unit** | Live re-check needed on Cengage after self-healing fix |
| **Find** | Read-only School Email Scanner (syllabus contacts + Gmail/Outlook/webmail) | **Unit** (headless DOM fixtures) | Not yet verified live on a real student inbox |
| **Classify** | Task lanes (auto-graded · writing · deliverable · student-only), Comments-box & to-do guards, hand-in from course data | **Live** (D2L) · **Testbed** (Canvas, Moodle) · **Eval** | Multi-part tasks (video + written) get one lane; Blackboard untested |
| **Ground** | Course-first connectors: D2L (Live), Canvas (local Testbed 25/25), Moodle 5.0 (local Testbed 33/33) | **Live** (D2L) · **Testbed** (Canvas, Moodle) · **Eval** | Real-school Canvas/Moodle SSO & CDN redirects; Blackboard (`None`) |
| **Ground** | Generic outline reader (connector-less fallback) & AI navigator fallback | **Live** (read-only D2L walk) · **Testbed** | **`B6`:** entry kinds learned from the opened page, page-title placement and shadow-root text are in (**Eval** 29/30 context); 1 D2L final-project case waits on a read-only re-capture of its outline walk |
| **Ground** | Document reading: text PDF (`pdf.js`), multi-worker local OCR (`tesseract.js`, 96–99.7% acc.), DOCX/PPTX, linked cloud docs | **Live** + **Eval** | Spreadsheets (`None`), image-only PPTX, units exceeding 1-call token budget |
| **Ground** | Per-student split isolation (`student-share.ts`), whole-course selection, outside boards (page → visible tab → vision → ask student) | **Replay** + **Eval** + **Unit** | Ask-student UI and visible-tab/vision escalation not yet verified live |
| **Ground** | Free outside scholarly research (OpenAlex + Wikipedia fallback when Google Search refused on free key) | **Live** | Writer occasionally attaches valid citation to unsupported claim (bucket B) |
| **Do** | Deliverables: `.pptx` decks, `.docx` papers, speaker scripts, stated format layout & direct `.pdf` export | **Live** (`.docx`/`.pptx`/script) · **Unit** (`.pdf`) | Direct `.pdf` export not yet confirmed live; spreadsheets/code (`None`) |
| **Do** | Open-ended text-box writing (structural body choice, chooser-opened editor, markdown → rich-text rendering) | **Live** (D2L) · **Testbed** (Canvas/Moodle) · **Eval** (`--messy` 30/30) | Blackboard editor untested; subject box uses English label fallback |
| **Do** | Online homework filling (native inputs, ARIA widgets, multi-part, math `calc-engine.ts`) | **Eval** (saved pages 185/185) · **Mock** · **Unit** | Live re-verification on real external homework tool; `Auto-Fill & Submit` live check (`D-2`) |
| **Do** | Writing voice learning (zero-setup from student's own past posts) & guarded Refine + Undo | **Replay** + **Unit** | Needs live end-to-end quality validation (`D-1`) |
| **Check** | Spec coverage, citation verification, output integrity read-back, file format check, statistical prose metrics (`bench:prose`) | **Live** (integrity/coverage) · **Eval** · **Unit** | Automatic repair loop never triggered live; launch-model blind proof (`D-1`) pending |
| **Safety** | Mode-aware policy gates (`Prepare Only · Review First · Step-by-Step · Submit`), payment/POST/toggle/dismiss guards, silent-autosave network watch, pop-up & modal dialog holds | **Live** (Review First) · **Testbed** (Arabic Canvas/Moodle) · **Eval** · **Unit** | Live `Submit` mode (`D-2`); script-only unlabeled saves outside app browser |
| **Study** | Shared Course Brain (`portal/study/course-knowledge-store.ts`): page-cited unit distillation, hallucination-verified model hook, local BM25 retrieval, student notes | **Unit** (`course-knowledge.test.ts`) | Not yet wired into Study UI or Automate grounding (`S2–S5`) |
| **Study** | Exam detector & study timeline (`portal/study/study-planner.ts`): exams and quizzes from the checklist (course data first), weights from the syllabus's grading scheme, exams only the syllabus lists, manual add; day-by-day plan counted back from the exam, heavier exam first; missed days moved onto the days left | **Unit** (`study-planner.test.ts`) | Not yet on screen (`S5`); with no course data an item is an exam by the words of its title (English); a syllabus exam needs its date on the same line as its name |
| **Study** | Learner profile & mastery (`portal/study/learner-profile.ts`): kind of course (problem-solving / seminar / memorising) counted from the Course Brain's entry kinds; per-topic spaced repetition with `unseen / shaky / solid` that fades when left; study queue (forgetting, new, due, rest); format mix per kind of course, bent by Simpler / Example / Quiz me / shorter / longer | **Unit** (`learner-profile.test.ts`) | Not yet on screen (`S5`); nothing records an answer until sessions exist (`S4`); the intervals are fixed rules, not fitted to the student |
| **Platform** | App-owned Electron browser (default for new installs), persistent session, request-hub readiness, live structured progress (`Today` + Status Bar) | **Live** (D2L sweep/ground) · **Testbed** · **Unit** | Windows build (`G1`); AppleScript removal after parity; live task-progress watch |
| **UI** | Redesigned 4-tab UI (`Today · Stealth · My Voice · Settings`), 3-step onboarding, Academic Calendar & macOS reminders | **Live** (mock + dev app) · **Unit** | Cold first-time-user test (`C11`) not yet run |
| **Install** | Branded `AutoFill Desk.app` bundle + `--self-check` (`package:check`), crash guard, storage hygiene | **Local Mac pack** (unsigned) | Code signing/notarization (`G2`), Windows installer (`G1`), auto-update (`G3`), hosted AI proxy (`G0`) |
