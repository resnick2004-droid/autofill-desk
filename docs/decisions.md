# Product decisions log

What the product owner asked for, and why, distilled from the development chats (Gemini/Antigravity,
then Claude Code). Newest first. The rules that came out of this are in [AGENTS.md](../AGENTS.md);
add an entry here whenever a durable requirement is stated.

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

## 2026-12-10 — Course grounding & generality (Claude Code session)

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
