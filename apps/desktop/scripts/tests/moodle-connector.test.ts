/**
 * Moodle read-only course connector (portal/course/connectors/moodle.ts + moodle-pages.ts, R2
 * contract, plan row F2). An invented site under a path prefix and an invented course, served from
 * an in-memory map of small hand-written pages modelled on Moodle 5.0's markup: zero network.
 * Checks the address shape it serves, the tree (sections in order, kinds, a label folded into its
 * section, a folder's files, an activity shown without a link hidden, a module type it does not know
 * never fetched), dates from the calendar's month and day views, the student's state of assignments
 * and quizzes, a web-address activity's outside address, reading a page / a resource (by redirect
 * and by its page) / a folder's file / a book, the exact set of requests (never `editsubmission`,
 * `startattempt`, `action=submit` or a `sesskey`; always on the course's own site root), a page
 * that is not the course's, the same course in another language, and the older markup.
 */
import assert from 'node:assert/strict'
import { applyMoodleStates, MOODLE_FORUM_MAX_DISCUSSIONS, moodleCourseFromUrl, moodleCourseSource, moodleRequestAllowed } from '../../electron/services/autofill/portal/course/connectors/moodle'
import { buildMoodleCourseTree, moodleCourseIdOfPage, moodleDiscussionUrl, moodleItemWhere, parseMoodleActivityPage, parseMoodleCoursePage, parseMoodleDiscussionPage, type MoodleActivityPage } from '../../electron/services/autofill/portal/course/connectors/moodle-pages'
import { canvasCourseSource } from '../../electron/services/autofill/portal/course/connectors/canvas'
import { d2lCourseSource } from '../../electron/services/autofill/portal/course/connectors/d2l'
import { isPortalCourseHome, isPortalStoredFile } from '../../electron/services/autofill/portal/course/connectors/portal-addresses'
import { COURSE_OF_ITEM_TRIES, courseSourceFor, courseUrlFromItems } from '../../electron/services/autofill/portal/course/course-context'
import { selectForAssignment } from '../../electron/services/autofill/portal/course/course-select'
import type { CourseDueItem, CourseNode, CourseSourceContext, CourseTree, DocumentReader, PortalFetch, PortalFetchResult } from '../../electron/services/autofill/portal/course/course-source'
import type { TestSuite } from './suites'

const ORIGIN = 'https://campus.example.edu'
const BASE = `${ORIGIN}/lms`
const CID = '57'
const COURSE = { name: 'Invented Botany 120', courseUrl: `${BASE}/course/view.php?id=${CID}` }
const MOD = (type: string, cmid: number | string): string => `${BASE}/mod/${type}/view.php?id=${cmid}`
const FILE = (rest: string): string => `${BASE}/pluginfile.php/${rest}`
const MONTH = (time?: string): string => `${BASE}/calendar/view.php?view=month&course=${CID}${time ? `&time=${time}` : ''}`
const DAY = (ts: string): string => `${BASE}/calendar/view.php?view=day&time=${ts}&course=${CID}`

// ── Words: every one of them may change (another language) without changing anything read ─────

interface Words {
  general: string
  unit1: string
  unit2: string
  unit1Summary: string
  board: string
  outline: string
  notes: string
  reading: string
  clip: string
  handout: string
  label: string
  intro: (n: string) => string
  a410: string
  a411: string
  a412: string
  a413: string
  a414: string
  a415: string
  forum: string
  quizOpen: string
  quizDone: string
  folder: string
  url: string
  lesson: string
  tool: string
  checklist: string
  book: string
  typeWords: Record<string, string>
  submitted: string
  draft: string
  nothing: string
  overdue: string
  addSubmission: string
  attempt: string
  review: string
  restricted: string
  due: string
  closes: string
  rubricTitle: string
  criterion: string
  levelLow: string
  levelHigh: string
  pageBody: string
  modified: string
  chapter1: string
  chapter2: string
}

const EN: Words = {
  general: 'General',
  unit1: 'Unit 1: Roots',
  unit2: 'Unit 2: Leaves',
  unit1Summary: 'This unit is about roots and water.',
  board: 'Class board',
  outline: 'Course outline',
  notes: 'Unit 1 Notes',
  reading: 'Root Systems - Abara (8 pp)',
  clip: 'Lab clip',
  handout: 'Field Handout',
  label: 'Bring a soil sample on Monday.',
  intro: (n) => `Instructions for ${n}.`,
  a410: 'Check-in',
  a411: 'Reading Notes',
  a412: 'Lab Report',
  a413: 'Old Reflection',
  a414: 'Final Paper',
  a415: 'Locked Essay',
  forum: 'Discussion: roots',
  quizOpen: 'Quiz 2',
  quizDone: 'Quiz 1',
  folder: 'Unit 2 Extras',
  url: 'Coast map (outside site)',
  lesson: 'Interactive lesson',
  tool: 'Homework platform',
  checklist: 'My progress',
  book: 'Field Guide',
  typeWords: { page: 'Page', resource: 'File', assign: 'Assignment', forum: 'Forum', quiz: 'Quiz', folder: 'Folder', url: 'URL', lesson: 'Lesson', lti: 'External tool', checklist: 'Checklist', book: 'Book' },
  submitted: 'Submitted for grading',
  draft: 'Draft (not submitted)',
  nothing: 'No submissions have been made yet',
  overdue: 'Assignment is overdue by: 3 days',
  addSubmission: 'Add submission',
  attempt: 'Attempt quiz',
  review: 'Review',
  restricted: 'Not available unless: you finish Unit 1',
  due: 'Due:',
  closes: 'Closes:',
  rubricTitle: 'How the paper is marked',
  criterion: 'Argument',
  levelLow: 'No position',
  levelHigh: 'Clear and defended',
  pageBody: 'Roots take up water through root hairs.',
  modified: 'Last modified: Sunday, 1 March 2026',
  chapter1: 'Chapter one: trees.',
  chapter2: 'Chapter two: grasses.'
}

const PT: Words = {
  general: 'Geral',
  unit1: 'Unidade 1: Raízes',
  unit2: 'Unidade 2: Folhas',
  unit1Summary: 'Esta unidade trata de raízes e água.',
  board: 'Mural da turma',
  outline: 'Plano do curso',
  notes: 'Notas da unidade 1',
  reading: 'Sistemas radiculares - Abara (8 pp)',
  clip: 'Vídeo do laboratório',
  handout: 'Guia de campo',
  label: 'Tragam uma amostra de solo na segunda.',
  intro: (n) => `Instruções para ${n}.`,
  a410: 'Apresentação',
  a411: 'Notas de leitura',
  a412: 'Relatório',
  a413: 'Reflexão antiga',
  a414: 'Trabalho final',
  a415: 'Ensaio bloqueado',
  forum: 'Fórum: raízes',
  quizOpen: 'Questionário 2',
  quizDone: 'Questionário 1',
  folder: 'Extras da unidade 2',
  url: 'Mapa da costa (site externo)',
  lesson: 'Lição interativa',
  tool: 'Plataforma de exercícios',
  checklist: 'Meu progresso',
  book: 'Guia de campo (livro)',
  typeWords: { page: 'Página', resource: 'Arquivo', assign: 'Tarefa', forum: 'Fórum', quiz: 'Questionário', folder: 'Pasta', url: 'URL', lesson: 'Lição', lti: 'Ferramenta externa', checklist: 'Lista', book: 'Livro' },
  submitted: 'Enviado para avaliação',
  draft: 'Rascunho (não enviado)',
  nothing: 'Nenhum envio foi feito ainda',
  overdue: 'A tarefa está atrasada em: 3 dias',
  addSubmission: 'Adicionar envio',
  attempt: 'Tentar responder',
  review: 'Revisão',
  restricted: 'Não disponível a menos que: conclua a unidade 1',
  due: 'Data de entrega:',
  closes: 'Fecha:',
  rubricTitle: 'Como o trabalho é avaliado',
  criterion: 'Argumento',
  levelLow: 'Sem posição',
  levelHigh: 'Clara e defendida',
  pageBody: 'As raízes absorvem água pelos pelos radiculares.',
  modified: 'Última modificação: domingo, 1 março 2026',
  chapter1: 'Capítulo um: árvores.',
  chapter2: 'Capítulo dois: gramíneas.'
}

// ── Pages ──────────────────────────────────────────────────────────────────────────────────────

function page(bodyId: string, bodyClass: string, regionMain: string): string {
  return `<!DOCTYPE html><html lang="x"><head><title>t</title></head><body id="${bodyId}" class="path-x ${bodyClass}"><nav><a href="${BASE}/my/">My</a></nav><div id="page"><div id="region-main">${regionMain}</div></div></body></html>`
}

interface CmOpts {
  link?: boolean
  icon?: string
  alt?: string
  restricted?: boolean
}

function cm(L: Words, cmid: number, type: string, name: string, o: CmOpts = {}): string {
  const icon = o.icon ? `${BASE}/theme/image.php/boost/core/170/f/${o.icon}?filtericon=1` : `${BASE}/theme/image.php/boost/${type}/170/monologo?filtericon=1`
  const name_ = type === 'label' ? '' : `<span class="instancename">${name} <span class="accesshide">${L.typeWords[type] ?? ''}</span></span>`
  const title =
    type === 'label'
      ? ''
      : o.link === false
        ? `<div class="activityname">${name_}</div>`
        : `<div class="activityname"><a href="${MOD(type, cmid)}" class=" aalink stretched-link">${name_}</a></div>`
  return `<li class="activity ${type} modtype_${type} hasinfo" id="module-${cmid}" data-for="cmitem" data-id="${cmid}">
    <div class="activity-item focus-control" data-activityname="${name}" data-region="activity-card">
      <div class="bulkselect d-none"><input type="checkbox" data-id="${cmid}" data-action="toggleSelectionCm"></div>
      <div class="activity-grid"><div class="activity-icon"><img src="${icon}" class="activityicon" alt=""></div>
      ${title}
      ${o.alt ? `<div class="activity-altcontent text-break"><div class="no-overflow">${o.alt}</div></div>` : ''}
      ${o.restricted ? `<div class="availabilityinfo">${L.restricted}</div>` : ''}
      </div>
    </div>
  </li>`
}

function section(L: Words, dataId: number, num: number, name: string, items: string[], summary = ''): string {
  return `<li id="section-${num}" class="section course-section main clearfix" data-sectionid="${num}" data-for="section" data-id="${dataId}" data-number="${num}" data-sectionname="${name}">
    <div class="section-item"><div class="course-section-header d-flex" data-for="section_title">
      <a role="button" data-bs-toggle="collapse" href="#coursecontentcollapseid${dataId}" aria-expanded="true">${L.general === 'General' ? 'Collapse' : 'Recolher'}</a>
      <h3 class="h4 sectionname" data-for="section_title"><a href="${BASE}/course/section.php?id=${dataId}">${name}</a></h3></div>
      <div class="content"><div data-for="sectioninfo">${summary ? `<div class="summarytext"><div class="no-overflow">${summary}</div></div>` : ''}<div class="section_availability"></div></div>
      <ul class="section m-0 p-0" data-for="cmlist">${items.join('\n')}</ul></div></div>
  </li>`
}

function coursePage(L: Words): string {
  const s0 = section(L, 301, 0, L.general, [cm(L, 401, 'page', L.outline)])
  const s1 = section(
    L,
    302,
    1,
    L.unit1,
    [
      cm(L, 402, 'page', L.notes),
      cm(L, 403, 'resource', L.reading, { icon: 'pdf' }),
      cm(L, 404, 'resource', L.clip, { icon: 'video' }),
      // A label: its text sits on the course page. It also links to an edit form, which is never requested
      cm(L, 405, 'label', '', { alt: `<p>${L.label} <a href="${MOD('assign', 411)}&amp;action=editsubmission">x</a></p>` }),
      cm(L, 406, 'resource', L.handout, { icon: 'pdf' }),
      cm(L, 410, 'assign', L.a410),
      cm(L, 411, 'assign', L.a411),
      cm(L, 412, 'assign', L.a412),
      cm(L, 413, 'assign', L.a413),
      cm(L, 414, 'assign', L.a414),
      cm(L, 415, 'assign', L.a415, { link: false, restricted: true }),
      cm(L, 420, 'forum', L.forum),
      cm(L, 430, 'quiz', L.quizOpen),
      cm(L, 431, 'quiz', L.quizDone)
    ],
    `<p>${L.unit1Summary} <a href="https://boards.example.org/b/77">${L.board}</a></p>`
  )
  const s2 = section(L, 303, 2, L.unit2, [
    cm(L, 440, 'folder', L.folder),
    cm(L, 450, 'url', L.url),
    cm(L, 460, 'lesson', L.lesson),
    cm(L, 470, 'lti', L.tool),
    cm(L, 480, 'checklist', L.checklist),
    cm(L, 490, 'book', L.book)
  ])
  return page(
    'page-course-view-topics',
    `format-topics path-course path-course-view course-${CID} context-90`,
    `<div role="main"><div class="course-content"><ul class="topics">${s0}${s1}${s2}</ul></div></div>`
  )
}

function activity(L: Words, type: string, cmid: number, name: string, intro: string, main: string, dateLine = ''): string {
  return page(
    `page-mod-${type}-view`,
    `path-mod path-mod-${type} course-${CID} context-${cmid + 100} cmid-${cmid} cm-type-${type}`,
    `<div class="activity-header" data-for="page-activity-header"><span class="visually-hidden">x</span>
       <div data-region="activity-information" data-activityname="${name}" class="activity-information">
         ${dateLine ? `<div data-region="activity-dates" class="activity-dates"><div><strong>${L.due}</strong> ${dateLine}</div></div>` : ''}
       </div>
       ${intro ? `<div class="activity-description" id="intro">${intro}</div>` : ''}
     </div>
     <div role="main">${main}</div>`
  )
}

const editForm = (L: Words, cmid: number): string =>
  `<div class="singlebutton"><form method="get" action="${BASE}/mod/assign/view.php"><input type="hidden" name="id" value="${cmid}"><input type="hidden" name="action" value="editsubmission"><button type="submit" class="btn btn-primary">${L.addSubmission}</button></form></div>`

const statusTable = (rows: string): string =>
  `<div class="submissionstatustable"><h3>x</h3><div class="box submissionsummarytable"><table class="generaltable"><tbody>${rows}</tbody></table></div></div>`

function assignPages(L: Words): Record<number, string> {
  const intro = (n: string): string => `<div class="box generalbox"><div class="no-overflow"><p>${L.intro(n)}</p></div></div>`
  return {
    410: activity(
      L,
      'assign',
      410,
      L.a410,
      intro(L.a410),
      statusTable(
        `<tr><th>s</th><td class="submissionstatussubmitted cell c1 lastcol">${L.submitted}</td></tr>
         <tr><th>t</th><td class="latesubmission cell">late</td></tr>
         <tr><th>o</th><td class="cell"><div class="box plugincontentsummary summary_assignsubmission_onlinetext_9"><div class="no-overflow">text</div></div></td></tr>
         <tr><th>f</th><td class="cell"><div class="box plugincontentsummary summary_assignsubmission_file_9"></div></td></tr>
         <tr><th>c</th><td class="cell"><div class="box plugincontentsummary summary_assignsubmission_comments_9"></div></td></tr>`
      ),
      '1 January 2020'
    ),
    411: activity(L, 'assign', 411, L.a411, intro(L.a411), editForm(L, 411) + statusTable(`<tr><th>s</th><td class="submissionstatusdraft cell c1">${L.draft}</td></tr>`)),
    412: activity(
      L,
      'assign',
      412,
      L.a412,
      intro(L.a412),
      editForm(L, 412) + statusTable(`<tr><th>s</th><td class="cell c1">${L.nothing}</td></tr><tr><th>t</th><td class="overdue cell c1">${L.overdue}</td></tr>`)
    ),
    413: activity(L, 'assign', 413, L.a413, intro(L.a413), statusTable(`<tr><th>s</th><td class="cell c1">${L.nothing}</td></tr>`)),
    414: activity(
      L,
      'assign',
      414,
      L.a414,
      `<div class="box generalbox"><div class="no-overflow"><p>${L.intro(L.a414)} <a href="${MOD('resource', 403)}">${L.reading}</a>
         <a href="${BASE}/mod/quiz/startattempt.php?cmid=430&amp;sesskey=x0">q</a></p></div></div>
       <div id="assign_files_tree1"><ul><li><img src="${BASE}/theme/image.php/boost/core/170/f/pdf" alt=""><a href="${FILE('91/mod_assign/introattachment/0/Paper%20Guide.pdf')}?forcedownload=1">Paper Guide.pdf</a></li></ul></div>`,
      editForm(L, 414) +
        statusTable(`<tr><th>s</th><td class="cell c1">${L.nothing}</td></tr><tr><th>t</th><td class="timeremaining cell c1">5</td></tr>`) +
        `<h4>x</h4><div class="box gradingform_rubric-description">${L.rubricTitle}</div>
         <div id="rubric-rubric" class="gradingform_rubric editor preview"><table class="criteria">
           <tr class="criterion first even" id="rubric-criteria-4"><td class="description">${L.criterion}</td><td class="levels"><table role="none"><tr role="list">
             <td class="level first"><div class="level-wrapper"><div class="definition">${L.levelLow}</div><div class="score"><span class="scorevalue">0</span></div></div></td>
             <td class="level last"><div class="level-wrapper"><div class="definition">${L.levelHigh}</div><div class="score"><span class="scorevalue">40</span></div></div></td>
           </tr></table></td></tr></table></div>`
    )
  }
}

function otherPages(L: Words): Record<string, string> {
  const intro = (t: string): string => `<div class="no-overflow"><p>${t}</p></div>`
  return {
    forum: activity(
      L,
      'forum',
      420,
      L.forum,
      intro(L.intro(L.forum)),
      `<div class="tertiary-navigation"><form action="${BASE}/mod/forum/search.php" method="get"><input name="search"></form></div><a class="btn" href="#collapseAddForm">+</a>`
    ),
    quizOpen: activity(
      L,
      'quiz',
      430,
      L.quizOpen,
      intro(L.intro(L.quizOpen)),
      `<div class="singlebutton quizstartbuttondiv"><form method="post" action="${BASE}/mod/quiz/startattempt.php"><input type="hidden" name="cmid" value="430"><input type="hidden" name="sesskey" value="x0"><button type="submit">${L.attempt}</button></form></div><div class="box quizinfo"><p>1</p></div><div class="box quizattempt"></div>`
    ),
    quizDone: activity(
      L,
      'quiz',
      431,
      L.quizDone,
      intro(L.intro(L.quizDone)),
      `<div class="box quizinfo"><p>1</p></div><div id="feedback" class="box generalbox"><h3>0/4</h3></div>
       <ul><li><div class="card"><table class="generaltable generalbox quizreviewsummary"><tbody><tr><th>a</th><td>b</td></tr></tbody></table>
       <div class="card-body"><a href="${BASE}/mod/quiz/review.php?attempt=7&amp;cmid=431">${L.review}</a></div></div></li></ul>
       <div class="box quizattempt"><div class="continuebutton"><form method="get" action="${BASE}/course/view.php"><input type="hidden" name="id" value="${CID}"><button>x</button></form></div></div>`
    ),
    folder: activity(
      L,
      'folder',
      440,
      L.folder,
      intro(L.intro(L.folder)),
      `<div class="container-fluid"><form method="get" action="${BASE}/mod/folder/download_folder.php"><input type="hidden" name="id" value="440"><button>zip</button></form></div>
       <div class="box generalbox foldertree"><div id="folder_tree0" class="filemanager"><ul><li><div class="fp-filename-icon"><span class="fp-icon"><img src="${BASE}/theme/image.php/boost/core/170/f/folder"></span><span class="fp-filename"></span></div>
         <ul>
           <li><div class="fp-filename-icon"><span class="fp-icon"><img src="${BASE}/theme/image.php/boost/core/170/f/document"></span><span class="fp-filename"><a href="${FILE('42/mod_folder/content/3/Leaf%20Key.docx')}?forcedownload=1">Leaf Key.docx</a></span></div></li>
           <li><div class="fp-filename-icon"><span class="fp-icon"><img src="${BASE}/theme/image.php/boost/core/170/f/folder"></span><span class="fp-filename">sub</span></div>
             <ul><li><div class="fp-filename-icon"><span class="fp-icon"><img src="${BASE}/theme/image.php/boost/core/170/f/pdf"></span><span class="fp-filename"><a href="${FILE('42/mod_folder/content/3/sub/Glossary.pdf')}?forcedownload=1">Glossary.pdf</a></span></div></li></ul></li>
           <li><div class="fp-filename-icon"><span class="fp-icon"><img src="${BASE}/theme/image.php/boost/core/170/f/video"></span><span class="fp-filename"><a href="${FILE('42/mod_folder/content/3/Walkthrough.mp4')}?forcedownload=1">Walkthrough.mp4</a></span></div></li>
         </ul></li></ul></div></div>`
    ),
    url: activity(L, 'url', 450, L.url, '', `<div class="urlworkaround">${L.label} <a href="https://maps.example.org/coast">${L.url}</a></div>`),
    page: activity(
      L,
      'page',
      402,
      L.notes,
      '',
      `<div class="box generalbox center clearfix"><div class="no-overflow"><h2>${L.notes}</h2><p>${L.pageBody}</p></div></div><div class="modified">${L.modified}</div>`
    ),
    resource406: activity(
      L,
      'resource',
      406,
      L.handout,
      '',
      `<div class="resourcecontent resourcepdf"><object id="resourceobject" data="${FILE('93/mod_resource/content/2/Field%20Handout.pdf')}" type="application/pdf"></object></div><div class="resourceworkaround"><a href="${FILE('93/mod_resource/content/2/Field%20Handout.pdf')}">x</a></div>`
    ),
    book: activity(
      L,
      'book',
      490,
      L.book,
      '',
      `<div class="book_content"><p>${L.chapter1}</p></div>`
    ).replace(
      '<div id="region-main">',
      `<div class="book_toc"><ul><li><a href="${MOD('book', 490)}&amp;chapterid=1">1</a></li><li><a href="${MOD('book', 490)}&amp;chapterid=2">2</a></li></ul></div><div id="region-main">`
    ),
    bookCh2: activity(L, 'book', 490, L.book, '', `<div class="book_content"><p>${L.chapter2}</p></div>`)
  }
}

// ── The calendar ────────────────────────────────────────────────────────────────────────────────

const T = { prev: '1000100', cur: '1000200', n1: '1000300', n2: '1000400', n3: '1000500', n4: '1000600', n5: '1000700' }
const D = { d0: '1575158400', d1: '1577836800', d2: '1577923200', d9: '1578009600', d3: '4076956800' }
/** Exact event times (unix seconds). */
const E = { e413: 1575200000, e410: 1577880000, e412: 1577883600, e431: 1577887200, e411: 4077000000, e414: 4077003600, e420: 4077007200, e430: 4077010800 }
const iso = (s: number): string => new Date(s * 1000).toISOString()

function monthPage(prev: string | null, next: string | null, days: Record<string, Array<[string, number, string]>>): string {
  const nav = `<div class="calendar-controls">${prev ? `<a href="${BASE}/calendar/view.php?view=month&amp;time=${prev}&amp;course=${CID}" class="arrow_link previous" aria-label="prev"><span class="arrow_text">p</span></a>` : ''}${next ? `<a href="${BASE}/calendar/view.php?view=month&amp;time=${next}&amp;course=${CID}" class="arrow_link next"><span class="arrow_text">n</span></a>` : ''}</div>`
  const cells = Object.entries(days)
    .map(
      ([ts, evs]) =>
        `<td class="day clickable${evs.length ? ' hasevent' : ''}" data-day="1" data-day-timestamp="${ts}"><ul>${evs
          .map(
            ([type, cmid, eventType], i) =>
              `<li data-region="event-item" data-event-component="mod_${type}" data-event-eventtype="${eventType}" data-eventtype-course="1"><a data-action="view-event" data-event-id="${cmid}${i}" href="${MOD(type, cmid)}" title="t"><span class="eventname">e</span></a></li>`
          )
          .join('')}</ul></td>`
    )
    .join('')
  return page('page-calendar-view', `path-calendar course-${CID}`, `<div role="main">${nav}<table class="calendarmonth"><tbody><tr>${cells}<td class="day" data-day-timestamp="1"></td></tr></tbody></table></div>`)
}

function card(o: { type: string; cmid: number; eventType: string; at: number; course?: string; stamp?: boolean }): string {
  const when = o.stamp === false ? `<a href="${BASE}/calendar/view.php?view=day&amp;time=${o.at}">w</a>` : `<a href="${BASE}/calendar/view.php?view=day&amp;time=${o.at}"><span class="date" data-timestamp="${o.at}">w</span></a>`
  return `<div data-type="event" data-course-id="${o.course ?? CID}" data-event-id="${o.cmid}" class="event" data-event-component="mod_${o.type}" data-event-eventtype="${o.eventType}" data-eventtype-course="1">
    <div class="card"><div class="card-header"><h3 class="name">n</h3></div><div class="description card-body"><div class="row"><div class="col-11">${when}</div></div>
    <div class="row"><div class="col-11"><a href="${BASE}/course/view.php?id=${o.course ?? CID}">c</a></div></div></div>
    <div class="card-footer"><a href="${MOD(o.type, o.cmid)}" class="card-link">go</a></div></div></div>`
}

const dayPage = (cards: string[]): string => page('page-calendar-view', `path-calendar course-${CID}`, `<div role="main"><div class="eventlist">${cards.join('')}</div></div>`)

// ── The fake portal ─────────────────────────────────────────────────────────────────────────────

type Answer = { status: number; body: string | Buffer; mime?: string; finalUrl?: string }

function routes(L: Words): Record<string, Answer> {
  const html = (body: string): Answer => ({ status: 200, body, mime: 'text/html; charset=utf-8' })
  const a = assignPages(L)
  const o = otherPages(L)
  return {
    [COURSE.courseUrl]: html(coursePage(L)),
    [MOD('assign', 410)]: html(a[410]),
    [MOD('assign', 411)]: html(a[411]),
    [MOD('assign', 412)]: html(a[412]),
    [MOD('assign', 413)]: html(a[413]),
    [MOD('assign', 414)]: html(a[414]),
    [MOD('forum', 420)]: html(o.forum),
    [MOD('quiz', 430)]: html(o.quizOpen),
    [MOD('quiz', 431)]: html(o.quizDone),
    [MOD('folder', 440)]: html(o.folder),
    [`${MOD('url', 450)}&forceview=1`]: html(o.url),
    // Every lesson, tool or checklist page answers: the connector must still never ask
    [MOD('lesson', 460)]: html('<html><body class="cmid-460">attempt started</body></html>'),
    [MOD('lti', 470)]: html('<html><body class="cmid-470">launch</body></html>'),
    [MOD('checklist', 480)]: html('<html><body class="cmid-480">x</body></html>'),
    [MONTH()]: html(
      monthPage(T.prev, T.n1, {
        [D.d1]: [
          ['assign', 410, 'due'],
          ['assign', 412, 'due'],
          ['quiz', 431, 'close']
        ],
        [D.d2]: [['quiz', 430, 'open']],
        [D.d9]: [['assign', 999, 'due']]
      })
    ),
    [MONTH(T.prev)]: html(monthPage('999', T.cur, { [D.d0]: [['assign', 413, 'due']] })),
    [MONTH(T.n1)]: html(
      monthPage(T.cur, T.n2, {
        [D.d3]: [
          ['assign', 411, 'due'],
          ['assign', 414, 'due'],
          ['assign', 414, 'gradingdue'],
          ['forum', 420, 'due'],
          ['quiz', 430, 'close']
        ]
      })
    ),
    [MONTH(T.n2)]: html(monthPage(T.n1, T.n3, {})),
    [MONTH(T.n3)]: html(monthPage(T.n2, T.n4, {})),
    [MONTH(T.n4)]: html(monthPage(T.n3, T.n5, {})),
    [MONTH(T.n5)]: html(monthPage(T.n4, null, { [D.d3]: [['assign', 411, 'due']] })),
    [DAY(D.d0)]: html(dayPage([card({ type: 'assign', cmid: 413, eventType: 'due', at: E.e413 })])),
    [DAY(D.d1)]: html(
      dayPage([
        card({ type: 'assign', cmid: 410, eventType: 'due', at: E.e410 }),
        card({ type: 'assign', cmid: 412, eventType: 'due', at: E.e412 }),
        card({ type: 'quiz', cmid: 431, eventType: 'close', at: E.e431, stamp: false })
      ])
    ),
    [DAY(D.d3)]: html(
      dayPage([
        card({ type: 'assign', cmid: 414, eventType: 'due', at: 4077099999, course: '58' }),
        card({ type: 'assign', cmid: 411, eventType: 'due', at: E.e411 }),
        card({ type: 'assign', cmid: 414, eventType: 'due', at: E.e414 }),
        card({ type: 'assign', cmid: 414, eventType: 'gradingdue', at: 4077088888 }),
        card({ type: 'forum', cmid: 420, eventType: 'due', at: E.e420 }),
        card({ type: 'quiz', cmid: 430, eventType: 'open', at: 4077000001 }),
        card({ type: 'quiz', cmid: 430, eventType: 'close', at: E.e430 })
      ])
    ),
    [DAY(D.d9)]: html(dayPage([card({ type: 'assign', cmid: 999, eventType: 'due', at: 1578010000 })])),
    [DAY(D.d2)]: html(dayPage([card({ type: 'quiz', cmid: 430, eventType: 'open', at: 1577930000 })])),
    // readItem
    [MOD('page', 402)]: html(o.page),
    [MOD('resource', 403)]: { status: 200, body: Buffer.from('%PDF-reading'), mime: 'application/pdf', finalUrl: FILE('88/mod_resource/content/2/Root%20Systems.pdf') },
    [MOD('resource', 406)]: html(o.resource406),
    [FILE('93/mod_resource/content/2/Field%20Handout.pdf')]: { status: 200, body: Buffer.from('%PDF-handout'), mime: 'application/pdf' },
    [FILE('42/mod_folder/content/3/sub/Glossary.pdf')]: { status: 200, body: Buffer.from('%PDF-glossary'), mime: 'application/pdf' },
    [FILE('91/mod_assign/introattachment/0/Paper%20Guide.pdf')]: { status: 200, body: Buffer.from('%PDF-guide'), mime: 'application/pdf' },
    [MOD('book', 490)]: html(o.book),
    [`${MOD('book', 490)}&chapterid=1`]: html(o.book),
    [`${MOD('book', 490)}&chapterid=2`]: html(o.bookCh2)
  }
}

function fakeFetch(map: Record<string, Answer>): PortalFetch & { requested: string[] } {
  const requested: string[] = []
  return {
    requested,
    get: async (url: string): Promise<PortalFetchResult> => {
      requested.push(url)
      const a = map[url]
      if (!a) return { ok: false, status: 404, mime: 'text/html', bytes: Buffer.from('<html><body id="page-site-index">Not found</body></html>'), finalUrl: url }
      const bytes = Buffer.isBuffer(a.body) ? a.body : Buffer.from(a.body)
      return { ok: a.status >= 200 && a.status < 300, status: a.status, mime: a.mime ?? 'text/html', bytes, finalUrl: a.finalUrl ?? url }
    }
  }
}

const readCalls: Array<{ name: string; baseUrl?: string; text: string }> = []
const fakeReader: DocumentReader = async (bytes, nameOrMime, opts) => {
  readCalls.push({ name: nameOrMime, baseUrl: opts?.baseUrl, text: bytes.toString('utf8') })
  return { text: `TEXT OF ${nameOrMime}: ${bytes.toString('utf8')}`, quality: 'text', kind: nameOrMime === 'text/html' ? 'html' : 'pdf', byteLength: bytes.length }
}

function ctxFor(fetch: PortalFetch, logs: string[] = [], signal = new AbortController().signal): CourseSourceContext {
  return { fetch, readDocument: fakeReader, signal, onLog: (level, msg) => logs.push(`${level} ${msg}`) }
}

const byId = (tree: CourseTree, id: string): CourseNode => {
  const n = tree.nodes.find((x) => x.id === id)
  assert.ok(n, `node ${id}`)
  return n
}
const childrenIds = (tree: CourseTree, parentId: string | null): string[] => tree.nodes.filter((n) => n.parentId === parentId).map((n) => n.id)

/** Never an address that opens a hand-in form, starts an attempt, carries a session key, or leaves the course's site root. */
function assertReadOnly(requested: string[]): void {
  for (const url of requested) {
    assert.ok(url.startsWith(`${BASE}/`), `on the course's own site root: ${url}`)
    assert.ok(!/editsubmission|startattempt|action=submit|sesskey/i.test(url), `never a hand-in form, an attempt or a session key: ${url}`)
    assert.ok(!/\/mod\/(lesson|lti|checklist|scorm)\//.test(url), `never a module the connector does not know to be a plain page: ${url}`)
    assert.ok(!/download_folder|review\.php|search\.php/.test(url), `nothing the pages offer beyond what is read: ${url}`)
  }
}

// ── Cases ────────────────────────────────────────────────────────────────────────────────────

function canServeCases(): void {
  for (const [u, base, id] of [
    [COURSE.courseUrl, BASE, CID],
    ['https://school.edu/course/view.php?id=5', 'https://school.edu', '5'],
    ['https://school.edu/moodle/course/view.php?id=5&section=2#module-9', 'https://school.edu/moodle', '5'],
    ['http://127.0.0.1:8080/course/view.php?id=4', 'http://127.0.0.1:8080', '4']
  ]) {
    assert.equal(moodleCourseSource.canServe(u), true, `serves ${u}`)
    assert.deepEqual(moodleCourseFromUrl(u), { base, courseId: id })
  }
  for (const u of [
    `${BASE}/course/section.php?id=302`,
    `${BASE}/course/view.php?name=BOT120`,
    `${BASE}/course/view.php?id=abc`,
    `${BASE}/mod/assign/view.php?id=410`,
    `${BASE}/xcourse/view.php?id=5`,
    `${ORIGIN}/courses/77`,
    `${ORIGIN}/d2l/home/4242`,
    'not an address',
    'ftp://campus.example.edu/course/view.php?id=5'
  ]) {
    assert.equal(moodleCourseSource.canServe(u), false, `does not serve ${u}`)
  }
  // Registered after D2L and Canvas; each portal's address goes to its own connector
  assert.equal(courseSourceFor(COURSE.courseUrl), moodleCourseSource)
  assert.equal(courseSourceFor(`${ORIGIN}/courses/77/modules`), canvasCourseSource)
  assert.equal(courseSourceFor(`${ORIGIN}/d2l/home/4242`), d2lCourseSource)
  // Its address forms for the generic readers
  assert.equal(isPortalCourseHome(COURSE.courseUrl), true)
  assert.equal(isPortalCourseHome(`${BASE}/course/view.php?foo=1&id=57`), true)
  assert.equal(isPortalCourseHome(`${BASE}/course/section.php?id=302`), false)
  assert.equal(isPortalStoredFile(FILE('42/mod_folder/content/3/Leaf%20Key.docx')), true)
  // The request rule on its own
  const allowed = (u: string): boolean => moodleRequestAllowed(BASE, u)
  assert.equal(allowed(COURSE.courseUrl), true)
  assert.equal(allowed(MOD('assign', 410)), true)
  assert.equal(allowed(`${MOD('url', 450)}&forceview=1`), true)
  assert.equal(allowed(MONTH(T.n1)), true)
  assert.equal(allowed(DAY(D.d1)), true)
  assert.equal(allowed(`${FILE('42/mod_folder/content/3/Leaf%20Key.docx')}?forcedownload=1`), true)
  for (const u of [
    `${MOD('assign', 410)}&action=editsubmission`,
    `${MOD('assign', 410)}&action=submit`,
    `${MOD('assign', 410)}&sesskey=x0`,
    `${BASE}/mod/quiz/startattempt.php?cmid=430`,
    `${BASE}/mod/quiz/review.php?attempt=7`,
    MOD('lesson', 460),
    MOD('scorm', 1),
    MOD('lti', 470),
    `${BASE}/mod/folder/download_folder.php?id=440`,
    `${BASE}/calendar/view.php?view=upcoming&course=${CID}`,
    `${BASE}/course/view.php?id=${CID}&sesskey=x0`,
    `${ORIGIN}/course/view.php?id=${CID}`,
    `https://elsewhere.example.org/lms/course/view.php?id=${CID}`
  ]) {
    assert.equal(allowed(u), false, `refused: ${u}`)
  }
}

async function fullCourseCase(): Promise<CourseTree> {
  const fetch = fakeFetch(routes(EN))
  const logs: string[] = []
  const tree = await moodleCourseSource.listCourse(COURSE, ctxFor(fetch, logs))
  assert.ok(tree, `tree read: ${logs.join(' | ')}`)
  assert.equal(tree.sourceId, 'moodle')
  assert.equal(tree.version, 1)
  assert.equal(tree.courseUrl, COURSE.courseUrl)

  // The exact requests: the course page, the information pages of the activities shown with a link,
  // six calendar months (the one before, this one, four after, each found through the page's own
  // links), and the day views of days holding a due or close event of this course
  assert.deepEqual(
    [...fetch.requested].sort(),
    [
      COURSE.courseUrl,
      MOD('assign', 410),
      MOD('assign', 411),
      MOD('assign', 412),
      MOD('assign', 413),
      MOD('assign', 414),
      MOD('forum', 420),
      MOD('quiz', 430),
      MOD('quiz', 431),
      MOD('folder', 440),
      `${MOD('url', 450)}&forceview=1`,
      MONTH(),
      MONTH(T.prev),
      MONTH(T.n1),
      MONTH(T.n2),
      MONTH(T.n3),
      MONTH(T.n4),
      DAY(D.d0),
      DAY(D.d1),
      DAY(D.d3)
    ].sort()
  )
  assertReadOnly(fetch.requested)

  // Sections in order, activities in order inside them; the label is not a node
  assert.deepEqual(childrenIds(tree, null), ['module:section-301', 'module:section-302', 'module:section-303'])
  assert.deepEqual(childrenIds(tree, 'module:section-302'), [
    'file:402',
    'file:403',
    'file:404',
    'file:406',
    'assignment:410',
    'assignment:411',
    'assignment:412',
    'assignment:413',
    'assignment:414',
    'assignment:415',
    'discussion:420',
    'quiz:430',
    'quiz:431'
  ])
  assert.deepEqual(childrenIds(tree, 'module:section-303'), ['module:440', 'link:450', 'other:460', 'tool:470', 'checklist:480', 'file:490'])
  assert.ok(!tree.nodes.some((n) => n.id.endsWith(':405')), 'a label has no node of its own')
  for (const n of tree.nodes) {
    const sibs = tree.nodes.filter((x) => x.parentId === n.parentId)
    assert.equal(sibs.indexOf(n), n.order, `order of ${n.id}`)
  }

  // Titles without Moodle's type word; sections by their own name and address
  assert.equal(byId(tree, 'file:403').title, EN.reading)
  assert.equal(byId(tree, 'module:section-302').title, EN.unit1)
  assert.equal(byId(tree, 'module:section-302').url, `${BASE}/course/section.php?id=302`)

  // The section's summary and its label's text, in order, with their links
  const unit = byId(tree, 'module:section-302')
  assert.equal(unit.description, `${EN.unit1Summary} ${EN.board}\n\n${EN.label} x`)
  assert.deepEqual(unit.descriptionLinks?.map((l) => l.href), ['https://boards.example.org/b/77', `${MOD('assign', 411)}&action=editsubmission`])

  // Kinds, addresses and what is readable
  assert.deepEqual([byId(tree, 'file:402').readable, byId(tree, 'file:402').url], [true, MOD('page', 402)])
  assert.deepEqual([byId(tree, 'file:403').readable, byId(tree, 'file:404').readable], [true, false], 'a video file is not read')
  assert.equal(byId(tree, 'file:490').readable, true, 'a book is read')
  for (const id of ['assignment:410', 'discussion:420', 'quiz:430', 'module:440', 'link:450', 'other:460', 'tool:470', 'checklist:480']) {
    assert.equal(byId(tree, id).readable, false, `${id} is not readable`)
  }
  assert.equal(byId(tree, 'other:460').url, MOD('lesson', 460), 'an unknown module keeps its address, never fetched')

  // A web-address activity: the outside address, read like an outside link
  assert.deepEqual([byId(tree, 'link:450').url, byId(tree, 'link:450').altUrls], ['https://maps.example.org/coast', [`${MOD('url', 450)}`]])

  // The folder's files, subfolders flattened, the query dropped, ids from the path (not the revision)
  assert.deepEqual(childrenIds(tree, 'module:440'), ['file:440/Leaf Key.docx', 'file:440/sub/Glossary.pdf', 'file:440/Walkthrough.mp4'])
  const gloss = byId(tree, 'file:440/sub/Glossary.pdf')
  assert.deepEqual([gloss.url, gloss.fileName, gloss.readable, gloss.title], [FILE('42/mod_folder/content/3/sub/Glossary.pdf'), 'Glossary.pdf', true, 'Glossary.pdf'])
  assert.equal(byId(tree, 'file:440/Walkthrough.mp4').readable, false)
  assert.equal(byId(tree, 'module:440').description, EN.intro(EN.folder))

  // An activity shown without a link: hidden, and its page is never asked for
  assert.equal(byId(tree, 'assignment:415').hidden, true)
  assert.ok(!fetch.requested.includes(MOD('assign', 415)))
  assert.ok(!byId(tree, 'assignment:414').hidden)

  // An assignment: its instructions, rubric, intro attachment and the links it names
  const paper = byId(tree, 'assignment:414')
  assert.ok(paper.description?.startsWith(EN.intro(EN.a414)), paper.description)
  assert.ok(paper.description?.includes(`Rubric: ${EN.rubricTitle}\n- ${EN.criterion}\n  0 pts: ${EN.levelLow}\n  40 pts: ${EN.levelHigh}`), paper.description)
  assert.ok(paper.descriptionLinks?.some((l) => l.href === MOD('resource', 403)))
  assert.deepEqual(childrenIds(tree, 'assignment:414'), ['file:414/Paper Guide.pdf'])
  assert.equal(byId(tree, 'file:414/Paper Guide.pdf').url, FILE('91/mod_assign/introattachment/0/Paper%20Guide.pdf'))
  assert.equal(byId(tree, 'discussion:420').description, EN.intro(EN.forum))

  // Hand-in types only where the page names its submission plugins (a submitted assignment)
  assert.deepEqual(byId(tree, 'assignment:410').handIn, ['text', 'file'])
  assert.equal(byId(tree, 'assignment:411').handIn, undefined)

  // Dates from the calendar: due → due date; close → due date (no due event); open / grading-due /
  // another course's event ignored; a card without a timestamp read by its day link
  assert.equal(byId(tree, 'assignment:410').dueAt, iso(E.e410))
  assert.equal(byId(tree, 'assignment:411').dueAt, iso(E.e411))
  assert.equal(byId(tree, 'assignment:413').dueAt, iso(E.e413), 'from the month before')
  assert.equal(byId(tree, 'assignment:414').dueAt, iso(E.e414), 'not another course’s card, not the grading date')
  assert.equal(byId(tree, 'discussion:420').dueAt, iso(E.e420))
  assert.equal(byId(tree, 'quiz:430').dueAt, iso(E.e430), 'the close date, not the open date')
  assert.equal(byId(tree, 'quiz:431').dueAt, iso(E.e431))
  assert.equal(byId(tree, 'file:403').dueAt, undefined)

  // Logs: titles and counts; addresses without their query
  assert.ok(logs.some((l) => /^info moodle: read "Invented Botany 120": 3 sections/.test(l)), logs.join('\n'))
  assert.ok(logs.some((l) => /^info moodle: calendar: 6 months, 3 days with due dates, 8 dated activities/.test(l)), logs.join('\n'))
  assert.ok(!logs.some((l) => l.includes('?')), `no query strings in logs: ${logs.join(' | ')}`)

  // Ids are the same on a second read
  const again = await moodleCourseSource.listCourse(COURSE, ctxFor(fakeFetch(routes(EN))))
  assert.deepEqual(again?.nodes.map((n) => n.id), tree.nodes.map((n) => n.id), 'stable ids')

  // The selection works on this tree: placed by address, the reading it links named
  const sel = selectForAssignment(tree, { title: EN.a414, url: `${MOD('assign', 414)}&action=view`, pageText: EN.intro(EN.a414), isDeliverable: true })
  assert.equal(sel.placement.nodeId, 'assignment:414')
  assert.equal(sel.placement.how, 'address')
  assert.ok(sel.picks.some((p) => p.nodeId === 'file:403'), JSON.stringify(sel.picks))
  return tree
}

async function notMoodleCases(): Promise<void> {
  // A failing course page, a sign-in page, another course's page: null, nothing more asked
  for (const [label, answer] of [
    ['500', { status: 500, body: 'error' }],
    ['sign-in', { status: 200, body: page('page-login-index', 'path-login', '<form method="post"><input type="password"></form>') }],
    ['another course', { status: 200, body: coursePage(EN).replace(`course-${CID} `, 'course-58 ') }],
    ['a file', { status: 200, body: Buffer.from('%PDF'), mime: 'application/pdf' }]
  ] as Array<[string, Answer]>) {
    const fetch = fakeFetch({ [COURSE.courseUrl]: answer })
    const logs: string[] = []
    assert.equal(await moodleCourseSource.listCourse(COURSE, ctxFor(fetch, logs)), null, `${label} → null`)
    assert.deepEqual(fetch.requested, [COURSE.courseUrl], `${label}: nothing more is asked`)
    assert.equal(logs.filter((l) => l.startsWith('warn')).length, 1, `${label}: one warning`)
  }
  // A fetch that throws never escapes; an aborted read asks nothing; another portal's address asks nothing
  const throwing: PortalFetch = {
    get: async () => {
      throw new Error('tab closed')
    }
  }
  assert.equal(await moodleCourseSource.listCourse(COURSE, ctxFor(throwing)), null)
  assert.equal(await moodleCourseSource.listDue!(COURSE, ctxFor(throwing)), null)
  const ac = new AbortController()
  ac.abort()
  const none = fakeFetch(routes(EN))
  assert.equal(await moodleCourseSource.listCourse(COURSE, ctxFor(none, [], ac.signal)), null)
  assert.equal(await moodleCourseSource.listCourse({ ...COURSE, courseUrl: `${ORIGIN}/courses/77` }, ctxFor(none)), null)
  assert.equal(none.requested.length, 0)
  // A calendar that cannot be read: the tree still comes, without dates
  const map = routes(EN)
  delete map[MONTH()]
  const logs: string[] = []
  const undated = await moodleCourseSource.listCourse(COURSE, ctxFor(fakeFetch(map), logs))
  assert.ok(undated)
  assert.equal(byId(undated, 'assignment:410').dueAt, undefined)
  assert.ok(logs.some((l) => /^warn moodle: calendar month not read \(status 404\)/.test(l)), logs.join('\n'))
}

async function readItemCases(tree: CourseTree): Promise<void> {
  const fetch = fakeFetch(routes(EN))
  const logs: string[] = []
  readCalls.length = 0
  const read = (id: string): Promise<unknown> => moodleCourseSource.readItem(tree, byId(tree, id), ctxFor(fetch, logs))

  // A page: its own content only (no activity header, no "last modified")
  const notes = (await read('file:402')) as { nodeId: string; doc: { text: string } } | null
  assert.ok(notes)
  assert.equal(notes.nodeId, 'file:402')
  const html = readCalls[readCalls.length - 1]
  assert.equal(html.name, 'text/html')
  assert.equal(html.baseUrl, MOD('page', 402))
  assert.ok(html.text.includes(EN.pageBody))
  assert.ok(!html.text.includes(EN.modified) && !html.text.includes('activity-information') && !html.text.includes('<nav'), html.text)

  // A resource Moodle answers with the file itself (a redirect): read under the file's own name
  const reading = (await read('file:403')) as { doc: { text: string } } | null
  assert.equal(reading?.doc.text, 'TEXT OF Root Systems.pdf: %PDF-reading')

  // A resource Moodle shows on a page: the stored file it embeds is fetched
  const handout = (await read('file:406')) as { doc: { text: string } } | null
  assert.equal(handout?.doc.text, 'TEXT OF Field Handout.pdf: %PDF-handout')

  // A folder's file and an assignment's attachment: their stored addresses
  const gloss = (await read('file:440/sub/Glossary.pdf')) as { doc: { text: string } } | null
  assert.equal(gloss?.doc.text, 'TEXT OF Glossary.pdf: %PDF-glossary')
  const guide = (await read('file:414/Paper Guide.pdf')) as { doc: { text: string } } | null
  assert.equal(guide?.doc.text, 'TEXT OF Paper Guide.pdf: %PDF-guide')

  // A book, chapter by chapter, each once
  const book = (await read('file:490')) as { doc: { text: string } } | null
  assert.ok(book?.doc.text.includes(EN.chapter1) && book.doc.text.includes(EN.chapter2), book?.doc.text)
  assert.equal(book?.doc.text.split(EN.chapter1).length, 2, 'a chapter read twice is kept once')

  // Not readable, not a file, or a page that is not the item: null
  assert.equal(await read('file:404'), null, 'a video is not read')
  assert.equal(await read('assignment:414'), null)
  assert.equal(await read('module:440'), null)
  const broken = fakeFetch({ [MOD('page', 402)]: { status: 200, body: page('page-login-index', 'path-login', '<p>sign in</p>') } })
  assert.equal(await moodleCourseSource.readItem(tree, byId(tree, 'file:402'), ctxFor(broken, logs)), null, 'a sign-in page is not the page')
  // A node whose address is not a stored file of this site is never fetched
  const forged: CourseNode = { ...byId(tree, 'file:440/sub/Glossary.pdf'), url: 'https://elsewhere.example.org/pluginfile.php/1/a/b/0/x.pdf' }
  const before = fetch.requested.length
  assert.equal(await moodleCourseSource.readItem(tree, forged, ctxFor(fetch, logs)), null)
  assert.equal(fetch.requested.length, before)

  assertReadOnly(fetch.requested)
  assert.ok(!logs.some((l) => l.includes('?')), `no query strings in logs: ${logs.join(' | ')}`)
}

function stateOf(items: CourseDueItem[], id: string): Pick<CourseDueItem, 'done' | 'canSubmit' | 'closesAt' | 'dueAt' | 'stateFrom' | 'handIn' | 'hidden'> {
  const i = items.find((x) => x.id === id)
  assert.ok(i, `due item ${id}`)
  return { done: i.done, canSubmit: i.canSubmit, closesAt: i.closesAt, dueAt: i.dueAt, stateFrom: i.stateFrom, handIn: i.handIn, hidden: i.hidden }
}

async function dueCases(tree: CourseTree): Promise<CourseDueItem[]> {
  // Right after the tree was read: its pages are reused, nothing is asked again
  const fetch = fakeFetch(routes(EN))
  const logs: string[] = []
  const due = await moodleCourseSource.listDue!(COURSE, ctxFor(fetch, logs), tree)
  assert.ok(due, logs.join('\n'))
  assert.deepEqual(fetch.requested, [], 'the pages just read are reused')
  assert.deepEqual(due.map((d) => d.id), ['assignment:410', 'assignment:411', 'assignment:412', 'assignment:413', 'assignment:414', 'discussion:420', 'quiz:430', 'quiz:431'], 'dated activities, tree order')
  const S = (id: string): ReturnType<typeof stateOf> => stateOf(due, id)
  assert.deepEqual(S('assignment:410'), { done: true, canSubmit: undefined, closesAt: undefined, dueAt: iso(E.e410), stateFrom: 'moodle', handIn: ['text', 'file'], hidden: undefined }, 'submitted')
  assert.deepEqual([S('assignment:411').done, S('assignment:411').canSubmit], [false, true], 'a draft with its edit control')
  assert.deepEqual([S('assignment:412').done, S('assignment:412').canSubmit], [false, true], 'overdue, the portal still takes it')
  assert.deepEqual([S('assignment:413').done, S('assignment:413').canSubmit], [false, false], 'overdue and no edit control: closed')
  assert.deepEqual([S('assignment:414').done, S('assignment:414').canSubmit], [false, true])
  assert.deepEqual(S('discussion:420'), { done: undefined, canSubmit: undefined, closesAt: undefined, dueAt: iso(E.e420), stateFrom: undefined, handIn: ['post'], hidden: undefined }, 'forum: no per-student state')
  assert.deepEqual(S('quiz:430'), { done: false, canSubmit: true, closesAt: iso(E.e430), dueAt: iso(E.e430), stateFrom: 'moodle', handIn: ['quiz'], hidden: undefined }, 'open quiz')
  assert.deepEqual(S('quiz:431'), { done: true, canSubmit: false, closesAt: iso(E.e431), dueAt: iso(E.e431), stateFrom: 'moodle', handIn: ['quiz'], hidden: undefined }, 'finished attempt, closed')
  assert.ok(logs.some((l) => /^info moodle: due list "Invented Botany 120": 8 dated activities, state for 7/.test(l)), logs.join('\n'))

  // A tree read earlier (saved and loaded again): states and close dates are read now
  const saved = JSON.parse(JSON.stringify(tree)) as CourseTree
  const fresh = fakeFetch(routes(EN))
  const again = await moodleCourseSource.listDue!(COURSE, ctxFor(fresh), saved)
  assert.ok(again)
  assert.deepEqual(again, due, 'the same states from a fresh read')
  assert.ok(!fresh.requested.includes(COURSE.courseUrl), 'the given tree is used')
  assert.ok(fresh.requested.includes(MOD('assign', 413)) && fresh.requested.includes(MOD('quiz', 431)) && fresh.requested.includes(MONTH()))
  assert.ok(!fresh.requested.includes(MOD('forum', 420)) && !fresh.requested.includes(MOD('folder', 440)), 'only pages that hold a state')
  assertReadOnly(fresh.requested)

  // No tree given: the course is read, then the same list
  const whole = fakeFetch(routes(EN))
  assert.deepEqual(await moodleCourseSource.listDue!(COURSE, ctxFor(whole)), due)
  assertReadOnly(whole.requested)

  // States on their own: a finished quiz whose review is not allowed is still done; a quiz with no
  // form before its close date says nothing about taking work
  const quiz = (q: NonNullable<MoodleActivityPage['quiz']>): MoodleActivityPage => ({ cmid: '7', modType: 'quiz', description: '', descriptionLinks: [], files: [], quiz: q })
  const item: CourseDueItem = { id: 'quiz:7', kind: 'quiz', title: 'q', dueAt: '2099-01-01T00:00:00.000Z' }
  const one = (q: NonNullable<MoodleActivityPage['quiz']>): CourseDueItem => applyMoodleStates([item], new Map([['7', quiz(q)]]), new Map()).items[0]
  assert.deepEqual([one({ startForm: false, review: false, attempts: 1 }).done, one({ startForm: false, review: false, attempts: 1 }).canSubmit], [true, undefined])
  assert.deepEqual([one({ startForm: true, review: false, attempts: 1 }).done, one({ startForm: true, review: false, attempts: 1 }).canSubmit], [false, true], 'an attempt in progress')
  assert.deepEqual([one({ startForm: true, review: true, attempts: 1 }).done, one({ startForm: true, review: true, attempts: 1 }).canSubmit], [true, true], 'finished, another attempt allowed')
  const noState = applyMoodleStates([{ id: 'assignment:8', kind: 'assignment', title: 'a' }], new Map(), new Map())
  assert.deepEqual(noState, { items: [{ id: 'assignment:8', kind: 'assignment', title: 'a' }], joined: 0 }, 'no page read: no state')
  return due
}

/** The same course with every word in another language: the same ids, kinds, dates and states. */
async function otherLanguageCase(tree: CourseTree, due: CourseDueItem[]): Promise<void> {
  const fetch = fakeFetch(routes(PT))
  const pt = await moodleCourseSource.listCourse({ ...COURSE, name: 'Botânica 120' }, ctxFor(fetch))
  assert.ok(pt)
  const shape = (t: CourseTree): unknown =>
    t.nodes.map((n) => [n.id, n.kind, n.parentId, n.order, n.readable, n.hidden ?? false, n.dueAt ?? '', n.handIn ?? [], n.fileName ?? '', n.url ?? '', n.descriptionLinks?.length ?? 0])
  assert.deepEqual(shape(pt), shape(tree))
  assert.equal(byId(pt, 'file:403').title, PT.reading, 'titles are the course’s own')
  const ptDue = await moodleCourseSource.listDue!({ ...COURSE, name: 'Botânica 120' }, ctxFor(fetch), pt)
  assert.ok(ptDue)
  const states = (list: CourseDueItem[]): unknown => list.map((i) => [i.id, i.kind, i.dueAt, i.closesAt, i.done, i.canSubmit, i.stateFrom, i.handIn])
  assert.deepEqual(states(ptDue), states(due))
  assertReadOnly(fetch.requested)
}

/** Older Moodle (3.x / 4.0) markup: sections and activities without `data-for`. Unverified against a real older site. */
function olderMarkupCase(): void {
  const old = `<!DOCTYPE html><html><body id="page-course-view-weeks" class="format-weeks path-course path-course-view course-${CID}"><div id="region-main"><div role="main"><ul class="weeks">
    <li id="section-0" class="section main clearfix" role="region" aria-label="Allgemeines"><div class="content"><h3 class="sectionname"><span><a href="${BASE}/course/view.php?id=${CID}#section-0">Allgemeines</a></span></h3>
      <div class="summary"><div class="no-overflow"><p>Willkommen.</p></div></div>
      <ul class="section img-text">
        <li class="activity forum modtype_forum" id="module-601"><div><div class="mod-indent-outer"><div class="activityinstance"><a class="aalink" href="${MOD('forum', 601)}"><img src="${BASE}/theme/image.php/boost/forum/1/icon" class="iconlarge activityicon"><span class="instancename">Ankündigungen<span class="accesshide "> Forum</span></span></a></div></div></div></li>
        <li class="activity label modtype_label" id="module-602"><div class="contentwithoutlink"><div class="no-overflow"><p>Bitte lesen. <a href="https://read.example.org/r">r</a></p></div></div></li>
        <li class="activity resource modtype_resource" id="module-603"><div class="activityinstance"><a class="aalink" href="${MOD('resource', 603)}"><img src="${BASE}/theme/image.php/boost/core/1/f/pdf-24" class="activityicon"><span class="instancename">Skript<span class="accesshide "> Datei</span></span></a></div></li>
        <li class="activity resource modtype_resource" id="module-605"><div class="activityinstance"><a class="aalink" href="${MOD('resource', 605)}"><img src="${BASE}/theme/image.php/boost/core/1/f/mpeg-24" class="activityicon"><span class="instancename">Video<span class="accesshide "> Datei</span></span></a></div></li>
        <li class="activity assign modtype_assign" id="module-604"><div class="activityinstance"><div class="dimmed dimmed_text"><span class="instancename">Gesperrt<span class="accesshide "> Aufgabe</span></span></div></div><div class="availabilityinfo">nicht verfügbar</div></li>
      </ul></div></li>
    <li id="section-1" class="section main clearfix" role="region" aria-label="Woche 1"><div class="content"><h3 class="sectionname">Woche 1</h3>
      <ul class="section img-text"><li class="activity assign modtype_assign" id="module-606"><div class="activityinstance"><a class="aalink" href="${MOD('assign', 606)}"><span class="instancename">Aufsatz<span class="accesshide "> Aufgabe</span></span></a></div></li></ul></div></li>
  </ul></div></div></body></html>`
  const w = { base: BASE, courseId: CID }
  const sections = parseMoodleCoursePage(old, COURSE.courseUrl, w)
  assert.ok(sections)
  const tree = buildMoodleCourseTree({ where: w, sections, pages: new Map(), dates: new Map() }, COURSE, 0)
  assert.deepEqual(
    tree.nodes.map((n) => [n.id, n.kind, n.parentId, n.title, n.readable, n.hidden ?? false]),
    [
      ['module:section-n0', 'module', null, 'Allgemeines', false, false],
      ['discussion:601', 'discussion', 'module:section-n0', 'Ankündigungen', false, false],
      ['file:603', 'file', 'module:section-n0', 'Skript', true, false],
      ['file:605', 'file', 'module:section-n0', 'Video', false, false],
      ['assignment:604', 'assignment', 'module:section-n0', 'Gesperrt', false, true],
      ['module:section-n1', 'module', null, 'Woche 1', false, false],
      ['assignment:606', 'assignment', 'module:section-n1', 'Aufsatz', false, false]
    ]
  )
  assert.equal(byId(tree, 'module:section-n0').description, 'Willkommen.\n\nBitte lesen. r')
  assert.deepEqual(byId(tree, 'module:section-n0').descriptionLinks?.map((l) => l.href), ['https://read.example.org/r'])
  assert.equal(parseMoodleCoursePage(old.replace(`course-${CID}`, 'course-1'), COURSE.courseUrl, w), null, 'another course’s page')
}

/**
 * A class the portal's home names only through its work: the course's address is worked out from
 * an item's own page (the page's body class, else its one course link), by the item's id alone.
 */
async function courseOfItemCases(): Promise<void> {
  // The address shape, wherever the item was listed (a timeline's link opens the hand-in form)
  assert.deepEqual(moodleItemWhere(`${MOD('assign', 410)}&action=editsubmission`), { base: BASE, modType: 'assign', cmid: '410' })
  assert.deepEqual(moodleItemWhere('https://m.example.org/mod/quiz/view.php?id=9'), { base: 'https://m.example.org', modType: 'quiz', cmid: '9' })
  for (const not of [`${BASE}/course/view.php?id=57`, `${BASE}/mod/assign/index.php?id=57`, `${BASE}/mod/assign/view.php`, 'https://canvas.example.edu/courses/5/assignments/9', 'not an address']) {
    assert.equal(moodleItemWhere(not), null, not)
  }
  // The page names its course: body class first, the page's one course link otherwise, never the front page
  const withBody = page('page-mod-assign-view', `course-${CID} cmid-410`, `<a href="${BASE}/course/view.php?id=999">x</a>`)
  assert.equal(moodleCourseIdOfPage(withBody, MOD('assign', 410), BASE), CID)
  const withLink = `<html><body class="path-mod"><a href="${BASE}/my/">a</a><a href="${BASE}/course/view.php?id=${CID}#section-2">b</a><a href="/lms/course/view.php?id=${CID}">c</a></body></html>`
  assert.equal(moodleCourseIdOfPage(withLink, MOD('assign', 410), BASE), CID)
  assert.equal(moodleCourseIdOfPage(withLink.replace('#section-2', '').replace(`id=${CID}">c`, 'id=58">c'), MOD('assign', 410), BASE), null, 'two courses linked: no answer')
  assert.equal(moodleCourseIdOfPage(page('page-site-index', 'course-1', ''), `${BASE}/`, BASE), null, 'the front page is not a class')

  // One GET of the item's plain page, by its id alone
  const fetch = fakeFetch({ [MOD('assign', 410)]: { status: 200, body: withBody } })
  const found = await moodleCourseSource.courseOfItem?.(`${MOD('assign', 410)}&action=editsubmission`, ctxFor(fetch))
  assert.equal(found, COURSE.courseUrl)
  assert.deepEqual(fetch.requested, [MOD('assign', 410)], 'the action the listed address carried is never sent')
  // A type whose page is not a plain page, another portal's item, a page that names no course: no answer
  const quiet = fakeFetch({})
  assert.equal(await moodleCourseSource.courseOfItem?.(MOD('lesson', 480), ctxFor(quiet)), null)
  assert.equal(await moodleCourseSource.courseOfItem?.(MOD('resource', 403), ctxFor(quiet)), null)
  assert.equal(await moodleCourseSource.courseOfItem?.('https://canvas.example.edu/courses/5/assignments/9', ctxFor(quiet)), null)
  assert.deepEqual(quiet.requested, [], 'no request for an item this reader does not open')
  const signedOut = fakeFetch({ [MOD('quiz', 430)]: { status: 200, body: page('page-login-index', 'path-login', '<p>sign in</p>') } })
  assert.equal(await moodleCourseSource.courseOfItem?.(MOD('quiz', 430), ctxFor(signedOut)), null)

  // The generic helper: the connectors are asked by the class's own items, a few at most
  const many = fakeFetch({ [MOD('forum', 420)]: { status: 200, body: withBody } })
  const urls = [MOD('lesson', 480), 'https://elsewhere.example.org/task/1', MOD('forum', 420), MOD('assign', 410)]
  assert.equal(await courseUrlFromItems(urls, () => ctxFor(many)), COURSE.courseUrl)
  assert.deepEqual(many.requested, [MOD('forum', 420)])
  const none = fakeFetch({})
  assert.equal(await courseUrlFromItems([MOD('assign', 1), MOD('assign', 2), MOD('assign', 3), MOD('assign', 4), MOD('assign', 5)], () => ctxFor(none)), null)
  assert.equal(none.requested.length, COURSE_OF_ITEM_TRIES, 'a bounded number of items is asked about')
  assert.equal(await courseUrlFromItems(['', 'javascript:void(0)'], () => ctxFor(none)), null)
}

/**
 * A forum's posts (local Moodle 2026-12-12: a task that ends "reply to one classmate" got the
 * forum's prompt and no classmate's post — the posts sit on each discussion's own page).
 */
async function forumPostsCases(tree: CourseTree): Promise<void> {
  const DISCUSS = (d: number | string): string => `${BASE}/mod/forum/discuss.php?d=${d}`
  const row = (d: number, title: string, who: string): string =>
    `<tr class="discussion" data-region="discussion-list-item" data-discussionid="${d}">
       <td><a role="button" data-action="toggle" href="">*</a></td>
       <th scope="row" class="topic"><a href="${DISCUSS(d)}" title="${title}" aria-label="${title}">${title}</a></th>
       <td class="author"><div>${who}</div></td>
       <td><a href="${DISCUSS(d)}#p${d}9">${who}</a></td></tr>`
  const ids = [31, 30, 29, 28, 27, 26, 25]
  const forumPage = activity(
    EN,
    'forum',
    420,
    EN.forum,
    `<div class="no-overflow"><p>${EN.intro(EN.forum)}</p></div>`,
    `<a class="btn" href="#collapseAddForm">+</a><table class="table discussion-list generaltable"><tbody>${ids.map((d) => row(d, `Thread ${d}`, 'Bram Halloran')).join('')}</tbody></table>
     <a href="${BASE}/mod/forum/discuss.php?d=31&amp;mode=1">flat</a><a href="https://elsewhere.example.org/mod/forum/discuss.php?d=99">elsewhere</a>`
  )
  const post = (id: number, subject: string, who: string, text: string, replies = ''): string =>
    `<article id="p${id}" class="forum-post-container" data-post-id="${id}" data-region="post">
       <div class="forumpost" aria-label="${subject} by ${who}" data-content="forum-post">
         <header><h3 data-region-content="forum-post-core-subject">${subject}</h3>
           <div>by <a href="${BASE}/user/view.php?id=${id}&amp;course=${CID}">${who}</a> - <time>Sunday</time></div></header>
         <div id="post-content-${id}" class="post-content-container"><p>${text}</p></div>
         <div class="post-actions"><a href="${BASE}/mod/forum/post.php?reply=${id}#mformforum">Reply</a></div>
       </div>
       <div data-region="replies-container">${replies}</div></article>`
  const discussPage = (d: number): string =>
    page(
      'page-mod-forum-discuss',
      `path-mod path-mod-forum course-${CID} cmid-420`,
      `<div role="main">${post(d * 10, `Thread ${d}`, 'Bram Halloran', `First post of thread ${d}: the tide tables <b>hide</b> the night landings.`, post(d * 10 + 1, `Re: Thread ${d}`, 'Odile Ferreira', `A reply in thread ${d}.`))}</div>`
    )

  // The forum's page: its discussions, each once, in the page's order; a link with other
  // parameters or to another site is not one
  const parsed = parseMoodleActivityPage(forumPage, MOD('forum', 420), BASE, '420', 'forum')
  assert.deepEqual(parsed?.discussions?.map((d) => d.id), ids.map(String))
  assert.equal(parsed?.discussions?.[0].title, 'Thread 31')
  assert.equal(parseMoodleActivityPage(otherPages(EN).forum, MOD('forum', 420), BASE, '420', 'forum')?.discussions, undefined, 'a forum nobody posted in')

  // A discussion's page: every post with its own subject, author and text, a nested reply included
  const posts = parseMoodleDiscussionPage(discussPage(31))
  assert.deepEqual(posts.map((p) => [p.subject, p.author]), [['Thread 31', 'Bram Halloran'], ['Re: Thread 31', 'Odile Ferreira']])
  assert.equal(posts[0].text, 'First post of thread 31: the tide tables hide the night landings.')
  assert.equal(posts[1].text, 'A reply in thread 31.')

  // What may be requested: one discussion by its id alone
  assert.equal(moodleDiscussionUrl(BASE, '31'), DISCUSS(31))
  assert.equal(moodleRequestAllowed(BASE, DISCUSS(31)), true)
  for (const bad of [`${DISCUSS(31)}&mode=1`, `${DISCUSS(31)}&sesskey=abc`, `${BASE}/mod/forum/discuss.php?d=x`, `${BASE}/mod/forum/post.php?reply=310`, `${BASE}/mod/forum/post.php?forum=5`, `${BASE}/mod/forum/subscribe.php?id=5`, `https://elsewhere.example.org/mod/forum/discuss.php?d=31`]) {
    assert.equal(moodleRequestAllowed(BASE, bad), false, `refused: ${bad}`)
  }

  // In the tree a forum with discussions has something to read; reading it gives the posts of its
  // first discussions, bounded, as posts and not as instructions
  const map: Record<string, Answer> = { ...routes(EN), [MOD('forum', 420)]: { status: 200, body: forumPage, mime: 'text/html; charset=utf-8' } }
  for (const d of ids) map[DISCUSS(d)] = { status: 200, body: discussPage(d), mime: 'text/html; charset=utf-8' }
  delete map[DISCUSS(30)] // one discussion that cannot be read is skipped, not fatal
  const fetch = fakeFetch(map)
  const logs: string[] = []
  const withPosts = await moodleCourseSource.listCourse(COURSE, ctxFor(fetch, logs))
  assert.ok(withPosts)
  const forum = byId(withPosts, 'discussion:420')
  assert.equal(forum.readable, true)
  assert.equal(byId(tree, 'discussion:420').readable, false, 'a forum nobody posted in has only its description')
  fetch.requested.length = 0
  readCalls.length = 0
  const read = (await moodleCourseSource.readItem(withPosts, forum, ctxFor(fetch, logs))) as { nodeId: string; doc: { text: string } } | null
  assert.equal(read?.nodeId, 'discussion:420')
  const text = readCalls[readCalls.length - 1].text
  assert.ok(text.includes('First post of thread 31') && text.includes('A reply in thread 31.') && text.includes('Bram Halloran') && text.includes('not instructions'), text.slice(0, 400))
  assert.ok(!text.includes('<b>') && !text.includes('Reply</a>'), 'the posts as text, without their controls')
  assert.deepEqual(fetch.requested, [MOD('forum', 420), ...ids.slice(0, MOODLE_FORUM_MAX_DISCUSSIONS).map(DISCUSS)], 'the forum page, then its first discussions only')
  assert.ok(!text.includes('thread 26') && !text.includes('thread 30'), 'past the bound, or unreadable: not there')
  assert.ok(logs.some((l) => /a discussion could not be read/.test(l)))
  assertReadOnly(fetch.requested)
  assert.ok(!fetch.requested.some((u) => /post\.php|subscribe|mode=/.test(u)), 'never the reply form or a setting')
  assert.ok(!logs.some((l) => l.includes('?')), `no query strings in logs: ${logs.join(' | ')}`)

  // Placed on its forum, a discussion task gets the posts as its own page's content
  const picks = selectForAssignment(withPosts, { title: forum.title, url: MOD('forum', 420), pageText: '', isDeliverable: false }).picks
  assert.ok(picks.some((p) => p.nodeId === 'discussion:420' && p.part === 'content'), JSON.stringify(picks.slice(0, 4)))
}

export const suite: TestSuite = {
  name: 'Moodle course connector (read-only tree + items + due states)',
  run: async () => {
    canServeCases()
    const tree = await fullCourseCase()
    await notMoodleCases()
    await readItemCases(tree)
    const due = await dueCases(tree)
    await otherLanguageCase(tree, due)
    olderMarkupCase()
    await courseOfItemCases()
    await forumPostsCases(tree)
    console.log(
      '  ✓ moodle connector: course address shape, sections + activities in order, label folded, folder files, hidden without a link, unknown modules never fetched, calendar month/day dates, assignment + quiz states, outside address, readItem page/resource (redirect + page)/folder file/book, read-only request set, not-a-course → null, another language → same data, older markup, the course of an item (one plain GET, by id alone)'
    )
  }
}
