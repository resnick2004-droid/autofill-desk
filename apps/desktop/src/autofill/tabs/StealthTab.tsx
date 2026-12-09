import type React from 'react'
import {
  AUTOFILL_DEFAULT_STEALTH_LABEL,
  type AutoFillOptionsPatch,
  type AutoFillState
} from '@copilot/shared'
import { STEALTH_LABEL_PRESETS } from '../constants'
import { DefaultBookmarkSvg } from '../components/UiPrimitives'

export interface StealthTabProps {
  state: AutoFillState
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

export function StealthTab({
  state,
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
  return (
    <div className="dash-page">
      <header className="dash-page-head">
        <div>
          <h1>Stealth Bookmark</h1>
          <p>
            Match your exact browser bookmarks bar with any custom PNG icon and title — changes
            appear live immediately.
          </p>
        </div>
        <button
          className="af-btn af-btn--secondary"
          onClick={() =>
            void patchOptions({
              operatingMode: state.operatingMode === 'assignment' ? 'both' : state.operatingMode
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
              <div className="bm-preview-bar" style={{ background: bar.bg, color: bar.color }}>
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
            <strong>{state.stealthBookmarkIcon ? 'Custom PNG active' : 'Upload a PNG icon'}</strong>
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
  )
}

