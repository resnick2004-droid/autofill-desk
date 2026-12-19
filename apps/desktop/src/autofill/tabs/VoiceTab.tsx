import type React from 'react'
import { useState } from 'react'
import type {
  AutoFillState,
  WritingVoiceRegister,
  WritingVoiceStrength,
  WritingVoiceTestResult
} from '@copilot/shared'
import { Segmented, ToggleSwitch, useHeadingFocus } from '../components/UiPrimitives'
import {
  CONTEXT_PLACEHOLDER,
  SUBJECT_PRESETS,
  VOICE_PROMPTS,
  VOICE_TEST_PRESETS,
  type SaveState,
  type VoicePromptSpec
} from '../constants'

export interface VoiceTabProps {
  /** Back to Settings: this page is Settings → Writing & Voice */
  onBack?: () => void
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
  onBack,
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
  const [importBusy, setImportBusy] = useState(false)
  const [importNotice, setImportNotice] = useState<{ tone: 'ok' | 'err'; text: string } | null>(null)
  const [voiceTestAck, setVoiceTestAck] = useState(false)

  const handleImportPaper = async (): Promise<void> => {
    setImportBusy(true)
    setImportNotice(null)
    try {
      const res = await api.importVoiceDocument(pasteRegister)
      applyState(res.state)
      if (res.canceled) return
      if (res.ok && res.importedCount > 0) {
        setImportNotice({
          tone: 'ok',
          text: `Imported ${res.importedCount} writing sample${res.importedCount === 1 ? '' : 's'} from ${res.filename || 'your paper'}.`
        })
      } else {
        setImportNotice({
          tone: 'err',
          text: res.error || 'Could not import writing samples from that file.'
        })
      }
    } catch {
      setImportNotice({ tone: 'err', text: 'Could not import that file.' })
    } finally {
      setImportBusy(false)
    }
  }

  const heading = useHeadingFocus(Boolean(onBack))
  const answered = VOICE_PROMPTS.filter((p) => state.writingVoice.samples.some((s) => s.promptId === p.id)).length
  const pasted = state.writingVoice.samples.filter((s) => !s.promptId)

  return (
    <div className="dash-page v2-page voice-page">
      <header className="dash-page-head">
        <div>
          {onBack && (
            <button type="button" className="af-link-btn page-back" onClick={onBack}>
              ← Settings
            </button>
          )}
          <h1 ref={heading} tabIndex={-1}>
            Writing & Voice
          </h1>
          <p>
            A few short examples of how you really write, so discussion posts, short answers and essays sound like
            you.
          </p>
        </div>
        <Segmented<WritingVoiceStrength>
          label="How much your voice is used"
          value={state.writingVoice.strength}
          onChange={(lvl) => void api.updateVoiceSettings({ strength: lvl }).then(applyState)}
          options={[
            { value: 'off', label: 'Off' },
            { value: 'subtle', label: 'A little' },
            { value: 'match', label: 'Match my voice' }
          ]}
        />
      </header>

      <div className="voice-grid">
        <LearnedVoiceCard state={state} applyState={applyState} />

        <section className="bento-card voice-card voice-span">
          <div className="section-head">
            <h2>Your voice</h2>
            <button
              type="button"
              className="af-btn af-btn--primary af-btn--sm"
              disabled={voiceAnalyzing || state.writingVoice.samples.length === 0 || noKey}
              onClick={() => void handleAnalyzeVoice()}
            >
              {voiceAnalyzing ? 'Reading your samples…' : state.writingVoice.aiSummary ? 'Update the summary' : 'Summarise my voice'}
            </button>
          </div>
          <div className="row-list">
            <div className="row-block">
              <div className="voice-metrics-grid">
                <div className="voice-metric">
                  <span>Samples</span>
                  <strong>{state.writingVoice.samples.length}</strong>
                  <small>{state.writingVoice.metrics.totalWords} words</small>
                </div>
                <div className="voice-metric">
                  <span>Tone</span>
                  <strong>{state.writingVoice.samples.length ? state.writingVoice.metrics.readingTone : '—'}</strong>
                  <small>Read from your samples</small>
                </div>
                <div className="voice-metric">
                  <span>Sentence length</span>
                  <strong>
                    {state.writingVoice.metrics.avgSentenceLength > 0 ? `${state.writingVoice.metrics.avgSentenceLength} words` : '—'}
                  </strong>
                  <small>
                    {state.writingVoice.metrics.sentenceLengthVariance > 0
                      ? `give or take ${state.writingVoice.metrics.sentenceLengthVariance}`
                      : 'Add samples to measure'}
                  </small>
                </div>
                <div className="voice-metric">
                  <span>Contractions</span>
                  <strong>
                    {state.writingVoice.samples.length === 0
                      ? '—'
                      : state.writingVoice.metrics.contractionRate >= 1
                        ? 'Natural'
                        : 'Few'}
                  </strong>
                  <small>{state.writingVoice.metrics.usesEmDashes ? 'Uses dashes' : 'Plain punctuation'}</small>
                </div>
              </div>
              {state.writingVoice.aiSummary ? (
                <div className="voice-blueprint-box">
                  <span className="voice-blueprint-label">Summary</span>
                  <p>{state.writingVoice.aiSummary}</p>
                </div>
              ) : (
                <p className="af-hint">
                  Answer three to six prompts below, or paste a paragraph you wrote, then summarise your voice.
                </p>
              )}
              {voiceAnalyzeErr && <p className="af-error">{voiceAnalyzeErr}</p>}
            </div>
            <div className="row-block">
              <div className="af-row-label">
                <span>Words to avoid</span>
                <small>Left out unless a question asks for them</small>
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
                          .updateVoiceSettings({ avoidWords: state.writingVoice.avoidWords.filter((x) => x !== w) })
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
                    aria-label="Add a word to avoid"
                    placeholder="+ add a word"
                    value={avoidWordDraft}
                    onChange={(e) => setAvoidWordDraft(e.target.value)}
                  />
                </form>
              </div>
            </div>
            <div className="af-row">
              <div className="af-row-label">
                <span>Draft length</span>
                <small>Steers papers, discussions, and scripts even with zero writing samples</small>
              </div>
              <Segmented<'shorter' | 'standard' | 'detailed'>
                label="Draft length"
                value={state.writingVoice.preferences?.length ?? 'standard'}
                onChange={(length) => {
                  void api.updateVoiceSettings({ preferences: { length } }).then(applyState)
                  void api.recordVoiceTestOutcome('adjusted')
                }}
                options={[
                  { value: 'shorter', label: 'Shorter' },
                  { value: 'standard', label: 'Standard' },
                  { value: 'detailed', label: 'Detailed' }
                ]}
              />
            </div>
            <div className="af-row">
              <div className="af-row-label">
                <span>Writing tone</span>
                <small>Choose how conversational or formal your default voice sounds</small>
              </div>
              <Segmented<'casual' | 'balanced' | 'formal'>
                label="Writing tone"
                value={state.writingVoice.preferences?.tone ?? 'balanced'}
                onChange={(tone) => {
                  void api.updateVoiceSettings({ preferences: { tone } }).then(applyState)
                  void api.recordVoiceTestOutcome('adjusted')
                }}
                options={[
                  { value: 'casual', label: 'Casual' },
                  { value: 'balanced', label: 'Balanced' },
                  { value: 'formal', label: 'Formal' }
                ]}
              />
            </div>
            <div className="af-row">
              <div className="af-row-label">
                <span>Paragraph style</span>
                <small>Plain prose avoids bullet lists inside essays and discussion posts</small>
              </div>
              <Segmented<'plain' | 'bullets'>
                label="Paragraph style"
                value={(state.writingVoice.preferences?.plainProse ?? true) ? 'plain' : 'bullets'}
                onChange={(v) => {
                  void api.updateVoiceSettings({ preferences: { plainProse: v === 'plain' } }).then(applyState)
                  void api.recordVoiceTestOutcome('adjusted')
                }}
                options={[
                  { value: 'plain', label: 'Plain prose' },
                  { value: 'bullets', label: 'Bullets ok' }
                ]}
              />
            </div>
            {(state.writingVoice.learnedBiases?.length ?? 0) > 0 && (
              <div className="af-row">
                <div className="af-row-label">
                  <span>Auto-learned from your edits</span>
                  <small>
                    {state.writingVoice.learnedBiases!.map((b) => b.appliedLabel).join(' · ')}
                  </small>
                </div>
                <button
                  type="button"
                  className="af-btn af-btn--quiet af-btn--sm"
                  onClick={() =>
                    void api.updateVoiceSettings({ resetLearnedBiases: true }).then(applyState)
                  }
                >
                  Reset
                </button>
              </div>
            )}
            <div className="af-row">
              <div className="af-row-label">
                <span>Notes on how you write</span>
                <small>Optional, e.g. “short intros, never exclamation marks”</small>
              </div>
              <input
                className="af-input af-input--narrow"
                aria-label="Notes on how you write"
                placeholder="Optional"
                value={voiceNotesDraft}
                onChange={(e) => setVoiceNotesDraft(e.target.value)}
                onBlur={() => void api.updateVoiceSettings({ customNotes: voiceNotesDraft }).then(applyState)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.target as HTMLInputElement).blur()
                }}
              />
            </div>
          </div>
        </section>

        <section className="bento-card voice-card">
          <div className="section-head">
            <h2>Quick prompts</h2>
            <span className="af-muted">
              {answered} of {VOICE_PROMPTS.length} answered
            </span>
          </div>
          <div className="row-list voice-prompt-list">
            {VOICE_PROMPTS.map((spec) => {
              const saved = state.writingVoice.samples.find((s) => s.promptId === spec.id)
              const isOpen = openPromptId === spec.id
              const draft = voiceDrafts[spec.id] ?? saved?.response ?? ''
              const dirty = draft.trim() !== (saved?.response ?? '').trim()
              return (
                <div key={spec.id} className={`voice-prompt-card ${isOpen ? 'is-open' : ''} ${saved ? 'is-done' : ''}`}>
                  <button
                    type="button"
                    className="voice-prompt-head"
                    aria-expanded={isOpen}
                    onClick={() => setOpenPromptId(isOpen ? null : spec.id)}
                  >
                    <div className="voice-prompt-left">
                      <span className={`voice-check ${saved ? 'is-done' : ''}`} aria-hidden="true">
                        {saved ? '✓' : ''}
                      </span>
                      <strong>{spec.title}</strong>
                      <span className="chip">{spec.badge}</span>
                    </div>
                    <span className="voice-prompt-meta">
                      {saved ? `${saved.wordCount} words` : '2–4 sentences'} {isOpen ? '▾' : '▸'}
                    </span>
                  </button>
                  {isOpen && (
                    <div className="voice-prompt-body">
                      <p className="voice-prompt-q">{spec.prompt}</p>
                      <textarea
                        className="af-textarea af-textarea--sm"
                        aria-label={spec.title}
                        placeholder="Write the way you normally would…"
                        value={draft}
                        onChange={(e) => setVoiceDrafts((prev) => ({ ...prev, [spec.id]: e.target.value }))}
                      />
                      <div className="voice-prompt-foot">
                        <span className="af-muted">{draft.trim() ? `${draft.trim().split(/\s+/).length} words` : 'Empty'}</span>
                        <div className="af-inline-compact">
                          {saved && (
                            <button
                              type="button"
                              className="af-btn af-btn--quiet af-btn--sm"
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
                            className="af-btn af-btn--sm"
                            disabled={!dirty}
                            onClick={() => void handleSaveGuidedPrompt(spec)}
                          >
                            {saved ? 'Update' : 'Save'}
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

        <section className="bento-card voice-card">
          <div className="section-head">
            <div>
              <h2>Paste or import something you wrote</h2>
              <p>Drop a past paper (.docx / .pdf) or paste a paragraph you wrote. Only your writing style is learned locally.</p>
            </div>
            <button
              type="button"
              className="af-btn af-btn--sm"
              disabled={importBusy}
              onClick={() => void handleImportPaper()}
            >
              {importBusy ? 'Importing…' : 'Import paper (.docx / .pdf)'}
            </button>
          </div>
          {importNotice && (
            <p className={importNotice.tone === 'err' ? 'af-error' : 'af-hint'} role="status">
              {importNotice.text}
            </p>
          )}
          <div className="row-list">
            <div className="row-block">
              <div className="af-inline">
                <input
                  className="af-input"
                  aria-label="Title (optional)"
                  placeholder="Title (optional), e.g. English 201 Gatsby paragraph"
                  value={pasteTitle}
                  onChange={(e) => setPasteTitle(e.target.value)}
                />
                <select
                  className="af-select"
                  aria-label="Kind of writing"
                  value={pasteRegister}
                  onChange={(e) => setPasteRegister(e.target.value as WritingVoiceRegister)}
                >
                  <option value="analytical">Essay or analysis</option>
                  <option value="academic">Short answer</option>
                  <option value="discussion">Class discussion</option>
                  <option value="formal">Formal or memo</option>
                  <option value="casual">Casual</option>
                </select>
              </div>
              <textarea
                className="af-textarea af-textarea--sm"
                aria-label="Your writing"
                placeholder="Paste one or two paragraphs you wrote…"
                value={pasteText}
                onChange={(e) => setPasteText(e.target.value)}
              />
              <div className="voice-prompt-foot">
                <span className="af-muted">Kept only on this computer</span>
                <button type="button" className="af-btn af-btn--sm" disabled={!pasteText.trim()} onClick={() => void handleAddPastedSample()}>
                  Add to My Voice
                </button>
              </div>
            </div>
            {pasted.length > 0 && (
              <div className="row-block pasted-list">
                {pasted.map((s) => (
                  <div key={s.id} className="pasted-item">
                    <div className="pasted-item-head">
                      <div className="voice-prompt-left">
                        <strong>{s.promptText}</strong>
                        <span className="chip cap">{s.register}</span>
                        <span className="af-muted">{s.wordCount} words</span>
                      </div>
                      <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.deleteVoiceSample(s.id).then(applyState)}>
                        Remove
                      </button>
                    </div>
                    <p className="pasted-excerpt">{s.response}</p>
                  </div>
                ))}
              </div>
            )}
          </div>
        </section>

        <section className="bento-card voice-card">
          <div className="section-head">
            <div>
              <h2>Try it</h2>
              <p>See how an answer sounds in your voice.</p>
            </div>
          </div>
          <div className="row-list">
            <div className="row-block">
              <div className="preset-row">
                {VOICE_TEST_PRESETS.map((p, i) => (
                  <button
                    key={i}
                    type="button"
                    className={`preset-pill ${voiceTestPrompt === p ? 'is-active' : ''}`}
                    onClick={() => setVoiceTestPrompt(p)}
                  >
                    Example {i + 1}
                  </button>
                ))}
              </div>
              <textarea
                className="af-textarea af-textarea--xs"
                aria-label="Question to try"
                value={voiceTestPrompt}
                onChange={(e) => setVoiceTestPrompt(e.target.value)}
                placeholder="Type any short-answer question…"
              />
              <div className="voice-prompt-foot">
                <span className="af-muted">Uses your closest samples and your summary</span>
                <button
                  type="button"
                  className="af-btn af-btn--sm"
                  disabled={voiceTesting || !voiceTestPrompt.trim() || state.writingVoice.samples.length === 0 || noKey}
                  onClick={() => {
                    setVoiceTestAck(false)
                    void handleTestVoice()
                  }}
                >
                  {voiceTesting ? 'Writing…' : 'Write it in my voice'}
                </button>
              </div>
              {voiceTestResult && (
                <div className="voice-test-out">
                  {voiceTestResult.ok && voiceTestResult.answer ? (
                    <>
                      <div className="voice-test-meta">
                        <span className="chip chip--ok cap">{voiceTestResult.detectedRegister}</span>
                        {voiceTestResult.usedSampleLabels && voiceTestResult.usedSampleLabels.length > 0 && (
                          <span className="af-muted">Based on: {voiceTestResult.usedSampleLabels.join(' · ')}</span>
                        )}
                      </div>
                      <p className="voice-test-text">{voiceTestResult.answer}</p>
                      <div className="af-inline-compact voice-test-actions">
                        <button
                          type="button"
                          className="af-btn af-btn--sm"
                          disabled={voiceTestAck}
                          onClick={() => {
                            setVoiceTestAck(true)
                            void api.recordVoiceTestOutcome('accepted')
                          }}
                        >
                          {voiceTestAck ? 'Saved ✓' : 'Sounds like me'}
                        </button>
                        <button
                          type="button"
                          className="af-btn af-btn--quiet af-btn--sm"
                          disabled={voiceTesting}
                          onClick={() => {
                            setVoiceTestAck(false)
                            void api.recordVoiceTestOutcome('regenerated')
                            void handleTestVoice()
                          }}
                        >
                          Try another
                        </button>
                      </div>
                    </>
                  ) : (
                    <p className="af-error">{voiceTestResult.error}</p>
                  )}
                </div>
              )}
            </div>
          </div>
        </section>

        <section className="bento-card voice-card">
          <div className="section-head">
            <div>
              <h2>Notes for every class</h2>
              <p>Optional rules the app follows on every task, such as rounding or which standards to use.</p>
            </div>
            <span className={`af-save af-save--${profileSave}`}>
              {profileSave === 'saved' && 'Saved'}
              {profileSave === 'dirty' && 'Not saved yet'}
              {profileSave === 'saving' && 'Saving…'}
              {profileSave === 'error' && 'Couldn’t save'}
            </span>
          </div>
          <div className="row-list">
            <div className="row-block">
              <div className="preset-row">
                {SUBJECT_PRESETS.map((preset) => (
                  <button
                    key={preset.name}
                    type="button"
                    className={`preset-pill ${profile.trim() === preset.instructions.trim() ? 'is-active' : ''}`}
                    onClick={() => onProfileChange(preset.instructions)}
                  >
                    {preset.name}
                  </button>
                ))}
              </div>
              <textarea
                className="af-textarea"
                aria-label="Notes for every class"
                value={profile}
                placeholder={CONTEXT_PLACEHOLDER}
                onChange={(e) => onProfileChange(e.target.value)}
                onBlur={() => profileSave === 'dirty' && void flushProfile()}
                spellCheck={false}
              />
            </div>
          </div>
        </section>
      </div>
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
    <section className="bento-card voice-card voice-span" aria-label="Learn from my past posts">
      <div className="row-list">
        <div className="af-row">
          <div className="af-row-label">
            <span>Learn from my past posts</span>
            <small>{line}</small>
          </div>
          <ToggleSwitch
            label="Learn from my past posts"
            checked={enabled}
            onChange={(v) => void api.updateVoiceSettings({ learnFromPortal: v }).then(applyState)}
          />
        </div>
        {enabled && samples.length > 0 && (
          <details className="row-block voice-learned-list">
            <summary className="af-link">Show or remove learned posts</summary>
            {[...byCourse.entries()].map(([course, list]) => (
              <div key={course} className="voice-learned-course">
                <div className="af-row-label">
                  <span>{course}</span>
                  <button
                    type="button"
                    className="af-btn af-btn--quiet af-btn--sm"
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
      </div>
    </section>
  )
}
