/**
 * The measurements of the layout audit, run inside the page (kept as one function so it is sent
 * to the page as text). It returns plain problems; it changes nothing on the page.
 */
export interface LayoutProblem {
  check: 'overflow' | 'clipped' | 'too-small' | 'overlap' | 'contrast' | 'main-button' | 'row-controls'
  what: string
  detail: string
}

export function pageChecks(): LayoutProblem[] {
  const problems: LayoutProblem[] = []
  const name = (el: Element): string => {
    const cls = typeof el.className === 'string' && el.className ? `.${el.className.trim().split(/\s+/).slice(0, 2).join('.')}` : ''
    const text = (el.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 40)
    return `${el.tagName.toLowerCase()}${cls}${text ? ` "${text}"` : ''}`
  }
  const content = document.querySelector('.dash-content') as HTMLElement | null
  const page = document.querySelector('.dash-page') as HTMLElement | null
  if (!content || !page) return [{ check: 'overflow', what: 'page', detail: 'the page was not drawn' }]

  // 1. Nothing wider than its column: no sideways scrolling anywhere
  const doc = document.documentElement
  if (doc.scrollWidth > window.innerWidth + 1) problems.push({ check: 'overflow', what: 'window', detail: `${doc.scrollWidth}px of content in ${window.innerWidth}px` })
  if (content.scrollWidth > content.clientWidth + 1) problems.push({ check: 'overflow', what: 'content column', detail: `${content.scrollWidth}px in ${content.clientWidth}px` })
  const bounds = content.getBoundingClientRect()
  const pad = parseFloat(getComputedStyle(content).paddingRight) || 0
  // Inside a closed <details> only its summary is on screen: the rest keeps stale boxes the student cannot see
  const foldedAway = (el: Element): boolean => {
    for (let d = el.closest('details'); d; d = d.parentElement?.closest('details') ?? null) {
      if (!d.open && el.closest('summary')?.parentElement !== d) return true
    }
    return false
  }
  const visible = (el: Element): boolean => {
    if (foldedAway(el)) return false
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'
  }
  // A dialog stops the page behind it: its box is measured, the dimmed page and its scrim are not
  const dialog = document.querySelector('.modal-box')
  const measured = (el: Element): boolean => !dialog || dialog.contains(el)
  const all = [...page.querySelectorAll('*')].filter(visible).filter(measured)
  for (const el of all) {
    const r = el.getBoundingClientRect()
    // A dialog sits over the whole window, not inside the page's column
    const [lo, hi] = dialog ? [0, window.innerWidth] : [bounds.left, bounds.right - pad]
    if (r.right > hi + 1 || r.left < lo - 1) problems.push({ check: 'overflow', what: name(el), detail: `spans ${Math.round(r.left)}–${Math.round(r.right)}px, column ends at ${Math.round(hi)}px` })
  }

  // 2. No words cut off inside their box
  for (const el of all) {
    const cs = getComputedStyle(el)
    const hides = cs.overflowX === 'hidden' || cs.overflowX === 'clip'
    // Cut short on purpose is fine when the whole text is a hover away (its title), e.g. a bookmark preview
    const whole = (el.textContent || '').trim()
    const onHover = whole !== '' && (el.getAttribute('title') || '').trim() === whole
    if (hides && el.scrollWidth > el.clientWidth + 1 && !el.classList.contains('progress-track') && !el.classList.contains('visually-hidden') && whole && !onHover) problems.push({ check: 'clipped', what: name(el), detail: `${el.scrollWidth}px of text in ${el.clientWidth}px` })
  }

  // 3. Things to click are big enough to hit and do not sit on each other. 24px is the smallest
  // target (WCAG 2.2, 2.5.8); a smaller one passes only when a 24px box around its middle touches
  // no other control, and nothing is under 14px
  const controls = [...page.querySelectorAll('button, input, select, textarea, a[href]')].filter(visible).filter(measured)
  const TARGET = 24
  const around = (r: DOMRect): { left: number; right: number; top: number; bottom: number } => {
    const cx = (r.left + r.right) / 2
    const cy = (r.top + r.bottom) / 2
    return r.width >= TARGET && r.height >= TARGET ? r : { left: cx - TARGET / 2, right: cx + TARGET / 2, top: cy - TARGET / 2, bottom: cy + TARGET / 2 }
  }
  for (const el of controls) {
    const r = el.getBoundingClientRect()
    if (r.width >= TARGET && r.height >= TARGET) continue
    if (r.height < 14 || r.width < 14) {
      problems.push({ check: 'too-small', what: name(el), detail: `${Math.round(r.width)}×${Math.round(r.height)}px` })
      continue
    }
    const box = around(r)
    const near = controls.find((other) => {
      // A tick box and the label around it are one target
      if (other === el || other.contains(el) || el.contains(other) || el.closest('label')?.contains(other)) return false
      const o = around(other.getBoundingClientRect())
      return Math.min(box.right, o.right) - Math.max(box.left, o.left) > 0.5 && Math.min(box.bottom, o.bottom) - Math.max(box.top, o.top) > 0.5
    })
    if (near) problems.push({ check: 'too-small', what: name(el), detail: `${Math.round(r.width)}×${Math.round(r.height)}px and within 24px of ${name(near)}` })
  }
  for (let i = 0; i < controls.length; i++) {
    for (let j = i + 1; j < controls.length; j++) {
      if (controls[i].contains(controls[j]) || controls[j].contains(controls[i])) continue
      const a = controls[i].getBoundingClientRect()
      const b = controls[j].getBoundingClientRect()
      const w = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      if (w > 2 && h > 2) problems.push({ check: 'overlap', what: name(controls[i]), detail: `overlaps ${name(controls[j])} by ${Math.round(w)}×${Math.round(h)}px` })
    }
  }

  // 5. One main button per screen (docs/product/ux-rules.md): a second filled button competes with
  // the first. A page with a dialog open counts the dialog alone: it stops the page behind it.
  const scope: ParentNode = document.querySelector('.modal-box') ?? page
  const mains = [...scope.querySelectorAll('.af-btn--primary')].filter(visible)
  if (mains.length > 1) problems.push({ check: 'main-button', what: name(mains[1]), detail: `${mains.length} main buttons on one screen: ${mains.map((b) => `"${(b.textContent || '').trim().slice(0, 24)}"`).join(', ')}` })

  // 6. A list row holds at most 3 controls; the rest belongs in the side panel or under More ways
  for (const row of [...page.querySelectorAll('.task-row, .bento-row, .alert-row, .af-row, .hw-row')].filter(visible)) {
    const inside = [...row.querySelectorAll('button, input, select, textarea, a[href]')].filter(visible)
    if (inside.length > 3) problems.push({ check: 'row-controls', what: name(row), detail: `${inside.length} controls in one row` })
  }

  // 4. Every line of text can be read against what is behind it (4.5:1; 3:1 for large or bold text)
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = 1
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  const rgba = (css: string): [number, number, number, number] => {
    if (!ctx) return [0, 0, 0, 0]
    ctx.clearRect(0, 0, 1, 1)
    ctx.fillStyle = '#000'
    ctx.fillStyle = css
    ctx.fillRect(0, 0, 1, 1)
    const d = ctx.getImageData(0, 0, 1, 1).data
    return [d[0], d[1], d[2], d[3] / 255]
  }
  const over = (top: [number, number, number, number], under: [number, number, number]): [number, number, number] => [0, 1, 2].map((i) => top[i] * top[3] + under[i] * (1 - top[3])) as [number, number, number]
  const backgroundOf = (el: Element): [number, number, number] => {
    const layers: Array<[number, number, number, number]> = []
    for (let cur: Element | null = el; cur; cur = cur.parentElement) {
      const c = rgba(getComputedStyle(cur).backgroundColor)
      if (c[3] > 0) layers.push(c)
      if (c[3] >= 1) break
    }
    let base: [number, number, number] = [255, 255, 255]
    for (const layer of layers.reverse()) base = over(layer, base)
    return base
  }
  const lum = (c: [number, number, number]): number => {
    const [r, g, b] = c.map((v) => {
      const s = v / 255
      return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
    })
    return 0.2126 * r + 0.7152 * g + 0.0722 * b
  }
  const seen = new Set<string>()
  for (const el of all) {
    const own = [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent || '').trim())
    if (!own || (el as HTMLButtonElement).disabled) continue
    const cs = getComputedStyle(el)
    const bg = backgroundOf(el)
    const fg = over(rgba(cs.color), bg)
    const [hi, lo] = [lum(fg), lum(bg)].sort((a, b) => b - a)
    const ratio = (hi + 0.05) / (lo + 0.05)
    const size = parseFloat(cs.fontSize)
    const large = size >= 24 || (size >= 18.66 && Number(cs.fontWeight) >= 700)
    if (ratio < (large ? 3 : 4.5)) {
      const key = `${cs.color}|${bg.map(Math.round).join(',')}`
      if (seen.has(key)) continue
      seen.add(key)
      problems.push({ check: 'contrast', what: name(el), detail: `${ratio.toFixed(2)}:1 (${cs.color} on rgb(${bg.map(Math.round).join(', ')}))` })
    }
  }
  return problems
}
