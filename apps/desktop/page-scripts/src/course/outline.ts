/**
 * A course's table of contents read as its outline, on a portal no connector serves
 * (electron/.../portal/course/outline-source.ts). Structure only: no words are read to decide
 * anything, so it holds in any language.
 *
 * `courseOutline()` reads; `courseOutlineOpen()` clicks ONE entry, and only an entry the read lists
 * (both go through `collectGroups`, so the click can reach nothing else).
 *
 * A GROUP is a table of contents made of script-driven entries: the entries that are items of one
 * list container (`ul`, `ol`, `[role=group]`; every item of one `[role=tree]` belongs to the tree),
 * at least three of them. An entry is a `javascript:` / `#` anchor, an anchor with a click handler
 * and no address, a disclosure button (a button that carries `aria-expanded`: it only shows or
 * hides part of the page), or an ARIA tree item — what href-based link reading cannot follow.
 *
 * THE SAFETY RULE. A page holds other script-driven controls: sign out, a language switch, a
 * "clear selection" command. None of them may ever be clicked by a walk through the course, so an
 * entry is listed only when ALL of this holds, by structure:
 *  - it is an item of a list container that holds at least three such entries;
 *  - nothing that contains it (through shadow hosts too) is the page's banner or footer (`header`,
 *    `footer`, banner, contentinfo — any of them, also one inside a section), a search landmark, a
 *    dialog, a bar or menu of commands (toolbar, menubar, menu, tablist), or an editor's own frame;
 *  - it keeps no state (`aria-pressed`, `aria-checked`), opens no pop-up (`aria-haspopup`), carries
 *    no command or choice role (menu item, tab, checkbox, switch, radio, option), declares no
 *    changing request on itself (shared/change-request.ts), downloads nothing, is not disabled,
 *    and is not a button that sends a form (a button inside a form that is not `type="button"`);
 *  - the student can see it (rendered, not hidden from assistive technology, not inert).
 * A navigation landmark does not exclude: a course's table of contents is very often one.
 *
 * SECTIONS serve a server-rendered course page: inside the page's main content (the generic
 * reader's rule, grounding/material-page.ts) the headings in document order, each with the links
 * that follow it up to the next heading, through open shadow roots (a web component's heading
 * counts like one in the page). Links in page chrome (shared/chrome.ts) are left out.
 */
import { mainContentRoot } from '../grounding/material-page'
import { collectShadowRoots } from '../grounding/roots'
import { idRef, roleOf } from '../shared/aria'
import { afSendsChange } from '../shared/change-request'
import { inPageChrome, inPageChromeOutsideNavigation } from '../shared/chrome'
import { isRendered, showsPasswordField } from '../shared/shown'
import { clean } from '../shared/text'

/**
 * What can be an entry apart from a tree item: a script-driven anchor, or a disclosure button — a
 * control that says it only shows or hides part of the page (`aria-expanded`), which is reading
 * (AGENTS.md "Controls that keep a state").
 */
const CONTROL_SELECTOR =
  'a[href^="javascript" i], a[href="#"], a:not([href])[onclick], button[aria-expanded], [role="button"][aria-expanded]'
const ENTRY_SELECTOR = CONTROL_SELECTOR + ', [role="treeitem"]'
const LIST_SELECTOR = 'ul, ol, [role="tree"], [role="group"]'
const ITEM_SELECTOR = 'li, [role="treeitem"], [role="listitem"]'
/** Regions whose controls act on the page or the session: nothing inside one is a table of contents. */
const NEVER_REGION =
  'header, footer, [role="banner"], [role="contentinfo"], search, [role="search"], dialog, [role="dialog"], [role="alertdialog"], menu, [role="toolbar"], [role="menubar"], [role="menu"], [role="tablist"]'
/** Roles of commands and choices: an element carrying one is no table-of-contents entry. */
const COMMAND_ROLES: { [role: string]: number } = { menuitem: 1, menuitemcheckbox: 1, menuitemradio: 1, tab: 1, checkbox: 1, switch: 1, radio: 1, option: 1 }

const MIN_GROUP_ENTRIES = 3
const MAX_GROUP_ENTRIES = 200
const MAX_ENTRY_LINKS = 80
const MAX_SECTIONS = 150
const MAX_SECTION_LINKS = 200
/** Elements looked at under the main content while reading sections. */
const MAX_SECTION_ELEMENTS = 40000
const MAX_LABEL = 140

export interface OutlineLink {
  text: string
  href: string
}

export interface OutlineEntry {
  /** The entry's own visible label, first line (text kept for screen readers only is left out). */
  text: string
  selected: boolean
  /** From `aria-expanded`, when the entry or its item carries it. */
  expanded?: boolean
  /**
   * True when the entry is, or is labelled by, a link to an address: a click on it would leave the
   * page, so it is never clicked. What it holds is read where it stands.
   */
  navigates?: boolean
  /** Nesting, from 0: `aria-level`, else how deep the item sits in its tree. */
  level: number
  /** The links shown inside what the entry opens: the element it controls, else its own item. */
  links: OutlineLink[]
}

export interface OutlineGroup {
  kind: 'list' | 'tree'
  entries: OutlineEntry[]
}

export interface OutlineSection {
  heading: string
  /** 1–6; 0 for the links that stand before the first heading. */
  level: number
  links: OutlineLink[]
}

interface FoundEntry extends OutlineEntry {
  el: Element
}

interface FoundGroup {
  kind: 'list' | 'tree'
  container: Element
  entries: FoundEntry[]
}

/** The element that hosts the shadow root an element lives in, or null. */
function hostOf(el: Element): Element | null {
  const root: any = el.getRootNode ? el.getRootNode() : null
  return root && root.host ? (root.host as Element) : null
}

/** Whether the element or anything that contains it, through shadow hosts, matches. */
function composedSome(el: Element, test: (n: Element) => boolean): boolean {
  for (let n: Element | null = el, guard = 0; n && guard < 40; n = hostOf(n), guard++) {
    if (test(n)) return true
  }
  return false
}

function inNeverRegion(el: Element): boolean {
  return composedSome(el, function (n) {
    return Boolean(n.closest(NEVER_REGION)) || inPageChromeOutsideNavigation(n)
  })
}

function outOfReach(el: Element): boolean {
  if (!isRendered(el)) return true
  return composedSome(el, function (n) {
    return Boolean(n.closest('[aria-hidden="true"], [inert]'))
  })
}

/** An entry that keeps a state, opens a pop-up, is a command or sends a changing request. */
function actsOnThePage(el: Element): boolean {
  if (el.hasAttribute('aria-pressed') || el.hasAttribute('aria-checked')) return true
  if (el.querySelector('[aria-pressed], [aria-checked]')) return true
  const popup = clean(el.getAttribute('aria-haspopup')).toLowerCase()
  if (popup && popup !== 'false') return true
  if (el.hasAttribute('download') || el.hasAttribute('disabled')) return true
  if (el.closest('[aria-disabled="true"]')) return true
  const role = roleOf(el)
  if (role !== 'treeitem' && COMMAND_ROLES[role]) return true
  // A button that belongs to a form sends the form unless it says it is only a button
  if (String(el.tagName).toUpperCase() === 'BUTTON' && (el as HTMLButtonElement).form && clean(el.getAttribute('type')).toLowerCase() !== 'button') return true
  return afSendsChange(el)
}

/**
 * Text kept for screen readers only: a box of at most one pixel (a count, a "selected" marker), or
 * one placed wholly off the page's left or top edge, where no scrolling shows it.
 */
function visuallyHidden(el: Element): boolean {
  try {
    const cs = getComputedStyle(el)
    if (cs.display === 'contents') return false
    const r = el.getBoundingClientRect()
    if (r.width <= 1 || r.height <= 1) return true
    return r.right + (window.scrollX || 0) <= 0 || r.bottom + (window.scrollY || 0) <= 0
  } catch (e) {
    return false
  }
}

function isBlock(el: Element): boolean {
  try {
    return /^(block|flex|grid|list-item|table|flow-root)/.test(getComputedStyle(el).display)
  } catch (e) {
    return false
  }
}

/** The first line of what the element shows, '' when it shows no text (an icon named only for screen readers). */
function shownLabel(el: Element): string {
  const parts: string[] = []
  const walk = function (node: Node, depth: number): void {
    for (let c = node.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 3) {
        parts.push(c.nodeValue || '')
        continue
      }
      if (c.nodeType !== 1) continue
      const e = c as Element
      const tag = String(e.tagName).toUpperCase()
      if (tag === 'SCRIPT' || tag === 'STYLE' || tag === 'TEMPLATE' || tag === 'SVG') continue
      if (tag === 'BR') {
        parts.push('\n')
        continue
      }
      if (!isRendered(e) || visuallyHidden(e)) continue
      const block = isBlock(e)
      if (block) parts.push('\n')
      if (depth < 12) walk(e, depth + 1)
      if (block) parts.push('\n')
    }
  }
  walk(el, 0)
  const lines = parts.join('').split('\n')
  for (let i = 0; i < lines.length; i++) {
    const line = clean(lines[i])
    if (line) return line.slice(0, MAX_LABEL)
  }
  return ''
}

/** The element's own visible label; for one that shows no text, the name it gives itself. */
function visibleLabel(el: Element): string {
  return shownLabel(el) || clean(el.getAttribute('aria-label') || el.getAttribute('title')).slice(0, MAX_LABEL)
}

function absoluteLink(a: Element): string {
  const href = String((a as HTMLAnchorElement).href || '')
  if (!/^https?:\/\//i.test(href)) return ''
  if (href === window.location.href || /#$/.test(href)) return ''
  return href
}

function linkText(a: Element): string {
  // What the link shows: text kept for screen readers only ("opens in a new window") is no part of its title
  return visibleLabel(a) || clean((a as HTMLElement).innerText || a.textContent).slice(0, MAX_LABEL)
}

/** Whether `a` sits in a group nested inside the tree item (one of its children, not its label). */
function insideOwnGroup(a: Element, item: Element): boolean {
  const g = a.closest('[role="group"]')
  return Boolean(g) && g !== item && item.contains(g as Element)
}

/** Whether a tree item is, or is labelled by, a link to an address (not one of its children's links). */
function addressedLabel(el: Element): boolean {
  if (String(el.tagName).toUpperCase() === 'A') return absoluteLink(el) !== ''
  const anchors = el.querySelectorAll('a[href]')
  for (let i = 0; i < anchors.length; i++) {
    const a = anchors[i]
    if (a.closest('[role="treeitem"]') === el && !insideOwnGroup(a, el) && absoluteLink(a) !== '') return true
  }
  return false
}

/** Whether a tree item says it can be open or closed: on itself or on its own list item. */
function statesOpenOrClosed(el: Element, container: Element): boolean {
  if (el.hasAttribute('aria-expanded')) return true
  const item = el.closest(ITEM_SELECTOR)
  return Boolean(item) && item !== el && container.contains(item as Element) && (item as Element).hasAttribute('aria-expanded')
}

/** The element an entry opens: the one it names (`aria-controls`, `aria-owns`), else its own item. */
function openedRegion(el: Element, container: Element): Element | null {
  const named = clean(el.getAttribute('aria-controls') || el.getAttribute('aria-owns')).split(' ')
  for (let i = 0; i < named.length; i++) {
    const hit = named[i] ? idRef(el, named[i]) : null
    if (hit) return hit
  }
  const item = el.closest(ITEM_SELECTOR)
  return item && item !== container && container.contains(item) ? item : null
}

/** Links of an entry's own item looked at. */
const MAX_ITEM_LINKS = 40

/**
 * Whether a script-driven control is a command on an item that has its own link, in any language:
 * its list item holds, outside anything nested in it, a link to an address, and the control's name
 * is that link's text with more words ("Dismiss <title>"). The link is the way to the item; the
 * control does something else to it. A control or item that says it opens and closes
 * (`aria-expanded`) is a disclosure and is not asked.
 */
function commandOnItem(el: Element, container: Element, shown: string): boolean {
  if (statesOpenOrClosed(el, container)) return false
  const item = el.closest(ITEM_SELECTOR)
  if (!item || item === el || !container.contains(item)) return false
  const names: string[] = []
  const given = [shown, clean(el.getAttribute('aria-label')), clean(el.getAttribute('title'))]
  for (let i = 0; i < given.length; i++) if (given[i]) names.push(given[i].toLowerCase())
  const links = item.querySelectorAll('a[href]')
  for (let i = 0; i < links.length && i < MAX_ITEM_LINKS; i++) {
    const a = links[i]
    if (a === el || a.contains(el) || el.contains(a) || absoluteLink(a) === '') continue
    // What is nested in the item is its content, not its own link
    const nested = a.closest(LIST_SELECTOR)
    if (nested && nested !== container && item.contains(nested)) continue
    const text = shownLabel(a).toLowerCase()
    if (text.length < 4) continue
    for (let k = 0; k < names.length; k++) if (names[k].length > text.length && names[k].indexOf(text) >= 0) return true
  }
  return false
}

function levelOf(el: Element, container: Element, kind: 'list' | 'tree'): number {
  const item = el.closest(ITEM_SELECTOR)
  const stated = Number(el.getAttribute('aria-level') || (item ? item.getAttribute('aria-level') : '') || 0)
  if (stated >= 1) return Math.min(12, Math.floor(stated) - 1)
  if (kind !== 'tree') return 0
  // A tree without stated levels: each nested group above the item is one level
  let depth = 0
  for (let p = el.parentElement; p && p !== container; p = p.parentElement) {
    if (roleOf(p) === 'group') depth++
  }
  return Math.min(12, depth)
}

/**
 * Every table of contents on the page, in document order (open shadow roots after the document).
 * The one place that says what an entry is: the read and the click both use it.
 */
function collectGroups(): FoundGroup[] {
  const roots = collectShadowRoots()
  const groups: FoundGroup[] = []
  const byContainer: Array<{ container: Element; group: FoundGroup }> = []
  const groupOf = function (container: Element): FoundGroup {
    for (let i = 0; i < byContainer.length; i++) if (byContainer[i].container === container) return byContainer[i].group
    const g: FoundGroup = { kind: roleOf(container) === 'tree' ? 'tree' : 'list', container: container, entries: [] }
    byContainer.push({ container: container, group: g })
    groups.push(g)
    return g
  }
  for (let r = 0; r < roots.length; r++) {
    let found: ArrayLike<Element> = []
    try {
      found = roots[r].querySelectorAll(ENTRY_SELECTOR)
    } catch (e) {
      found = []
    }
    for (let i = 0; i < found.length; i++) {
      const el = found[i]
      // A tree item whose own label is a script-driven anchor or a disclosure button: that
      // control carries the handler
      if (roleOf(el) === 'treeitem' && !el.matches(CONTROL_SELECTOR)) {
        const inner = el.querySelectorAll(CONTROL_SELECTOR)
        let labelled = false
        for (let k = 0; k < inner.length && !labelled; k++) labelled = inner[k].closest('[role="treeitem"]') === el
        if (labelled) continue
      }
      const container = el.closest('[role="tree"]') || (el.parentElement ? el.parentElement.closest(LIST_SELECTOR) : null)
      if (!container || container === el) continue
      if (inNeverRegion(el) || outOfReach(el) || actsOnThePage(el)) continue
      // A tree item that is, or is labelled by, a link to an address stays a link whatever role it
      // carries. One that says nothing about being open or closed holds nothing: it is an item of
      // the entry above it, read as that entry's link. One that does is a unit, listed and never clicked.
      const navigates = roleOf(el) === 'treeitem' && addressedLabel(el)
      if (navigates && !statesOpenOrClosed(el, container)) continue
      // An entry of a table of contents shows its own title: a control that shows no text (an
      // icon named only for screen readers) is a command, not a unit
      const text = shownLabel(el)
      if (!text) continue
      // … and a control named after another link of its own item is a command on that item
      if (commandOnItem(el, container, text)) continue
      const g = groupOf(container)
      if (g.entries.length >= MAX_GROUP_ENTRIES) continue
      const item = el.closest(ITEM_SELECTOR)
      const state = function (name: string): string {
        return clean(el.getAttribute(name) || (item && container.contains(item) ? item.getAttribute(name) : '')).toLowerCase()
      }
      const current = state('aria-current')
      const entry: FoundEntry = {
        el: el,
        text: text,
        selected: state('aria-selected') === 'true' || (current !== '' && current !== 'false'),
        level: levelOf(el, container, g.kind),
        links: []
      }
      const expanded = state('aria-expanded')
      if (expanded === 'true') entry.expanded = true
      else if (expanded === 'false') entry.expanded = false
      if (navigates) entry.navigates = true
      g.entries.push(entry)
    }
  }
  return groups.filter(function (g) {
    return g.entries.length >= MIN_GROUP_ENTRIES
  })
}

/**
 * The elements the outline reader lists as table-of-contents entries (the same structural rule: an
 * item of a list of at least three, outside any bar of commands or banner, keeping no state). The
 * table-of-contents click of the course reading asks it whether a script-driven entry is one.
 */
export function outlineEntryElements(): Element[] {
  const out: Element[] = []
  const groups = collectGroups()
  for (let i = 0; i < groups.length; i++) for (let k = 0; k < groups[i].entries.length; k++) out.push(groups[i].entries[k].el)
  return out
}

/** Fills each entry's `links`: the links shown in what it opens, not those of an entry nested in it. */
function readEntryLinks(group: FoundGroup): void {
  const regions: Array<Element | null> = group.entries.map(function (e) {
    return openedRegion(e.el, group.container)
  })
  for (let i = 0; i < group.entries.length; i++) {
    const region = regions[i]
    if (!region) continue
    const seen: { [href: string]: number } = {}
    const anchors = region.querySelectorAll('a[href]')
    for (let k = 0; k < anchors.length && group.entries[i].links.length < MAX_ENTRY_LINKS; k++) {
      const a = anchors[k]
      const href = absoluteLink(a)
      if (!href || seen[href] || a === group.entries[i].el) continue
      // What a folded unit that is never clicked holds is read where it stands, shown or not
      if (!isRendered(a) && !(group.entries[i].navigates && group.entries[i].expanded === false)) continue
      // The unit's own label is not one of its items
      if (group.entries[i].navigates && a.closest('[role="treeitem"]') === group.entries[i].el && !insideOwnGroup(a, group.entries[i].el)) continue
      let deeper = false
      for (let j = 0; j < regions.length && !deeper; j++) {
        const other = regions[j]
        deeper = Boolean(other) && other !== region && region.contains(other) && (other as Element).contains(a)
      }
      if (deeper) continue
      const text = linkText(a)
      if (!text) continue
      seen[href] = 1
      group.entries[i].links.push({ text: text, href: href })
    }
  }
}

function headingLevel(el: Element): number {
  const tag = /^H([1-6])$/.exec(String(el.tagName).toUpperCase())
  if (tag) return Number(tag[1])
  if (roleOf(el) !== 'heading') return 0
  const stated = Math.floor(Number(el.getAttribute('aria-level') || 2))
  return stated >= 1 && stated <= 6 ? stated : 2
}

function readSections(): OutlineSection[] {
  const main = mainContentRoot()
  const out: OutlineSection[] = []
  if (!main) return out
  let current: OutlineSection = { heading: '', level: 0, links: [] }
  const seen: { [href: string]: number } = {}
  /** The address the current heading itself links to ('' when it links nowhere). */
  let own = ''
  const push = function (): void {
    // A heading that is a link and has other links under it is a unit: its own address is the
    // unit's, not one of its items. A heading with nothing else under it keeps its link (it is an item)
    if (own && current.links.length > 1) {
      current.links = current.links.filter(function (l) {
        return l.href !== own
      })
    }
    own = ''
    if (out.length < MAX_SECTIONS && (current.heading || current.links.length > 0)) out.push(current)
  }
  const inChrome = function (el: Element): boolean {
    return composedSome(el, inPageChrome)
  }
  const visit = function (el: Element): void {
    const level = headingLevel(el)
    if (level > 0) {
      if (!isRendered(el) || inChrome(el)) return
      const heading = visibleLabel(el)
      if (!heading) return
      push()
      current = { heading: heading, level: level, links: [] }
      return
    }
    if (String(el.tagName).toUpperCase() !== 'A' || !el.hasAttribute('href') || current.links.length >= MAX_SECTION_LINKS) return
    const href = absoluteLink(el)
    if (!href || seen[href] || !isRendered(el) || inChrome(el)) return
    const text = linkText(el)
    if (!text) return
    seen[href] = 1
    current.links.push({ text: text, href: href })
    if (!own && current.links.length === 1 && composedSome(el, function (n) { return Boolean(n.closest('h1, h2, h3, h4, h5, h6, [role="heading"]')) })) own = href
  }
  walkComposed(main, visit, { left: MAX_SECTION_ELEMENTS })
  push()
  return out
}

/**
 * Every element under `root` in document order, an element's open shadow root before its own
 * children (a heading or a link inside a web component counts like one in the page).
 */
function walkComposed(root: Element | ShadowRoot, visit: (el: Element) => void, budget: { left: number }): void {
  for (let c = root.firstElementChild; c && budget.left > 0; c = c.nextElementSibling) {
    budget.left--
    visit(c)
    const shadow = (c as any).shadowRoot as ShadowRoot | null
    if (shadow) walkComposed(shadow, visit, budget)
    walkComposed(c, visit, budget)
  }
}

export function courseOutline(): string {
  let groups: OutlineGroup[] = []
  let sections: OutlineSection[] = []
  try {
    const found = collectGroups()
    for (let i = 0; i < found.length; i++) readEntryLinks(found[i])
    groups = found.map(function (g) {
      return {
        kind: g.kind,
        entries: g.entries.map(function (e) {
          const entry: OutlineEntry = { text: e.text, selected: e.selected, level: e.level, links: e.links }
          if (e.expanded !== undefined) entry.expanded = e.expanded
          if (e.navigates) entry.navigates = true
          return entry
        })
      }
    })
  } catch (e) {
    groups = []
  }
  try {
    sections = readSections()
  } catch (e) {
    sections = []
  }
  let hasPassword = false
  try {
    hasPassword = showsPasswordField(document)
  } catch (e) {
    hasPassword = false
  }
  return JSON.stringify({ url: String(window.location.href), title: document.title || '', hasPassword: hasPassword, groups: groups, sections: sections })
}

export interface CourseOutlineOpenArgs {
  /** The group's place in `courseOutline().groups`. */
  group: number
  /** The entry's place in that group. */
  index: number
  /** The entry's text as it was read: the click is made only when it still stands there. */
  text: string
}

/**
 * Clicks one entry `courseOutline()` lists: the entry at that place of that group, and only when
 * its text is still the one given. `clicked` or `missing`.
 */
export function courseOutlineOpen(args: CourseOutlineOpenArgs): string {
  try {
    const group = Number(args && args.group)
    const index = Number(args && args.index)
    const text = String(args && typeof args.text === 'string' ? args.text : '')
    if (!text || !(group >= 0) || !(index >= 0) || Math.floor(group) !== group || Math.floor(index) !== index) return 'missing'
    const g = collectGroups()[group]
    const entry = g ? g.entries[index] : undefined
    // An entry that is a link to an address is never clicked: the click would leave the page
    if (!entry || entry.text !== text || entry.navigates) return 'missing'
    try {
      entry.el.scrollIntoView({ block: 'center' })
    } catch (e) {}
    ;(entry.el as HTMLElement).click()
    return 'clicked'
  } catch (e) {
    return 'missing'
  }
}
