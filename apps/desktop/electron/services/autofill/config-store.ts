import { randomBytes } from 'crypto'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app, safeStorage } from 'electron'
import {
  DEFAULT_COMPLETION_MODE_CHOICES,
  AUTOFILL_DEFAULT_ANSWER_STYLE,
  AUTOFILL_DEFAULT_HOTKEY,
  AUTOFILL_DEFAULT_MODEL,
  AUTOFILL_DEFAULT_STEALTH_LABEL,
  DEFAULT_KEYBINDS,
  type AppOperatingMode,
  type AutoFillAccent,
  type AutoFillAnswerStyle,
  type AutoFillApiKeySource,
  type AutoFillOverlayPosition,
  type AutoFillSpeed,
  type AutoFillTheme,
  type BrowserTransport,
  type DefaultCompletionMode,
  type KeybindActionId,
  type KeybindMap,
  type PortalSource,
  type PortalSourceKind
} from '@copilot/shared'

const VALID_DEFAULT_MODES: ReadonlySet<string> = new Set<string>(DEFAULT_COMPLETION_MODE_CHOICES)

const VALID_SOURCE_KINDS: ReadonlySet<string> = new Set<PortalSourceKind>([
  'portal',
  'email',
  'homework',
  'other'
])

const KEYBIND_IDS: readonly KeybindActionId[] = [
  'fillPage',
  'openDashboard',
  'toggleOverlay',
  'stealthCapture',
  'stealthToggleDecoy',
  'stealthCopy',
  'stealthCycleTheme',
  'stealthToggleLock',
  'quitApp'
]

function sanitizeIconDataUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (!/^data:image\/png;base64,[A-Za-z0-9+/=]+$/.test(trimmed)) return null
  // Cap persisted icon data URL at ~300 KB (resized 64x64 PNGs are typically 2-12 KB)
  if (trimmed.length > 300_000) return null
  return trimmed
}

const VALID_ANSWER_STYLES: ReadonlySet<string> = new Set<AutoFillAnswerStyle>([
  'concise',
  'match-page',
  'detailed'
])
const VALID_OPERATING_MODES: ReadonlySet<string> = new Set<AppOperatingMode>([
  'assignment',
  'stealth',
  'both'
])
const VALID_SPEEDS: ReadonlySet<string> = new Set<AutoFillSpeed>(['smooth', 'fast', 'instant'])
const VALID_THEMES: ReadonlySet<string> = new Set<AutoFillTheme>(['light', 'dark', 'system', 'midnight'])
const VALID_ACCENTS: ReadonlySet<string> = new Set<AutoFillAccent>([
  'blue',
  'emerald',
  'violet',
  'rose',
  'amber'
])
const VALID_BROWSER_TRANSPORTS: ReadonlySet<string> = new Set<BrowserTransport>(['student-browser', 'app-browser'])
const VALID_OVERLAY_POS: ReadonlySet<string> = new Set<AutoFillOverlayPosition>([
  'bottom-center',
  'top-right',
  'off'
])

/** Shape persisted to `<userData>/config.json` */
interface AutoFillConfigFile {
  version: 1
  /** Base64 of the safeStorage-encrypted key (preferred) */
  geminiApiKeyEncrypted?: string
  /** Plain-text key, only used when OS encryption is unavailable */
  geminiApiKey?: string
  /** Optional backup key (OpenRouter / OpenAI / Anthropic / 2nd Gemini) for instant 429 failover */
  backupApiKeyEncrypted?: string
  backupApiKey?: string
  /** Ordered failover key pool (up to 5 additional keys, individually safeStorage-encrypted) */
  backupApiKeysEncrypted?: string[]
  backupApiKeys?: string[]
  profile: string
  profileName: string
  operatingMode: AppOperatingMode
  model: string
  answerStyle: AutoFillAnswerStyle
  fillSpeed: AutoFillSpeed
  showFieldGlow: boolean
  autoScrollToField: boolean
  autoScrollFullPage: boolean
  theme: AutoFillTheme
  accent: AutoFillAccent
  overlayPosition: AutoFillOverlayPosition
  hotkey: string
  keybinds: KeybindMap
  stealthBookmarkLabel: string
  stealthBookmarkIcon: string | null
  portalSources: PortalSource[]
  portalHomeUrl: string
  hideWindowWhileFilling: boolean
  /** Opt-in local zero-PII engagement log (default false). */
  engagementLogEnabled: boolean
  /** Local OS deadline reminders 24h & 3h before unstarted tasks are due (default true). */
  deadlineRemindersEnabled: boolean
  /** 30-day rotating anonymous install ID for local engagement-log.jsonl (never linked to auth). */
  engagementInstallId?: string
  engagementInstallIdCreatedAt?: number
  listenerEnabled: boolean
  /** Browser driven when no tab is named (browser/transport.ts). Default the student's own browser. */
  browserTransport: BrowserTransport
  /** The mode new work on the list starts in (Settings → How far the app goes). Default Review First. */
  defaultCompletionMode: DefaultCompletionMode
}

export interface AutoFillSettings {
  profile: string
  profileName: string
  operatingMode: AppOperatingMode
  model: string
  answerStyle: AutoFillAnswerStyle
  fillSpeed: AutoFillSpeed
  showFieldGlow: boolean
  autoScrollToField: boolean
  autoScrollFullPage: boolean
  theme: AutoFillTheme
  accent: AutoFillAccent
  overlayPosition: AutoFillOverlayPosition
  hotkey: string
  keybinds: KeybindMap
  stealthBookmarkLabel: string
  stealthBookmarkIcon: string | null
  portalSources: PortalSource[]
  portalHomeUrl: string
  hideWindowWhileFilling: boolean
  /** Opt-in local zero-PII engagement log (default false). */
  engagementLogEnabled: boolean
  /** Local OS deadline reminders 24h & 3h before unstarted tasks are due (default true). */
  deadlineRemindersEnabled: boolean
  listenerEnabled: boolean
  browserTransport: BrowserTransport
  defaultCompletionMode: DefaultCompletionMode
}

const DEFAULTS: AutoFillConfigFile = {
  version: 1,
  profile: '',
  profileName: 'Default Profile',
  operatingMode: 'assignment',
  model: AUTOFILL_DEFAULT_MODEL,
  answerStyle: AUTOFILL_DEFAULT_ANSWER_STYLE,
  fillSpeed: 'smooth',
  showFieldGlow: true,
  autoScrollToField: true,
  autoScrollFullPage: true,
  theme: 'light',
  accent: 'blue',
  overlayPosition: 'bottom-center',
  hotkey: AUTOFILL_DEFAULT_HOTKEY,
  keybinds: { ...DEFAULT_KEYBINDS },
  stealthBookmarkLabel: AUTOFILL_DEFAULT_STEALTH_LABEL,
  stealthBookmarkIcon: null,
  portalSources: [],
  portalHomeUrl: '',
  hideWindowWhileFilling: true,
  engagementLogEnabled: false,
  deadlineRemindersEnabled: true,
  listenerEnabled: false,
  // A new install works in the app's own browser (roadmap A4): nothing to set up in the student's
  // browser, the sign-in is one step of the first run. A saved choice is kept as it is.
  browserTransport: 'app-browser',
  defaultCompletionMode: 'fill-and-review'
}

export class AutoFillConfigStore {
  private data: AutoFillConfigFile | null = null
  private cachedApiKey: string | null = null
  private cachedBackupApiKeys: string[] | null = null

  /**
   * `filePath` is an eval seam (docs/quality/process.md §0): eval record mode reads the student's
   * real key from the real config file through this store. The app itself never passes it.
   */
  constructor(
    private readonly envApiKey: string,
    private readonly filePath?: string
  ) {}

  getFilePath(): string {
    return this.filePath || join(app.getPath('userData'), 'config.json')
  }

  private load(): AutoFillConfigFile {
    if (this.data) return this.data

    let parsed: Partial<AutoFillConfigFile> = {}
    try {
      const filePath = this.getFilePath()
      if (existsSync(filePath)) {
        parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<AutoFillConfigFile>
      }
    } catch (error) {
      console.warn('[AutoFill] config.json unreadable, using defaults:', error)
    }

    this.data = {
      version: 1,
      geminiApiKeyEncrypted:
        typeof parsed.geminiApiKeyEncrypted === 'string' ? parsed.geminiApiKeyEncrypted : undefined,
      geminiApiKey: typeof parsed.geminiApiKey === 'string' ? parsed.geminiApiKey : undefined,
      backupApiKeyEncrypted:
        typeof parsed.backupApiKeyEncrypted === 'string' ? parsed.backupApiKeyEncrypted : undefined,
      backupApiKey: typeof parsed.backupApiKey === 'string' ? parsed.backupApiKey : undefined,
      backupApiKeysEncrypted: Array.isArray(parsed.backupApiKeysEncrypted)
        ? parsed.backupApiKeysEncrypted.filter((x): x is string => typeof x === 'string' && x.length > 0)
        : undefined,
      backupApiKeys: Array.isArray(parsed.backupApiKeys)
        ? parsed.backupApiKeys.filter((x): x is string => typeof x === 'string' && x.trim().length > 0)
        : undefined,
      profile: typeof parsed.profile === 'string' ? parsed.profile : DEFAULTS.profile,
      profileName:
        typeof parsed.profileName === 'string' && parsed.profileName.trim()
          ? parsed.profileName.trim().slice(0, 40)
          : DEFAULTS.profileName,
      operatingMode:
        typeof parsed.operatingMode === 'string' && VALID_OPERATING_MODES.has(parsed.operatingMode)
          ? (parsed.operatingMode as AppOperatingMode)
          : DEFAULTS.operatingMode,
      model:
        typeof parsed.model === 'string' && parsed.model.trim() ? parsed.model.trim() : DEFAULTS.model,
      answerStyle:
        typeof parsed.answerStyle === 'string' && VALID_ANSWER_STYLES.has(parsed.answerStyle)
          ? (parsed.answerStyle as AutoFillAnswerStyle)
          : DEFAULTS.answerStyle,
      fillSpeed:
        typeof parsed.fillSpeed === 'string' && VALID_SPEEDS.has(parsed.fillSpeed)
          ? (parsed.fillSpeed as AutoFillSpeed)
          : DEFAULTS.fillSpeed,
      showFieldGlow:
        typeof parsed.showFieldGlow === 'boolean' ? parsed.showFieldGlow : DEFAULTS.showFieldGlow,
      autoScrollToField:
        typeof parsed.autoScrollToField === 'boolean'
          ? parsed.autoScrollToField
          : DEFAULTS.autoScrollToField,
      autoScrollFullPage:
        typeof parsed.autoScrollFullPage === 'boolean'
          ? parsed.autoScrollFullPage
          : DEFAULTS.autoScrollFullPage,
      theme:
        typeof parsed.theme === 'string' && VALID_THEMES.has(parsed.theme)
          ? (parsed.theme as AutoFillTheme)
          : DEFAULTS.theme,
      accent:
        typeof parsed.accent === 'string' && VALID_ACCENTS.has(parsed.accent)
          ? (parsed.accent as AutoFillAccent)
          : DEFAULTS.accent,
      overlayPosition:
        typeof parsed.overlayPosition === 'string' && VALID_OVERLAY_POS.has(parsed.overlayPosition)
          ? (parsed.overlayPosition as AutoFillOverlayPosition)
          : DEFAULTS.overlayPosition,
      hotkey:
        typeof parsed.hotkey === 'string' && parsed.hotkey.trim() ? parsed.hotkey : DEFAULTS.hotkey,
      keybinds: (() => {
        const merged: KeybindMap = { ...DEFAULT_KEYBINDS }
        const rawMap = parsed.keybinds as Partial<Record<KeybindActionId, unknown>> | undefined
        if (rawMap && typeof rawMap === 'object') {
          for (const id of KEYBIND_IDS) {
            const val = rawMap[id]
            if (typeof val === 'string' && val.trim()) merged[id] = val.trim()
          }
        }
        // Keep fillPage synced with legacy hotkey field if present
        if (typeof parsed.hotkey === 'string' && parsed.hotkey.trim() && !rawMap?.fillPage) {
          merged.fillPage = parsed.hotkey.trim()
        }
        return merged
      })(),
      stealthBookmarkLabel:
        typeof parsed.stealthBookmarkLabel === 'string' && parsed.stealthBookmarkLabel.trim()
          ? parsed.stealthBookmarkLabel.trim().slice(0, 36)
          : DEFAULTS.stealthBookmarkLabel,
      stealthBookmarkIcon: sanitizeIconDataUrl(parsed.stealthBookmarkIcon),
      portalSources: Array.isArray(parsed.portalSources)
        ? parsed.portalSources
            .filter(
              (s): s is PortalSource =>
                Boolean(s && typeof s === 'object' && typeof s.url === 'string' && /^https?:\/\//i.test(s.url))
            )
            .map((s) => ({
              id: typeof s.id === 'string' && s.id ? s.id : `src_${Math.random().toString(36).slice(2, 8)}`,
              name: typeof s.name === 'string' && s.name.trim() ? s.name.trim().slice(0, 48) : s.url,
              url: s.url.trim(),
              kind: VALID_SOURCE_KINDS.has(s.kind) ? s.kind : 'portal'
            }))
            .slice(0, 12)
        : [],
      portalHomeUrl:
        typeof parsed.portalHomeUrl === 'string' && /^https?:\/\//i.test(parsed.portalHomeUrl.trim())
          ? parsed.portalHomeUrl.trim()
          : DEFAULTS.portalHomeUrl,
      hideWindowWhileFilling:
        typeof parsed.hideWindowWhileFilling === 'boolean'
          ? parsed.hideWindowWhileFilling
          : DEFAULTS.hideWindowWhileFilling,
      engagementLogEnabled:
        typeof parsed.engagementLogEnabled === 'boolean' ? parsed.engagementLogEnabled : false,
      deadlineRemindersEnabled:
        typeof parsed.deadlineRemindersEnabled === 'boolean' ? parsed.deadlineRemindersEnabled : true,
      engagementInstallId:
        typeof parsed.engagementInstallId === 'string' && parsed.engagementInstallId.trim()
          ? parsed.engagementInstallId.trim().slice(0, 32)
          : undefined,
      engagementInstallIdCreatedAt:
        typeof parsed.engagementInstallIdCreatedAt === 'number'
          ? parsed.engagementInstallIdCreatedAt
          : undefined,
      listenerEnabled:
        typeof parsed.listenerEnabled === 'boolean' ? parsed.listenerEnabled : DEFAULTS.listenerEnabled,
      browserTransport:
        typeof parsed.browserTransport === 'string' && VALID_BROWSER_TRANSPORTS.has(parsed.browserTransport)
          ? (parsed.browserTransport as BrowserTransport)
          : DEFAULTS.browserTransport,
      defaultCompletionMode:
        typeof parsed.defaultCompletionMode === 'string' && VALID_DEFAULT_MODES.has(parsed.defaultCompletionMode)
          ? (parsed.defaultCompletionMode as DefaultCompletionMode)
          : DEFAULTS.defaultCompletionMode
    }
    return this.data
  }

  private persist(): void {
    if (!this.data) return
    const filePath = this.getFilePath()
    const tmpPath = `${filePath}.tmp`
    try {
      writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmpPath, filePath)
    } catch (error) {
      console.error('[AutoFill] Failed to write config.json:', error)
      throw new Error('Could not save config.json')
    }
  }

  getSettings(): AutoFillSettings {
    const {
      profile,
      profileName,
      operatingMode,
      model,
      answerStyle,
      fillSpeed,
      showFieldGlow,
      autoScrollToField,
      autoScrollFullPage,
      theme,
      accent,
      overlayPosition,
      hotkey,
      keybinds,
      stealthBookmarkLabel,
      stealthBookmarkIcon,
      portalSources,
      portalHomeUrl,
      hideWindowWhileFilling,
      engagementLogEnabled,
      deadlineRemindersEnabled,
      listenerEnabled,
      browserTransport,
      defaultCompletionMode
    } = this.load()
    return {
      profile,
      profileName,
      operatingMode,
      model,
      answerStyle,
      fillSpeed,
      showFieldGlow,
      autoScrollToField,
      autoScrollFullPage,
      theme,
      accent,
      overlayPosition,
      hotkey,
      keybinds: { ...keybinds },
      stealthBookmarkLabel,
      stealthBookmarkIcon,
      portalSources: portalSources.map((s) => ({ ...s })),
      portalHomeUrl,
      hideWindowWhileFilling,
      engagementLogEnabled: Boolean(engagementLogEnabled),
      deadlineRemindersEnabled: deadlineRemindersEnabled !== false,
      listenerEnabled,
      browserTransport,
      defaultCompletionMode
    }
  }

  /**
   * 30-day rotating anonymous install ID for the opt-in local engagement log.
   * Never linked to user identity, auth, or school URLs.
   */
  getRotatingEngagementInstallId(now = Date.now()): string {
    const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000
    const current = this.load()
    const createdAt = current.engagementInstallIdCreatedAt ?? 0
    if (
      current.engagementInstallId &&
      createdAt > 0 &&
      now - createdAt >= 0 &&
      now - createdAt < THIRTY_DAYS_MS
    ) {
      return current.engagementInstallId
    }
    const fresh = randomBytes(8).toString('hex')
    this.data = {
      ...current,
      engagementInstallId: fresh,
      engagementInstallIdCreatedAt: now
    }
    this.persist()
    return fresh
  }

  update(patch: Partial<AutoFillSettings>): AutoFillSettings {
    const current = this.load()
    const nextPatch = { ...patch }
    if ('stealthBookmarkIcon' in nextPatch) {
      nextPatch.stealthBookmarkIcon = sanitizeIconDataUrl(nextPatch.stealthBookmarkIcon)
    }
    if (typeof nextPatch.stealthBookmarkLabel === 'string') {
      const cleaned = nextPatch.stealthBookmarkLabel.trim().slice(0, 36)
      nextPatch.stealthBookmarkLabel = cleaned || DEFAULTS.stealthBookmarkLabel
    }
    if ('portalHomeUrl' in nextPatch) {
      const trimmed = typeof nextPatch.portalHomeUrl === 'string' ? nextPatch.portalHomeUrl.trim() : ''
      if (!trimmed || /^https?:\/\//i.test(trimmed)) {
        nextPatch.portalHomeUrl = trimmed
      } else {
        delete nextPatch.portalHomeUrl
      }
    }
    if ('browserTransport' in nextPatch && !VALID_BROWSER_TRANSPORTS.has(String(nextPatch.browserTransport))) {
      delete nextPatch.browserTransport
    }
    if ('defaultCompletionMode' in nextPatch && !VALID_DEFAULT_MODES.has(String(nextPatch.defaultCompletionMode))) {
      delete nextPatch.defaultCompletionMode
    }
    if (nextPatch.keybinds) {
      nextPatch.keybinds = { ...current.keybinds, ...nextPatch.keybinds }
      nextPatch.hotkey = nextPatch.keybinds.fillPage
    } else if (nextPatch.hotkey) {
      nextPatch.keybinds = { ...current.keybinds, fillPage: nextPatch.hotkey }
    }
    this.data = { ...current, ...nextPatch }
    this.persist()
    return this.getSettings()
  }

  /** Key saved in config.json, falling back to GEMINI_API_KEY from .env */
  getApiKey(): { key: string; source: AutoFillApiKeySource } {
    const stored = this.readStoredApiKey()
    if (stored) return { key: stored, source: 'config' }
    if (this.envApiKey) return { key: this.envApiKey, source: 'env' }
    return { key: '', source: 'none' }
  }

  setApiKey(rawKey: string): void {
    const key = rawKey.trim()
    const current = this.load()
    if (!key) {
      this.data = { ...current, geminiApiKeyEncrypted: undefined, geminiApiKey: undefined }
    } else if (safeStorage.isEncryptionAvailable()) {
      this.data = {
        ...current,
        geminiApiKeyEncrypted: safeStorage.encryptString(key).toString('base64'),
        geminiApiKey: undefined
      }
    } else {
      this.data = { ...current, geminiApiKeyEncrypted: undefined, geminiApiKey: key }
    }
    this.cachedApiKey = key || null
    this.persist()
  }

  private readStoredApiKey(): string {
    if (this.cachedApiKey !== null) return this.cachedApiKey
    const { geminiApiKeyEncrypted, geminiApiKey } = this.load()

    let key = ''
    if (geminiApiKeyEncrypted && safeStorage.isEncryptionAvailable()) {
      try {
        key = safeStorage.decryptString(Buffer.from(geminiApiKeyEncrypted, 'base64'))
      } catch (error) {
        console.warn('[AutoFill] Could not decrypt saved API key:', error)
      }
    } else if (geminiApiKey) {
      key = geminiApiKey
    }

    this.cachedApiKey = key
    return key
  }

  getBackupApiKey(): { key: string; source: AutoFillApiKeySource } {
    const pool = this.getBackupApiKeys()
    if (pool.length > 0) return pool[0]
    return { key: '', source: 'none' }
  }

  /**
   * Returns the full ordered failover key pool (stored keys first, then optional env backup keys),
   * deduplicated and capped at 5 failover keys (+ primary = up to 6 total keys).
   */
  getBackupApiKeys(): Array<{ key: string; source: AutoFillApiKeySource }> {
    const out: Array<{ key: string; source: AutoFillApiKeySource }> = []
    const seen = new Set<string>()
    const add = (k: string, source: AutoFillApiKeySource): void => {
      const trimmed = k.trim()
      if (!trimmed || seen.has(trimmed)) return
      seen.add(trimmed)
      out.push({ key: trimmed, source })
    }
    for (const stored of this.readStoredBackupApiKeys()) {
      add(stored, 'config')
    }
    const envRaw = [process.env.BACKUP_API_KEY || '', process.env.OPENROUTER_API_KEY || ''].join('\n')
    for (const token of envRaw.split(/[\r\n,]+/)) {
      if (token.trim()) add(token.trim(), 'env')
    }
    return out.slice(0, 5)
  }

  /** Appends one or more newline/comma-separated failover keys to the encrypted pool (max 5). */
  addBackupApiKeys(rawInput: string): void {
    const incoming = rawInput
      .split(/[\r\n,;\s]+/)
      .map((s) => s.trim())
      .filter((s) => s.length >= 8)
    if (incoming.length === 0) return
    const primary = this.getApiKey().key.trim()
    const existing = this.readStoredBackupApiKeys()
    const merged: string[] = []
    const seen = new Set<string>(primary ? [primary] : [])
    for (const k of [...existing, ...incoming]) {
      if (!k || seen.has(k)) continue
      seen.add(k)
      merged.push(k)
      if (merged.length >= 5) break
    }
    this.writeStoredBackupApiKeys(merged)
  }

  /** Removes a stored failover key by its 0-based index in the saved list. */
  removeBackupApiKey(index: number): void {
    const existing = this.readStoredBackupApiKeys()
    if (index < 0 || index >= existing.length) return
    const next = existing.filter((_, i) => i !== index)
    this.writeStoredBackupApiKeys(next)
  }

  setBackupApiKey(rawKey: string): void {
    const key = rawKey.trim()
    if (!key) {
      this.writeStoredBackupApiKeys([])
      return
    }
    this.addBackupApiKeys(key)
  }

  private writeStoredBackupApiKeys(keys: string[]): void {
    const current = this.load()
    const clean = keys.map((k) => k.trim()).filter(Boolean).slice(0, 5)
    if (clean.length === 0) {
      this.data = {
        ...current,
        backupApiKeyEncrypted: undefined,
        backupApiKey: undefined,
        backupApiKeysEncrypted: undefined,
        backupApiKeys: undefined
      }
    } else if (safeStorage.isEncryptionAvailable()) {
      const enc = clean.map((k) => safeStorage.encryptString(k).toString('base64'))
      this.data = {
        ...current,
        backupApiKeyEncrypted: enc[0],
        backupApiKey: undefined,
        backupApiKeysEncrypted: enc,
        backupApiKeys: undefined
      }
    } else {
      this.data = {
        ...current,
        backupApiKeyEncrypted: undefined,
        backupApiKey: clean[0],
        backupApiKeysEncrypted: undefined,
        backupApiKeys: clean
      }
    }
    this.cachedBackupApiKeys = clean
    this.persist()
  }

  private readStoredBackupApiKeys(): string[] {
    if (this.cachedBackupApiKeys !== null) return this.cachedBackupApiKeys
    const { backupApiKeysEncrypted, backupApiKeys, backupApiKeyEncrypted, backupApiKey } = this.load()
    const out: string[] = []
    const seen = new Set<string>()
    const push = (k: string): void => {
      const t = k.trim()
      if (!t || seen.has(t)) return
      seen.add(t)
      out.push(t)
    }
    const encList = backupApiKeysEncrypted?.length
      ? backupApiKeysEncrypted
      : backupApiKeyEncrypted
        ? [backupApiKeyEncrypted]
        : []
    if (encList.length > 0 && safeStorage.isEncryptionAvailable()) {
      for (const blob of encList) {
        try {
          push(safeStorage.decryptString(Buffer.from(blob, 'base64')))
        } catch (error) {
          console.warn('[AutoFill] Could not decrypt saved backup API key:', error)
        }
      }
    } else {
      const plainList = backupApiKeys?.length ? backupApiKeys : backupApiKey ? [backupApiKey] : []
      for (const k of plainList) push(k)
    }
    this.cachedBackupApiKeys = out
    return out
  }
}

export function maskApiKey(key: string): string {
  if (!key) return ''
  if (key.length <= 8) return '••••'
  return `${key.slice(0, 4)}…${key.slice(-4)}`
}
