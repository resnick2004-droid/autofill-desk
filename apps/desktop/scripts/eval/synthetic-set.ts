/**
 * Synthetic eval set (docs/quality/process.md §0): five invented cases on an invented course, in the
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
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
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
const DELIVERABLE_URL = `${HOST}/course/econ210/dropbox/final-project`

const DISCUSSION_BODY =
  '<section><h2>Prompt</h2><p>Using the Unit 6 lecture, explain one market failure in your own words and propose one policy that would correct it.</p>' +
  '<p>Your initial post should be at least 250 words. Then reply to two classmates and ask each of them a follow-up question.</p></section>' +
  '<p>This topic is locked until you post. Posts are due Sunday at 11:59 PM.</p>'

const DELIVERABLE_BODY =
  '<section><h2>Instructions</h2><p>Prepare a slide presentation and a short paper on tariffs and trade policy for a small open economy.</p>' +
  '<p>Read the Final Project Rubric in the course content before you start. Present your slides in class during week 12.</p></section>' +
  '<form><label for="sub">Submission file</label><input type="file" id="sub" name="submission"><label for="cm">Comments</label><textarea id="cm" name="comments"></textarea><button type="button">Submit</button></form>'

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

function writeJson(path: string, value: unknown): void {
  writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`)
}

/** Writes the synthetic set under `setRoot` (an `eval-set` folder; its parent plays the app data folder). */
export function writeSyntheticSet(setRoot: string): string[] {
  mkdirSync(setRoot, { recursive: true })
  // Shared course capture (paths in case files are relative to the parent of the set, like userData)
  const store = new CourseCaptureStore(join(setRoot, COURSE_DIR), {
    course: COURSE,
    courseUrl: COURSE_URL,
    assignments: [
      { id: 'disc61', title: 'Unit 6 Discussion: Market Failure', url: DISCUSSION_URL, itemType: 'Discussion', isDeliverable: false },
      { id: 'final', title: 'Final Project: Trade Policy Presentation and Paper', url: DELIVERABLE_URL, itemType: 'Assignment', isDeliverable: true },
      { id: 'disc62', title: 'Unit 5 Discussion: Elasticity', url: DISCUSSION2_URL, itemType: 'Discussion', isDeliverable: false }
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
    }
  ]
  for (const { c, sheet, files } of cases) {
    const dir = join(setRoot, c.id)
    mkdirSync(dir, { recursive: true })
    writeJson(join(dir, 'case.json'), c)
    writeJson(join(dir, 'expected.json'), sheet)
    for (const [name, value] of Object.entries(files ?? {})) writeJson(join(dir, name), value)
  }
  return cases.map((x) => x.c.id)
}
