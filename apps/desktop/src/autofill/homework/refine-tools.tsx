import { useState } from 'react'
import type React from 'react'
import type { AutoFillState, HumanizerStrength, PortalDeliverableSummary, PortalMissionItem, PortalMissionPlan, RefineCritiqueTag } from '@copilot/shared'
import { toggleCritiquePromptText } from '../today-model'
import { fileToolsApply } from '../task-view-model'


/** Optional Humanizer levels. Plain student labels for the humanizer's light/standard/strong. */
const HUMANIZE_LEVELS: ReadonlyArray<{ value: HumanizerStrength; label: string }> = [
  { value: 'light', label: 'Gentle' },
  { value: 'standard', label: 'Natural' },
  { value: 'strong', label: 'Stronger' }
]

const CRITIQUE_CHIPS: ReadonlyArray<{ tag: RefineCritiqueTag; label: string; prompt: string }> = [
  { tag: 'too-long', label: 'Too long', prompt: 'Make it noticeably tighter and more concise without losing key evidence.' },
  { tag: 'too-formal', label: 'Too formal / AI', prompt: 'Make the phrasing sound more natural, direct, and conversational like a real student.' },
  { tag: 'needs-course-material', label: 'More course material', prompt: 'Weave in more specific readings, terms, and examples from our course materials.' },
  { tag: 'missed-requirement', label: 'Missed a requirement', prompt: 'Check every rubric requirement carefully and fill any missing part explicitly.' },
  { tag: 'fix-formatting', label: 'Fix formatting', prompt: 'Clean up structure, headings, and formatting so it reads cleanly.' },
  { tag: 'add-detail', label: 'Add more detail', prompt: 'Deepen the analysis with more concrete examples and supporting explanation.' }
]

/**
 * A made file's own tools and a draft's "Want to fix something?" box, with the state they keep per
 * file or task: quick-fix chips, a typed request, the receipt and Undo, and Load in Teleprompter.
 * The Check page and the quick-fill card both place them.
 */
export function useRefineTools({
  setMission,
  applyState,
  setPortalErr,
  noKey,
  portalScanning,
  running
}: {
  setMission: (m: PortalMissionPlan | null) => void
  applyState: (s: AutoFillState) => void
  setPortalErr: (v: string) => void
  noKey: boolean
  portalScanning: boolean
  running: boolean
}) {
  const api = window.autofillApi!
  const [teleprompterFeedback, setTeleprompterFeedback] = useState<Record<string, string>>({})
  const [refineInput, setRefineInput] = useState<Record<string, string>>({})
  const [refineTags, setRefineTags] = useState<Record<string, RefineCritiqueTag[]>>({})
  const [refineBusy, setRefineBusy] = useState<Record<string, boolean>>({})
  const [humanizeStrength, setHumanizeStrength] = useState<Record<string, HumanizerStrength>>({})
  const [refineReceipt, setRefineReceipt] = useState<
    Record<string, { text: string; guardNote?: string; canUndo?: boolean; isError?: boolean }>
  >({})

  const flash = (
    setter: React.Dispatch<React.SetStateAction<Record<string, string>>>,
    key: string,
    text: string,
    ms: number
  ): void => {
    setter((prev) => ({ ...prev, [key]: text }))
    setTimeout(() => {
      setter((prev) => {
        if (!(key in prev)) return prev
        const next = { ...prev }
        delete next[key]
        return next
      })
    }, ms)
  }

  const loadTeleprompter = async (key: string, title: string, filePath: string): Promise<void> => {
    setTeleprompterFeedback((p) => ({ ...p, [key]: 'Loading…' }))
    try {
      const res = await api.loadTeleprompterScript({ title, filePath })
      flash(setTeleprompterFeedback, key, res.ok ? 'Loaded in Bookmark ✓' : 'Could not load', 3000)
      if (!res.ok && res.error) setPortalErr(res.error)
      if (res.ok) void api.getState().then(applyState)
    } catch {
      flash(setTeleprompterFeedback, key, 'Could not load', 3000)
    }
  }

  const toggleCritiqueChip = (key: string, chip: (typeof CRITIQUE_CHIPS)[number]): void => {
    const curTags = refineTags[key] ?? []
    const adding = !curTags.includes(chip.tag)
    const nextTags = adding ? [...curTags, chip.tag] : curTags.filter((t) => t !== chip.tag)
    setRefineTags((prev) => ({ ...prev, [key]: nextTags }))
    setRefineInput((prev) => ({
      ...prev,
      [key]: toggleCritiquePromptText(prev[key] || '', chip.prompt, adding)
    }))
  }

  const refine = async (key: string, deliverable: PortalDeliverableSummary, title: string, course: string): Promise<void> => {
    const refinementPrompt = (refineInput[key] || '').trim()
    if (!refinementPrompt) return
    const selectedTags = refineTags[key] ?? []
    setRefineBusy((p) => ({ ...p, [key]: true }))
    setRefineReceipt((p) => ({ ...p, [key]: { text: 'Applying your fix and rebuilding files…' } }))
    try {
      const res = await api.refineDeliverable({
        folderPath: deliverable.folderPath,
        course,
        assignmentTitle: title,
        refinementPrompt,
        groundedSources: deliverable.groundedSources,
        ...(selectedTags.length > 0 ? { critiqueTags: selectedTags } : {}),
        taskType: deliverable.kind
      })
      if (res.ok) {
        setRefineReceipt((p) => ({
          ...p,
          [key]: {
            text: res.changeReceipt ? `Updated ✓ · ${res.changeReceipt}` : 'Updated ✓',
            guardNote: res.guardNote,
            canUndo: Boolean(res.canUndo)
          }
        }))
        setRefineInput((p) => ({ ...p, [key]: '' }))
        setRefineTags((p) => ({ ...p, [key]: [] }))
        void api.getState().then(applyState)
      } else {
        setRefineReceipt((p) => ({
          ...p,
          [key]: { text: res.error || 'Could not apply fix — your previous files were kept.', isError: true }
        }))
      }
    } catch {
      setRefineReceipt((p) => ({
        ...p,
        [key]: { text: 'Could not apply fix — your previous files were kept.', isError: true }
      }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const undoDeliverableFix = async (key: string, folderPath: string): Promise<void> => {
    setRefineBusy((p) => ({ ...p, [key]: true }))
    try {
      const res = await api.undoRefineDeliverable(folderPath)
      if (res.ok) {
        setRefineReceipt((p) => ({ ...p, [key]: { text: 'Restored your previous files.' } }))
        void api.getState().then(applyState)
      } else {
        setRefineReceipt((p) => ({ ...p, [key]: { text: res.error || 'Could not undo change.', isError: true } }))
      }
    } catch {
      setRefineReceipt((p) => ({ ...p, [key]: { text: 'Could not undo change.', isError: true } }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const refineWriting = async (key: string, item: PortalMissionItem): Promise<void> => {
    const refinementPrompt = (refineInput[key] || '').trim()
    if (!refinementPrompt) return
    const selectedTags = refineTags[key] ?? []
    setRefineBusy((p) => ({ ...p, [key]: true }))
    setRefineReceipt((p) => ({ ...p, [key]: { text: 'Revising your draft…' } }))
    try {
      const res = await api.refineWritingDraft({
        itemId: item.id,
        refinementPrompt,
        ...(selectedTags.length > 0 ? { critiqueTags: selectedTags } : {})
      })
      if (res.ok) {
        if (res.mission) setMission(res.mission)
        setRefineReceipt((p) => ({
          ...p,
          [key]: {
            text: res.changeReceipt ? `Updated ✓ · ${res.changeReceipt}` : 'Draft updated ✓',
            guardNote: res.guardNote,
            canUndo: Boolean(res.canUndo)
          }
        }))
        setRefineInput((p) => ({ ...p, [key]: '' }))
        setRefineTags((p) => ({ ...p, [key]: [] }))
        void api.getState().then(applyState)
      } else {
        setRefineReceipt((p) => ({
          ...p,
          [key]: { text: res.error || 'Could not revise draft — your previous version was kept.', isError: true }
        }))
      }
    } catch {
      setRefineReceipt((p) => ({
        ...p,
        [key]: { text: 'Could not revise draft — your previous version was kept.', isError: true }
      }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  /**
   * Optional Humanizer: one student click rewrites the drafted answer to read more naturally.
   * Never runs on its own. Shares the writing refine receipt + Undo (same key), so the student
   * can keep the original by clicking Undo.
   */
  const humanize = async (key: string, item: PortalMissionItem): Promise<void> => {
    const strength = humanizeStrength[key] ?? 'standard'
    setRefineBusy((p) => ({ ...p, [key]: true }))
    setRefineReceipt((p) => ({ ...p, [key]: { text: 'Making it sound more natural…' } }))
    try {
      const res = await api.humanizeWritingDraft({ itemId: item.id, strength })
      if (res.ok) {
        if (res.mission) setMission(res.mission)
        setRefineReceipt((p) => ({
          ...p,
          [key]: {
            text: res.changeReceipt ? `Updated ✓ · ${res.changeReceipt}` : 'Updated ✓',
            guardNote: res.guardNote,
            canUndo: Boolean(res.canUndo)
          }
        }))
        void api.getState().then(applyState)
      } else {
        setRefineReceipt((p) => ({
          ...p,
          [key]: { text: res.error || 'Could not change the draft — your version was kept.', isError: true }
        }))
      }
    } catch {
      setRefineReceipt((p) => ({
        ...p,
        [key]: { text: 'Could not change the draft — your version was kept.', isError: true }
      }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const undoWritingFix = async (key: string, itemId: string): Promise<void> => {
    setRefineBusy((p) => ({ ...p, [key]: true }))
    try {
      const res = await api.undoRefineWritingDraft(itemId)
      if (res.ok) {
        if (res.mission) setMission(res.mission)
        setRefineReceipt((p) => ({ ...p, [key]: { text: 'Restored your previous draft.' } }))
      } else {
        setRefineReceipt((p) => ({ ...p, [key]: { text: res.error || 'Could not undo change.', isError: true } }))
      }
    } catch {
      setRefineReceipt((p) => ({ ...p, [key]: { text: 'Could not undo change.', isError: true } }))
    } finally {
      setRefineBusy((p) => ({ ...p, [key]: false }))
    }
  }

  const renderDeliverable = (
    keyPrefix: string,
    title: string,
    deliverable: PortalDeliverableSummary,
    course = '',
    toolsOnly = false
  ): React.JSX.Element => {
    const scriptFile = deliverable.files.find((f) => f.kind === 'script')
    const otherFiles = deliverable.files.filter((f) => f !== scriptFile)
    const tpKey = `${keyPrefix}:${scriptFile?.path ?? 'script'}`
    const rKey = `${keyPrefix}:refine`
    const rBusy = refineBusy[rKey] === true
    const tpBusy = teleprompterFeedback[tpKey] === 'Loading…'
    const teleprompterBtn = scriptFile ? (
      <button
        type="button"
        className="af-btn af-btn--sm"
        disabled={tpBusy}
        title="Load speaker notes directly into the Stealth Bookmark Teleprompter"
        onClick={() => void loadTeleprompter(tpKey, title, scriptFile.path)}
      >
        {teleprompterFeedback[tpKey] || 'Load in Teleprompter'}
      </button>
    ) : null
    const activeTags = refineTags[rKey] ?? []
    const receipt = refineReceipt[rKey]
    const refineBox = (
      <div className="deliv-feedback-block">
        <div className="deliv-line" style={{ marginTop: '6px' }}>
          <strong>Want to fix something?</strong> Pick a quick fix or tell the app what to change:
        </div>
        <div className="preset-row" style={{ marginTop: '6px', marginBottom: '6px' }}>
          {CRITIQUE_CHIPS.map((chip) => {
            const active = activeTags.includes(chip.tag)
            return (
              <button
                key={chip.tag}
                type="button"
                disabled={rBusy}
                aria-pressed={active}
                className={`preset-pill ${active ? 'is-active' : ''}`}
                onClick={() => toggleCritiqueChip(rKey, chip)}
              >
                {chip.label}
              </button>
            )
          })}
        </div>
        <div className="deliv-refine">
          <input
            type="text"
            className="af-input"
            aria-label={`Request a fix for ${title}`}
            placeholder="Or describe what to change (e.g. “focus slide 3 on the case study”)…"
            value={refineInput[rKey] || ''}
            disabled={rBusy}
            onChange={(e) => setRefineInput((p) => ({ ...p, [rKey]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !rBusy) {
                e.preventDefault()
                void refine(rKey, deliverable, title, course)
              }
            }}
          />
          <button
            type="button"
            className="af-btn af-btn--sm"
            disabled={rBusy || noKey || portalScanning || running || !(refineInput[rKey] || '').trim()}
            onClick={() => void refine(rKey, deliverable, title, course)}
          >
            {rBusy ? 'Applying fix…' : 'Apply fix'}
          </button>
        </div>
        {receipt && (
          <div className={receipt.isError ? 'af-error' : 'deliv-line'} style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            <span>{receipt.text}</span>
            {receipt.canUndo && (
              <button
                type="button"
                className="af-btn af-btn--quiet af-btn--sm"
                disabled={rBusy}
                onClick={() => void undoDeliverableFix(rKey, deliverable.folderPath)}
              >
                Undo change
              </button>
            )}
          </div>
        )}
        {receipt?.guardNote && <div className="af-hint" style={{ marginTop: '4px' }}>{receipt.guardNote}</div>}
      </div>
    )
    if (toolsOnly) {
      return (
        <>
          {teleprompterBtn && <div className="deliv-actions">{teleprompterBtn}</div>}
          {refineBox}
        </>
      )
    }
    return (
      <div className="deliv-block">
        <div className="deliv-actions">
          {otherFiles.map((f) => (
            <button key={f.path} type="button" className="af-btn af-btn--sm" onClick={() => void api.openLocalPath(f.path)}>
              Open {f.label}
            </button>
          ))}
          {scriptFile && (
            <>
              {teleprompterBtn}
              <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.openLocalPath(scriptFile.path)}>
                Script (.md)
              </button>
            </>
          )}
          <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => void api.openLocalPath(deliverable.folderPath)}>
            Show in folder
          </button>
        </div>
        {deliverable.groundedSources && deliverable.groundedSources.length > 0 && (
          <div className="deliv-line">
            <strong>Sources used:</strong> {deliverable.groundedSources.map((s) => s.title).join(' · ')}
          </div>
        )}
        {deliverable.humanSteps.length > 0 && (
          <div className="deliv-line">
            <strong>Left for you</strong>
            <ul className="deliv-steps">
              {deliverable.humanSteps.map((s, i) => (
                <li key={i}>{s}</li>
              ))}
            </ul>
          </div>
        )}
        {refineBox}
      </div>
    )
  }
  const renderDeliverableTools = (keyPrefix: string, title: string, deliverable: PortalDeliverableSummary, course = ''): React.JSX.Element =>
    renderDeliverable(keyPrefix, title, deliverable, course, true)

  /** Feedback / fix bar for drafted discussion posts & open-writing responses (no file deliverable). */
  const renderWritingRefineTools = (keyPrefix: string, item: PortalMissionItem): React.JSX.Element => {
    const rKey = `${keyPrefix}:write-refine`
    const rBusy = refineBusy[rKey] === true
    const activeTags = refineTags[rKey] ?? []
    const receipt = refineReceipt[rKey]
    const hStrength = humanizeStrength[rKey] ?? 'standard'
    return (
      <div className="deliv-feedback-block">
        <div className="humanize-block" style={{ marginBottom: '10px' }}>
          <div className="deliv-line">
            <strong>Sound more natural</strong> Optional — rewrite this answer to read more like you. Keeps your My Voice
            style and every fact; you can edit or undo it after.
          </div>
          <div
            className="preset-row"
            role="radiogroup"
            aria-label="How much to change it"
            style={{ marginTop: '6px', marginBottom: '6px' }}
          >
            {HUMANIZE_LEVELS.map((lvl) => {
              const active = hStrength === lvl.value
              return (
                <button
                  key={lvl.value}
                  type="button"
                  role="radio"
                  aria-checked={active}
                  disabled={rBusy}
                  className={`preset-pill ${active ? 'is-active' : ''}`}
                  onClick={() => setHumanizeStrength((p) => ({ ...p, [rKey]: lvl.value }))}
                >
                  {lvl.label}
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className="af-btn af-btn--sm"
            disabled={rBusy || noKey || portalScanning || running}
            onClick={() => void humanize(rKey, item)}
          >
            {rBusy ? 'Working…' : 'Make it sound more natural'}
          </button>
        </div>
        <div className="deliv-line" style={{ marginTop: '6px' }}>
          <strong>Want to fix something?</strong> Pick a quick fix or tell the app what to revise:
        </div>
        <div className="preset-row" style={{ marginTop: '6px', marginBottom: '6px' }}>
          {CRITIQUE_CHIPS.map((chip) => {
            const active = activeTags.includes(chip.tag)
            return (
              <button
                key={chip.tag}
                type="button"
                disabled={rBusy}
                aria-pressed={active}
                className={`preset-pill ${active ? 'is-active' : ''}`}
                onClick={() => toggleCritiqueChip(rKey, chip)}
              >
                {chip.label}
              </button>
            )
          })}
        </div>
        <div className="deliv-refine">
          <input
            type="text"
            className="af-input"
            aria-label={`Request a fix for ${item.title}`}
            placeholder="Or describe what to change (e.g. “sound more casual”, “mention Week 6”)…"
            value={refineInput[rKey] || ''}
            disabled={rBusy}
            onChange={(e) => setRefineInput((p) => ({ ...p, [rKey]: e.target.value }))}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !rBusy) {
                e.preventDefault()
                void refineWriting(rKey, item)
              }
            }}
          />
          <button
            type="button"
            className="af-btn af-btn--sm"
            disabled={rBusy || noKey || portalScanning || running || !(refineInput[rKey] || '').trim()}
            onClick={() => void refineWriting(rKey, item)}
          >
            {rBusy ? 'Applying fix…' : 'Apply fix'}
          </button>
        </div>
        {receipt && (
          <div className={receipt.isError ? 'af-error' : 'deliv-line'} style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap', marginTop: '6px' }}>
            <span>{receipt.text}</span>
            {receipt.canUndo && (
              <button
                type="button"
                className="af-btn af-btn--quiet af-btn--sm"
                disabled={rBusy}
                onClick={() => void undoWritingFix(rKey, item.id)}
              >
                Undo change
              </button>
            )}
          </div>
        )}
        {receipt?.guardNote && <div className="af-hint" style={{ marginTop: '4px' }}>{receipt.guardNote}</div>}
      </div>
    )
  }

  const renderTaskFeedbackTools = (keyPrefix: string, item: PortalMissionItem): React.ReactNode => {
    if (item.deliverable && fileToolsApply(item)) {
      return renderDeliverableTools(keyPrefix, item.title, item.deliverable, item.course)
    }
    if (item.result?.written && item.result.written.length > 0) {
      return renderWritingRefineTools(keyPrefix, item)
    }
    return null
  }
  return { renderDeliverable, renderTaskFeedbackTools }
}
