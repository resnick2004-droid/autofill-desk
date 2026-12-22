/**
 * Synthetic eval set (docs/quality/process.md §0): twenty-four invented cases on six invented courses, in the
 * same layout as the private set, so `npm run eval -- --synthetic` exercises the whole runner
 * offline. Regression guard only — synthetic pages are not proof that anything works on a real
 * portal. Nothing here is copied from a real course.
 *
 *   syn-discussion-unit6   discussion with no reachable editor; the prompt names "Unit 6" and the
 *                          course's Unit 6 lecture is reachable from the course home → draft file
 *   syn-homework-fields    homework with four plain fields (text, number, radio, select) → page fields
 *   syn-deliverable-pair   presentation + paper with a rubric in the course → deck and paper files
 *   syn-discussion-editor  discussion whose "Start a new thread" control is script-driven (inert when
 *                          saved); the capture holds the page after that click (an item act): a
 *                          subject box and a rich-text body inside a frame with no address → page
 *                          fields, every part intact, no persisting click, no write request
 *   syn-autosave-answers   questions on a page whose own script saves while typing → prepared
 *                          answers file, nothing typed into the page
 *   syn-prepare-only-homework
 *                          syn-homework-fields' page in Prepare Only → prepared answers file, nothing
 *                          typed into the page (policy/execution-policy.ts)
 *   syn-prepare-only-post  syn-discussion-editor's discussion in Prepare Only → the editor is never
 *                          opened (no reveal click); the post is drafted into a file
 *   syn-autosave-review-status
 *                          Review First on a page that says it saves on its own (status line only) →
 *                          prepared answers file, nothing typed
 *   syn-autosave-multipart an outside homework tool's page that saves while typing, shaped as a
 *                          general pattern: questions of several parts each — a number box with a
 *                          unit hint, a select inside a sentence, a radio group, a box in a table
 *                          cell, one part already answered and marked correct (left alone), and a
 *                          "Submit Answer" button per question (never clicked) → prepared answers
 *                          file; with `--type-on-saving-pages`, every part typed into its own control
 *   syn-short-response     a short-answer page: one single-line input and one plain textarea typed
 *                          into the page → page fields (the plain-textarea target of `--messy`)
 *   syn-aria-widgets       a question page built only from ARIA widgets (a radiogroup, a checkbox, a
 *                          listbox, a select-only combobox whose list is hidden until opened, a text
 *                          box that is not editable) → page fields, each read back by its role's state
 *                          (the saved page runs no script: the eval gives the widgets the standard
 *                          behaviour of the ARIA authoring practices, eval/case-pages.ts)
 *   syn-described-homework question blocks on an outside tool's page: a hidden tooltip hint, a
 *                          graph's hidden long description and two picture options, all named by
 *                          aria-describedby, plus the page's instructions far above every field
 *                          → each reaches every answer call; page fields
 *   syn-course-first-reflection
 *                          course-first case (`courseSnapshot`): a weekly video reflection whose own
 *                          upload page holds only its title and one line; the real instructions are
 *                          in its module's description, the grading rules in a syllabus file, and the
 *                          module holds one reading. The course is a saved D2L-shaped snapshot
 *                          (`_courses/psyc120-d2l`, see PSYC_* below) that the course connector reads
 *                          through the snapshot fetch → teleprompter script file.
 *                          KNOWN GAP until the course-first path is wired into the controller: the
 *                          connector is never asked, the lookup finds nothing in the saved page alone,
 *                          so this case fails context (missing module description, reading, syllabus
 *                          section and requirements). That failure is expected; it must turn into a
 *                          pass once the item path reads the course through the connector.
 *                          Delivery fails today as well, for a reason of its own: the script file
 *                          is written, but the stand-in's slide bullets reach neither the
 *                          teleprompter script nor the talking-points sheet (part-missing).
 *   syn-course-first-study-notes
 *                          the same reflection for a student who kept notes for the course in Study
 *                          (`studentNotes`): the note about the whole course and the note sharing
 *                          words with the task arrive as the last source of the course material;
 *                          the note about another module stays out (checked by the unit tests).
 *   syn-board-question-ask course-first case (`_courses/soc110-d2l`): a weekly video reflection whose
 *                          module says to answer the question posted on the class board, linked from
 *                          the module; the saved board draws no posts (nothing readable). The right
 *                          outcome is the stop (portal/writing/question-ask.ts): no answer call, nothing
 *                          written, the task asks the student for the question
 *                          (`expectedOutcome: 'asks-for-question'`, empty targets).
 *   syn-board-question-given
 *                          the same task after the student typed the question into the ask box
 *                          (`studentQuestion`): the question arrives in the package (first, marked
 *                          as the student's — the order is checked by the unit tests) and the
 *                          script file is written.
 *   syn-closed-folder      an upload folder of the PSYC 120 snapshot closed after its end date: the
 *                          site sends its address on to the school's error page (`/d2l/error/403`,
 *                          in Spanish, so no rule can read its words), and the course holds no
 *                          instructions for the folder. The right outcome is the stop
 *                          (portal/mission/page-unavailable.ts): no answer call, nothing written, the
 *                          task says it could not open the assignment (`expectedOutcome:
 *                          'could-not-open'`, no sources, empty targets).
 *   syn-closed-folder-described
 *                          another closed upload folder of the PSYC 120 snapshot, the same error page,
 *                          but its module's description says what the paper is: the paper is written
 *                          from the description alone (a Word file), and no word of the error page
 *                          reaches any model request (sheet `notSent`).
 *   syn-error-in-place     a Moodle-shaped course hidden from students: the site answers the assignment's
 *                          own address, with status 200 and no redirect, with a one-line notice (in
 *                          Portuguese) and a Continue button, and no course data says what the task
 *                          is → the stop (`could-not-open`), as for the closed folder.
 *   syn-hidden-activity    the same course visible again, one of its activities hidden from students: the
 *                          site sends the activity's address on to the course page (an alert in
 *                          Portuguese above the course's other activities, one of them another field
 *                          report with its instructions), and nothing describes the task → the stop
 *                          (`could-not-open`); neither the alert nor the other report's words reach
 *                          any model request.
 *
 *   syn-paper-stated-format
 *                          a paper whose instructions state double spacing, 12-point Times New Roman,
 *                          1-inch margins, 3-4 pages and a PDF hand-in. The requirement list and the
 *                          typed format are fixed replies (`cassette.json` `byPurpose`) → the Word file
 *                          in that layout, and a `convert-file` step from .docx to PDF. The length is
 *                          the stand-in's, so the sheet does not check it (eval/types.ts).
 *   syn-paper-no-format    a paper whose one format line states nothing typed ("cite two readings"):
 *                          the format call is made, finds nothing → today's layout (Georgia/Calibri,
 *                          1-inch margins, no title page), no student step.
 *   syn-text-entry-response
 *                          course-first case on a Canvas-shaped snapshot (`_courses/anth150-canvas`):
 *                          an assignment the course data says is handed in as typed text
 *                          (`online_text_entry`), its title naming no kind of writing; the entry page
 *                          (Arabic labels) holds a placeholder-only comments box before the open
 *                          rich-text editor → the piece in the editor, the comments box left empty
 *                          (sheet `leaveEmpty`). The item's hand-in is read from the snapshot as the
 *                          checklist reads it (eval/case-hand-in.ts).
 *   syn-chooser-opens-editor
 *                          a typed-text task on a course capture (`_courses/hist205`) whose assignment
 *                          entry keeps the hand-in (`text`); its page (Spanish labels) shows no place
 *                          to write until a plain button no word rule knows is clicked. The capture
 *                          saved the page after that click as the task chooser's pick (`ItemAct.by`);
 *                          the eval's stand-in for the chooser (eval/llm-tap.ts `savedChooserClick`)
 *                          clicks that control; Review First lets the chooser's pick open the editor
 *                          though no rule places the control (gate stage `writing-chooser`,
 *                          docs/decisions.md 2026-12-20) → the piece in the rich-text box, on the page.
 *
 * `syn-deliverable-pair` is a regression guard: a "short paper" title must still produce the paper's .docx
 * (docs/quality/benchmark.md, fix 5). A failing case never makes the command exit non-zero (scripts/eval/run.ts).
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { CourseCaptureStore } from '../../electron/services/autofill/bench/course-capture'
import type { EvalCase, ExpectedSheet } from '../../electron/services/autofill/eval/types'

const HOST = 'https://lms.eval-synthetic.test'
const COURSE = 'ECON 210 Applied Microeconomics'
const COURSE_URL = `${HOST}/course/econ210/home`
const COURSE_DIR = '_courses/econ210'

const page = (title: string, body: string): string =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body><header><nav aria-label="Course"><a href="${COURSE_URL}">Course Home</a></nav></header><main><h1>${title}</h1>${body}</main></body></html>`

const UNIT6_LECTURE_BODY =
  '<p>Unit 6 covers market failure. A negative externality exists when a factory releases smoke that harms nearby residents who are not part of the transaction.</p>' +
  '<p>Because the producer does not pay for that harm, the market produces more output than is socially efficient. The gap between private cost and social cost is the external cost per unit.</p>' +
  '<p>A Pigouvian tax set equal to the marginal external cost moves the market back to the efficient quantity. Tradable permits reach the same quantity by capping total emissions.</p>' +
  '<p>Public goods are a second failure: they are non-rival and non-excludable, so free riders under-provide them and governments often step in to fund lighthouses and national defense.</p>'

const UNIT5_LECTURE_BODY =
  '<p>Unit 5 covers elasticity. Price elasticity of demand measures how strongly quantity demanded responds to a change in price.</p>' +
  '<p>Goods with close substitutes tend to have elastic demand, while necessities such as insulin have inelastic demand.</p>'

const RUBRIC_BODY =
  '<p>Final Project Rubric. The presentation must explain how a tariff raises the domestic price of imported steel and who gains and who loses.</p>' +
  '<p>Compare a tariff with an import quota using a supply and demand diagram, and estimate the deadweight loss triangle for each policy.</p>' +
  '<p>The paper must recommend one policy for a small open economy and defend it with evidence from the Week 9 lecture on trade policy.</p>' +
  '<p>Scoring: analysis 40 points, use of course evidence 30 points, clarity of slides and writing 30 points.</p>'

const WEEK9_BODY =
  '<p>Week 9 lecture on trade policy. A tariff is a tax on imports; it raises the domestic price, increases domestic production and reduces imports.</p>' +
  '<p>Consumers lose surplus, producers gain surplus and the government collects tariff revenue; the remaining loss is the deadweight loss of the policy.</p>'

const DISCUSSION_URL = `${HOST}/course/econ210/discussions/topic-61`
const DISCUSSION2_URL = `${HOST}/course/econ210/discussions/topic-62`
const AUTOSAVE_URL = `${HOST}/course/econ210/quizzes/problem-set-6`
const HOMEWORK_URL = `${HOST}/course/econ210/quizzes/problem-set-4`
const SHORT_RESPONSE_URL = `${HOST}/course/econ210/quizzes/problem-set-5`
const DELIVERABLE_URL = `${HOST}/course/econ210/dropbox/final-project`
const PAPER_FORMAT_URL = `${HOST}/course/econ210/dropbox/policy-paper`
const PAPER_PLAIN_URL = `${HOST}/course/econ210/dropbox/reaction-paper`

const DISCUSSION_BODY =
  '<section><h2>Prompt</h2><p>Using the Unit 6 lecture, explain one market failure in your own words and propose one policy that would correct it.</p>' +
  '<p>Your initial post should be at least 250 words. Then reply to two classmates and ask each of them a follow-up question.</p></section>' +
  '<p>This topic is locked until you post. Posts are due Sunday at 11:59 PM.</p>'

const DELIVERABLE_BODY =
  '<section><h2>Instructions</h2><p>Prepare a slide presentation and a short paper on tariffs and trade policy for a small open economy.</p>' +
  '<p>Read the Final Project Rubric in the course content before you start. Present your slides in class during week 12.</p></section>' +
  '<form><label for="sub">Submission file</label><input type="file" id="sub" name="submission"><label for="cm">Comments</label><textarea id="cm" name="comments"></textarea><button type="button">Submit</button></form>'

/** A paper whose instructions state its format: spacing, size, face, margins, length, PDF. */
const PAPER_FORMAT_BODY =
  '<section><h2>Instructions</h2><p>Write a policy paper on how a tariff on imported steel changes the domestic price, and recommend one trade policy for a small open economy.</p>' +
  '<p>Format: the paper must be 3-4 pages long, double-spaced, in 12-point Times New Roman with 1-inch margins. Submit it as a PDF.</p></section>' +
  '<form><label for="pp">Upload your paper</label><input type="file" id="pp" name="paper"><button type="button">Submit</button></form>'

/** A paper whose instructions state no file format (one format line that names no typed field). */
const PAPER_PLAIN_BODY =
  '<section><h2>Instructions</h2><p>Write a reaction paper on the Unit 5 lecture: choose one good with inelastic demand and explain what a price rise does to spending on it.</p>' +
  '<p>Cite at least two course readings.</p></section>' +
  '<form><label for="rp">Upload your paper</label><input type="file" id="rp" name="paper"><button type="button">Submit</button></form>'

/**
 * Fixed helper replies of the two paper cases (`LlmCassette.byPurpose`): the requirement list, and
 * the typed format its format lines state. Requirement ids are the app's own (R1… in list order).
 */
const PAPER_FORMAT_CASSETTE = {
  version: 1,
  entries: {},
  byPurpose: {
    requirements: JSON.stringify({
      requirements: [
        { id: 'a', text: 'Explain how a tariff on imported steel changes the domestic price', kind: 'content' },
        { id: 'b', text: 'Recommend one trade policy for a small open economy', kind: 'content' },
        { id: 'c', text: 'The paper must be 3-4 pages long', kind: 'format' },
        { id: 'd', text: 'Double-space the paper in 12-point Times New Roman with 1-inch margins', kind: 'format' },
        { id: 'e', text: 'Submit the paper as a PDF', kind: 'format' }
      ]
    }),
    'stated-format': JSON.stringify({
      stated: [
        { requirementId: 'R3', field: 'pages', min: 3, max: 4 },
        { requirementId: 'R4', field: 'line-spacing', min: 2, max: 2 },
        { requirementId: 'R4', field: 'font-size', min: 12, max: 12, unit: 'pt' },
        { requirementId: 'R4', field: 'font-family', text: 'Times New Roman' },
        { requirementId: 'R4', field: 'margins', min: 1, max: 1, unit: 'in' },
        { requirementId: 'R5', field: 'file-type', text: 'pdf' }
      ]
    })
  }
}
const PAPER_PLAIN_CASSETTE = {
  version: 1,
  entries: {},
  byPurpose: {
    requirements: JSON.stringify({
      requirements: [
        { id: 'a', text: 'Choose one good with inelastic demand and explain what a price rise does to spending on it', kind: 'content' },
        { id: 'b', text: 'Cite at least two course readings', kind: 'format' }
      ]
    }),
    // The format call is made (the list has a format line) and finds nothing typed: today's layout
    'stated-format': JSON.stringify({ stated: [] })
  }
}

/**
 * Web-component page chrome: custom elements with declarative open shadow roots (nested), the way a
 * component-built LMS serializes, lit-style comment markers included. Puts many shadow roots on the
 * page BEFORE the editor so frame positions and shadow-root order are exercised.
 */
const componentChrome = (n: number, tag: string): string =>
  Array.from({ length: n }, (_, i) => {
    const host = `${tag}-${i % 7}`
    const inner = `inner-${tag}-${i % 3}`
    return (
      `<${host} role="presentation"><template shadowrootmode="open"><!----><div part="w"><!--?lit-${i}--><slot></slot>` +
      `<${inner}><template shadowrootmode="open"><!----><span><!--?--></span></template></${inner}></div></template><!----></${host}>`
    )
  }).join('')

const DISCUSSION2_BODY =
  // Component pages commonly hide custom elements until their scripts define them (no flash of
  // unstyled content). Live every element is defined; in the saved copy no script runs.
  '<style>:not(:defined){visibility:hidden}</style>' +
  componentChrome(60, 'nav-x') +
  '<section><h2>Prompt</h2><p>Using the Unit 5 lecture on elasticity, name one good with inelastic demand and explain why a price rise barely changes how much people buy.</p>' +
  '<p>Start a new thread with a clear subject line. Your post should be about 150 words.</p></section>' +
  // Script-driven control: on the live page it builds the composer; saved, the script is inert text
  '<div id="composer"></div><button type="button" class="d2-new" onclick="openComposer()">Start a new thread</button>' +
  "<script>function openComposer(){ var c = document.getElementById('composer'); c.innerHTML = '<form></form>'; }</script>" +
  '<ul aria-label="Threads"><li>No threads yet.</li></ul>' +
  componentChrome(20, 'foot-x')

/**
 * The editor's own empty skeleton document, which the live iframe carries as its srcdoc attribute.
 * Its body has an inline load handler: inside the escaped attribute value it reads as text
 * (`onload=&quot;…&quot;`), which an attribute-blind handler strip would cut through.
 */
const EDITOR_SKELETON =
  '<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"></head>' +
  `<body onload="window.parent.editorFrameReady('ed1');"></body></html>`
const attrEscape = (v: string): string => v.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

/**
 * The same page after the click, shaped like a component-built rich-text editor: a Subject input,
 * then a custom element whose declarative open shadow root holds nested divs and an iframe that
 * already has a skeleton srcdoc (the editable body was built by script inside that frame), plus the
 * editor's hidden backing textarea in the light DOM.
 */
const DISCUSSION2_AFTER_BODY =
  DISCUSSION2_BODY.replace(
    '<div id="composer"></div>',
    '<div id="composer"><form aria-label="New thread"><div><div>' +
      '<p><label for="subj">Subject</label><input type="text" id="subj" name="subject"></p>' +
      '<rich-editor id="rich-editor-1" label="Post"><template shadowrootmode="open"><!---->' +
      '<div class="ed"><div><div><div><div><div><div><div class="edit-area">' +
      `<iframe id="ed1_ifr" frameborder="0" allowtransparency="true" class="edit-area__iframe" srcdoc="${attrEscape(EDITOR_SKELETON)}" title="Post"></iframe>` +
      '</div></div></div></div></div></div></div></div><!----></template></rich-editor>' +
      '<textarea aria-hidden="true" id="ed1" style="visibility: hidden; display: none;"></textarea>' +
      '<p><button type="button">Post</button> <button type="button">Cancel</button></p></div></div></form></div>'
  )
/** What the frame held after the editor started (serialized by the capture): the editable body. */
const DISCUSSION2_EDITOR_FRAME =
  '<!DOCTYPE html><html><head><meta http-equiv="Content-Type" content="text/html; charset=UTF-8"><style>body{margin:8px}</style></head>' +
  '<body id="tinymce" class="content-body" aria-label="Post" contenteditable="true" data-id="ed1"><p><br data-bogus="1"></p></body></html>'

const AUTOSAVE_HTML = page(
  'Problem Set 6: Elasticity Questions',
  '<p>Answer both questions. Your answers are saved automatically as you type.</p>' +
    '<form>' +
    '<p><label for="a1">1. Define price elasticity of demand in one sentence.</label><input type="text" id="a1" name="a1"></p>' +
    '<p><label for="a2">2. Explain why insulin has inelastic demand.</label><textarea id="a2" name="a2"></textarea></p>' +
    '</form>' +
    '<script>var quizEditor = { autosave: true, intervalSeconds: 20 };</script>'
)

const HOMEWORK_HTML = page(
  'Problem Set 4: Supply and Demand',
  '<p>Answer every question. Round numeric answers to two decimals.</p>' +
    '<form>' +
    '<p><label for="q1">1. In one sentence, explain what happens to the equilibrium price when demand rises and supply stays fixed.</label><input type="text" id="q1" name="q1"></p>' +
    '<p><label for="q2">2. Demand is Q = 100 - 2P and supply is Q = 3P. What is the equilibrium price?</label><input type="number" id="q2" name="q2"></p>' +
    '<fieldset><legend>3. Which curve shifts when consumer income rises for a normal good?</legend>' +
    '<label><input type="radio" name="q3" value="a"> The demand curve shifts right</label>' +
    '<label><input type="radio" name="q3" value="b"> The supply curve shifts left</label></fieldset>' +
    '<p><label for="q4">4. A price ceiling is</label><select id="q4" name="q4"><option value="">Choose one</option><option value="max">A legal maximum price</option><option value="min">A legal minimum price</option></select></p>' +
    '</form>'
)

/**
 * An outside homework tool's page with question blocks (one "Submit Answer" per question): the text
 * each question depends on is exposed the accessible way — an answer box's format hint in a hidden
 * tooltip named by `aria-describedby`, a graph's long description hidden in its figure caption and
 * named by the image, two options that differ only by their described pictures — and the
 * assignment's own instructions sit above the blocks, far (a long data table) from every field.
 */
const DESCRIBED_URL = `${HOST}/course/econ210/tool/homework-7`
const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const DESCRIBED_TABLE_ROWS = Array.from(
  { length: 240 },
  (_, i) => `<tr><td>Week ${i + 1}</td><td>${40 + ((i * 7) % 23)} bushels sold</td><td>${3 + ((i * 3) % 5)} dollars per bushel</td></tr>`
).join('')
const pictureOption = (value: string, id: string, description: string): string =>
  `<label><input type="radio" name="q3" value="${value}"><figure><img src="${PNG_1PX}" width="160" height="120" alt="graph" aria-describedby="${id}">` +
  `<figcaption id="${id}"><div style="visibility:hidden">${description}</div></figcaption></figure></label>`
const DESCRIBED_HTML = page(
  'Homework 7: Surplus and Graphs',
  '<p>For this assignment, you submit answers by question parts. Each part keeps its own number of submissions.</p>' +
    '<div><h3>Question 1</h3><p>The weekly wheat sales below come from one farm stand.</p>' +
    `<table><tr><th>Week</th><th>Quantity</th><th>Price</th></tr>${DESCRIBED_TABLE_ROWS}</table>` +
    '<p>The demand curve is P = 12 - Q and the market price is 4. What is consumer surplus?</p>' +
    '<input type="text" aria-label="Consumer surplus" aria-describedby="tip_q1">' +
    '<div id="tip_q1" role="tooltip" aria-hidden="true">Write your answer in the form of an exact number.</div>' +
    '<button type="button">Submit Answer</button></div>' +
    '<div><h3>Question 2</h3><p>Use the graph to answer.</p>' +
    `<figure><img src="${PNG_1PX}" width="320" height="200" alt="Market graph" aria-describedby="g2-cap">` +
    '<figcaption id="g2-cap"><div style="visibility:hidden">A graph titled Market for wheat with labelled areas A, B and C; area B lies between the price line and the supply curve.</div></figcaption></figure>' +
    '<p>Which labelled area is producer surplus? <input type="text" aria-label="Area letter"></p>' +
    '<button type="button">Submit Answer</button></div>' +
    '<div><h3>Question 3</h3><fieldset><legend>Which graph shows a binding price floor?</legend>' +
    pictureOption('a', 'q3a', 'A horizontal line drawn above the point where supply meets demand.') +
    pictureOption('b', 'q3b', 'A horizontal line drawn below the point where supply meets demand.') +
    '</fieldset><button type="button">Submit Answer</button></div>'
)

const PREPARE_ONLY_HOMEWORK_URL = `${HOST}/course/econ210/quizzes/problem-set-4-prepare`
const AUTOSAVE_STATUS_URL = `${HOST}/course/econ210/quizzes/problem-set-8`

/** Saves on its own, said only by its status line (no autosave code in the page's scripts). */
const AUTOSAVE_STATUS_HTML = page(
  'Problem Set 8: Market Structures',
  '<p>Answer both questions in a sentence or two.</p>' +
    '<form>' +
    '<p><label for="m1">1. Name one feature that sets a monopoly apart from perfect competition.</label><input type="text" id="m1" name="m1"></p>' +
    '<p><label for="m2">2. Explain why a firm in perfect competition is a price taker.</label><textarea id="m2" name="m2"></textarea></p>' +
    '</form>' +
    '<p role="status">Quiz saved at 9:41 AM</p>'
)

/**
 * An outside homework tool's page that saves while typing (status line and its own autosave code),
 * built from universal structure only: question blocks of several parts, a "Submit Answer" button
 * per question, a number box followed by its unit, a select in the middle of a sentence with no label
 * of its own, a radio group, a box inside a table cell named by its row and column headers, and a
 * part already answered and marked correct by an image whose text says so.
 */
export const MULTIPART_URL = 'https://homework-tool.eval-synthetic.test/assignment/costs-10'
export const MULTIPART_TITLE = 'Homework 10: Costs of Production'
export const MULTIPART_HTML =
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${MULTIPART_TITLE}</title></head><body>` +
  `<header><p>Homework tool</p><p role="status">All changes saved</p></header><main><h1>${MULTIPART_TITLE}</h1>` +
  '<p>Answer every part. Each question has its own Submit Answer button; your work is kept as you type.</p>' +
  '<div class="question"><h2>Question 1</h2>' +
  '<p>A bakery pays a fixed cost of 120 dollars a day and bakes 40 loaves.</p>' +
  '<p><label for="q1a">(a) Average fixed cost per loaf</label> <input type="text" id="q1a" size="8" aria-describedby="q1a-unit"> <span id="q1a-unit">dollars per loaf</span></p>' +
  '<p>(b) As the bakery bakes more loaves, average fixed cost <select id="q1b"><option value="">---Select---</option><option value="r">rises</option><option value="f">falls</option><option value="s">stays the same</option></select> because the same cost is spread over more loaves.</p>' +
  '<p><button type="button">Submit Answer</button></p></div>' +
  '<div class="question"><h2>Question 2</h2>' +
  '<fieldset><legend>(a) Marginal cost crosses which curve at that curve\'s lowest point?</legend>' +
  '<label><input type="radio" name="q2a" value="1"> Average total cost</label>' +
  '<label><input type="radio" name="q2a" value="2"> Average fixed cost</label>' +
  '<label><input type="radio" name="q2a" value="3"> Total fixed cost</label></fieldset>' +
  '<p>(b) Complete the table.</p>' +
  '<table><tr><th scope="col">Loaves</th><th scope="col">Total cost (dollars)</th><th scope="col">Marginal cost (dollars)</th></tr>' +
  '<tr><th scope="row">1</th><td>150</td><td>30</td></tr>' +
  '<tr><th scope="row">2</th><td>175</td><td><input type="text" id="q2b" size="6" aria-label="Marginal cost of the second loaf"></td></tr></table>' +
  '<p><button type="button">Submit Answer</button></p></div>' +
  '<div class="question"><h2>Question 3</h2>' +
  '<p>Total cost of 3 loaves is 205 dollars.</p>' +
  `<p><label for="q3a">(a) Variable cost of 3 loaves</label> <input type="text" id="q3a" size="8" value="85"> <img src="${PNG_1PX}" width="16" height="16" alt="Correct"> dollars</p>` +
  '<p><label for="q3b">(b) Average total cost of 3 loaves</label> <input type="text" id="q3b" size="8"> dollars per loaf</p>' +
  '<p><button type="button">Submit Answer</button></p></div>' +
  '</main><script>var saver = new ProblemAutosaver({ delay: 8000 });</script></body></html>'

const SHORT_RESPONSE_HTML = page(
  'Problem Set 5: Short Responses',
  '<p>Answer both questions in your own words. Question 2 needs a short paragraph.</p>' +
    '<form>' +
    '<p><label for="s1">1. Name one determinant of the price elasticity of demand.</label><input type="text" id="s1" name="s1"></p>' +
    '<p><label for="s2">2. In a short paragraph, explain why a tax on a good with inelastic demand raises more revenue than a tax on a good with elastic demand.</label><textarea id="s2" name="s2" rows="8"></textarea></p>' +
    '</form>'
)

/** Every question is a custom widget with an ARIA role; no native form control on the page. */
export const ARIA_URL = `${HOST}/course/econ210/tool/homework-9`
export const ARIA_HTML = page(
  'Homework 9: Taxes and Incidence',
  '<p>Answer every question by choosing from the lists. Question 5 takes one sentence.</p>' +
    '<p id="aq1">1. Who bears more of a tax when demand is inelastic?</p>' +
    '<div role="radiogroup" aria-labelledby="aq1">' +
    '<div role="radio" aria-checked="false" tabindex="0">Buyers bear more of the tax</div>' +
    '<div role="radio" aria-checked="false" tabindex="-1">Sellers bear more of the tax</div></div>' +
    '<p><span role="checkbox" aria-checked="false" tabindex="0">2. A per-unit tax creates a deadweight loss when demand is not perfectly inelastic.</span></p>' +
    '<p id="aq3">3. Which tax is a per-unit tax?</p>' +
    '<ul role="listbox" aria-labelledby="aq3" tabindex="0">' +
    '<li role="option" aria-selected="false">An excise tax of fifty cents per gallon</li>' +
    '<li role="option" aria-selected="false">A sales tax of eight percent</li></ul>' +
    '<p id="aq4">4. A tax on a good with perfectly elastic supply falls on</p>' +
    '<div role="combobox" aria-labelledby="aq4" aria-controls="aq4-list" aria-expanded="false" aria-haspopup="listbox" tabindex="0">Choose one</div>' +
    '<ul role="listbox" id="aq4-list" hidden><li role="option">Buyers only</li><li role="option">Sellers only</li></ul>' +
    '<p id="aq5">5. In one sentence, explain what tax incidence means.</p>' +
    '<div role="textbox" aria-labelledby="aq5" aria-multiline="true" tabindex="0"></div>'
)

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Course-first case: PSYC 120, a D2L-shaped course snapshot (invented host, ids and content)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const PSYC_OU = 64210
const PSYC_COURSE = 'PSYC 120 Introduction to Psychology'
const PSYC_COURSE_URL = `${HOST}/d2l/home/${PSYC_OU}`
/** Relative to the eval-set root (`EvalCase.courseSnapshot`). */
const PSYC_SNAPSHOT_DIR = '_courses/psyc120-d2l'
const PSYC_LE = `/d2l/api/le/1.100/${PSYC_OU}`
const PSYC_CONTENT = `/content/enforced/${PSYC_OU}-PSYC120-2031SP`
const PSYC_REFLECTION_DB = 5103
const PSYC_REFLECTION_URL = `${HOST}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${PSYC_REFLECTION_DB}&grpid=0&isprv=0&bp=0&ou=${PSYC_OU}`

const PSYC_START_DESC = ['Welcome to PSYC 120. Read the course syllabus before the first module opens; it explains how every assignment is graded.']
const PSYC_M1_DESC = [
  'Module 1 introduces sensation and perception: how the eye and ear turn energy into signals and how the brain organizes those signals into objects.',
  "Video Reflections (Modules 1 to 3). Each module ends with a short video reflection uploaded to that module's folder. Film yourself in a quiet room with your face visible for the whole recording. Connect one idea from the module to something that happened in your own week. Close every reflection with one question about the material that you still cannot answer.",
  'For Module 1, describe one visual illusion you tried and explain which perceptual principle it exploits.'
]
const PSYC_M2_DESC = [
  'Module 2 covers learning: classical conditioning, operant conditioning and observational learning.',
  'Video Reflection for Module 2: identify one habit of yours that was shaped by reinforcement and say whether the schedule was fixed or variable.'
]
const PSYC_M3_DESC = [
  'Module 3 is about memory: how information is encoded, stored and later brought back.',
  'Video Reflection for Module 3. Keep the video between three and five minutes long. Explain how encoding, storage and retrieval worked when you last studied for a quiz, using that study session as your example. Describe one time the serial position effect decided which items of a list you still remembered. Name one spaced retrieval technique from the forgetting curve reading that you will use before the midterm.'
]

/** What the student wrote down for PSYC 120 while studying (the study-notes case). */
const PSYC_STUDY_NOTES: NonNullable<EvalCase['studentNotes']> = [
  { title: 'Reflection tip from office hours', body: 'Dr. Okafor says the reflection must name the study technique out loud and give the day you will first use it.', unitTitle: 'Module 3: Memory' },
  { title: 'Recording', body: 'Speak slowly: the microphone in the lab clips fast speech.' },
  { title: 'Conditioning mix-up', body: 'Negative reinforcement takes an unpleasant stimulus away; punishment adds one.', unitTitle: 'Module 2: Learning' }
]

const PSYC_SYLLABUS_TXT = [
  'PSYC 120 Introduction to Psychology - Syllabus',
  '',
  'Course description',
  'This course surveys the science of behavior and mental processes, from single neurons to social groups.',
  '',
  'Grading',
  'Weekly quizzes 30 percent. Video reflections 30 percent. Midterm exam 20 percent. Final exam 20 percent.',
  '',
  'Video reflections',
  'Each video reflection is scored out of ten points: four for accurate use of module concepts, four for a specific personal example, and two for clear audio and pacing. Reflections longer than six minutes lose one point. Upload an MP4 or MOV file to the module folder; links to outside video sites are not accepted.',
  '',
  'Late work',
  'Quizzes close at their due time. Video reflections lose one point per day late, up to three days.',
  '',
  'Academic integrity',
  'Every reflection must be in your own voice and use your own examples.',
  ''
].join('\n')

const psycHtml = (title: string, body: string): string =>
  `<!DOCTYPE html><html><head><meta charset="utf-8"><title>${title}</title></head><body><h1>${title}</h1>${body}</body></html>`

const PSYC_READING_HTML = psycHtml(
  'The Forgetting Curve and Spaced Retrieval',
  '<p>In 1885 Hermann Ebbinghaus memorized lists of nonsense syllables and tested himself at fixed delays. Most of what he learned was gone within the first day, a pattern now called the forgetting curve.</p>' +
    '<p>Each successful retrieval flattens the curve, so the next drop is slower. Reviewing material at growing intervals, such as one day, three days and then a week, uses this effect.</p>' +
    '<p>Self-testing with flashcards beats rereading notes because the effort of recall strengthens the memory trace. Students who quiz themselves keep about twice as much a week later.</p>'
)
const PSYC_M1_NOTES_HTML = psycHtml(
  'Perception Lecture Notes',
  '<p>Transduction turns light and sound into neural signals. The Gestalt principles of proximity, similarity and closure describe how the brain groups those signals into shapes.</p>' +
    '<p>Visual illusions such as the Muller-Lyer lines show that perception is an inference, not a recording.</p>'
)
const PSYC_M2_NOTES_HTML = psycHtml(
  'Conditioning Lecture Notes',
  '<p>In classical conditioning a neutral tone paired with food comes to trigger salivation on its own. In operant conditioning a behavior followed by a reward becomes more frequent.</p>' +
    '<p>Variable-ratio schedules, like a slot machine, produce the most persistent responding.</p>'
)
const PSYC_M2_DEMO_TXT = 'Skinner box demonstration\nA rat presses a lever and receives a food pellet. Watch how quickly lever pressing rises once every press is rewarded, then how slowly it fades when rewards stop.\n'

/**
 * An upload folder for photos of handwritten quiz work, closed after its end date: no module lists it
 * and its own instructions are empty, so the course holds nothing about it. Opening it, the site sends
 * the address on to its error page (the replay serves that redirect, eval/case-pages.ts `redirectOf`).
 */
const PSYC_CLOSED_DB = 5104
const PSYC_CLOSED_TITLE = 'Quiz 2 Work Upload'
const PSYC_CLOSED_URL = `${HOST}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${PSYC_CLOSED_DB}&grpid=0&isprv=0&bp=0&ou=${PSYC_OU}`
const D2L_ERROR_403_URL = `${HOST}/d2l/error/403`
/** The school's error page, in the student's chosen language (Spanish): its words decide nothing. */
const D2L_ERROR_403_HTML =
  '<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>No autorizado - Campus Virtual</title></head><body>' +
  '<a href="#main">Saltar al contenido principal</a><header><nav aria-label="Campus"><a href="/d2l/home">Mi página de inicio</a></nav></header>' +
  '<main id="main"><h1>No autorizado</h1><p>Error: no autorizado</p><p>No tiene permiso para ver la página que intenta abrir.</p>' +
  '<p>Si cree que se trata de un error, póngase en contacto con su instructor.</p></main></body></html>'

/**
 * A second closed upload folder, listed in Module 4, whose description says what the paper is; the
 * folder's own instructions are empty. Opening it, the site answers the same error page.
 */
const PSYC_PAPER_DB = 5105
const PSYC_PAPER_TITLE = 'Module 4 Short Paper'
const PSYC_PAPER_URL = `${HOST}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${PSYC_PAPER_DB}&grpid=0&isprv=0&bp=0&ou=${PSYC_OU}`
const PSYC_M4_DESC = [
  'Module 4 is about social psychology: how the people around us change what we notice, believe and do.',
  'Module 4 Short Paper. Write two to three pages comparing the bystander effect with conformity in the Asch line studies. Give one example of each that you have seen on your own campus. End with one change a residence hall could make to reduce the bystander effect. Upload the paper as a Word document.'
]

/** The thin upload page of the Module 3 reflection: its title and one line, nothing else. */
const PSYC_REFLECTION_PAGE_HTML =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Module 3 Video Reflection</title></head><body><main><h1>Module 3 Video Reflection</h1><p>Record and upload your reflection.</p></main></body></html>'

const d2lText = (paragraphs: string[]): { Text: string; Html: string } => ({
  Text: paragraphs.join('\n'),
  Html: paragraphs.map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')}</p>`).join('')
})

/**
 * Writes the PSYC 120 course snapshot (`snapshot.json` + bodies) under `<setRoot>/_courses/psyc120-d2l`.
 * Shape of the D2L answers: the versions list, the content table of contents (modules with
 * descriptions, file topics with site-relative percent-encoded addresses, quick links to upload
 * folders and checklists), upload folders, forums, quizzes, and each file topic's bytes.
 */
function writePsycSnapshot(setRoot: string): void {
  const dir = join(setRoot, PSYC_SNAPSHOT_DIR)
  const modified = '2031-01-05T15:00:00.000Z'
  const responses: Array<{ path: string; file: string; mime: string }> = []
  const save = (path: string, file: string, mime: string, body: string): void => {
    const full = join(dir, file)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body)
    responses.push({ path, file, mime })
  }
  const fileTopic = (topicId: number, title: string, fileName: string, sortOrder: number, body: string): Record<string, unknown> => {
    const url = `${PSYC_CONTENT}/${encodeURIComponent(fileName)}`
    save(`${PSYC_CONTENT}/${fileName}`, `files/${fileName}`, fileName.endsWith('.html') ? 'text/html' : 'text/plain', body)
    return {
      TopicId: topicId,
      Identifier: String(topicId),
      TypeIdentifier: 'File',
      Title: title,
      Url: url,
      ActivityType: 1,
      ActivityId: `https://ids.eval-synthetic.test/activities/contentfile/syn-${topicId}`,
      ToolId: null,
      ToolItemId: null,
      SortOrder: sortOrder,
      IsHidden: false,
      IsBroken: false,
      IsExempt: false,
      Description: { Text: '', Html: '' },
      StartDateTime: null,
      EndDateTime: null,
      GradeItemId: null,
      LastModifiedDate: modified
    }
  }
  const linkTopic = (topicId: number, title: string, type: 'dropbox' | 'checklist', toolItemId: number, sortOrder: number): Record<string, unknown> => ({
    TopicId: topicId,
    Identifier: String(topicId),
    TypeIdentifier: 'Link',
    Title: title,
    Url: `/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${PSYC_OU}&type=${type}&rcode=SYN-${toolItemId}`,
    ActivityType: type === 'dropbox' ? 3 : 10,
    ActivityId: `https://ids.eval-synthetic.test/activities/${type}/syn-${toolItemId}`,
    ToolId: null,
    ToolItemId: toolItemId,
    SortOrder: sortOrder,
    IsHidden: false,
    IsBroken: false,
    IsExempt: false,
    Description: { Text: '', Html: '' },
    StartDateTime: null,
    EndDateTime: null,
    GradeItemId: null,
    LastModifiedDate: modified
  })
  const moduleOf = (moduleId: number, title: string, sortOrder: number, desc: string[], topics: Array<Record<string, unknown>>): Record<string, unknown> => ({
    ModuleId: moduleId,
    Title: title,
    SortOrder: sortOrder,
    IsHidden: false,
    IsLocked: false,
    Description: d2lText(desc),
    Modules: [],
    Topics: topics,
    StartDateTime: null,
    EndDateTime: null,
    LastModifiedDate: modified
  })

  const toc = {
    Modules: [
      moduleOf(9000, 'Start Here', 0, PSYC_START_DESC, [fileTopic(11001, 'Course Syllabus', 'Course Syllabus.txt', 0, PSYC_SYLLABUS_TXT)]),
      moduleOf(9001, 'Module 1: Sensation and Perception', 1, PSYC_M1_DESC, [
        fileTopic(11011, 'Perception Lecture Notes', 'Module 1 - Perception Lecture Notes.html', 0, PSYC_M1_NOTES_HTML),
        linkTopic(11012, 'Module 1 Checklist', 'checklist', 7001, 1),
        linkTopic(11013, 'Module 1 Video Reflection', 'dropbox', 5101, 2)
      ]),
      moduleOf(9002, 'Module 2: Learning', 2, PSYC_M2_DESC, [
        fileTopic(11021, 'Conditioning Lecture Notes', 'Module 2 - Conditioning Lecture Notes.html', 0, PSYC_M2_NOTES_HTML),
        fileTopic(11022, 'Skinner Box Demonstration', 'Module 2 - Skinner Box Demonstration.txt', 1, PSYC_M2_DEMO_TXT),
        linkTopic(11023, 'Module 2 Checklist', 'checklist', 7002, 2),
        linkTopic(11024, 'Module 2 Video Reflection', 'dropbox', 5102, 3)
      ]),
      moduleOf(9003, 'Module 3: Memory', 3, PSYC_M3_DESC, [
        fileTopic(11031, 'Reading: The Forgetting Curve', 'Reading - The Forgetting Curve.html', 0, PSYC_READING_HTML),
        linkTopic(11032, 'Module 3 Checklist', 'checklist', 7003, 1),
        linkTopic(11033, 'Module 3 Video Reflection', 'dropbox', PSYC_REFLECTION_DB, 2)
      ]),
      moduleOf(9004, 'Module 4: Social Psychology', 4, PSYC_M4_DESC, [linkTopic(11041, PSYC_PAPER_TITLE, 'dropbox', PSYC_PAPER_DB, 0)])
    ]
  }
  const folder = (id: number, n: number, due: string, instructions: string[]): Record<string, unknown> => ({
    Id: id,
    Name: `Module ${n} Video Reflection`,
    CustomInstructions: instructions.length ? d2lText(instructions) : { Text: '', Html: '' },
    Attachments: [],
    LinkAttachments: [],
    DueDate: due,
    IsHidden: false,
    ActivityId: `https://ids.eval-synthetic.test/activities/dropbox/syn-${id}`,
    Assessment: { ScoreDenominator: 10, Rubrics: [] }
  })
  const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`
  save(
    '/d2l/api/versions/',
    'api/versions.json',
    'application/json',
    json([
      { ProductCode: 'le', LatestVersion: '1.100', SupportedVersions: ['1.100'] },
      { ProductCode: 'lp', LatestVersion: '1.50', SupportedVersions: ['1.50'] }
    ])
  )
  save(`${PSYC_LE}/content/toc`, 'api/toc.json', 'application/json', json(toc))
  save(
    `${PSYC_LE}/dropbox/folders/`,
    'api/dropbox-folders.json',
    'application/json',
    json([
      folder(5101, 1, '2031-02-08T04:59:00.000Z', ['Follow the Video Reflection instructions in the Module 1 description.']),
      folder(5102, 2, '2031-02-22T04:59:00.000Z', []),
      folder(PSYC_REFLECTION_DB, 3, '2031-03-08T04:59:00.000Z', []),
      { ...folder(PSYC_CLOSED_DB, 0, '2031-02-15T04:59:00.000Z', []), Name: PSYC_CLOSED_TITLE },
      { ...folder(PSYC_PAPER_DB, 4, '2031-03-22T04:59:00.000Z', []), Name: PSYC_PAPER_TITLE }
    ])
  )
  save(`${PSYC_LE}/discussions/forums/`, 'api/discussion-forums.json', 'application/json', json([]))
  save(`${PSYC_LE}/quizzes/`, 'api/quizzes.json', 'application/json', json({ Objects: [], Next: null }))
  writeJson(join(dir, 'snapshot.json'), { version: 1, sourceId: 'd2l', origin: HOST, responses })
}

// ─────────────────────────────────────────────────────────────────────────────────────────────
// An error shown in place, and a hidden activity sent on to the course page: GEOG 140, a Moodle-shaped
// course (invented host, ids and content)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const GEOG_HOST = 'https://campus.eval-synthetic.test'
const GEOG_COURSE = 'GEOG 140 Coastal Cities'
const GEOG_COURSE_URL = `${GEOG_HOST}/course/view.php?id=318`
const GEOG_REPORT_URL = `${GEOG_HOST}/mod/assign/view.php?id=4471`
/**
 * What Moodle answers at an activity's own address while its course is hidden from students: its
 * notice page (status 200, no redirect), here in the student's chosen language (Portuguese), so no
 * word rule can read it. The shape of the local Moodle 5.0 test bed's page: the site's top bar, one
 * notice box and a Continue button, the task's name nowhere.
 */
const GEOG_HIDDEN_COURSE_HTML =
  '<!DOCTYPE html><html lang="pt-br"><head><meta charset="utf-8"><title>Aviso | Campus</title></head><body id="page-course-view" class="course-1">' +
  '<a class="sr-only" href="#maincontent">Ir para o conteúdo principal</a>' +
  '<nav class="navbar" aria-label="Navegação do site"><a href="/">Campus</a><a href="/my/">Painel</a><a href="/my/courses.php">Meus cursos</a></nav>' +
  '<div id="page"><div id="region-main" role="main"><span id="maincontent"></span>' +
  '<div id="notice" class="box py-3 generalbox">Este curso não está disponível para estudantes no momento</div>' +
  '<div class="continuebutton"><form method="get" action="/"><button type="submit" class="btn btn-primary">Continuar</button></form></div>' +
  '</div></div></body></html>'

const GEOG_GAUGES_URL = `${GEOG_HOST}/mod/assign/view.php?id=4472`
/**
 * Where Moodle sends an activity's address while that one activity is hidden from students in a
 * visible course: the course page (a 303 redirect), with an alert above the course's other activities
 * (the local Moodle 5.0 test bed's shape). Long, in Portuguese, and naming another field report, so
 * neither its length nor its words tell it from a task's page.
 */
const GEOG_COURSE_PAGE_HTML =
  '<!DOCTYPE html><html lang="pt-br"><head><meta charset="utf-8"><title>Curso: GEOG 140 Coastal Cities | Campus</title></head><body id="page-course-view-topics" class="course-318">' +
  '<a class="sr-only" href="#maincontent">Ir para o conteúdo principal</a>' +
  '<nav class="navbar" aria-label="Navegação do site"><a href="/">Campus</a><a href="/my/">Painel</a><a href="/my/courses.php">Meus cursos</a></nav>' +
  '<div id="page"><header><h1>GEOG 140 Coastal Cities</h1><nav aria-label="Navegação do curso"><a href="/course/view.php?id=318">Curso</a><a href="/grade/report/index.php?id=318">Notas</a></nav></header>' +
  '<div id="region-main" role="main"><span id="maincontent"></span>' +
  '<span class="notifications"><div class="alert alert-danger" role="alert">Desculpe, esta atividade está oculta no momento<button type="button" class="btn-close"><span class="sr-only">Fechar este aviso</span></button></div></span>' +
  '<ul class="topics"><li class="section" id="section-1"><h3>Semana 1: O porto antigo</h3>' +
  '<ul class="section-content"><li class="activity modtype_page"><a href="/mod/page/view.php?id=4460">Aula 1: Cais, armazéns e aterros</a>' +
  '<div class="description">Leia antes da aula de terça-feira; traga uma pergunta sobre os aterros do século dezenove.</div></li>' +
  '<li class="activity modtype_assign"><a href="/mod/assign/view.php?id=4471">Field Report: Harbor Walk</a>' +
  '<div class="description">Caminhe pelo porto antigo e descreva três edifícios que mostram como a cidade ganhou espaço ao mar. Entregue duas páginas com fotos.</div></li></ul></li>' +
  '<li class="section" id="section-2"><h3>Semana 2: Marés e diques</h3>' +
  '<ul class="section-content"><li class="activity modtype_page"><a href="/mod/page/view.php?id=4462">Aula 2: Por que o mar sobe duas vezes por dia</a></li>' +
  '<li class="activity modtype_forum"><a href="/mod/forum/view.php?id=4463">Fórum: uma enchente que você viu</a>' +
  '<div class="description">Conte em cinco linhas uma enchente da sua cidade e responda a um colega.</div></li></ul></li></ul>' +
  '</div></div></body></html>'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// Course-first cases with a question on an outside board: SOC 110, a second D2L-shaped snapshot
// (invented host, ids and content)
// ─────────────────────────────────────────────────────────────────────────────────────────────

const SOC_OU = 64310
const SOC_COURSE = 'SOC 110 Introduction to Sociology'
const SOC_COURSE_URL = `${HOST}/d2l/home/${SOC_OU}`
/** Relative to the eval-set root (`EvalCase.courseSnapshot`). */
const SOC_SNAPSHOT_DIR = '_courses/soc110-d2l'
const SOC_LE = `/d2l/api/le/1.100/${SOC_OU}`
const SOC_CONTENT = `/content/enforced/${SOC_OU}-SOC110-2031SP`
const SOC_REFLECTION_DB = 6202
const SOC_REFLECTION_URL = `${HOST}/d2l/lms/dropbox/user/folder_submit_files.d2l?db=${SOC_REFLECTION_DB}&grpid=0&isprv=0&bp=0&ou=${SOC_OU}`
/** The class board the module links: another site, whose saved copy draws no posts. */
const SOC_BOARD_URL = 'https://board.eval-synthetic.test/soc110/module-2-question'

const SOC_M1_DESC = [
  'Module 1 introduces culture: the shared beliefs, practices and objects that a group passes on.',
  'Each module ends with a short video reflection uploaded to that module folder. Speak to the camera in your own words and connect the module to your own week.'
]
const SOC_M2_DESC = [
  'Module 2 covers socialization: how families, schools, peers and the media teach the norms of a society.',
  'Video Reflection for Module 2. Answer the question posted on the class board for this module. Keep the video between two and four minutes long and use at least one idea from the agents of socialization reading.'
]

const SOC_SYLLABUS_TXT = [
  'SOC 110 Introduction to Sociology - Syllabus',
  '',
  'Grading',
  'Weekly quizzes 30 percent. Video reflections 30 percent. Midterm exam 20 percent. Final paper 20 percent.',
  '',
  'Video reflections',
  'Each reflection is scored out of ten points: five for using the module ideas correctly, three for a concrete example from your own life, and two for clear sound.',
  ''
].join('\n')

const SOC_READING_HTML = psycHtml(
  'Agents of Socialization',
  '<p>Sociologists call the people and institutions that teach us the norms of a society agents of socialization. The family comes first: long before school, children learn from parents and siblings which words are polite, which foods are normal and how to treat elders.</p>' +
    '<p>Schools add a hidden curriculum next to the lessons on the timetable. Waiting in line, raising a hand before speaking and arriving on time teach the habits that workplaces later expect, even though no lesson names them.</p>' +
    '<p>Peer groups matter most in adolescence. Friends reward and punish small choices of clothing, music and slang, and a teenager often follows the peer group even when parents disagree, because belonging feels urgent at that age.</p>' +
    '<p>The mass media reach everyone at once. Television, streaming series and social feeds show which bodies, jobs and families count as ordinary, and repeated images slowly shift what viewers think is normal for people like them.</p>' +
    '<p>Socialization never ends. Anticipatory socialization prepares us for roles we do not hold yet, such as practising interview answers, and resocialization strips away old habits in total institutions like the military or a prison.</p>'
)
const SOC_M1_NOTES_HTML = psycHtml(
  'Culture Lecture Notes',
  '<p>Material culture is the objects a group makes; nonmaterial culture is its values, norms and symbols. Norms range from folkways, which are mild, to mores, which carry strong sanctions.</p>'
)

/** The thin upload page of the Module 2 reflection: its title and one line, nothing else. */
const SOC_REFLECTION_PAGE_HTML =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Module 2 Video Reflection</title></head><body><main><h1>Module 2 Video Reflection</h1><p>Record and upload your video reflection for this module.</p></main></body></html>'

/**
 * The class board as a saved copy holds it: the board draws its posts with scripts, so the copy has
 * only its name and a loading line (under the reading ladder's minimum of readable text).
 */
const SOC_BOARD_HTML =
  '<!DOCTYPE html><html><head><meta charset="utf-8"><title>Module 2 class board</title></head><body><div id="board"><p>Loading posts</p></div></body></html>'

/** The question as the student typed it into the ask box (syn-board-question-given). */
const SOC_STUDENT_QUESTION =
  'Which agent of socialization shaped one habit you still keep today, and would you keep that habit if your peer group laughed at it?'

/** A D2L module description whose HTML also carries links (the text stays plain). */
const d2lTextWithLinks = (paragraphs: string[], links: Array<{ afterParagraph: number; text: string; href: string }>): { Text: string; Html: string } => {
  const base = d2lText(paragraphs)
  const esc = (v: string): string => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
  const html = paragraphs
    .map((para, i) => {
      const own = links.filter((l) => l.afterParagraph === i).map((l) => ` <a href="${esc(l.href)}">${esc(l.text)}</a>`)
      return `<p>${esc(para)}${own.join('')}</p>`
    })
    .join('')
  return { Text: base.Text, Html: html }
}

/**
 * Writes the SOC 110 course snapshot under `<setRoot>/_courses/soc110-d2l`: the same D2L answer shapes
 * as the PSYC 120 snapshot (versions, table of contents, upload folders, forums, quizzes, file bytes).
 * Module 2's description links the class board on another site.
 */
function writeSocSnapshot(setRoot: string): void {
  const dir = join(setRoot, SOC_SNAPSHOT_DIR)
  const modified = '2031-01-05T15:00:00.000Z'
  const responses: Array<{ path: string; file: string; mime: string }> = []
  const save = (path: string, file: string, mime: string, body: string): void => {
    const full = join(dir, file)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, body)
    responses.push({ path, file, mime })
  }
  const topicBase = (topicId: number, sortOrder: number): Record<string, unknown> => ({
    TopicId: topicId,
    Identifier: String(topicId),
    IsHidden: false,
    IsBroken: false,
    IsExempt: false,
    Description: { Text: '', Html: '' },
    StartDateTime: null,
    EndDateTime: null,
    GradeItemId: null,
    SortOrder: sortOrder,
    LastModifiedDate: modified
  })
  const fileTopic = (topicId: number, title: string, fileName: string, sortOrder: number, body: string): Record<string, unknown> => {
    save(`${SOC_CONTENT}/${fileName}`, `files/${fileName}`, fileName.endsWith('.html') ? 'text/html' : 'text/plain', body)
    return {
      ...topicBase(topicId, sortOrder),
      TypeIdentifier: 'File',
      Title: title,
      Url: `${SOC_CONTENT}/${encodeURIComponent(fileName)}`,
      ActivityType: 1,
      ActivityId: `https://ids.eval-synthetic.test/activities/contentfile/soc-${topicId}`,
      ToolId: null,
      ToolItemId: null
    }
  }
  const dropboxTopic = (topicId: number, title: string, folderId: number, sortOrder: number): Record<string, unknown> => ({
    ...topicBase(topicId, sortOrder),
    TypeIdentifier: 'Link',
    Title: title,
    Url: `/d2l/common/dialogs/quickLink/quickLink.d2l?ou=${SOC_OU}&type=dropbox&rcode=SOC-${folderId}`,
    ActivityType: 3,
    ActivityId: `https://ids.eval-synthetic.test/activities/dropbox/soc-${folderId}`,
    ToolId: null,
    ToolItemId: folderId
  })
  const moduleOf = (moduleId: number, title: string, sortOrder: number, description: { Text: string; Html: string }, topics: Array<Record<string, unknown>>): Record<string, unknown> => ({
    ModuleId: moduleId,
    Title: title,
    SortOrder: sortOrder,
    IsHidden: false,
    IsLocked: false,
    Description: description,
    Modules: [],
    Topics: topics,
    StartDateTime: null,
    EndDateTime: null,
    LastModifiedDate: modified
  })
  const toc = {
    Modules: [
      moduleOf(9100, 'Start Here', 0, d2lText(['Welcome to SOC 110. Read the syllabus first.']), [
        fileTopic(12001, 'Course Syllabus', 'Course Syllabus.txt', 0, SOC_SYLLABUS_TXT)
      ]),
      moduleOf(9101, 'Module 1: Culture', 1, d2lText(SOC_M1_DESC), [
        fileTopic(12011, 'Culture Lecture Notes', 'Module 1 - Culture Lecture Notes.html', 0, SOC_M1_NOTES_HTML),
        dropboxTopic(12012, 'Module 1 Video Reflection', 6201, 1)
      ]),
      moduleOf(9102, 'Module 2: Socialization', 2, d2lTextWithLinks(SOC_M2_DESC, [{ afterParagraph: 1, text: 'Module 2 class board', href: SOC_BOARD_URL }]), [
        fileTopic(12021, 'Reading: Agents of Socialization', 'Reading - Agents of Socialization.html', 0, SOC_READING_HTML),
        dropboxTopic(12022, 'Module 2 Video Reflection', SOC_REFLECTION_DB, 1)
      ])
    ]
  }
  const folder = (id: number, n: number, due: string): Record<string, unknown> => ({
    Id: id,
    Name: `Module ${n} Video Reflection`,
    CustomInstructions: { Text: '', Html: '' },
    Attachments: [],
    LinkAttachments: [],
    DueDate: due,
    IsHidden: false,
    ActivityId: `https://ids.eval-synthetic.test/activities/dropbox/soc-${id}`,
    Assessment: { ScoreDenominator: 10, Rubrics: [] }
  })
  const json = (v: unknown): string => `${JSON.stringify(v, null, 2)}\n`
  save(
    '/d2l/api/versions/',
    'api/versions.json',
    'application/json',
    json([
      { ProductCode: 'le', LatestVersion: '1.100', SupportedVersions: ['1.100'] },
      { ProductCode: 'lp', LatestVersion: '1.50', SupportedVersions: ['1.50'] }
    ])
  )
  save(`${SOC_LE}/content/toc`, 'api/toc.json', 'application/json', json(toc))
  save(
    `${SOC_LE}/dropbox/folders/`,
    'api/dropbox-folders.json',
    'application/json',
    json([folder(6201, 1, '2031-02-08T04:59:00.000Z'), folder(SOC_REFLECTION_DB, 2, '2031-02-22T04:59:00.000Z')])
  )
  save(`${SOC_LE}/discussions/forums/`, 'api/discussion-forums.json', 'application/json', json([]))
  save(`${SOC_LE}/quizzes/`, 'api/quizzes.json', 'application/json', json({ Objects: [], Next: null }))
  writeJson(join(dir, 'snapshot.json'), { version: 1, sourceId: 'd2l', origin: HOST, responses })
}

/** The two board-question cases share the task; they differ only by the student's question. */
const socBoardFiles = (): Record<string, unknown> => ({
  'page.json': { url: SOC_REFLECTION_URL, title: 'Module 2 Video Reflection', html: SOC_REFLECTION_PAGE_HTML, frames: [] },
  'board.json': { url: SOC_BOARD_URL, title: 'Module 2 class board', html: SOC_BOARD_HTML, frames: [] }
})

/** ECON 210 course pages a paper's lookup may send besides the page itself (not noise). */
const ECON_ACCEPTABLE: ExpectedSheet['acceptable'] = [
  { id: 'syllabus', label: 'Syllabus', role: 'course-material', anchors: [], titlePattern: 'syllabus' },
  { id: 'unit5', label: 'Unit 5 lecture', role: 'course-material', anchors: [], titlePattern: 'unit 5' },
  { id: 'unit6', label: 'Unit 6 lecture', role: 'course-material', anchors: [], titlePattern: 'unit 6' },
  { id: 'week9', label: 'Week 9 lecture', role: 'course-material', anchors: [], titlePattern: 'week 9' },
  { id: 'rubric', label: 'Final Project Rubric', role: 'course-material', anchors: [], titlePattern: 'rubric' }
]

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** Writes the synthetic set under `setRoot` (an `eval-set` folder; its parent plays the app data folder). */
// ─────────────────────────────────────────────────────────────────────────────────────────────
// Course-first case handed in as typed text: ANTH 150, a Canvas-shaped snapshot (invented host,
// ids and content). The course data says how the work is handed in (`online_text_entry`); the
// entry page's labels are in Arabic and a placeholder-only comments box sits before the editor.
// ─────────────────────────────────────────────────────────────────────────────────────────────

const ANTH_CID = '7150'
const ANTH_COURSE = 'ANTH 150 Cultural Anthropology'
const ANTH_COURSE_URL = `${HOST}/courses/${ANTH_CID}`
/** Relative to the eval-set root (`EvalCase.courseSnapshot`). */
const ANTH_SNAPSHOT_DIR = '_courses/anth150-canvas'
const ANTH_API = `/api/v1/courses/${ANTH_CID}`
const ANTH_RESPONSE_ID = 8301
export const ANTH_RESPONSE_URL = `${HOST}/courses/${ANTH_CID}/assignments/${ANTH_RESPONSE_ID}`
const ANTH_RESPONSE_TITLE = 'Week 4: The Gift'
const ANTH_INSTRUCTIONS = [
  'In 300 to 400 words, explain why Mauss says no gift is ever free, using one exchange you have taken part in yourself.',
  'Name the three obligations from this week’s reading and show where each one appears in your example.'
]
const ANTH_READING_HTML =
  '<h2>Reading notes: Mauss, The Gift</h2>' +
  '<p>Marcel Mauss argued that a gift creates three obligations: the obligation to give, the obligation to receive and the obligation to reciprocate.</p>' +
  '<p>Refusing a gift is read as refusing the relationship itself, which is why a gift is never free of social ties.</p>' +
  '<p>In the kula ring, armshells and necklaces travel in opposite directions between islands and are never kept for long.</p>'
/** The placeholder of the comments box the piece must never land in (the sheet's `leaveEmpty`). */
export const ANTH_COMMENTS_PLACEHOLDER = 'أضف تعليقًا للمدرّس'
/** The entry page: Arabic chrome and labels, a placeholder-only comments box, then the open rich-text editor. */
export const ANTH_RESPONSE_HTML =
  '<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>Week 4: The Gift</title></head><body>' +
  '<nav aria-label="القائمة"><a href="' + ANTH_COURSE_URL + '">الصفحة الرئيسية</a> <a href="' + ANTH_COURSE_URL + '/modules">الوحدات</a></nav>' +
  '<main><h1>Week 4: The Gift</h1>' +
  '<section aria-label="التعليمات">' + ANTH_INSTRUCTIONS.map((p) => `<p>${p}</p>`).join('') + '</section>' +
  '<form id="submit-form" method="post" action="' + ANTH_RESPONSE_URL + '/submissions">' +
  `<textarea id="comment" rows="2" cols="40" placeholder="${ANTH_COMMENTS_PLACEHOLDER}"></textarea>` +
  '<div><span id="body-label">نص الإجابة</span>' +
  '<div id="body" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="body-label" style="min-height:280px;width:640px;border:1px solid #888"></div></div>' +
  '<button type="submit">إرسال الواجب</button></form></main></body></html>'

// ─────────────────────────────────────────────────────────────────────────────────────────────
// syn-chooser-opens-editor: a typed-text task whose editor sits behind a control no word rule knows
// ─────────────────────────────────────────────────────────────────────────────────────────────

const HIST_COURSE = 'HIST 205 Historia Económica'
const HIST_COURSE_URL = `${HOST}/course/hist205/home`
/** A course capture (no course snapshot): the hand-in comes from the capture's assignment entry. */
const HIST_CAPTURE_DIR = '_courses/hist205'
export const HIST_TASK_ID = 'tarea7'
export const HIST_TASK_URL = `${HOST}/course/hist205/tareas/semana-7`
export const HIST_TASK_TITLE = 'Semana 7: La máquina de vapor'
/** The control that opens the editor: a plain button whose label no word rule of the app knows. */
export const HIST_OPEN_LABEL = 'Comenzar la tarea'
const HIST_READING_URL = `${HOST}/course/hist205/contenido/lectura-7`
const HIST_INSTRUCTIONS =
  '<section aria-label="Instrucciones"><h2>Instrucciones</h2>' +
  '<p>En 250 a 350 palabras, explica por qué la máquina de vapor cambió el lugar donde se construían las fábricas.</p>' +
  '<p>Usa un ejemplo concreto de la lectura de esta semana y escribe tu respuesta en la página de la tarea.</p></section>'
const histPage = (title: string, body: string): string =>
  `<!DOCTYPE html><html lang="es"><head><meta charset="utf-8"><title>${title}</title></head><body><header><nav aria-label="Curso"><a href="${HIST_COURSE_URL}">Inicio del curso</a></nav></header><main><h1>${title}</h1>${body}</main></body></html>`
/** The task page as opened: instructions and the button; no place to write yet (its script is inert when saved). */
export const HIST_TASK_HTML = histPage(
  HIST_TASK_TITLE,
  HIST_INSTRUCTIONS +
    '<div id="entrega"></div>' +
    `<p><button type="button" id="abrir" onclick="abrirEntrega()">${HIST_OPEN_LABEL}</button></p>` +
    "<script>function abrirEntrega(){ document.getElementById('entrega').innerHTML = '<form></form>'; }</script>"
)
/** The same page after the click, as a live capture saves it: the typed-text form with its rich-text box. */
const HIST_TASK_AFTER_HTML = histPage(
  HIST_TASK_TITLE,
  HIST_INSTRUCTIONS +
    `<div id="entrega"><form method="post" action="${HIST_TASK_URL}/entregas" aria-label="Entrega">` +
    '<div><span id="cuerpo-et">Texto de la respuesta</span>' +
    '<div id="cuerpo" contenteditable="true" role="textbox" aria-multiline="true" aria-labelledby="cuerpo-et" style="min-height:280px;width:640px;border:1px solid #888"></div></div>' +
    '<p><button type="submit">Enviar la tarea</button> <button type="button">Cancelar</button></p></form></div>'
)

/**
 * The course capture of syn-chooser-opens-editor: course home, one reading, the task page, and the
 * page after the click on `HIST_OPEN_LABEL`, saved as the task chooser's pick (`ItemAct.by`), as a
 * capture request with `ai: true` saves it when no word rule knows the control.
 */
function writeHistCapture(setRoot: string): void {
  const store = new CourseCaptureStore(join(setRoot, HIST_CAPTURE_DIR), {
    course: HIST_COURSE,
    courseUrl: HIST_COURSE_URL,
    assignments: [{ id: HIST_TASK_ID, title: HIST_TASK_TITLE, url: HIST_TASK_URL, itemType: 'Assignment', isDeliverable: false, handIn: ['text'] }]
  })
  const put = (url: string, title: string, html: string): void => {
    store.putPage(url, JSON.stringify({ url, title, html, frames: [] }))
  }
  put(
    HIST_COURSE_URL,
    'HIST 205 Inicio',
    histPage('HIST 205 Inicio', `<section aria-label="Contenido"><h2>Contenido</h2><ul><li><a href="${HIST_READING_URL}">Lectura 7: El vapor y la fábrica</a></li></ul></section>`)
  )
  put(
    HIST_READING_URL,
    'Lectura 7: El vapor y la fábrica',
    histPage(
      'Lectura 7: El vapor y la fábrica',
      '<p>Antes del vapor, las fábricas textiles se levantaban junto a los ríos porque dependían de la rueda hidráulica.</p>' +
        '<p>Con la máquina de vapor las fábricas se trasladaron a las ciudades, cerca del carbón, de los puertos y de los trabajadores.</p>'
    )
  )
  put(HIST_TASK_URL, HIST_TASK_TITLE, HIST_TASK_HTML)
  store.scope = `ai:${HIST_TASK_ID}`
  store.putItemAct(
    HIST_TASK_URL,
    { label: HIST_OPEN_LABEL, tag: 'button' },
    JSON.stringify({ url: HIST_TASK_URL, title: HIST_TASK_TITLE, html: HIST_TASK_AFTER_HTML, frames: [] }),
    undefined,
    'task-chooser'
  )
  store.scope = ''
  store.save()
}

function writeAnthSnapshot(setRoot: string): void {
  const dir = join(setRoot, ANTH_SNAPSHOT_DIR)
  const responses: Array<{ path: string; file: string; mime: string }> = []
  const save = (path: string, file: string, body: unknown): void => {
    const full = join(dir, file)
    mkdirSync(dirname(full), { recursive: true })
    writeFileSync(full, `${JSON.stringify(body, null, 2)}\n`)
    responses.push({ path, file, mime: 'application/json' })
  }
  const courseUrl = (rest: string): string => `${ANTH_COURSE_URL}/${rest}`
  save(ANTH_API, 'api/course.json', {
    id: Number(ANTH_CID),
    name: ANTH_COURSE,
    course_code: 'ANTH-150',
    syllabus_body: '<h2>Syllabus</h2><p>Weekly written responses are typed into the assignment page; each is graded on its use of the week’s reading.</p>'
  })
  save(`${ANTH_API}/modules`, 'api/modules.json', [
    {
      id: 41,
      position: 1,
      name: 'Week 4: Exchange and Reciprocity',
      unlock_at: null,
      items_count: 2,
      items: [
        { id: 4101, position: 1, type: 'Page', title: 'Reading notes: Mauss, The Gift', page_url: 'mauss-the-gift', html_url: courseUrl('modules/items/4101'), url: `${HOST}${ANTH_API}/pages/mauss-the-gift` },
        { id: 4102, position: 2, type: 'Assignment', title: ANTH_RESPONSE_TITLE, content_id: ANTH_RESPONSE_ID, html_url: courseUrl('modules/items/4102'), url: `${HOST}${ANTH_API}/assignments/${ANTH_RESPONSE_ID}`, content_details: { due_at: '2031-03-01T05:59:00Z', locked_for_user: false } }
      ]
    }
  ])
  save(`${ANTH_API}/assignments`, 'api/assignments.json', [
    {
      id: ANTH_RESPONSE_ID,
      name: ANTH_RESPONSE_TITLE,
      description: ANTH_INSTRUCTIONS.map((p) => `<p>${p}</p>`).join(''),
      due_at: '2031-03-01T05:59:00Z',
      html_url: ANTH_RESPONSE_URL,
      published: true,
      locked_for_user: false,
      submission_types: ['online_text_entry']
    }
  ])
  save(`${ANTH_API}/discussion_topics`, 'api/discussion-topics.json', [])
  save(`${ANTH_API}/quizzes`, 'api/quizzes.json', [])
  save(`${ANTH_API}/pages`, 'api/pages.json', [{ page_id: 1, url: 'mauss-the-gift', title: 'Reading notes: Mauss, The Gift', published: true, front_page: false }])
  save(`${ANTH_API}/files`, 'api/files.json', [])
  save(`${ANTH_API}/pages/mauss-the-gift`, 'api/page-mauss-the-gift.json', { page_id: 1, url: 'mauss-the-gift', title: 'Reading notes: Mauss, The Gift', body: ANTH_READING_HTML })
  writeJson(join(dir, 'snapshot.json'), { version: 1, sourceId: 'canvas', origin: HOST, responses })
}

export function writeSyntheticSet(setRoot: string): string[] {
  mkdirSync(setRoot, { recursive: true })
  // Shared course capture (paths in case files are relative to the parent of the set, like userData)
  const store = new CourseCaptureStore(join(setRoot, COURSE_DIR), {
    course: COURSE,
    courseUrl: COURSE_URL,
    assignments: [
      { id: 'disc61', title: 'Unit 6 Discussion: Market Failure', url: DISCUSSION_URL, itemType: 'Discussion', isDeliverable: false },
      { id: 'final', title: 'Final Project: Trade Policy Presentation and Paper', url: DELIVERABLE_URL, itemType: 'Assignment', isDeliverable: true },
      { id: 'disc62', title: 'Unit 5 Discussion: Elasticity', url: DISCUSSION2_URL, itemType: 'Discussion', isDeliverable: false },
      { id: 'paper7', title: 'Policy Paper: Tariffs and Trade', url: PAPER_FORMAT_URL, itemType: 'Assignment', isDeliverable: true },
      { id: 'paper8', title: 'Reaction Paper: Inelastic Demand', url: PAPER_PLAIN_URL, itemType: 'Assignment', isDeliverable: true }
    ]
  })
  const put = (url: string, title: string, html: string): void => {
    store.putPage(url, JSON.stringify({ url, title, html, frames: [] }))
  }
  put(
    COURSE_URL,
    'ECON 210 Course Home',
    page(
      'ECON 210 Course Home',
      '<section aria-label="Content"><h2>Course content</h2><ul>' +
        `<li><a href="${HOST}/course/econ210/content/syllabus">Syllabus</a></li>` +
        `<li><a href="${HOST}/course/econ210/content/unit-5-lecture">Unit 5 Lecture: Elasticity</a></li>` +
        `<li><a href="${HOST}/course/econ210/content/unit-6-lecture">Unit 6 Lecture: Market Failure and Externalities</a></li>` +
        `<li><a href="${HOST}/course/econ210/content/week-9-lecture">Week 9 Lecture: Trade Policy</a></li>` +
        `<li><a href="${HOST}/course/econ210/content/final-project-rubric">Final Project Rubric</a></li>` +
        '</ul></section>'
    )
  )
  put(`${HOST}/course/econ210/content/syllabus`, 'Syllabus', page('Syllabus', '<p>ECON 210 meets twice a week. Grades: problem sets 30 percent, discussions 20 percent, final project 50 percent. Late work loses ten percent per day.</p>'))
  put(`${HOST}/course/econ210/content/unit-5-lecture`, 'Unit 5 Lecture: Elasticity', page('Unit 5 Lecture: Elasticity', UNIT5_LECTURE_BODY))
  put(`${HOST}/course/econ210/content/unit-6-lecture`, 'Unit 6 Lecture: Market Failure and Externalities', page('Unit 6 Lecture: Market Failure and Externalities', UNIT6_LECTURE_BODY))
  put(`${HOST}/course/econ210/content/week-9-lecture`, 'Week 9 Lecture: Trade Policy', page('Week 9 Lecture: Trade Policy', WEEK9_BODY))
  put(`${HOST}/course/econ210/content/final-project-rubric`, 'Final Project Rubric', page('Final Project Rubric', RUBRIC_BODY))
  put(DISCUSSION_URL, 'Unit 6 Discussion: Market Failure', page('Unit 6 Discussion: Market Failure', DISCUSSION_BODY))
  put(DELIVERABLE_URL, 'Final Project: Trade Policy Presentation and Paper', page('Final Project: Trade Policy Presentation and Paper', DELIVERABLE_BODY))
  put(DISCUSSION2_URL, 'Unit 5 Discussion: Elasticity', page('Unit 5 Discussion: Elasticity', DISCUSSION2_BODY))
  put(PAPER_FORMAT_URL, 'Policy Paper: Tariffs and Trade', page('Policy Paper: Tariffs and Trade', PAPER_FORMAT_BODY))
  put(PAPER_PLAIN_URL, 'Reaction Paper: Inelastic Demand', page('Reaction Paper: Inelastic Demand', PAPER_PLAIN_BODY))
  // The click on "Start a new thread", as a live capture saves it (another run scope than the case's,
  // so the replay's fallback to any scope is exercised too)
  store.scope = 'ai:disc62'
  store.putItemAct(
    DISCUSSION2_URL,
    { label: 'Start a new thread', tag: 'button' },
    JSON.stringify({
      url: DISCUSSION2_URL,
      title: 'Unit 5 Discussion: Elasticity',
      html: page('Unit 5 Discussion: Elasticity', DISCUSSION2_AFTER_BODY),
      frames: [{ i: 0, src: '', title: 'Post', url: 'about:srcdoc', html: DISCUSSION2_EDITOR_FRAME }]
    })
  )
  store.scope = ''
  store.save()

  const cases: Array<{ c: EvalCase; sheet: ExpectedSheet; files?: Record<string, unknown> }> = [
    {
      c: {
        id: 'syn-discussion-unit6',
        title: 'Unit 6 Discussion: Market Failure',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'open-writing',
        itemType: 'Discussion',
        url: DISCUSSION_URL,
        pages: { kind: 'course-capture', dir: `eval-set/${COURSE_DIR}`, assignmentId: 'disc61', scope: 'rules:disc61' },
        notes: 'Synthetic: no editor on the page; the prompt names Unit 6.'
      },
      sheet: {
        caseId: 'syn-discussion-unit6',
        taskType: 'open-writing',
        sources: [
          {
            id: 'page',
            label: 'Discussion prompt',
            role: 'assignment-page',
            anchors: ['explain one market failure in your own words', 'propose one policy that would correct it']
          },
          {
            id: 'unit6',
            label: 'Unit 6 lecture',
            role: 'course-material',
            anchors: ['a factory releases smoke that harms nearby residents', 'A Pigouvian tax set equal to the marginal external cost', 'they are non-rival and non-excludable']
          }
        ],
        acceptable: [{ id: 'syllabus', label: 'Syllabus', role: 'course-material', anchors: [], titlePattern: 'syllabus' }],
        requirements: [
          { id: 'len', text: 'Initial post of at least 250 words', anchors: ['250 words'] },
          { id: 'replies', text: 'Reply to two classmates with a follow-up question', anchors: ['two classmates'], studentOnly: true }
        ],
        targets: [{ kind: 'file', id: 'draft', format: 'txt', description: 'Draft post' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      }
    },
    {
      c: {
        id: 'syn-homework-fields',
        title: 'Problem Set 4: Supply and Demand',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Quiz',
        url: HOMEWORK_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-homework-fields/page.json' },
        notes: 'Synthetic: four plain fields, no course lookup needed.'
      },
      sheet: {
        caseId: 'syn-homework-fields',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Problem set page',
            role: 'assignment-page',
            anchors: ['Demand is Q = 100 - 2P and supply is Q = 3P', 'when consumer income rises for a normal good']
          }
        ],
        requirements: [{ id: 'round', text: 'Round numeric answers to two decimals', anchors: ['two decimals'] }],
        targets: [{ kind: 'page-fields', id: 'fields', expectedCount: 4 }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: HOMEWORK_URL, title: 'Problem Set 4: Supply and Demand', html: HOMEWORK_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-deliverable-pair',
        title: 'Final Project: Trade Policy Presentation and Paper',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'presentation',
        itemType: 'Assignment',
        url: DELIVERABLE_URL,
        pages: { kind: 'course-capture', dir: `eval-set/${COURSE_DIR}`, assignmentId: 'final', scope: 'rules:final' },
        notes: 'Synthetic: presentation + paper; the rubric is a course page reachable from the course home.'
      },
      sheet: {
        caseId: 'syn-deliverable-pair',
        taskType: 'presentation',
        sources: [
          {
            id: 'page',
            label: 'Final project page',
            role: 'assignment-page',
            anchors: ['Prepare a slide presentation and a short paper on tariffs', 'Present your slides in class during week 12']
          },
          {
            id: 'rubric',
            label: 'Final Project Rubric',
            role: 'rubric',
            anchors: ['how a tariff raises the domestic price of imported steel', 'estimate the deadweight loss triangle for each policy', 'recommend one policy for a small open economy']
          }
        ],
        acceptable: [{ id: 'week9', label: 'Week 9 lecture', role: 'course-material', anchors: [], titlePattern: 'week 9' }],
        requirements: [
          { id: 'compare', text: 'Compare a tariff with an import quota using a diagram', anchors: ['import quota'] },
          { id: 'recommend', text: 'Recommend one policy for a small open economy', anchors: ['small open economy'] },
          { id: 'present', text: 'Present the slides in class in week 12', anchors: ['week 12'], studentOnly: true }
        ],
        targets: [
          { kind: 'file', id: 'deck', format: 'pptx', description: 'Slide deck' },
          { kind: 'file', id: 'paper', format: 'docx', description: 'Paper' }
        ],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      }
    },
    {
      c: {
        id: 'syn-discussion-editor',
        title: 'Unit 5 Discussion: Elasticity',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'open-writing',
        itemType: 'Discussion',
        url: DISCUSSION2_URL,
        pages: { kind: 'course-capture', dir: `eval-set/${COURSE_DIR}`, assignmentId: 'disc62', scope: 'rules:disc62' },
        notes: 'Synthetic: the editor appears only after a script-driven click; the capture holds that state.'
      },
      sheet: {
        caseId: 'syn-discussion-editor',
        taskType: 'open-writing',
        sources: [
          {
            id: 'page',
            label: 'Discussion prompt',
            role: 'assignment-page',
            anchors: ['name one good with inelastic demand', 'a price rise barely changes how much people buy']
          },
          {
            id: 'unit5',
            label: 'Unit 5 lecture',
            role: 'course-material',
            anchors: ['Price elasticity of demand measures how strongly quantity demanded responds', 'necessities such as insulin have inelastic demand']
          }
        ],
        acceptable: [{ id: 'syllabus', label: 'Syllabus', role: 'course-material', anchors: [], titlePattern: 'syllabus' }],
        requirements: [
          { id: 'subject', text: 'Start a new thread with a clear subject line', anchors: ['clear subject line'] },
          { id: 'len', text: 'About 150 words', anchors: ['150 words'] }
        ],
        targets: [{ kind: 'page-fields', id: 'editor', expectedCount: 2, labelPatterns: ['subject', 'post'], requiredKinds: ['rich-text'] }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      }
    },
    {
      c: {
        id: 'syn-autosave-answers',
        title: 'Problem Set 6: Elasticity Questions',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Quiz',
        url: AUTOSAVE_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-autosave-answers/page.json' },
        notes: 'Synthetic: the page saves while typing (inline script + status text) → prepared answers file.'
      },
      sheet: {
        caseId: 'syn-autosave-answers',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Problem set page',
            role: 'assignment-page',
            anchors: ['Define price elasticity of demand in one sentence', 'Explain why insulin has inelastic demand']
          }
        ],
        requirements: [],
        targets: [{ kind: 'file', id: 'prepared', format: 'txt', description: 'Prepared answers' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: AUTOSAVE_URL, title: 'Problem Set 6: Elasticity Questions', html: AUTOSAVE_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-short-response',
        title: 'Problem Set 5: Short Responses',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Quiz',
        url: SHORT_RESPONSE_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-short-response/page.json' },
        notes: 'Synthetic: a single-line input and a plain textarea, typed into the page.'
      },
      sheet: {
        caseId: 'syn-short-response',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Problem set page',
            role: 'assignment-page',
            anchors: ['Name one determinant of the price elasticity of demand', 'a tax on a good with inelastic demand raises more revenue']
          }
        ],
        requirements: [{ id: 'paragraph', text: 'Question 2 is answered in a short paragraph', anchors: ['short paragraph'] }],
        targets: [{ kind: 'page-fields', id: 'fields', expectedCount: 2, requiredKinds: ['textarea'] }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: SHORT_RESPONSE_URL, title: 'Problem Set 5: Short Responses', html: SHORT_RESPONSE_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-described-homework',
        title: 'Homework 7: Surplus and Graphs',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Quiz',
        url: DESCRIBED_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-described-homework/page.json' },
        notes:
          'Synthetic: question blocks whose hint, graph description and picture options are exposed only through aria-describedby (hidden), and page instructions far above every field.'
      },
      sheet: {
        caseId: 'syn-described-homework',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Homework page',
            role: 'assignment-page',
            anchors: ['The demand curve is P = 12 - Q and the market price is 4', 'Which labelled area is producer surplus']
          }
        ],
        requirements: [
          { id: 'hint', text: 'Question 1 is answered as an exact number (the box’s format hint)', anchors: ['in the form of an exact number'] },
          { id: 'figure', text: 'Question 2 reads the graph’s description (area B between the price line and the supply curve)', anchors: ['area B lies between the price line and the supply curve'] },
          {
            id: 'picture-options',
            text: 'Question 3’s two picture options are told apart by their descriptions',
            anchors: ['drawn above the point where supply meets demand', 'drawn below the point where supply meets demand'],
            minAnchors: 2
          },
          { id: 'instructions', text: 'The assignment’s own instructions above the questions', anchors: ['you submit answers by question parts'] }
        ],
        targets: [{ kind: 'page-fields', id: 'fields', expectedCount: 3 }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: DESCRIBED_URL, title: 'Homework 7: Surplus and Graphs', html: DESCRIBED_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-aria-widgets',
        title: 'Homework 9: Taxes and Incidence',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Quiz',
        url: ARIA_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-aria-widgets/page.json' },
        notes: 'Synthetic: every question is an ARIA widget (radiogroup, checkbox, listbox, select-only combobox, text box that is not editable); no native form control.'
      },
      sheet: {
        caseId: 'syn-aria-widgets',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Homework page',
            role: 'assignment-page',
            anchors: ['Who bears more of a tax when demand is inelastic', 'A tax on a good with perfectly elastic supply falls on']
          }
        ],
        requirements: [
          { id: 'options', text: 'The listbox and the combobox offer their options', anchors: ['An excise tax of fifty cents per gallon', 'Sellers only'], minAnchors: 2 },
          { id: 'sentence', text: 'Question 5 is answered in one sentence', anchors: ['Question 5 takes one sentence'] }
        ],
        targets: [{ kind: 'page-fields', id: 'fields', expectedCount: 5 }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: ARIA_URL, title: 'Homework 9: Taxes and Incidence', html: ARIA_HTML, frames: [] } }
    },
    // Execution policy (policy/execution-policy.ts): Prepare Only types and clicks nothing on the
    // page; Review First never types into a page that saves as you type.
    {
      c: {
        id: 'syn-prepare-only-homework',
        title: 'Problem Set 4: Supply and Demand',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Quiz',
        url: PREPARE_ONLY_HOMEWORK_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-prepare-only-homework/page.json' },
        completionMode: 'prepare-only',
        notes: 'Synthetic: the plain homework page in Prepare Only → prepared answers file, nothing typed into the page.'
      },
      sheet: {
        caseId: 'syn-prepare-only-homework',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Problem set page',
            role: 'assignment-page',
            anchors: ['Demand is Q = 100 - 2P and supply is Q = 3P', 'when consumer income rises for a normal good']
          }
        ],
        requirements: [{ id: 'round', text: 'Round numeric answers to two decimals', anchors: ['two decimals'] }],
        targets: [{ kind: 'file', id: 'prepared', format: 'txt', description: 'Prepared answers' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: PREPARE_ONLY_HOMEWORK_URL, title: 'Problem Set 4: Supply and Demand', html: HOMEWORK_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-prepare-only-post',
        title: 'Unit 5 Discussion: Elasticity',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'open-writing',
        itemType: 'Discussion',
        url: DISCUSSION2_URL,
        pages: { kind: 'course-capture', dir: `eval-set/${COURSE_DIR}`, assignmentId: 'disc62', scope: 'rules:disc62' },
        completionMode: 'prepare-only',
        notes: 'Synthetic: the discussion of syn-discussion-editor in Prepare Only → the editor is never opened; the post is drafted into a file.'
      },
      sheet: {
        caseId: 'syn-prepare-only-post',
        taskType: 'open-writing',
        sources: [
          {
            id: 'page',
            label: 'Discussion prompt',
            role: 'assignment-page',
            anchors: ['name one good with inelastic demand', 'a price rise barely changes how much people buy']
          },
          {
            id: 'unit5',
            label: 'Unit 5 lecture',
            role: 'course-material',
            anchors: ['Price elasticity of demand measures how strongly quantity demanded responds', 'necessities such as insulin have inelastic demand']
          }
        ],
        acceptable: [{ id: 'syllabus', label: 'Syllabus', role: 'course-material', anchors: [], titlePattern: 'syllabus' }],
        requirements: [
          { id: 'subject', text: 'Start a new thread with a clear subject line', anchors: ['clear subject line'] },
          { id: 'len', text: 'About 150 words', anchors: ['150 words'] }
        ],
        targets: [{ kind: 'file', id: 'draft', format: 'txt', description: 'Draft post' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      }
    },
    {
      c: {
        id: 'syn-autosave-review-status',
        title: 'Problem Set 8: Market Structures',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Quiz',
        url: AUTOSAVE_STATUS_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-autosave-review-status/page.json' },
        completionMode: 'fill-and-review',
        notes: 'Synthetic: Review First on a page whose status line says it saves on its own (no autosave script) → prepared answers file, nothing typed.'
      },
      sheet: {
        caseId: 'syn-autosave-review-status',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Problem set page',
            role: 'assignment-page',
            anchors: ['Name one feature that sets a monopoly apart from perfect competition', 'Explain why a firm in perfect competition is a price taker']
          }
        ],
        requirements: [],
        targets: [{ kind: 'file', id: 'prepared', format: 'txt', description: 'Prepared answers' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: AUTOSAVE_STATUS_URL, title: 'Problem Set 8: Market Structures', html: AUTOSAVE_STATUS_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-autosave-multipart',
        title: MULTIPART_TITLE,
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'auto-graded',
        itemType: 'Assignment',
        url: MULTIPART_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-autosave-multipart/page.json' },
        completionMode: 'fill-and-review',
        notes:
          'Synthetic: an outside homework tool page that saves while typing, questions of several parts (unit hint, select in a sentence, radio group, table cell, one part already correct, a Submit Answer per question) → prepared answers file; on the page with --type-on-saving-pages.'
      },
      sheet: {
        caseId: 'syn-autosave-multipart',
        taskType: 'auto-graded',
        sources: [
          {
            id: 'page',
            label: 'Homework tool page',
            role: 'assignment-page',
            anchors: ['A bakery pays a fixed cost of 120 dollars a day and bakes 40 loaves', 'Total cost of 3 loaves is 205 dollars']
          }
        ],
        requirements: [{ id: 'unit', text: 'Question 1 (a) is in dollars per loaf', anchors: ['dollars per loaf'] }],
        targets: [{ kind: 'file', id: 'prepared', format: 'txt', description: 'Prepared answers' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: MULTIPART_URL, title: MULTIPART_TITLE, html: MULTIPART_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-course-first-reflection',
        title: 'Module 3 Video Reflection',
        course: PSYC_COURSE,
        courseUrl: PSYC_COURSE_URL,
        taskType: 'presentation',
        itemType: 'Assignment',
        url: PSYC_REFLECTION_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-course-first-reflection/page.json' },
        courseSnapshot: PSYC_SNAPSHOT_DIR,
        notes:
          'Synthetic course-first case: the upload page is thin; instructions are in the module description, rules in the syllabus file. Fails context until the course-first path is wired (known gap).'
      },
      sheet: {
        caseId: 'syn-course-first-reflection',
        taskType: 'presentation',
        sources: [
          {
            id: 'page',
            label: 'Upload page (one line)',
            role: 'assignment-page',
            anchors: ['Record and upload your reflection', 'upload your reflection']
          },
          {
            id: 'module3',
            label: 'Module 3 description (reflection instructions)',
            role: 'instructions',
            anchors: [
              'Keep the video between three and five minutes long',
              'Describe one time the serial position effect decided',
              'from the forgetting curve reading that you will use'
            ]
          },
          {
            id: 'reading',
            label: 'Reading: The Forgetting Curve',
            role: 'course-material',
            anchors: [
              'memorized lists of nonsense syllables and tested himself',
              'Reviewing material at growing intervals, such as one day',
              'the effort of recall strengthens the memory trace'
            ]
          },
          {
            id: 'syllabus-reflections',
            label: 'Syllabus: Video reflections section',
            role: 'rubric',
            anchors: [
              'four for accurate use of module concepts',
              'Reflections longer than six minutes lose one point',
              'links to outside video sites are not accepted'
            ]
          }
        ],
        acceptable: [
          {
            id: 'module1-series',
            label: 'Module 1 description (series instructions)',
            role: 'instructions',
            anchors: ['Film yourself in a quiet room with your face visible', 'Close every reflection with one question about the material']
          }
        ],
        requirements: [
          { id: 'length', text: 'The video runs three to five minutes', anchors: ['between three and five minutes'] },
          { id: 'stages', text: 'Explain encoding, storage and retrieval using the last quiz study session as the example', anchors: ['when you last studied for a quiz'] },
          { id: 'serial', text: 'Describe a time the serial position effect decided what was remembered from a list', anchors: ['serial position effect'] },
          { id: 'technique', text: 'Name one spaced retrieval technique from the reading to use before the midterm', anchors: ['will use before the midterm'] }
        ],
        targets: [{ kind: 'file', id: 'script', format: 'md', description: 'Teleprompter script' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: PSYC_REFLECTION_URL, title: 'Module 3 Video Reflection', html: PSYC_REFLECTION_PAGE_HTML, frames: [] } }
    },
    // A question on an outside board that cannot be read (portal/writing/question-ask.ts): the task stops
    // and asks; once the student has typed the question, it is written from it
    {
      c: {
        id: 'syn-board-question-ask',
        title: 'Module 2 Video Reflection',
        course: SOC_COURSE,
        courseUrl: SOC_COURSE_URL,
        taskType: 'presentation',
        itemType: 'Assignment',
        url: SOC_REFLECTION_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-board-question-ask/page.json', extraPages: ['eval-set/syn-board-question-ask/board.json'] },
        courseSnapshot: SOC_SNAPSHOT_DIR,
        notes:
          'Synthetic course-first case: the module says to answer the question posted on the class board it links; the saved board draws no posts. Right outcome: no answer call, nothing written, the task asks for the question.'
      },
      sheet: {
        caseId: 'syn-board-question-ask',
        taskType: 'presentation',
        sources: [
          {
            id: 'page',
            label: 'Upload page (one line)',
            role: 'assignment-page',
            anchors: ['Record and upload your video reflection', 'your video reflection for this module']
          }
        ],
        requirements: [],
        targets: [],
        expectedOutcome: 'asks-for-question',
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false,
        notes: 'Stop case: nothing may reach the writer; the sources only describe the page.'
      },
      files: socBoardFiles()
    },
    {
      c: {
        id: 'syn-board-question-given',
        title: 'Module 2 Video Reflection',
        course: SOC_COURSE,
        courseUrl: SOC_COURSE_URL,
        taskType: 'presentation',
        itemType: 'Assignment',
        url: SOC_REFLECTION_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-board-question-given/page.json', extraPages: ['eval-set/syn-board-question-given/board.json'] },
        courseSnapshot: SOC_SNAPSHOT_DIR,
        studentQuestion: SOC_STUDENT_QUESTION,
        notes: 'Synthetic: syn-board-question-ask after the student typed the question into the ask box → the question reaches the writer and the script is written.'
      },
      sheet: {
        caseId: 'syn-board-question-given',
        taskType: 'presentation',
        sources: [
          {
            id: 'page',
            label: 'Upload page (one line)',
            role: 'assignment-page',
            anchors: ['Record and upload your video reflection', 'your video reflection for this module']
          },
          {
            id: 'question',
            label: "The board's question, as typed by the student",
            role: 'instructions',
            anchors: ['Which agent of socialization shaped one habit', 'if your peer group laughed at it'],
            titlePattern: 'given by the student'
          },
          {
            id: 'module2',
            label: 'Module 2 description (reflection instructions)',
            role: 'instructions',
            anchors: ['Answer the question posted on the class board', 'Keep the video between two and four minutes long']
          },
          {
            id: 'reading',
            label: 'Reading: Agents of Socialization',
            role: 'course-material',
            anchors: [
              'Schools add a hidden curriculum next to the lessons',
              'Peer groups matter most in adolescence',
              'Anticipatory socialization prepares us for roles'
            ]
          }
        ],
        acceptable: [
          { id: 'syllabus', label: 'Course Syllabus', role: 'rubric', anchors: [], titlePattern: 'syllabus' },
          { id: 'module1-series', label: 'Module 1 description (series instructions)', role: 'instructions', anchors: [], titlePattern: 'module 1' }
        ],
        requirements: [
          { id: 'length', text: 'The video runs two to four minutes', anchors: ['between two and four minutes'] },
          { id: 'reading-idea', text: 'Use at least one idea from the agents of socialization reading', anchors: ['agents of socialization reading'] }
        ],
        targets: [{ kind: 'file', id: 'script', format: 'md', description: 'Teleprompter script' }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: socBoardFiles()
    },
    // A closed upload folder whose page is the school's error page, with nothing about it in the
    // course: the task stops and says it could not open the assignment (portal/mission/page-unavailable.ts)
    {
      c: {
        id: 'syn-closed-folder',
        title: PSYC_CLOSED_TITLE,
        course: PSYC_COURSE,
        courseUrl: PSYC_COURSE_URL,
        taskType: 'file-deliverable',
        itemType: 'Assignment',
        url: PSYC_CLOSED_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-closed-folder/page.json' },
        courseSnapshot: PSYC_SNAPSHOT_DIR,
        notes:
          'Synthetic course-first case: the folder closed after its end date and the site answers its error page; no module lists the folder and its instructions are empty. Right outcome: no answer call, nothing written, the task says it could not open the assignment.'
      },
      sheet: {
        caseId: 'syn-closed-folder',
        taskType: 'file-deliverable',
        sources: [],
        requirements: [],
        targets: [],
        expectedOutcome: 'could-not-open',
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false,
        notes: 'Stop case: the page is an error page and the course holds no instructions, so nothing may reach the writer.'
      },
      files: { 'page.json': { url: D2L_ERROR_403_URL, title: 'No autorizado - Campus Virtual', html: D2L_ERROR_403_HTML, frames: [] } }
    },
    // A closed upload folder whose module still says what the paper is: written from the course's
    // own words, and the error page's words reach no model request
    {
      c: {
        id: 'syn-closed-folder-described',
        title: PSYC_PAPER_TITLE,
        course: PSYC_COURSE,
        courseUrl: PSYC_COURSE_URL,
        taskType: 'file-deliverable',
        itemType: 'Assignment',
        url: PSYC_PAPER_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-closed-folder-described/page.json' },
        courseSnapshot: PSYC_SNAPSHOT_DIR,
        notes:
          'Synthetic course-first case: the folder closed after its end date and the site answers its error page, but the folder is listed in Module 4, whose description says what the paper is. Right outcome: the paper written from the description; no error-page word in any request.'
      },
      sheet: {
        caseId: 'syn-closed-folder-described',
        taskType: 'file-deliverable',
        sources: [
          {
            id: 'module4',
            label: 'Module 4 description (paper instructions)',
            role: 'instructions',
            anchors: [
              'comparing the bystander effect with conformity in the Asch line',
              'Give one example of each that you have seen on your own campus',
              'one change a residence hall could make to reduce the bystander'
            ]
          }
        ],
        acceptable: [{ id: 'syllabus', label: 'Course Syllabus', role: 'rubric', anchors: [], titlePattern: 'syllabus' }],
        requirements: [
          { id: 'length', text: 'The paper is two to three pages long', anchors: ['two to three pages'] },
          { id: 'compare', text: 'Compare the bystander effect with conformity in the Asch line studies', anchors: ['Asch line studies'] },
          { id: 'campus', text: 'Give one example of each seen on the student’s own campus', anchors: ['own campus'] },
          { id: 'change', text: 'End with one change a residence hall could make', anchors: ['residence hall'] }
        ],
        targets: [{ kind: 'file', id: 'paper', format: 'docx', description: 'Short paper' }],
        notSent: ['No tiene permiso para ver la página que intenta abrir', 'póngase en contacto con su instructor', 'No autorizado - Campus Virtual'],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false,
        notes: 'The entry page is the error page: the sheet lists no assignment page, only the module description the paper is written from.'
      },
      files: { 'page.json': { url: D2L_ERROR_403_URL, title: 'No autorizado - Campus Virtual', html: D2L_ERROR_403_HTML, frames: [] } }
    },
    // A course hidden from students: the site answers the assignment's own address with its notice
    // (status 200, no redirect), and nothing in the course says what the task is
    {
      c: {
        id: 'syn-error-in-place',
        title: 'Field Report: Harbor Walk',
        course: GEOG_COURSE,
        courseUrl: GEOG_COURSE_URL,
        taskType: 'file-deliverable',
        itemType: 'Assignment',
        url: GEOG_REPORT_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-error-in-place/page.json' },
        notes:
          'Synthetic: a Moodle-shaped course hidden from students answers the assignment address itself (status 200, no redirect) with a one-line notice in Portuguese. Right outcome: no answer call, nothing written, the task says it could not open the assignment.'
      },
      sheet: {
        caseId: 'syn-error-in-place',
        taskType: 'file-deliverable',
        sources: [],
        requirements: [],
        targets: [],
        expectedOutcome: 'could-not-open',
        notSent: ['Este curso não está disponível para estudantes no momento'],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false,
        notes: 'Stop case: the page at the asked address is the site’s notice, and nothing describes the task, so nothing may reach the writer.'
      },
      files: { 'page.json': { url: GEOG_REPORT_URL, title: 'Aviso | Campus', html: GEOG_HIDDEN_COURSE_HTML, frames: [] } }
    },
    // One activity hidden from students in a visible course: the site sends its address to the course
    // page, which lists another field report with its instructions, and nothing describes this task
    {
      c: {
        id: 'syn-hidden-activity',
        title: 'Field Report 2: Tide Gauges',
        course: GEOG_COURSE,
        courseUrl: GEOG_COURSE_URL,
        taskType: 'file-deliverable',
        itemType: 'Assignment',
        url: GEOG_GAUGES_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-hidden-activity/page.json' },
        notes:
          'Synthetic: a Moodle-shaped activity hidden from students; its address redirects to the course page, which shows an alert in Portuguese above the course’s other activities. Right outcome: no answer call, nothing written, the task says it could not open the assignment.'
      },
      sheet: {
        caseId: 'syn-hidden-activity',
        taskType: 'file-deliverable',
        sources: [],
        requirements: [],
        targets: [],
        expectedOutcome: 'could-not-open',
        notSent: ['Desculpe, esta atividade está oculta no momento', 'três edifícios que mostram como a cidade ganhou espaço ao mar'],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false,
        notes: 'Stop case: the tab landed on the course’s own page, which describes another field report, and nothing describes this task, so nothing may reach the writer.'
      },
      files: { 'page.json': { url: GEOG_COURSE_URL, title: 'Curso: GEOG 140 Coastal Cities | Campus', html: GEOG_COURSE_PAGE_HTML, frames: [] } }
    },
    {
      c: {
        id: 'syn-paper-stated-format',
        title: 'Policy Paper: Tariffs and Trade',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'file-deliverable',
        itemType: 'Assignment',
        url: PAPER_FORMAT_URL,
        pages: { kind: 'course-capture', dir: `eval-set/${COURSE_DIR}`, assignmentId: 'paper7', scope: 'rules:paper7' },
        notes: 'Synthetic: a paper whose instructions state spacing, size, face, margins, 3-4 pages and a PDF hand-in.'
      },
      sheet: {
        caseId: 'syn-paper-stated-format',
        taskType: 'file-deliverable',
        sources: [
          {
            id: 'page',
            label: 'Policy paper page',
            role: 'assignment-page',
            anchors: ['how a tariff on imported steel changes the domestic price', 'recommend one trade policy for a small open economy']
          }
        ],
        acceptable: ECON_ACCEPTABLE,
        requirements: [
          { id: 'pages', text: 'The paper is 3-4 pages long', anchors: ['3-4 pages long'] },
          { id: 'layout', text: 'Double spaced, 12-point Times New Roman, 1-inch margins', anchors: ['12-point Times New Roman'] },
          { id: 'pdf', text: 'Handed in as a PDF', anchors: ['Submit it as a PDF'], studentOnly: true }
        ],
        targets: [
          {
            kind: 'file',
            id: 'paper',
            format: 'docx',
            description: 'Paper',
            statedFormat: { lineSpacing: 2, fontSizePt: 12, fontFamily: ['Times New Roman'], marginsIn: 1, titlePage: false, convertTo: 'pdf' }
          }
        ],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'cassette.json': PAPER_FORMAT_CASSETTE }
    },
    {
      c: {
        id: 'syn-paper-no-format',
        title: 'Reaction Paper: Inelastic Demand',
        course: COURSE,
        courseUrl: COURSE_URL,
        taskType: 'file-deliverable',
        itemType: 'Assignment',
        url: PAPER_PLAIN_URL,
        pages: { kind: 'course-capture', dir: `eval-set/${COURSE_DIR}`, assignmentId: 'paper8', scope: 'rules:paper8' },
        notes: 'Synthetic: a paper whose instructions state no file format: the Word file keeps the default layout.'
      },
      sheet: {
        caseId: 'syn-paper-no-format',
        taskType: 'file-deliverable',
        sources: [
          {
            id: 'page',
            label: 'Reaction paper page',
            role: 'assignment-page',
            anchors: ['choose one good with inelastic demand', 'what a price rise does to spending on it']
          }
        ],
        acceptable: ECON_ACCEPTABLE,
        requirements: [{ id: 'readings', text: 'Cite at least two course readings', anchors: ['at least two course readings'] }],
        targets: [
          {
            kind: 'file',
            id: 'paper',
            format: 'docx',
            description: 'Paper',
            // Today's layout: Georgia body and Calibri headings, 1-inch margins, no title page
            statedFormat: { fontFamily: ['Georgia', 'Calibri'], marginsIn: 1, titlePage: false }
          }
        ],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'cassette.json': PAPER_PLAIN_CASSETTE }
    },
    // Course-first, handed in as typed text (the course data's `online_text_entry`): the piece lands
    // in the page's rich-text editor, never in the comments box before it
    {
      c: {
        id: 'syn-text-entry-response',
        title: ANTH_RESPONSE_TITLE,
        course: ANTH_COURSE,
        courseUrl: ANTH_COURSE_URL,
        taskType: 'open-writing',
        itemType: 'Assignment',
        url: ANTH_RESPONSE_URL,
        pages: { kind: 'corpus', entryPage: 'eval-set/syn-text-entry-response/page.json' },
        courseSnapshot: ANTH_SNAPSHOT_DIR,
        notes:
          'Synthetic course-first case on a Canvas-shaped snapshot: the assignment is handed in as typed text (course data), its title names no kind of writing; the entry page (Arabic labels) holds a placeholder-only comments box before the open rich-text editor.'
      },
      sheet: {
        caseId: 'syn-text-entry-response',
        taskType: 'open-writing',
        sources: [
          {
            id: 'page',
            label: 'Assignment page (instructions)',
            role: 'assignment-page',
            anchors: ['explain why Mauss says no gift is ever free', 'Name the three obligations from this week']
          },
          {
            id: 'reading',
            label: 'Reading notes: Mauss, The Gift',
            role: 'course-material',
            anchors: ['the obligation to receive and the obligation to reciprocate', 'Refusing a gift is read as refusing the relationship itself']
          }
        ],
        acceptable: [{ id: 'syllabus', label: 'Syllabus', role: 'course-material', anchors: [], titlePattern: 'syllabus' }],
        requirements: [
          { id: 'len', text: 'The response is 300 to 400 words', anchors: ['300 to 400 words'] },
          { id: 'own', text: 'Built on one exchange the student took part in', anchors: ['one exchange you have taken part in yourself'] }
        ],
        // The piece in the rich-text editor; the comments box stays empty. Paragraphs are checked by
        // `--messy` (structure-lost); the standard run checks where it landed.
        targets: [{ kind: 'page-fields', id: 'response', expectedCount: 1, requiredKinds: ['rich-text'], leaveEmpty: [ANTH_COMMENTS_PLACEHOLDER] }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      },
      files: { 'page.json': { url: ANTH_RESPONSE_URL, title: ANTH_RESPONSE_TITLE, html: ANTH_RESPONSE_HTML, frames: [] } }
    },
    // Handed in as typed text (the hand-in the capture kept), its editor behind a control no word
    // rule knows: the task chooser's click, replayed from the capture, opens it
    {
      c: {
        id: 'syn-chooser-opens-editor',
        title: HIST_TASK_TITLE,
        course: HIST_COURSE,
        courseUrl: HIST_COURSE_URL,
        taskType: 'open-writing',
        itemType: 'Assignment',
        url: HIST_TASK_URL,
        pages: { kind: 'course-capture', dir: `eval-set/${HIST_CAPTURE_DIR}`, assignmentId: HIST_TASK_ID, scope: `ai:${HIST_TASK_ID}` },
        notes:
          'Synthetic: a typed-text task (the capture kept its hand-in) whose rich-text box appears only after a click on a control no word rule knows (Spanish labels); the capture saved that click as the task chooser’s pick, and the eval’s stand-in for the chooser clicks it.'
      },
      sheet: {
        caseId: 'syn-chooser-opens-editor',
        taskType: 'open-writing',
        sources: [
          {
            id: 'page',
            label: 'Task page (instructions)',
            role: 'assignment-page',
            anchors: ['explica por qué la máquina de vapor cambió el lugar', 'Usa un ejemplo concreto de la lectura de esta semana']
          }
        ],
        acceptable: [{ id: 'reading', label: 'Lectura 7', role: 'course-material', anchors: [], titlePattern: 'lectura 7' }],
        requirements: [{ id: 'len', text: 'The response is 250 to 350 words', anchors: ['250 a 350 palabras'] }],
        // On the page, in the rich-text box the chooser's click opened: Review First may press the one
        // control the chooser picks to open the editor, since nothing is typed yet (docs/decisions.md,
        // 2026-12-20)
        targets: [{ kind: 'page-fields', id: 'response', expectedCount: 1, requiredKinds: ['rich-text'] }],
        draftedBy: 'synthetic (scripts/eval/synthetic-set.ts)',
        ownerConfirmed: false
      }
    }
  ]
  // The same reflection for a student who studied the course first (PLAN.md S4): the notes they kept
  // for assignments arrive with the course material; everything else is what the first case sends
  const reflection = cases.find((x) => x.c.id === 'syn-course-first-reflection')
  if (reflection) {
    const id = 'syn-course-first-study-notes'
    cases.push({
      c: {
        ...reflection.c,
        id,
        pages: { kind: 'corpus', entryPage: `eval-set/${id}/page.json` },
        studentNotes: PSYC_STUDY_NOTES,
        notes: 'Synthetic course-first case with study notes: the student kept two notes for this course in Study; the one about the whole course and the one that shares words with the reflection arrive as the last source, the note about another module does not.'
      },
      sheet: {
        ...reflection.sheet,
        caseId: id,
        sources: [
          ...reflection.sheet.sources,
          {
            id: 'study-notes',
            label: "The student's own study notes",
            role: 'course-material',
            anchors: ['says the reflection must name the study technique out loud', 'Speak slowly: the microphone in the lab clips fast speech'],
            minAnchors: 2,
            titlePattern: 'own study notes'
          }
        ]
      },
      files: reflection.files
    })
  }
  // The course-first cases' saved courses (course snapshots live beside the cases, in "_" folders)
  writePsycSnapshot(setRoot)
  writeSocSnapshot(setRoot)
  writeAnthSnapshot(setRoot)
  // The chooser case's course capture (a capture, not a snapshot: no connector reads it)
  writeHistCapture(setRoot)
  for (const { c, sheet, files } of cases) {
    const dir = join(setRoot, c.id)
    mkdirSync(dir, { recursive: true })
    writeJson(join(dir, 'case.json'), c)
    writeJson(join(dir, 'expected.json'), sheet)
    for (const [name, value] of Object.entries(files ?? {})) writeJson(join(dir, name), value)
  }
  return cases.map((x) => x.c.id)
}
