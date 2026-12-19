# UX rules for AutoFill Desk

Every new feature gets a home from the list below and follows the three screen rules. The layout
audit (`npm run audit:layout`) fails a screen that breaks rules 1 and 2 or the contrast rule.
Evidence is from the NOT-10 redesign plan card (published studies, app makers' A/B tests, WCAG);
**taste** marks a choice no study decides.

## Five homes for features

| Home | What goes there | Evidence |
|---|---|---|
| **Today** | What is due now and what to study now | A cut-down screen let beginners finish 21% faster; each extra choice slows a decision (Hick's law) |
| **Homework panel** | Details and extra actions of one task, opened from its row (Homework page) | Rows with 2 controls instead of 7; extras move out of the list |
| **Study** | Short practice: answer first, then Check, with the source | Answering beat rereading (61% vs 40% a week later); spacing beats cramming (317 experiments) |
| **Course tabs** | Per-course work, grades, feedback, plan | Course pages by week, as Coursera does (taste for layout) |
| **Settings** | A choice made once (New homework starts on, voice, school) | Most people keep the default (31% to 86% retirement saving) |

The left side menu lists these as Today, Homework, Study, Courses, Calendar, then Tools (My Voice,
Stealth, Settings). Side menus scan faster and fit more pages than top tabs; 80% of 130,000 eye
glances landed on the left half (Nielsen Norman Group). Top tabs suit four or five pages; here
there are eight.

## Three rules for every screen

1. **One main button per screen.** One filled teal button names the step to take; everything else
   is secondary (outlined) or quiet (text). Repeated row actions are never main. Evidence: the
   mock-up's Homework page had two and was fixed; fewer choices decide faster.
2. **Extra choices go under More ways.** A list row keeps at most 3 controls; the rest opens in a
   side panel or under a More ways control. Evidence: Hick's law; the 21% cut-down-screen result.
3. **Plain words.** Short, scannable, factual text (124% easier to use, 81 people); student words,
   never model names or internal terms. Modes: Review first, Submit for me, Prepare only, Step by step.

## Look and accessibility

- Every text colour meets WCAG 2.2 AA: 4.5:1, or 3:1 for large text, in Light and Dark (the mock-up
  had 2 colours at 3.87 and 4.24; fixed). The audit measures it on every drawn screen.
- Calm pages in Inter; playful Study practice in Nunito. Game elements helped learning in 19
  studies; the calm-plus-playful split and the teal/Inter/Nunito choice are **taste**.
- A streak counts any practice and is kept apart from the daily goal (Duolingo A/B: 3.3% more
  still learning at day 14); a broken streak lowers effort, so ours pauses on days nothing is due.
