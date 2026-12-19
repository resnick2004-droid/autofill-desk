import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent as ReactPointerEvent
} from 'react'
import type { BookmarkTheme, HudActivityPayload, HudStatus } from '@copilot/shared'

const LINE_HEIGHT_PX = 16
const HORIZONTAL_STEP_PX = 76
const DECOY_LABEL = 'ESPN - Live Scores'
const THEME_ORDER: readonly BookmarkTheme[] = [
  'chrome-black',
  'chrome-warm',
  'chrome-light',
  'transparent'
]

function App(): React.JSX.Element {
  const [status, setStatus] = useState<HudStatus>('ready')
  const [activity, setActivity] = useState<HudActivityPayload | null>(null)
  const [answer, setAnswer] = useState<string>('')
  const [errorMessage, setErrorMessage] = useState<string>('')
  const [showDecoy, setShowDecoy] = useState<boolean>(true)
  const [theme, setTheme] = useState<BookmarkTheme>('chrome-black')
  const [bookmarkLabel, setBookmarkLabel] = useState<string>(DECOY_LABEL)
  const [bookmarkIcon, setBookmarkIcon] = useState<string | null>(null)
  const [locked, setLocked] = useState<boolean>(false)
  const [isDragging, setIsDragging] = useState<boolean>(false)

  const [lineIndex, setLineIndex] = useState<number>(0)
  const [scrollX, setScrollX] = useState<number>(0)

  const activeRequestIdRef = useRef<number>(0)
  const viewportRef = useRef<HTMLDivElement | null>(null)
  const textTrackRef = useRef<HTMLParagraphElement | null>(null)

  const totalLinesRef = useRef<number>(1)
  const maxScrollXRef = useRef<number>(0)
  const lineIndexRef = useRef<number>(0)
  const scrollXRef = useRef<number>(0)

  lineIndexRef.current = lineIndex
  scrollXRef.current = scrollX

  const activeContent = useMemo(() => {
    const raw = errorMessage || answer
    // Preserve intentional [Slide N] / paragraph breaks for teleprompter reading while normalizing spaces
    return raw
      .replace(/\r\n/g, '\n')
      .replace(/[ \t]+/g, ' ')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }, [answer, errorMessage])

  const showingAnswer = !showDecoy && Boolean(activeContent)
  // Never let background AutoFill status overwrite Stealth disguise or an active answer/teleprompter script;
  // only show activity during an active Stealth Quick-Answer capture (`status === 'scanning'`) or when empty & revealed.
  const showActivityOverlay =
    Boolean(activity?.text) &&
    (status === 'scanning' || (!showDecoy && !showingAnswer))

  useEffect(() => {
    const api = window.hudApi
    if (!api) return

    void api.getPrefs().then((prefs) => {
      setTheme(prefs.theme)
      setLocked(prefs.locked)
      if (prefs.bookmarkLabel) setBookmarkLabel(prefs.bookmarkLabel)
      setBookmarkIcon(prefs.bookmarkIcon ?? null)
    })

    const unsubStatus = api.onAiStatus(({ status: nextStatus, message }) => {
      setStatus(nextStatus)

      if (nextStatus === 'error') {
        setErrorMessage(message ?? 'Request failed')
        setLineIndex(0)
        setScrollX(0)
        setShowDecoy(false)
      } else if (nextStatus === 'streaming') {
        setErrorMessage('')
        setShowDecoy(false)
      }
    })

    const unsubStreamStart = api.onAiStreamStart(({ requestId }) => {
      activeRequestIdRef.current = requestId
      setActivity(null)
      setAnswer('')
      setErrorMessage('')
      setLineIndex(0)
      setScrollX(0)
      totalLinesRef.current = 1
      setShowDecoy(false)
    })

    const unsubStreamChunk = api.onAiStreamChunk(({ requestId, text }) => {
      if (requestId !== activeRequestIdRef.current) return
      setAnswer((prev) => prev + text)
    })

    const unsubClear = api.onAiClear(() => {
      activeRequestIdRef.current += 1
      setActivity(null)
      setAnswer('')
      setErrorMessage('')
      setLineIndex(0)
      setScrollX(0)
      totalLinesRef.current = 1
      setStatus('ready')
      setShowDecoy(true)
    })

    const unsubToggleHide = api.onAiToggleHide(() => {
      setActivity(null)
      setShowDecoy((prev) => !prev)
    })

    const unsubNavMove = api.onNavMove((direction) => {
      const maxLine = Math.max(0, totalLinesRef.current - 1)
      const maxX = Math.max(0, maxScrollXRef.current)
      const curLine = lineIndexRef.current
      const curX = scrollXRef.current

      if (direction === 'down') {
        setLineIndex(Math.min(maxLine, curLine + 1))
        setScrollX(0)
      } else if (direction === 'up') {
        setLineIndex(Math.max(0, curLine - 1))
        setScrollX(0)
      } else if (direction === 'right') {
        if (curX < maxX) {
          setScrollX(Math.min(maxX, curX + HORIZONTAL_STEP_PX))
        } else if (curLine < maxLine) {
          setLineIndex(curLine + 1)
          setScrollX(0)
        }
      } else if (direction === 'left') {
        if (curX > 0) {
          setScrollX(Math.max(0, curX - HORIZONTAL_STEP_PX))
        } else if (curLine > 0) {
          setLineIndex(curLine - 1)
          setScrollX(maxX)
        }
      }
    })

    const unsubCycleTheme = api.onCycleTheme(() => {
      setTheme((prev) => {
        const idx = THEME_ORDER.indexOf(prev)
        const next = THEME_ORDER[(idx + 1) % THEME_ORDER.length]
        api.saveTheme(next)
        return next
      })
    })

    const unsubSetTheme = api.onSetTheme((nextTheme) => {
      setTheme(nextTheme)
    })

    const unsubLoadScript = api.onLoadScript((payload) => {
      activeRequestIdRef.current += 1
      setActivity(null)
      setErrorMessage('')
      setAnswer(payload.text)
      setLineIndex(0)
      setScrollX(0)
      setStatus('ready')
      setShowDecoy(false)
    })

    const unsubLockChanged = api.onLockChanged((nextLocked) => {
      setLocked(nextLocked)
      if (nextLocked) setIsDragging(false)
    })

    const unsubActivity = api.onHudActivity((payload) => {
      setActivity(payload.text ? payload : null)
    })

    const unsubBookmark = api.onBookmarkUpdated((payload) => {
      setBookmarkLabel(payload.label || DECOY_LABEL)
      setBookmarkIcon(payload.iconDataUrl ?? null)
    })

    return () => {
      unsubStatus()
      unsubStreamStart()
      unsubStreamChunk()
      unsubClear()
      unsubToggleHide()
      unsubNavMove()
      unsubCycleTheme()
      unsubSetTheme()
      unsubLoadScript()
      unsubLockChanged()
      unsubActivity()
      unsubBookmark()
    }
  }, [])

  useLayoutEffect(() => {
    const track = textTrackRef.current
    const viewport = viewportRef.current
    if (!track || !viewport || !showingAnswer) {
      totalLinesRef.current = 1
      maxScrollXRef.current = 0
      return
    }

    const measuredLines = Math.max(1, Math.round(track.scrollHeight / LINE_HEIGHT_PX))
    const measuredMaxX = Math.max(0, Math.ceil(track.scrollWidth - viewport.clientWidth))

    totalLinesRef.current = measuredLines
    maxScrollXRef.current = measuredMaxX

    setLineIndex((prev) => Math.min(prev, measuredLines - 1))
    setScrollX((prev) => Math.min(prev, measuredMaxX))
  }, [activeContent, showingAnswer])

  const handlePointerDown = (e: ReactPointerEvent<HTMLElement>): void => {
    if (locked || e.button !== 0) return
    e.currentTarget.setPointerCapture(e.pointerId)
    setIsDragging(true)
    window.hudApi?.startDrag()
  }

  const handlePointerUpOrCancel = (e: ReactPointerEvent<HTMLElement>): void => {
    if (!isDragging) return
    if (e.currentTarget.hasPointerCapture(e.pointerId)) {
      e.currentTarget.releasePointerCapture(e.pointerId)
    }
    setIsDragging(false)
    window.hudApi?.endDrag()
  }

  const stageStyle = {
    '--line-height': `${LINE_HEIGHT_PX}px`
  } as CSSProperties

  const trackStyle: CSSProperties = {
    transform: `translate3d(-${scrollX}px, -${lineIndex * LINE_HEIGHT_PX}px, 0)`
  }

  return (
    <div className="hud-stage" style={stageStyle}>
      <section
        className={`bookmark-tab bookmark-tab--${theme} ${locked ? 'bookmark-tab--locked' : ''} ${
          isDragging ? 'bookmark-tab--dragging' : ''
        }`}
        data-status={status}
        aria-live="polite"
        onPointerDown={handlePointerDown}
        onPointerUp={handlePointerUpOrCancel}
        onPointerCancel={handlePointerUpOrCancel}
        onLostPointerCapture={() => {
          if (isDragging) {
            setIsDragging(false)
            window.hudApi?.endDrag()
          }
        }}
      >
        {bookmarkIcon ? (
          <img
            className="bookmark-logo bookmark-logo--img"
            src={bookmarkIcon}
            alt=""
            draggable={false}
          />
        ) : (
          <svg className="bookmark-logo" viewBox="0 0 16 16" aria-hidden="true">
            <rect x="0.5" y="0.5" width="15" height="15" rx="3.2" fill="#CC0000" />
            <path
              d="M4.2 4.3h7.9l-.45 2.0H6.3l-.22 1.0h5.0l-.42 1.85H5.66l-.24 1.15h5.55l-.45 2.0H2.8L4.2 4.3Z"
              fill="#FFFFFF"
            />
          </svg>
        )}

        <div className="bookmark-viewport" ref={viewportRef}>
          {status === 'copied' ? (
            <span className="bookmark-activity bookmark-activity--success">Copied</span>
          ) : showActivityOverlay && activity?.text ? (
            <span
              className={`bookmark-activity bookmark-activity--${activity.tone ?? 'working'}`}
            >
              {activity.text}
            </span>
          ) : showingAnswer ? (
            <p
              ref={textTrackRef}
              className={errorMessage ? 'bookmark-answer bookmark-answer--error' : 'bookmark-answer'}
              style={trackStyle}
            >
              {activeContent}
            </p>
          ) : (
            <span className="bookmark-decoy">{bookmarkLabel}</span>
          )}
        </div>
      </section>
    </div>
  )
}

export default App

