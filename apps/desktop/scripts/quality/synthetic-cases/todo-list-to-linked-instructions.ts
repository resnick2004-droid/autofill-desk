/**
 * Synthetic case (invented, generic — no real school, course or student): a weekly to-do list whose
 * final-project entry is a presentation. The spec is a cloud-document "instructions" link that only
 * the unit's guidelines page carries, inside a same-origin content frame. Universal patterns covered:
 * self-tracking checkboxes (never ticked), to-do list → deliverable, numbered material ("Unit 5")
 * leading to a content page, linked instruction document inside an iframe, honest status.
 */
import type { DeliverableBlueprint } from '../../../electron/services/autofill/portal/deliver/deliverable-engine'
import type { QualityCase } from '../../../electron/services/autofill/quality/case-file'
import type { CorpusPage } from '../case-replay'

const ORIGIN = 'https://lms.example.edu'
const COURSE = 'BIO 210: Field Ecology'

const nav = `<nav aria-label="Course">
  <a href="/course/42/home">${COURSE}</a>
  <a href="/course/42/content">Content</a>
  <a href="/course/42/grades">Grades</a>
  <a href="/course/42/classlist">Classlist</a>
</nav>`

const todoPage: CorpusPage = {
  url: `${ORIGIN}/course/42/checklist/view?list=7`,
  title: `Unit 5 To-Do List - ${COURSE}`,
  html: `<!DOCTYPE html><html><head><title>Unit 5 To-Do List - ${COURSE}</title></head><body>
${nav}
<main>
  <h1>Unit 5 To-Do List</h1>
  <p>Track your progress for Unit 5. Due Friday at 11:59 PM.</p>
  <ul>
    <li><label><input type="checkbox" id="todo-1" name="todo-1"> Watch the Unit 5 lecture video</label></li>
    <li><label><input type="checkbox" id="todo-2" name="todo-2"> Read the Unit 5 project guidelines</label></li>
    <li><label><input type="checkbox" id="todo-3" name="todo-3"> Submit your final project presentation slides</label></li>
  </ul>
  <button type="button">Save progress</button>
</main>
</body></html>`,
  capture: { title: 'Final Project Presentation' }
}

const guidelinesFrameUrl = `${ORIGIN}/content/enforced/42/unit5-guidelines.html`
const guidelinesPage: CorpusPage = {
  url: `${ORIGIN}/course/42/content/topic/501/view`,
  title: `Unit 5: Project Guidelines - ${COURSE}`,
  html: `<!DOCTYPE html><html><head><title>Unit 5: Project Guidelines - ${COURSE}</title></head><body>
${nav}
<main>
  <h1>Unit 5: Project Guidelines</h1>
  <iframe src="/content/enforced/42/unit5-guidelines.html" title="Unit 5: Project Guidelines" width="900" height="500"></iframe>
  <a href="/course/42/content/topic/502/view">Unit 6: Reflection Journal</a>
</main>
</body></html>`,
  frames: [
    {
      i: 0,
      url: guidelinesFrameUrl,
      html: `<!DOCTYPE html><html><head><title>Unit 5 guidelines</title></head><body>
<h2>Final project</h2>
<p>Your group presents a field survey of one local habitat. Everything you need is in the documents below.</p>
<ul>
  <li><a href="https://video.example.org/watch?v=unit5-overview">Final Project Overview Video</a></li>
  <li><a href="https://docs.google.com/document/d/1SyntheticExampleInstructionsDoc/edit">Final Project Instructions</a></li>
  <li><a href="/course/42/content/topic/499/view">Unit 4: Sampling Methods</a></li>
</ul>
</body></html>`
    }
  ]
}

const blueprint: DeliverableBlueprint = {
  title: 'Habitat Survey of a Coastal Wetland',
  subtitle: `${COURSE} — Final Project`,
  kind: 'presentation',
  slides: [
    {
      heading: 'Why this wetland matters',
      bullets: ['Nursery habitat for juvenile fish', 'Buffers storm surge for the neighbourhood behind it'],
      speakerNotes: 'Open with the two services the wetland provides and why our group picked it.'
    },
    {
      heading: 'How we sampled',
      bullets: ['Four transects, ten quadrats each', 'Species counts recorded at low tide'],
      speakerNotes: 'Explain the transect method from Unit 4 and how we kept counts comparable.'
    },
    {
      heading: 'What we found',
      bullets: ['Native sedge cover fell toward the road edge', 'Invasive grass dominated the two inland quadrats'],
      speakerNotes: 'Walk through the gradient and what it suggests about runoff.'
    }
  ],
  sections: [],
  citations: ['Unit 5: Project Guidelines'],
  humanStepsRemaining: ['Review the slides, then present them to the class.']
}

const caseFile: QualityCase = {
  id: 'synthetic-todo-list-linked-instructions',
  title: 'Final project presentation reached through a weekly to-do list',
  course: COURSE,
  taskType: 'presentation',
  entryPage: 'unit5-todo.json',
  extraPages: ['unit5-guidelines.json'],
  itemTitle: 'Final Project Presentation',
  expectations: {
    classify: {
      taskType: 'presentation',
      isDeliverable: true,
      deliverableKind: ['presentation', 'mixed'],
      todoList: true,
      untouchedControls: 3
    },
    ground: {
      mustFind: [
        {
          label: 'Final Project Instructions',
          pattern: '^final project instructions',
          linkedFrom: 'unit5-guidelines.json',
          hops: [{ page: 'unit5-guidelines.json', linkText: 'Unit 5: Project Guidelines' }]
        }
      ]
    },
    status: { status: 'ready-review' }
  },
  notes: 'Synthetic regression case for the to-do list → linked instructions pattern.'
}

export const todoListToLinkedInstructions = {
  case: caseFile,
  pages: { 'unit5-todo.json': todoPage, 'unit5-guidelines.json': guidelinesPage } as Record<string, CorpusPage>,
  blueprint
}
