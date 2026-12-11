# Baseline benchmark (roadmap M3) — is the app better than copy-paste?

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
- **Time.** The owner records minutes from "open the output" to "ready to submit", per arm. The
  bar is ≤ 30 min including review.
- **Leakage guard.** The app learns the student's voice from their past posts; for a task whose own
  post exists, that post is held out of the voice samples.

**Discussion rubric** (1–5 each, /25): answers the question · course-specific · accurate · authentic
student voice · ready to post (no placeholders or leftover instructions).

**Decision per task type:** *go* when the app beats the baseline by ≥ 3/25 on average with no task
worse, and the review time is ≤ 30 min; otherwise *fix*, with the failing criterion as the next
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

| # | App /25 | Baseline /25 | Student /25 | Preferred | App review time | Baseline time | Notes |
|---|---|---|---|---|---|---|---|
| W1 | 20 (21 with its subject line, which the export missed) | 15 | — | App, clear | — | — | Baseline: generic takeaway, template tone, "[Your Name]" left in. App: one arguable point grounded in course concepts; cites weeks as pasted module titles ("Week 7: Market intervention") — reads mechanical (B). Both on gemini-3.5-flash-lite. |
| D1 | 15 / 14 (two blind grades) | 16 / 17 | — | **Baseline**, slight / clear | — | — | Slide text only (the app's speaker script and real .pptx count toward time, not content). Both graders: the app skipped the strong-dollar *positive effects* and the *overall verdict* (wrote "mitigations"; the coverage check's word rule passed it as 13/13: wrapper); market-structure table contradicts monopolistic competition (B); credits "UHERO data" / "Chapter 3" with one reference listed (B); corporate headings ("Operational Architecture") (B). Baseline: chat preamble, "[Your Name]" placeholders, two business names, wrong exchange-rate direction. Both on gemini-3.5-flash-lite. First grade's "HTML entities" note was my extraction bug (deck is clean): fixed and regraded. Fix: multi-part/verdict requirements go to the judge; one automatic repair revision kept only if coverage rises; writer rules for theory consistency, source attribution, plain headings. |
| D1 re-run | 15 | 17 | — | Baseline, slight | — | — | After the fix (live, Review First, all stages PASS, 13/13 on the first draft, no repair needed): strong-dollar positives, negatives and verdict now each have a slide; reasoning 3 (was 2); plain section headings. Still behind on **research**: Section 2 asks for articles on tourism growth and the app has none (the course material holds none, and the reference check rightly drops invented ones), so References = textbook + an irrelevant *Wealth of Nations* (A: missing context). The baseline lists plausible-looking but partly invented references and is still marked up for it. One weak "positive" (cheaper domestic travel) (B). Same baseline graded 16/17/17 across three graders: ±1 grader noise. |
| D1 + open research | 16 | 16 | — | Tie (grader: baseline, slight) | — | — | Live run with free open-database research (OpenAlex + Wikipedia): 5 real papers with DOIs reached References (e.g. Bonham, Edmonds & Mak 2006, J. Travel Research), all stages PASS, 13/13. Grader: references "look real with DOIs" but some are cited for claims they don't support (a loco-moco paper for Windward geography; B, the writer attaches citations loosely); Section 2 (geography/culture/why popular) thin; strong-dollar direction still wrong for US travelers (B). The "wrong course title" deduction is a rubric error on my side: the portal's course name is "Introduction to Tourism Economics". |
| D2 | 17 | 14 | — | **App, clear** | — | — | Slide text only; live run, Review First, all stages PASS, 10/10. App: concrete focus (SEWA childcare co-ops tied to SEWA Bank credit for women artisans in Gujarat), real course concepts (social provisioning, critique of homo economicus, unpaid care), references = course text + syllabus, no placeholders. Weak: the Economy Harm Profile's "Identified harms & who is harmed" column was a bare heading (model returned an empty list, B; no check caught it), thin Step 2 research (outside search refused on the free key, A), an old "70% of 1.3 billion" poverty figure from the course text presented as current (B). Baseline: generic (no place/organization/source), "[Your Name]", chat preamble. Fix: empty labelled parts now trigger the one-time repair revision (unit-tested; not triggered live yet). |
| W2 | 16 | 18 | 17 | Baseline, slight (app last) | — | — | Student's own post held out of the voice samples. App grounded in the syllabus, a Week 2 to-do list, Week 1 and Week 13, **not Week 6** (A): the "named unit must be looked up" rule applied to deliverables only, and a saved 663-char Week 6 overview counted as covering Week 6. So the post leaned on an off-topic "Week 1 scarcity and choice" frame and a mismatched snorkel-vs-whale-watch example. Baseline: a real, specific example (Aulani) but marketing-brief tone and "monopolistic competition … truly stands alone" (B). |
| W2 re-run | **19** | 18 | 17 | **App, slight** | — | — | After four grounding fixes (live, Review First, all stages PASS, 4/4): the lookup now reads the Week 6 lecture page and its linked Google Slides deck (7,736 chars), and the post ties differentiation to monopolistic competition, less elastic demand and pricing power (course concepts 4, accuracy 5). Weak: a generic category ("boutique eco-resorts") instead of a named real-world example, explained in one sentence; stiff opener "I'm thinking about how the Week 6 lecture covers…" (B). Student and baseline arms got identical scores from two separate graders (17, 18), so grader noise is small here. |


## Decisions

| Type | Decision | Why |
|---|---|---|
| Discussion | — (2 wins: W1 clear, W2 slight after the grounding fix) | Wins come from the course's own material; the remaining gap is naming a specific real example (B). W3/W4 still to run. |
| Deliverable | — (1 win, 1 loss so far) | D2 won clearly on a concrete case + course concepts; D1 lost on research the free key can't do. Need more tasks before deciding. |
| Online homework | — | |
