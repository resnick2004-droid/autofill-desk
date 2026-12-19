/**
 * Script-driven table-of-contents entries (electron/.../portal/fallback/reactive-grounding.ts):
 * `javascript:` / `#` anchors, onclick-only anchors and ARIA tree items, which href-based link
 * scouting cannot see. `inPageNavEntries` lists them (reads only); `inPageNavClick` clicks the first
 * whose text is the one asked for (anchors first, tree items as a fallback).
 */
import { outlineEntryElements } from '../course/outline'
import { collectShadowRoots } from './roots'

const ENTRY_SELECTOR = 'a[href^="javascript" i], a[href="#"], a:not([href])[onclick], [role="treeitem"]'

interface InPageNavEntry {
  text: string
  context: string
  selected: boolean
  /** The entry's own aria-expanded state; absent when it declares none (then it is not known to be a disclosure). */
  expanded?: boolean
  /** The course outline reader's structural rule lists this entry (course/outline.ts): an item of a table of contents, not a loose script-driven control. */
  toc?: boolean
}

function cleanInline(s: unknown): string {
  return String(s || '').replace(/ /g, ' ').split('\n')[0].replace(/\s+/g, ' ').trim()
}

function isHidden(el: any): boolean {
  try {
    const r = el.getBoundingClientRect()
    const cs = getComputedStyle(el)
    return (r.width === 0 && r.height === 0) || cs.visibility === 'hidden' || cs.display === 'none'
  } catch (e) {
    return false
  }
}

export function inPageNavEntries(): string {
  const roots = collectShadowRoots()
  const toc = outlineEntryElements()
  const out: InPageNavEntry[] = []
  const seen: Record<string, number> = {}
  roots.forEach(function (root) {
    root.querySelectorAll(ENTRY_SELECTOR).forEach(function (el: any) {
      if (isHidden(el)) return
      const text = cleanInline(
        el.getAttribute('aria-label') && el.getAttribute('role') === 'treeitem' ? el.getAttribute('aria-label') : el.innerText || el.textContent || ''
      )
      if (!text || text.length < 3 || text.length > 140 || seen[text.toLowerCase()]) return
      seen[text.toLowerCase()] = 1
      const holder = el.closest('li, [role="treeitem"]') || el.parentElement
      const cls = holder && typeof holder.className === 'string' ? holder.className : ''
      // Open entry: aria-selected/current, a "...Selected..." state class on its item, or a
      // DISPLAYED screen-reader "selected" marker (trees ship a hidden display:none marker on every
      // item; only the open one shows it).
      let selected =
        !!el.closest('[aria-selected="true"], [aria-current]:not([aria-current="false"])') ||
        cls.split(/\s+/).some(function (c: string) {
          return /selected/i.test(c) && !/(?:un|not)-?selected/i.test(c)
        })
      if (!selected && holder && holder.tagName === 'LI') {
        const marks = holder.querySelectorAll('span, div')
        for (let mi = 0; mi < marks.length && mi < 80; mi++) {
          const mk = marks[mi]
          if (mk.children.length !== 0 || mk.closest('li') !== holder) continue
          if (String(mk.textContent || '').trim().toLowerCase() !== 'selected') continue
          try {
            if (getComputedStyle(mk).display === 'none') continue
          } catch (e) {
            continue
          }
          selected = true
          break
        }
      }
      const ctx = holder
        ? String(holder.innerText || holder.textContent || '')
            .replace(/\s+/g, ' ')
            .trim()
            .slice(0, 220)
        : ''
      const exp = el.getAttribute('aria-expanded') || (holder && holder.getAttribute ? holder.getAttribute('aria-expanded') : null)
      const entry: InPageNavEntry = { text: text, context: ctx, selected: selected }
      if (exp === 'true' || exp === 'false') entry.expanded = exp === 'true'
      if (toc.indexOf(el) >= 0) entry.toc = true
      out.push(entry)
    })
  })
  return JSON.stringify(out.slice(0, 200))
}

export interface InPageNavClickArgs {
  /** The entry's text, lower-cased */
  want: string
}

export function inPageNavClick(args: InPageNavClickArgs): string {
  const want = args.want
  function cleanLower(s: unknown): string {
    return cleanInline(s).toLowerCase()
  }
  const roots = collectShadowRoots()
  // Anchors first (they carry the onclick handler), tree items only as a fallback
  const PASSES = ['a[href^="javascript" i], a[href="#"], a:not([href])[onclick]', '[role="treeitem"]']
  for (let p = 0; p < PASSES.length; p++)
    for (let r = 0; r < roots.length; r++) {
      const els: any = roots[r].querySelectorAll(PASSES[p])
      for (let i = 0; i < els.length; i++) {
        const el = els[i]
        const t =
          el.getAttribute('role') === 'treeitem' && el.getAttribute('aria-label')
            ? cleanLower(el.getAttribute('aria-label'))
            : cleanLower(el.innerText || el.textContent || '')
        if (t === want) {
          try {
            el.scrollIntoView({ block: 'center' })
          } catch (e) {}
          el.click()
          return 'clicked'
        }
      }
    }
  return 'missing'
}
