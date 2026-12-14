/**
 * Plan C UI polish checks (Today tab):
 *  - rowChipsOf: strict title, due-date and cross-chip deduplication (case-insensitive, plural/token
 *    aware, non-English/Unicode, generic fallback, max 2 chips);
 *  - completedSummaryOf: calm one-line summary for completed/skipped items + calm past dates on Done;
 *  - narrow-window row layout helpers (720/820/860/900/960/1200 px) and autofill.css contract.
 * Zero network, zero Electron dependency (runs directly under node or inside suites).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { PortalMissionItem } from '@copilot/shared'
import {
  MAX_ROW_CHIPS,
  NARROW_LIST_MAX_PX,
  NARROW_WINDOW_MAX_PX,
  completedSummaryOf,
  importanceChipOf,
  isItemDone,
  listWidthForWindowWidth,
  plainDue,
  rowChipsOf,
  rowLayoutForListWidth,
  rowLayoutForWindowWidth,
  typeChipOf
} from '../../src/autofill/today-model'
import type { TestSuite } from './suites'

const NOW = new Date(2026, 11, 14, 10, 0, 0) // Mon Dec 14, 2026 10:00 local

function item(p: Partial<PortalMissionItem> & Pick<PortalMissionItem, 'id'>): PortalMissionItem {
  return {
    title: `Task ${p.id}`,
    course: 'ECON 320',
    importance: 'standard',
    importanceReason: '',
    bucket: 'task',
    itemType: 'Assignment',
    workLane: 'fillable',
    dueLabel: '',
    summary: '',
    url: `https://lms.example.edu/a/${p.id}`,
    selected: true,
    completionMode: 'fill-and-review',
    status: 'pending',
    filledCount: 0,
    totalFields: 0,
    ...p
  }
}

function rowChipCases(): void {
  // 1) Never repeat words already in the title (case-insensitive, word/inflection aware)
  const pres = item({
    id: 'pres',
    title: 'FINAL PROJECT PRESENTATION',
    itemType: 'Presentation',
    workLane: 'copilot-prep',
    deliverable: { kind: 'presentation', folderPath: '/x', files: [], humanSteps: [] },
    importance: 'critical',
    importanceReason: 'Final presentation · due soon',
    dueAt: '2026-12-15T23:59'
  })
  assert.deepEqual(
    rowChipsOf(pres, NOW),
    [{ kind: 'importance', label: 'Major', tone: 'danger' }],
    'no redundant Presentation chip next to FINAL PROJECT PRESENTATION; critical falls back to Major'
  )

  // Lowercase itemType repeating title falls back cleanly to structured workKind
  const presFile = item({
    id: 'pres-file',
    title: 'FINAL PROJECT PRESENTATION',
    itemType: 'project',
    workLane: 'copilot-prep',
    importance: 'critical',
    importanceReason: 'Final project · due in 2 days',
    dueAt: '2026-12-16T23:59'
  })
  assert.deepEqual(rowChipsOf(presFile, NOW), [
    { kind: 'type', label: 'File to hand in', tone: 'neutral' },
    { kind: 'importance', label: 'Major', tone: 'danger' }
  ])

  // 2) Never repeat due date text ("Overdue" chip beside "Overdue · Dec 9", or "Quiz" beside "Week 2 Quiz")
  const overdueQuiz = item({
    id: 'oq',
    title: 'Week 2 Quiz',
    itemType: 'Quiz',
    handIn: ['quiz'],
    importance: 'high',
    importanceReason: 'Overdue',
    dueAt: '2026-12-09T23:59'
  })
  assert.match(plainDue(overdueQuiz, NOW), /^Overdue ·/)
  assert.deepEqual(
    rowChipsOf(overdueQuiz, NOW),
    [],
    'no Quiz chip beside Week 2 Quiz and no Overdue/Important chip when due text already shows Overdue'
  )

  // Routine "high" flagged only by due timing ("Due soon", "Past due · Dec 9", "Closes tonight")
  for (const reason of ['Due soon', 'Past due · Dec 9', 'Closes tonight', '3 hours left', 'Tomorrow']) {
    const dueHw = item({
      id: `due-${reason}`,
      title: 'Homework 5',
      itemType: 'Homework',
      importance: 'high',
      importanceReason: reason,
      dueAt: '2026-12-14T23:59'
    })
    assert.deepEqual(rowChipsOf(dueHw, NOW), [], `timing-only high reason "${reason}" adds no redundant chip`)
  }

  // If no due date is shown at all, high urgency still keeps its fallback chip
  const undatedHigh = item({
    id: 'undated',
    title: 'Lab 4',
    itemType: 'Lab',
    importance: 'high',
    importanceReason: 'Due soon'
  })
  assert.deepEqual(rowChipsOf(undatedHigh, NOW), [{ kind: 'importance', label: 'Important', tone: 'warn' }])

  // 3) Plurals, joined digits, and word boundaries (no false suppression!)
  assert.equal(typeChipOf(item({ id: 'pl1', title: 'Chapter 4 Quizzes', itemType: 'Quiz' })), null)
  assert.equal(typeChipOf(item({ id: 'pl2', title: 'Final Essay', itemType: 'Essays' })), null)
  assert.equal(typeChipOf(item({ id: 'dig', title: 'Quiz2', itemType: 'Quiz' })), null)
  assert.equal(
    typeChipOf(item({ id: 'wb', title: 'Collaborate on Design', itemType: 'Lab' })),
    'Lab',
    'word-boundary check must not suppress Lab inside Collaborate'
  )

  // Lowercase itemType is cleanly sentence-cased; generic placeholders are dropped
  assert.equal(typeChipOf(item({ id: 'lc', title: 'Problem Set 4', itemType: 'homework' })), 'Homework')
  assert.equal(typeChipOf(item({ id: 'mon', title: 'Case Study', itemType: 'Monetary' })), 'Monetary', 'words starting with weekday prefixes are not treated as dates')
  for (const generic of ['Task', 'item', 'Other', 'Unknown', 'general', 'N/A']) {
    assert.equal(typeChipOf(item({ id: `gen-${generic}`, title: 'Reading Notes', itemType: generic })), null)
  }
  assert.equal(
    typeChipOf(item({ id: 'due-type', title: 'Reflection 2', itemType: 'Overdue', dueAt: '2026-12-09T23:59' }), 'Overdue · Dec 9'),
    null,
    'itemType repeating due timing is dropped'
  )

  // 4) Multi-segment importanceReason picks the first informative non-redundant segment
  const midterm = item({
    id: 'mid',
    title: 'Midterm Exam',
    itemType: 'Exam',
    importance: 'critical',
    importanceReason: 'Exam · 25% of grade · due soon',
    dueAt: '2026-12-16T23:59'
  })
  assert.deepEqual(rowChipsOf(midterm, NOW), [{ kind: 'importance', label: '25% of grade', tone: 'danger' }])

  // Percentage token "30%" is NOT confused with bare number "30" in "Chapter 30"
  const ch30 = item({
    id: 'ch30',
    title: 'Chapter 30',
    itemType: 'Assignment',
    importance: 'high',
    importanceReason: '30%'
  })
  assert.deepEqual(rowChipsOf(ch30, NOW), [
    { kind: 'type', label: 'Assignment', tone: 'neutral' },
    { kind: 'importance', label: '30%', tone: 'warn' }
  ])

  // Importance chip never repeats the type chip or the title
  const discDup = item({
    id: 'dd',
    title: 'Week 7 Prompt',
    itemType: 'Assignment',
    handIn: ['post'],
    importance: 'high',
    importanceReason: 'Discussion'
  })
  assert.deepEqual(rowChipsOf(discDup, NOW), [
    { kind: 'type', label: 'Discussion post', tone: 'neutral' },
    { kind: 'importance', label: 'Important', tone: 'warn' }
  ])
  assert.equal(
    importanceChipOf(item({ id: 'imp-title', title: 'Important Notice', importance: 'high', importanceReason: '' }), null),
    null,
    'fallback Important is omitted if the title already says Important'
  )

  // 5) Non-English / Unicode deduplication and structured fallback
  const arabic = item({
    id: 'ar',
    title: 'اختبار الفصل الثاني',
    itemType: 'اختبار',
    importance: 'standard'
  })
  assert.deepEqual(rowChipsOf(arabic, NOW), [], 'Arabic itemType repeating title is deduplicated')

  const arabicWithHandIn = item({
    id: 'ar-h',
    title: 'الواجب الأسبوعي ٣',
    itemType: 'الواجب',
    handIn: ['text'],
    importance: 'high',
    importanceReason: '20%'
  })
  assert.deepEqual(rowChipsOf(arabicWithHandIn, NOW), [
    { kind: 'type', label: 'Written answer', tone: 'neutral' },
    { kind: 'importance', label: '20%', tone: 'warn' }
  ])

  const japanese = item({
    id: 'jp',
    title: '第3回レポート',
    itemType: 'レポート',
    importance: 'standard'
  })
  assert.deepEqual(rowChipsOf(japanese, NOW), [], 'CJK substring without spaces is deduplicated')

  const spanish = item({
    id: 'es',
    title: 'Presentación Final',
    itemType: 'Presentación',
    importance: 'critical',
    importanceReason: 'Presentación · 40% de la nota'
  })
  assert.deepEqual(rowChipsOf(spanish, NOW), [{ kind: 'importance', label: '40% de la nota', tone: 'danger' }])

  // 6) Hard cap of MAX_ROW_CHIPS (2)
  const both = item({
    id: 'both',
    title: 'Week 4 Synthesis',
    itemType: 'Assignment',
    handIn: ['text'],
    importance: 'critical',
    importanceReason: 'Worth 35%'
  })
  const chips = rowChipsOf(both, NOW)
  assert.equal(chips.length, 2)
  assert.ok(chips.length <= MAX_ROW_CHIPS)
  assert.deepEqual(chips, [
    { kind: 'type', label: 'Written answer', tone: 'neutral' },
    { kind: 'importance', label: 'Worth 35%', tone: 'danger' }
  ])
}

function completedSummaryCases(): void {
  // Empty and active-only lists return null
  assert.equal(completedSummaryOf([]), null)
  assert.equal(
    completedSummaryOf([
      item({ id: 'a', status: 'pending' }),
      item({ id: 'b', status: 'running' }),
      item({ id: 'c', status: 'ready-review' }),
      item({ id: 'd', status: 'flagged' }),
      item({ id: 'e', status: 'error' })
    ]),
    null
  )

  // Completed items only
  const oneDone = completedSummaryOf([item({ id: 'a', status: 'completed' })])
  assert.deepEqual(oneDone, {
    total: 1,
    completed: 1,
    skipped: 0,
    label: '1 already completed',
    actionLabel: 'Show in Done',
    line: '1 already completed · Show in Done'
  })

  const threeDone = completedSummaryOf([
    item({ id: 'a', status: 'pending' }),
    item({ id: 'b', status: 'completed' }),
    item({ id: 'c', status: 'completed' }),
    item({ id: 'd', status: 'completed', bucket: 'note' })
  ])
  assert.equal(threeDone?.total, 3)
  assert.equal(threeDone?.line, '3 already completed · Show in Done')

  // Skipped items only
  const twoSkipped = completedSummaryOf([
    item({ id: 's1', status: 'skipped' }),
    item({ id: 's2', status: 'skipped' })
  ])
  assert.deepEqual(twoSkipped, {
    total: 2,
    completed: 0,
    skipped: 2,
    label: '2 skipped',
    actionLabel: 'Show in Done',
    line: '2 skipped · Show in Done'
  })

  // Mixed completed + skipped: total always agrees with isItemDone count
  const mixed = [
    item({ id: 'p1', status: 'pending' }),
    item({ id: 'c1', status: 'completed' }),
    item({ id: 'c2', status: 'completed' }),
    item({ id: 'sk1', status: 'skipped' })
  ]
  const summary = completedSummaryOf(mixed)
  assert.equal(summary?.total, mixed.filter(isItemDone).length)
  assert.deepEqual(summary, {
    total: 3,
    completed: 2,
    skipped: 1,
    label: '2 already completed, 1 skipped',
    actionLabel: 'Show in Done',
    line: '2 already completed, 1 skipped · Show in Done'
  })

  // Completed past-due items display a calm date in Done instead of screaming "Overdue"
  const pastPending = item({ id: 'pp', status: 'pending', dueAt: '2026-12-09T23:59' })
  const pastDone = item({ id: 'pd', status: 'completed', dueAt: '2026-12-09T23:59' })
  assert.match(plainDue(pastPending, NOW), /^Overdue ·/)
  assert.ok(!/^Overdue/.test(plainDue(pastDone, NOW)), `completed item must not read Overdue: ${plainDue(pastDone, NOW)}`)
}

function narrowLayoutCases(): void {
  // Breakpoint constants and helper behavior across target widths
  assert.equal(NARROW_WINDOW_MAX_PX, 860)
  assert.equal(NARROW_LIST_MAX_PX, 820)

  assert.equal(rowLayoutForListWidth(494), 'stacked')
  assert.equal(rowLayoutForListWidth(820), 'stacked')
  assert.equal(rowLayoutForListWidth(821), 'inline')
  assert.equal(rowLayoutForListWidth(926), 'inline')

  // Window widths: 720, 820, 860, 900, 960 stack cleanly; 1200 and 1600 keep inline rows
  for (const w of [720, 820, 860, 900, 960]) {
    assert.equal(rowLayoutForWindowWidth(w), 'stacked', `window ${w}px should stack row controls`)
    assert.ok(listWidthForWindowWidth(w) > 400, `list width at ${w}px stays readable`)
  }
  for (const w of [1200, 1600]) {
    assert.equal(rowLayoutForWindowWidth(w), 'inline', `window ${w}px should stay inline`)
    assert.ok(listWidthForWindowWidth(w) > NARROW_LIST_MAX_PX)
  }

  // Verify autofill.css keeps the exact responsive & cascade guarantees
  const cssPath = resolve(process.cwd(), 'apps/desktop/src/autofill/autofill.css')
  const css = readFileSync(cssPath, 'utf8')

  assert.ok(/-webkit-line-clamp:\s*2\s*;/.test(css), 'task titles clamp cleanly at 2 lines')
  assert.ok(/\.dash-content\s*\{[^}]*min-width:\s*0\s*;[^}]*overflow-x:\s*hidden\s*;/s.test(css), 'dash-content prevents horizontal scrollbars')
  assert.ok(css.includes(`@container (max-width: ${NARROW_LIST_MAX_PX}px)`), 'task-list container breakpoint matches helper')
  assert.ok(css.includes(`@media (max-width: ${NARROW_WINDOW_MAX_PX}px)`), 'narrow-window media breakpoint matches helper')
  assert.ok(css.includes('.done-summary-line'), 'quiet completed summary line style exists')

  // Cascade check: narrow .class-row @container rule MUST appear AFTER base .class-row rule
  const baseClassRowIdx = css.indexOf('/* Classes view */\n.class-row {')
  const narrowClassRowIdx = css.indexOf('/* Narrow Classes rows:')
  assert.ok(baseClassRowIdx > 0 && narrowClassRowIdx > baseClassRowIdx, 'narrow .class-row container rule must follow base .class-row in cascade')

  // Cascade check: @media (max-width: 980px) must not re-impose fixed .task-due/.task-mode widths over @container
  const media980 = css.slice(css.indexOf('@media (max-width: 980px)'))
  assert.ok(!media980.includes('.task-due'), '@media (max-width: 980px) must not override stacked .task-due')
  assert.ok(!media980.includes('.task-mode'), '@media (max-width: 980px) must not override stacked .task-mode')
}

export const suite: TestSuite = {
  name: 'Today UI polish (rowChipsOf dedupe, completedSummaryOf, narrow-window layout)',
  run: async () => {
    rowChipCases()
    completedSummaryCases()
    narrowLayoutCases()
    console.log('  ✓ today-polish: rowChipsOf dedupe, completedSummaryOf, narrow-window layout & CSS contract')
  }
}

if (typeof require !== 'undefined' && require.main === module) {
  suite.run({} as never).catch((err) => {
    console.error(err)
    process.exit(1)
  })
}
