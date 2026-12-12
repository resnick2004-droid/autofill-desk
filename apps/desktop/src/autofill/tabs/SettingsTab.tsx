import { useState } from 'react'
import type React from 'react'
import type {
  AppOperatingMode,
  AutoFillAnswerStyle,
  AutoFillLogEntry,
  AutoFillOptionsPatch,
  AutoFillOverlayPosition,
  AutoFillPermissions,
  AutoFillRunRecord,
  AutoFillSpeed,
  AutoFillState,
  AutoFillTheme
} from '@copilot/shared'
import {
  ACCENT_OPTIONS,
  formatTime,
  type KeybindMeta,
  type SettingsSubTab
} from '../constants'
import { SchoolSignInCard } from '../components/SchoolSignInCard'
import { ToggleSwitch } from '../components/UiPrimitives'

export interface SettingsTabProps {
  state: AutoFillState
  busy: boolean
  isMac: boolean
  history: AutoFillRunRecord[]
  logs: AutoFillLogEntry[]
  setLogs: React.Dispatch<React.SetStateAction<AutoFillLogEntry[]>>
  permissions: AutoFillPermissions | null
  settingsTab: SettingsSubTab
  setSettingsTab: (t: SettingsSubTab) => void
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
}

export function SettingsTab({
  state,
  busy,
  isMac,
  history,
  logs,
  setLogs,
  permissions,
  settingsTab,
  setSettingsTab,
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
  stickToBottom
}: SettingsTabProps): React.JSX.Element {
  const api = window.autofillApi!
  const [backupDraft, setBackupDraft] = useState('')
  const [backupBusy, setBackupBusy] = useState(false)

  const saveBackupKey = async (): Promise<void> => {
    const trimmed = backupDraft.trim()
    if (!trimmed) return
    setBackupBusy(true)
    try {
      const next = await api.saveBackupApiKey(trimmed)
      applyState(next)
      setBackupDraft('')
    } finally {
      setBackupBusy(false)
    }
  }

  const removeBackupKey = async (): Promise<void> => {
    setBackupBusy(true)
    try {
      const next = await api.clearBackupApiKey()
      applyState(next)
    } finally {
      setBackupBusy(false)
    }
  }

  return (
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
          {permissions && (permissions.screen !== 'granted' || !permissions.accessibility) && (
            <section
              className="af-card"
              style={{
                borderColor: 'color-mix(in srgb, var(--warn) 42%, var(--border))',
                background: 'color-mix(in srgb, var(--warn) 8%, var(--panel))'
              }}
            >
              <div className="af-card-head">
                <h2>Permissions Needed</h2>
                <span className="af-tag af-tag--warn">Action required</span>
              </div>
              {permissions.screen !== 'granted' && (
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Screen Recording</span>
                    <small>Needed for reading visual charts, images, and non-text pages</small>
                  </div>
                  <button
                    type="button"
                    className="af-btn af-btn--secondary"
                    onClick={() => void api.openPermissionSettings('screen')}
                  >
                    Open Settings
                  </button>
                </div>
              )}
              {!permissions.accessibility && (
                <div className="af-row">
                  <div className="af-row-label">
                    <span>Accessibility</span>
                    <small>Needed for typing fallback on pages without direct DOM access</small>
                  </div>
                  <button
                    type="button"
                    className="af-btn af-btn--secondary"
                    onClick={() => void api.openPermissionSettings('accessibility')}
                  >
                    Open Settings
                  </button>
                </div>
              )}
            </section>
          )}

          <section className="af-card">
            <div className="af-card-head">
              <h2>Solving Engine</h2>
              {state.apiKey.source !== 'none' && (
                <span className="af-tag af-tag--ok">
                  Connected · {state.apiKey.provider ? `${state.apiKey.provider} · ` : ''}
                  {state.apiKey.hint}
                </span>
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
                Supports Gemini, OpenRouter, OpenAI, or Claude keys (auto-detected) — stored in
                your system keychain.{' '}
                <button
                  className="af-link"
                  onClick={() => void removeApiKey()}
                  disabled={apiKeyBusy}
                >
                  Remove saved key
                </button>
              </p>
            )}

            <details className="af-details" style={{ marginTop: 12 }}>
              <summary className="af-summary">
                <span>Backup Failover Key (Optional — prevents rate-limit pauses)</span>
                <span className="af-muted">
                  {state.backupApiKey && state.backupApiKey.source !== 'none'
                    ? `${state.backupApiKey.provider || 'Active'} · ${state.backupApiKey.hint}`
                    : 'Not set'}
                </span>
              </summary>
              <form
                className="af-inline"
                style={{ marginTop: 8 }}
                onSubmit={(e) => {
                  e.preventDefault()
                  void saveBackupKey()
                }}
              >
                <input
                  className="af-input"
                  type={showKey ? 'text' : 'password'}
                  placeholder="Optional backup key (OpenRouter, OpenAI, Claude, or 2nd Gemini)"
                  value={backupDraft}
                  onChange={(e) => setBackupDraft(e.target.value)}
                  autoComplete="off"
                  spellCheck={false}
                />
                <button
                  type="submit"
                  className="af-btn af-btn--secondary"
                  disabled={backupBusy || !backupDraft.trim()}
                >
                  Save Backup
                </button>
              </form>
              {state.backupApiKey?.source === 'config' && (
                <p className="af-hint">
                  If your primary key hits a rate limit, tasks fail over here automatically.{' '}
                  <button
                    type="button"
                    className="af-link"
                    onClick={() => void removeBackupKey()}
                    disabled={backupBusy}
                  >
                    Remove backup key
                  </button>
                </p>
              )}
            </details>
          </section>

          <SchoolSignInCard state={state} patchOptions={patchOptions} />

          <section className="af-card">
            <div className="af-card-head">
              <h2>Filling &amp; On-Screen Behavior</h2>
            </div>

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
                  <small>Temporarily hides AutoFill Desk during visual page scans</small>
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
                <h2>AutoFill Desk &amp; Workspace</h2>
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
            Tip: Use any combo with <code>{isMac ? '⌘ / ⌃ / ⌥' : 'Ctrl / Alt'}</code> or a function
            key (<code>F2</code>–<code>F10</code>, <code>F12</code>). System keys like Copy/Paste,
            Close Tab, Quit, and OS screenshots stay protected automatically.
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
                {
                  id: 'dark',
                  label: 'Dark',
                  desc: 'Balanced studio dark',
                  bg: '#0e1117',
                  card: '#171d29',
                  side: '#12161f'
                },
                {
                  id: 'midnight',
                  label: 'Midnight',
                  desc: 'Deep OLED contrast',
                  bg: '#07090f',
                  card: '#101422',
                  side: '#0b0e17'
                },
                {
                  id: 'light',
                  label: 'Light',
                  desc: 'Crisp daytime paper',
                  bg: '#f4f6fa',
                  card: '#ffffff',
                  side: '#e9eef6'
                }
              ] as Array<{
                id: AutoFillTheme
                label: string
                desc: string
                bg: string
                card: string
                side: string
              }>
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
  )
}
