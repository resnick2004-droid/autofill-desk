import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AUTOFILL_DEFAULT_STEALTH_LABEL,
  type AutoFillLogEntry,
  type AutoFillOptionsPatch,
  type AutoFillPermissions,
  type AutoFillProgressPayload,
  type AutoFillRunRecord,
  type AutoFillState,
  type AutoFillStatus,
  type DiscoveredClassCandidate,
  type KeybindActionId,
  type PortalMissionItem,
  type PortalMissionPlan,
  type StudyOverview,
  type WritingVoiceRegister,
  type WritingVoiceTestResult
} from '@copilot/shared'
import { acceleratorFromEvent, acceleratorParts } from './hotkey'
import {
  KEYBIND_ROWS,
  PROFILE_AUTOSAVE_MS,
  VOICE_TEST_PRESETS,
  processPngFile,
  type KeybindMeta,
  type NavTab,
  type SaveState,
  type SettingsSection,
  type CoursesFocus,
  type TodayView,
  type VoicePromptSpec
} from './constants'
import { AppSidebar } from './components/AppSidebar'
import { StealthTab } from './tabs/StealthTab'
import { VoiceTab } from './tabs/VoiceTab'
import { SettingsTab } from './tabs/SettingsTab'
import { HomeTab } from './tabs/HomeTab'
import { CoursesTab } from './tabs/CoursesTab'
import { CalendarTab } from './tabs/CalendarTab'
import { toDoCountsOf } from './today-model'
import { useUnifiedSchedule } from './useUnifiedSchedule'
import type { ScheduleEntry } from './schedule-model'
import { StudyHomeTab, type StudyFocus } from './tabs/StudyHomeTab'
import { HomeworkTab } from './tabs/HomeworkTab'
import type { TaskListProps } from './homework/task-list-props'
import { examOfTask, scheduleKindsOf } from './homework/task-links'
import { FirstRunSetup, useFirstRunGate } from './setup/FirstRunSetup'

export default function AutoFillApp(): React.JSX.Element {
  const api = window.autofillApi
  const isMac = (api?.platform ?? '') === 'darwin'

  const [tab, setTab] = useState<NavTab>('home')
  /** What Study knows (exams, plans, study blocks): read here once, shared through the schedule */
  const [studyOverview, setStudyOverview] = useState<StudyOverview | null>(null)
  /** What Courses should open when another tab sends the student there */
  const [coursesFocus, setCoursesFocus] = useState<CoursesFocus | null>(null)
  const [todayView, setTodayView] = useState<TodayView>('list')
  const [homeworkFocus, setHomeworkFocus] = useState<{ id: string; check: boolean; n: number } | null>(null)
  /** Which Settings group to show when Settings is opened from elsewhere (n makes each request new) */
  const [settingsFocus, setSettingsFocus] = useState<{ section: SettingsSection; n: number } | null>(null)
  const [state, setState] = useState<AutoFillState | null>(null)
  const [status, setStatus] = useState<AutoFillStatus>('idle')
  const [running, setRunning] = useState(false)
  const [logs, setLogs] = useState<AutoFillLogEntry[]>([])
  const [history, setHistory] = useState<AutoFillRunRecord[]>([])
  const [expandedRunId, setExpandedRunId] = useState<number | null>(null)
  const [permissions, setPermissions] = useState<AutoFillPermissions | null>(null)

  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [apiKeyBusy, setApiKeyBusy] = useState(false)

  const [profile, setProfile] = useState('')
  const [profileNameDraft, setProfileNameDraft] = useState('')
  const [profileSave, setProfileSave] = useState<SaveState>('saved')
  const profileRef = useRef('')
  const profileTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  const [recordingAction, setRecordingAction] = useState<KeybindActionId | null>(null)
  const [recordPreview, setRecordPreview] = useState('')
  const [keybindQuery, setKeybindQuery] = useState('')
  const [keybindError, setKeybindError] = useState<{
    action: KeybindActionId | null
    message: string
  }>({ action: null, message: '' })

  const [stealthLabelDraft, setStealthLabelDraft] = useState('')
  const [stealthIconError, setStealthIconError] = useState('')
  const [dragOverPng, setDragOverPng] = useState(false)
  const pngInputRef = useRef<HTMLInputElement | null>(null)

  const [openPromptId, setOpenPromptId] = useState<string | null>(null)
  const [voiceDrafts, setVoiceDrafts] = useState<Record<string, string>>({})
  const [pasteText, setPasteText] = useState('')
  const [pasteRegister, setPasteRegister] = useState<WritingVoiceRegister>('analytical')
  const [pasteTitle, setPasteTitle] = useState('')
  const [voiceNotesDraft, setVoiceNotesDraft] = useState('')
  const [avoidWordDraft, setAvoidWordDraft] = useState('')
  const [voiceAnalyzing, setVoiceAnalyzing] = useState(false)
  const [voiceAnalyzeErr, setVoiceAnalyzeErr] = useState('')
  const [voiceTestPrompt, setVoiceTestPrompt] = useState(VOICE_TEST_PRESETS[0])
  const [voiceTesting, setVoiceTesting] = useState(false)
  const [voiceTestResult, setVoiceTestResult] = useState<WritingVoiceTestResult | null>(null)

  const [mission, setMission] = useState<PortalMissionPlan | null>(null)
  const [portalScanning, setPortalScanning] = useState(false)
  const [portalErr, setPortalErr] = useState('')
  const [deepCourses, setDeepCourses] = useState(false)
  const [classCandidates, setClassCandidates] = useState<DiscoveredClassCandidate[] | null>(null)

  const [listenerBusy, setListenerBusy] = useState(false)
  const [actionError, setActionError] = useState('')
  const [progress, setProgress] = useState<AutoFillProgressPayload>({
    active: false,
    stage: 'idle',
    title: '',
    detail: '',
    completed: 0,
    total: 0
  })

  const logRef = useRef<HTMLDivElement | null>(null)
  const stickToBottom = useRef(true)
  const prevMissionStatusRef = useRef<PortalMissionPlan['status'] | null>(null)

  const applyState = useCallback((next: AutoFillState) => {
    setState(next)
    setStatus(next.status)
    setRunning(next.running)
    setPermissions(next.permissions)
    setHistory(next.history)
    setMission(next.mission)
    prevMissionStatusRef.current = next.mission?.status ?? null
    if (next.progress) setProgress(next.progress)
  }, [])

  useEffect(() => {
    if (!api) return
    void api.getState().then((initial) => {
      applyState(initial)
      setLogs(initial.logs)
      setProfile(initial.profile)
      profileRef.current = initial.profile
      setProfileNameDraft(initial.profileName)
      setStealthLabelDraft(initial.stealthBookmarkLabel)
      setVoiceNotesDraft(initial.writingVoice.customNotes)
      const initialDrafts: Record<string, string> = {}
      for (const s of initial.writingVoice.samples) {
        if (s.promptId) initialDrafts[s.promptId] = s.response
      }
      setVoiceDrafts(initialDrafts)
    })

    const offStatus = api.onStatus(({ status: next, running: isRun }) => {
      setStatus(next)
      setRunning(isRun)
      if (!isRun) setPortalScanning(false)
      void api.getState().then(applyState)
    })
    const offProgress = api.onProgress(setProgress)
    const offLog = api.onLog((entry) => setLogs((prev) => [...prev.slice(-299), entry]))
    const offHistory = api.onHistory((nextHistory) => setHistory(nextHistory))
    const offPerms = api.onPermissions(setPermissions)
    const offSignIn = api.onSchoolSignIn((nextSignIn) => {
      setState((prev) => (prev ? { ...prev, schoolSignIn: nextSignIn } : prev))
    })
    const offMission = api.onMission((nextMission) => {
      const prevStatus = prevMissionStatusRef.current
      prevMissionStatusRef.current = nextMission?.status ?? null
      setMission(nextMission)
      if (
        !nextMission ||
        nextMission.status === 'stopped' ||
        nextMission.status === 'completed' ||
        nextMission.status === 'error' ||
        nextMission.status === 'awaiting-approval'
      ) {
        setPortalScanning(false)
      }
      // Only jump back to Automate → To do when a scan just finished, never on routine item edits
      if (prevStatus === 'scanning' && nextMission?.status === 'awaiting-approval') {
        setTab('homework')
        setTodayView('list')
      }
    })

    const onFocus = (): void => {
      void api.getState().then((s) => {
        applyState(s)
        setPermissions(s.permissions)
      })
    }
    window.addEventListener('focus', onFocus)

    return () => {
      offStatus()
      offProgress()
      offLog()
      offHistory()
      offPerms()
      offSignIn()
      offMission()
      window.removeEventListener('focus', onFocus)
    }
  }, [api, applyState])

  useLayoutEffect(() => {
    const el = logRef.current
    if (el && stickToBottom.current) el.scrollTop = el.scrollHeight
  }, [logs])

  const flushProfile = useCallback(async () => {
    if (!api) return
    if (profileTimer.current) {
      clearTimeout(profileTimer.current)
      profileTimer.current = null
    }
    setProfileSave('saving')
    const result = await api.saveProfile(profileRef.current)
    setProfileSave(result.ok ? 'saved' : 'error')
  }, [api])

  const onProfileChange = (value: string): void => {
    setProfile(value)
    profileRef.current = value
    setProfileSave('dirty')
    if (profileTimer.current) clearTimeout(profileTimer.current)
    profileTimer.current = setTimeout(() => void flushProfile(), PROFILE_AUTOSAVE_MS)
  }

  useEffect(() => {
    return () => {
      if (profileTimer.current) clearTimeout(profileTimer.current)
    }
  }, [])

  const patchOptions = useCallback(
    async (patch: AutoFillOptionsPatch): Promise<void> => {
      if (!api) return
      applyState(await api.saveOptions(patch))
    },
    [api, applyState]
  )

  const openSettings = useCallback((section: SettingsSection) => {
    setTab('settings')
    setSettingsFocus({ section, n: Date.now() })
  }, [])

  // Study looks for exams again when the to-do list changed (a sweep, a task done), not on every edit
  const studyRefreshKey = mission ? `${mission.items.length}:${mission.items.filter((i) => i.status === 'completed' || i.status === 'skipped').length}:${mission.status === 'scanning' ? 'scanning' : 'ready'}` : ''
  useEffect(() => {
    const study = window.studyApi
    if (!study || mission?.status === 'scanning') return
    let live = true
    void study.overview().then(
      (o) => {
        if (live) setStudyOverview(o)
      },
      () => undefined
    )
    return () => {
      live = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studyRefreshKey])

  // The one schedule Home, Courses and Calendar read (schedule-model.ts)
  const schedule = useUnifiedSchedule(mission, studyOverview)
  const openCourses = useCallback((focus: Omit<CoursesFocus, 'n'>) => {
    setCoursesFocus({ ...focus, n: Date.now() })
    setTab('courses')
  }, [])
  /** The Study page on a test (a study block, a task that is a test, Up next) */
  const [studyFocus, setStudyFocus] = useState<StudyFocus | null>(null)
  const openStudyExam = useCallback((examId?: string, course?: string) => {
    setStudyFocus({ examId, course, n: Date.now() })
    setTab('study')
  }, [])
  const openStudy = useCallback((entry: ScheduleEntry) => openStudyExam(entry.exam?.id, entry.exam?.course ?? entry.course), [openStudyExam])
  const openPractice = useCallback(
    (item: PortalMissionItem) => {
      const exam = examOfTask(studyOverview?.exams ?? [], item)
      openStudyExam(exam?.id, exam?.course ?? item.course)
    },
    [studyOverview, openStudyExam]
  )
  const openHomeworkList = useCallback(() => { setTodayView('list'); setHomeworkFocus(null); setTab('homework') }, [])
  const scheduleKinds = useMemo(() => scheduleKindsOf(schedule.entries), [schedule.entries])

  const saveApiKey = async (): Promise<void> => {
    if (!api || !apiKeyDraft.trim()) return
    setApiKeyBusy(true)
    try {
      applyState(await api.saveApiKey(apiKeyDraft.trim()))
      setApiKeyDraft('')
      setShowKey(false)
    } finally {
      setApiKeyBusy(false)
    }
  }

  const removeApiKey = async (): Promise<void> => {
    if (!api) return
    setApiKeyBusy(true)
    try {
      applyState(await api.clearApiKey())
    } finally {
      setApiKeyBusy(false)
    }
  }

  const saveProfileName = async (): Promise<void> => {
    if (!api || !state) return
    const trimmed = profileNameDraft.trim()
    if (!trimmed) {
      setProfileNameDraft(state.profileName)
      return
    }
    if (trimmed === state.profileName) return
    await patchOptions({ profileName: trimmed })
  }

  const saveStealthLabel = async (nextRaw?: string): Promise<void> => {
    if (!api || !state) return
    const raw = (nextRaw ?? stealthLabelDraft).trim().slice(0, 36)
    const value = raw || AUTOFILL_DEFAULT_STEALTH_LABEL
    setStealthLabelDraft(value)
    if (value === state.stealthBookmarkLabel) return
    await patchOptions({ stealthBookmarkLabel: value })
  }

  const handlePngUpload = async (file: File | null | undefined): Promise<void> => {
    if (!file || !api) return
    setStealthIconError('')
    try {
      const dataUrl = await processPngFile(file)
      await patchOptions({ stealthBookmarkIcon: dataUrl })
    } catch (err) {
      setStealthIconError(err instanceof Error ? err.message : 'Could not load PNG.')
    }
  }

  const handleSaveGuidedPrompt = async (spec: VoicePromptSpec): Promise<void> => {
    if (!api) return
    const text = (voiceDrafts[spec.id] ?? '').trim()
    const nextState = await api.saveVoiceSample({
      promptId: spec.id,
      promptText: spec.prompt,
      register: spec.register,
      response: text
    })
    applyState(nextState)
  }

  const handleAddPastedSample = async (): Promise<void> => {
    if (!api || !pasteText.trim()) return
    const nextState = await api.saveVoiceSample({
      promptText: pasteTitle.trim() || `Past ${pasteRegister} writing`,
      register: pasteRegister,
      response: pasteText.trim()
    })
    applyState(nextState)
    setPasteText('')
    setPasteTitle('')
  }

  const handleAnalyzeVoice = async (): Promise<void> => {
    if (!api) return
    setVoiceAnalyzing(true)
    setVoiceAnalyzeErr('')
    try {
      const res = await api.analyzeVoice()
      applyState(res.state)
      if (!res.ok) setVoiceAnalyzeErr(res.error ?? 'Could not analyze writing voice.')
    } finally {
      setVoiceAnalyzing(false)
    }
  }

  const handleTestVoice = async (): Promise<void> => {
    if (!api || !voiceTestPrompt.trim()) return
    setVoiceTesting(true)
    setVoiceTestResult(null)
    try {
      setVoiceTestResult(await api.testVoice(voiceTestPrompt))
    } finally {
      setVoiceTesting(false)
    }
  }

  const handleAddAvoidWord = async (): Promise<void> => {
    if (!api || !state) return
    const word = avoidWordDraft.trim().toLowerCase()
    if (!word) return
    setAvoidWordDraft('')
    if (state.writingVoice.avoidWords.includes(word)) return
    applyState(
      await api.updateVoiceSettings({
        avoidWords: [...state.writingVoice.avoidWords, word]
      })
    )
  }

  const stopRecording = useCallback(() => {
    setRecordingAction(null)
    setRecordPreview('')
    void api?.setHotkeyRecording(false)
  }, [api])

  const startRecording = (action: KeybindActionId): void => {
    setKeybindError({ action: null, message: '' })
    setRecordPreview('')
    setRecordingAction(action)
    void api?.setHotkeyRecording(true)
  }

  const applyKeybind = useCallback(
    async (action: KeybindActionId, accelerator: string) => {
      if (!api) return
      const result = await api.setKeybind(action, accelerator)
      setState((prev) =>
        prev ? { ...prev, keybinds: result.keybinds, hotkey: result.hotkey } : prev
      )
      setKeybindError(
        result.ok
          ? { action: null, message: '' }
          : { action, message: result.error ?? 'Could not save shortcut.' }
      )
    },
    [api]
  )

  const handleResetAllKeybinds = async (): Promise<void> => {
    if (!api) return
    setKeybindError({ action: null, message: '' })
    applyState(await api.resetKeybinds())
  }

  useEffect(() => {
    if (!recordingAction) return

    const onKeyDown = (event: KeyboardEvent): void => {
      event.preventDefault()
      event.stopPropagation()

      const noModifiers = !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      if (event.key === 'Escape' && noModifiers) {
        stopRecording()
        return
      }

      const result = acceleratorFromEvent(event, isMac)
      if (result.kind === 'partial') {
        setRecordPreview(result.preview)
      } else if (result.kind === 'invalid') {
        setKeybindError({ action: recordingAction, message: result.reason })
      } else {
        const target = recordingAction
        void applyKeybind(target, result.accelerator).finally(stopRecording)
      }
    }

    const onBlur = (): void => stopRecording()

    window.addEventListener('keydown', onKeyDown, true)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('keydown', onKeyDown, true)
      window.removeEventListener('blur', onBlur)
    }
  }, [recordingAction, isMac, applyKeybind, stopRecording])

  const toggleListener = async (): Promise<void> => {
    if (!api || !state) return
    setListenerBusy(true)
    setActionError('')
    try {
      if (profileSave === 'dirty') await flushProfile()
      const result = await api.setListening(!state.listening)
      setState((prev) => (prev ? { ...prev, listening: result.listening } : prev))
      if (!result.ok) setActionError(result.error ?? 'Could not turn on the fill-this-page shortcut.')
    } finally {
      setListenerBusy(false)
    }
  }

  // First run (plan C3): a new install sees the three-step setup in place of Today
  const showSetup = useFirstRunGate(state, mission, portalScanning || progress.active)

  const filteredKeybinds = useMemo(() => {
    const q = keybindQuery.trim().toLowerCase()
    if (!q) return KEYBIND_ROWS
    return KEYBIND_ROWS.filter(
      (r) => r.label.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)
    )
  }, [keybindQuery])

  if (!api) {
    return <div className="af-fallback">Open AutoFill Desk from the desktop app.</div>
  }
  if (!state) {
    return <div className="af-fallback">Loading AutoFill Desk…</div>
  }

  const previewParts = acceleratorParts(recordPreview, isMac)
  const formatKb = (accel: string): string => acceleratorParts(accel, isMac).join(isMac ? '' : '+')
  const fillShortcutText = formatKb(state.keybinds.fillPage)
  const hasAnyCustomKeybind = KEYBIND_ROWS.some(
    (row) => state.keybinds[row.id] !== state.defaultKeybinds[row.id]
  )
  const noKey = state.apiKey.source === 'none'
  const busy =
    running ||
    status === 'capturing' ||
    status === 'thinking' ||
    status === 'typing' ||
    status === 'scrolling'
  // The same "to do" as Today's header, tab and footer (today-model.ts toDoCountsOf)
  const openTaskCount = toDoCountsOf(mission?.items ?? []).toDo
  const renderKeybindRow = (row: KeybindMeta): React.JSX.Element => {
    const isRec = recordingAction === row.id
    const currentAccel = state.keybinds[row.id]
    const defaultAccel = state.defaultKeybinds[row.id]
    const parts = acceleratorParts(currentAccel, isMac)
    const rowErr = keybindError.action === row.id ? keybindError.message : ''
    return (
      <div key={row.id} className="kb-item">
        <div className="af-row">
          <div className="af-row-label">
            <span>{row.label}</span>
            <small>{row.description}</small>
          </div>
          <div className="af-hotkey">
            <div className={`af-keys ${isRec ? 'af-keys--recording' : ''}`}>
              {isRec ? (
                previewParts.length ? (
                  previewParts.map((p, i) => <kbd key={i}>{p}</kbd>)
                ) : (
                  <span className="af-muted">Press keys… (Esc)</span>
                )
              ) : (
                parts.map((p, i) => <kbd key={i}>{p}</kbd>)
              )}
            </div>
            {isRec ? (
              <button className="af-btn af-btn--quiet af-btn--sm" onClick={stopRecording}>
                Cancel
              </button>
            ) : (
              <>
                <button
                  className="af-btn af-btn--quiet af-btn--sm"
                  onClick={() => startRecording(row.id)}
                  disabled={busy}
                >
                  Change
                </button>
                {currentAccel !== defaultAccel && (
                  <button
                    className="af-btn af-btn--quiet af-btn--sm"
                    onClick={() => void applyKeybind(row.id, defaultAccel)}
                    disabled={busy}
                  >
                    Reset
                  </button>
                )}
              </>
            )}
          </div>
        </div>
        {rowErr && <p className="af-error">{rowErr}</p>}
      </div>
    )
  }

  /** What Today's and Homework's task lists both read */
  const listProps: TaskListProps = {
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
    portalScanning,
    setPortalScanning,
    portalErr,
    setPortalErr,
    actionError,
    classCandidates,
    setClassCandidates,
    view: todayView,
    setView: setTodayView,
    openSettings,
    openClasses: () => openCourses({ classes: true })
  }

  return (
    <div
      className={`dash ${isMac ? 'dash--mac' : ''}`}
      data-theme={state.theme}
    >
      {isMac && <div className="dash-drag-bar" aria-hidden="true" />}
      <AppSidebar
        state={state}
        mission={mission}
        tab={tab}
        onTab={(next) => { setSettingsFocus(null); setHomeworkFocus(null); setTab(next) }}
        toDo={openTaskCount}
        status={status}
        running={running}
        portalScanning={portalScanning}
        onOpenClasses={() => openCourses({ classes: true })}
        onStop={() => {
          setPortalScanning(false)
          void api.stopRun()
        }}
      />

      <main className="dash-content">
        {tab === 'home' && showSetup && (
          <FirstRunSetup
            state={state}
            mission={mission}
            setMission={setMission}
            applyState={applyState}
            progress={progress}
            noKey={noKey}
            portalScanning={portalScanning}
            setPortalScanning={setPortalScanning}
            classCandidates={classCandidates}
            setClassCandidates={setClassCandidates}
            patchOptions={patchOptions}
            openSettings={openSettings}
          />
        )}

        {tab === 'home' && !showSetup && (
          <HomeTab
            {...listProps}
            overview={studyOverview}
            scheduleKinds={scheduleKinds}
            openHomework={(focus) => { setHomeworkFocus(focus ? { ...focus, n: Date.now() } : null); setTab('homework') }}
            openStudy={openStudyExam}
            openPractice={openPractice}
          />
        )}

        {tab === 'homework' && <HomeworkTab {...listProps} scheduleKinds={scheduleKinds} openPractice={openPractice} focus={homeworkFocus} />}

        {tab === 'study' && (
          <StudyHomeTab overview={studyOverview} onOverview={setStudyOverview} focus={studyFocus} openCourse={(course) => openCourses(course ? { course } : {})} />
        )}

        {tab === 'courses' && (
          <CoursesTab
            schedule={schedule}
            overview={studyOverview}
            onOverview={setStudyOverview}
            focus={coursesFocus}
            onFocusDone={() => setCoursesFocus(null)}
            state={state}
            mission={mission}
            setMission={setMission}
            applyState={applyState}
            running={running}
            busy={busy || portalScanning}
            noKey={noKey}
            deepCourses={deepCourses}
            portalScanning={portalScanning}
            setPortalScanning={setPortalScanning}
            portalErr={portalErr}
            setPortalErr={setPortalErr}
            classCandidates={classCandidates}
            setClassCandidates={setClassCandidates}
            openHome={openHomeworkList}
          />
        )}

        {tab === 'calendar' && (
          <CalendarTab
            schedule={schedule}
            mission={mission}
            submitOff={state.submitOff}
            busy={busy || portalScanning || mission?.status === 'running' || mission?.status === 'paused'}
            openStudy={openStudy}
            openTask={openHomeworkList}
            openCourse={(course) => openCourses({ course })}
          />
        )}

        {/* The owner's Stealth tab: unchanged */}
        {tab === 'stealth' && (
          <StealthTab
            state={state}
            applyState={applyState}
            stealthLabelDraft={stealthLabelDraft}
            setStealthLabelDraft={setStealthLabelDraft}
            saveStealthLabel={saveStealthLabel}
            patchOptions={patchOptions}
            dragOverPng={dragOverPng}
            setDragOverPng={setDragOverPng}
            pngInputRef={pngInputRef}
            handlePngUpload={handlePngUpload}
            stealthIconError={stealthIconError}
            setStealthIconError={setStealthIconError}
          />
        )}

        {/* My Voice: its own tab; restyled in Phase 3B */}
        {tab === 'voice' && (
          <VoiceTab
            state={state}
            noKey={noKey}
            applyState={applyState}
            voiceAnalyzing={voiceAnalyzing}
            voiceAnalyzeErr={voiceAnalyzeErr}
            handleAnalyzeVoice={handleAnalyzeVoice}
            avoidWordDraft={avoidWordDraft}
            setAvoidWordDraft={setAvoidWordDraft}
            handleAddAvoidWord={handleAddAvoidWord}
            voiceNotesDraft={voiceNotesDraft}
            setVoiceNotesDraft={setVoiceNotesDraft}
            openPromptId={openPromptId}
            setOpenPromptId={setOpenPromptId}
            voiceDrafts={voiceDrafts}
            setVoiceDrafts={setVoiceDrafts}
            handleSaveGuidedPrompt={handleSaveGuidedPrompt}
            pasteTitle={pasteTitle}
            setPasteTitle={setPasteTitle}
            pasteRegister={pasteRegister}
            setPasteRegister={setPasteRegister}
            pasteText={pasteText}
            setPasteText={setPasteText}
            handleAddPastedSample={handleAddPastedSample}
            voiceTestPrompt={voiceTestPrompt}
            setVoiceTestPrompt={setVoiceTestPrompt}
            voiceTesting={voiceTesting}
            voiceTestResult={voiceTestResult}
            handleTestVoice={handleTestVoice}
            profile={profile}
            profileSave={profileSave}
            onProfileChange={onProfileChange}
            flushProfile={flushProfile}
          />
        )}

        {tab === 'settings' && (
          <SettingsTab
            state={state}
            mission={mission}
            setMission={setMission}
            busy={busy}
            isMac={isMac}
            history={history}
            logs={logs}
            setLogs={setLogs}
            permissions={permissions}
            focus={settingsFocus}
            showKey={showKey}
            setShowKey={setShowKey}
            apiKeyDraft={apiKeyDraft}
            setApiKeyDraft={setApiKeyDraft}
            apiKeyBusy={apiKeyBusy}
            saveApiKey={saveApiKey}
            removeApiKey={removeApiKey}
            patchOptions={patchOptions}
            applyState={applyState}
            deepCourses={deepCourses}
            setDeepCourses={setDeepCourses}
            listenerBusy={listenerBusy}
            toggleListener={toggleListener}
            keybindQuery={keybindQuery}
            setKeybindQuery={setKeybindQuery}
            hasAnyCustomKeybind={hasAnyCustomKeybind}
            handleResetAllKeybinds={handleResetAllKeybinds}
            filteredKeybinds={filteredKeybinds}
            renderKeybindRow={renderKeybindRow}
            profileNameDraft={profileNameDraft}
            setProfileNameDraft={setProfileNameDraft}
            saveProfileName={saveProfileName}
            fillShortcutText={fillShortcutText}
            expandedRunId={expandedRunId}
            setExpandedRunId={setExpandedRunId}
            logRef={logRef}
            stickToBottom={stickToBottom}
            openVoice={() => setTab('voice')}
            actionError={actionError}
          />
        )}
      </main>
    </div>
  )
}
