/**
 * Guide & Cheat Sheet (PLAN.md S5): the course's weakest topics first, each line with where it
 * comes from; the same thing as a one-page PDF and a Word file; and the student's own notes, which
 * travel with the course's assignments in Automate when they say so.
 */
import { useCallback, useEffect, useState } from 'react'
import type { StudyBridgeApi, StudyCourseView, StudyExamView, StudyGuideView, StudyNoteView, StudySheetFiles } from '@copilot/shared'
import { ToggleSwitch } from '../../components/UiPrimitives'
import { LEVEL_CHIP, LEVEL_WORDS } from '../../study-words'

export interface StudyGuideProps {
  api: StudyBridgeApi
  course: string
  exam: StudyExamView | undefined
  info: StudyCourseView
  onCourse: (info: StudyCourseView) => void
}

const WHOLE_COURSE = '*'
const fileNameOf = (path: string): string => path.split(/[\\/]/).pop() || path
const folderOf = (path: string): string => path.replace(/[\\/][^\\/]*$/, '')

export function StudyGuide({ api, course, exam, info, onCourse }: StudyGuideProps): React.JSX.Element {
  const [guide, setGuide] = useState<StudyGuideView | null>(null)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [files, setFiles] = useState<StudySheetFiles | null>(null)
  const examId = exam?.id
  // The guide follows what the student knows and wrote: made again when either changed
  const stamp = `${info.summary.solid}/${info.summary.shaky}/${info.summary.unseen}/${info.notes.map((n) => `${n.id}:${n.title.length}:${n.body.length}`).join(',')}`

  const load = useCallback(async (): Promise<void> => {
    try {
      setGuide(await api.guide({ course, ...(examId ? { examId } : {}) }))
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [api, course, examId])

  useEffect(() => {
    void load()
  }, [load, stamp])

  const save = async (): Promise<void> => {
    setSaving(true)
    try {
      setFiles(await api.exportSheet({ course, ...(examId ? { examId } : {}) }))
    } catch {
      setFiles({ ok: false, error: 'The cheat sheet could not be saved.' })
    } finally {
      setSaving(false)
    }
  }

  const open = (path: string): void => void window.autofillApi?.openLocalPath(path)
  const sections = guide?.sections ?? []

  return (
    <>
      <section className="section" aria-label="Guide">
        <div className="section-head">
          <div>
            <h2>Study guide</h2>
            <p>Weakest topics first. Every line says where in your course it comes from.</p>
          </div>
          <button type="button" className="af-btn af-btn--primary" disabled={saving || sections.length === 0} onClick={() => void save()}>
            {saving ? 'Fitting it on one page…' : 'Save one-page cheat sheet'}
          </button>
        </div>

        {files && !files.ok && (
          <div className="notice notice--warn" role="alert">
            <span>{files.error || 'The cheat sheet could not be saved.'}</span>
          </div>
        )}
        {files?.ok && (
          <div className="notice" role="status">
            <span>
              Saved{files.pages === 1 ? ' on one page' : ''}: {[files.pdfPath, files.docxPath].filter(Boolean).map((p) => fileNameOf(p as string)).join(' and ')}
            </span>
            <span className="page-actions">
              {files.pdfPath && (
                <button type="button" className="af-btn af-btn--sm" onClick={() => open(files.pdfPath as string)}>
                  Open PDF
                </button>
              )}
              {files.docxPath && (
                <button type="button" className="af-btn af-btn--sm" onClick={() => open(files.docxPath as string)}>
                  Open Word file
                </button>
              )}
              {(files.pdfPath || files.docxPath) && (
                <button type="button" className="af-btn af-btn--quiet af-btn--sm" onClick={() => open(folderOf((files.pdfPath || files.docxPath) as string))}>
                  Show folder
                </button>
              )}
            </span>
          </div>
        )}

        {failed && (
          <div className="notice notice--warn" role="alert">
            <span>The guide could not be loaded.</span>
            <button type="button" className="af-btn af-btn--sm" onClick={() => void load()}>
              Try again
            </button>
          </div>
        )}
        {guide && sections.length === 0 && (
          <div className="empty-state empty-state--quiet">
            <strong>Nothing for a guide yet</strong>
            <p>It fills in once the app has read this course's material, or when you write a note below.</p>
          </div>
        )}
        {sections.length > 0 && (
          <div className="af-card study-guide">
            {sections.map((s) => (
              <div className="study-guide-topic" key={s.topicId}>
                <div className="study-guide-head">
                  <h3>{s.heading}</h3>
                  <span className={LEVEL_CHIP[s.level]}>{LEVEL_WORDS[s.level]}</span>
                </div>
                <ul className="study-guide-lines">
                  {s.lines.map((l, i) => (
                    <li key={`${l.label}:${i}`}>
                      {l.label && <strong>{l.label}</strong>}
                      {l.label && l.text ? ' — ' : ''}
                      {l.text}{' '}
                      <span className="study-tag">{l.note ? 'my note' : l.tag}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
            {guide && guide.sources.length > 0 && (
              <p className="af-muted study-guide-sources">
                Sources: {guide.sources.map((title, i) => `[${i + 1}] ${title}`).join(' · ')}
                {guide.leftOut > 0 ? ` · ${guide.leftOut} more line${guide.leftOut === 1 ? '' : 's'} did not fit on one page` : ''}
              </p>
            )}
          </div>
        )}
      </section>

      <StudyNotes api={api} course={course} info={info} onCourse={onCourse} />
    </>
  )
}

function StudyNotes({ api, course, info, onCourse }: { api: StudyBridgeApi; course: string; info: StudyCourseView; onCourse: (info: StudyCourseView) => void }): React.JSX.Element {
  const [editing, setEditing] = useState<StudyNoteView | 'new' | null>(null)
  const [failed, setFailed] = useState(false)

  const run = async (work: () => Promise<StudyCourseView>): Promise<boolean> => {
    try {
      onCourse(await work())
      setFailed(false)
      return true
    } catch {
      setFailed(true)
      return false
    }
  }

  return (
    <section className="section" aria-label="My notes">
      <div className="section-head">
        <div>
          <h2>My notes</h2>
          <p>What your professor said, what to watch for. Notes you keep for assignments go with this course's work in Automate.</p>
        </div>
        {editing === null && (
          <button type="button" className="af-btn af-btn--sm" onClick={() => setEditing('new')}>
            Add a note
          </button>
        )}
      </div>
      {failed && (
        <div className="notice notice--warn" role="alert">
          <span>The note could not be saved.</span>
        </div>
      )}
      {editing !== null && (
        <NoteForm
          note={editing === 'new' ? null : editing}
          topics={info.topics.map((t) => ({ id: t.id, title: t.title }))}
          onCancel={() => setEditing(null)}
          onSave={async (draft) => {
            const ok = await run(() => api.saveNote({ course, ...(editing !== 'new' ? { id: editing.id } : {}), ...draft }))
            if (ok) setEditing(null)
          }}
        />
      )}
      {info.notes.length === 0 && editing === null && <p className="af-muted">No notes yet.</p>}
      {info.notes.length > 0 && (
        <div className="row-list">
          {info.notes.map((n) => (
            <div className="af-row study-note" key={n.id}>
              <div className="study-block-text">
                <span>{n.title}</span>
                <small className="study-note-body">{n.body}</small>
                <small>{n.topicTitle || 'Whole course'}</small>
              </div>
              <div className="study-note-side">
                <ToggleSwitch label={`Use "${n.title}" in assignments`} checked={n.useInAssignments} onChange={(v) => void run(() => api.saveNote({ course, id: n.id, title: n.title, body: n.body, topicId: n.topicId, useInAssignments: v }))} />
                <small className="af-muted">{n.useInAssignments ? 'Goes with assignments' : 'Study only'}</small>
                <span className="page-actions">
                  <button type="button" className="af-link-btn study-link" onClick={() => setEditing(n)}>
                    Edit
                  </button>
                  <button type="button" className="af-link-btn af-link--danger study-link" onClick={() => void run(() => api.deleteNote({ course, id: n.id }))}>
                    Delete
                  </button>
                </span>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  )
}

function NoteForm({
  note,
  topics,
  onCancel,
  onSave
}: {
  note: StudyNoteView | null
  topics: Array<{ id: string; title: string }>
  onCancel: () => void
  onSave: (draft: { title: string; body: string; topicId: string; useInAssignments: boolean }) => Promise<void>
}): React.JSX.Element {
  const [title, setTitle] = useState(note?.title ?? '')
  const [body, setBody] = useState(note?.body ?? '')
  const [topicId, setTopicId] = useState(note && topics.some((t) => t.id === note.topicId) ? note.topicId : WHOLE_COURSE)
  const [useInAssignments, setUse] = useState(note?.useInAssignments ?? true)
  const [busy, setBusy] = useState(false)
  return (
    <form
      className="af-card study-form"
      onSubmit={(e) => {
        e.preventDefault()
        if (!body.trim() || busy) return
        setBusy(true)
        void onSave({ title: title.trim(), body: body.trim(), topicId, useInAssignments }).finally(() => setBusy(false))
      }}
    >
      <label className="study-field">
        <span>Title</span>
        <input className="af-input" value={title} maxLength={90} onChange={(e) => setTitle(e.target.value)} placeholder="From office hours" />
      </label>
      <label className="study-field study-field--short">
        <span>About</span>
        <select className="af-select" value={topicId} onChange={(e) => setTopicId(e.target.value)}>
          <option value={WHOLE_COURSE}>The whole course</option>
          {topics.map((t) => (
            <option key={t.id} value={t.id}>
              {t.title}
            </option>
          ))}
        </select>
      </label>
      <label className="study-field study-field--wide">
        <span>Note</span>
        <textarea className="af-textarea af-textarea--sm" value={body} maxLength={2000} onChange={(e) => setBody(e.target.value)} placeholder="What to remember" />
      </label>
      <div className="study-form-foot">
        <span className="af-inline-compact">
          <ToggleSwitch label="Use in this course's assignments" checked={useInAssignments} onChange={setUse} />
          <small className="af-muted">Use in this course's assignments</small>
        </span>
        <span className="page-actions">
          <button type="button" className="af-btn af-btn--quiet" onClick={onCancel}>
            Cancel
          </button>
          <button type="submit" className="af-btn af-btn--primary" disabled={!body.trim() || busy}>
            {busy ? 'Saving…' : 'Save note'}
          </button>
        </span>
      </div>
    </form>
  )
}
