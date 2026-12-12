/**
 * Non-answer controls: inputs on a page that are not where the student's answer goes.
 *
 * Universal pattern (not tied to any LMS): almost every portal page carries working controls that
 * look like text boxes to a form filler — a search box over a discussion, a "Page number" box in a
 * pager, a sort/"show N per page" dropdown, hidden helper inputs a framework renders for focus
 * management ("ignore"), honeypots ("leave this field blank"), and sign-in fields. Typing an answer
 * into any of them is wrong, and counting them as "filled" makes the status a lie. They are removed
 * from `fields` before any solver or filler sees the snapshot (applied next to
 * stripSelfTrackingControls in the snapshot builders).
 *
 * Signals are structural and language-level only: input type, autocomplete tokens, ARIA landmark
 * roles and labels, rendered size, and the wording of a control's own label/placeholder/options —
 * never a site's ids, classes or URLs.
 */
import type { DomFieldDescriptor, DomPageSnapshot } from '../../browser/types'

export type NonAnswerReason =
  | 'search'
  | 'pagination'
  | 'sort-or-view'
  | 'hidden'
  | 'internal'
  | 'sign-in'

const SEARCH_LABEL_RE =
  /^\s*(?:search|filter|find|quick\s+search|search\s+(?:for|by|in|within|this|the|all|topics?|threads?|posts?|courses?|content|discussions?)\b.*|filter\s+(?:by|results|list|items|threads|posts)\b.*|type\s+to\s+(?:search|filter)\b.*)\s*[.…:]*\s*$/i
const SEARCH_PLACEHOLDER_RE = /^\s*(?:search|filter)\b/i

const PAGINATION_RE =
  /^\s*(?:(?:go\s+to\s+|jump\s+to\s+|current\s+)?page(?:\s*(?:number|num\.?|no\.?|#))?|page\s+\d+\s+of\s+\d+|(?:results?|items?|rows?|entries|records|threads?|posts?|topics?)\s+per\s+page|per\s+page|page\s+size|show\s+\d*\s*(?:entries|rows|items|results|per\s+page)|(?:number\s+of\s+)?(?:results|items|rows)\s+to\s+(?:show|display))\s*:?\s*$/i
const PAGINATION_REGION_RE = /\b(?:pagination|pager|paging|page\s+navigation|pages)\b/i

const SORT_LABEL_RE =
  /^\s*(?:sort(?:\s+(?:by|order|threads?|posts?|results?|list))?|order\s+by|sorted\s+by|arrange\s+by|group\s+by|view(?:\s+(?:by|as|mode))?|display(?:\s+(?:as|mode))?|show(?:\s+only)?|filter(?:\s+by)?|layout|density)\s*:?\s*$/i
const SORT_OPTION_RE =
  /^\s*(?:newest(?:\s+first)?|oldest(?:\s+first)?|most\s+recent|least\s+recent|recent(?:\s+activity)?|latest|last\s+(?:post|reply|activity|updated)|date(?:\s+\w+)?|a\s*[-–]\s*z|z\s*[-–]\s*a|alphabetical(?:ly)?|ascending|descending|most\s+(?:replies|views|liked|popular|active)|unread(?:\s+first)?|all(?:\s+\w+)?|flagged|read|title|author|name|relevance|popular(?:ity)?|grid|list|compact|comfortable|\d+\s*(?:per\s+page)?)\s*$/i

const INTERNAL_LABEL_RE =
  /^\s*(?:ignore|ignored|do\s+not\s+(?:fill|use|type|edit|change|enter)(?:\s+.*)?|leave\s+(?:this\s+)?(?:field\s+)?(?:blank|empty)|(?:this\s+)?field\s+(?:should|must)\s+be\s+left\s+(?:blank|empty)|honey\s*pot|bot\s+(?:check|trap|field)|internal(?:\s+use(?:\s+only)?)?|for\s+(?:internal|system|office)\s+use(?:\s+only)?|hidden(?:\s+(?:field|input))?|focus\s+(?:trap|sentinel|guard))\s*[.!]?\s*$/i

const SIGN_IN_LABEL_RE =
  /^\s*(?:user\s*name|username|user\s*id|login(?:\s+(?:id|name))?|log\s*in\s+(?:id|name)|net\s*id|sign[-\s]?in\s+(?:id|name)|e-?mail\s+or\s+(?:user\s*name|phone)|one[-\s]time\s+(?:code|passcode|password)|verification\s+code|security\s+code|(?:2fa|mfa|authenticator)\s+code)\s*:?\s*$/i
const SIGN_IN_AUTOCOMPLETE_RE = /\b(?:username|current-password|new-password|one-time-code|webauthn)\b/i
const EMAIL_LABEL_RE = /^\s*(?:e-?mail(?:\s+address)?)\s*:?\s*$/i

const TEXTLIKE = new Set<DomFieldDescriptor['kind']>(['text', 'textarea'])

/** Why a field is not an answer slot, or null when it may be one. Pure. */
export function classifyNonAnswerField(f: DomFieldDescriptor): NonAnswerReason | null {
  const label = String(f.label || '').replace(/\s+/g, ' ').trim()
  const placeholder = String(f.placeholder || '').replace(/\s+/g, ' ').trim()
  const sig = f.signals || {}
  const region = String(sig.region || '')
  const kind = f.kind

  // Sign-in fields (a credential is never an answer).
  if (kind === 'text' || kind === 'textarea') {
    if (sig.inLoginForm) return 'sign-in'
    if (sig.autocomplete && SIGN_IN_AUTOCOMPLETE_RE.test(sig.autocomplete)) return 'sign-in'
    if (SIGN_IN_LABEL_RE.test(label)) return 'sign-in'
    if (sig.inputType === 'email' && EMAIL_LABEL_RE.test(label) && /\b(sign|log)\s*-?\s*in\b/i.test(region)) return 'sign-in'
  }

  // Internal / helper inputs that exist for the page's own machinery.
  if (INTERNAL_LABEL_RE.test(label) && (kind === 'text' || kind === 'textarea' || kind === 'checkbox')) {
    return 'internal'
  }

  // Search & filter boxes.
  if (kind === 'text' || kind === 'textarea') {
    if (sig.inputType === 'search' || sig.inSearch) return 'search'
    if (SEARCH_LABEL_RE.test(label)) return 'search'
    if (placeholder && SEARCH_PLACEHOLDER_RE.test(placeholder) && kind === 'text') return 'search'
    if (/\b(?:search|filter)\b/i.test(region) && kind === 'text') return 'search'
  }

  // Pagination & per-page controls.
  if (kind === 'text' || kind === 'select') {
    if (PAGINATION_RE.test(label)) return 'pagination'
    if (PAGINATION_REGION_RE.test(region)) return 'pagination'
  }

  // Sort / view / filter dropdowns: the label says so AND (when options exist) they read like orderings.
  if (kind === 'select' || kind === 'radio-group') {
    const opts = (f.options || []).map((o) => o.label)
    const sortLike = opts.length > 0 ? opts.filter((o) => SORT_OPTION_RE.test(o)).length / opts.length : 0
    if (SORT_LABEL_RE.test(label) && (opts.length === 0 || sortLike >= 0.5)) return 'sort-or-view'
    if (/^\s*sort\b/i.test(label)) return 'sort-or-view'
    if (/\b(?:sort|toolbar|view\s+options|display\s+options)\b/i.test(region) && sortLike >= 0.5) return 'sort-or-view'
  }

  // Rendered at zero size / clipped away / off-screen. Only for free-text boxes: real choice controls
  // and dropdowns are often visually hidden behind a styled stand-in (custom checkboxes, select widgets).
  if (TEXTLIKE.has(kind) && sig.visuallyHidden) return 'hidden'

  return null
}

export interface NonAnswerAnalysis {
  dropped: Array<{ id: string; label: string; reason: NonAnswerReason }>
}

export function analyzeNonAnswerControls(snap: Pick<DomPageSnapshot, 'fields'>): NonAnswerAnalysis {
  const dropped: NonAnswerAnalysis['dropped'] = []
  for (const f of snap.fields || []) {
    const reason = classifyNonAnswerField(f)
    if (reason) dropped.push({ id: f.id, label: f.label, reason })
  }
  return { dropped }
}

const escapeRe = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Removes one control's inline [[KIND id="…" …]] marker (SELECT/RADIO markers nest an options list). */
export function removeFieldMarker(text: string, id: string): string {
  const re = new RegExp(
    `\\s*\\[\\[(?:INPUT|TEXTAREA|SELECT|CHECKBOX|RADIO) id="${escapeRe(id)}"[^\\[\\]]*(?:\\[[^\\]]*\\])?[^\\[\\]]*\\]\\]\\s*`,
    'g'
  )
  return text.replace(re, ' ')
}

/**
 * Removes non-answer controls from a snapshot so no solver or filler can ever see them (and so the
 * "filled N" count can never include them). Pure — returns the same object when nothing changes.
 */
export function stripNonAnswerControls<T extends DomPageSnapshot>(snap: T): T {
  const a = analyzeNonAnswerControls(snap)
  // Controls that already hold a value are counted as "already answered" by the extractor. A search
  // box with leftover text, a sort dropdown or a page number must not make a page look like a
  // half-done question page (live 2026-12-10: a discussion topic counted 3 and skipped its editor).
  const answeredNonAnswer = (snap.answeredControls || [])
    .map((c) => ({ c, reason: classifyNonAnswerField({ id: '', ...c } as DomFieldDescriptor) }))
    .filter((x): x is { c: (typeof x)['c']; reason: NonAnswerReason } => x.reason !== null)
  if (!a.dropped.length && !answeredNonAnswer.length) return snap
  const drop = new Set(a.dropped.map((d) => d.id))
  let documentText = snap.documentText || ''
  for (const d of a.dropped) documentText = removeFieldMarker(documentText, d.id)
  return {
    ...snap,
    alreadyAnsweredCount: Math.max(0, (snap.alreadyAnsweredCount || 0) - answeredNonAnswer.length),
    answeredControls: (snap.answeredControls || []).filter((c) => !answeredNonAnswer.some((x) => x.c === c)),
    documentText,
    fields: snap.fields.filter((f) => !drop.has(f.id)),
    stepSubmitGroups: (snap.stepSubmitGroups || []).map((g) => ({
      ...g,
      unansweredFieldIds: g.unansweredFieldIds.filter((id) => !drop.has(id)),
      incorrectFieldIds: (g.incorrectFieldIds || []).filter((id) => !drop.has(id))
    })),
    nonAnswerControls: [
      ...a.dropped.map((d) => ({ label: d.label.slice(0, 80), reason: d.reason })),
      ...answeredNonAnswer.map((x) => ({ label: (x.c.label || x.c.value || '').slice(0, 80), reason: x.reason }))
    ]
  }
}

