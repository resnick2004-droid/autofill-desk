import { globalShortcut } from 'electron'
import { DEFAULT_KEYBINDS, type KeybindActionId, type KeybindMap, type NavDirection } from '@copilot/shared'

export const DEFAULT_SHORTCUTS = {
  CAPTURE: DEFAULT_KEYBINDS.stealthCapture,
  TOGGLE_DECOY: DEFAULT_KEYBINDS.stealthToggleDecoy,
  COPY: DEFAULT_KEYBINDS.stealthCopy,
  SCROLL_LEFT: 'CommandOrControl+Alt+Left',
  SCROLL_RIGHT: 'CommandOrControl+Alt+Right',
  SCROLL_UP: 'CommandOrControl+Alt+Up',
  SCROLL_DOWN: 'CommandOrControl+Alt+Down',
  CYCLE_THEME: DEFAULT_KEYBINDS.stealthCycleTheme,
  TOGGLE_LOCK: DEFAULT_KEYBINDS.stealthToggleLock,
  MOVE_LEFT: 'CommandOrControl+Alt+Shift+Left',
  MOVE_RIGHT: 'CommandOrControl+Alt+Shift+Right',
  MOVE_UP: 'CommandOrControl+Alt+Shift+Up',
  MOVE_DOWN: 'CommandOrControl+Alt+Shift+Down',
  QUIT: DEFAULT_KEYBINDS.quitApp
} as const

export interface ShortcutHandlers {
  onCapture: () => void
  onToggleDecoy: () => void
  onCopy: () => void
  onScroll: (direction: NavDirection) => void
  onCycleTheme: () => void
  onToggleLock: () => void
  onNudge: (dx: number, dy: number) => void
  onOpenDashboard: () => void
  onToggleOverlay: () => void
  onQuit: () => void
}

const NUDGE_STEP_X = 8
const NUDGE_STEP_Y = 2

const FIXED_NAV_SHORTCUTS = new Set<string>([
  'commandorcontrol+alt+left',
  'commandorcontrol+alt+right',
  'commandorcontrol+alt+up',
  'commandorcontrol+alt+down',
  'commandorcontrol+alt+shift+left',
  'commandorcontrol+alt+shift+right',
  'commandorcontrol+alt+shift+up',
  'commandorcontrol+alt+shift+down'
])

/**
 * Reserved macOS and Windows OS / browser-essential shortcuts that users must not override.
 * Normalized to lowercase tokens sorted as: modifiers + key.
 */
const OS_RESERVED_COMBOS: ReadonlyMap<string, string> = new Map([
  // Universal single-modifier editing & window controls
  ['commandorcontrol+c', 'Copy (system shortcut)'],
  ['commandorcontrol+v', 'Paste (system shortcut)'],
  ['commandorcontrol+x', 'Cut (system shortcut)'],
  ['commandorcontrol+a', 'Select All (system shortcut)'],
  ['commandorcontrol+z', 'Undo (system shortcut)'],
  ['commandorcontrol+y', 'Redo (system shortcut)'],
  ['commandorcontrol+shift+z', 'Redo (system shortcut)'],
  ['commandorcontrol+s', 'Save (system shortcut)'],
  ['commandorcontrol+p', 'Print (system shortcut)'],
  ['commandorcontrol+f', 'Find (system shortcut)'],
  ['commandorcontrol+r', 'Reload (browser shortcut)'],
  ['commandorcontrol+t', 'New Tab (browser shortcut)'],
  ['commandorcontrol+w', 'Close Window/Tab (system shortcut)'],
  ['commandorcontrol+n', 'New Window (system shortcut)'],
  ['commandorcontrol+o', 'Open File (system shortcut)'],
  ['commandorcontrol+l', 'Focus Address Bar (browser shortcut)'],
  ['commandorcontrol+q', 'Quit Application (macOS system shortcut)'],
  ['commandorcontrol+h', 'Hide Window (macOS system shortcut)'],
  ['commandorcontrol+m', 'Minimize Window (macOS system shortcut)'],
  ['commandorcontrol+,', 'App Settings (macOS system shortcut)'],
  ['commandorcontrol+tab', 'App Switcher (macOS system shortcut)'],
  ['commandorcontrol+shift+tab', 'Reverse App Switcher (system shortcut)'],
  ['commandorcontrol+space', 'Spotlight Search (macOS system shortcut)'],
  ['commandorcontrol+backspace', 'Delete Line (system shortcut)'],
  ['commandorcontrol+delete', 'Delete (system shortcut)'],
  // macOS screenshots, lock, force-quit, full-screen
  ['commandorcontrol+shift+3', 'macOS Screenshot'],
  ['commandorcontrol+shift+4', 'macOS Area Screenshot'],
  ['commandorcontrol+shift+5', 'macOS Screenshot Toolbar'],
  ['commandorcontrol+alt+escape', 'macOS Force Quit'],
  ['commandorcontrol+ctrl+q', 'macOS Lock Screen'],
  ['commandorcontrol+ctrl+f', 'macOS Full Screen'],
  ['commandorcontrol+alt+d', 'macOS Toggle Dock'],
  // Windows system shortcuts
  ['alt+f4', 'Close Window (Windows system shortcut)'],
  ['alt+tab', 'Task Switcher (Windows system shortcut)'],
  ['alt+shift+tab', 'Reverse Task Switcher (Windows)'],
  ['alt+escape', 'Cycle Windows (Windows system shortcut)'],
  ['alt+space', 'Window Menu (Windows system shortcut)'],
  ['commandorcontrol+alt+delete', 'Windows Security Screen'],
  ['commandorcontrol+shift+escape', 'Windows Task Manager'],
  ['super+l', 'Windows Lock Screen'],
  ['super+d', 'Windows Show Desktop'],
  ['super+e', 'Windows File Explorer'],
  ['super+r', 'Windows Run Dialog'],
  ['super+tab', 'Windows Task View'],
  ['f11', 'Browser Full Screen']
])

export function normalizeAccelerator(accel: string): string {
  const parts = accel
    .split('+')
    .map((p) => p.trim().toLowerCase())
    .filter(Boolean)
    .map((p) => {
      if (p === 'cmdorctrl' || p === 'cmd' || p === 'command') {
        return 'commandorcontrol'
      }
      if (p === 'control') return 'ctrl'
      if (p === 'option') return 'alt'
      if (p === 'esc') return 'escape'
      return p
    })

  const mods: string[] = []
  let key = ''
  for (const p of parts) {
    if (p === 'commandorcontrol' || p === 'ctrl' || p === 'alt' || p === 'shift' || p === 'super') {
      if (!mods.includes(p)) mods.push(p)
    } else {
      key = p
    }
  }
  const order = ['commandorcontrol', 'ctrl', 'alt', 'shift', 'super']
  mods.sort((a, b) => order.indexOf(a) - order.indexOf(b))
  return key ? [...mods, key].join('+') : mods.join('+')
}

export function validateCustomKeybind(
  accelerator: string,
  current: KeybindMap,
  target: KeybindActionId
): { ok: true } | { ok: false; error: string } {
  const trimmed = accelerator.trim()
  if (!trimmed) return { ok: false, error: 'Empty shortcut.' }

  const norm = normalizeAccelerator(trimmed)
  const parts = norm.split('+').filter(Boolean)
  const key = parts[parts.length - 1] ?? ''
  const mods = parts.slice(0, -1)

  if (!key || ['commandorcontrol', 'ctrl', 'alt', 'shift', 'super'].includes(key)) {
    return { ok: false, error: 'Include a regular key or function key.' }
  }

  const isFunctionKey = /^f([2-9]|10|12)$/.test(key)
  const hasPrimaryMod = mods.some((m) => m === 'commandorcontrol' || m === 'alt' || m === 'ctrl')

  // Allow standalone F2-F10 / F12, or any combo with Cmd/Ctrl/Alt (blocking bare letters or Shift+letter that break typing)
  if (!isFunctionKey && !hasPrimaryMod) {
    return {
      ok: false,
      error: 'Use Cmd/Ctrl or Alt with a key, or a standalone F2–F10 / F12 key.'
    }
  }

  const osReason = OS_RESERVED_COMBOS.get(norm)
  if (osReason) {
    return { ok: false, error: `Blocked — reserved for ${osReason}.` }
  }

  if (FIXED_NAV_SHORTCUTS.has(norm)) {
    return { ok: false, error: 'Reserved for Stealth HUD arrow navigation.' }
  }

  for (const [id, existing] of Object.entries(current) as Array<[KeybindActionId, string]>) {
    if (id === target) continue
    if (normalizeAccelerator(existing) === norm) {
      return { ok: false, error: `Already assigned to another action (${existing}).` }
    }
  }

  return { ok: true }
}

let registeredManagedAccelerators: string[] = []

export function unregisterManagedShortcuts(): void {
  for (const acc of registeredManagedAccelerators) {
    if (globalShortcut.isRegistered(acc)) {
      globalShortcut.unregister(acc)
    }
  }
  registeredManagedAccelerators = []
}

export function registerGlobalShortcuts(
  handlers: ShortcutHandlers,
  keybinds: KeybindMap = DEFAULT_KEYBINDS,
  opts?: { stealthActive?: boolean }
): void {
  unregisterManagedShortcuts()

  const stealthActive = opts?.stealthActive !== false
  const bindings: Array<[string, () => void]> = [
    ...(stealthActive
      ? ([
          [keybinds.stealthCapture, handlers.onCapture],
          [keybinds.stealthToggleDecoy, handlers.onToggleDecoy],
          [keybinds.stealthCopy, handlers.onCopy],
          [DEFAULT_SHORTCUTS.SCROLL_LEFT, () => handlers.onScroll('left')],
          [DEFAULT_SHORTCUTS.SCROLL_RIGHT, () => handlers.onScroll('right')],
          [DEFAULT_SHORTCUTS.SCROLL_UP, () => handlers.onScroll('up')],
          [DEFAULT_SHORTCUTS.SCROLL_DOWN, () => handlers.onScroll('down')],
          [keybinds.stealthCycleTheme, handlers.onCycleTheme],
          [keybinds.stealthToggleLock, handlers.onToggleLock],
          [DEFAULT_SHORTCUTS.MOVE_LEFT, () => handlers.onNudge(-NUDGE_STEP_X, 0)],
          [DEFAULT_SHORTCUTS.MOVE_RIGHT, () => handlers.onNudge(NUDGE_STEP_X, 0)],
          [DEFAULT_SHORTCUTS.MOVE_UP, () => handlers.onNudge(0, -NUDGE_STEP_Y)],
          [DEFAULT_SHORTCUTS.MOVE_DOWN, () => handlers.onNudge(0, NUDGE_STEP_Y)]
        ] as Array<[string, () => void]>)
      : []),
    [keybinds.openDashboard, handlers.onOpenDashboard],
    [keybinds.toggleOverlay, handlers.onToggleOverlay],
    [keybinds.quitApp, handlers.onQuit]
  ]

  for (const [accelerator, callback] of bindings) {
    if (!accelerator) continue
    try {
      const ok = globalShortcut.register(accelerator, callback)
      if (ok) {
        registeredManagedAccelerators.push(accelerator)
      } else {
        console.warn(`[HUD] Shortcut failed to register: ${accelerator}`)
      }
    } catch (error) {
      console.warn(`[HUD] Invalid shortcut "${accelerator}":`, error)
    }
  }
}

export function unregisterGlobalShortcuts(): void {
  registeredManagedAccelerators = []
  globalShortcut.unregisterAll()
}
