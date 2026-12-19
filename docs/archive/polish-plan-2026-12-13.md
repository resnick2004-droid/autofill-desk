# Plan for a polished product

Status: **approved by the owner 2026-12-12**, with one change: the Stealth tab stays in the product
(section 5). Agents work through the list without stopping to ask; the two hard limits hold
(nothing from the real portal is submitted, nothing is paid for).

Order asked for by the owner: D2L Brightspace fully working first, then Canvas, then Blackboard
(Moodle and outside tools after). The interface and workflow redesign is new in this plan.

## Where it stands (updated 2026-12-13)

| Task | State |
|---|---|
| A1, A2 | Done. Script move merged; saved clicks now keyed by what they do (the merge had dropped the eval to 17/24; back at 22/24). Live check tools committed. |
| A3 | **Done 2026-12-13:** the owner confirmed the four sample sheets (the ANTH paper is the paper only). |
| B1 | **Done on D2L course data** (2026-12-12): the checklist comes from the course's own data with the student's state; second live sweep lists exactly the two open items, 37 s. Left: an overdue item of unknown state is not shown; completed items are left off silently. |
| B2 | **Done.** Course-first matches the offline eval on all four classes; the fallback lookup through the app's browser gives the same sources as through Chrome on 7 of 7 when replayed with the same code. |
| B3 | **Done:** scanned readings are recognised off the app's main thread on up to four engines, results kept between runs, three documents at once. Read cold on the real scan-heavy course: first whole-course task 385 s (about 17 min at the start, 11 min on one engine), later tasks 4–28 s, the app answering in 60 ms median and 100 ms at worst; every course document identical to the one-engine read. A scan this computer cut short is read again once. |
| B4 | **Done for the kinds the account has:** discussion post, slide deck with script on an upload folder, written paper. Each matched its expected scorecard; nothing saved on the portal. The nine smaller defects are fixed and seen fixed live (paper and discussion run again 2026-12-12); two more found on that run are fixed too (a task's scorecard showing the task before it; the dev read-out missing a filled box). |
| B9 | **Done:** the format the instructions state is read as typed fields, applied to the Word file, turned into the writer's length target and checked on the file; the eval's delivery check reads it (the two paper cases fail without it and pass with it). Seen live on a real paper: double-spaced 12-point, brought back to 3–4 pages by the file check, and the screen says to save it as PDF. The two sheets' format lines are an agent draft for the owner to confirm. |
| B5 | **Measured offline:** `npm run eval -- --type-on-saving-pages` types into the three real saved homework pages and reads every part back in the page's own controls (185 of 185: 86, 31, 68; no other control changed; synthetic 17/17 with and without it). Rule today on a page that saves while typing: answers prepared in a file, in every mode (one policy cell, the owner's call). Post and video boards: read in a visible tab, the student's own part found, else the student is asked; never posted. The publisher's public demo accounts are not driven by agents (its terms bar automated access). |
| B6 | **Open, to be fixed (owner 2026-12-13: a failing case is never accepted).** Both failing cases are the click-navigation fallback on a final project: the lookup reads one unit and at most three items, and one case holds only its entry page. Fix: the fallback reads the course's table of contents into the connectors' outline and selects as course-first does; both cases captured again read-only. **2026-12-13:** the outline reader is built, merged and measured against the connectors on the local Canvas and Moodle (same units and items; three general patterns found on Moodle and fixed); reading tabs can no longer launch an outside tool. **2026-12-13, on the real D2L:** the no-click look stopped a walk that would have clicked five "Dismiss announcement" controls (fixed by structure); both courses were then walked read-only (20 and 21 clicks, each on a listed entry; due list and sign-in unchanged). **The two cases do not pass through the outline yet** and their case files are back on the old captures (standing measure unchanged). **Left, all general, measurable offline on the saved captures:** entries' kinds are unknown, so quizzes and to-do lists are packed as material; the task is not found in the outline when the checklist knows it under another address; a page the instructions mention by name is not found; a long document read does not stop when asked (decisions.md "The outline reader on the real D2L"). |
| B7 | **Done on the mocks:** a saved default mode; the simulated student proves each mode (8 of 8 steps clean). Fill and Submit on a real item is D-2 (owner names the item). |
| B8 | **Merged:** seven site-specific or English-only pieces replaced by structure or moved into connectors; whole eval unchanged. A named remainder (eight word or host lists) needs pages in other languages or from other portals and goes with part E. |
| C1–C9 | **Merged**: design system, navigation and vocabulary, first run in three steps, Today, live progress with a step list, result block, mode control, Settings in four groups, problem states. Seen on the mock portals; Today, the sweep and Settings seen on the real app. Left: narrow-window rows, chip clean-up, a line for what the portal marks completed. |
| C11 | Owner and friends, when B4 is through. **2026-12-13, the part an agent can do:** a packed copy could not start and could not read a scan; both fixed and checked by `npm run package:check` (decisions.md). Before friends can install: the owner's signing certificates (G2), the product name and icon in the package (still "HUD Copilot"), a Windows copy (G1). |
| E1 | **Done:** the open-source Canvas runs on this machine with an invented course and test students; a second copy of the app runs against it on its own data folder (docs/live-testing.md "Canvas test bed"). |
| E2 | **Started.** Course reader verified signed in (25 of 25 checks) and through the app's own tab; the Canvas due list with the student's own state added; first-run flow to a correct checklist; course-first lookup correct on five tasks; the paper task as on D2L. The first runs' gaps (decisions.md "First runs on a real Canvas") are fixed and rechecked live on Arabic pages with a fresh student (decisions.md "Canvas recheck after the three fixes"): the quiz start and resume links are held by structure, Canvas's own save request is held while typing, a typed-text assignment is one piece in its editor only, the discussion is read with its thread and its reply control opened. Three Canvas cases in the eval set (paper, discussion, typed-text response whose editor the task chooser opens), all passing; whole set 25/27 context, 27/27 delivery in all three modes. **Still open in E2:** an open tab that shows an older state of its page is reused as it is. **Closed 2026-12-13 (later):** Canvas's "Dismiss" buttons are held by structure in English and Arabic, and the one walk that clicked without asking the gate now asks it (decisions.md "What may click on a page that is only being read"). **Closed 2026-12-13:** the sweep for a fresh student against a sheet written first (six items, both overdue ones marked, the locked one not offered; Canvas's record unchanged); two entries of a numbered series are no longer listed as one (decisions.md "Canvas sweep against a sheet written first"). **Closed 2026-12-12:** a quiz case in the eval set (four Canvas cases; whole set 28/30 context, 30/30 delivery); the row's kind and the scorecard's wording for a prepared answers file; a dialog the page opens over the editor is perceived and named, never answered; a tab reused with the app's unsent text in its editor is left as it is (decisions.md "A dialog the page opens over itself"). |
| F2 | **Done on a local Moodle 5.0** (2026-12-12): read-only reader (33 of 33 probe checks), the app run live in Review First against an expected sheet written first (sweep, quiz start held, typed text and a forum post prepared in files, a paper in the stated format; Moodle's record unchanged), seven root causes fixed generally, two Moodle cases in the eval set (29 cases: context 27/29, delivery 29/29). Open: a typed-text eval case, older versions, a real school's site. docs/decisions.md "Moodle, first runs". |
| F1 | Not started: Blackboard has no open-source version to run locally; a free test course needs an account, which is the owner's to create. |
| Everything else | Not started. |

Sizes: **S** about a day, **M** a few days, **L** a week or more of agent work. They are estimates.

---

## 1. What is wrong with the interface today

Taken from the app's own screens on 2026-12-12 (Workspace, Stealth, My Voice, Settings, status bar).

| # | Problem | Where it shows |
|---|---|---|
| 1 | **No first-run path.** A new student lands on an empty Workspace that says "All caught up on assignments", which is untrue: nothing has been scanned yet. The hint names a "Rescan Page" button that is not on the screen. | Workspace |
| 2 | **Setup is hidden in Settings.** The school address and the sign-in button sit halfway down Settings → General, under a field for pasting an engine key. | Settings |
| 3 | **Too many ways to start, with unclear differences.** Fill Page, Map My Classes, Daily Sweep, Run Selected, plus Sweep and Desk on the status bar. Two rows of tabs on one screen (Workload / My Classes, then Assignments / Alerts / Done). | Workspace, status bar |
| 4 | **Several names for one thing.** Workspace, Desk and AutoFill Desk; Daily Sweep, Map My Classes, Quick Scan and Rescan Page. | Everywhere |
| 5 | **Internal words shown to students.** "Solving Engine", "Backup Failover Key", "Deep portal exploration (11 learned routes)", "Operating mode", "Speed: Balanced". A student should never see a key field (principle 5, zero setup). | Settings, Workspace |
| 6 | **Progress is thin.** The floating status bar is set to Hidden. The window shows "Ready" and, during a run, one line and a count. Nothing says which course, which document, which page, or why a step is slow. This is the gap the owner hit during the 17-minute read. | Whole app |
| 7 | **Settings is one long page of about 20 controls with equal weight.** Some controls exist twice (the status bar switch is in the sidebar and in Settings). | Settings |
| 8 | **Visually heavy.** Every group is a bordered card of the same weight, three different tab styles, large type, so one screen holds very little. Nothing tells the eye what matters most. | Whole app |
| 9 | **No clear end of a task.** After a run there is no single place that says what was filled, where the file is, which sources were used and what is left for the student. | Workspace |

## 2. What well-made apps and design guidelines do

Each point is followed by how it applies here. Sources are listed at the end.

1. **Setup is a short guided sequence, only for what must be done first.** Guided steps suit
   one-time setup by people new to the product; they show how many steps remain; they never ask
   for what the app can work out itself (Nielsen Norman Group on wizards; Microsoft Fluent 2 and
   Apple on onboarding). → Three steps: your school, sign in, finding your work.
2. **An empty screen points at the one next action.** It never reads like a finished state
   (Smashing Magazine, Appcues). → "Connect your school" instead of "All caught up".
3. **A wait longer than about ten seconds gets a real progress display:** steps done and steps
   left, a bar that never stalls or jumps, a short line of explanation. In one cited study people
   with a moving bar waited three times longer and were more satisfied (Nielsen Norman Group;
   Apple). → "Reading ECON 320: document 12 of 31, page 14 of 40. Scanned pages take longer."
4. **Apps that act for the user show the plan before, the step during and a record after.** Ask
   for approval only at the risky moment, not at every step; let the user set how far it goes per
   kind of task; keep a log separate from the main screen (Smashing Magazine on agent interfaces,
   UXmatters). → Our three modes are exactly this dial. The risky moment is Submit.
5. **One main action per screen; navigation recedes, the work is in focus; fewer lines and boxes**
   (Linear's redesign notes; Refactoring UI). → One "Start" button, one list.
6. **A fixed set of spacings, type sizes and colours, with colour kept for actions and states**
   (Refactoring UI). → A small design system before any screen is redrawn.
7. **Show the few options that matter; put the rest one level down, never deeper than two**
   (Nielsen Norman Group on progressive disclosure). → Settings shrinks to four groups, with
   "Advanced" closed.
8. **A task list is a focus view of what is due now plus an agenda of what is coming, and stays
   simple rather than configurable** (Things 3 reviews). → Overdue / Today / This week / Later.

## 3. The design this plan builds toward

- **First run, three steps.** (1) Your school: type its name or paste the portal address.
  (2) Sign in, inside the app's own browser; the app never sees the password. (3) "Finding your
  classes and what is due", with live progress. The student then lands on a real list.
- **Today** (replaces Workspace). One line of summary ("5 things due this week, checked 10 minutes
  ago"), one list grouped Overdue / Today / This week / Later, one main button. Each row: the
  assignment, the class, the due date, and what the app will do ("fills it and waits for you",
  "prepares a Word file", "only you can do this; the app prepares your script").
- **Task view.** Opens when a task runs. A step list (reading the course → reading the assignment
  → writing → filling → ready for you), the current document and page, time so far, why a step is
  slow, a Stop button. When done: what was filled, the file, the sources used, what is left for
  the student.
- **Classes** (a view inside Today). Each class, what the app has saved from it, when it was read.
- **Settings in four groups:** School and sign-in · How far the app goes (Prepare Only / Review
  First / Fill and Submit) · Writing (voice, style) · Advanced (closed by default).
- **Status bar on by default,** always saying course, task, step and how much is left.

---

## 4. Task list

### Part A — Close what is open (no approval needed, already under way)

| # | Task | Size |
|---|---|---|
| A1 | Merge the builder's move of the last in-page scripts into the compiled package; whole gate and whole eval. | S |
| A2 | Commit the read-only live check tool (course material through the app's own browser) and record its results in the docs. | S |
| A3 | **Owner:** confirm the four sample expected sheets (`eval-set/_review/sheets-to-confirm.md` in the app's data folder). | owner |

### Part B — D2L Brightspace works end to end

Live steps are read-only or Review First. Nothing is submitted. No quiz attempt is opened.

| # | Task | Done when | Size |
|---|---|---|---|
| B1 | Daily Sweep through the app's own browser on the real portal. | The checklist matches the portal: every item due, right names and dates, announcement and assignment merged, old terms left out. | M |
| B2 | Finish the live comparison: the fourth course (ANTH 335) and the click-navigation fallback, without overwriting saved cases. | Live results equal the offline eval, or each difference is explained. | S |
| B3 | Make the first read of a course fast and safe: text recognition off the app's main thread, results kept between runs, several documents at once. | A scan-heavy course is read once, the app stays responsive throughout, and the second task on that course starts in seconds. | M |
| B4 | One Review First run per kind of task: discussion reply, written paper (Word file), slide deck, upload-type deliverable. The expected result is written down before each run. | Each run matches its expected scorecard; nothing saved on the portal. | M |
| B5 | Outside tools reached from D2L (homework platform, video boards) with a safe way to test: saved pages and the publishers' sample material, never an attempt on the real account. | Each tool has eval cases and a rule for what the app does there. | M |
| B6 | The two eval cases that still fail on context (22 of 24 today). | Every case passes. A failing case is fixed, never accepted (owner 2026-12-13). | M |
| B7 | Modes as real gates: Prepare Only, Review First, Fill and Submit drive what the app may click (the safety floor stays). | Each mode behaves as named on the mock portals and saved pages. | M |
| B8 | Take the last site-specific pieces out of the generic page reader (two portal-specific selectors, a few English word lists found during the script move) and replace them with structure. | The generic path names no site; the whole eval does not drop. | M |
| B9 | Stated format (added 2026-12-12 from the B4 paper run): what the instructions say about the file — line spacing, type size, font, pages or words, file type — is read once as structure, applied when the file is built, turned into the writer's length target, and checked on the file itself; the result says what is left (for example saving as PDF). | A paper asked for double-spaced 12-point comes out so; the eval's delivery check reads the file's format and passes on the whole set. | M |

### Part C — Interface and workflow redesign

Can run beside Part B: it needs no portal. The order below is the build order.

| # | Task | Done when | Size |
|---|---|---|---|
| C1 | Design foundations: one set of spacings, type sizes, colours and button levels; one style each for tabs, lists, chips and cards; light and dark. | Every screen uses only these; no one-off styles left. | M |
| C2 | One vocabulary and one navigation: Today · Stealth · My Voice · Settings, with Classes as a view inside Today. Duplicate buttons and switches removed. | Each action has one name and one place. | S |
| C3 | First-run setup in three steps (section 3). The engine key field leaves the student's view. | A new install reaches a real checklist without opening Settings. | M |
| C4 | Today screen: grouped list, one main action, truthful empty and error states. | A student can say what is due and what the app will do with each item at a glance. | M |
| C5 | Live progress (principle 11). The harness reports course, task, step, item N of M and the reason for a slow step; the task view and status bar show it; the status bar is on by default. | At any moment of a run the screen answers: what is it doing, how far along, why is it slow. No "Working…" longer than ten seconds. | L |
| C6 | Result screen for each task: what was filled, the file, sources used, what is left for the student, a button to open the page. | After a run the student needs no other screen to finish. | M |
| C7 | Mode control: one clear choice of how far the app goes, with a per-task override; a plain confirmation at Submit. | The student always knows whether anything will be sent. | S |
| C8 | Settings in four groups with Advanced closed; plain wording throughout. | No internal term on any default screen. | S |
| C9 | Problem states with one next step each: signed out, paused for a rate limit, a page that could not be read, a question the app needs from the student. | Each state reads in one sentence and offers one button. | M |
| C11 | First-time-user check: the owner and two or three friends each install and do five set tasks with no help; note where they stop or ask. Keyboard use and text contrast checked. | Everyone reaches a checklist and starts a task unaided; what they tripped on is fixed. | M |

### Part D — Prove the quality

| # | Task | Needs |
|---|---|---|
| D-1 | About ten real assignments written by the launch-quality model and graded blind against the same assignment pasted into a chatbot by hand. | Owner switches on the paid model (the owner's act; agents spend nothing). |
| D-2 | Exercise Fill and Submit once on a real item. | Owner names the exact item, or a practice course. |

### Part E — Canvas (53% of institutions)

| # | Task | Notes |
|---|---|---|
| E1 | A place to test. The free teacher account needs a biometric check the owner declined. Options: run the open-source Canvas locally (free, needs Docker installed), or saved pages from someone with a Canvas account. | **Done 2026-12-12:** the open-source Canvas runs on this machine with an invented course and a test student (docs/live-testing.md "Canvas test bed"). Taken under the owner's standing approval; free, removable with two commands. |
| E2 | Verify the Canvas course reader, add Canvas cases to the eval set, then sweep, grounding and filling on Canvas pages to the same scorecards as D2L. | L |

### Part F — Blackboard (16%), then Moodle (13%) and outside tools

| # | Task | Notes |
|---|---|---|
| F1 | Blackboard: find a free test course, build the read-only course reader, add eval cases, same scorecards. | L |
| F2 | Moodle: open source, so a local or public demo site serves as test bed; same steps. **Done 2026-12-12 on a local Moodle 5.0:** read-only reader (33/33 probe checks), the app run live in Review First against an expected sheet (all lines hold, Moodle's record unchanged), two eval cases passing. Open: a typed-text eval case (hand-in unknown before a hand-in), older Moodle versions, a real school's site. | L |
| F3 | Outside tools seen across schools (homework platforms, video and post boards), by how often they appear in real courses. | ongoing |

### Part G — Ship

| # | Task | Notes |
|---|---|---|
| G1 | Windows build on the app's own browser. | L |
| G2 | Installers that open without warnings. | Signing certificates cost money: owner's act. |
| G3 | Updates, a plain privacy note (what stays on the computer), a "send a problem report" button that sends nothing private. | M |
| G4 | Install-and-go test on a clean computer by someone who has never seen the app. | S |

---

## 5. Decisions taken (owner, 2026-12-12)

- **The plan and its order are approved** (A → B and C side by side → D → E → F → G). The owner
  approves what agents suggest along the way, short of the two hard limits.
- **The Stealth tab stays in the product**, and the owner plans more features of that kind. They
  are the owner's to build: agents leave the tab, its settings and its shortcuts as they are and
  do not extend, polish or add to them (AGENTS.md, "Scope for agent work", unchanged).
- **Navigation stays at four tabs:** Today · Stealth · My Voice · Settings; Classes is a view
  inside Today.
- Still the owner's, when reached: the friends test (C11), the paid
  quality check (D-1), a named item for the submit test (D-2), the Canvas test bed (E1), signing
  certificates (G2), and signing in again if the portal session ends.

## Sources

- Nielsen Norman Group: [Wizards](https://www.nngroup.com/articles/wizards/) ·
  [Progress indicators](https://nngroup.com/articles/progress-indicators) ·
  [Designing for waits and interruptions](https://www.nngroup.com/articles/designing-for-waits-and-interruptions/) ·
  [Visibility of system status](https://nngroup.com/articles/visibility-system-status) ·
  [Progressive disclosure](https://nngroup.com/articles/progressive-disclosure/)
- Apple Human Interface Guidelines: [Onboarding](https://developer.apple.com/design/human-interface-guidelines/onboarding) ·
  [Progress indicators](https://developer.apple.com/design/human-interface-guidelines/progress-indicators)
- Microsoft Fluent 2: [Onboarding](https://fluent2.microsoft.design/onboarding/)
- Smashing Magazine: [The role of empty states in onboarding](https://smashingmagazine.com/2017/02/user-onboarding-empty-states-mobile-apps) ·
  [Designing for agentic AI](https://smashingmagazine.com/2026/02/designing-agentic-ai-practical-ux-patterns/) ·
  [Interface patterns for AI transparency](https://smashingmagazine.com/2026/05/practical-interface-patterns-ai-transparency/)
- UXmatters: [Designing for autonomy](https://www.uxmatters.com/mt/archives/2025/12/designing-for-autonomy-ux-principles-for-agentic-ai.php)
- Appcues: [Onboarding patterns](https://www.appcues.com/blog/user-onboarding-guide)
- Linear: [How we redesigned the Linear UI](https://linear.app/now/how-we-redesigned-the-linear-ui) ·
  [Behind the latest design refresh](https://linear.app/now/behind-the-latest-design-refresh)
- Refactoring UI, as summarised in [these notes](https://rjseymour66.github.io/webdev/refactoring-ui/)
- MacStories: [Things 3 review](https://www.macstories.net/reviews/things-3-beauty-and-delight-in-a-task-manager/)
- Jakob Nielsen: [Progress indicators](https://www.uxtigers.com/post/progress-indicators) (the ten-second threshold)
