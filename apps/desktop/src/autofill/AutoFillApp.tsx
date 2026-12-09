import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  AUTOFILL_DEFAULT_STEALTH_LABEL,
  type AppOperatingMode,
  type AutoFillAccent,
  type AutoFillAnswerStyle,
  type AutoFillLogEntry,
  type AutoFillOptionsPatch,
  type AutoFillOverlayPosition,
  type AutoFillPermissions,
  type AutoFillRunRecord,
  type AutoFillSpeed,
  type AutoFillState,
  type AutoFillStatus,
  type AutoFillTheme,
  type CourseWorkLocation,
  type DiscoveredClassCandidate,
  type KeybindActionId,
  type PortalCompletionMode,
  type PortalMissionItem,
  type PortalMissionPlan,
  type PortalPacingMode,
  type WritingVoiceRegister,
  type WritingVoiceStrength,
  type WritingVoiceTestResult
} from '@copilot/shared'
import { acceleratorFromEvent, acceleratorParts } from './hotkey'

type NavTab = 'workspace' | 'stealth' | 'voice' | 'settings'
type SettingsSubTab = 'general' | 'keybinds' | 'appearance' | 'history'
type SaveState = 'saved' | 'dirty' | 'saving' | 'error'

const PACING_META: Record<PortalPacingMode, { label: string; hint: string }> = {
  human: {
    label: 'Human-Paced',
    hint: 'Natural typing speed & reading pauses between questions'
  },
  balanced: {
    label: 'Balanced',
    hint: 'Smooth visual typing with brisk transitions'
  },
  express: {
    label: 'Express',
    hint: 'Maximum speed instant fill across every task'
  }
}

function parseDueTsClient(item: PortalMissionItem): number {
  if (item.dueAt) {
    const m = item.dueAt.trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[T ](\d{1,2}):(\d{2}))?/)
    if (m) {
      const dt = new Date(
        Number(m[1]),
        Number(m[2]) - 1,
        Number(m[3]),
        m[4] !== undefined ? Number(m[4]) : 23,
        m[5] !== undefined ? Number(m[5]) : 59,
        0
      )
      if (!Number.isNaN(dt.getTime())) return dt.getTime()
    }
  }
  const raw = (item.dueLabel || '').trim()
  if (!raw) return Number.POSITIVE_INFINITY
  const lower = raw.toLowerCase()
  const now = new Date()
  if (/\b(overdue|past due|missing)\b/.test(lower)) return Date.now() - 60_000
  if (/\b(today|tonight)\b/.test(lower)) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 0).getTime()
  }
  if (/\btomorrow\b/.test(lower)) {
    return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 23, 59, 0).getTime()
  }
  const stripped = raw
    .replace(/^(due|closes|deadline|by)\s*:?\s*/i, '')
    .replace(/\b(at)\b/gi, ' ')
    .replace(/\b(HST|PST|PDT|MST|MDT|CST|CDT|EST|EDT|UTC|GMT)\b/gi, '')
    .replace(/\([^)]*\)/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const parsed = Date.parse(stripped)
  if (!Number.isNaN(parsed)) return parsed
  const withYear = Date.parse(`${stripped} ${now.getFullYear()}`)
  if (!Number.isNaN(withYear)) return withYear
  return Number.POSITIVE_INFINITY
}

function sortByDueDateAsc(items: PortalMissionItem[]): PortalMissionItem[] {
  return [...items].sort((a, b) => {
    const ta = parseDueTsClient(a)
    const tb = parseDueTsClient(b)
    if (ta !== tb) return ta - tb
    return a.title.localeCompare(b.title)
  })
}

interface VoicePromptSpec {
  id: string
  register: WritingVoiceRegister
  badge: string
  title: string
  prompt: string
}

const VOICE_PROMPTS: VoicePromptSpec[] = [
  {
    id: 'vp_casual',
    register: 'casual',
    badge: 'Casual',
    title: 'Quick personal reaction',
    prompt:
      "What's a movie, show, or book you enjoyed (or didn't enjoy) recently, and why? Write 2–3 natural sentences."
  },
  {
    id: 'vp_discussion',
    register: 'discussion',
    badge: 'Discussion',
    title: 'Class discussion reply',
    prompt:
      'A classmate says social media does more harm than good for students. Write a 3–4 sentence reply sharing your honest take.'
  },
  {
    id: 'vp_academic',
    register: 'academic',
    badge: 'Academic',
    title: 'Explain a class concept',
    prompt:
      'Pick any idea you learned in a class recently and explain it in 3–4 sentences in your own words.'
  },
  {
    id: 'vp_analytical',
    register: 'analytical',
    badge: 'Analytical',
    title: 'Story or character analysis',
    prompt:
      'Think of a character from a book or movie who made a risky choice. In 3–4 sentences, explain what motivated them and what it showed about them.'
  },
  {
    id: 'vp_formal',
    register: 'formal',
    badge: 'Formal',
    title: 'Short formal paragraph',
    prompt:
      'Write 3–4 sentences arguing whether in-person or online classes help students learn better, using a slightly more formal essay tone.'
  },
  {
    id: 'vp_reflection',
    register: 'discussion',
    badge: 'Reflection',
    title: 'Everyday opinion',
    prompt:
      'Should colleges require attendance in lecture classes, or leave it up to students? Share your reasoning in 2–4 sentences.'
  }
]

const VOICE_TEST_PRESETS = [
  "In 3–4 sentences, explain what the green light symbolizes in The Great Gatsby.",
  'Write a 3-sentence discussion reply agreeing partly with a classmate who thinks AI will replace entry-level jobs.',
  'Briefly explain how ambition affects Macbeth’s choices in Shakespeare’s Macbeth.'
]

const STATUS_LABELS: Record<AutoFillStatus, string> = {
  idle: 'Ready',
  listening: 'Ready',
  capturing: 'Reading page',
  thinking: 'Working',
  typing: 'Answering',
  scrolling: 'Scrolling',
  error: 'Needs attention'
}

const CONTEXT_PLACEHOLDER = `Add optional course notes or preferences — or leave blank and let the app follow each question automatically.

Examples:
• Round numeric answers to 2 decimal places
• Use U.S. GAAP conventions for accounting entries
• Keep written answers concise (2–3 clear sentences)`

const SUBJECT_PRESETS: Array<{ name: string; instructions: string }> = [
  { name: 'General', instructions: '' },
  {
    name: 'Accounting & Finance',
    instructions:
      'Accounting & Finance preferences:\n- Follow U.S. GAAP standards (ASC 740, ASC 835, ASC 842) unless IFRS is specified.\n- Enter cash outflows as negative numbers when the worksheet requests signed amounts.\n- Round dollar amounts to the nearest whole dollar unless cents are requested.'
  },
  {
    name: 'Math & Engineering',
    instructions:
      'STEM preferences:\n- Enter clean simplified numeric values or expressions without extra units unless requested.\n- Follow any rounding instructions strictly.\n- Use clear plain-text notation.'
  },
  {
    name: 'Statistics',
    instructions:
      'Statistics preferences:\n- Enter significance levels and probabilities as decimals (e.g., 0.05).\n- Round test statistics to 3 decimal places unless otherwise stated.\n- Use exact integers for degrees of freedom and counts.'
  },
  {
    name: 'Essays & Writing',
    instructions:
      'Writing preferences:\n- Write clear, natural, direct answers in 2–4 concise sentences.\n- Address every part of the prompt without filler.'
  }
]

const ACCENT_OPTIONS: Array<{ id: AutoFillAccent; label: string; swatch: string }> = [
  { id: 'blue', label: 'Ocean Blue', swatch: '#5b8cff' },
  { id: 'emerald', label: 'Emerald', swatch: '#22c58b' },
  { id: 'violet', label: 'Violet', swatch: '#9b7bff' },
  { id: 'rose', label: 'Rose', swatch: '#f4637d' },
  { id: 'amber', label: 'Amber', swatch: '#f09c24' }
]

interface KeybindMeta {
  id: KeybindActionId
  group: 'assignment' | 'stealth'
  label: string
  description: string
}

const KEYBIND_ROWS: KeybindMeta[] = [
  {
    id: 'fillPage',
    group: 'assignment',
    label: 'Start or Stop Auto-Fill',
    description: 'Begin completing the current assignment or stop mid-run'
  },
  {
    id: 'openDashboard',
    group: 'assignment',
    label: 'Show or Hide App Window',
    description: 'Bring up this main workspace from anywhere'
  },
  {
    id: 'toggleOverlay',
    group: 'assignment',
    label: 'Toggle Floating Progress Bar',
    description: 'Show or hide the compact live progress bar on screen'
  },
  {
    id: 'stealthCapture',
    group: 'stealth',
    label: 'Quick Answer in Bookmark',
    description: 'Read your screen and stream a concise answer into the bookmark'
  },
  {
    id: 'stealthToggleDecoy',
    group: 'stealth',
    label: 'Hide or Show Bookmark Answer',
    description: 'Flip back to your disguise label at any moment'
  },
  {
    id: 'stealthCopy',
    group: 'stealth',
    label: 'Copy Latest Answer',
    description: 'Copy the most recent Stealth answer to your clipboard'
  },
  {
    id: 'stealthCycleTheme',
    group: 'stealth',
    label: 'Match Browser Bar Color',
    description: 'Cycle through Dark, Warm, Light, and Transparent bookmark styles'
  },
  {
    id: 'stealthToggleLock',
    group: 'stealth',
    label: 'Lock Bookmark Position',
    description: 'Prevent accidental dragging once placed on your bookmarks bar'
  },
  {
    id: 'quitApp',
    group: 'stealth',
    label: 'Quit Application',
    description: 'Completely exit the software'
  }
]

const STEALTH_LABEL_PRESETS = [
  'ESPN - Live Scores',
  'Google Docs',
  'Canvas Dashboard',
  'Wikipedia',
  'Yahoo Finance'
]

const PROFILE_AUTOSAVE_MS = 650

function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  })
}

function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'AS'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

function processPngFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const isPng = file.type === 'image/png' || file.name.toLowerCase().endsWith('.png')
    if (!isPng) {
      reject(new Error('Please choose a .png image file.'))
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      reject(new Error('Image must be under 5 MB.'))
      return
    }
    const reader = new FileReader()
    reader.onerror = () => reject(new Error('Could not read that file.'))
    reader.onload = () => {
      const img = new Image()
      img.onerror = () => reject(new Error('That PNG file appears invalid or corrupted.'))
      img.onload = () => {
        const size = 64
        const canvas = document.createElement('canvas')
        canvas.width = size
        canvas.height = size
        const ctx = canvas.getContext('2d')
        if (!ctx) {
          reject(new Error('Could not process image.'))
          return
        }
        ctx.clearRect(0, 0, size, size)
        const minDim = Math.min(img.width, img.height)
        const sx = (img.width - minDim) / 2
        const sy = (img.height - minDim) / 2
        ctx.drawImage(img, sx, sy, minDim, minDim, 0, 0, size, size)
        resolve(canvas.toDataURL('image/png'))
      }
      img.src = String(reader.result || '')
    }
    reader.readAsDataURL(file)
  })
}

/* ---------------------------------------------------------------------------
 * Crisp 16px stroke SVG icons
 * ------------------------------------------------------------------------- */
function NavIcon({ name }: { name: NavTab }): React.JSX.Element {
  const common = {
    width: 16,
    height: 16,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.9,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const
  }
  switch (name) {
    case 'workspace':
      return (
        <svg {...common}>
          <path d="M9 11l3 3L22 4" />
          <path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11" />
        </svg>
      )
    case 'stealth':
      return (
        <svg {...common}>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      )
    case 'voice':
      return (
        <svg {...common}>
          <path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z" />
          <path d="m15 5 4 4" />
        </svg>
      )
    case 'settings':
      return (
        <svg {...common}>
          <circle cx="12" cy="12" r="3" />
          <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
        </svg>
      )
  }
}

function DefaultBookmarkSvg({ className }: { className?: string }): React.JSX.Element {
  return (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      <rect x="0.5" y="0.5" width="15" height="15" rx="3.2" fill="#CC0000" />
      <path
        d="M4.2 4.3h7.9l-.45 2.0H6.3l-.22 1.0h5.0l-.42 1.85H5.66l-.24 1.15h5.55l-.45 2.0H2.8L4.2 4.3Z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

function ToggleSwitch({
  checked,
  disabled,
  onChange
}: {
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className={`ui-switch ${checked ? 'is-on' : ''}`}
      onClick={() => onChange(!checked)}
    >
      <span className="ui-switch-thumb" />
    </button>
  )
}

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

  const logRef = useRef<HTMLDivElement | null>(null)
  const stickToBottom = useRef(true)

  const applyState = useCallback((next: AutoFillState) => {
    setState(next)
    setStatus(next.status)
    setRunning(next.running)
    setPermissions(next.permissions)
    setHistory(next.history)
    setMission(next.mission)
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
    }
  }, [])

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
    return <div className="af-fallback">Loading AutoFill Studio…</div>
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
            <strong>AutoFill Studio</strong>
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
              item.summary.toLowerCase().includes(searchQ)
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

          const renderTaskRow = (item: PortalMissionItem): React.JSX.Element => {
            const expanded = Boolean(expandedMissionIds[item.id])
            const canAutomate = Boolean(item.url)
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
                      <span>{metaParts.join(' · ') || item.course}</span>
                      {!canAutomate && <span className="ap-meta-chip">Manual</span>}
                      {hasDetails && (
                        <span className="ap-expand-hint">
                          {expanded ? 'Hide details' : 'Details'}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="ap-row-actions">
                    {canAutomate && (
                      <select
                        className="af-select ap-mode-select"
                        value={item.completionMode}
                        disabled={isMissionRunning}
                        aria-label={`Completion mode for ${item.title}`}
                        onChange={(e) =>
                          void api
                            .updateMissionItem(item.id, {
                              completionMode: e.target.value as PortalCompletionMode
                            })
                            .then(setMission)
                        }
                      >
                        <option value="fill-and-review">Review First</option>
                        <option value="submit-steps">Step-by-Step</option>
                        <option value="fill-and-submit">Auto-Submit</option>
                      </select>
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
                      onClick={() => void api.removeMissionItems([item.id]).then(setMission)}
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
                        ? `Working (${item.filledCount}/${item.totalFields || '?'})…`
                        : item.status === 'ready-review'
                          ? `Ready to Review (${item.filledCount} filled)`
                          : item.status === 'flagged'
                            ? 'Flagged — Manual Review'
                            : item.status}
                    </span>
                    {item.note && <span className="af-muted">{item.note}</span>}
                  </div>
                )}
              </div>
            )
          }

          const hasCourseMap = state.courseMap.length > 0
          const silentCourses = mission?.silentCourses ?? []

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

              {noKey && (
                <div className="setup-banner">
                  <div>
                    <strong>Connect your API key to get started</strong>
                    <span>Add your key under Settings so solving &amp; class mapping work.</span>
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

              {(portalErr || actionError) && <p className="af-error">{portalErr || actionError}</p>}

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
                          where Autopilot checks.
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
                                <strong>{c.name}</strong>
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
                          <button
                            className="af-btn af-btn--ghost af-btn--xs"
                            onClick={() =>
                              void api.openPortalUrl(
                                'http://localhost:5173/mock-university-portal.html'
                              )
                            }
                          >
                            Demo Portal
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
                        <div className="ap-workspace-head">
                          <div className="ap-workspace-title">
                            <div className="ap-title-row">
                              <h2>Current Workload</h2>
                              {urgentCount > 0 && (
                                <span className="af-tag af-tag--err">{urgentCount} urgent</span>
                              )}
                              <span className="af-muted" style={{ fontSize: 12 }}>
                                {activeTasks.length} assignment{activeTasks.length === 1 ? '' : 's'}{' '}
                                · {activeAlerts.length} alert{activeAlerts.length === 1 ? '' : 's'}
                              </span>
                            </div>
                          </div>
                          <button
                            className="af-btn af-btn--ghost af-btn--xs"
                            disabled={isMissionRunning}
                            onClick={() => void api.clearMission()}
                          >
                            Clear
                          </button>
                        </div>

                    {/* Unified View Switcher + Compact Speed + Run Action Bar */}
                    <div className="ap-toolbar">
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
                          <button
                            className="af-btn af-btn--primary af-btn--sm"
                            disabled={selectedRunnable.length === 0 || running}
                            onClick={() => void api.runMission()}
                          >
                            Run Selected ({selectedRunnable.length})
                          </button>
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
                                  void api
                                    .removeMissionItems(unselectedTasks.map((i) => i.id))
                                    .then(setMission)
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
                              void api
                                .removeMissionItems(doneItems.map((i) => i.id))
                                .then(setMission)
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
                                      void api
                                        .removeMissionItems(group.items.map((i) => i.id))
                                        .then(setMission)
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
                                            void api.removeMissionItems([item.id]).then(setMission)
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
                                      void api.removeMissionItems([item.id]).then(setMission)
                                    }
                                  >
                                    ×
                                  </button>
                                </div>
                              </div>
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
          <div className="dash-page">
            <header className="dash-page-head">
              <div>
                <h1>Stealth Bookmark</h1>
                <p>
                  Match your exact browser bookmarks bar with any custom PNG icon and title —
                  changes appear live immediately.
                </p>
              </div>
              <button
                className="af-btn af-btn--secondary"
                onClick={() =>
                  void patchOptions({
                    operatingMode:
                      state.operatingMode === 'assignment' ? 'both' : state.operatingMode
                  })
                }
                disabled={state.operatingMode !== 'assignment'}
              >
                {state.operatingMode === 'assignment' ? 'Show Bookmark Now' : 'Bookmark Visible'}
              </button>
            </header>

            <section className="af-card">
              <div className="af-card-head">
                <h2>Live Preview</h2>
                <span className="af-tag">Matches Chrome bookmarks bar</span>
              </div>

              <div className="bm-preview-grid">
                {(
                  [
                    { id: 'dark', name: 'Dark Chrome', bg: '#3c3c3c', color: '#d8d8d8' },
                    { id: 'warm', name: 'Warm Chrome', bg: '#513431', color: '#e6dbd9' },
                    { id: 'light', name: 'Light Chrome', bg: '#f1f3f4', color: '#3c4043' }
                  ] as const
                ).map((bar) => (
                  <div key={bar.id} className="bm-preview-item">
                    <span className="bm-preview-cap">{bar.name}</span>
                    <div
                      className="bm-preview-bar"
                      style={{ background: bar.bg, color: bar.color }}
                    >
                      <span className="bm-preview-pill">
                        {state.stealthBookmarkIcon ? (
                          <img className="bm-preview-img" src={state.stealthBookmarkIcon} alt="" />
                        ) : (
                          <DefaultBookmarkSvg className="bm-preview-svg" />
                        )}
                        <span className="bm-preview-text">
                          {stealthLabelDraft || state.stealthBookmarkLabel}
                        </span>
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            </section>

            <section className="af-card">
              <div className="af-card-head">
                <h2>Bookmark Title</h2>
              </div>

              <div className="af-row">
                <div className="af-row-label">
                  <span>Label text</span>
                  <small>Shown next to your icon while resting on the bookmarks bar</small>
                </div>
                <div className="af-inline-compact">
                  <input
                    className="af-input af-input--narrow"
                    value={stealthLabelDraft}
                    maxLength={36}
                    placeholder={AUTOFILL_DEFAULT_STEALTH_LABEL}
                    onChange={(e) => setStealthLabelDraft(e.target.value)}
                    onBlur={() => void saveStealthLabel()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') void saveStealthLabel()
                    }}
                  />
                  <button className="af-btn af-btn--primary" onClick={() => void saveStealthLabel()}>
                    Save
                  </button>
                </div>
              </div>

              <div className="preset-row">
                {STEALTH_LABEL_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    className={`preset-pill ${state.stealthBookmarkLabel === preset ? 'is-active' : ''}`}
                    onClick={() => void saveStealthLabel(preset)}
                  >
                    {preset}
                  </button>
                ))}
              </div>
            </section>

            <section className="af-card">
              <div className="af-card-head">
                <h2>Bookmark Icon</h2>
                {state.stealthBookmarkIcon && (
                  <button
                    className="af-btn af-btn--ghost af-btn--xs"
                    onClick={() => {
                      setStealthIconError('')
                      void patchOptions({ stealthBookmarkIcon: null })
                    }}
                  >
                    Use Default Icon
                  </button>
                )}
              </div>

              <div
                className={`png-dropzone ${dragOverPng ? 'is-drag' : ''}`}
                onDragOver={(e) => {
                  e.preventDefault()
                  setDragOverPng(true)
                }}
                onDragLeave={() => setDragOverPng(false)}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragOverPng(false)
                  void handlePngUpload(e.dataTransfer.files?.[0])
                }}
              >
                <input
                  ref={pngInputRef}
                  type="file"
                  accept="image/png,.png"
                  style={{ display: 'none' }}
                  onChange={(e) => {
                    void handlePngUpload(e.target.files?.[0])
                    e.target.value = ''
                  }}
                />
                <div className="png-thumb">
                  {state.stealthBookmarkIcon ? (
                    <img src={state.stealthBookmarkIcon} alt="Custom bookmark icon" />
                  ) : (
                    <DefaultBookmarkSvg />
                  )}
                </div>
                <div className="png-drop-copy">
                  <strong>
                    {state.stealthBookmarkIcon ? 'Custom PNG active' : 'Upload a PNG icon'}
                  </strong>
                  <span>
                    Drop any <code>.png</code> logo or photo here — automatically fitted cleanly to
                    Chrome&apos;s bookmark icon slot with transparency preserved.
                  </span>
                </div>
                <button
                  type="button"
                  className="af-btn af-btn--primary"
                  onClick={() => pngInputRef.current?.click()}
                >
                  Choose PNG
                </button>
              </div>
              {stealthIconError && <p className="af-error">{stealthIconError}</p>}
            </section>
          </div>
        )}

        {/* TAB 3B: MY WRITING VOICE (LOCAL STYLE RAG) ------------------------ */}
        {tab === 'voice' && (
          <div className="dash-page">
            <header className="dash-page-head">
              <div>
                <h1>My Writing Voice</h1>
                <p>
                  Share a few short examples of how you actually write so English responses,
                  discussion posts, and essays naturally match your tone and rhythm.
                </p>
              </div>
              <div className="seg-control">
                {(
                  [
                    ['off', 'Off'],
                    ['subtle', 'Subtle'],
                    ['match', 'Match My Voice']
                  ] as Array<[WritingVoiceStrength, string]>
                ).map(([lvl, lbl]) => (
                  <button
                    key={lvl}
                    className={`seg-btn ${state.writingVoice.strength === lvl ? 'is-active' : ''}`}
                    onClick={() =>
                      void api.updateVoiceSettings({ strength: lvl }).then(applyState)
                    }
                  >
                    {lbl}
                  </button>
                ))}
              </div>
            </header>

            {/* Voice Fingerprint Summary */}
            <section className="af-card">
              <div className="af-card-head">
                <h2>Your Voice Fingerprint</h2>
                <button
                  className="af-btn af-btn--primary af-btn--xs"
                  disabled={voiceAnalyzing || state.writingVoice.samples.length === 0 || noKey}
                  onClick={() => void handleAnalyzeVoice()}
                >
                  {voiceAnalyzing
                    ? 'Analyzing…'
                    : state.writingVoice.aiSummary
                      ? 'Refresh Blueprint'
                      : 'Build Voice Blueprint'}
                </button>
              </div>

              <div className="voice-metrics-grid">
                <div className="voice-metric">
                  <span>Saved samples</span>
                  <strong>{state.writingVoice.samples.length}</strong>
                  <small>{state.writingVoice.metrics.totalWords} words total</small>
                </div>
                <div className="voice-metric">
                  <span>Natural tone</span>
                  <strong className="voice-metric--sm">
                    {state.writingVoice.metrics.readingTone}
                  </strong>
                  <small>Auto-detected from samples</small>
                </div>
                <div className="voice-metric">
                  <span>Sentence rhythm</span>
                  <strong>
                    {state.writingVoice.metrics.avgSentenceLength > 0
                      ? `${state.writingVoice.metrics.avgSentenceLength}w`
                      : '—'}
                  </strong>
                  <small>
                    {state.writingVoice.metrics.sentenceLengthVariance > 0
                      ? `±${state.writingVoice.metrics.sentenceLengthVariance}w variation`
                      : 'Add samples to measure'}
                  </small>
                </div>
                <div className="voice-metric">
                  <span>Contractions</span>
                  <strong className="voice-metric--sm">
                    {state.writingVoice.samples.length === 0
                      ? '—'
                      : state.writingVoice.metrics.contractionRate >= 1
                        ? 'Natural'
                        : 'Minimal'}
                  </strong>
                  <small>
                    {state.writingVoice.metrics.usesEmDashes ? 'Uses dashes' : 'Clean punctuation'}
                  </small>
                </div>
              </div>

              {state.writingVoice.aiSummary ? (
                <div className="voice-blueprint-box">
                  <span className="voice-blueprint-label">Voice Blueprint</span>
                  <p>{state.writingVoice.aiSummary}</p>
                </div>
              ) : (
                <p className="af-hint">
                  Answer 3–6 quick prompts below (or paste a paragraph from a past essay), then
                  click <strong>Build Voice Blueprint</strong> to capture your tone and writing
                  habits.
                </p>
              )}
              {voiceAnalyzeErr && <p className="af-error">{voiceAnalyzeErr}</p>}

              <div className="voice-avoid-wrap">
                <div className="af-row-label">
                  <span>Words &amp; clichés to avoid</span>
                  <small>Automatically skipped unless the question asks for them</small>
                </div>
                <div className="avoid-chips">
                  {state.writingVoice.avoidWords.map((w) => (
                    <span key={w} className="avoid-chip">
                      {w}
                      <button
                        type="button"
                        aria-label={`Remove ${w}`}
                        onClick={() =>
                          void api
                            .updateVoiceSettings({
                              avoidWords: state.writingVoice.avoidWords.filter((x) => x !== w)
                            })
                            .then(applyState)
                        }
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <form
                    className="avoid-add-form"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void handleAddAvoidWord()
                    }}
                  >
                    <input
                      className="avoid-input"
                      placeholder="+ add word"
                      value={avoidWordDraft}
                      onChange={(e) => setAvoidWordDraft(e.target.value)}
                    />
                  </form>
                </div>
              </div>

              <div className="af-row">
                <div className="af-row-label">
                  <span>Personal voice notes</span>
                  <small>Optional habits (e.g. &ldquo;keep intros short, never use exclamation marks&rdquo;)</small>
                </div>
                <input
                  className="af-input af-input--narrow"
                  placeholder="Optional writing preferences…"
                  value={voiceNotesDraft}
                  onChange={(e) => setVoiceNotesDraft(e.target.value)}
                  onBlur={() =>
                    void api
                      .updateVoiceSettings({ customNotes: voiceNotesDraft })
                      .then(applyState)
                  }
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                  }}
                />
              </div>
            </section>

            {/* Guided 6-Prompt Voice Calibration */}
            <section className="af-card">
              <div className="af-card-head">
                <h2>Quick Voice Prompts</h2>
                <span className="af-tag">
                  {
                    VOICE_PROMPTS.filter((p) =>
                      state.writingVoice.samples.some((s) => s.promptId === p.id)
                    ).length
                  }{' '}
                  of {VOICE_PROMPTS.length} answered
                </span>
              </div>

              <div className="voice-prompt-list">
                {VOICE_PROMPTS.map((spec) => {
                  const saved = state.writingVoice.samples.find((s) => s.promptId === spec.id)
                  const isOpen = openPromptId === spec.id
                  const draft = voiceDrafts[spec.id] ?? saved?.response ?? ''
                  const dirty = draft.trim() !== (saved?.response ?? '').trim()
                  return (
                    <div
                      key={spec.id}
                      className={`voice-prompt-card ${isOpen ? 'is-open' : ''} ${
                        saved ? 'is-done' : ''
                      }`}
                    >
                      <button
                        type="button"
                        className="voice-prompt-head"
                        onClick={() => setOpenPromptId(isOpen ? null : spec.id)}
                      >
                        <div className="voice-prompt-left">
                          <span className={`voice-check ${saved ? 'is-done' : ''}`}>
                            {saved ? '✓' : ''}
                          </span>
                          <span className="af-tag">{spec.badge}</span>
                          <strong>{spec.title}</strong>
                        </div>
                        <span className="voice-prompt-meta">
                          {saved ? `${saved.wordCount} words` : 'Write 2–4 sentences'}{' '}
                          {isOpen ? '▾' : '▸'}
                        </span>
                      </button>

                      {isOpen && (
                        <div className="voice-prompt-body">
                          <p className="voice-prompt-q">{spec.prompt}</p>
                          <textarea
                            className="af-textarea af-textarea--sm"
                            placeholder="Write naturally just like you normally would…"
                            value={draft}
                            onChange={(e) =>
                              setVoiceDrafts((prev) => ({ ...prev, [spec.id]: e.target.value }))
                            }
                          />
                          <div className="voice-prompt-foot">
                            <span className="af-muted">
                              {draft.trim() ? `${draft.trim().split(/\s+/).length} words` : 'Empty'}
                            </span>
                            <div className="af-inline-compact">
                              {saved && (
                                <button
                                  type="button"
                                  className="af-btn af-btn--ghost af-btn--xs"
                                  onClick={() => {
                                    setVoiceDrafts((prev) => ({ ...prev, [spec.id]: '' }))
                                    void api.deleteVoiceSample(saved.id).then(applyState)
                                  }}
                                >
                                  Clear
                                </button>
                              )}
                              <button
                                type="button"
                                className="af-btn af-btn--primary af-btn--xs"
                                disabled={!dirty}
                                onClick={() => void handleSaveGuidedPrompt(spec)}
                              >
                                {saved ? 'Update Sample' : 'Save Sample'}
                              </button>
                            </div>
                          </div>
                        </div>
                      )}
                    </div>
                  )
                })}
              </div>
            </section>

            {/* Paste Past Essays / Discussion Posts */}
            <section className="af-card">
              <div className="af-card-head">
                <h2>Paste Past Writing</h2>
                <span className="af-tag af-tag--ok">Highest accuracy</span>
              </div>
              <p className="af-hint">
                Paste a real paragraph from a past English paper, discussion reply, or short
                response. Only your writing style is learned — facts are never copied.
              </p>

              <div className="af-inline">
                <input
                  className="af-input"
                  placeholder="Optional title (e.g. English 201 Gatsby paragraph)"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                />
                <select
                  className="af-select"
                  value={pasteRegister}
                  onChange={(e) => setPasteRegister(e.target.value as WritingVoiceRegister)}
                >
                  <option value="analytical">Analytical / Essay</option>
                  <option value="academic">Academic Short Answer</option>
                  <option value="discussion">Class Discussion</option>
                  <option value="formal">Formal / Memo</option>
                  <option value="casual">Casual</option>
                </select>
              </div>
              <textarea
                className="af-textarea af-textarea--sm"
                placeholder="Paste 1–2 paragraphs you actually wrote…"
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
              />
              <div className="voice-prompt-foot">
                <span className="af-muted">Stored privately on your device only</span>
                <button
                  type="button"
                  className="af-btn af-btn--primary"
                  disabled={!pasteText.trim()}
                  onClick={() => void handleAddPastedSample()}
                >
                  Add to My Voice
                </button>
              </div>

              {state.writingVoice.samples.filter((s) => !s.promptId).length > 0 && (
                <div className="pasted-list">
                  {state.writingVoice.samples
                    .filter((s) => !s.promptId)
                    .map((s) => (
                      <div key={s.id} className="pasted-item">
                        <div className="pasted-item-head">
                          <div className="voice-prompt-left">
                            <span className="af-tag cap">{s.register}</span>
                            <strong>{s.promptText}</strong>
                            <span className="af-muted">· {s.wordCount} words</span>
                          </div>
                          <button
                            type="button"
                            className="af-btn af-btn--ghost af-btn--xs"
                            onClick={() => void api.deleteVoiceSample(s.id).then(applyState)}
                          >
                            Remove
                          </button>
                        </div>
                        <p className="pasted-excerpt">{s.response}</p>
                      </div>
                    ))}
                </div>
              )}
            </section>

            {/* Live "Test My Voice" Sandbox */}
            <section className="af-card">
              <div className="af-card-head">
                <h2>Test My Voice</h2>
                <span className="af-tag">Live preview</span>
              </div>
              <div className="preset-row">
                {VOICE_TEST_PRESETS.map((p, i) => (
                  <button
                    key={i}
                    type="button"
                    className={`preset-pill ${voiceTestPrompt === p ? 'is-active' : ''}`}
                    onClick={() => setVoiceTestPrompt(p)}
                  >
                    Sample Prompt {i + 1}
                  </button>
                ))}
              </div>
              <textarea
                className="af-textarea af-textarea--xs"
                value={voiceTestPrompt}
                onChange={(e) => setVoiceTestPrompt(e.target.value)}
                placeholder="Type any English or short-answer question to preview how it sounds in your voice…"
              />
              <div className="voice-prompt-foot">
                <span className="af-muted">
                  Uses your matching voice samples + cadence blueprint automatically
                </span>
                <button
                  type="button"
                  className="af-btn af-btn--primary"
                  disabled={
                    voiceTesting ||
                    !voiceTestPrompt.trim() ||
                    state.writingVoice.samples.length === 0 ||
                    noKey
                  }
                  onClick={() => void handleTestVoice()}
                >
                  {voiceTesting ? 'Writing preview…' : 'Preview in My Voice'}
                </button>
              </div>

              {voiceTestResult && (
                <div className="voice-test-out">
                  {voiceTestResult.ok && voiceTestResult.answer ? (
                    <>
                      <div className="voice-test-meta">
                        <span className="af-tag af-tag--ok cap">
                          Register: {voiceTestResult.detectedRegister}
                        </span>
                        {voiceTestResult.usedSampleLabels &&
                          voiceTestResult.usedSampleLabels.length > 0 && (
                            <span className="af-muted">
                              Matched from: {voiceTestResult.usedSampleLabels.join(' · ')}
                            </span>
                          )}
                      </div>
                      <p className="voice-test-text">{voiceTestResult.answer}</p>
                    </>
                  ) : (
                    <p className="af-error">{voiceTestResult.error}</p>
                  )}
                </div>
              )}
            </section>

            {/* Subject Focus & Course Instructions (unified with My Voice) */}
            <section className="af-card">
              <div className="af-card-head">
                <h2>Subject Focus &amp; Course Instructions</h2>
                <span className={`af-save af-save--${profileSave}`}>
                  {profileSave === 'saved' && 'Saved'}
                  {profileSave === 'dirty' && 'Unsaved'}
                  {profileSave === 'saving' && 'Saving…'}
                  {profileSave === 'error' && 'Save failed'}
                </span>
              </div>

              <div className="preset-row">
                {SUBJECT_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    className={`preset-pill ${profile.trim() === preset.instructions.trim() ? 'is-active' : ''}`}
                    onClick={() => onProfileChange(preset.instructions)}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>

              <textarea
                className="af-textarea"
                value={profile}
                placeholder={CONTEXT_PLACEHOLDER}
                onChange={(e) => onProfileChange(e.target.value)}
                onBlur={() => profileSave === 'dirty' && void flushProfile()}
                spellCheck={false}
              />
            </section>
          </div>
        )}

        {/* TAB 4: SETTINGS (GENERAL · KEYBINDS · APPEARANCE · HISTORY) ------- */}
        {tab === 'settings' && (
          <div className="dash-page">
            <header className="dash-page-head">
              <div>
                <h1>Settings</h1>
                <p>Solver behavior, shortcuts, appearance, and recent assignment history.</p>
              </div>
              <div className="seg-control">
                {(
                  [
                    ['general', 'General'],
                    ['keybinds', 'Keybinds'],
                    ['appearance', 'Appearance'],
                    ['history', history.length > 0 ? `History (${history.length})` : 'History']
                  ] as Array<[SettingsSubTab, string]>
                ).map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    className={`seg-btn ${settingsTab === id ? 'is-active' : ''}`}
                    onClick={() => setSettingsTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </header>

            {settingsTab === 'general' && (
              <>
                <section className="af-card">
                  <div className="af-card-head">
                    <h2>Solving Engine</h2>
                    {state.apiKey.source !== 'none' && (
                      <span className="af-tag af-tag--ok">Connected · {state.apiKey.hint}</span>
                    )}
                  </div>

                  <div className="tier-grid">
                    <button
                      type="button"
                      className={`tier-card ${state.model.toLowerCase().includes('lite') ? 'is-active' : ''}`}
                      onClick={() => void patchOptions({ model: 'gemini-3.5-flash-lite' })}
                    >
                      <div className="tier-head">
                        <strong>Turbo</strong>
                        <span className="af-tag">Recommended</span>
                      </div>
                      <p>Fastest turnaround for everyday homework, quizzes, and timed tests.</p>
                    </button>
                    <button
                      type="button"
                      className={`tier-card ${!state.model.toLowerCase().includes('lite') ? 'is-active' : ''}`}
                      onClick={() => void patchOptions({ model: 'gemini-3.5-flash' })}
                    >
                      <div className="tier-head">
                        <strong>Deep</strong>
                        <span className="af-tag">Extra thorough</span>
                      </div>
                      <p>Extra multi-step reasoning for advanced accounting, STEM, and complex problems.</p>
                    </button>
                  </div>

                  <form
                    className="af-inline"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void saveApiKey()
                    }}
                  >
                    <input
                      className="af-input"
                      type={showKey ? 'text' : 'password'}
                      placeholder={
                        state.apiKey.source === 'none'
                          ? 'Paste your engine API key'
                          : 'Paste a new key to replace current key'
                      }
                      value={apiKeyDraft}
                      onChange={(e) => setApiKeyDraft(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button
                      type="button"
                      className="af-btn af-btn--ghost"
                      onClick={() => setShowKey((v) => !v)}
                    >
                      {showKey ? 'Hide' : 'Show'}
                    </button>
                    <button
                      type="submit"
                      className="af-btn af-btn--primary"
                      disabled={apiKeyBusy || !apiKeyDraft.trim()}
                    >
                      Save
                    </button>
                  </form>
                  {state.apiKey.source === 'config' && (
                    <p className="af-hint">
                      Stored securely in your system keychain.{' '}
                      <button
                        className="af-link"
                        onClick={() => void removeApiKey()}
                        disabled={apiKeyBusy}
                      >
                        Remove saved key
                      </button>
                    </p>
                  )}
                </section>

                <section className="af-card">
                  <div className="af-card-head">
                    <h2>Filling &amp; On-Screen Behavior</h2>
                  </div>

                  <div className="af-row">
                    <div className="af-row-label">
                      <span>Operating mode</span>
                      <small>Run Assignment Mode, Stealth Bookmark, or both together</small>
                    </div>
                    <div className="seg-control">
                      {(['assignment', 'stealth', 'both'] as AppOperatingMode[]).map((m) => (
                        <button
                          key={m}
                          type="button"
                          className={`seg-btn ${state.operatingMode === m ? 'is-active' : ''}`}
                          onClick={() => void patchOptions({ operatingMode: m })}
                        >
                          {m === 'assignment' ? 'Assignment' : m === 'stealth' ? 'Stealth' : 'Both'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="af-row">
                    <div className="af-row-label">
                      <span>Quick-fill speed</span>
                      <small>Choose whether single-page answers type smoothly or fill right away</small>
                    </div>
                    <div className="seg-control">
                      {(['smooth', 'fast', 'instant'] as AutoFillSpeed[]).map((spd) => (
                        <button
                          key={spd}
                          className={`seg-btn ${state.fillSpeed === spd ? 'is-active' : ''}`}
                          disabled={busy}
                          onClick={() => void patchOptions({ fillSpeed: spd })}
                        >
                          {spd === 'smooth' ? 'Smooth' : spd === 'fast' ? 'Fast' : 'Instant'}
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="af-row">
                    <div className="af-row-label">
                      <span>Floating status bar</span>
                      <small>Compact live progress bar and Stop button over your browser</small>
                    </div>
                    <div className="seg-control">
                      {(
                        [
                          ['bottom-center', 'Bottom'],
                          ['top-right', 'Top Right'],
                          ['off', 'Hidden']
                        ] as Array<[AutoFillOverlayPosition, string]>
                      ).map(([pos, lbl]) => {
                        const isActive =
                          pos === 'off'
                            ? !state.overlayVisible || state.overlayPosition === 'off'
                            : state.overlayVisible && state.overlayPosition === pos
                        return (
                          <button
                            key={pos}
                            className={`seg-btn ${isActive ? 'is-active' : ''}`}
                            onClick={() => void patchOptions({ overlayPosition: pos })}
                          >
                            {lbl}
                          </button>
                        )
                      })}
                    </div>
                  </div>

                  <div className="af-row">
                    <div className="af-row-label">
                      <span>Written answer style</span>
                      <small>Controls tone and length for short-answer and essay questions</small>
                    </div>
                    <select
                      className="af-select"
                      value={state.answerStyle}
                      disabled={busy}
                      onChange={(e) =>
                        void patchOptions({ answerStyle: e.target.value as AutoFillAnswerStyle })
                      }
                    >
                      <option value="concise">Concise &amp; direct</option>
                      <option value="match-page">Match question prompt</option>
                      <option value="detailed">Detailed explanation</option>
                    </select>
                  </div>

                  <div className="switch-list">
                    <div className="af-row">
                      <div className="af-row-label">
                        <span>Highlight active question</span>
                        <small>Subtle accent outline while typing, turning green once saved</small>
                      </div>
                      <ToggleSwitch
                        checked={state.showFieldGlow}
                        onChange={(v) => void patchOptions({ showFieldGlow: v })}
                      />
                    </div>
                    <div className="af-row">
                      <div className="af-row-label">
                        <span>Follow along automatically</span>
                        <small>Smoothly scrolls to each question as it gets completed</small>
                      </div>
                      <ToggleSwitch
                        checked={state.autoScrollToField}
                        onChange={(v) => void patchOptions({ autoScrollToField: v })}
                      />
                    </div>
                    <div className="af-row">
                      <div className="af-row-label">
                        <span>Auto-scroll long visual pages</span>
                        <small>Automatically moves down long pages when working visually</small>
                      </div>
                      <ToggleSwitch
                        checked={state.autoScrollFullPage}
                        onChange={(v) => void patchOptions({ autoScrollFullPage: v })}
                      />
                    </div>
                    <div className="af-row">
                      <div className="af-row-label">
                        <span>Step window aside while capturing</span>
                        <small>Temporarily hides this dashboard during visual page scans</small>
                      </div>
                      <ToggleSwitch
                        checked={state.hideWindowWhileFilling}
                        onChange={(v) => void patchOptions({ hideWindowWhileFilling: v })}
                      />
                    </div>
                    <div className="af-row">
                      <div className="af-row-label">
                        <span>Deep portal exploration</span>
                        <small>
                          Explore hidden tabs during single-tab Quick Scans
                          {state.campusMemory.routes > 0
                            ? ` (${state.campusMemory.routes} learned routes)`
                            : ''}
                        </small>
                      </div>
                      <div className="af-inline-compact">
                        {state.campusMemory.routes > 0 && (
                          <button
                            className="af-btn af-btn--ghost af-btn--xs"
                            onClick={() => void api.clearCampusMemory().then(applyState)}
                          >
                            Reset Memory
                          </button>
                        )}
                        <ToggleSwitch checked={deepCourses} onChange={setDeepCourses} />
                      </div>
                    </div>
                  </div>
                </section>
              </>
            )}

            {settingsTab === 'keybinds' && (
              <>
                <div className="kb-head-actions">
                  <input
                    className="af-input kb-search"
                    placeholder="Filter shortcuts…"
                    value={keybindQuery}
                    onChange={(e) => setKeybindQuery(e.target.value)}
                  />
                  {hasAnyCustomKeybind && (
                    <button
                      className="af-btn af-btn--ghost"
                      onClick={() => void handleResetAllKeybinds()}
                      disabled={busy}
                    >
                      Reset All
                    </button>
                  )}
                </div>

                {filteredKeybinds.some((r) => r.group === 'assignment') && (
                  <section className="af-card">
                    <div className="af-card-head">
                      <h2>Assignment &amp; Workspace</h2>
                    </div>
                    <div className="kb-list">
                      {filteredKeybinds.filter((r) => r.group === 'assignment').map(renderKeybindRow)}
                    </div>
                  </section>
                )}

                {filteredKeybinds.some((r) => r.group === 'stealth') && (
                  <section className="af-card">
                    <div className="af-card-head">
                      <h2>Stealth Assistant &amp; App</h2>
                    </div>
                    <div className="kb-list">
                      {filteredKeybinds.filter((r) => r.group === 'stealth').map(renderKeybindRow)}
                    </div>
                  </section>
                )}

                <p className="af-hint">
                  Tip: Use any combo with <code>{isMac ? '⌘ / ⌃ / ⌥' : 'Ctrl / Alt'}</code> or a
                  function key (<code>F2</code>–<code>F10</code>, <code>F12</code>). System keys like
                  Copy/Paste, Close Tab, Quit, and OS screenshots stay protected automatically.
                </p>
              </>
            )}

            {settingsTab === 'appearance' && (
              <section className="af-card">
                <div className="af-card-head">
                  <h2>Theme, Accent &amp; Profile</h2>
                </div>

                <div className="theme-grid">
                  {(
                    [
                      { id: 'dark', label: 'Dark', desc: 'Balanced studio dark', bg: '#0e1117', card: '#171d29', side: '#12161f' },
                      { id: 'midnight', label: 'Midnight', desc: 'Deep OLED contrast', bg: '#07090f', card: '#101422', side: '#0b0e17' },
                      { id: 'light', label: 'Light', desc: 'Crisp daytime paper', bg: '#f4f6fa', card: '#ffffff', side: '#e9eef6' }
                    ] as Array<{ id: AutoFillTheme; label: string; desc: string; bg: string; card: string; side: string }>
                  ).map((t) => (
                    <button
                      key={t.id}
                      type="button"
                      className={`theme-card ${state.theme === t.id ? 'is-active' : ''}`}
                      onClick={() => void patchOptions({ theme: t.id })}
                    >
                      <div className="theme-mockup" style={{ background: t.bg }}>
                        <div className="theme-mockup-side" style={{ background: t.side }} />
                        <div className="theme-mockup-body">
                          <span style={{ background: t.card }} />
                          <span style={{ background: t.card }} />
                        </div>
                      </div>
                      <div className="theme-card-meta">
                        <strong>{t.label}</strong>
                        <small>{t.desc}</small>
                      </div>
                    </button>
                  ))}
                </div>

                <div className="af-row">
                  <div className="af-row-label">
                    <span>Accent color</span>
                    <small>Used for active buttons, highlights, and progress indicators</small>
                  </div>
                  <div className="swatch-row">
                    {ACCENT_OPTIONS.map((opt) => (
                      <button
                        key={opt.id}
                        title={opt.label}
                        className={`swatch ${state.accent === opt.id ? 'is-active' : ''}`}
                        style={{ '--swatch': opt.swatch } as React.CSSProperties}
                        onClick={() => void patchOptions({ accent: opt.id })}
                      />
                    ))}
                  </div>
                </div>

                <div className="af-row">
                  <div className="af-row-label">
                    <span>Profile name</span>
                    <small>Displayed in the workspace sidebar</small>
                  </div>
                  <input
                    className="af-input af-input--narrow"
                    value={profileNameDraft}
                    maxLength={40}
                    onChange={(e) => setProfileNameDraft(e.target.value)}
                    onBlur={() => void saveProfileName()}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                    }}
                  />
                </div>
              </section>
            )}

            {settingsTab === 'history' && (
              <>
                <section className="af-card">
                  <div className="af-card-head">
                    <h2>Completed Sessions</h2>
                    {history.length > 0 && (
                      <button
                        className="af-btn af-btn--ghost af-btn--xs"
                        onClick={() => void api.clearHistory()}
                      >
                        Clear History
                      </button>
                    )}
                  </div>
                  {history.length === 0 ? (
                    <div className="empty-state">
                      <strong>No completed assignments yet</strong>
                      <p>
                        Open a quiz or homework page in Chrome or Safari and press{' '}
                        <kbd>{fillShortcutText}</kbd> to see your history here.
                      </p>
                    </div>
                  ) : (
                    <div className="run-list">
                      {history.map((run) => {
                        const open = expandedRunId === run.id
                        return (
                          <div key={run.id} className="run-item">
                            <button
                              className="run-item-head"
                              onClick={() => setExpandedRunId(open ? null : run.id)}
                            >
                              <div className="run-item-left">
                                <span
                                  className={`af-tag ${
                                    run.status === 'completed'
                                      ? 'af-tag--ok'
                                      : run.status === 'error'
                                        ? 'af-tag--err'
                                        : 'af-tag--warn'
                                  }`}
                                >
                                  {run.status === 'completed'
                                    ? `${run.filledCount}/${run.totalFields} done`
                                    : run.status}
                                </span>
                                <strong className="run-title">{run.title}</strong>
                              </div>
                              <div className="run-item-meta">
                                <span>{(run.durationMs / 1000).toFixed(1)}s</span>
                                <span>{formatTime(run.timestamp)}</span>
                                <span>{open ? '▾' : '▸'}</span>
                              </div>
                            </button>

                            {open && (
                              <div className="run-item-body">
                                {run.error && <p className="af-error">{run.error}</p>}
                                {run.items.length === 0 ? (
                                  <p className="af-hint">No individual answers recorded.</p>
                                ) : (
                                  <ul className="run-answers">
                                    {run.items.map((item, idx) => (
                                      <li key={idx} className={`run-ans run-ans--${item.outcome}`}>
                                        <span className="run-ans-mark">
                                          {item.outcome === 'verified'
                                            ? '✓'
                                            : item.outcome === 'skipped'
                                              ? '–'
                                              : '!'}
                                        </span>
                                        <span className="run-ans-label">{item.label}</span>
                                        <code className="run-ans-val">
                                          {item.value || item.reason || item.outcome}
                                        </code>
                                      </li>
                                    ))}
                                  </ul>
                                )}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  )}
                </section>

                {permissions && (
                  <details className="af-card af-details">
                    <summary className="af-summary">
                      <span>System Permissions</span>
                      <span className="af-muted">
                        {permissions.screen === 'granted' && permissions.accessibility
                          ? 'All granted'
                          : 'Expand'}
                      </span>
                    </summary>
                    <div className="diag-body">
                      <div className="af-row">
                        <div className="af-row-label">
                          <span>Screen Recording</span>
                          <small>Needed for reading visual charts, images, and non-text pages</small>
                        </div>
                        {permissions.screen === 'granted' ? (
                          <span className="af-tag af-tag--ok">Granted</span>
                        ) : (
                          <button
                            className="af-btn af-btn--ghost"
                            onClick={() => void api.openPermissionSettings('screen')}
                          >
                            Open Settings
                          </button>
                        )}
                      </div>
                      <div className="af-row">
                        <div className="af-row-label">
                          <span>Accessibility</span>
                          <small>Needed for typing fallback on pages without direct DOM access</small>
                        </div>
                        {permissions.accessibility ? (
                          <span className="af-tag af-tag--ok">Granted</span>
                        ) : (
                          <button
                            className="af-btn af-btn--ghost"
                            onClick={() => void api.openPermissionSettings('accessibility')}
                          >
                            Open Settings
                          </button>
                        )}
                      </div>
                    </div>
                  </details>
                )}

                <details className="af-card af-details">
                  <summary className="af-summary">
                    <span>Diagnostics Log</span>
                    <span className="af-muted">{logs.length} events</span>
                  </summary>
                  <div className="af-log-tools">
                    <button
                      className="af-btn af-btn--ghost af-btn--xs"
                      onClick={() => {
                        setLogs([])
                        void api.clearLog()
                      }}
                    >
                      Clear log
                    </button>
                  </div>
                  <div
                    className="af-log"
                    ref={logRef}
                    onScroll={(e) => {
                      const el = e.currentTarget
                      stickToBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24
                    }}
                  >
                    {logs.length === 0 ? (
                      <div className="af-log-empty">No events recorded yet.</div>
                    ) : (
                      logs.map((entry) => (
                        <div key={entry.id} className={`af-log-line af-log-line--${entry.level}`}>
                          <span className="af-log-time">{formatTime(entry.timestamp)}</span>
                          <span className="af-log-msg">{entry.message}</span>
                        </div>
                      ))
                    )}
                  </div>
                </details>
              </>
            )}
          </div>
        )}
      </main>
    </div>
  )
}
