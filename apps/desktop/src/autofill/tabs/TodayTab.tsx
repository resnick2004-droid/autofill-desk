import { useEffect, useMemo, useRef, useState } from 'react'
import type React from 'react'
import {
  PORTAL_COMPLETION_MODES,
  isTaskFinished,
  type AutoFillPermissions,
  type AutoFillProgressPayload,
  type AutoFillState,
  type CourseWorkLocation,
  type DiscoveredClassCandidate,
  type PortalCompletionMode,
  type PortalDeliverableSummary,
  type PortalMissionItem,
  type PortalMissionPlan,
  type RefineCritiqueTag
} from '@copilot/shared'

const CRITIQUE_CHIPS: ReadonlyArray<{ tag: RefineCritiqueTag; label: string; prompt: string }> = [
  { tag: 'too-long', label: 'Too long', prompt: 'Make it noticeably tighter and more concise without losing key evidence.' },
  { tag: 'too-formal', label: 'Too formal / AI', prompt: 'Make the phrasing sound more natural, direct, and conversational like a real student.' },
  { tag: 'needs-course-material', label: 'More course material', prompt: 'Weave in more specific readings, terms, and examples from our course materials.' },
  { tag: 'missed-requirement', label: 'Missed a requirement', prompt: 'Check every rubric requirement carefully and fill any missing part explicitly.' },
  { tag: 'fix-formatting', label: 'Fix formatting', prompt: 'Clean up structure, headings, and formatting so it reads cleanly.' },
  { tag: 'add-detail', label: 'Add more detail', prompt: 'Deepen the analysis with more concrete examples and supporting explanation.' }
]
import { QuestionAskBox } from '../QuestionAskBox'
import { sortByDueDateAsc, type SettingsSection, type TodayView } from '../constants'
import { describeWhere, formatElapsed } from '../progress-words'
import {
  DUE_GROUP_LABELS,
  DUE_GROUP_ORDER,
  completedSummaryOf,
  dueGroupOf,
  importanceChipOf,
  isItemDone,
  laneOf,
  plainDue,
  relativeTime,
  rowChipsOf,
  startButtonOf,
  startCountWords,
  lastRunWords,
  toDoCountsOf,
  toDoTasksOf,
  toDoWords,
  statusOf,
  tasksToStart,
  toggleCritiquePromptText,
  whatAppDoes,
  type DueGroupKey
} from '../today-model'
import { Chip, Segmented } from '../components/UiPrimitives'
import { TodayProblems } from '../components/ProblemNotice'
import { MissionCalendar } from '../components/MissionCalendar'
import { TaskSteps } from '../components/TaskSteps'
import { TaskResult, hasTaskResult } from '../components/TaskResult'
import { ModeConfirm } from '../components/ModeConfirm'
import { fileToolsApply, sendSentence } from '../task-view-model'

export interface TodayTabProps {
  state: AutoFillState
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  applyState: (s: AutoFillState) => void
  progress: AutoFillProgressPayload
  running: boolean
  busy: boolean
  noKey: boolean
  isMac: boolean
  permissions: AutoFillPermissions | null
  fillShortcutText: string
  deepCourses: boolean
  portalScanning: boolean
  setPortalScanning: (v: boolean) => void
  portalErr: string
  setPortalErr: (v: string) => void
  actionError: string
  classCandidates: DiscoveredClassCandidate[] | null
  setClassCandidates: React.Dispatch<React.SetStateAction<DiscoveredClassCandidate[] | null>>
  view: TodayView
  setView: (v: TodayView) => void
  openSettings: (section: SettingsSection) => void
  /** One line about the next exam, with the way into Study; null when none is near */
  studyPrompt?: { text: string; open: () => void } | null
}

/** Ticks once a second while `on`, so elapsed times and "checked … ago" stay current */
function useNow(on: boolean, everyMs = 1000): number {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    setNow(Date.now())
    const t = setInterval(() => setNow(Date.now()), on ? everyMs : 30_000)
    return () => clearInterval(t)
  }, [on, everyMs])
  return now
}

export function TodayTab(props: TodayTabProps): React.JSX.Element {
  const {
    state,
    mission,
    setMission,
    applyState,
    progress,
    running,
    busy,
    noKey,
    isMac,
    permissions,
    fillShortcutText,
    deepCourses,
    portalScanning,
    setPortalScanning,
    portalErr,
    setPortalErr,
    actionError,
    classCandidates,
    setClassCandidates,
    view,
    setView,
    openSettings,
    studyPrompt
  } = props
  const api = window.autofillApi!

  const [courseFilter, setCourseFilter] = useState('all')
  const [sortBy, setSortBy] = useState<'due' | 'course'>('due')
  const [search, setSearch] = useState('')
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const [showAddClass, setShowAddClass] = useState(false)
  const [newCourseName, setNewCourseName] = useState('')
  const [newCourseUrl, setNewCourseUrl] = useState('')
  const [inspectingCourse, setInspectingCourse] = useState<string | null>(null)
  const [copiedEmailId, setCopiedEmailId] = useState<string | null>(null)
  const [calendarFeedback, setCalendarFeedback] = useState<Record<string, string>>({})
  const [teleprompterFeedback, setTeleprompterFeedback] = useState<Record<string, string>>({})
  const [refineInput, setRefineInput] = useState<Record<string, string>>({})
  const [refineTags, setRefineTags] = useState<Record<string, RefineCritiqueTag[]>>({})
  const [refineBusy, setRefineBusy] = useState<Record<string, boolean>>({})
  const [refineReceipt, setRefineReceipt] = useState<
    Record<string, { text: string; guardNote?: string; canUndo?: boolean; isError?: boolean }>
  >({})
  const [dismissedDeliverableAt, setDismissedDeliverableAt] = useState<number | null>(null)
  const [dismissedPerms, setDismissedPerms] = useState(false)
  const [undoToast, setUndoToast] = useState<{ message: string; snapshot: PortalMissionPlan } | null>(null)
  const [confirmSubmit, setConfirmSubmit] = useState(false)
  // "Do it again" on a task set to Fill and Submit asks first, like Start
  const [redoConfirm, setRedoConfirm] = useState<PortalMissionItem | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const isMissionRunning = mission?.status === 'running' || mission?.status === 'paused'
  const showProgress = progress.active || portalScanning || isMissionRunning
  const now = useNow(showProgress)

  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
  }, [])

  // ---------------------------------------------------------------- actions

  const queueUndo = (message: string, snapshot: PortalMissionPlan | null): void => {
    if (!snapshot) return
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setUndoToast({ message, snapshot: { ...snapshot, items: snapshot.items.map((i) => ({ ...i })) } })
    undoTimer.current = setTimeout(() => setUndoToast(null), 7000)
  }

  const undo = async (): Promise<void> => {
    if (!undoToast) return
    if (undoTimer.current) clearTimeout(undoTimer.current)
    const target = undoToast.snapshot
    setUndoToast(null)
    const restored = await api.restoreMission(target)
    if (restored) setMission(restored)
  }

  const removeItems = async (ids: string[], label: string): Promise<void> => {
    if (ids.length === 0) return
    const before = mission
    setMission(await api.removeMissionItems(ids))
    queueUndo(label, before)
  }

  const clearList = async (): Promise<void> => {
    const before = mission
    await api.clearMission()
    setMission(null)
    queueUndo('Cleared the list', before)
  }

  const patchItem = (id: string, patch: Parameters<typeof api.updateMissionItem>[1]): void => {
    void api.updateMissionItem(id, patch).then(setMission)
  }

  const isUserStopError = (err?: string): boolean =>
    Boolean(err && /^(?:stopped|class mapping stopped)/i.test(err.trim()))

  /** The one main action: find the classes first if none are known, then what is due in them */
  const checkForWork = async (): Promise<void> => {
    setPortalScanning(true)
    setPortalErr('')
    try {
      if (state.courseMap.length > 0) {
        const res = await api.runDailySweep()
        if (res.mission) setMission(res.mission)
        if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
        setView('list')
        return
      }
      const res = await api.discoverClasses()
      if (!res.ok) {
        if (res.error && !isUserStopError(res.error)) setPortalErr(res.error)
        return
      }
      if (res.candidates.length === 0) {
        setPortalErr('No classes found. Open your school portal’s home page, then check again.')
        return
      }
      setClassCandidates(res.candidates)
      setView('classes')
    } finally {
      setPortalScanning(false)
    }
  }

  const findClassesAgain = async (): Promise<void> => {
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = await api.discoverClasses()
      if (!res.ok) {
        if (res.error && !isUserStopError(res.error)) setPortalErr(res.error)
        return
      }
      if (res.candidates.length === 0) {
        setPortalErr('No classes found. Open your school portal’s home page, then try again.')
        return
      }
      setClassCandidates(res.candidates)
    } finally {
      setPortalScanning(false)
    }
  }

  const confirmClasses = async (selected: DiscoveredClassCandidate[]): Promise<void> => {
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = await api.mapClasses(selected)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (res.ok) {
        setClassCandidates(null)
        setView('list')
      }
      if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
    } finally {
      setPortalScanning(false)
    }
  }

  const readOpenTab = async (): Promise<void> => {
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = mission ? await api.scanAndMergePortal({ deepCourses }) : await api.scanPortal({ deepCourses })
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
      if (res.ok) setView('list')
    } finally {
      setPortalScanning(false)
    }
  }

  const inspectCourse = async (input: { courseId?: string; name: string; courseUrl?: string }): Promise<void> => {
    setInspectingCourse(input.name)
    setPortalErr('')
    try {
      const res = await api.inspectCourse(input)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
    } finally {
      setInspectingCourse(null)
    }
  }

  const addCourse = async (attachActiveTab: boolean): Promise<void> => {
    if (!newCourseName.trim()) return
    setPortalErr('')
    const res = await api.addCourseMapEntry({
      name: newCourseName.trim(),
      workUrl: attachActiveTab ? undefined : newCourseUrl.trim() || undefined,
      location: newCourseUrl.trim() || attachActiveTab ? 'external' : 'dashboard',
      attachActiveTab
    })
    applyState(res.state)
    if (!res.ok && res.error) setPortalErr(res.error)
    else {
      setNewCourseName('')
      setNewCourseUrl('')
    }
  }

  const flash = (
    setter: React.Dispatch<React.SetStateAction<Record<string, string>>>,
    key: string,
    text: string,
    ms: number
  ): void => {
    setter((prev) => ({ ...prev, [key]: text }))
    setTimeout(() => {
      setter((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
    }, ms)
  }

  const loadTeleprompter = async (key: string, title: string, filePath: string): Promise<void> => {
    setTeleprompterFeedback((p) => ({ ...p, [key]: 'Loading…' }))
    try {
      const res = await api.loadTeleprompterScript({ title, filePath })
      flash(setTeleprompterFeedback, key, res.ok ? 'Loaded in Bookmark ✓' : 'Could not load', 3000)
      if (!res.ok && res.error) setPortalErr(res.error)
      if (res.ok) void api.getState().then(applyState)
    } catch {
      flash(setTeleprompterFeedback, key, 'Could not load', 3000)
    }
  }

  const toggleCritiqueChip = (key: string, chip: (typeof CRITIQUE_CHIPS)[number]): void => {
    const curTags = refineTags[key] ?? []
    const adding = !curTags.includes(chip.tag)
    const nextTags = adding ? [...curTags, chip.tag] : curTags.filter((t) => t !== chip.tag)
    setRefineTags((prev) => ({ ...prev, [key]: nextTags }))
    setRefineInput((prev) => ({
      ...prev,
      [key]: toggleCritiquePromptText(prev[key] || '', chip.prompt, adding)
    }))
  }

  const refine = async (key: string, deliverable: PortalDeliverableSummary, title: string, course: string): Promise<void> => {
    const refinementPrompt = (refineInput[key] || '').trim()
    if (!refinementPrompt) return
    const selectedTags = refineTags[key] ?? []
    setRefineBusy((p) => ({ ...p, [key]: true }))
    setRefineReceipt((p) => ({ ...p, [key]: { text: 'Applying your fix and rebuilding files…' } }))
    try {
      const res = await api.refineDeliverable({
        folderPath: deliverable.folderPath,
        course,
        assignmentTitle: title,
        refinementPrompt,
        groundedSources: deliverable.groundedSources,
        ...(selectedTags.length > 0 ? { critiqueTags: selectedTags } : {}),
        taskType: deliverable.kind
      })
      if (res.ok) {
        setRefineReceipt((p) => ({
          ...p,
          [key]: {
            text: res.changeReceipt ? `Updated ✓ · ${res.changeReceipt}` : 'Updated ✓',
            guardNote: res.guardNote,
            canUndo: Boolean(res.canUndo)
          }
        }))
        setRefineInput((p) => ({ ...p, [key]: '' }))
        setRefineTags((p) => ({ ...p, [key]: [] }))
        void api.getState().then(applyState)
      } else {
        setRefineReceipt((p) => ({
          ...p,
          [key]: { text: res.error || 'Could not apply fix — your previous files were kept.', isError: true }
        }))
      }
    } catch {
      setRefineReceipt((p) => ({
        ...p,
        [key]: { text: 'Could not apply fix — your previous files were kept.', isError: true }
      }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const undoDeliverableFix = async (key: string, folderPath: string): Promise<void> => {
    setRefineBusy((p) => ({ ...p, [key]: true }))
    try {
      const res = await api.undoRefineDeliverable(folderPath)
      if (res.ok) {
        setRefineReceipt((p) => ({ ...p, [key]: { text: 'Restored your previous files.' } }))
        void api.getState().then(applyState)
      } else {
        setRefineReceipt((p) => ({ ...p, [key]: { text: res.error || 'Could not undo change.', isError: true } }))
      }
    } catch {
      setRefineReceipt((p) => ({ ...p, [key]: { text: 'Could not undo change.', isError: true } }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const refineWriting = async (key: string, item: PortalMissionItem): Promise<void> => {
    const refinementPrompt = (refineInput[key] || '').trim()
    if (!refinementPrompt) return
    const selectedTags = refineTags[key] ?? []
    setRefineBusy((p) => ({ ...p, [key]: true }))
    setRefineReceipt((p) => ({ ...p, [key]: { text: 'Revising your draft…' } }))
    try {
      const res = await api.refineWritingDraft({
        itemId: item.id,
        refinementPrompt,
        ...(selectedTags.length > 0 ? { critiqueTags: selectedTags } : {})
      })
      if (res.ok) {
        if (res.mission) setMission(res.mission)
        setRefineReceipt((p) => ({
          ...p,
          [key]: {
            text: res.changeReceipt ? `Updated ✓ · ${res.changeReceipt}` : 'Draft updated ✓',
            guardNote: res.guardNote,
            canUndo: Boolean(res.canUndo)
          }
        }))
        setRefineInput((p) => ({ ...p, [key]: '' }))
        setRefineTags((p) => ({ ...p, [key]: [] }))
        void api.getState().then(applyState)
      } else {
        setRefineReceipt((p) => ({
          ...p,
          [key]: { text: res.error || 'Could not revise draft — your previous version was kept.', isError: true }
        }))
      }
    } catch {
      setRefineReceipt((p) => ({
        ...p,
        [key]: { text: 'Could not revise draft — your previous version was kept.', isError: true }
      }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const undoWritingFix = async (key: string, itemId: string): Promise<void> => {
    setRefineBusy((p) => ({ ...p, [key]: true }))
    try {
      const res = await api.undoRefineWritingDraft(itemId)
      if (res.ok) {
        if (res.mission) setMission(res.mission)
        setRefineReceipt((p) => ({ ...p, [key]: { text: 'Restored your previous draft.' } }))
      } else {
        setRefineReceipt((p) => ({ ...p, [key]: { text: res.error || 'Could not undo change.', isError: true } }))
      }
    } catch {
      setRefineReceipt((p) => ({ ...p, [key]: { text: 'Could not undo change.', isError: true } }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const copyDraftEmail = (itemId: string, subject?: string, body?: string): void => {
    const text = [subject ? `Subject: ${subject}` : '', body || ''].filter(Boolean).join('\n\n')
    if (!text) return
    void navigator.clipboard.writeText(text)
    setCopiedEmailId(itemId)
    setTimeout(() => setCopiedEmailId((cur) => (cur === itemId ? null : cur)), 2000)
  }

  const exportCalendar = async (itemId: string): Promise<void> => {
    setCalendarFeedback((p) => ({ ...p, [itemId]: 'Opening…' }))
    try {
      const res = await api.exportCalendarInvite(itemId)
      flash(setCalendarFeedback, itemId, res.ok ? 'Opened in Calendar' : res.error || 'Could not export', 4000)
    } catch {
      flash(setCalendarFeedback, itemId, 'Could not export', 4000)
    }
  }

  // ---------------------------------------------------------------- derived lists

  const allItems = mission?.items ?? []
  // "To do": the tasks the student still has to act on, the same count on every surface (today-model.ts)
  const activeTasks = toDoTasksOf(allItems)
  const toDoCounts = toDoCountsOf(allItems)
  const activeAlerts = allItems.filter((i) => i.bucket !== 'task' && !isItemDone(i))
  const doneItems = allItems.filter(isItemDone)
  const nowDate = new Date(now)

  const courses = useMemo(() => {
    const m = new Map<string, number>()
    for (const i of allItems) m.set(i.course || 'General', (m.get(i.course || 'General') ?? 0) + 1)
    return [...m.entries()].sort((a, b) => a[0].localeCompare(b[0]))
  }, [allItems])
  const effectiveCourse = courseFilter !== 'all' && !courses.some(([c]) => c === courseFilter) ? 'all' : courseFilter
  const q = search.trim().toLowerCase()
  const matches = (item: PortalMissionItem): boolean => {
    if (effectiveCourse !== 'all' && (item.course || 'General') !== effectiveCourse) return false
    if (!q) return true
    return [item.title, item.course, item.dueLabel, item.itemType, item.summary, item.appPartHint ?? '', item.studentPartHint ?? '']
      .some((s) => s.toLowerCase().includes(q))
  }
  const visibleTasks = sortByDueDateAsc(activeTasks.filter(matches))
  const visibleAlerts = sortByDueDateAsc(activeAlerts.filter(matches))
  const visibleDone = sortByDueDateAsc(doneItems.filter(matches))

  const groups: Array<{ key: string; label: string; tone?: DueGroupKey; items: PortalMissionItem[] }> =
    sortBy === 'course'
      ? [...visibleTasks.reduce((acc, it) => {
          const k = it.course || 'General'
          acc.set(k, [...(acc.get(k) ?? []), it])
          return acc
        }, new Map<string, PortalMissionItem[]>())]
          .sort((a, b) => a[0].localeCompare(b[0]))
          .map(([c, items]) => ({ key: `course:${c}`, label: c, items }))
      : DUE_GROUP_ORDER.map((g) => ({
          key: g,
          label: DUE_GROUP_LABELS[g],
          tone: g,
          items: visibleTasks.filter((i) => dueGroupOf(i, nowDate) === g)
        })).filter((g) => g.items.length > 0)

  // What Start runs: checked tasks still to do; a finished one is redone only from its row (by name)
  const selectedRunnable = tasksToStart(activeTasks)
  const willSubmit = selectedRunnable.filter((i) => i.completionMode === 'fill-and-submit' && laneOf(i) === 'fillable')
  const stillToDo = toDoCounts.stillToStart
  const startButton = startButtonOf(selectedRunnable.length, stillToDo)
  // Filter-safe unchecked count is derived from visibleTasks inside renderList()
  const setsToSubmit = (i: PortalMissionItem): boolean => i.completionMode === 'fill-and-submit' && laneOf(i) === 'fillable'
  const redoTask = (i: PortalMissionItem): void => {
    if (setsToSubmit(i)) setRedoConfirm(i)
    else void api.runMission({ itemIds: [i.id] })
  }

  // With the student's own browser there is nothing to set up: their open portal tab is the connection.
  // With AutoFill Desk's browser the app needs the portal's address first.
  const appBrowser = state.browserTransport === 'app-browser'
  const knowsClasses = state.courseMap.length > 0
  const connected = !appBrowser || Boolean(state.portalHomeUrl) || knowsClasses
  const dueWeek = activeTasks.filter((i) => {
    const g = dueGroupOf(i, nowDate)
    return g === 'today' || g === 'week'
  }).length
  const overdue = activeTasks.filter((i) => dueGroupOf(i, nowDate) === 'overdue').length

  // ---------------------------------------------------------------- empty state of the list

  type Empty = 'not-connected' | 'never-checked' | 'nothing-due' | 'no-match' | null
  const empty: Empty =
    view !== 'list' || (portalScanning && !mission)
      ? null
      : !mission
        ? connected
          ? 'never-checked'
          : 'not-connected'
        : activeTasks.length === 0
          ? 'nothing-due'
          : visibleTasks.length === 0
            ? 'no-match'
            : null
  // The empty state carries the one action; the header doesn't repeat it (or offer it before the school is set up)
  const emptyCarriesCheck = empty === 'never-checked' || empty === 'nothing-due' || empty === 'not-connected'
  const engineFirst = noKey && (empty === 'never-checked' || empty === 'not-connected')
  const checking = portalScanning || mission?.status === 'scanning'
  const checkDisabled = checking || running || noKey

  const summary = (() => {
    if (checking && !mission) return 'Checking your school portal for work…'
    if (!mission) return connected ? 'Not checked yet' : 'Your school isn’t connected yet'
    const parts: string[] = [toDoWords(toDoCounts)]
    if (toDoCounts.toDo > 0) {
      if (overdue > 0) parts.push(`${overdue} overdue`)
      parts.push(dueWeek === 0 ? 'nothing due this week' : `${dueWeek} due this week`)
      if (activeTasks.length > dueWeek + overdue) parts.push(`${activeTasks.length - dueWeek - overdue} later`)
    }
    return `${parts.join(' · ')} · checked ${relativeTime(mission.scannedAt, now)}`
  })()

  const missingScreen = Boolean(permissions && permissions.screen !== 'granted')
  const missingAccess = Boolean(permissions && !permissions.accessibility)
  const showPermNudge = isMac && !noKey && !dismissedPerms && (missingScreen || missingAccess)
  const quickDeliverable =
    state.lastDeliverable && state.lastDeliverable.createdAt !== dismissedDeliverableAt ? state.lastDeliverable : null
  const silentCourses = mission?.silentCourses ?? []
  const hasTasks = activeTasks.length > 0

  // ---------------------------------------------------------------- pieces

  /** `toolsOnly`: just a file's own tools (teleprompter, ask for a change), under a task's result block */
  const renderDeliverable = (
    keyPrefix: string,
    title: string,
    deliverable: PortalDeliverableSummary,
    course = '',
    toolsOnly = false
  ): React.JSX.Element => {
    const scriptFile = deliverable.files.find((f) => f.kind === 'script')
    const otherFiles = deliverable.files.filter((f) => f !== scriptFile)
    const tpKey = `${keyPrefix}:${scriptFile?.path ?? 'script'}`
    const rKey = `${keyPrefix}:refine`
    const rBusy = refineBusy[rKey] === true
    const tpBusy = teleprompterFeedback[tpKey] === 'Loading…'
    const teleprompterBtn = scriptFile ? (
      <button
        type="button"
        className="af-btn af-btn--sm"
        disabled={tpBusy}
        title="Load speaker notes directly into the Stealth Bookmark Teleprompter"
        onClick={() => void loadTeleprompter(tpKey, title, scriptFile.path)}
      >
        {teleprompterFeedback[tpKey] || 'Load in Teleprompter'}
      </button>
    ) : null
    const activeTags = refineTags[rKey] ?? []
    const receipt = refineReceipt[rKey]
    const refineBox = (
      <div className="deliv-feedback-block">
        <div className="deliv-line" style={{ marginTop: '6px' }}>
          <strong>Want to fix something?</strong> Pick a quick fix or tell the app what to change:
        </div>
        <div className="preset-row" style={{ marginTop: '6px', marginBottom: '6px' }}>
          {CRITIQUE_CHIPS.map((chip) => {
            const active = activeTags.includes(chip.tag)
            return (
              <button
                key={chip.tag}
                type="button"
                disabled={rBusy}
                aria-pressed={active}
                className={`preset-pill ${active ? 'is-active' : ''}`}
                onClick={() => toggleCritiqueChip(rKey, chip)}
              >
                {chip.label}
              </button>
            )
          })}
        </div>
        <div className="deliv-refine">
          <input
            type="text"
            className="af-input"
            aria-label={`Request a fix for ${title}`}
            placeholder="Or describe what to change (e.g. “focus slide 3 on the case study”)…"
            value={refineInput[rKey] || ''}
            disabled={rBusy}
            onChange={(e) => setRefineInput((p) => ({ ...p, [rKey]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !rBusy) {
                e.preventDefault()
                void refine(rKey, deliverable, title, course)
              }
            }}
          />
          <button
            type="button"
            className="af-btn af-btn--sm"
            disabled={rBusy || noKey || portalScanning || running || !(refineInput[rKey] || '').trim()}
            onClick={() => void refine(rKey, deliverable, title, course)}
          >
            {rBusy ? 'Applying fix…' : 'Apply fix'}
          </button>
        </div>
        {receipt && (
          <div className={receipt.isError ? 'af-error' : 'deliv-line'} style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            <span>{receipt.text}</span>
            {receipt.canUndo && (
              <button
                type="button"
                className="af-btn af-btn--quiet af-btn--sm"
                disabled={rBusy}
                onClick={() => void undoDeliverableFix(rKey, deliverable.folderPath)}
              >
                Undo change
              </button>
            )}
          </div>
        )}
        {receipt?.guardNote && <div className="af-hint" style={{ marginTop: '4px' }}>{receipt.guardNote}</div>}
      </div>
    )
    if (toolsOnly) {
      return (
        <>
          {teleprompterBtn && <div className="deliv-actions">{teleprompterBtn}</div>}
          {refineBox}
        </>
      )
    }
    return (
      <div className="deliv-block">
        <div className="deliv-actions">
          {otherFiles.map((f) => (
            <button key={f.path} type="button" className="af-btn af-btn--sm" onClick={() => void api.openLocalPath(f.path)}>
              Open {f.label}
            </button>
          ))}
          {scriptFile && (
            <>
              {teleprompterBtn}
              <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.openLocalPath(scriptFile.path)}>
                Script (.md)
              </button>
            </>
          )}
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.openLocalPath(deliverable.folderPath)}>
            Show in folder
          </button>
        </div>
        {deliverable.groundedSources && deliverable.groundedSources.length > 0 && (
          <div className="deliv-line">
            <strong>Sources used:</strong> {deliverable.groundedSources.map((s) => s.title).join(' · ')}
          </div>
        )}
        {deliverable.humanSteps.length > 0 && (
          <div className="deliv-line">
            <strong>Left for you</strong>
            <ul className="deliv-steps">
              {deliverable.humanSteps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        )}
        {refineBox}
      </div>
    )
  }
  const renderDeliverableTools = (keyPrefix: string, title: string, deliverable: PortalDeliverableSummary, course = ''): React.JSX.Element =>
    renderDeliverable(keyPrefix, title, deliverable, course, true)

  /** Feedback / fix bar for drafted discussion posts & open-writing responses (no file deliverable). */
  const renderWritingRefineTools = (keyPrefix: string, item: PortalMissionItem): React.JSX.Element => {
    const rKey = `${keyPrefix}:write-refine`
    const rBusy = refineBusy[rKey] === true
    const activeTags = refineTags[rKey] ?? []
    const receipt = refineReceipt[rKey]
    return (
      <div className="deliv-feedback-block">
        <div className="deliv-line" style={{ marginTop: '6px' }}>
          <strong>Want to fix something?</strong> Pick a quick fix or tell the app what to revise:
        </div>
        <div className="preset-row" style={{ marginTop: '6px', marginBottom: '6px' }}>
          {CRITIQUE_CHIPS.map((chip) => {
            const active = activeTags.includes(chip.tag)
            return (
              <button
                key={chip.tag}
                type="button"
                disabled={rBusy}
                aria-pressed={active}
                className={`preset-pill ${active ? 'is-active' : ''}`}
                onClick={() => toggleCritiqueChip(rKey, chip)}
              >
                {chip.label}
              </button>
            )
          })}
        </div>
        <div className="deliv-refine">
          <input
            type="text"
            className="af-input"
            aria-label={`Request a fix for ${item.title}`}
            placeholder="Or describe what to change (e.g. “sound more casual”, “mention Week 6”)…"
            value={refineInput[rKey] || ''}
            disabled={rBusy}
            onChange={(e) => setRefineInput((p) => ({ ...p, [rKey]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !rBusy) {
                e.preventDefault()
                void refineWriting(rKey, item)
              }
            }}
          />
          <button
            type="button"
            className="af-btn af-btn--sm"
            disabled={rBusy || noKey || portalScanning || running || !(refineInput[rKey] || '').trim()}
            onClick={() => void refineWriting(rKey, item)}
          >
            {rBusy ? 'Applying fix…' : 'Apply fix'}
          </button>
        </div>
        {receipt && (
          <div className={receipt.isError ? 'af-error' : 'deliv-line'} style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            <span>{receipt.text}</span>
            {receipt.canUndo && (
              <button
                type="button"
                className="af-btn af-btn--quiet af-btn--sm"
                disabled={rBusy}
                onClick={() => void undoWritingFix(rKey, item.id)}
              >
                Undo change
              </button>
            )}
          </div>
        )}
        {receipt?.guardNote && <div className="af-hint" style={{ marginTop: '4px' }}>{receipt.guardNote}</div>}
      </div>
    )
  }

  const renderTaskFeedbackTools = (keyPrefix: string, item: PortalMissionItem): React.ReactNode => {
    if (item.deliverable && fileToolsApply(item)) {
      return renderDeliverableTools(keyPrefix, item.title, item.deliverable, item.course)
    }
    if (item.result?.written && item.result.written.length > 0) {
      return renderWritingRefineTools(keyPrefix, item)
    }
    return null
  }

  const alertImportanceChip = (item: PortalMissionItem): React.JSX.Element | null => {
    const due = plainDue(item, nowDate)
    const chip = importanceChipOf(item, null, due === 'No date' ? '' : due)
    return chip ? <Chip tone={chip.tone}>{chip.label}</Chip> : null
  }

  const renderTaskRow = (item: PortalMissionItem): React.JSX.Element => {
    const lane = laneOf(item)
    const canRun = Boolean(item.url)
    const isOpen = Boolean(expanded[item.id])
    const status = statusOf(item, mission?.status)
    const group = dueGroupOf(item, nowDate)
    const chips = rowChipsOf(item, nowDate)
    const isCurrent = mission?.currentItemId === item.id
    const lockRow = isMissionRunning && isCurrent
    const hasSummary = Boolean(item.summary && item.summary.toLowerCase() !== item.title.toLowerCase() && item.summary !== item.importanceReason)
    const showTopic = lane === 'copilot-prep' && canRun && (item.status === 'pending' || item.status === 'error')
    // A task that ran to an end opens to its result block (TaskResult); the note sits inside it
    const showResult = hasTaskResult(item) && item.status !== 'pending' && item.status !== 'running'
    const extraOpen =
      (isOpen && (hasSummary || showTopic || item.appPartHint || item.studentPartHint)) ||
      Boolean(item.note) ||
      Boolean(item.questionNeeded) ||
      Boolean(item.studentQuestion) ||
      showResult
    const modeMeta = PORTAL_COMPLETION_MODES.find((m) => m.value === item.completionMode)

    return (
      <div key={item.id} className={`task-row ${isCurrent && isMissionRunning ? 'is-running' : ''}`}>
        <div className="task-check">
          {canRun && isTaskFinished(item) ? (
            <span className="task-check-done" role="img" aria-label={`${item.title} is finished; Start leaves it out`} title="Finished — Start leaves it out. To redo it, use Do it again below.">
              ✓
            </span>
          ) : canRun ? (
            <input
              type="checkbox"
              checked={item.selected}
              disabled={isMissionRunning}
              aria-label={`Include ${item.title} when you press Start`}
              onChange={(e) => patchItem(item.id, { selected: e.target.checked })}
            />
          ) : (
            <span className="task-check-none" title="No link found — open it on your portal" />
          )}
        </div>

        <div className="task-main">
          <div className="task-title-line">
            <button
              type="button"
              className="task-title"
              aria-expanded={isOpen}
              title={item.title}
              onClick={() => setExpanded((p) => ({ ...p, [item.id]: !p[item.id] }))}
            >
              {item.title}
            </button>
            {chips.length > 0 && (
              <span className="task-chips">
                {chips.map((c) => (
                  <Chip key={c.kind} tone={c.tone}>
                    {c.label}
                  </Chip>
                ))}
              </span>
            )}
          </div>
          <div className="task-meta">
            <span className="task-course">{item.course || 'General'}</span>
            <span className="sep">·</span>
            <span className={`task-does lane--${lane}`} title={item.appPartHint || undefined}>
              {whatAppDoes(item)}
            </span>
          </div>
        </div>

        <div className="task-side">
          {status && <Chip tone={status.tone}>{status.label}</Chip>}
          <span
            className={`task-due ${group === 'overdue' ? 'task-due--late' : group === 'today' ? 'task-due--soon' : ''}`}
            title={item.dueLabel || undefined}
          >
            {plainDue(item, nowDate)}
          </span>
          {lane === 'fillable' && canRun ? (
            <select
              className="af-select af-select--sm task-mode"
              value={item.completionMode}
              disabled={isMissionRunning}
              aria-label={`How far the app goes on ${item.title}`}
              title={modeMeta?.description}
              onChange={(e) => patchItem(item.id, { completionMode: e.target.value as PortalCompletionMode })}
            >
              {PORTAL_COMPLETION_MODES.map((m) => (
                <option key={m.value} value={m.value} title={m.description}>
                  {m.label}
                </option>
              ))}
            </select>
          ) : (
            <span className="task-mode-fixed">{lane === 'student-only' ? 'You do this' : canRun ? 'Prepares files' : 'Manual'}</span>
          )}
          <div className="task-actions">
            <button
              type="button"
              className="icon-btn"
              title="Mark as done"
              aria-label={`Mark ${item.title} as done`}
              disabled={lockRow}
              onClick={() => patchItem(item.id, { status: 'completed', selected: false })}
            >
              ✓
            </button>
            <button
              type="button"
              className="icon-btn"
              title="Open on your portal"
              aria-label={`Open ${item.title} on your portal`}
              disabled={!item.url}
              onClick={() => void api.openPortalUrl(item.url)}
            >
              ↗
            </button>
            <button
              type="button"
              className="icon-btn ap-icon-btn--danger"
              title="Remove from the list"
              aria-label={`Remove ${item.title} from the list`}
              disabled={lockRow}
              onClick={() => void removeItems([item.id], `Removed “${item.title}”`)}
            >
              ×
            </button>
          </div>
        </div>

        {extraOpen && (
          <div className="task-extra">
            {isOpen && hasSummary && <p className="task-details">{item.summary}</p>}
            {isOpen && (item.appPartHint || item.studentPartHint) && (
              <div className="task-status-line task-split">
                {item.appPartHint && <span>App: {item.appPartHint}</span>}
                {item.studentPartHint && <span className="task-you">You: {item.studentPartHint}</span>}
              </div>
            )}
            {isOpen && showTopic && (
              <input
                type="text"
                className="af-input task-topic"
                defaultValue={item.topicHint || ''}
                disabled={isMissionRunning}
                placeholder="Optional topic or angle (e.g. rural microfinance, 8-minute talk)"
                aria-label={`Topic or angle for ${item.title}`}
                onBlur={(e) => {
                  const next = e.target.value.trim()
                  if (next !== (item.topicHint || '')) patchItem(item.id, { topicHint: next })
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
              />
            )}
            {item.note && !showResult && <div className="task-status-line">{item.note}</div>}
            {item.questionNeeded && (
              <QuestionAskBox
                key={`${item.id}:${item.questionNeeded.where}`}
                title={item.title}
                initial={item.studentQuestion || ''}
                disabled={lockRow}
                onSave={(question) => api.updateMissionItem(item.id, { studentQuestion: question }).then(setMission)}
              />
            )}
            {!item.questionNeeded && item.studentQuestion && (
              <div className="ap-question-given" title={item.studentQuestion}>
                <strong>Your question:</strong> {item.studentQuestion}
              </div>
            )}
            {showResult && (
              <TaskResult
                item={item}
                onOpenFile={(p) => void api.openLocalPath(p)}
                onOpenPage={(u) => void api.openPortalUrl(u)}
                onRedo={canRun && isTaskFinished(item) ? () => redoTask(item) : undefined}
                redoDisabled={isMissionRunning || running || confirmSubmit || Boolean(redoConfirm)}
                extra={renderTaskFeedbackTools(item.id, item)}
              />
            )}
          </div>
        )}
      </div>
    )
  }

  // ---------------------------------------------------------------- progress

  const renderProgress = (): React.JSX.Element => {
    const where = progress.active ? progress.where : undefined
    const w = where ? describeWhere(where) : null
    const runningItem = mission?.items.find((i) => i.id === mission.currentItemId)
    const heading = w?.heading || (runningItem ? `${runningItem.course} · ${runningItem.title}` : '')
    const step = w?.step || progress.title || (checking ? 'Checking for new work' : 'Working')
    const detail = w
      ? [w.item ? `“${w.item}”` : '', ...w.counts].filter(Boolean).join(' · ')
      : progress.detail
    const fraction = w?.fraction ?? (progress.total > 0 ? Math.min(1, progress.completed / progress.total) : null)
    const since = w?.since ?? null
    const runPos = w?.taskCount || (progress.total > 0 && !w ? `${progress.completed} of ${progress.total}` : '')
    // A task of a run shows its step list (TaskSteps), which carries the current step's detail
    const steps = where && w && where.task && where.step !== 'finding-work' ? (
      <TaskSteps where={where} words={w} item={runningItem} now={now} paused={mission?.status === 'paused'} />
    ) : null
    return (
      <section className="progress-panel" role="status" aria-live="polite">
        <div className="progress-top">
          <div className="progress-copy">
            {heading && <span className="progress-where">{heading}</span>}
            {!steps && (
              <span className="progress-step">
                {mission?.status === 'paused' ? 'Paused' : step}
                {detail ? <span className="progress-detail"> — {detail}</span> : null}
              </span>
            )}
            {!steps && w?.slow && <span className="progress-slow">{w.slow}</span>}
          </div>
          <div className="page-actions">
            {isMissionRunning && (
              <>
                <button type="button" className="af-btn af-btn--sm" onClick={() => void api.togglePauseMission().then(setMission)}>
                  {mission?.status === 'paused' ? 'Resume' : 'Pause'}
                </button>
                <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.skipCurrentMissionItem()}>
                  Skip this task
                </button>
              </>
            )}
            <button
              type="button"
              className="af-btn af-btn--sm af-btn--danger"
              onClick={() => {
                setPortalScanning(false)
                void api.stopRun()
              }}
            >
              Stop
            </button>
          </div>
        </div>
        {steps}
        <div className="progress-foot">
          <div
            className="progress-track"
            role="progressbar"
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={fraction !== null ? Math.round(fraction * 100) : undefined}
          >
            <div
              className={`progress-fill ${fraction === null ? 'is-indeterminate' : ''}`}
              style={fraction !== null ? { width: `${Math.max(2, Math.round(fraction * 100))}%` } : undefined}
            />
          </div>
          {runPos && <span className="progress-time">{runPos}</span>}
          {since && !steps && <span className="progress-time">{formatElapsed(now - since)} so far</span>}
        </div>
      </section>
    )
  }

  // ---------------------------------------------------------------- views

  const renderEmpty = (): React.JSX.Element | null => {
    // Nothing can be checked until the engine is set up: that is the one action, not a disabled button
    if (engineFirst) {
      return (
        <div className="empty-state">
          <strong>Set up the app’s engine first</strong>
          <p>The engine reads your school portal and writes your answers. Once it is set up, check for new work here.</p>
          <button type="button" className="af-btn af-btn--primary" onClick={() => openSettings('advanced')}>
            Set up engine
          </button>
        </div>
      )
    }
    switch (empty) {
      case 'not-connected':
        return (
          <div className="empty-state">
            <strong>Connect your school</strong>
            <p>Add your school portal’s address and sign in once, and AutoFill Desk lists everything due.</p>
            <button type="button" className="af-btn af-btn--primary" onClick={() => openSettings('school')}>
              Connect your school
            </button>
          </div>
        )
      case 'never-checked':
        return (
          <div className="empty-state">
            <strong>Not checked yet</strong>
            <p>
              {appBrowser
                ? 'The app looks through your classes and lists everything due, soonest first.'
                : knowsClasses
                  ? 'Keep your school portal open in your browser. The app looks through your classes and lists everything due, soonest first.'
                  : 'Open your school portal in your browser. The app finds your classes first, then lists everything due, soonest first.'}
            </p>
            <button type="button" className="af-btn af-btn--primary" disabled={checkDisabled} onClick={() => void checkForWork()}>
              {checking ? 'Checking…' : 'Check for new work'}
            </button>
          </div>
        )
      case 'nothing-due':
        return (
          <div className="empty-state">
            <strong>Nothing due</strong>
            <p>
              Checked {mission ? relativeTime(mission.scannedAt, now) : ''}.
              {activeAlerts.length > 0 ? ` ${activeAlerts.length} alert${activeAlerts.length === 1 ? '' : 's'} in Alerts.` : ''}
            </p>
            <button type="button" className="af-btn af-btn--primary" disabled={checkDisabled} onClick={() => void checkForWork()}>
              {checking ? 'Checking…' : 'Check again'}
            </button>
          </div>
        )
      case 'no-match':
        return (
          <div className="empty-state empty-state--quiet">
            <strong>Nothing matches this filter</strong>
            <button
              type="button"
              className="af-btn af-btn--sm"
              onClick={() => {
                setSearch('')
                setCourseFilter('all')
              }}
            >
              Show everything
            </button>
          </div>
        )
      default:
        return null
    }
  }

  const completedSummary = completedSummaryOf(visibleDone)
  const renderCompletedSummary = (): React.JSX.Element | null => {
    if (!completedSummary) return null
    return (
      <div className="done-summary-line">
        <span>{completedSummary.label}</span>
        <span className="sep" aria-hidden="true">
          ·
        </span>
        <button
          type="button"
          className="af-link-btn af-link--muted done-summary-action"
          onClick={() => setView('done')}
        >
          {completedSummary.actionLabel}
        </button>
      </div>
    )
  }

  const renderList = (): React.JSX.Element | null => {
    if (empty) {
      return (
        <>
          {renderEmpty()}
          {(empty === 'nothing-due' || empty === 'no-match') && renderCompletedSummary()}
        </>
      )
    }
    if (!mission) return null
    return (
      <>
        <div className="task-groups">
          {groups.map((g) => (
            <section key={g.key} className={`task-group ${g.tone ? `task-group--${g.tone}` : ''}`}>
              <div className="task-group-head">
                <h3>
                  {g.label}
                  <span className="seg-count">{g.items.length}</span>
                </h3>
                {!isMissionRunning && g.items.length > 1 && (
                  <button
                    type="button"
                    className="af-link-btn af-link--muted"
                    onClick={() => void removeItems(g.items.map((i) => i.id), `Removed “${g.label}” (${g.items.length})`)}
                  >
                    Remove these
                  </button>
                )}
              </div>
              <div className="task-list">{g.items.map(renderTaskRow)}</div>
            </section>
          ))}
        </div>
        {renderCompletedSummary()}
        {!isMissionRunning && hasTasks && confirmSubmit && willSubmit.length > 0 && (
          <ModeConfirm
            tasks={willSubmit}
            submitOff={state.submitOff}
            onCancel={() => setConfirmSubmit(false)}
            onConfirm={() => {
              setConfirmSubmit(false)
              void api.runMission()
            }}
          />
        )}
        {!isMissionRunning && hasTasks && (
          <div className="run-bar">
            <div className="list-tools">
              <span className="run-bar-copy">
                {startCountWords(selectedRunnable.length, stillToDo, toDoCounts.waiting)} · {sendSentence(willSubmit.length, state.submitOff)}
              </span>
              <button
                type="button"
                className="af-link-btn"
                onClick={() =>
                  void api
                    .bulkUpdateMissionItems(visibleTasks.filter((i) => Boolean(i.url)).map((i) => i.id), { selected: true })
                    .then(setMission)
                }
              >
                Check all
              </button>
              <button
                type="button"
                className="af-link-btn"
                onClick={() => void api.bulkUpdateMissionItems(visibleTasks.map((i) => i.id), { selected: false }).then(setMission)}
              >
                None
              </button>
              {(() => {
                const visibleUnchecked = visibleTasks.filter((i) => !i.selected)
                return visibleUnchecked.length > 0 ? (
                  <button
                    type="button"
                    className="af-link-btn af-link--muted"
                    onClick={() =>
                      void removeItems(
                        visibleUnchecked.map((i) => i.id),
                        `Removed ${visibleUnchecked.length} unchecked task${visibleUnchecked.length === 1 ? '' : 's'}`
                      )
                    }
                  >
                    Remove unchecked
                  </button>
                ) : null
              })()}
              <button type="button" className="af-link-btn af-link--muted" onClick={() => void clearList()}>
                Clear list
              </button>
            </div>
            {startButton.primary ? (
              <button
                type="button"
                className="af-btn af-btn--primary"
                disabled={startButton.disabled || running || portalScanning || noKey || confirmSubmit || Boolean(redoConfirm)}
                onClick={() => (willSubmit.length > 0 ? setConfirmSubmit(true) : void api.runMission())}
              >
                {startButton.label}
              </button>
            ) : (
              <span className="run-bar-none">{startButton.label}</span>
            )}
          </div>
        )}
      </>
    )
  }

  const renderAlerts = (): React.JSX.Element => {
    if (visibleAlerts.length === 0) {
      return (
        <div className="empty-state empty-state--quiet">
          <strong>No alerts</strong>
          <p>Messages from instructors, meeting requests, room changes and other notes appear here.</p>
        </div>
      )
    }
    const alertGroups = [
      { key: 'action_needed', label: 'Needs you', items: visibleAlerts.filter((i) => i.bucket === 'action_needed') },
      { key: 'upcoming', label: 'Coming up', items: visibleAlerts.filter((i) => i.bucket === 'upcoming') },
      { key: 'note', label: 'Announcements and notes', items: visibleAlerts.filter((i) => i.bucket === 'note') }
    ].filter((g) => g.items.length > 0)
    return (
      <div className="task-groups">
        {alertGroups.map((g) => (
          <section key={g.key} className="task-group">
            <div className="task-group-head">
              <h3>
                {g.label}
                <span className="seg-count">{g.items.length}</span>
              </h3>
            </div>
            <div className="task-list">
              {g.items.map((item) => (
                <div key={item.id} className="alert-row">
                  <div className="alert-top">
                    <div className="task-main">
                      <div className="task-title-line">
                        <span className="task-title task-title--plain">{item.title}</span>
                        {alertImportanceChip(item)}
                      </div>
                      <div className="task-meta">
                        <span className="task-course">{item.course || 'General'}</span>
                        {item.dueLabel && (
                          <>
                            <span className="sep">·</span>
                            <span>{plainDue(item, nowDate)}</span>
                          </>
                        )}
                      </div>
                    </div>
                    <div className="task-actions">
                      <button
                        type="button"
                        className="icon-btn"
                        title="Mark as handled"
                        aria-label={`Mark ${item.title} as handled`}
                        onClick={() => patchItem(item.id, { status: 'completed' })}
                      >
                        ✓
                      </button>
                      {item.url && (
                        <button
                          type="button"
                          className="icon-btn"
                          title="Open on your portal"
                          aria-label={`Open ${item.title} on your portal`}
                          onClick={() => void api.openPortalUrl(item.url)}
                        >
                          ↗
                        </button>
                      )}
                      <button
                        type="button"
                        className="icon-btn ap-icon-btn--danger"
                        title="Remove"
                        aria-label={`Remove ${item.title}`}
                        onClick={() => void removeItems([item.id], `Removed “${item.title}”`)}
                      >
                        ×
                      </button>
                    </div>
                  </div>
                  {item.summary && <p className="alert-summary">{item.summary}</p>}
                  {item.suggestedAction && (
                    <div className="action-box">
                      {item.suggestedAction.kind === 'email' && (
                        <>
                          <div className="action-box-head">
                            <span>Drafted email{item.suggestedAction.recipient ? ` to ${item.suggestedAction.recipient}` : ''}</span>
                            <div className="af-inline-compact">
                              <button
                                type="button"
                                className="af-btn af-btn--quiet af-btn--sm"
                                onClick={() => copyDraftEmail(item.id, item.suggestedAction?.subject, item.suggestedAction?.body)}
                              >
                                {copiedEmailId === item.id ? 'Copied' : 'Copy draft'}
                              </button>
                              <a
                                className="af-btn af-btn--sm"
                                href={`mailto:${encodeURIComponent(item.suggestedAction.recipient || '')}?subject=${encodeURIComponent(
                                  item.suggestedAction.subject || item.title
                                )}&body=${encodeURIComponent(item.suggestedAction.body || '')}`}
                              >
                                Open in mail
                              </a>
                            </div>
                          </div>
                          {item.suggestedAction.subject && <div className="draft-subject">Subject: {item.suggestedAction.subject}</div>}
                          {item.suggestedAction.body && <p className="draft-body">{item.suggestedAction.body}</p>}
                        </>
                      )}
                      {item.suggestedAction.kind === 'calendar' && (
                        <div className="action-box-head">
                          <div>
                            <div className="draft-subject">{item.suggestedAction.eventTitle || item.title}</div>
                            <div className="af-muted">
                              {[item.suggestedAction.eventDate, item.suggestedAction.eventTime, item.suggestedAction.eventLocation]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          </div>
                          <button type="button" className="af-btn af-btn--sm" onClick={() => void exportCalendar(item.id)}>
                            {calendarFeedback[item.id] || 'Add to calendar'}
                          </button>
                        </div>
                      )}
                      {item.suggestedAction.kind === 'manual' && <span>{item.suggestedAction.label}</span>}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </section>
        ))}
      </div>
    )
  }

  const renderDone = (): React.JSX.Element => {
    if (visibleDone.length === 0) {
      return (
        <div className="empty-state empty-state--quiet">
          <strong>Nothing done yet</strong>
          <p>Finished tasks and anything you mark with ✓ move here, with the files the app made.</p>
        </div>
      )
    }
    return (
      <section className="task-group">
        <div className="task-group-head">
          <h3>
            Done
            <span className="seg-count">{visibleDone.length}</span>
          </h3>
          {!isMissionRunning && visibleDone.length > 0 && (
            <button
              type="button"
              className="af-link-btn af-link--muted"
              onClick={() =>
                void removeItems(
                  visibleDone.map((i) => i.id),
                  `Cleared ${visibleDone.length} finished item${visibleDone.length === 1 ? '' : 's'}`
                )
              }
            >
              {effectiveCourse !== 'all' || q ? 'Clear shown' : 'Clear all'}
            </button>
          )}
        </div>
        <div className="task-list">
          {visibleDone.map((item) => {
            const st = statusOf(item, mission?.status)
            return (
              <div key={item.id} className="task-row">
                <div className="task-check" aria-hidden="true">
                  {item.status === 'skipped' ? (
                    <span className="task-check-skipped">–</span>
                  ) : (
                    <span className="task-check-done">✓</span>
                  )}
                </div>
                <div className="task-main">
                  <div className="task-title-line">
                    <span className="task-title task-title--plain task-title--done">{item.title}</span>
                  </div>
                  <div className="task-meta">
                    <span className="task-course">{item.course || 'General'}</span>
                    {item.note && (
                      <>
                        <span className="sep">·</span>
                        <span>{item.note}</span>
                      </>
                    )}
                  </div>
                </div>
                <div className="task-side">
                  {st && <Chip tone={st.tone}>{st.label}</Chip>}
                  <span className="task-due">{plainDue(item, nowDate)}</span>
                  <div className="task-actions">
                    <button
                      type="button"
                      className="af-btn af-btn--quiet af-btn--sm"
                      title="Move back to the list"
                      onClick={() => patchItem(item.id, { status: 'pending' })}
                    >
                      Reopen
                    </button>
                    <button
                      type="button"
                      className="icon-btn ap-icon-btn--danger"
                      title="Remove for good"
                      aria-label={`Remove ${item.title}`}
                      onClick={() => void removeItems([item.id], `Removed “${item.title}”`)}
                    >
                      ×
                    </button>
                  </div>
                </div>
                {hasTaskResult(item) && (
                  <div className="task-extra">
                    <TaskResult
                      item={item}
                      defaultOpen={false}
                      onOpenFile={(p) => void api.openLocalPath(p)}
                      onOpenPage={(u) => void api.openPortalUrl(u)}
                      onRedo={item.bucket === 'task' && item.url ? () => redoTask(item) : undefined}
                      redoDisabled={isMissionRunning || running || portalScanning || noKey || confirmSubmit || Boolean(redoConfirm)}
                      extra={renderTaskFeedbackTools(`done-${item.id}`, item)}
                    />
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>
    )
  }

  const portalHost = (() => {
    if (!state.portalHomeUrl) return ''
    try {
      return new URL(state.portalHomeUrl).hostname
    } catch {
      return state.portalHomeUrl
    }
  })()

  const renderClasses = (): React.JSX.Element => (
    <div className="task-groups">
      {classCandidates && (
        <section className="section">
          <div className="section-head">
            <div>
              <h2>Confirm your classes</h2>
              <p>Only this term’s classes are checked. Uncheck any you don’t want the app to look at.</p>
            </div>
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setClassCandidates(null)}>
              Cancel
            </button>
          </div>
          <div className="task-list">
            {classCandidates.map((cand, idx) => (
              <label key={`${cand.name}_${idx}`} className={`class-pick-row ${cand.termStatus !== 'active' ? 'is-inactive-term' : ''}`}>
                <span className="task-check">
                  <input
                    type="checkbox"
                    checked={cand.selected}
                    onChange={(e) => {
                      const checked = e.target.checked
                      setClassCandidates((prev) => (prev ? prev.map((c, i) => (i === idx ? { ...c, selected: checked } : c)) : null))
                    }}
                  />
                </span>
                <span className="task-title task-title--plain cm-picker-name">{cand.name}</span>
                <span className="af-muted">{cand.termLabel || ''}</span>
                <Chip tone={cand.termStatus === 'active' ? 'ok' : 'neutral'}>
                  {cand.termStatus === 'active' ? 'This term' : cand.termStatus === 'past' ? 'Past' : 'Upcoming'}
                </Chip>
              </label>
            ))}
          </div>
          <div className="class-pick-foot">
            <span className="af-muted">
              {classCandidates.filter((c) => c.selected).length} of {classCandidates.length} checked
            </span>
            <button
              type="button"
              className="af-btn af-btn--primary"
              disabled={portalScanning || classCandidates.filter((c) => c.selected).length === 0}
              onClick={() => void confirmClasses(classCandidates)}
            >
              {portalScanning ? 'Finding what is due…' : classCandidates.filter((c) => c.selected).length === 1 ? 'Use this class' : `Use these ${classCandidates.filter((c) => c.selected).length} classes`}
            </button>
          </div>
        </section>
      )}

      <section className="section">
        <div className="section-head">
          <div>
            <h2>Your classes</h2>
            <p>
              Where the app looks for each class’s work.
              {portalHost && (
                <>
                  {' '}
                  School portal:{' '}
                  <button type="button" className="af-link" title={state.portalHomeUrl} onClick={() => void api.openPortalUrl(state.portalHomeUrl)}>
                    {portalHost} ↗
                  </button>
                </>
              )}
            </p>
          </div>
          <div className="page-actions">
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setShowAddClass((v) => !v)}>
              {showAddClass ? 'Close' : 'Add a class'}
            </button>
            {!appBrowser && (
              <button
                type="button"
                className="af-btn af-btn--quiet af-btn--sm"
                disabled={portalScanning || running || noKey}
                title="Read the page open in your browser and add what is due on it to the list"
                onClick={() => void readOpenTab()}
              >
                Read the open tab
              </button>
            )}
            <button
              type="button"
              className="af-btn af-btn--sm"
              disabled={portalScanning || running || noKey}
              onClick={() => void findClassesAgain()}
            >
              {state.courseMap.length ? 'Find my classes again' : 'Find my classes'}
            </button>
          </div>
        </div>

        {showAddClass && (
          <form
            className="class-add"
            onSubmit={(e) => {
              e.preventDefault()
              void addCourse(false)
            }}
          >
            <input
              className="af-input"
              aria-label="Class or inbox name"
              placeholder="Class or inbox name (e.g. ECON-321, School Email)"
              value={newCourseName}
              onChange={(e) => setNewCourseName(e.target.value)}
            />
            <input
              className="af-input"
              aria-label="Address (optional)"
              placeholder="Address (optional — e.g. a homework site)"
              value={newCourseUrl}
              onChange={(e) => setNewCourseUrl(e.target.value)}
            />
            {!appBrowser && (
              <button type="button" className="af-btn af-btn--quiet" disabled={!newCourseName.trim()} onClick={() => void addCourse(true)}>
                Use the open tab
              </button>
            )}
            <button type="submit" className="af-btn" disabled={!newCourseName.trim()}>
              Add
            </button>
          </form>
        )}

        {state.courseMap.length === 0 ? (
          classCandidates ? null : <div className="empty-state empty-state--quiet">
            <strong>No classes yet</strong>
            <p>Check for new work and the app finds your classes on your school portal first.</p>
          </div>
        ) : (
          <div className="task-list">
            {state.courseMap.map((c) => {
              const loc: CourseWorkLocation = !c.enabled ? 'in-person' : c.location
              const notes = state.courseContextCounts?.[c.id] ?? 0
              return (
                <div key={c.id} className={`class-row ${!c.enabled ? 'is-disabled' : ''}`}>
                  <div className="class-row-main">
                    <div className="task-title-line">
                      <span className="task-title task-title--plain">{c.name}</span>
                      {c.needsSignIn && <Chip tone="warn">Sign-in needed</Chip>}
                    </div>
                    <div className="task-meta">
                      {c.workUrl ? (
                        <button type="button" className="class-link" title={c.workUrl} onClick={() => void api.openPortalUrl(c.workUrl)}>
                          {c.workLabel || 'Open where its work is'} ↗
                        </button>
                      ) : (
                        <span>{c.workLabel || 'No link set'}</span>
                      )}
                      {c.lastCheckedAt ? (
                        <>
                          <span className="sep">·</span>
                          <span>checked {relativeTime(c.lastCheckedAt, now)}</span>
                        </>
                      ) : null}
                      {notes > 0 && (
                        <>
                          <span className="sep">·</span>
                          <span>{notes} saved note{notes === 1 ? '' : 's'}</span>
                        </>
                      )}
                    </div>
                  </div>
                  <div className="task-side">
                    {c.needsSignIn && (
                      <button
                        type="button"
                        className="af-btn af-btn--sm"
                        disabled={portalScanning || running || inspectingCourse === c.name}
                        title={`Check ${c.name} again after signing in`}
                        onClick={() => void inspectCourse({ courseId: c.id, name: c.name, courseUrl: c.workUrl || c.courseUrl })}
                      >
                        {inspectingCourse === c.name ? 'Checking…' : 'Try again'}
                      </button>
                    )}
                    <select
                      className="af-select af-select--sm"
                      value={loc}
                      aria-label={`Where ${c.name} work lives`}
                      onChange={(e) => {
                        const next = e.target.value as CourseWorkLocation
                        void api
                          .updateCourseMapEntry(c.id, {
                            location: next,
                            enabled: next !== 'in-person',
                            workLabel: next === 'dashboard' ? 'Portal Home' : next === 'in-person' ? 'Paused' : c.workLabel
                          })
                          .then(applyState)
                      }}
                    >
                      <option value="dashboard">Portal home page</option>
                      <option value="course-page">Class page</option>
                      <option value="external">Another site</option>
                      <option value="email">School email</option>
                      <option value="in-person">Don’t check</option>
                    </select>
                    <button
                      type="button"
                      className="af-btn af-btn--quiet af-btn--sm"
                      disabled={portalScanning || running || inspectingCourse === c.name}
                      title="Add slides, a syllabus or readings (.pdf, .docx, .pptx, .txt) — used when an assignment needs them"
                      onClick={() =>
                        void api.attachCourseNotes(c.name).then((res) => {
                          if (res?.state) applyState(res.state)
                        })
                      }
                    >
                      Add files
                    </button>
                    {!appBrowser && (
                      <button
                        type="button"
                        className="af-btn af-btn--quiet af-btn--sm"
                        disabled={portalScanning || running || inspectingCourse === c.name}
                        title="Use the tab open in your browser as this class’s link"
                        onClick={() => void api.updateCourseMapEntry(c.id, { attachActiveTab: true }).then(applyState)}
                      >
                        Use open tab
                      </button>
                    )}
                    <button
                      type="button"
                      className="icon-btn ap-icon-btn--danger"
                      title={`Remove ${c.name} and its tasks`}
                      aria-label={`Remove ${c.name}`}
                      onClick={() => void api.removeCourseMapEntry(c.id).then(applyState)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>
    </div>
  )

  // ---------------------------------------------------------------- page

  // The header's Check button is secondary: Start (or the empty state's one action) is the primary
  // After a run: what it left, in one line (the rows carry the detail)
  const lastRun = !mission || mission.status !== 'completed' ? '' : lastRunWords(toDoCounts)

  // While the class picker is open its "Use these N classes" is the one main action
  const headerCheckVisible = !emptyCarriesCheck && !classCandidates

  return (
    <div className="dash-page">
      <header className="dash-page-head">
        <div>
          <h1>Automate</h1>
          <p className="today-summary">{summary}</p>
        </div>
        <div className="page-actions">
          <button
            type="button"
            className="af-btn af-btn--quiet"
            disabled={busy || portalScanning || noKey}
            title={`Fill the assignment open in your browser (${fillShortcutText})`}
            onClick={() => void api.fillPage()}
          >
            {busy && !isMissionRunning && !portalScanning ? 'Filling…' : 'Fill this page'}
          </button>
          {headerCheckVisible && (
            <button
              type="button"
              className="af-btn"
              disabled={checkDisabled}
              onClick={() => void checkForWork()}
            >
              {checking ? 'Checking…' : 'Check for new work'}
            </button>
          )}
        </div>
      </header>

      {studyPrompt && (
        <div className="notice study-prompt">
          <span>{studyPrompt.text}</span>
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={studyPrompt.open}>
            Open Study
          </button>
        </div>
      )}

      {!isMissionRunning && redoConfirm && (
        <ModeConfirm
          tasks={[redoConfirm]}
          submitOff={state.submitOff}
          onCancel={() => setRedoConfirm(null)}
          onConfirm={() => {
            const id = redoConfirm.id
            setRedoConfirm(null)
            void api.runMission({ itemIds: [id] })
          }}
        />
      )}

      {showProgress && renderProgress()}

      {!showProgress && lastRun && (
        <div className="notice" role="status">
          <span>
            <strong>Finished.</strong> {lastRun}
          </span>
        </div>
      )}

      <TodayProblems
        state={state}
        mission={mission}
        setMission={setMission}
        progress={progress}
        running={running}
        busy={busy || portalScanning || isMissionRunning}
        onCheckAgain={() => void checkForWork()}
        onShowList={() => setView('list')}
      />

      {noKey && !engineFirst && (
        <div className="notice notice--warn">
          <span>The app’s engine isn’t set up yet, so it can’t read or write anything.</span>
          <button type="button" className="af-btn af-btn--sm" onClick={() => openSettings('advanced')}>
            Set up engine
          </button>
        </div>
      )}

      {showPermNudge && (
        <div className="notice">
          <span>
            Allow {[missingScreen ? 'Screen Recording' : null, missingAccess ? 'Accessibility' : null].filter(Boolean).join(' and ')} so
            the app can read charts and type where a page blocks it.
          </span>
          <div className="af-inline-compact">
            {missingScreen && (
              <button type="button" className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('screen')}>
                Screen Recording
              </button>
            )}
            {missingAccess && (
              <button type="button" className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('accessibility')}>
                Accessibility
              </button>
            )}
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setDismissedPerms(true)}>
              Later
            </button>
          </div>
        </div>
      )}

      {(portalErr || actionError) && (
        <div className="notice notice--danger" role="alert">
          <span>{portalErr || actionError}</span>
          {portalErr && (
            <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => setPortalErr('')}>
              Dismiss
            </button>
          )}
        </div>
      )}

      {silentCourses.length > 0 && view === 'list' && (
        <div className="notice">
          <span>
            No work found for <strong>{silentCourses.map((s) => s.name).join(', ')}</strong>
          </span>
          <div className="af-inline-compact">
            {silentCourses[0].courseUrl && (
              <button
                type="button"
                className="af-btn af-btn--sm"
                disabled={portalScanning || running || Boolean(inspectingCourse)}
                onClick={() => void inspectCourse({ name: silentCourses[0].name, courseUrl: silentCourses[0].courseUrl })}
              >
                {inspectingCourse === silentCourses[0].name ? 'Checking…' : `Look in ${silentCourses[0].name}`}
              </button>
            )}
            <button
              type="button"
              className="af-btn af-btn--quiet af-btn--sm"
              onClick={() =>
                void api
                  .addCourseMapEntry({
                    name: silentCourses[0].name,
                    courseUrl: silentCourses[0].courseUrl,
                    location: 'in-person',
                    workLabel: 'Paused'
                  })
                  .then((r) => applyState(r.state))
              }
            >
              Ignore
            </button>
          </div>
        </div>
      )}

      {quickDeliverable && (
        <section className="af-card">
          <div className="af-card-head">
            <div className="task-title-line">
              <h2>{quickDeliverable.title}</h2>
              <Chip tone="ok">Files ready</Chip>
            </div>
            <button
              type="button"
              className="icon-btn"
              aria-label="Dismiss"
              title="Dismiss"
              onClick={() => setDismissedDeliverableAt(quickDeliverable.createdAt)}
            >
              ×
            </button>
          </div>
          <p className="af-muted">Made from the submission page open in your browser. Its Comments box was left alone.</p>
          {renderDeliverable(`quick-${quickDeliverable.createdAt}`, quickDeliverable.title, quickDeliverable.summary, quickDeliverable.course)}
        </section>
      )}

      {(mission || state.courseMap.length > 0 || classCandidates) && (
        <div className="today-bar">
          <Segmented<TodayView>
            label="What to show"
            value={view}
            onChange={setView}
            options={[
              { value: 'list', label: 'To do', count: activeTasks.length },
              { value: 'calendar', label: 'Calendar' },
              { value: 'alerts', label: 'Alerts', count: activeAlerts.length },
              { value: 'done', label: 'Done', count: doneItems.length },
              { value: 'classes', label: 'Classes', count: state.courseMap.length }
            ]}
          />
          {view !== 'classes' && allItems.length > 2 && (
            <div className="today-tools">
              {courses.length > 1 && (
                <select
                  className="af-select af-select--sm"
                  aria-label="Show one class"
                  value={effectiveCourse}
                  onChange={(e) => setCourseFilter(e.target.value)}
                >
                  <option value="all">All classes</option>
                  {courses.map(([c, n]) => (
                    <option key={c} value={c}>
                      {c} ({n})
                    </option>
                  ))}
                </select>
              )}
              {view === 'list' && (
                <select
                  className="af-select af-select--sm"
                  aria-label="Group the list"
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as 'due' | 'course')}
                >
                  <option value="due">By due date</option>
                  <option value="course">By class</option>
                </select>
              )}
              <input
                className="af-input af-select--sm today-search"
                type="search"
                aria-label="Search the list"
                placeholder="Search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
          )}
        </div>
      )}

      {view === 'list' && renderList()}
      {view === 'calendar' && (
        <MissionCalendar
          items={allItems.filter((item) => {
            if (effectiveCourse !== 'all' && item.course !== effectiveCourse) return false
            if (search.trim()) {
              const q = search.trim().toLowerCase()
              return `${item.title} ${item.course} ${item.summary}`.toLowerCase().includes(q)
            }
            return true
          })}
          missionStatus={mission?.status}
          busy={busy || portalScanning || isMissionRunning}
          onRunItem={(item) => {
            void api
              .updateMissionItem(item.id, { status: 'pending', selected: true })
              .then((next) => {
                setMission(next)
                setView('list')
                void api.runMission({ itemIds: [item.id] })
              })
          }}
          onOpenDeliverableFolder={(folderPath) => void api.openLocalPath(folderPath)}
          onShowInList={() => setView('list')}
        />
      )}
      {view === 'alerts' && renderAlerts()}
      {view === 'done' && renderDone()}
      {view === 'classes' && renderClasses()}

      {undoToast && (
        <div className="ws-undo-toast" role="status" aria-live="polite">
          <span>{undoToast.message}</span>
          <button type="button" className="af-btn af-btn--sm" onClick={() => void undo()}>
            Undo
          </button>
          <button type="button" className="icon-btn" aria-label="Dismiss" onClick={() => setUndoToast(null)}>
            ×
          </button>
        </div>
      )}
    </div>
  )
}
