/**
 * Scroll sweep for Study Browser: smoothly scrolls the main window AND the largest scrollable inner
 * pane top-to-bottom so lazy-loaded to-do lists, messages and assignments render completely before
 * extraction, then puts both back. Resolves to 'ok'.
 */

function wait(ms: number): Promise<void> {
  return new Promise(function (r) {
    setTimeout(r, ms)
  })
}

function scrollHeights(): number[] {
  return [document.body ? document.body.scrollHeight : 0, document.documentElement ? document.documentElement.scrollHeight : 0]
}

export async function scrollSweep(): Promise<string> {
  const origY = window.scrollY || 0
  let docH = Math.max(...scrollHeights())
  const vh = Math.max(400, window.innerHeight || 800)
  const maxSteps = Math.min(12, Math.ceil(docH / (vh * 0.85)))
  for (let i = 1; i <= maxSteps; i++) {
    window.scrollTo(0, Math.min(docH, Math.round(i * vh * 0.85)))
    await wait(160)
    docH = Math.max(docH, ...scrollHeights())
  }
  window.scrollTo(0, origY)

  // Also sweep the largest scrollable inner container (mail clients, single-page course viewers)
  let bestPane: HTMLElement | null = null
  let bestExtra = 0
  document.querySelectorAll('main, [role="main"], section, div').forEach(function (el) {
    if (el === document.body || el === document.documentElement) return
    const cs = window.getComputedStyle(el)
    if (!cs) return
    if (cs.overflowY === 'auto' || cs.overflowY === 'scroll') {
      const extra = el.scrollHeight - el.clientHeight
      if (el.clientHeight >= 260 && extra > 120 && extra > bestExtra) {
        bestExtra = extra
        bestPane = el as HTMLElement
      }
    }
  })
  const pane = bestPane as HTMLElement | null
  if (pane) {
    const origPaneTop = pane.scrollTop
    let paneH = pane.scrollHeight
    const paneSteps = Math.min(10, Math.ceil(paneH / Math.max(300, pane.clientHeight * 0.85)))
    for (let j = 1; j <= paneSteps; j++) {
      pane.scrollTop = Math.min(paneH, Math.round(j * pane.clientHeight * 0.85))
      await wait(160)
      paneH = Math.max(paneH, pane.scrollHeight)
    }
    pane.scrollTop = origPaneTop
  }
  await wait(120)
  return 'ok'
}
