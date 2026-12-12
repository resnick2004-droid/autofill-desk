import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AUTOFILL_DEFAULT_STEALTH_LABEL,
  PORTAL_COMPLETION_MODES,
  type AutoFillLogEntry,
  type AutoFillOptionsPatch,
  type AutoFillPermissions,
  type AutoFillProgressPayload,
  type AutoFillRunRecord,
  type AutoFillState,
  type AutoFillStatus,
  type CourseWorkLocation,
  type DiscoveredClassCandidate,
  type KeybindActionId,
  type PortalCompletionMode,
  type PortalDeliverableSummary,
  type PortalMissionItem,
  type PortalMissionPlan,
  type PortalPacingMode,
  type PortalWorkLane,
  type WritingVoiceRegister,
  type WritingVoiceTestResult
} from '@copilot/shared'
import { acceleratorFromEvent, acceleratorParts } from './hotkey'
import { QuestionAskBox } from './QuestionAskBox'
import {
  KEYBIND_ROWS,
  PACING_META,
  PROFILE_AUTOSAVE_MS,
  STATUS_LABELS,
  VOICE_TEST_PRESETS,
  initialsFor,
  parseDueTsClient,
  processPngFile,
  sortByDueDateAsc,
  type KeybindMeta,
  type NavTab,
  type SaveState,
  type SettingsSubTab,
  type VoicePromptSpec
} from './constants'
import { NavIcon, ToggleSwitch } from './components/UiPrimitives'
import { StealthTab } from './tabs/StealthTab'
import { VoiceTab } from './tabs/VoiceTab'
import { SettingsTab } from './tabs/SettingsTab'

export default function AutoFillApp(): React.JSX.Element {
  const api = window.autofillApi
  const isMac = (api?.platform ?? '') === 'darwin'

  const [tab, setTab] = useState<NavTab>('workspace')
  const [settingsTab, setSettingsTab] = useState<SettingsSubTab>('general')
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

  const [openPromptId, setOpenPromptId] = useState<string | null>('vp_casual')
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
  const [copiedEmailId, setCopiedEmailId] = useState<string | null>(null)
  const [calendarFeedback, setCalendarFeedback] = useState<Record<string, string>>({})
  const [autopilotView, setAutopilotView] = useState<'tasks' | 'alerts' | 'done'>('tasks')
  const [autopilotGroupBy, setAutopilotGroupBy] = useState<'due' | 'course'>('due')
  const [autopilotCourseFilter, setAutopilotCourseFilter] = useState<string>('all')
  const [autopilotSearch, setAutopilotSearch] = useState('')
  const [workspaceSubView, setWorkspaceSubView] = useState<'workload' | 'classes'>('workload')
  const [classCandidates, setClassCandidates] = useState<DiscoveredClassCandidate[] | null>(null)
  const [showAddClassForm, setShowAddClassForm] = useState(false)
  const [newCourseName, setNewCourseName] = useState('')
  const [newCourseUrl, setNewCourseUrl] = useState('')
  const [inspectingCourse, setInspectingCourse] = useState<string | null>(null)
  const [expandedMissionIds, setExpandedMissionIds] = useState<Record<string, boolean>>({})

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
  const [teleprompterFeedback, setTeleprompterFeedback] = useState<Record<string, string>>({})
  const [refineInput, setRefineInput] = useState<Record<string, string>>({})
  const [refineBusy, setRefineBusy] = useState<Record<string, boolean>>({})
  const [refineFeedback, setRefineFeedback] = useState<Record<string, string>>({})
  const [dismissedDeliverableAt, setDismissedDeliverableAt] = useState<number | null>(null)
  const [dismissedPermsBanner, setDismissedPermsBanner] = useState(false)
  const [undoToast, setUndoToast] = useState<{
    message: string
    snapshot: PortalMissionPlan
  } | null>(null)
  const undoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const logRef = useRef<HTMLDivElement | null>(null)
  const stickToBottom = useRef(true)

  const applyState = useCallback((next: AutoFillState) => {
    setState(next)
    setStatus(next.status)
    setRunning(next.running)
    setPermissions(next.permissions)
    setHistory(next.history)
    setMission(next.mission)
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
      void api.getState().then(applyState)
    })
    const offProgress = api.onProgress(setProgress)
    const offLog = api.onLog((entry) => setLogs((prev) => [...prev.slice(-299), entry]))
    const offHistory = api.onHistory((nextHistory) => setHistory(nextHistory))
    const offPerms = api.onPermissions(setPermissions)
    const offMission = api.onMission((nextMission) => {
      setMission(nextMission)
      if (nextMission?.status === 'awaiting-approval') {
        setTab('workspace')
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
      if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
    }
  }, [])

  const queueUndoSnapshot = useCallback((message: string, snapshot: PortalMissionPlan | null) => {
    if (!snapshot) return
    const cloned: PortalMissionPlan = {
      ...snapshot,
      items: snapshot.items.map((item) => ({ ...item }))
    }
    if (undoTimerRef.current) clearTimeout(undoTimerRef.current)
    setUndoToast({ message, snapshot: cloned })
    undoTimerRef.current = setTimeout(() => {
      setUndoToast(null)
      undoTimerRef.current = null
    }, 7000)
  }, [])

  const handleUndoMissionAction = async (): Promise<void> => {
    if (!api || !undoToast) return
    if (undoTimerRef.current) {
      clearTimeout(undoTimerRef.current)
      undoTimerRef.current = null
    }
    const target = undoToast.snapshot
    setUndoToast(null)
    const restored = await api.restoreMission(target)
    if (restored) setMission(restored)
  }

  const handleRemoveMissionItems = async (ids: string[], label: string): Promise<void> => {
    if (!api || ids.length === 0) return
    const prevSnapshot = mission
    const updated = await api.removeMissionItems(ids)
    setMission(updated)
    queueUndoSnapshot(label, prevSnapshot)
  }

  const handleClearMission = async (): Promise<void> => {
    if (!api) return
    const prevSnapshot = mission
    await api.clearMission()
    setMission(null)
    queueUndoSnapshot('Cleared workload list', prevSnapshot)
  }

  const handleLoadTeleprompter = async (
    key: string,
    title: string,
    filePath: string
  ): Promise<void> => {
    if (!api) return
    const res = await api.loadTeleprompterScript({ title, filePath })
    setTeleprompterFeedback((prev) => ({
      ...prev,
      [key]: res.ok ? 'Loaded in Bookmark ✓' : res.error || 'Could not load'
    }))
    if (res.ok) {
      void api.getState().then(applyState)
    }
    setTimeout(() => {
      setTeleprompterFeedback((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
    }, 3000)
  }

  const handleRefineDeliverable = async (
    key: string,
    deliverable: PortalDeliverableSummary,
    title: string,
    course: string
  ): Promise<void> => {
    if (!api) return
    const refinementPrompt = (refineInput[key] || '').trim()
    if (!refinementPrompt) {
      setRefineFeedback((prev) => ({ ...prev, [key]: 'Type a one-line tweak first.' }))
      return
    }
    setRefineBusy((prev) => ({ ...prev, [key]: true }))
    setRefineFeedback((prev) => ({ ...prev, [key]: 'Rebuilding files in place…' }))
    const res = await api.refineDeliverable({
      folderPath: deliverable.folderPath,
      course,
      assignmentTitle: title,
      refinementPrompt,
      groundedSources: deliverable.groundedSources
    })
    setRefineBusy((prev) => ({ ...prev, [key]: false }))
    setRefineFeedback((prev) => ({
      ...prev,
      [key]: res.ok ? 'Refined in place ✓' : res.error || 'Could not refine'
    }))
    if (res.ok) {
      setRefineInput((prev) => ({ ...prev, [key]: '' }))
      void api.getState().then(applyState)
    }
    setTimeout(() => {
      setRefineFeedback((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
    }, 4000)
  }

  const patchOptions = useCallback(
    async (patch: AutoFillOptionsPatch): Promise<void> => {
      if (!api) return
      applyState(await api.saveOptions(patch))
    },
    [api, applyState]
  )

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

  const handleScanPortal = async (merge = false): Promise<void> => {
    if (!api) return
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = merge
        ? await api.scanAndMergePortal({ deepCourses })
        : await api.scanPortal({ deepCourses })
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error) setPortalErr(res.error)
    } finally {
      setPortalScanning(false)
    }
  }

  const handleDiscoverClasses = async (): Promise<void> => {
    if (!api) return
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = await api.discoverClasses()
      if (!res.ok) {
        if (res.error) setPortalErr(res.error)
        return
      }
      if (res.candidates.length === 0) {
        setPortalErr('No classes found on this page — open your school portal home screen first.')
        return
      }
      setClassCandidates(res.candidates)
      setWorkspaceSubView('classes')
    } finally {
      setPortalScanning(false)
    }
  }

  const handleMapClasses = async (selected?: DiscoveredClassCandidate[]): Promise<void> => {
    if (!api) return
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = await api.mapClasses(selected)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (res.ok) {
        setClassCandidates(null)
        setWorkspaceSubView('workload')
      }
      if (!res.ok && res.error) setPortalErr(res.error)
    } finally {
      setPortalScanning(false)
    }
  }

  const handleDailySweep = async (): Promise<void> => {
    if (!api) return
    setPortalScanning(true)
    setPortalErr('')
    try {
      const res = await api.runDailySweep()
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error) setPortalErr(res.error)
    } finally {
      setPortalScanning(false)
    }
  }

  const handleInspectCourse = async (input: {
    courseId?: string
    name: string
    courseUrl?: string
  }): Promise<void> => {
    if (!api) return
    setInspectingCourse(input.name)
    setPortalErr('')
    try {
      const res = await api.inspectCourse(input)
      applyState(res.state)
      if (res.mission) setMission(res.mission)
      if (!res.ok && res.error) setPortalErr(res.error)
    } finally {
      setInspectingCourse(null)
    }
  }

  const handleAddCourse = async (attachActiveTab = false): Promise<void> => {
    if (!api || !newCourseName.trim()) return
    setPortalErr('')
    const res = await api.addCourseMapEntry({
      name: newCourseName.trim(),
      workUrl: attachActiveTab ? undefined : newCourseUrl.trim() || undefined,
      location: newCourseUrl.trim() || attachActiveTab ? 'external' : 'dashboard',
      attachActiveTab
    })
    applyState(res.state)
    if (!res.ok && res.error) {
      setPortalErr(res.error)
    } else {
      setNewCourseName('')
      setNewCourseUrl('')
    }
  }

  const handleCopyDraftEmail = (itemId: string, subject?: string, body?: string): void => {
    const text = [subject ? `Subject: ${subject}` : '', body || ''].filter(Boolean).join('\n\n')
    if (!text) return
    void navigator.clipboard.writeText(text)
    setCopiedEmailId(itemId)
    setTimeout(() => setCopiedEmailId((cur) => (cur === itemId ? null : cur)), 2000)
  }

  const handleExportCalendar = async (itemId: string): Promise<void> => {
    if (!api) return
    const res = await api.exportCalendarInvite(itemId)
    setCalendarFeedback((prev) => ({
      ...prev,
      [itemId]: res.ok ? 'Opened in Calendar' : res.error || 'Could not export'
    }))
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
      if (!result.ok) setActionError(result.error ?? 'Could not turn on quick-fill shortcut.')
    } finally {
      setListenerBusy(false)
    }
  }

  const filteredKeybinds = useMemo(() => {
    const q = keybindQuery.trim().toLowerCase()
    if (!q) return KEYBIND_ROWS
    return KEYBIND_ROWS.filter(
      (r) => r.label.toLowerCase().includes(q) || r.description.toLowerCase().includes(q)
    )
  }, [keybindQuery])

  if (!api) {
    return <div className="af-fallback">Launch this workspace from the desktop app.</div>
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
              <button className="af-btn af-btn--ghost" onClick={stopRecording}>
                Cancel
              </button>
            ) : (
              <>
                <button
                  className="af-btn af-btn--ghost"
                  onClick={() => startRecording(row.id)}
                  disabled={busy}
                >
                  Change
                </button>
                {currentAccel !== defaultAccel && (
                  <button
                    className="af-btn af-btn--ghost"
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

  return (
    <div
      className={`dash ${isMac ? 'dash--mac' : ''}`}
      data-theme={state.theme}
      data-accent={state.accent}
    >
      {isMac && <div className="dash-drag-bar" aria-hidden="true" />}
      {/* Left Sidebar -------------------------------------------------------- */}
      <aside className="dash-sidebar">
        <div className="dash-brand">
          <div className="dash-avatar">{initialsFor(state.profileName)}</div>
          <div className="dash-brand-text">
            <strong>AutoFill Desk</strong>
            <span>{state.profileName}</span>
          </div>
        </div>

        <nav className="dash-nav">
          <button
            className={`dash-nav-item ${tab === 'workspace' ? 'is-active' : ''}`}
            onClick={() => setTab('workspace')}
          >
            <span className="dash-nav-icon">
              <NavIcon name="workspace" />
            </span>
            <span>Workspace</span>
            {mission &&
              mission.items.some((i) => i.bucket === 'task' && i.status !== 'completed' && i.status !== 'skipped') && (
                <span className="dash-badge">
                  {
                    mission.items.filter(
                      (i) => i.bucket === 'task' && i.status !== 'completed' && i.status !== 'skipped'
                    ).length
                  }
                </span>
              )}
          </button>
          <button
            className={`dash-nav-item ${tab === 'stealth' ? 'is-active' : ''}`}
            onClick={() => setTab('stealth')}
          >
            <span className="dash-nav-icon">
              <NavIcon name="stealth" />
            </span>
            <span>Stealth</span>
          </button>
          <button
            className={`dash-nav-item ${tab === 'voice' ? 'is-active' : ''}`}
            onClick={() => setTab('voice')}
          >
            <span className="dash-nav-icon">
              <NavIcon name="voice" />
            </span>
            <span>My Voice</span>
            {state.writingVoice.samples.length > 0 && (
              <span className="dash-badge">{state.writingVoice.samples.length}</span>
            )}
          </button>
          <button
            className={`dash-nav-item ${tab === 'settings' ? 'is-active' : ''}`}
            onClick={() => setTab('settings')}
          >
            <span className="dash-nav-icon">
              <NavIcon name="settings" />
            </span>
            <span>Settings</span>
          </button>
        </nav>

        <div className="dash-sidebar-foot">
          <div className="sidebar-switch-row">
            <span>Quick-Fill ({fillShortcutText})</span>
            <ToggleSwitch
              checked={state.listening}
              disabled={listenerBusy || (!state.listening && noKey)}
              onChange={() => void toggleListener()}
            />
          </div>
          {state.operatingMode !== 'stealth' && (
            <div className="sidebar-switch-row">
              <span>Status Bar</span>
              <ToggleSwitch
                checked={state.overlayVisible}
                onChange={() => void api.toggleOverlay().then(applyState)}
              />
            </div>
          )}
          <div className="dash-foot-row">
            <span className={`af-pill af-pill--${status}`}>
              <span className="af-pill-dot" />
              {STATUS_LABELS[status]}
            </span>
            {running && (
              <button className="af-btn af-btn--stop af-btn--xs" onClick={() => void api.stopRun()}>
                Stop
              </button>
            )}
          </div>
        </div>
      </aside>

      {/* Main Content Area --------------------------------------------------- */}
      <main className="dash-content">
        {/* TAB 1: WORKSPACE (UNIFIED ASSIGNMENT MODE + PORTAL AUTOPILOT) ---- */}
        {tab === 'workspace' && (() => {
          const allItems = mission?.items ?? []
          const isItemDone = (i: PortalMissionItem): boolean =>
            i.status === 'completed' || i.status === 'skipped'
          const activeTasks = allItems.filter((i) => i.bucket === 'task' && !isItemDone(i))
          const activeAlerts = allItems.filter((i) => i.bucket !== 'task' && !isItemDone(i))
          const doneItems = allItems.filter((i) => isItemDone(i))
          const urgentCount = allItems.filter(
            (i) => !isItemDone(i) && (i.importance === 'critical' || i.importance === 'high')
          ).length
          const selectedRunnable = activeTasks.filter((i) => i.selected && Boolean(i.url))
          const unselectedTasks = activeTasks.filter((i) => !i.selected)
          const isMissionRunning =
            mission?.status === 'running' || mission?.status === 'paused'

          // Course list with active counts for filter dropdown
          const courseCounts = new Map<string, number>()
          for (const item of allItems) {
            const c = item.course || 'General'
            courseCounts.set(c, (courseCounts.get(c) ?? 0) + 1)
          }
          const courses = Array.from(courseCounts.entries()).sort((a, b) =>
            a[0].localeCompare(b[0])
          )
          const effectiveCourseFilter =
            autopilotCourseFilter !== 'all' && !courseCounts.has(autopilotCourseFilter)
              ? 'all'
              : autopilotCourseFilter

          const searchQ = autopilotSearch.trim().toLowerCase()
          const matchesFilter = (item: PortalMissionItem): boolean => {
            if (effectiveCourseFilter !== 'all' && (item.course || 'General') !== effectiveCourseFilter) {
              return false
            }
            if (!searchQ) return true
            return (
              item.title.toLowerCase().includes(searchQ) ||
              item.course.toLowerCase().includes(searchQ) ||
              item.dueLabel.toLowerCase().includes(searchQ) ||
              item.itemType.toLowerCase().includes(searchQ) ||
              item.summary.toLowerCase().includes(searchQ) ||
              (item.appPartHint?.toLowerCase().includes(searchQ) ?? false) ||
              (item.studentPartHint?.toLowerCase().includes(searchQ) ?? false)
            )
          }

          const visibleTasks = sortByDueDateAsc(activeTasks.filter(matchesFilter))
          const visibleAlerts = sortByDueDateAsc(activeAlerts.filter(matchesFilter))
          const visibleDone = sortByDueDateAsc(doneItems.filter(matchesFilter))

          // Always order strictly top-down by soonest due date first!
          const nowTs = Date.now()
          const taskGroups: Array<{
            key: string
            label: string
            tone?: 'critical' | 'high' | 'standard' | 'fyi'
            items: PortalMissionItem[]
          }> =
            autopilotGroupBy === 'course'
              ? Array.from(
                  visibleTasks.reduce((acc, item) => {
                    const key = item.course || 'General'
                    const list = acc.get(key) ?? []
                    list.push(item)
                    acc.set(key, list)
                    return acc
                  }, new Map<string, PortalMissionItem[]>())
                )
                  .map(([courseName, items]) => ({
                    key: `course:${courseName}`,
                    label: courseName,
                    items: sortByDueDateAsc(items),
                    earliest: parseDueTsClient(sortByDueDateAsc(items)[0])
                  }))
                  .sort((a, b) => a.earliest - b.earliest || a.label.localeCompare(b.label))
                  .map(({ key, label, items }) => ({ key, label, items }))
              : [
                  {
                    key: 'due-now',
                    label: 'Overdue & Due Today',
                    tone: 'critical' as const,
                    items: visibleTasks.filter((i) => {
                      const ts = parseDueTsClient(i)
                      return Number.isFinite(ts) && ts - nowTs <= 24 * 3_600_000
                    })
                  },
                  {
                    key: 'due-soon',
                    label: 'Next 3 Days',
                    tone: 'high' as const,
                    items: visibleTasks.filter((i) => {
                      const ts = parseDueTsClient(i)
                      const h = (ts - nowTs) / 3_600_000
                      return Number.isFinite(ts) && h > 24 && h <= 72
                    })
                  },
                  {
                    key: 'due-later',
                    label: 'Upcoming',
                    tone: 'standard' as const,
                    items: visibleTasks.filter((i) => {
                      const ts = parseDueTsClient(i)
                      return Number.isFinite(ts) && (ts - nowTs) / 3_600_000 > 72
                    })
                  },
                  {
                    key: 'no-date',
                    label: 'No Due Date Shown',
                    tone: 'fyi' as const,
                    items: visibleTasks.filter((i) => !Number.isFinite(parseDueTsClient(i)))
                  }
                ].filter((g) => g.items.length > 0)

          // Group alerts by Action Needed / Upcoming / Notes
          const alertGroups: Array<{
            key: string
            label: string
            items: PortalMissionItem[]
          }> = [
            {
              key: 'action_needed',
              label: 'Needs Your Action',
              items: visibleAlerts.filter((i) => i.bucket === 'action_needed')
            },
            {
              key: 'upcoming',
              label: 'Upcoming Radar',
              items: visibleAlerts.filter((i) => i.bucket === 'upcoming')
            },
            {
              key: 'note',
              label: 'Announcements & Notes',
              items: visibleAlerts.filter((i) => i.bucket === 'note')
            }
          ].filter((g) => g.items.length > 0)

          const toggleExpandItem = (id: string): void => {
            setExpandedMissionIds((prev) => ({ ...prev, [id]: !prev[id] }))
          }

          const renderDeliverableBlock = (
            keyPrefix: string,
            title: string,
            deliverable: PortalDeliverableSummary,
            course = ''
          ): React.JSX.Element => {
            const scriptFile = deliverable.files.find((f) => f.kind === 'script')
            const otherFiles = deliverable.files.filter((f) => f.kind !== 'script')
            const tpKey = `${keyPrefix}:${scriptFile?.path ?? 'script'}`
            const refineKey = `${keyPrefix}:refine`
            const refineBusyNow = refineBusy[refineKey] === true
            return (
              <div className="deliv-block">
                <div className="deliv-actions">
                  {otherFiles.map((f) => (
                    <button
                      key={f.path}
                      type="button"
                      className="af-btn af-btn--secondary af-btn--xs"
                      onClick={() => void api.openLocalPath(f.path)}
                    >
                      Open {f.label}
                    </button>
                  ))}
                  {scriptFile && (
                    <>
                      <button
                        type="button"
                        className="af-btn af-btn--primary af-btn--xs"
                        title="Load speaker notes directly into the Stealth Bookmark Teleprompter"
                        onClick={() => void handleLoadTeleprompter(tpKey, title, scriptFile.path)}
                      >
                        {teleprompterFeedback[tpKey] || 'Load in Teleprompter'}
                      </button>
                      <button
                        type="button"
                        className="af-btn af-btn--ghost af-btn--xs"
                        onClick={() => void api.openLocalPath(scriptFile.path)}
                      >
                        Script (.md)
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    className="af-btn af-btn--ghost af-btn--xs"
                    onClick={() => void api.openLocalPath(deliverable.folderPath)}
                  >
                    Reveal Folder
                  </button>
                </div>
                {deliverable.groundedSources && deliverable.groundedSources.length > 0 && (
                  <div className="deliv-grounded-line">
                    <strong>Grounded in:</strong>{' '}
                    {deliverable.groundedSources.map((s) => s.title).join(' · ')}
                  </div>
                )}
                {deliverable.humanSteps.length > 0 && (
                  <div className="deliv-steps-wrap">
                    <div className="deliv-steps-label">Your part</div>
                    <ul className="deliv-steps">
                      {deliverable.humanSteps.map((step, idx) => (
                        <li key={idx}>{step}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <div className="deliv-refine-wrap">
                  <div className="deliv-refine-label">
                    Optional tweak · your course materials are already built in
                  </div>
                  <div className="deliv-refine">
                    <input
                      type="text"
                      className="af-input deliv-refine-input"
                      placeholder="e.g. “make it shorter”, “focus more on the ethics section”, “more formal tone”"
                      value={refineInput[refineKey] || ''}
                      disabled={refineBusyNow}
                      onChange={(e) =>
                        setRefineInput((prev) => ({ ...prev, [refineKey]: e.target.value }))
                      }
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' && !refineBusyNow) {
                          e.preventDefault()
                          void handleRefineDeliverable(refineKey, deliverable, title, course)
                        }
                      }}
                    />
                    <button
                      type="button"
                      className="af-btn af-btn--primary af-btn--xs"
                      disabled={refineBusyNow || !(refineInput[refineKey] || '').trim()}
                      title="Optional: nudge the draft's tone, length or emphasis. The right course references are already pulled in automatically — you don't need to supply them."
                      onClick={() =>
                        void handleRefineDeliverable(refineKey, deliverable, title, course)
                      }
                    >
                      {refineBusyNow ? 'Refining…' : 'Refine'}
                    </button>
                  </div>
                </div>
                {refineFeedback[refineKey] && (
                  <div className="deliv-refine-feedback">{refineFeedback[refineKey]}</div>
                )}
              </div>
            )
          }

          const resolveWorkLane = (item: PortalMissionItem): PortalWorkLane => {
            if (item.workLane) return item.workLane
            if (
              item.deliverable ||
              /project|presentation|paper|video|essay|report/i.test(item.itemType)
            ) {
              return 'copilot-prep'
            }
            if (/proctor|in-person|oral|lockdown/i.test(`${item.itemType} ${item.title}`)) {
              return 'student-only'
            }
            return 'fillable'
          }

          const renderTaskRow = (item: PortalMissionItem): React.JSX.Element => {
            const expanded = Boolean(expandedMissionIds[item.id])
            const canAutomate = Boolean(item.url)
            const lane = resolveWorkLane(item)
            const laneChipClass =
              lane === 'copilot-prep'
                ? 'ap-lane-chip ap-lane-chip--copilot'
                : lane === 'student-only'
                  ? 'ap-lane-chip ap-lane-chip--student'
                  : 'ap-lane-chip ap-lane-chip--fillable'
            const laneLabel =
              lane === 'copilot-prep'
                ? 'Co-Pilot Prep'
                : lane === 'student-only'
                  ? 'Student Only'
                  : 'Fillable'
            const hasDetails = Boolean(
              item.summary &&
                item.summary.toLowerCase() !== item.title.toLowerCase() &&
                item.summary !== item.importanceReason
            )
            const metaParts = [
              autopilotGroupBy === 'due' ? item.course : null,
              item.itemType,
              item.importanceReason && item.importanceReason !== item.dueLabel
                ? item.importanceReason
                : null
            ].filter(Boolean)

            return (
              <div
                key={item.id}
                className={`ap-row ap-row--${item.importance} ${
                  mission?.currentItemId === item.id ? 'is-running' : ''
                }`}
              >
                <div className="ap-row-main">
                  <div className="ap-row-check">
                    {canAutomate ? (
                      <input
                        type="checkbox"
                        checked={item.selected}
                        disabled={isMissionRunning}
                        aria-label={`Select ${item.title}`}
                        onChange={(e) =>
                          void api
                            .updateMissionItem(item.id, { selected: e.target.checked })
                            .then(setMission)
                        }
                      />
                    ) : (
                      <span
                        className="ap-manual-dot"
                        title="No direct link found — review manually on your portal"
                      />
                    )}
                  </div>

                  <div
                    className="ap-row-content"
                    onClick={() => hasDetails && toggleExpandItem(item.id)}
                    style={{ cursor: hasDetails ? 'pointer' : 'default' }}
                  >
                    <div className="ap-row-title-line">
                      <strong className="ap-row-title">{item.title}</strong>
                      {item.dueLabel && (
                        <span
                          className={`ap-due ap-due--${
                            item.importance === 'critical'
                              ? 'critical'
                              : item.importance === 'high'
                                ? 'high'
                                : 'muted'
                          }`}
                        >
                          {item.dueLabel}
                        </span>
                      )}
                    </div>
                    <div className="ap-row-meta">
                      <span className={laneChipClass}>{laneLabel}</span>
                      <span className="ap-row-meta-text">
                        {metaParts.join(' · ') || item.course}
                      </span>
                      {!canAutomate && lane !== 'student-only' && (
                        <span className="ap-meta-chip">Manual</span>
                      )}
                      {hasDetails && (
                        <span className="ap-expand-hint">
                          {expanded ? 'Hide details' : 'Details'}
                        </span>
                      )}
                    </div>
                    {(item.appPartHint || item.studentPartHint) && (
                      <div className="ap-work-split">
                        {item.appPartHint && (
                          <span>
                            <strong>App:</strong> {item.appPartHint}
                          </span>
                        )}
                        {item.studentPartHint && (
                          <span>
                            <strong>You:</strong> {item.studentPartHint}
                          </span>
                        )}
                      </div>
                    )}
                    {lane === 'copilot-prep' &&
                      canAutomate &&
                      (item.status === 'pending' || item.status === 'error') && (
                        <div
                          className="ap-topic-hint-row"
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="text"
                            className="ap-topic-hint-input"
                            defaultValue={item.topicHint || ''}
                            disabled={isMissionRunning}
                            placeholder="Optional topic or angle (e.g. Rural microfinance in SE Asia, 8 min talk)"
                            aria-label={`Topic or angle for ${item.title}`}
                            onBlur={(e) => {
                              const next = e.target.value.trim()
                              if (next !== (item.topicHint || '')) {
                                void api
                                  .updateMissionItem(item.id, { topicHint: next })
                                  .then(setMission)
                              }
                            }}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                ;(e.target as HTMLInputElement).blur()
                              }
                            }}
                          />
                        </div>
                      )}
                  </div>

                  <div className="ap-row-actions">
                    {lane === 'fillable' && canAutomate && (
                      <select
                        className="af-select ap-mode-select"
                        value={item.completionMode}
                        disabled={isMissionRunning}
                        aria-label={`Completion mode for ${item.title}`}
                        title={PORTAL_COMPLETION_MODES.find((m) => m.value === item.completionMode)?.description}
                        onChange={(e) =>
                          void api
                            .updateMissionItem(item.id, {
                              completionMode: e.target.value as PortalCompletionMode
                            })
                            .then(setMission)
                        }
                      >
                        {PORTAL_COMPLETION_MODES.map((m) => (
                          <option key={m.value} value={m.value} title={m.description}>
                            {m.label}
                          </option>
                        ))}
                      </select>
                    )}
                    {lane === 'copilot-prep' && canAutomate && (
                      <span
                        className="ap-mode-pill ap-mode-pill--copilot"
                        title="Generates ready-to-review files & scripts without touching submission"
                      >
                        Prep Deliverables
                      </span>
                    )}
                    {lane === 'student-only' && (
                      <span
                        className="ap-mode-pill ap-mode-pill--student"
                        title={
                          canAutomate
                            ? 'Never auto-filled or submitted — select to prepare a study sheet or open manually'
                            : 'Student-mandated task — complete manually'
                        }
                      >
                        {canAutomate ? 'Prep Study Sheet' : 'Manual Only'}
                      </span>
                    )}
                    <button
                      type="button"
                      className="ap-icon-btn ap-icon-btn--ok"
                      title="Mark as done"
                      disabled={isMissionRunning && mission?.currentItemId === item.id}
                      onClick={() =>
                        void api
                          .updateMissionItem(item.id, { status: 'completed', selected: false })
                          .then(setMission)
                      }
                    >
                      ✓
                    </button>
                    {item.url && (
                      <button
                        type="button"
                        className="ap-icon-btn"
                        title="Open in browser"
                        onClick={() => void api.openPortalUrl(item.url)}
                      >
                        ↗
                      </button>
                    )}
                    <button
                      type="button"
                      className="ap-icon-btn ap-icon-btn--danger"
                      title="Remove from list"
                      disabled={isMissionRunning && mission?.currentItemId === item.id}
                      onClick={() =>
                        void handleRemoveMissionItems([item.id], `Removed "${item.title}"`)
                      }
                    >
                      ×
                    </button>
                  </div>
                </div>

                {expanded && hasDetails && (
                  <p className="ap-row-details">{item.summary}</p>
                )}

                {(item.status !== 'pending' || item.note) && (
                  <div className="ap-row-status">
                    <span
                      className={`af-tag ${
                        item.status === 'ready-review'
                          ? 'af-tag--ok'
                          : item.status === 'error'
                            ? 'af-tag--err'
                            : 'af-tag--warn'
                      }`}
                    >
                      {item.status === 'running'
                        ? mission?.status === 'paused'
                          ? 'Paused'
                          : `Working (${item.filledCount}/${item.totalFields || '?'})…`
                        : item.status === 'ready-review'
                          ? item.deliverable
                            ? `Deliverable Ready (${item.deliverable.files.length} file${item.deliverable.files.length === 1 ? '' : 's'})`
                            : `Ready to Review (${item.filledCount} filled)`
                          : item.status === 'flagged'
                            ? item.questionNeeded
                              ? 'Needs the question'
                              : 'Flagged — Manual Review'
                            : item.status}
                    </span>
                    {item.note && <span className="af-muted">{item.note}</span>}
                  </div>
                )}

                {item.questionNeeded && (
                  <QuestionAskBox
                    key={`${item.id}:${item.questionNeeded.where}`}
                    title={item.title}
                    initial={item.studentQuestion || ''}
                    disabled={isMissionRunning && mission?.currentItemId === item.id}
                    onSave={(question) =>
                      api.updateMissionItem(item.id, { studentQuestion: question }).then(setMission)
                    }
                  />
                )}
                {!item.questionNeeded && item.studentQuestion && (
                  <div className="ap-question-given" title={item.studentQuestion}>
                    <strong>Your question:</strong> {item.studentQuestion}
                  </div>
                )}

                {item.deliverable &&
                  item.deliverable.files.length > 0 &&
                  renderDeliverableBlock(item.id, item.title, item.deliverable, item.course)}
              </div>
            )
          }

          const hasCourseMap = state.courseMap.length > 0
          const silentCourses = mission?.silentCourses ?? []
          const missingScreenPerm = Boolean(permissions && permissions.screen !== 'granted')
          const missingAccessPerm = Boolean(permissions && !permissions.accessibility)
          const showPermNudge =
            isMac && !noKey && !dismissedPermsBanner && (missingScreenPerm || missingAccessPerm)
          const showLiveProgress = progress.active || portalScanning
          const liveProgressPct =
            progress.total > 0
              ? Math.min(100, Math.round((progress.completed / progress.total) * 100))
              : 0
          const quickDeliverable =
            state.lastDeliverable && state.lastDeliverable.createdAt !== dismissedDeliverableAt
              ? state.lastDeliverable
              : null
          const savedPortalHost = (() => {
            if (!state.portalHomeUrl) return ''
            try {
              return new URL(state.portalHomeUrl).hostname
            } catch {
              return state.portalHomeUrl
            }
          })()

          return (
            <div className="dash-page">
              <header className="dash-page-head">
                <div className="ws-head-left">
                  <h1>Workspace</h1>
                  <div className="seg-control">
                    <button
                      type="button"
                      className={`seg-btn ${workspaceSubView === 'workload' ? 'is-active' : ''}`}
                      onClick={() => setWorkspaceSubView('workload')}
                    >
                      Workload{activeTasks.length > 0 ? ` (${activeTasks.length})` : ''}
                    </button>
                    <button
                      type="button"
                      className={`seg-btn ${workspaceSubView === 'classes' ? 'is-active' : ''}`}
                      onClick={() => setWorkspaceSubView('classes')}
                    >
                      My Classes ({state.courseMap.length})
                    </button>
                  </div>
                </div>
                <div className="kb-head-actions">
                  <button
                    className="af-btn af-btn--secondary"
                    disabled={busy || portalScanning || noKey}
                    title={`Fill the currently open assignment tab (${fillShortcutText})`}
                    onClick={() => void api.fillPage()}
                  >
                    Fill Page
                  </button>
                  {hasCourseMap ? (
                    <button
                      className="af-btn af-btn--primary"
                      disabled={portalScanning || running || noKey}
                      onClick={() => void handleDailySweep()}
                    >
                      {portalScanning || mission?.status === 'scanning'
                        ? 'Sweeping…'
                        : 'Daily Sweep'}
                    </button>
                  ) : (
                    <button
                      className="af-btn af-btn--primary"
                      disabled={portalScanning || running || noKey}
                      onClick={() => void handleDiscoverClasses()}
                    >
                      {portalScanning ? 'Finding…' : 'Map My Classes'}
                    </button>
                  )}
                </div>
              </header>

              {showLiveProgress && (
                <div className="ws-progress-strip" role="status" aria-live="polite">
                  <div className="ws-progress-top">
                    <div className="ws-progress-copy">
                      <span className="ws-progress-dot" aria-hidden="true" />
                      <strong>{progress.title || 'Sweeping your classes…'}</strong>
                      {progress.detail && <span className="af-muted">{progress.detail}</span>}
                    </div>
                    <div className="af-inline-compact">
                      {progress.total > 0 && (
                        <span className="ws-progress-count">
                          {progress.completed}/{progress.total}
                        </span>
                      )}
                      <button
                        type="button"
                        className="af-btn af-btn--stop af-btn--xs"
                        onClick={() => void api.stopRun()}
                      >
                        Stop
                      </button>
                    </div>
                  </div>
                  <div className="ws-progress-track">
                    <div
                      className={`ws-progress-fill ${progress.total === 0 ? 'is-indeterminate' : ''}`}
                      style={progress.total > 0 ? { width: `${liveProgressPct}%` } : undefined}
                    />
                  </div>
                </div>
              )}

              {noKey && (
                <div className="setup-banner">
                  <div>
                    <strong>Connect your API key to get started</strong>
                    <span>Add your key under Settings → General so solving &amp; class mapping work.</span>
                  </div>
                  <button
                    className="af-btn af-btn--primary"
                    onClick={() => {
                      setSettingsTab('general')
                      setTab('settings')
                    }}
                  >
                    Connect Key
                  </button>
                </div>
              )}

              {showPermNudge && (
                <div className="ap-silent-slim">
                  <span>
                    Enable{' '}
                    <strong>
                      {[
                        missingScreenPerm ? 'Screen Recording' : null,
                        missingAccessPerm ? 'Accessibility' : null
                      ]
                        .filter(Boolean)
                        .join(' & ')}
                    </strong>{' '}
                    for visual charts and typing fallback.
                  </span>
                  <div className="af-inline-compact">
                    {missingScreenPerm && (
                      <button
                        type="button"
                        className="af-btn af-btn--secondary af-btn--xs"
                        onClick={() => void api.openPermissionSettings('screen')}
                      >
                        Screen Recording
                      </button>
                    )}
                    {missingAccessPerm && (
                      <button
                        type="button"
                        className="af-btn af-btn--secondary af-btn--xs"
                        onClick={() => void api.openPermissionSettings('accessibility')}
                      >
                        Accessibility
                      </button>
                    )}
                    <button
                      type="button"
                      className="af-btn af-btn--ghost af-btn--xs"
                      onClick={() => setDismissedPermsBanner(true)}
                    >
                      Later
                    </button>
                  </div>
                </div>
              )}

              {(portalErr || actionError) && <p className="af-error">{portalErr || actionError}</p>}

              {undoToast && (
                <div className="ws-undo-toast" role="status" aria-live="polite">
                  <span>{undoToast.message}</span>
                  <div className="af-inline-compact">
                    <button
                      type="button"
                      className="af-btn af-btn--primary af-btn--xs"
                      onClick={() => void handleUndoMissionAction()}
                    >
                      Undo
                    </button>
                    <button
                      type="button"
                      className="ap-icon-btn"
                      aria-label="Dismiss notification"
                      onClick={() => setUndoToast(null)}
                    >
                      ×
                    </button>
                  </div>
                </div>
              )}

              {/* SUB-VIEW B: MY CLASSES (DEDICATED CLEAN VIEW — NEVER STACKED ABOVE WORKLOAD) */}
              {workspaceSubView === 'classes' && (
                <>
                  {/* Step 1 Confirmation Picker: Confirm ONLY your active current-semester classes! */}
                  {classCandidates && (
                    <section className="af-card cm-picker-card">
                      <div className="af-card-head">
                        <div>
                          <h2>Confirm Your Active Classes</h2>
                          <p className="af-muted" style={{ marginTop: 2 }}>
                            Uncheck any past or future semester classes before scanning so your
                            workload stays clean.
                          </p>
                        </div>
                        <button
                          type="button"
                          className="af-btn af-btn--ghost af-btn--xs"
                          onClick={() => setClassCandidates(null)}
                        >
                          Cancel
                        </button>
                      </div>

                      <div className="cm-picker-list">
                        {classCandidates.map((cand, idx) => (
                          <label
                            key={`${cand.name}_${idx}`}
                            className={`cm-picker-row ${cand.termStatus !== 'active' ? 'is-inactive-term' : ''}`}
                          >
                            <input
                              type="checkbox"
                              checked={cand.selected}
                              onChange={(e) => {
                                const checked = e.target.checked
                                setClassCandidates((prev) =>
                                  prev
                                    ? prev.map((c, i) =>
                                        i === idx ? { ...c, selected: checked } : c
                                      )
                                    : null
                                )
                              }}
                            />
                            <strong className="cm-picker-name">{cand.name}</strong>
                            {cand.termLabel && (
                              <span className="af-muted cm-picker-term">{cand.termLabel}</span>
                            )}
                            <span
                              className={`af-tag ${
                                cand.termStatus === 'active' ? 'af-tag--ok' : ''
                              }`}
                            >
                              {cand.termStatus === 'active'
                                ? 'Current'
                                : cand.termStatus === 'past'
                                  ? 'Past'
                                  : 'Future'}
                            </span>
                          </label>
                        ))}
                      </div>

                      <div className="cm-picker-foot">
                        <span className="af-muted">
                          {classCandidates.filter((c) => c.selected).length} of{' '}
                          {classCandidates.length} selected
                        </span>
                        <button
                          type="button"
                          className="af-btn af-btn--primary"
                          disabled={
                            portalScanning ||
                            classCandidates.filter((c) => c.selected).length === 0
                          }
                          onClick={() => void handleMapClasses(classCandidates)}
                        >
                          {portalScanning
                            ? 'Mapping…'
                            : `Map Selected (${classCandidates.filter((c) => c.selected).length})`}
                        </button>
                      </div>
                    </section>
                  )}

                  <section className="af-card">
                    <div className="af-card-head">
                      <div>
                        <h2>Active Classes</h2>
                        <p className="af-muted" style={{ marginTop: 2 }}>
                          Click any destination link to verify it opens the right place, or switch
                          where Daily Sweep checks.
                          {savedPortalHost && (
                            <>
                              {' '}
                              · Portal Home:{' '}
                              <button
                                type="button"
                                className="cm-verify-link"
                                style={{ display: 'inline', padding: 0 }}
                                title={state.portalHomeUrl}
                                onClick={() => void api.openPortalUrl(state.portalHomeUrl)}
                              >
                                {savedPortalHost} ↗
                              </button>
                            </>
                          )}
                        </p>
                      </div>
                      <div className="af-inline-compact">
                        <button
                          type="button"
                          className="af-btn af-btn--ghost af-btn--xs"
                          onClick={() => setShowAddClassForm((v) => !v)}
                        >
                          {showAddClassForm ? 'Close' : '+ Add Class'}
                        </button>
                        <button
                          type="button"
                          className="af-btn af-btn--ghost af-btn--xs"
                          disabled={portalScanning || running || noKey}
                          title="Scan the currently open Chrome/Safari tab and merge into Workload"
                          onClick={() => {
                            setWorkspaceSubView('workload')
                            void handleScanPortal(Boolean(mission))
                          }}
                        >
                          + Merge Tab
                        </button>
                        <button
                          type="button"
                          className="af-btn af-btn--secondary af-btn--xs"
                          disabled={portalScanning || running || noKey}
                          onClick={() => void handleDiscoverClasses()}
                        >
                          {hasCourseMap ? 'Re-Map Classes' : 'Find Classes'}
                        </button>
                      </div>
                    </div>

                    {showAddClassForm && (
                      <form
                        className="cm-add-row"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void handleAddCourse(false)
                        }}
                      >
                        <input
                          className="af-input"
                          placeholder="Class or inbox name (e.g. ECON-321, School Email)"
                          value={newCourseName}
                          onChange={(e) => setNewCourseName(e.target.value)}
                        />
                        <input
                          className="af-input"
                          placeholder="URL (optional — e.g. Cengage or Outlook)"
                          value={newCourseUrl}
                          onChange={(e) => setNewCourseUrl(e.target.value)}
                        />
                        <button
                          type="button"
                          className="af-btn af-btn--ghost"
                          disabled={!newCourseName.trim()}
                          onClick={() => void handleAddCourse(true)}
                        >
                          Use Open Tab
                        </button>
                        <button
                          type="submit"
                          className="af-btn af-btn--primary"
                          disabled={!newCourseName.trim()}
                        >
                          Add
                        </button>
                      </form>
                    )}

                    {state.courseMap.length === 0 ? (
                      <div className="empty-state">
                        <strong>No classes mapped yet</strong>
                        <p>
                          Open your school portal home screen in Chrome or Safari and click{' '}
                          <strong>Find Classes</strong> to choose your active semester courses.
                        </p>
                      </div>
                    ) : (
                      <div className="cm-list">
                        {state.courseMap.map((c) => {
                          const locValue: CourseWorkLocation = !c.enabled
                            ? 'in-person'
                            : c.location
                          return (
                            <div
                              key={c.id}
                              className={`cm-row-clean ${!c.enabled ? 'is-disabled' : ''}`}
                            >
                              <div className="cm-clean-left">
                                <div className="ap-title-row">
                                  <strong>{c.name}</strong>
                                  {c.needsSignIn && (
                                    <span
                                      className="af-tag af-tag--warn"
                                      title="Sign in once on this site in your browser, then click Retry"
                                    >
                                      Sign-in needed
                                    </span>
                                  )}
                                </div>
                                {c.workUrl ? (
                                  <button
                                    type="button"
                                    className="cm-verify-link"
                                    title={`Verify destination: ${c.workUrl}`}
                                    onClick={() => void api.openPortalUrl(c.workUrl)}
                                  >
                                    {c.workLabel || 'Open destination'} ↗
                                  </button>
                                ) : (
                                  <span className="cm-dest">{c.workLabel || 'No link set'}</span>
                                )}
                              </div>

                              <div className="cm-actions">
                                {c.needsSignIn && (
                                  <button
                                    type="button"
                                    className="af-btn af-btn--secondary af-btn--xs"
                                    disabled={portalScanning || running || inspectingCourse === c.name}
                                    title={`Re-check ${c.name} after signing in`}
                                    onClick={() =>
                                      void handleInspectCourse({
                                        courseId: c.id,
                                        name: c.name,
                                        courseUrl: c.workUrl || c.courseUrl
                                      })
                                    }
                                  >
                                    {inspectingCourse === c.name ? 'Checking…' : 'Retry'}
                                  </button>
                                )}
                                <select
                                  className="af-select ap-mode-select"
                                  value={locValue}
                                  aria-label={`Where ${c.name} work lives`}
                                  onChange={(e) => {
                                    const nextLoc = e.target.value as CourseWorkLocation
                                    void api
                                      .updateCourseMapEntry(c.id, {
                                        location: nextLoc,
                                        enabled: nextLoc !== 'in-person',
                                        workLabel:
                                          nextLoc === 'dashboard'
                                            ? 'Portal Home'
                                            : nextLoc === 'in-person'
                                              ? 'Paused'
                                              : c.workLabel
                                      })
                                      .then(applyState)
                                  }}
                                >
                                  <option value="dashboard">Home Feed</option>
                                  <option value="course-page">Course Page</option>
                                  <option value="external">External Site</option>
                                  <option value="email">School Email</option>
                                  <option value="in-person">Paused</option>
                                </select>
                                <button
                                  type="button"
                                  className="af-btn af-btn--ghost af-btn--xs"
                                  disabled={portalScanning || running || inspectingCourse === c.name}
                                  title="Attach lecture slides, syllabus, or readings (.pdf, .docx, .pptx, .txt) — used reactively when an assignment references them"
                                  onClick={() =>
                                    void api.attachCourseNotes(c.name).then((res) => {
                                      if (res?.state) applyState(res.state)
                                    })
                                  }
                                >
                                  {(state?.courseContextCounts?.[c.id] ?? 0) > 0
                                    ? `+ Notes (${state?.courseContextCounts?.[c.id]})`
                                    : '+ Notes'}
                                </button>
                                <button
                                  type="button"
                                  className="af-btn af-btn--ghost af-btn--xs"
                                  disabled={portalScanning || running || inspectingCourse === c.name}
                                  title="Set the currently open Chrome/Safari tab (e.g. Cengage) as this class's link"
                                  onClick={() =>
                                    void api
                                      .updateCourseMapEntry(c.id, { attachActiveTab: true })
                                      .then(applyState)
                                  }
                                >
                                  Link Tab
                                </button>
                                <button
                                  type="button"
                                  className="ap-icon-btn ap-icon-btn--danger"
                                  title={`Remove ${c.name} and clear its items`}
                                  onClick={() =>
                                    void api.removeCourseMapEntry(c.id).then(applyState)
                                  }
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
                </>
              )}

              {/* SUB-VIEW A: WORKLOAD (FRONT & CENTER AT TOP OF SCREEN) */}
              {workspaceSubView === 'workload' && (
                <>
                  {/* Slim Single-Line Silent Class Notice (only if an unmapped active class was spotted) */}
                  {silentCourses.length > 0 && (
                    <div className="ap-silent-slim">
                      <span>
                        No home tasks for{' '}
                        <strong>{silentCourses.map((s) => s.name).join(', ')}</strong>
                      </span>
                      <div className="af-inline-compact">
                        {silentCourses[0].courseUrl && (
                          <button
                            type="button"
                            className="af-btn af-btn--secondary af-btn--xs"
                            disabled={portalScanning || running}
                            onClick={() =>
                              void handleInspectCourse({
                                name: silentCourses[0].name,
                                courseUrl: silentCourses[0].courseUrl
                              })
                            }
                          >
                            Check {silentCourses[0].name}
                          </button>
                        )}
                        <button
                          type="button"
                          className="af-btn af-btn--ghost af-btn--xs"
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
                    <section className="af-card deliv-ready-card">
                      <div className="af-card-head">
                        <div className="ap-title-row">
                          <h2>{quickDeliverable.title}</h2>
                          <span className="af-tag af-tag--ok">Deliverable Ready</span>
                        </div>
                        <button
                          type="button"
                          className="ap-icon-btn"
                          title="Dismiss card"
                          onClick={() => setDismissedDeliverableAt(quickDeliverable.createdAt)}
                        >
                          ×
                        </button>
                      </div>
                      <p className="af-muted" style={{ fontSize: 12.5 }}>
                        Generated from your open submission page (Comments box left untouched).
                      </p>
                      {renderDeliverableBlock(
                        `quick-${quickDeliverable.createdAt}`,
                        quickDeliverable.title,
                        quickDeliverable.summary,
                        quickDeliverable.course
                      )}
                    </section>
                  )}

                  {!mission ? (
                    <section className="af-card">
                      <div className="af-card-head">
                        <h2>Ready to sweep your classes</h2>
                        <div className="af-inline-compact">
                          <button
                            className="af-btn af-btn--ghost af-btn--xs"
                            disabled={portalScanning || running || noKey}
                            onClick={() => void handleScanPortal(false)}
                          >
                            Quick-Scan Tab
                          </button>
                        </div>
                      </div>
                      <div className="steps-grid">
                        <div className="step-card">
                          <span className="step-num">1</span>
                          <div>
                            <strong>Pick your active classes</strong>
                            <p>
                              Click <strong>Map My Classes</strong> on your school home screen and
                              confirm just this semester’s classes.
                            </p>
                          </div>
                        </div>
                        <div className="step-card">
                          <span className="step-num">2</span>
                          <div>
                            <strong>Run Daily Sweeps</strong>
                            <p>
                              Autopilot checks your dashboard and linked sites like Cengage in one
                              pass — or press <kbd>{fillShortcutText}</kbd> on any homework page.
                            </p>
                          </div>
                        </div>
                        <div className="step-card">
                          <span className="step-num">3</span>
                          <div>
                            <strong>Review &amp; run</strong>
                            <p>
                              Dismiss anything you don’t need, pick your speed, and review answers
                              before submitting.
                            </p>
                          </div>
                        </div>
                      </div>
                    </section>
                  ) : (
                    <>
                      {/* Main Compact Organized Queue Card */}
                      <section className="af-card ap-workspace">
                        {/* Unified View Switcher + Urgent Badge + Speed + Run + Clear */}
                        <div className="ap-toolbar">
                          <div className="af-inline-compact" style={{ flexWrap: 'wrap' }}>
                            <div className="seg-control">
                              <button
                                type="button"
                                className={`seg-btn ${autopilotView === 'tasks' ? 'is-active' : ''}`}
                                onClick={() => setAutopilotView('tasks')}
                              >
                                Assignments ({activeTasks.length})
                              </button>
                              <button
                                type="button"
                                className={`seg-btn ${autopilotView === 'alerts' ? 'is-active' : ''}`}
                                onClick={() => setAutopilotView('alerts')}
                              >
                                Alerts ({activeAlerts.length})
                              </button>
                              <button
                                type="button"
                                className={`seg-btn ${autopilotView === 'done' ? 'is-active' : ''}`}
                                onClick={() => setAutopilotView('done')}
                              >
                                Done ({doneItems.length})
                              </button>
                            </div>
                            {urgentCount > 0 && (
                              <span className="af-tag af-tag--err">{urgentCount} urgent</span>
                            )}
                          </div>

                          <div className="af-inline-compact">
                            <select
                              className="af-select ap-filter-select"
                              value={mission.pacingMode}
                              disabled={isMissionRunning}
                              title={PACING_META[mission.pacingMode].hint}
                              onChange={(e) =>
                                void api
                                  .setMissionPacing(e.target.value as PortalPacingMode)
                                  .then(setMission)
                              }
                            >
                              <option value="human">Speed: Human-Paced</option>
                              <option value="balanced">Speed: Balanced</option>
                              <option value="express">Speed: Express</option>
                            </select>

                            {isMissionRunning ? (
                              <>
                                <button
                                  className="af-btn af-btn--secondary af-btn--sm"
                                  onClick={() => void api.togglePauseMission().then(setMission)}
                                >
                                  {mission.status === 'paused' ? 'Resume' : 'Pause'}
                                </button>
                                <button
                                  className="af-btn af-btn--ghost af-btn--sm"
                                  onClick={() => void api.skipCurrentMissionItem()}
                                >
                                  Skip
                                </button>
                                <button
                                  className="af-btn af-btn--stop af-btn--sm"
                                  onClick={() => void api.stopRun()}
                                >
                                  Stop
                                </button>
                              </>
                            ) : (
                              <>
                                <button
                                  className="af-btn af-btn--primary af-btn--sm"
                                  disabled={selectedRunnable.length === 0 || running}
                                  onClick={() => void api.runMission()}
                                >
                                  Run Selected ({selectedRunnable.length})
                                </button>
                                <button
                                  className="af-btn af-btn--ghost af-btn--xs"
                                  disabled={isMissionRunning}
                                  title="Clear entire workload queue (can undo)"
                                  onClick={() => void handleClearMission()}
                                >
                                  Clear
                                </button>
                              </>
                            )}
                          </div>
                        </div>

                    {/* Compact Secondary Filter Row (only shown when helpful) */}
                    {(allItems.length > 2 || autopilotSearch || effectiveCourseFilter !== 'all') && (
                      <div className="ap-subtoolbar">
                        <div className="ap-toolbar-filters">
                          {courses.length > 1 && (
                            <select
                              className="af-select ap-filter-select"
                              value={effectiveCourseFilter}
                              onChange={(e) => setAutopilotCourseFilter(e.target.value)}
                            >
                              <option value="all">All Courses ({courses.length})</option>
                              {courses.map(([c, count]) => (
                                <option key={c} value={c}>
                                  {c} ({count})
                                </option>
                              ))}
                            </select>
                          )}
                          {autopilotView === 'tasks' && (
                            <div className="seg-control">
                              <button
                                type="button"
                                className={`seg-btn ${autopilotGroupBy === 'due' ? 'is-active' : ''}`}
                                onClick={() => setAutopilotGroupBy('due')}
                              >
                                Due Date
                              </button>
                              <button
                                type="button"
                                className={`seg-btn ${autopilotGroupBy === 'course' ? 'is-active' : ''}`}
                                onClick={() => setAutopilotGroupBy('course')}
                              >
                                Course
                              </button>
                            </div>
                          )}
                          <input
                            className="af-input ap-search-input"
                            type="search"
                            placeholder="Filter…"
                            value={autopilotSearch}
                            onChange={(e) => setAutopilotSearch(e.target.value)}
                          />
                        </div>

                        {autopilotView === 'tasks' && visibleTasks.length > 0 && !isMissionRunning && (
                          <div className="ap-bulk-actions">
                            <button
                              type="button"
                              className="af-link-btn"
                              onClick={() =>
                                void api
                                  .bulkUpdateMissionItems(
                                    visibleTasks.filter((i) => Boolean(i.url)).map((i) => i.id),
                                    { selected: true }
                                  )
                                  .then(setMission)
                              }
                            >
                              Select all
                            </button>
                            <button
                              type="button"
                              className="af-link-btn"
                              onClick={() =>
                                void api
                                  .bulkUpdateMissionItems(
                                    visibleTasks.map((i) => i.id),
                                    { selected: false }
                                  )
                                  .then(setMission)
                              }
                            >
                              None
                            </button>
                            {unselectedTasks.length > 0 && (
                              <button
                                type="button"
                                className="af-link-btn ap-link-danger"
                                onClick={() =>
                                  void handleRemoveMissionItems(
                                    unselectedTasks.map((i) => i.id),
                                    `Removed ${unselectedTasks.length} unselected item${unselectedTasks.length === 1 ? '' : 's'}`
                                  )
                                }
                              >
                                Remove unselected ({unselectedTasks.length})
                              </button>
                            )}
                          </div>
                        )}

                        {autopilotView === 'done' && doneItems.length > 0 && !isMissionRunning && (
                          <button
                            type="button"
                            className="af-link-btn ap-link-danger"
                            onClick={() =>
                              void handleRemoveMissionItems(
                                doneItems.map((i) => i.id),
                                `Cleared ${doneItems.length} completed item${doneItems.length === 1 ? '' : 's'}`
                              )
                            }
                          >
                            Clear all done ({doneItems.length})
                          </button>
                        )}
                      </div>
                    )}

                    {/* VIEW 1: ASSIGNMENTS */}
                    {autopilotView === 'tasks' && (
                      visibleTasks.length === 0 ? (
                        <div className="empty-state">
                          <strong>
                            {activeTasks.length === 0
                              ? 'All caught up on assignments'
                              : 'No assignments match this filter'}
                          </strong>
                          <p>
                            {activeTasks.length === 0
                              ? activeAlerts.length > 0
                                ? `You have ${activeAlerts.length} alert or upcoming item(s) in Alerts & Upcoming.`
                                : 'Scan another portal tab or click Rescan Page to check for new work.'
                              : 'Try clearing the search box or switching back to All Courses.'}
                          </p>
                        </div>
                      ) : (
                        <div className="ap-groups">
                          {taskGroups.map((group) => (
                            <div key={group.key} className="ap-group">
                              <div className="ap-group-head">
                                <div className="ap-group-title">
                                  {group.tone && (
                                    <span className={`ap-group-dot ap-group-dot--${group.tone}`} />
                                  )}
                                  <h3>{group.label}</h3>
                                  <span className="ap-group-count">{group.items.length}</span>
                                </div>
                                {!isMissionRunning && group.items.length > 1 && (
                                  <button
                                    type="button"
                                    className="af-link-btn ap-link-muted"
                                    onClick={() =>
                                      void handleRemoveMissionItems(
                                        group.items.map((i) => i.id),
                                        `Removed "${group.label}" (${group.items.length} items)`
                                      )
                                    }
                                  >
                                    Remove group
                                  </button>
                                )}
                              </div>
                              <div className="ap-group-list">
                                {group.items.map(renderTaskRow)}
                              </div>
                            </div>
                          ))}
                        </div>
                      )
                    )}

                    {/* VIEW 2: ALERTS & UPCOMING */}
                    {autopilotView === 'alerts' && (
                      visibleAlerts.length === 0 ? (
                        <div className="empty-state">
                          <strong>No alerts or upcoming reminders</strong>
                          <p>
                            Professor emails, meeting requests, room changes, and future deadlines
                            will appear here automatically.
                          </p>
                        </div>
                      ) : (
                        <div className="ap-groups">
                          {alertGroups.map((group) => (
                            <div key={group.key} className="ap-group">
                              <div className="ap-group-head">
                                <div className="ap-group-title">
                                  <h3>{group.label}</h3>
                                  <span className="ap-group-count">{group.items.length}</span>
                                </div>
                              </div>
                              <div className="ap-group-list">
                                {group.items.map((item) => (
                                  <div
                                    key={item.id}
                                    className={`ap-alert-card ap-row--${item.importance}`}
                                  >
                                    <div className="ap-alert-top">
                                      <div className="ap-alert-head">
                                        <div className="ap-row-title-line">
                                          <strong className="ap-row-title">{item.title}</strong>
                                          {item.dueLabel && (
                                            <span
                                              className={`ap-due ap-due--${
                                                item.importance === 'critical'
                                                  ? 'critical'
                                                  : item.importance === 'high'
                                                    ? 'high'
                                                    : 'muted'
                                              }`}
                                            >
                                              {item.dueLabel}
                                            </span>
                                          )}
                                        </div>
                                        <div className="ap-row-meta">
                                          <span>
                                            {[item.course, item.itemType, item.importanceReason]
                                              .filter(Boolean)
                                              .join(' · ')}
                                          </span>
                                        </div>
                                      </div>
                                      <div className="ap-row-actions">
                                        <button
                                          type="button"
                                          className="ap-icon-btn ap-icon-btn--ok"
                                          title="Mark as handled"
                                          onClick={() =>
                                            void api
                                              .updateMissionItem(item.id, { status: 'completed' })
                                              .then(setMission)
                                          }
                                        >
                                          ✓
                                        </button>
                                        {item.url && (
                                          <button
                                            type="button"
                                            className="ap-icon-btn"
                                            title="Open in browser"
                                            onClick={() => void api.openPortalUrl(item.url)}
                                          >
                                            ↗
                                          </button>
                                        )}
                                        <button
                                          type="button"
                                          className="ap-icon-btn ap-icon-btn--danger"
                                          title="Remove alert"
                                          onClick={() =>
                                            void handleRemoveMissionItems(
                                              [item.id],
                                              `Removed "${item.title}"`
                                            )
                                          }
                                        >
                                          ×
                                        </button>
                                      </div>
                                    </div>

                                    {item.summary && (
                                      <p className="briefing-summary">{item.summary}</p>
                                    )}

                                    {item.suggestedAction && (
                                      <div className="briefing-action-box">
                                        {item.suggestedAction.kind === 'email' && (
                                          <>
                                            <div className="briefing-action-head">
                                              <span>
                                                Drafted Email
                                                {item.suggestedAction.recipient
                                                  ? ` to ${item.suggestedAction.recipient}`
                                                  : ''}
                                              </span>
                                              <div className="af-inline-compact">
                                                <button
                                                  className="af-btn af-btn--ghost af-btn--xs"
                                                  onClick={() =>
                                                    handleCopyDraftEmail(
                                                      item.id,
                                                      item.suggestedAction?.subject,
                                                      item.suggestedAction?.body
                                                    )
                                                  }
                                                >
                                                  {copiedEmailId === item.id
                                                    ? 'Copied!'
                                                    : 'Copy Draft'}
                                                </button>
                                                <a
                                                  className="af-btn af-btn--primary af-btn--xs"
                                                  href={`mailto:${encodeURIComponent(
                                                    item.suggestedAction.recipient || ''
                                                  )}?subject=${encodeURIComponent(
                                                    item.suggestedAction.subject || item.title
                                                  )}&body=${encodeURIComponent(
                                                    item.suggestedAction.body || ''
                                                  )}`}
                                                >
                                                  Open in Mail
                                                </a>
                                              </div>
                                            </div>
                                            {item.suggestedAction.subject && (
                                              <div className="draft-subject">
                                                Subject: {item.suggestedAction.subject}
                                              </div>
                                            )}
                                            {item.suggestedAction.body && (
                                              <p className="draft-body">
                                                {item.suggestedAction.body}
                                              </p>
                                            )}
                                          </>
                                        )}

                                        {item.suggestedAction.kind === 'calendar' && (
                                          <div className="briefing-action-head">
                                            <div>
                                              <strong>
                                                {item.suggestedAction.eventTitle || item.title}
                                              </strong>
                                              <small
                                                className="af-muted"
                                                style={{ display: 'block' }}
                                              >
                                                {[
                                                  item.suggestedAction.eventDate,
                                                  item.suggestedAction.eventTime,
                                                  item.suggestedAction.eventLocation
                                                ]
                                                  .filter(Boolean)
                                                  .join(' · ')}
                                              </small>
                                            </div>
                                            <button
                                              className="af-btn af-btn--primary af-btn--xs"
                                              onClick={() => void handleExportCalendar(item.id)}
                                            >
                                              {calendarFeedback[item.id] || 'Add to Calendar'}
                                            </button>
                                          </div>
                                        )}

                                        {item.suggestedAction.kind === 'manual' && (
                                          <div className="briefing-action-head">
                                            <span>{item.suggestedAction.label}</span>
                                          </div>
                                        )}
                                      </div>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </div>
                          ))}
                        </div>
                      )
                    )}

                    {/* VIEW 3: DONE / DISMISSED */}
                    {autopilotView === 'done' && (
                      visibleDone.length === 0 ? (
                        <div className="empty-state">
                          <strong>Nothing completed yet</strong>
                          <p>
                            Completed tasks or items you check off with ✓ will be tucked neatly
                            here.
                          </p>
                        </div>
                      ) : (
                        <div className="ap-group-list">
                          {visibleDone.map((item) => (
                            <div key={item.id} className="ap-row ap-row--done">
                              <div className="ap-row-main">
                                <span className="ap-done-check">✓</span>
                                <div className="ap-row-content">
                                  <div className="ap-row-title-line">
                                    <strong className="ap-row-title ap-row-title--done">
                                      {item.title}
                                    </strong>
                                    {item.dueLabel && (
                                      <span className="ap-due ap-due--muted">{item.dueLabel}</span>
                                    )}
                                  </div>
                                  <div className="ap-row-meta">
                                    <span>
                                      {[item.course, item.itemType, item.note]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </span>
                                  </div>
                                </div>
                                <div className="ap-row-actions">
                                  <button
                                    type="button"
                                    className="af-btn af-btn--ghost af-btn--xs"
                                    title="Move back to active list"
                                    onClick={() =>
                                      void api
                                        .updateMissionItem(item.id, { status: 'pending' })
                                        .then(setMission)
                                    }
                                  >
                                    Reopen
                                  </button>
                                  <button
                                    type="button"
                                    className="ap-icon-btn ap-icon-btn--danger"
                                    title="Remove permanently"
                                    onClick={() =>
                                      void handleRemoveMissionItems(
                                        [item.id],
                                        `Removed "${item.title}"`
                                      )
                                    }
                                  >
                                    ×
                                  </button>
                                </div>
                              </div>
                              {item.deliverable &&
                                item.deliverable.files.length > 0 &&
                                renderDeliverableBlock(
                                  `done-${item.id}`,
                                  item.title,
                                  item.deliverable,
                                  item.course
                                )}
                            </div>
                          ))}
                        </div>
                      )
                    )}
                  </section>
                    </>
                  )}
                </>
              )}
            </div>
          )
        })()}

        {/* TAB 2: STEALTH BOOKMARK CUSTOMIZATION ----------------------------- */}
        {tab === 'stealth' && (
          <StealthTab
            state={state}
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

        {/* TAB 3: MY WRITING VOICE (LOCAL STYLE RAG) ------------------------- */}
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

        {/* TAB 4: SETTINGS (GENERAL · KEYBINDS · APPEARANCE · HISTORY) ------- */}
        {tab === 'settings' && (
          <SettingsTab
            state={state}
            busy={busy}
            isMac={isMac}
            history={history}
            logs={logs}
            setLogs={setLogs}
            permissions={permissions}
            settingsTab={settingsTab}
            setSettingsTab={setSettingsTab}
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
          />
        )}
      </main>
    </div>
  )
}
