import { useEffect, useRef, useState } from 'react'
import type React from 'react'
import {
  DEFAULT_COMPLETION_MODE_CHOICES,
  PORTAL_COMPLETION_MODES,
  type AppOperatingMode,
  type AutoFillAnswerStyle,
  type AutoFillLogEntry,
  type AutoFillOptionsPatch,
  type AutoFillOverlayPosition,
  type AutoFillPermissions,
  type AutoFillRunRecord,
  type AutoFillSpeed,
  type AutoFillState,
  type AutoFillTheme,
  type DefaultCompletionMode,
  type PortalMissionPlan,
  type PortalPacingMode
} from '@copilot/shared'
import {
  PACING_META,
  formatTime,
  type KeybindMeta,
  type SettingsSection
} from '../constants'
import { SchoolSignInCard } from '../components/SchoolSignInCard'
import { UpdatesHelpCard } from '../components/UpdatesHelpCard'
import { ChoiceCard, Chip, Segmented, ToggleSwitch } from '../components/UiPrimitives'
import { isItemDone, laneOf } from '../today-model'

export interface SettingsTabProps {
  state: AutoFillState
  mission: PortalMissionPlan | null
  setMission: (m: PortalMissionPlan | null) => void
  busy: boolean
  isMac: boolean
  history: AutoFillRunRecord[]
  logs: AutoFillLogEntry[]
  setLogs: React.Dispatch<React.SetStateAction<AutoFillLogEntry[]>>
  permissions: AutoFillPermissions | null
  /** A request to show one group (from a button elsewhere); `n` makes each request new */
  focus: { section: SettingsSection; n: number } | null
  showKey: boolean
  setShowKey: React.Dispatch<React.SetStateAction<boolean>>
  apiKeyDraft: string
  setApiKeyDraft: (v: string) => void
  apiKeyBusy: boolean
  saveApiKey: () => Promise<void>
  removeApiKey: () => Promise<void>
  patchOptions: (patch: AutoFillOptionsPatch) => Promise<void>
  applyState: (next: AutoFillState) => void
  deepCourses: boolean
  setDeepCourses: (v: boolean) => void
  listenerBusy: boolean
  toggleListener: () => Promise<void>
  keybindQuery: string
  setKeybindQuery: (v: string) => void
  hasAnyCustomKeybind: boolean
  handleResetAllKeybinds: () => Promise<void>
  filteredKeybinds: KeybindMeta[]
  renderKeybindRow: (row: KeybindMeta) => React.JSX.Element
  profileNameDraft: string
  setProfileNameDraft: (v: string) => void
  saveProfileName: () => Promise<void>
  fillShortcutText: string
  expandedRunId: number | null
  setExpandedRunId: (id: number | null) => void
  logRef: React.RefObject<HTMLDivElement | null>
  stickToBottom: React.MutableRefObject<boolean>
  openVoice: () => void
  actionError: string
}

/** The three ways the app can go, as the student chooses them (Step by step stays a per-task choice on Home) */
const MODE_CHOICES: readonly DefaultCompletionMode[] = DEFAULT_COMPLETION_MODE_CHOICES

const THEMES: Array<{ id: AutoFillTheme; label: string; desc: string; bg: string; card: string; side: string }> = [
  { id: 'light', label: 'Light', desc: 'Daytime', bg: '#f4f7f6', card: '#ffffff', side: '#ffffff' },
  { id: 'dark', label: 'Dark', desc: 'Soft dark', bg: '#0e1413', card: '#1c2625', side: '#151d1c' },
  { id: 'system', label: 'System', desc: 'Follows your computer', bg: 'linear-gradient(135deg, #f4f7f6 50%, #0e1413 50%)', card: '#8fa09d', side: 'transparent' }
]
/** An older settings file may hold 'midnight': it shows as Dark */
const shownTheme = (t: AutoFillTheme): AutoFillTheme => (t === 'midnight' ? 'dark' : t)

export function SettingsTab({
  state,
  mission,
  setMission,
  busy,
  isMac,
  history,
  logs,
  setLogs,
  permissions,
  focus,
  showKey,
  setShowKey,
  apiKeyDraft,
  setApiKeyDraft,
  apiKeyBusy,
  saveApiKey,
  removeApiKey,
  patchOptions,
  applyState,
  deepCourses,
  setDeepCourses,
  listenerBusy,
  toggleListener,
  keybindQuery,
  setKeybindQuery,
  hasAnyCustomKeybind,
  handleResetAllKeybinds,
  filteredKeybinds,
  renderKeybindRow,
  profileNameDraft,
  setProfileNameDraft,
  saveProfileName,
  fillShortcutText,
  expandedRunId,
  setExpandedRunId,
  logRef,
  stickToBottom,
  openVoice,
  actionError
}: SettingsTabProps): React.JSX.Element {
  const api = window.autofillApi!
  const [backupDraft, setBackupDraft] = useState('')
  const [backupBusy, setBackupBusy] = useState(false)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const handledFocusRef = useRef<number | null>(null)

  useEffect(() => {
    if (!focus || handledFocusRef.current === focus.n) return
    handledFocusRef.current = focus.n
    if (focus.section === 'advanced') setAdvancedOpen(true)
    // The school section is the top of the page: show the page from its heading
    const id =
      focus.section === 'advanced' ? 'settings-ai' : focus.section === 'school' ? 'settings-top' : focus.section === 'writing' ? 'settings-modes' : `settings-${focus.section}`
    const t = setTimeout(() => {
      const el = document.getElementById(id)
      // The top of the page scrolls the whole pane back, padding included
      if (id === 'settings-top') el?.closest('.dash-content')?.scrollTo({ top: 0, behavior: 'smooth' })
      else el?.scrollIntoView({ block: 'start', behavior: 'smooth' })
      // The keyboard goes where the page went
      const heading = el?.querySelector<HTMLElement>('h1, h2, h3')
      heading?.setAttribute('tabindex', '-1')
      heading?.focus({ preventScroll: true })
    }, 60)
    return () => clearTimeout(t)
  }, [focus])

  const [backupFeedback, setBackupFeedback] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [showBackupKey, setShowBackupKey] = useState(false)

  const saveBackupKey = async (): Promise<void> => {
    const trimmed = backupDraft.trim()
    if (!trimmed) return
    const prevCount = state.backupApiKeys?.length ?? 0
    setBackupBusy(true)
    setBackupFeedback(null)
    try {
      const next = await api.addBackupApiKey(trimmed)
      applyState(next)
      const nextCount = next.backupApiKeys?.length ?? 0
      if (nextCount > prevCount) {
        const added = nextCount - prevCount
        setBackupDraft('')
        setBackupFeedback({ tone: 'ok', text: `Added ${added} spare key${added === 1 ? '' : 's'}.` })
      } else {
        setBackupFeedback({
          tone: 'err',
          text:
            prevCount >= 5
              ? 'You already have 5 spare keys. Remove one first.'
              : 'The key was not added. It may be too short or already saved.'
        })
      }
    } catch {
      setBackupFeedback({ tone: 'err', text: 'Could not save the spare key.' })
    } finally {
      setBackupBusy(false)
    }
  }

  const removeBackupKeyAt = async (index: number): Promise<void> => {
    setBackupBusy(true)
    try {
      applyState(await api.removeBackupApiKey(index))
    } finally {
      setBackupBusy(false)
    }
  }

  const removeAllBackupKeys = async (): Promise<void> => {
    setBackupBusy(true)
    try {
      applyState(await api.clearBackupApiKey())
    } finally {
      setBackupBusy(false)
    }
  }

  // How far the app goes: the saved choice new work starts in, also given to the fill-in tasks on the list
  const fillTasks = (mission?.items ?? []).filter(
    (i) => i.bucket === 'task' && !isItemDone(i) && Boolean(i.url) && laneOf(i) === 'fillable'
  )
  const currentMode: DefaultCompletionMode = state.defaultCompletionMode
  const differing = fillTasks.filter((i) => i.completionMode !== currentMode).length
  const runActive = mission?.status === 'running' || mission?.status === 'paused'
  const applyMode = async (mode: DefaultCompletionMode): Promise<void> => {
    await patchOptions({ defaultCompletionMode: mode })
    if (fillTasks.length === 0) return
    setMission(await api.bulkUpdateMissionItems(fillTasks.map((i) => i.id), { completionMode: mode }))
  }

  const voice = state.writingVoice
  const voiceLine =
    voice.strength === 'off'
      ? 'Off — drafts use a plain student voice'
      : `${voice.strength === 'match' ? 'Matches your voice' : 'A light touch of your voice'} · ${
          voice.samples.length + (voice.learning?.samples.length ?? 0)
        } writing sample${voice.samples.length + (voice.learning?.samples.length ?? 0) === 1 ? '' : 's'}`

  const statusBarPos: AutoFillOverlayPosition =
    !state.overlayVisible || state.overlayPosition === 'off' ? 'off' : state.overlayPosition

  return (
    <div className="dash-page v2-page settings-page" id="settings-top">
      <header className="dash-page-head">
        <div>
          <h1>Settings</h1>
          <p>Your school, how far the app goes, how it looks and what it tells you. Everything else is under Advanced.</p>
        </div>
      </header>

      <div className="settings-grid">
        {/* School and sign-in ------------------------------------------------ */}
        <section className="bento-card settings-card" id="settings-school" aria-labelledby="settings-school-title">
          <div className="bento-card-head">
            <div>
              <h2 className="bento-card-title" id="settings-school-title">
                School &amp; sign-in
              </h2>
              <p className="bento-card-sub">Where the app finds your work</p>
            </div>
          </div>
          <SchoolSignInCard state={state} patchOptions={patchOptions} applyState={applyState} />
          {permissions && (permissions.screen !== 'granted' || !permissions.accessibility) && (
            <div className="row-list">
              {permissions.screen !== 'granted' && (
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Allow Screen Recording</span>
                    <small>Lets the app read charts, pictures and pages that aren’t text</small>
                  </div>
                  <button type="button" className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('screen')}>
                    Open {isMac ? 'System Settings' : 'Settings'}
                  </button>
                </div>
              )}
              {!permissions.accessibility && (
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Allow Accessibility</span>
                    <small>Lets the app type on pages that block it otherwise</small>
                  </div>
                  <button type="button" className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('accessibility')}>
                    Open {isMac ? 'System Settings' : 'Settings'}
                  </button>
                </div>
              )}
            </div>
          )}
        </section>

        {/* New homework starts on ------------------------------------------------ */}
        <section className="bento-card settings-card" id="settings-modes" aria-labelledby="settings-modes-title">
          <div className="bento-card-head">
            <div>
              <h2 className="bento-card-title" id="settings-modes-title">
                New homework starts on
              </h2>
              <p className="bento-card-sub">
                For everything the app finds from now on
                {fillTasks.length > 0 ? ` and the ${fillTasks.length} fill-in task${fillTasks.length === 1 ? '' : 's'} on your list` : ''}.
                You can still change one task at a time on Homework.
              </p>
            </div>
          </div>
          <div className="mode-choice" role="radiogroup" aria-label="How far the app goes">
            {MODE_CHOICES.map((mode) => {
              const meta = PORTAL_COMPLETION_MODES.find((m) => m.value === mode)!
              const active = currentMode === mode
              return (
                <ChoiceCard
                  key={mode}
                  checked={active}
                  disabled={runActive}
                  title={meta.label}
                  badge={mode === 'fill-and-review' ? <Chip>Recommended</Chip> : undefined}
                  onChoose={() => void applyMode(mode)}
                >
                  {meta.description}
                </ChoiceCard>
              )
            })}
          </div>
          {currentMode === 'fill-and-submit' && (
            <p className="af-hint">
              {state.submitOff
                ? 'This is a test build: nothing is ever sent. Submit for me tasks run as Review first.'
                : 'When you press Start, the app asks once before it submits anything, and names the tasks.'}
            </p>
          )}
          {differing > 0 && (
            <p className="af-hint">
              {differing} task{differing === 1 ? '' : 's'} on your list {differing === 1 ? 'uses' : 'use'} a different setting, chosen on Home.
            </p>
          )}

          <div className="row-list">
            <div className="af-row">
              <div className="af-row-label">
                <span>Answers</span>
                <small>Fast suits everyday homework. Thorough takes longer on hard, multi-step problems.</small>
              </div>
              <Segmented<'turbo' | 'deep'>
                label="Answers"
                value={state.model.toLowerCase().includes('lite') ? 'turbo' : 'deep'}
                onChange={(v) => void patchOptions({ model: v === 'turbo' ? 'gemini-3.5-flash-lite' : 'gemini-3.5-flash' })}
                options={[
                  { value: 'turbo', label: 'Fast' },
                  { value: 'deep', label: 'Thorough' }
                ]}
              />
            </div>
            <div className="af-row">
              <div className="af-row-label">
                <span>Pace</span>
                <small>
                  {mission
                    ? PACING_META[mission.pacingMode].hint
                    : 'How quickly the app moves through your tasks. You can choose once it has found your work.'}
                </small>
              </div>
              <Segmented<PortalPacingMode>
                label="Pace"
                value={mission?.pacingMode ?? 'balanced'}
                disabled={!mission || runActive}
                onChange={(v) => void api.setMissionPacing(v).then(setMission)}
                options={(['human', 'balanced', 'express'] as PortalPacingMode[]).map((p) => ({
                  value: p,
                  label: PACING_META[p].label,
                  title: PACING_META[p].hint
                }))}
              />
            </div>
            <div className="af-row" id="settings-writing">
              <div className="af-row-label">
                <span>Written answers</span>
                <small>Length and tone for short answers and essays</small>
              </div>
              <select
                className="af-select"
                aria-label="Written answers"
                value={state.answerStyle}
                disabled={busy}
                onChange={(e) => void patchOptions({ answerStyle: e.target.value as AutoFillAnswerStyle })}
              >
                <option value="concise">Short and direct</option>
                <option value="match-page">Match what the question asks</option>
                <option value="detailed">Detailed, with explanation</option>
              </select>
            </div>
            <div className="af-row">
              <div className="af-row-label">
                <span>My voice</span>
                <small>{voiceLine}</small>
              </div>
              <button type="button" className="af-btn af-btn--sm" onClick={openVoice}>
                Set up my voice
              </button>
            </div>
          </div>
        </section>

        {/* Appearance ------------------------------------------------------------- */}
        <section className="bento-card settings-card" id="settings-appearance" aria-labelledby="settings-appearance-title">
          <div className="bento-card-head">
            <div>
              <h2 className="bento-card-title" id="settings-appearance-title">
                Appearance
              </h2>
              <p className="bento-card-sub">Light, Dark, or follow your computer</p>
            </div>
          </div>
          <div className="theme-grid" role="radiogroup" aria-label="Theme">
            {THEMES.map((t) => (
              <button
                key={t.id}
                type="button"
                role="radio"
                aria-checked={shownTheme(state.theme) === t.id}
                className={`theme-card ${shownTheme(state.theme) === t.id ? 'is-active' : ''}`}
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
          <div className="row-list">
            <div className="af-row">
              <div className="af-row-label">
                <span>Your name</span>
                <small>Shown at the top of the sidebar</small>
              </div>
              <input
                className="af-input af-input--narrow"
                aria-label="Your name"
                value={profileNameDraft}
                maxLength={40}
                onChange={(e) => setProfileNameDraft(e.target.value)}
                onBlur={() => void saveProfileName()}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
              />
            </div>
          </div>
        </section>

        {/* Notifications and privacy ------------------------------------------- */}
        <section className="bento-card settings-card" id="settings-privacy" aria-labelledby="settings-privacy-title">
          <div className="bento-card-head">
            <div>
              <h2 className="bento-card-title" id="settings-privacy-title">
                Notifications &amp; privacy
              </h2>
              <p className="bento-card-sub">What the app tells you, and what it keeps on this computer</p>
            </div>
          </div>
          <div className="row-list">
            <div className="af-row">
              <div className="af-row-label">
                <span>What leaves this computer</span>
                <small>
                  Your courses, answers, notes, writing samples and history are saved on this computer. For a task, its
                  page, the course material it needs, your pinned notes and your writing samples can go to the AI service
                  that writes the answer, and with Stealth, so can pictures of your screen. When a task asks for outside
                  sources, or the Study page looks for them in the background, only topic words go to open public
                  databases (OpenAlex, Wikipedia, MIT OpenCourseWare), and the app opens each link it finds
                  (OpenStax, MIT OpenCourseWare, Wikipedia, open-paper sites) to check it works. The app asks
                  GitHub for the newest version number each time it starts. Your school password never leaves the
                  sign-in page, and a problem report goes only where you send it.
                </small>
              </div>
            </div>
            <div className="af-row">
              <div className="af-row-label">
                <span>Deadline reminders</span>
                <small>Notify 24 hours and 3 hours before an unstarted task is due</small>
              </div>
              <ToggleSwitch
                label="Deadline reminders"
                checked={state.deadlineRemindersEnabled !== false}
                onChange={(v) => void patchOptions({ deadlineRemindersEnabled: v })}
              />
            </div>
            <div className="af-row">
              <div className="af-row-label">
                <span>Local engagement log</span>
                <small>
                  Off by default. Saves anonymous task counts, revision tags, and timing locally on this computer
                  (never coursework, prompts, names, or school URLs; nothing is sent online).
                </small>
              </div>
              <div className="af-inline-compact">
                {(state.engagementLogCount ?? 0) > 0 && (
                  <button
                    type="button"
                    className="af-btn af-btn--quiet af-btn--sm"
                    onClick={() => void api.clearEngagementLog().then(applyState)}
                  >
                    Clear local log ({state.engagementLogCount})
                  </button>
                )}
                <ToggleSwitch
                  label="Local engagement log"
                  checked={Boolean(state.engagementLogEnabled)}
                  onChange={(v) => void patchOptions({ engagementLogEnabled: v })}
                />
              </div>
            </div>
          </div>
        </section>

        <UpdatesHelpCard />
      </div>

      {/* 4 · Advanced (closed by default) ------------------------------------- */}
      <section className="bento-card settings-advanced" id="settings-advanced">
        <button
          type="button"
          className="advanced-toggle"
          aria-expanded={advancedOpen}
          aria-controls="settings-advanced-body"
          onClick={() => setAdvancedOpen((v) => !v)}
        >
          <span className="chev" aria-hidden="true">
            {advancedOpen ? '▾' : '▸'}
          </span>
          Advanced
        </button>
        {!advancedOpen && (
          <p className="section-intro">Your AI key, shortcuts, on-screen behaviour, saved memory and history.</p>
        )}

        {advancedOpen && (
          <div id="settings-advanced-body" className="section settings-advanced-body">
            {/* AI connection */}
            <div className="section" id="settings-ai">
              <div className="section-head">
                <h3 className="section-sub">AI</h3>
                {state.apiKey.source !== 'none' && (
                  <Chip tone="ok">
                    Connected · {state.apiKey.hint}
                  </Chip>
                )}
              </div>
              <div className="row-list">
                <div className="row-block">
                  <div className="af-row-label">
                    <span>AI key</span>
                    <small>The key that lets the AI read and write for the app. A free one from Google works; keys from other AI services work too.</small>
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
                      aria-label="AI key"
                      placeholder={state.apiKey.source === 'none' ? 'Paste your AI key' : 'Paste a new key to replace it'}
                      value={apiKeyDraft}
                      onChange={(e) => setApiKeyDraft(e.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                    <button type="button" className="af-btn af-btn--quiet" onClick={() => setShowKey((v) => !v)}>
                      {showKey ? 'Hide' : 'Show'}
                    </button>
                    <button type="submit" className="af-btn" disabled={apiKeyBusy || !apiKeyDraft.trim()}>
                      {apiKeyBusy ? 'Saving…' : 'Save'}
                    </button>
                  </form>
                  {state.apiKey.source === 'config' && (
                    <p className="af-hint">
                      Kept encrypted on this computer.{' '}
                      <button type="button" className="af-link" onClick={() => void removeApiKey()} disabled={apiKeyBusy}>
                        Remove saved key
                      </button>
                    </p>
                  )}
                </div>
                <div className="row-block">
                  <div className="af-row">
                    <div className="af-row-label">
                      <span>Spare keys</span>
                      <small>
                        Optional (up to 5 extra keys). When one key runs out for now, the app switches to the next spare key instead of pausing.
                      </small>
                    </div>
                    <span className="af-muted">
                      {(state.backupApiKeys?.length ?? 0) > 0
                        ? `${state.backupApiKeys!.length} saved`
                        : 'None'}
                    </span>
                  </div>
                  {(state.backupApiKeys?.length ?? 0) > 0 && (
                    <div className="af-key-pool" style={{ display: 'flex', flexDirection: 'column', gap: '6px', marginTop: '6px' }}>
                      {state.backupApiKeys!.map((entry) => (
                        <div key={`${entry.index}-${entry.hint}`} className="af-row" style={{ padding: '4px 0' }}>
                          <span className="af-muted">
                            <strong>Spare key {entry.index + 1}</strong> · <code>{entry.hint}</code>
                            {entry.source === 'env' ? ' (set by your computer)' : ''}
                          </span>
                          {entry.source === 'config' && (
                            <button
                              type="button"
                              className="af-btn af-btn--quiet af-btn--sm"
                              onClick={() => void removeBackupKeyAt(entry.index)}
                              disabled={backupBusy}
                            >
                              Remove
                            </button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                  {(state.backupApiKeys?.length ?? 0) < 5 && (
                    <form
                      className="af-inline"
                      onSubmit={(e) => {
                        e.preventDefault()
                        void saveBackupKey()
                      }}
                    >
                      <input
                        className="af-input"
                        type={showBackupKey ? 'text' : 'password'}
                        aria-label="Add spare key"
                        placeholder="Paste a spare key (or several, separated by commas)"
                        value={backupDraft}
                        onChange={(e) => {
                          setBackupDraft(e.target.value)
                          if (backupFeedback) setBackupFeedback(null)
                        }}
                        autoComplete="off"
                        spellCheck={false}
                      />
                      <button
                        type="button"
                        className="af-btn af-btn--quiet"
                        onClick={() => setShowBackupKey((v) => !v)}
                      >
                        {showBackupKey ? 'Hide' : 'Show'}
                      </button>
                      <button type="submit" className="af-btn" disabled={backupBusy || !backupDraft.trim()}>
                        {backupBusy ? 'Adding…' : 'Add key'}
                      </button>
                    </form>
                  )}
                  {backupFeedback && (
                    <p className={backupFeedback.tone === 'err' ? 'af-error' : 'af-hint'} role="status">
                      {backupFeedback.text}
                    </p>
                  )}
                  {(state.backupApiKeys?.filter((k) => k.source === 'config').length ?? 0) > 1 && (
                    <p className="af-hint">
                      <button type="button" className="af-link" onClick={() => void removeAllBackupKeys()} disabled={backupBusy}>
                        Remove all saved spare keys
                      </button>
                    </p>
                  )}
                </div>
              </div>
            </div>

            {/* Shortcuts */}
            <div className="section" id="settings-shortcuts">
              <div className="section-head">
                <h3 className="section-sub">Shortcuts</h3>
                <div className="kb-head-actions">
                  <input
                    className="af-input af-select--sm kb-search"
                    aria-label="Filter shortcuts"
                    placeholder="Filter shortcuts"
                    value={keybindQuery}
                    onChange={(e) => setKeybindQuery(e.target.value)}
                  />
                  {hasAnyCustomKeybind && (
                    <button className="af-btn af-btn--quiet af-btn--sm" onClick={() => void handleResetAllKeybinds()} disabled={busy}>
                      Reset all
                    </button>
                  )}
                </div>
              </div>
              <div className="row-list">
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Fill-this-page shortcut ({fillShortcutText})</span>
                    <small>Press it on any homework page to fill that page, or to stop the app</small>
                  </div>
                  <ToggleSwitch
                    label="Fill-this-page shortcut"
                    checked={state.listening}
                    disabled={listenerBusy || (!state.listening && state.apiKey.source === 'none')}
                    onChange={() => void toggleListener()}
                  />
                </div>
                {actionError && (
                  <div className="row-block">
                    <p className="af-error">{actionError}</p>
                  </div>
                )}
                {filteredKeybinds.some((r) => r.group === 'assignment') && (
                  <div className="row-block">
                    <span className="section-sub">AutoFill Desk</span>
                    <div className="kb-list">{filteredKeybinds.filter((r) => r.group === 'assignment').map(renderKeybindRow)}</div>
                  </div>
                )}
                {filteredKeybinds.some((r) => r.group === 'stealth') && (
                  <div className="row-block">
                    <span className="section-sub">Stealth Assistant &amp; App</span>
                    <div className="kb-list">{filteredKeybinds.filter((r) => r.group === 'stealth').map(renderKeybindRow)}</div>
                  </div>
                )}
              </div>
              <p className="af-hint">
                Use any combination with <code>{isMac ? '⌘ / ⌃ / ⌥' : 'Ctrl / Alt'}</code> or a function key (<code>F2</code>–
                <code>F10</code>, <code>F12</code>). System keys such as Copy, Paste, Close Tab and Quit stay protected.
              </p>
            </div>

            {/* On-screen behaviour */}
            <div className="section" id="settings-screen">
              <div className="section-head">
                <h3 className="section-sub">On-screen behaviour</h3>
              </div>
              <div className="row-list">
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Operating mode</span>
                    <small>Show Workspace Status Bar, Stealth Bookmark, or both together</small>
                  </div>
                  <div className="seg-control">
                    {(['assignment', 'stealth', 'both'] as AppOperatingMode[]).map((m) => (
                      <button
                        key={m}
                        type="button"
                        className={`seg-btn ${state.operatingMode === m ? 'is-active' : ''}`}
                        onClick={() => void patchOptions({ operatingMode: m })}
                      >
                        {m === 'assignment' ? 'Workspace' : m === 'stealth' ? 'Stealth' : 'Both'}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Status bar</span>
                    <small>
                      {state.operatingMode === 'stealth'
                        ? 'Hidden while in Stealth-only mode — switch to Workspace or Both to show it.'
                        : 'The small bar over your browser that shows what the app is doing, with a Stop button'}
                    </small>
                  </div>
                  <Segmented<AutoFillOverlayPosition>
                    label="Status bar"
                    value={statusBarPos}
                    disabled={state.operatingMode === 'stealth'}
                    onChange={(pos) => void patchOptions({ overlayPosition: pos })}
                    options={[
                      { value: 'bottom-center', label: 'Bottom' },
                      { value: 'top-right', label: 'Top right' },
                      { value: 'off', label: 'Hidden' }
                    ]}
                  />
                </div>
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Typing on the page</span>
                    <small>Whether answers appear letter by letter or all at once</small>
                  </div>
                  <Segmented<AutoFillSpeed>
                    label="Typing on the page"
                    value={state.fillSpeed}
                    disabled={busy}
                    onChange={(spd) => void patchOptions({ fillSpeed: spd })}
                    options={[
                      { value: 'smooth', label: 'Smooth' },
                      { value: 'fast', label: 'Fast' },
                      { value: 'instant', label: 'Instant' }
                    ]}
                  />
                </div>
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Highlight the question being answered</span>
                    <small>An outline while typing, green once saved</small>
                  </div>
                  <ToggleSwitch
                    label="Highlight the question being answered"
                    checked={state.showFieldGlow}
                    onChange={(v) => void patchOptions({ showFieldGlow: v })}
                  />
                </div>
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Follow along</span>
                    <small>Scrolls to each question as it is answered</small>
                  </div>
                  <ToggleSwitch
                    label="Follow along"
                    checked={state.autoScrollToField}
                    onChange={(v) => void patchOptions({ autoScrollToField: v })}
                  />
                </div>
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Scroll long pages while reading them</span>
                    <small>Moves down a long page when it has to be read as a picture</small>
                  </div>
                  <ToggleSwitch
                    label="Scroll long pages while reading them"
                    checked={state.autoScrollFullPage}
                    onChange={(v) => void patchOptions({ autoScrollFullPage: v })}
                  />
                </div>
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Step aside while reading the screen</span>
                    <small>Hides this window for a moment when the app reads a page as a picture</small>
                  </div>
                  <ToggleSwitch
                    label="Step aside while reading the screen"
                    checked={state.hideWindowWhileFilling}
                    onChange={(v) => void patchOptions({ hideWindowWhileFilling: v })}
                  />
                </div>
              </div>
            </div>

            {/* Memory */}
            <div className="section" id="settings-memory">
              <div className="section-head">
                <h3 className="section-sub">Memory</h3>
              </div>
              <div className="row-list">
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Look behind tabs when reading the open tab</span>
                    <small>Opens a page’s hidden tabs too, so less is missed.</small>
                  </div>
                  <ToggleSwitch label="Look behind tabs" checked={deepCourses} onChange={setDeepCourses} />
                </div>
                {state.campusMemory.routes > 0 && (
                  <div className="af-row">
                    <div className="af-row-label">
                      <span>Ways around your portal</span>
                      <small>
                        The app remembers {state.campusMemory.routes} way{state.campusMemory.routes === 1 ? '' : 's'} to reach your
                        classes’ pages and avoid auto-saving forms, so future runs are faster and safer.
                      </small>
                    </div>
                    <button className="af-btn af-btn--sm" onClick={() => void api.clearCampusMemory().then(applyState)}>
                      Forget them
                    </button>
                  </div>
                )}
              </div>
            </div>

            {/* History and diagnostics */}
            <div className="section" id="settings-history">
              <div className="section-head">
                <h3 className="section-sub">History</h3>
                {history.length > 0 && (
                  <button className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.clearHistory()}>
                    Clear history
                  </button>
                )}
              </div>
              <div className="row-list">
                <div className="row-block">
                  {history.length === 0 ? (
                    <p className="af-hint">
                      Pages the app filled appear here. Open a quiz or homework page and press <kbd>{fillShortcutText}</kbd>.
                    </p>
                  ) : (
                    <div className="run-list">
                      {history.map((run) => {
                        const open = expandedRunId === run.id
                        return (
                          <div key={run.id} className="run-item">
                            <button className="run-item-head" aria-expanded={open} onClick={() => setExpandedRunId(open ? null : run.id)}>
                              <div className="run-item-left">
                                <Chip tone={run.status === 'completed' ? 'ok' : run.status === 'error' ? 'danger' : 'warn'}>
                                  {run.status === 'completed'
                                    ? run.totalFields > 0
                                      ? `${run.filledCount} of ${run.totalFields} filled`
                                      : 'Finished'
                                    : run.status === 'error'
                                      ? 'Didn’t finish'
                                      : 'Stopped'}
                                </Chip>
                                <span className="run-title">{run.title}</span>
                              </div>
                              <div className="run-item-meta">
                                <span>{(run.durationMs / 1000).toFixed(1)} s</span>
                                <span>{formatTime(run.timestamp)}</span>
                                <span aria-hidden="true">{open ? '▾' : '▸'}</span>
                              </div>
                            </button>
                            {open && (
                              <div className="run-item-body">
                                {run.error && <p className="af-error">{run.error}</p>}
                                {run.items.length === 0 ? (
                                  <p className="af-hint">No single answers were recorded.</p>
                                ) : (
                                  <ul className="run-answers">
                                    {run.items.map((item, idx) => (
                                      <li key={idx} className={`run-ans run-ans--${item.outcome}`}>
                                        <span className="run-ans-mark">
                                          {item.outcome === 'verified' ? '✓' : item.outcome === 'skipped' ? '–' : '!'}
                                        </span>
                                        <span className="run-ans-label">{item.label}</span>
                                        <code className="run-ans-val">{item.value || item.reason || item.outcome}</code>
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
                </div>
                {permissions && (
                  <details className="row-block af-details">
                    <summary className="af-summary">
                      <span>Permissions on this computer</span>
                      <span className="af-muted">
                        {permissions.screen === 'granted' && permissions.accessibility ? 'All allowed' : 'Something is missing'}
                      </span>
                    </summary>
                    <div className="af-row">
                      <div className="af-row-label">
                        <span>Screen Recording</span>
                        <small>Reading charts, pictures and pages that aren’t text</small>
                      </div>
                      {permissions.screen === 'granted' ? (
                        <Chip tone="ok">Allowed</Chip>
                      ) : (
                        <button className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('screen')}>
                          Open Settings
                        </button>
                      )}
                    </div>
                    <div className="af-row">
                      <div className="af-row-label">
                        <span>Accessibility</span>
                        <small>Typing on pages that block it otherwise</small>
                      </div>
                      {permissions.accessibility ? (
                        <Chip tone="ok">Allowed</Chip>
                      ) : (
                        <button className="af-btn af-btn--sm" onClick={() => void api.openPermissionSettings('accessibility')}>
                          Open Settings
                        </button>
                      )}
                    </div>
                  </details>
                )}
                <details className="row-block af-details">
                  <summary className="af-summary">
                    <span>Activity log</span>
                    <span className="af-muted">{logs.length} events</span>
                  </summary>
                  <div className="af-log-tools">
                    <button
                      className="af-btn af-btn--quiet af-btn--sm"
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
                      <div className="af-log-empty">Nothing recorded yet.</div>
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
              </div>
            </div>
          </div>
        )}
      </section>
    </div>
  )
}
