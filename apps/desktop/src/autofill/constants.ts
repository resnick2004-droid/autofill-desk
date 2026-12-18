import type {
  AutoFillAccent,
  AutoFillStatus,
  KeybindActionId,
  PortalMissionItem,
  PortalPacingMode,
  WritingVoiceRegister
} from '@copilot/shared'

/** The six flat tabs (UI v2, docs/decisions.md 2026-12-18) */
export type NavTab = 'home' | 'courses' | 'calendar' | 'voice' | 'stealth' | 'settings'
/** The four groups of Settings (polish plan C8) */
export type SettingsSection = 'school' | 'modes' | 'writing' | 'advanced'
/** The views of Home's task list (Calendar and Classes are tabs of their own) */
export type TodayView = 'list' | 'alerts' | 'done'
/**
 * What another tab asks Courses to open: a course, optionally one exam's plan or a study session
 * (Start on a study block), or the class list. `n` makes each request new.
 */
export interface CoursesFocus {
  course?: string
  examId?: string
  view?: 'plan' | 'session' | 'guide'
  classes?: boolean
  n: number
}
export type SaveState = 'saved' | 'dirty' | 'saving' | 'error'

export const PACING_META: Record<PortalPacingMode, { label: string; hint: string }> = {
  human: {
    label: 'Steady',
    hint: 'Moves at a person’s pace and pauses between questions'
  },
  balanced: {
    label: 'Normal',
    hint: 'Types smoothly and moves on briskly'
  },
  express: {
    label: 'Fast',
    hint: 'Fills everything at once, as fast as it can'
  }
}

export function parseDueTsClient(item: PortalMissionItem): number {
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

export function sortByDueDateAsc(items: PortalMissionItem[]): PortalMissionItem[] {
  return [...items].sort((a, b) => {
    const ta = parseDueTsClient(a)
    const tb = parseDueTsClient(b)
    if (ta !== tb) return ta - tb
    return a.title.localeCompare(b.title)
  })
}

export interface VoicePromptSpec {
  id: string
  register: WritingVoiceRegister
  badge: string
  title: string
  prompt: string
}

export const VOICE_PROMPTS: VoicePromptSpec[] = [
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

export const VOICE_TEST_PRESETS = [
  'In 3–4 sentences, explain what the green light symbolizes in The Great Gatsby.',
  'Write a 3-sentence discussion reply agreeing partly with a classmate who thinks AI will replace entry-level jobs.',
  'Briefly explain how ambition affects Macbeth’s choices in Shakespeare’s Macbeth.'
]

export const STATUS_LABELS: Record<AutoFillStatus, string> = {
  idle: 'Ready',
  listening: 'Ready',
  capturing: 'Reading page',
  thinking: 'Working',
  typing: 'Answering',
  scrolling: 'Scrolling',
  error: 'Needs attention'
}

export const CONTEXT_PLACEHOLDER = `Add optional course notes or preferences — or leave blank and let the app follow each question automatically.

Examples:
• Round numeric answers to 2 decimal places
• Use U.S. GAAP conventions for accounting entries
• Keep written answers concise (2–3 clear sentences)`

export const SUBJECT_PRESETS: Array<{ name: string; instructions: string }> = [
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

export const ACCENT_OPTIONS: Array<{ id: AutoFillAccent; label: string; swatch: string }> = [
  { id: 'blue', label: 'Ocean Blue', swatch: '#5b8cff' },
  { id: 'emerald', label: 'Emerald', swatch: '#22c58b' },
  { id: 'violet', label: 'Violet', swatch: '#9b7bff' },
  { id: 'rose', label: 'Rose', swatch: '#f4637d' },
  { id: 'amber', label: 'Amber', swatch: '#f09c24' }
]

export interface KeybindMeta {
  id: KeybindActionId
  group: 'assignment' | 'stealth'
  label: string
  description: string
}

export const KEYBIND_ROWS: KeybindMeta[] = [
  {
    id: 'fillPage',
    group: 'assignment',
    label: 'Fill this page (start / stop)',
    description: 'Fill the assignment open in your browser, or stop the app'
  },
  {
    id: 'openDashboard',
    group: 'assignment',
    label: 'Show or Hide AutoFill Desk',
    description: 'Bring up AutoFill Desk from anywhere'
  },
  {
    id: 'toggleOverlay',
    group: 'assignment',
    label: 'Show or Hide Status Bar',
    description: 'Show or hide the floating status bar on screen'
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

export const STEALTH_LABEL_PRESETS = [
  'ESPN - Live Scores',
  'Google Docs',
  'Canvas Dashboard',
  'Wikipedia',
  'Yahoo Finance'
]

export const PROFILE_AUTOSAVE_MS = 650

export function formatTime(timestamp: number): string {
  return new Date(timestamp).toLocaleTimeString([], {
    hour: '2-digit',
    minute: '2-digit'
  })
}

export function initialsFor(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  if (parts.length === 0) return 'AS'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[1][0]).toUpperCase()
}

export function processPngFile(file: File): Promise<string> {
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

