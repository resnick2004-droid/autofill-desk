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
  the writer (`portal/relevance-ranker.ts`). The model sees the prompt, the syllabus's week-by-week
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
