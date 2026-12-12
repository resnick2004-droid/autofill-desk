import { useState } from 'react'

/**
 * The one-step ask on a checklist row (AGENTS.md principle 8): the question this task answers sits
 * on a page the app could not read, so nothing was written. The student types or pastes the
 * question; one button keeps it with the task, and the next Run writes the task from it.
 */
export function QuestionAskBox({
  title,
  initial,
  disabled,
  onSave
}: {
  title: string
  initial: string
  disabled: boolean
  onSave: (question: string) => Promise<unknown>
}): React.JSX.Element {
  const [text, setText] = useState(initial)
  const [saving, setSaving] = useState(false)
  const ready = text.trim().length > 0 && !saving && !disabled
  const save = (): void => {
    if (!ready) return
    setSaving(true)
    void onSave(text.trim()).finally(() => setSaving(false))
  }
  return (
    <div className="ap-question-ask" onClick={(e) => e.stopPropagation()}>
      <textarea
        className="af-input ap-question-ask-input"
        rows={3}
        value={text}
        disabled={disabled || saving}
        placeholder="Type or paste the question here"
        aria-label={`The question for ${title}`}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault()
            save()
          }
        }}
      />
      <button
        type="button"
        className="af-btn af-btn--primary af-btn--xs"
        disabled={!ready}
        title="Keeps the question with this task — your next Run writes it from this question"
        onClick={save}
      >
        {saving ? 'Saving…' : 'Use this question'}
      </button>
    </div>
  )
}
