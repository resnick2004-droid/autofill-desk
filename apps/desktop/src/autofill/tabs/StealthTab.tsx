import type React from 'react'
import { useEffect, useState, type CSSProperties } from 'react'
import {
  AUTOFILL_DEFAULT_STEALTH_LABEL,
  type AutoFillOptionsPatch,
  type AutoFillState,
  type StealthBookmarkTheme
} from '@copilot/shared'
import { STEALTH_LABEL_PRESETS } from '../constants'
import { acceleratorParts } from '../hotkey'
import { DefaultBookmarkSvg } from '../components/UiPrimitives'

export interface StealthTabProps {
  state: AutoFillState
  applyState: (next: AutoFillState) => void
  stealthLabelDraft: string
  setStealthLabelDraft: (v: string) => void
  saveStealthLabel: (override?: string) => Promise<void>
  patchOptions: (patch: AutoFillOptionsPatch) => Promise<void>
  dragOverPng: boolean
  setDragOverPng: (v: boolean) => void
  pngInputRef: React.RefObject<HTMLInputElement | null>
  handlePngUpload: (file?: File) => Promise<void>
  stealthIconError: string
  setStealthIconError: (v: string) => void
}

const BOOKMARK_PREVIEW_THEMES: ReadonlyArray<{
  theme: StealthBookmarkTheme
  name: string
  barStyle: CSSProperties
}> = [
  {
    theme: 'chrome-black',
    name: 'Dark Chrome',
    barStyle: { background: '#3c3c3c', color: '#d8d8d8' }
  },
  {
    theme: 'chrome-warm',
    name: 'Warm Chrome',
    barStyle: { background: '#513431', color: '#e6dbd9' }
  },
  {
    theme: 'chrome-light',
    name: 'Light Chrome',
    barStyle: { background: '#f1f3f4', color: '#3c4043' }
  },
  {
    theme: 'transparent',
    name: 'Transparent',
    barStyle: {
      backgroundColor: '#242936',
      backgroundImage:
        'repeating-conic-gradient(rgba(255, 255, 255, 0.09) 0% 25%, transparent 0% 50%)',
      backgroundSize: '12px 12px',
      color: '#d8d8d8'
    }
  }
]

export function StealthTab({
  state,
  applyState,
  stealthLabelDraft,
  setStealthLabelDraft,
  saveStealthLabel,
  patchOptions,
  dragOverPng,
  setDragOverPng,
  pngInputRef,
  handlePngUpload,
  stealthIconError,
  setStealthIconError
}: StealthTabProps): React.JSX.Element {
  const [pendingTheme, setPendingTheme] = useState<StealthBookmarkTheme | null>(null)
  const [pendingLocked, setPendingLocked] = useState<boolean | null>(null)

  useEffect(() => {
    setPendingTheme(null)
  }, [state.stealthBookmarkTheme])

  useEffect(() => {
    setPendingLocked(null)
  }, [state.stealthBookmarkLocked])

  const isBookmarkVisible = state.operatingMode !== 'assignment'
  const activeTheme = pendingTheme ?? state.stealthBookmarkTheme
  const isLocked = pendingLocked ?? state.stealthBookmarkLocked
  const isMac = (state.platform || window.autofillApi?.platform || '') === 'darwin'

  const handleSelectTheme = async (theme: StealthBookmarkTheme): Promise<void> => {
    setPendingTheme(theme)
    try {
      const updated = await window.autofillApi?.setStealthTheme(theme)
      if (updated) {
        applyState(updated)
        setPendingTheme(updated.stealthBookmarkTheme)
      } else {
        setPendingTheme(null)
      }
    } catch {
      setPendingTheme(null)
    }
  }

  const handleToggleLock = async (): Promise<void> => {
    setPendingLocked(!isLocked)
    try {
      const updated = await window.autofillApi?.toggleStealthLock()
      if (updated) {
        applyState(updated)
        setPendingLocked(updated.stealthBookmarkLocked)
      } else {
        setPendingLocked(null)
      }
    } catch {
      setPendingLocked(null)
    }
  }

  const quickControls = [
    {
      label: 'Quick Answer',
      keys: acceleratorParts(state.keybinds.stealthCapture, isMac)
    },
    {
      label: 'Disguise / Reveal',
      keys: acceleratorParts(state.keybinds.stealthToggleDecoy, isMac)
    },
    {
      label: 'Copy Answer',
      keys: acceleratorParts(state.keybinds.stealthCopy, isMac)
    },
    {
      label: 'Cycle Theme',
      keys: acceleratorParts(state.keybinds.stealthCycleTheme, isMac)
    },
    {
      label: 'Lock Position',
      keys: acceleratorParts(state.keybinds.stealthToggleLock, isMac)
    },
    {
      label: 'Teleprompter Scroll',
      keys: isMac ? ['⌘', '⌥', 'Arrows'] : ['Ctrl', 'Alt', 'Arrows']
    },
    {
      label: 'Nudge Position',
      keys: isMac ? ['⌘', '⌥', '⇧', 'Arrows'] : ['Ctrl', 'Alt', 'Shift', 'Arrows']
    }
  ]

  return (
    <div className="dash-page v2-page stealth-page">
      <header className="dash-page-head">
        <div>
          <h1>Stealth Bookmark</h1>
          <p>
            Match your exact browser bookmarks bar with any custom PNG icon and title — themes and
            icon updates apply live (click Save or press Enter for label edits).
          </p>
        </div>
        <div className="kb-head-actions">
          <button
            type="button"
            className={`af-btn ${isBookmarkVisible ? 'af-btn--secondary' : 'af-btn--primary'}`}
            aria-pressed={isBookmarkVisible}
            onClick={() =>
              void patchOptions({
                operatingMode: isBookmarkVisible ? 'assignment' : 'both'
              })
            }
          >
            {isBookmarkVisible && <span className="af-live-dot" aria-hidden="true" />}
            {isBookmarkVisible ? 'Hide Bookmark' : 'Show Bookmark'}
          </button>
          <button
            type="button"
            className={`af-btn ${isLocked ? 'af-btn--primary' : 'af-btn--secondary'}`}
            aria-pressed={isLocked}
            onClick={() => void handleToggleLock()}
          >
            {isLocked ? 'Position Locked' : 'Lock Position'}
          </button>
        </div>
      </header>

      <div className="stealth-grid">
        <section className="bento-card stealth-card stealth-span">
          <div className="af-card-head">
            <h2>Live Preview</h2>
            <span className="af-tag">Click any theme to apply live</span>
          </div>

          <div className="bm-preview-grid">
            {BOOKMARK_PREVIEW_THEMES.map((bar) => {
              const isActive = activeTheme === bar.theme
              return (
                <button
                  key={bar.theme}
                  type="button"
                  className={`bm-preview-item theme-card ${isActive ? 'is-active' : ''}`}
                  aria-pressed={isActive}
                  onClick={() => void handleSelectTheme(bar.theme)}
                >
                  <div className="tier-head">
                    <span className="bm-preview-cap">{bar.name}</span>
                    {isActive && <span className="af-tag af-tag--ok">Active</span>}
                  </div>
                  <div className="bm-preview-bar" style={bar.barStyle}>
                    <span className="bm-preview-pill">
                      {state.stealthBookmarkIcon ? (
                        <img className="bm-preview-img" src={state.stealthBookmarkIcon} alt="" />
                      ) : (
                        <DefaultBookmarkSvg className="bm-preview-svg" />
                      )}
                      <span className="bm-preview-text" title={stealthLabelDraft || state.stealthBookmarkLabel}>
                        {stealthLabelDraft || state.stealthBookmarkLabel}
                      </span>
                    </span>
                  </div>
                </button>
              )
            })}
          </div>
        </section>

        <section className="bento-card stealth-card">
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

        <section className="bento-card stealth-card">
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
              <strong>{state.stealthBookmarkIcon ? 'Custom PNG active' : 'Upload a PNG icon'}</strong>
              <span>
                Drop any <code>.png</code> logo or photo here — automatically fitted cleanly to
                Chrome&apos;s bookmark icon slot with transparency preserved.
              </span>
            </div>
            <button
              type="button"
              className="af-btn af-btn--secondary"
              onClick={() => pngInputRef.current?.click()}
            >
              Choose PNG
            </button>
          </div>
          {stealthIconError && <p className="af-error">{stealthIconError}</p>}
        </section>

        <section className="bento-card stealth-card stealth-span">
          <div className="af-card-head">
            <h2>Quick Controls</h2>
            <span className="af-tag">Live shortcuts</span>
          </div>

          <div className="shortcut-mini stealth-shortcuts">
            {quickControls.map((item) => {
              const parts = item.keys.length > 0 ? item.keys : ['Unset']
              return (
                <div key={item.label}>
                  <span>{item.label}</span>
                  <span className="af-inline" style={{ gap: 4 }}>
                    {parts.map((part, idx) => (
                      <kbd key={`${item.label}-${idx}`}>{part}</kbd>
                    ))}
                  </span>
                </div>
              )
            })}
          </div>
        </section>
      </div>
    </div>
  )
}

