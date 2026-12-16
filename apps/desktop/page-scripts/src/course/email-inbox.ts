/**
 * Universal, strictly read-only webmail reader (structure-first, zero site-specific hacks).
 *
 * Works across Gmail / Google Workspace, Microsoft 365 / Outlook Web, and generic webmail:
 *  - `readEmailInbox`: lists visible inbox rows from `main` using ARIA roles (`row`, `option`,
 *    `listitem`, table rows) without clicking or mutating anything.
 *  - `openEmailRow`: opens one previously listed message row by clicking its text/subject cell
 *    (strictly refusing checkboxes, toolbar/action buttons, or chrome controls).
 *  - `readEmailThread`: reads the open thread's subject, sender(s), date, body text, and
 *    non-chrome links (handouts, rubrics, cloud docs, LMS links).
 */
import { inPageChrome } from '../shared/chrome'
import { isRendered, showsPasswordField } from '../shared/shown'
import { clean as cleanText } from '../shared/text'

export interface InboxRowRead {
  index: number
  sender: string
  senderEmail: string
  subject: string
  snippet: string
  dateText: string
  href: string
  unread: boolean
}

export interface EmailInboxSnapshot {
  url: string
  title: string
  needsSignIn: boolean
  rowCount: number
  rows: InboxRowRead[]
}

export interface EmailThreadRead {
  url: string
  title: string
  needsSignIn: boolean
  subject: string
  senders: Array<{ name: string; email: string }>
  dateText: string
  bodyText: string
  links: Array<{ text: string; href: string }>
}

const EMAIL_RE = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i
const DATE_CELL_RE =
  /^(?:\d{1,2}:\d{2}\s*(?:am|pm)?|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s*\d{2,4})?|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?|yesterday|today|(?:mon|tue|wed|thu|fri|sat|sun)\s+\d{1,2}\/\d{1,2})$/i

function extractEmailFromAttrs(root: Element): { email: string; name: string } {
  // Check structural attributes used by webmail clients for sender identity
  const nodes: Element[] = [root]
  const matches = root.querySelectorAll('[email], [data-hovercard-id], a[href^="mailto:"], [title*="@"], [aria-label*="@"]')
  for (let i = 0; i < matches.length && i < 20; i++) nodes.push(matches[i])

  for (let i = 0; i < nodes.length; i++) {
    const el = nodes[i]
    const candidates = [
      el.getAttribute('email') || '',
      el.getAttribute('data-hovercard-id') || '',
      (el.getAttribute('href') || '').replace(/^mailto:/i, '').split('?')[0],
      el.getAttribute('title') || '',
      el.getAttribute('aria-label') || ''
    ]
    for (let j = 0; j < candidates.length; j++) {
      const m = candidates[j].match(EMAIL_RE)
      if (m) {
        const email = m[0].toLowerCase()
        const rawName = cleanText(el.getAttribute('name') || el.textContent || '')
        const name = rawName && rawName.toLowerCase() !== email && rawName.length <= 80 ? rawName : ''
        return { email, name }
      }
    }
  }
  return { email: '', name: '' }
}

function isInteractiveActionControl(el: Element | null): boolean {
  if (!el) return false
  const tag = (el.tagName || '').toLowerCase()
  if (tag === 'input' || tag === 'button' || tag === 'select' || tag === 'textarea') return true
  const role = (el.getAttribute('role') || '').toLowerCase()
  if (role === 'checkbox' || role === 'button' || role === 'menuitem' || role === 'switch' || role === 'toolbar') return true
  if (el.hasAttribute('aria-checked') || el.hasAttribute('aria-pressed')) return true
  return false
}

function collectRowCandidates(root: Element): Element[] {
  const selectors = ['[role="row"]', '[role="option"]', '[role="listitem"]', 'table tbody tr']
  let bestGroup: Element[] = []
  let bestScore = -1

  for (let s = 0; s < selectors.length; s++) {
    const raw = root.querySelectorAll(selectors[s])
    // Group by parent container so we pick the message list itself, not nav/folder/toolbar lists
    const byParent = new Map<Element, Element[]>()
    for (let i = 0; i < raw.length; i++) {
      const el = raw[i]
      if (!isRendered(el) || inPageChrome(el)) continue
      if (el.closest('[role="dialog"], [role="alertdialog"], dialog, [role="navigation"], nav')) continue
      const text = cleanText(el.textContent || '')
      if (text.length < 8) continue
      const rect = el.getBoundingClientRect()
      if (rect.width < 180 || rect.height < 18 || rect.height > 260) continue
      const parent = el.parentElement || root
      const list = byParent.get(parent)
      if (list) list.push(el)
      else byParent.set(parent, [el])
    }

    byParent.forEach((items) => {
      if (items.length === 0) return
      // Score favors wide message lists with multiple rows and rich text (sender + subject)
      let avgTextLen = 0
      let avgWidth = 0
      for (let k = 0; k < items.length; k++) {
        avgTextLen += Math.min(200, cleanText(items[k].textContent || '').length)
        avgWidth += items[k].getBoundingClientRect().width
      }
      avgTextLen /= items.length
      avgWidth /= items.length
      const score = items.length * 10 + (avgTextLen >= 25 ? 25 : 0) + (avgWidth >= 320 ? 20 : 0)
      if (score > bestScore) {
        bestScore = score
        bestGroup = items
      }
    })
  }
  return bestGroup
}

function parseInboxRow(el: Element, index: number): InboxRowRead | null {
  const identity = extractEmailFromAttrs(el)
  const cells = el.querySelectorAll('[role="gridcell"], td')
  const cellTexts: string[] = []
  for (let i = 0; i < cells.length; i++) {
    const t = cleanText(cells[i].textContent || '')
    if (t && t.length <= 320) cellTexts.push(t)
  }

  let sender = identity.name
  let senderEmail = identity.email
  let subject = ''
  let snippet = ''
  let dateText = ''

  if (cellTexts.length >= 2) {
    // Check last cell for date/time
    const last = cellTexts[cellTexts.length - 1]
    if (DATE_CELL_RE.test(last) || (last.length <= 20 && /\d/.test(last))) {
      dateText = last
      cellTexts.pop()
    }
    // First non-empty cell is typically sender
    if (!sender && cellTexts.length >= 2) {
      sender = cellTexts.shift() || ''
    } else if (sender && cellTexts.length >= 2 && cellTexts[0].toLowerCase().includes(sender.toLowerCase())) {
      cellTexts.shift()
    }
    // Remaining cells hold subject + snippet
    const rest = cellTexts.join(' — ')
    const parts = rest.split(/\s+[-–—]\s+/)
    subject = (parts[0] || rest).slice(0, 180)
    snippet = parts.slice(1).join(' — ').slice(0, 260)
  } else {
    // Flex/div-based mail row (e.g. Outlook Web, Proton, Fastmail, Apple Mail Web)
    const aria = cleanText(el.getAttribute('aria-label') || '')
    const spans = el.querySelectorAll('span, div, p, h3, h4, a, time')
    const chunks: string[] = []
    const seen = new Set<string>()
    for (let i = 0; i < spans.length; i++) {
      const node = spans[i]
      if (node.children.length > 1) continue
      if (isInteractiveActionControl(node) && node.tagName.toLowerCase() !== 'a') continue
      const t = cleanText(node.textContent || '')
      if (!t || t.length < 2 || seen.has(t)) continue
      seen.add(t)
      chunks.push(t)
      if (chunks.length >= 10) break
    }

    if (chunks.length >= 2) {
      // Pick date if any short chunk looks like a date/time
      for (let i = chunks.length - 1; i >= 0; i--) {
        if (DATE_CELL_RE.test(chunks[i])) {
          dateText = chunks.splice(i, 1)[0]
          break
        }
      }
      if (!sender) sender = chunks.shift() || ''
      else if (chunks[0] && chunks[0].toLowerCase() === sender.toLowerCase()) chunks.shift()
      subject = (chunks.shift() || '').slice(0, 180)
      snippet = chunks.join(' ').slice(0, 260)
    } else if (aria) {
      // Fallback: accessible label on the row itself
      subject = aria.slice(0, 180)
      snippet = aria.slice(180, 400)
    }
  }

  // Fallback sender email extraction from text if needed
  if (!senderEmail) {
    const m = `${sender} ${subject} ${snippet}`.match(EMAIL_RE)
    if (m) senderEmail = m[0].toLowerCase()
  }

  // Extract direct safe thread URL if present on a link inside the row
  let href = ''
  const link = el.querySelector('a[href]') as HTMLAnchorElement | null
  if (link) {
    const rawHref = link.getAttribute('href') || ''
    if (rawHref && !/^mailto:|^javascript:/i.test(rawHref)) {
      try {
        href = new URL(rawHref, location.href).href
      } catch {
        href = ''
      }
    }
  }

  // Unread detection from ARIA or bold typography (never language-dependent)
  let unread = false
  const ariaLabel = (el.getAttribute('aria-label') || '').toLowerCase()
  if (el.getAttribute('data-unread') === 'true' || /\bunread\b/i.test(ariaLabel)) {
    unread = true
  } else {
    try {
      const sample = el.querySelector('strong, b, [role="gridcell"] span') || el
      const weight = Number(getComputedStyle(sample).fontWeight)
      if (!Number.isNaN(weight) && weight >= 600) unread = true
    } catch {
      unread = false
    }
  }

  if (!sender && !senderEmail && !subject) return null
  return {
    index,
    sender: sender.slice(0, 120),
    senderEmail: senderEmail.slice(0, 120),
    subject: subject.slice(0, 180),
    snippet: snippet.slice(0, 260),
    dateText: dateText.slice(0, 40),
    href,
    unread
  }
}

export function readEmailInbox(maxRows = 45): EmailInboxSnapshot {
  const needsSignIn = showsPasswordField(document)
  const main = document.querySelector('main, [role="main"]') || document.body
  const limit = Math.max(5, Math.min(80, Number(maxRows) || 45))

  // Clear previous read-only markers
  const prev = document.querySelectorAll('[data-af-mail-idx]')
  for (let i = 0; i < prev.length; i++) prev[i].removeAttribute('data-af-mail-idx')

  if (needsSignIn || !main) {
    return { url: location.href, title: document.title || '', needsSignIn, rowCount: 0, rows: [] }
  }

  const candidates = collectRowCandidates(main)
  const rows: InboxRowRead[] = []
  for (let i = 0; i < candidates.length && rows.length < limit; i++) {
    const el = candidates[i]
    const parsed = parseInboxRow(el, rows.length)
    if (!parsed) continue
    el.setAttribute('data-af-mail-idx', String(parsed.index))
    rows.push(parsed)
  }

  return {
    url: location.href,
    title: document.title || '',
    needsSignIn,
    rowCount: candidates.length,
    rows
  }
}

/**
 * Strictly read-only row opener: clicks the message subject/text surface of a row previously
 * indexed by `readEmailInbox`. Never clicks checkboxes, action buttons, or toolbar controls.
 */
export function openEmailRow(args: {
  index: number
  expectedSubject?: string
  expectedSender?: string
}): { ok: boolean; reason?: string; href?: string } {
  const idx = Number(args?.index)
  if (!Number.isInteger(idx) || idx < 0) return { ok: false, reason: 'invalid-index' }
  const row = document.querySelector(`[data-af-mail-idx="${idx}"]`) as HTMLElement | null
  if (!row || !isRendered(row) || inPageChrome(row)) {
    return { ok: false, reason: 'row-missing' }
  }

  const rowText = cleanText(row.textContent || '').toLowerCase()
  const expSub = cleanText(args.expectedSubject || '').toLowerCase().slice(0, 40)
  const expSender = cleanText(args.expectedSender || '').toLowerCase().slice(0, 30)
  if (expSub && !rowText.includes(expSub.slice(0, 18)) && (!expSender || !rowText.includes(expSender.slice(0, 12)))) {
    return { ok: false, reason: 'row-changed' }
  }

  // Pick a safe non-action click target inside the row (prefer subject link or middle text cell)
  let target: HTMLElement | null = null
  const safeLink = row.querySelector('a[href]:not([href^="mailto:"]):not([href^="javascript:"])') as HTMLAnchorElement | null
  if (safeLink && isRendered(safeLink) && !isInteractiveActionControl(safeLink)) {
    target = safeLink
  }
  if (!target) {
    const cells = row.querySelectorAll('[role="gridcell"], td, span, div, h3, h4')
    for (let i = 0; i < cells.length; i++) {
      const c = cells[i] as HTMLElement
      if (!isRendered(c) || isInteractiveActionControl(c)) continue
      if (c.closest('button, input, [role="checkbox"], [role="button"], [role="toolbar"], [role="menu"]')) continue
      const t = cleanText(c.textContent || '')
      if (t.length >= 6 && (!expSub || t.toLowerCase().includes(expSub.slice(0, 16)))) {
        // Prefer the deepest safe descendant so both inner handlers and bubbling row handlers fire
        if (!target || target.contains(c)) target = c
      }
    }
  }
  if (!target && !isInteractiveActionControl(row)) {
    target = row
  }
  if (!target) return { ok: false, reason: 'no-safe-target' }

  try {
    target.scrollIntoView({ block: 'center', behavior: 'instant' as ScrollBehavior })
  } catch {
    // ignore
  }
  target.click()
  const href = target instanceof HTMLAnchorElement ? target.href : ''
  return { ok: true, href }
}

/**
 * Reads an opened email thread strictly read-only: subject, sender addresses, date, full body text,
 * and non-chrome links (attached/linked PDFs, Google Docs, handouts, LMS links).
 */
export function readEmailThread(): EmailThreadRead {
  const needsSignIn = showsPasswordField(document)
  const main = document.querySelector('main, [role="main"]') || document.body
  if (needsSignIn || !main) {
    return {
      url: location.href,
      title: document.title || '',
      needsSignIn,
      subject: '',
      senders: [],
      dateText: '',
      bodyText: '',
      links: []
    }
  }

  // Subject from primary heading inside main
  let subject = ''
  const headings = main.querySelectorAll('h1, h2, [role="heading"]')
  for (let i = 0; i < headings.length; i++) {
    const h = headings[i]
    if (!isRendered(h) || inPageChrome(h)) continue
    const t = cleanText(h.textContent || '')
    if (t.length >= 3 && t.length <= 220) {
      subject = t
      break
    }
  }

  // Senders from structural email attributes inside main
  const senders: Array<{ name: string; email: string }> = []
  const seenEmails = new Set<string>()
  const idNodes = main.querySelectorAll('[email], [data-hovercard-id], a[href^="mailto:"], [title*="@"]')
  for (let i = 0; i < idNodes.length && senders.length < 12; i++) {
    const el = idNodes[i]
    if (!isRendered(el) || inPageChrome(el)) continue
    const found = extractEmailFromAttrs(el)
    if (found.email && !seenEmails.has(found.email)) {
      seenEmails.add(found.email)
      senders.push(found)
    }
  }

  // Date
  let dateText = ''
  const timeEl = main.querySelector('time')
  if (timeEl && isRendered(timeEl)) {
    dateText = cleanText(timeEl.getAttribute('datetime') || timeEl.textContent || '').slice(0, 60)
  }

  // Message body: prefer article/message containers inside main, else main text minus chrome
  const articles = main.querySelectorAll('[role="article"], article, [role="document"], [data-message-id]')
  const bodyParts: string[] = []
  const seenText = new Set<string>()
  const collectFrom = (el: Element): void => {
    const text = (el as HTMLElement).innerText || el.textContent || ''
    const cleaned = text
      .split(/\r?\n/)
      .map((line) => line.replace(/\s+/g, ' ').trim())
      .filter((line) => line.length > 0)
      .join('\n')
    if (cleaned.length >= 20 && !seenText.has(cleaned)) {
      seenText.add(cleaned)
      bodyParts.push(cleaned)
    }
  }

  for (let i = 0; i < articles.length; i++) {
    const a = articles[i]
    if (!isRendered(a) || inPageChrome(a)) continue
    collectFrom(a)
  }
  if (bodyParts.length === 0) {
    collectFrom(main)
  }
  const bodyText = bodyParts.join('\n\n---\n\n').slice(0, 16_000)

  // Non-chrome links inside the message (Google Docs, Drive, Dropbox, PDFs, LMS links)
  const links: Array<{ text: string; href: string }> = []
  const seenHref = new Set<string>()
  const linkRoot = articles.length > 0 ? main : main
  const anchors = linkRoot.querySelectorAll('a[href]')
  for (let i = 0; i < anchors.length && links.length < 25; i++) {
    const a = anchors[i] as HTMLAnchorElement
    if (!isRendered(a) || inPageChrome(a)) continue
    const raw = a.getAttribute('href') || ''
    if (!raw || /^mailto:|^javascript:|^#/i.test(raw)) continue
    let href = ''
    try {
      href = new URL(raw, location.href).href
    } catch {
      continue
    }
    if (!/^https?:\/\//i.test(href) || seenHref.has(href)) continue
    // Skip obvious unsubscribe/tracking/privacy links
    if (/unsubscribe|opt-?out|privacy-?policy|terms-of-service|manage-?preferences/i.test(href)) continue
    seenHref.add(href)
    links.push({
      text: cleanText(a.textContent || a.getAttribute('aria-label') || a.getAttribute('title') || '').slice(0, 120),
      href
    })
  }

  return {
    url: location.href,
    title: document.title || '',
    needsSignIn,
    subject,
    senders,
    dateText,
    bodyText,
    links
  }
}
