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
| Ground | Prior feedback/grades, student's own past work | None | — |
| Do | Question filling: multi-part, answer walls, per-question submit | Mock (+ earlier live WebAssign runs) | Re-verify on real external tools |
| Do | .pptx / .docx / speaker script | Live 2026-12-10 | Spreadsheets, code |
| Do | Text-box writing in place: open the editor (page shown on screen first), fill subject + body, never post | Live 2026-12-10 (D2L discussion; filled, run stopped before review, nothing posted) | Draft quality not yet judged; other LMS editors untested |
| Check | Output integrity (everything the model wrote reached the file) | Live 2026-12-10 | — |
| Check | Reference check (citations traced to material actually read) | Live | — |
| Check | Spec coverage (every requirement of the instructions addressed) | Unit 2026-12-10 | Needs live run; ≤2 extra Lite calls per deliverable |
| Check | Honest status (nothing filled ≠ ready for review) | Unit + Live 2026-12-10 | — |
| Check | Per-task scorecard (7 stages, PASS/WARN/FAIL + bucket) in log, flight recorder and `.scorecard.json` | Unit + Replay 2026-12-10 | Needs live confirmation |
| Check | Offline case replay of saved real pages (`npm run quality:replay`) | Replay 2026-12-10 | Find stage not replayed (no sweep capture yet) |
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
