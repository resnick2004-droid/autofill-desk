import type React from 'react'
import type {
  AutoFillState,
  WritingVoiceRegister,
  WritingVoiceStrength,
  WritingVoiceTestResult
} from '@copilot/shared'
import { ToggleSwitch } from '../components/UiPrimitives'
import {
  CONTEXT_PLACEHOLDER,
  SUBJECT_PRESETS,
  VOICE_PROMPTS,
  VOICE_TEST_PRESETS,
  type SaveState,
  type VoicePromptSpec
} from '../constants'

export interface VoiceTabProps {
  state: AutoFillState
  noKey: boolean
  applyState: (next: AutoFillState) => void
  voiceAnalyzing: boolean
  voiceAnalyzeErr: string
  handleAnalyzeVoice: () => Promise<void>
  avoidWordDraft: string
  setAvoidWordDraft: (v: string) => void
  handleAddAvoidWord: () => Promise<void>
  voiceNotesDraft: string
  setVoiceNotesDraft: (v: string) => void
  openPromptId: string | null
  setOpenPromptId: (v: string | null) => void
  voiceDrafts: Record<string, string>
  setVoiceDrafts: React.Dispatch<React.SetStateAction<Record<string, string>>>
  handleSaveGuidedPrompt: (spec: VoicePromptSpec) => Promise<void>
  pasteTitle: string
  setPasteTitle: (v: string) => void
  pasteRegister: WritingVoiceRegister
  setPasteRegister: (v: WritingVoiceRegister) => void
  pasteText: string
  setPasteText: (v: string) => void
  handleAddPastedSample: () => Promise<void>
  voiceTestPrompt: string
  setVoiceTestPrompt: (v: string) => void
  voiceTesting: boolean
  voiceTestResult: WritingVoiceTestResult | null
  handleTestVoice: () => Promise<void>
  profile: string
  profileSave: SaveState
  onProfileChange: (v: string) => void
  flushProfile: () => Promise<void>
}

export function VoiceTab({
  state,
  noKey,
  applyState,
  voiceAnalyzing,
  voiceAnalyzeErr,
  handleAnalyzeVoice,
  avoidWordDraft,
  setAvoidWordDraft,
  handleAddAvoidWord,
  voiceNotesDraft,
  setVoiceNotesDraft,
  openPromptId,
  setOpenPromptId,
  voiceDrafts,
  setVoiceDrafts,
  handleSaveGuidedPrompt,
  pasteTitle,
  setPasteTitle,
  pasteRegister,
  setPasteRegister,
  pasteText,
  setPasteText,
  handleAddPastedSample,
  voiceTestPrompt,
  setVoiceTestPrompt,
  voiceTesting,
  voiceTestResult,
  handleTestVoice,
  profile,
  profileSave,
  onProfileChange,
  flushProfile
}: VoiceTabProps): React.JSX.Element {
  const api = window.autofillApi!

  return (
    <div className="dash-page">
      <header className="dash-page-head">
        <div>
          <h1>My Writing Voice</h1>
          <p>
            Share a few short examples of how you actually write so English responses, discussion
            posts, and essays naturally match your tone and rhythm.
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
              onClick={() => void api.updateVoiceSettings({ strength: lvl }).then(applyState)}
            >
              {lbl}
            </button>
          ))}
        </div>
      </header>

      <LearnedVoiceCard state={state} applyState={applyState} />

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
            <strong className="voice-metric--sm">{state.writingVoice.metrics.readingTone}</strong>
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
            Answer 3–6 quick prompts below (or paste a paragraph from a past essay), then click{' '}
            <strong>Build Voice Blueprint</strong> to capture your tone and writing habits.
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
            <small>
              Optional habits (e.g. &ldquo;keep intros short, never use exclamation marks&rdquo;)
            </small>
          </div>
          <input
            className="af-input af-input--narrow"
            placeholder="Optional writing preferences…"
            value={voiceNotesDraft}
            onChange={(e) => setVoiceNotesDraft(e.target.value)}
            onBlur={() =>
              void api.updateVoiceSettings({ customNotes: voiceNotesDraft }).then(applyState)
            }
            onKeyDown={(e) => {
              if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
            }}
          />
        </div>
      </section>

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

      <section className="af-card">
        <div className="af-card-head">
          <h2>Paste Past Writing</h2>
          <span className="af-tag af-tag--ok">Highest accuracy</span>
        </div>
        <p className="af-hint">
          Paste a real paragraph from a past English paper, discussion reply, or short response.
          Only your writing style is learned — facts are never copied.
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
  )
}

/** "ECON-320-351: Introduction to…" → "ECON-320"; anything else → its first 28 characters. */
function shortCourseLabel(course: string): string {
  const m = String(course || '').match(/\b([A-Za-z]{2,6})[\s-]?(\d{3,4}[A-Za-z]?)\b/)
  if (m) return `${m[1].toUpperCase()}-${m[2]}`
  const c = String(course || '').trim()
  return c.length > 28 ? `${c.slice(0, 27)}…` : c || 'a course'
}

/**
 * Zero-setup voice: what the voice is learned from (the student's own past posts on the portal),
 * with a way to remove learned posts or turn learning off. One card, one line of status.
 */
function LearnedVoiceCard({
  state,
  applyState
}: {
  state: AutoFillState
  applyState: (next: AutoFillState) => void
}): React.JSX.Element {
  const api = window.autofillApi!
  const learning = state.writingVoice.learning
  const enabled = learning?.enabled !== false
  const samples = learning?.samples ?? []
  const byCourse = new Map<string, typeof samples>()
  for (const s of samples) {
    const k = shortCourseLabel(s.course || '')
    byCourse.set(k, [...(byCourse.get(k) ?? []), s])
  }
  const parts = [...byCourse.entries()].map(([c, list], i) =>
    i === 0 ? `${list.length} of your past post${list.length === 1 ? '' : 's'} in ${c}` : `${list.length} in ${c}`
  )
  const line = !enabled
    ? 'Off: the app won’t read your past posts. Drafts use only the samples on this page.'
    : samples.length
      ? `Learned from ${parts.join(' · ')}.`
      : 'Nothing to set up: the first time the app drafts a discussion post for a class, it reads your own past posts there (read only) so the draft sounds like you.'
  const forget = async (ids: string[]): Promise<void> => {
    let next: AutoFillState | null = null
    for (const id of ids) next = await api.deleteVoiceSample(id)
    if (next) applyState(next)
  }

  return (
    <section className="af-card">
      <div className="af-row">
        <div className="af-row-label">
          <span>Learn from my past posts</span>
          <small>{line}</small>
        </div>
        <ToggleSwitch
          checked={enabled}
          onChange={(v) => void api.updateVoiceSettings({ learnFromPortal: v }).then(applyState)}
        />
      </div>
      {enabled && samples.length > 0 && (
        <details className="voice-learned-list">
          <summary className="af-link">Show or remove learned posts</summary>
          {[...byCourse.entries()].map(([course, list]) => (
            <div key={course} className="voice-learned-course">
              <div className="af-row-label">
                <span>{course}</span>
                <button
                  type="button"
                  className="af-btn af-btn--ghost af-btn--xs"
                  onClick={() => void forget(list.map((s) => s.id))}
                >
                  Forget all {list.length}
                </button>
              </div>
              <div className="avoid-chips">
                {list.map((s) => (
                  <span key={s.id} className="avoid-chip" title={`${s.wordCount} words${s.postedAt ? ` · ${s.postedAt}` : ''}`}>
                    {s.promptText.length > 40 ? `${s.promptText.slice(0, 39)}…` : s.promptText}
                    {s.isReply ? ' (reply)' : ''}
                    <button type="button" aria-label={`Forget ${s.promptText}`} onClick={() => void forget([s.id])}>
                      ×
                    </button>
                  </span>
                ))}
              </div>
            </div>
          ))}
          <p className="af-hint">Removed posts are never learned again. Learned posts are saved only on this computer and used as style examples when the app drafts for you.</p>
        </details>
      )}
    </section>
  )
}
