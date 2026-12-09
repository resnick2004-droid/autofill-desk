/** Helpers to record Electron accelerators from keyboard events and render them nicely. */

const CODE_TO_KEY: Record<string, string> = {
  Space: 'Space',
  Enter: 'Enter',
  Tab: 'Tab',
  Backspace: 'Backspace',
  Delete: 'Delete',
  Insert: 'Insert',
  Home: 'Home',
  End: 'End',
  PageUp: 'PageUp',
  PageDown: 'PageDown',
  ArrowUp: 'Up',
  ArrowDown: 'Down',
  ArrowLeft: 'Left',
  ArrowRight: 'Right',
  Minus: '-',
  Equal: '=',
  BracketLeft: '[',
  BracketRight: ']',
  Backslash: '\\',
  Semicolon: ';',
  Quote: "'",
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backquote: '`'
}

const MODIFIER_CODES = new Set([
  'ShiftLeft',
  'ShiftRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'MetaLeft',
  'MetaRight',
  'OSLeft',
  'OSRight'
])

function keyFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3)
  if (/^Digit[0-9]$/.test(code)) return code.slice(5)
  if (/^F([1-9]|1[0-9]|2[0-4])$/.test(code)) return code
  if (/^Numpad[0-9]$/.test(code)) return `num${code.slice(6)}`
  return CODE_TO_KEY[code] ?? null
}

function modifiersFor(event: KeyboardEvent, isMac: boolean): string[] {
  const mods: string[] = []
  if (isMac) {
    if (event.metaKey) mods.push('CommandOrControl')
    if (event.ctrlKey) mods.push('Control')
  } else {
    if (event.ctrlKey) mods.push('CommandOrControl')
    if (event.metaKey) mods.push('Super')
  }
  if (event.altKey) mods.push('Alt')
  if (event.shiftKey) mods.push('Shift')
  return mods
}

export type RecordResult =
  | { kind: 'partial'; preview: string }
  | { kind: 'complete'; accelerator: string }
  | { kind: 'invalid'; reason: string }

export function acceleratorFromEvent(event: KeyboardEvent, isMac: boolean): RecordResult {
  const mods = modifiersFor(event, isMac)

  if (MODIFIER_CODES.has(event.code)) {
    return { kind: 'partial', preview: mods.join('+') }
  }

  const key = keyFromCode(event.code)
  if (!key) return { kind: 'invalid', reason: `"${event.key}" can't be used in a shortcut` }

  const isFunctionKey = /^F\d+$/.test(key)
  if (mods.length === 0 && !isFunctionKey) {
    return { kind: 'invalid', reason: 'Add at least one modifier (⌘/Ctrl, ⌥/Alt, ⇧ Shift)' }
  }
  if (mods.length === 1 && mods[0] === 'Shift' && !isFunctionKey) {
    return { kind: 'invalid', reason: 'Shift alone would block normal typing — add ⌘/Ctrl or ⌥/Alt' }
  }

  return { kind: 'complete', accelerator: [...mods, key].join('+') }
}

const MAC_SYMBOLS: Record<string, string> = {
  commandorcontrol: '⌘',
  cmdorctrl: '⌘',
  command: '⌘',
  cmd: '⌘',
  super: '⌘',
  meta: '⌘',
  control: '⌃',
  ctrl: '⌃',
  alt: '⌥',
  option: '⌥',
  shift: '⇧',
  up: '↑',
  down: '↓',
  left: '←',
  right: '→',
  enter: '↩',
  return: '↩',
  backspace: '⌫',
  delete: '⌦',
  tab: '⇥',
  space: 'Space'
}

const WIN_NAMES: Record<string, string> = {
  commandorcontrol: 'Ctrl',
  cmdorctrl: 'Ctrl',
  control: 'Ctrl',
  ctrl: 'Ctrl',
  super: 'Win',
  meta: 'Win',
  alt: 'Alt',
  shift: 'Shift'
}

/** "CommandOrControl+Shift+F" → ["⌘", "⇧", "F"] on macOS, ["Ctrl", "Shift", "F"] elsewhere */
export function acceleratorParts(accelerator: string, isMac: boolean): string[] {
  if (!accelerator) return []
  return accelerator
    .split('+')
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase()
      const mapped = isMac ? MAC_SYMBOLS[lower] : WIN_NAMES[lower]
      return mapped ?? (part.length === 1 ? part.toUpperCase() : part)
    })
}
