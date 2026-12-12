# Benchmark results

Two parts. **Part 1** is the current measure: the two harness scores from `npm run eval`
([process.md](process.md) §0). **Part 2** is the earlier copy-paste comparison (roadmap M3), kept for
when the launch model is chosen.

## Part 1 — Harness scores (`npm run eval`)

Cases, expected sheets, saved pages and run folders are the student's data: they live in
`~/Library/Application Support/@copilot/desktop/eval-set/` and `eval-runs/`, never in the repo.

### Baseline 2026-12-11 — today's app, fallback-navigation regression set (8 cases)

Code `9487ef7`. Seven ECON 320 assignments (5 discussions, the final project, a whole-course
reflection) and the ECON/WGSS 361 final project, all captured through today's click-navigation
lookup. Requirement lists recorded once with the app's free key; the run repeats exactly in replay
(0 model calls). These 8 stay in the set as the regression guard for the navigation fallback.

| Task type | Cases | Context pass | Mean recall | Mean noise | Delivery pass | Mean landed |
|---|---|---|---|---|---|---|
| open-writing | 6 | 0/6 | 61% | 7% | 0/6 | 0% |
| presentation | 2 | 0/2 | 67% | 0% | 2/2 | 100% |
| **All** | 8 | 0/8 | 63% | 5% | 2/8 | 25% |

| What the scorer saw | Cases |
|---|---|
| wrong-landing (answer went to a draft file, not the post editor) | 6 |
| source-partial (a source arrived cut short) | 5 |
| source-missing | 4 |
| requirement-missing | 4 |
| noise over 25% | 1 |
| not-captured (a page the run asked for is not saved) | 1 |

How to read it:
- **Context (bucket A) is the real loss.** No case received everything its sheet lists. Material is
  found, then cut to a few thousand characters; documents an assignment names (specific weeks, the
  dropbox instructions) are not pulled; on long discussion pages the instructor's prompt can be
  absent from the package.
- **wrong-landing is partly a measurement gap.** Saved pages are inert, so the "new thread" editor
  never opened and the app fell back to a draft file. The runner can now replay a saved after-click
  state; the 6 writing cases need that state captured once (read-only, nothing typed) before their
  delivery number means anything.
- 104 sheet items are drafted by an agent and not yet confirmed by the owner.

### Model use against the free key's limits (owner condition 5)

Measured, not assumed. Tokens are estimates (4 characters a token, 258 per image).

| Fact | Value | Source |
|---|---|---|
| Model input limit per call | 1,048,576 tokens | provider's model page |
| Free-tier quotas that exist, per model | requests/minute, requests/day, input tokens/minute, input tokens/day | the app's own rate-limit errors |
| Requests per day seen on this key, deep model | 20 | the app's own rate-limit error |
| Per-minute input-token limit | not published; read it in the provider console | – |
| Requests per assignment today | 5–7 (mean 5.6); deep-tier 0–2 | eval run |
| Largest single call today | about 5,400 tokens | eval run |
| All calls of one assignment today | 6,000–12,600 tokens | eval run |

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
5. The eval report now prints requests and tokens per case and notes any call over the budget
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
