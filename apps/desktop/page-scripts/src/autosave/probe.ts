/**
 * Autosave probe (read-only): collects inline scripts, visible text and autosave-labelled elements
 * across the document and same-origin frames (three levels deep) and classifies them with the two
 * patterns of browser/autosave-guard.ts (their one source of truth; they arrive as arguments).
 * `<input type="search" autosave>` (a browser search-history hint) is ignored.
 * Returns `{autosave, signals}` as JSON (AutosaveVerdict).
 */

/** Arguments passed by `buildAutosaveProbeScript()` as a JSON literal: the two pattern sources. */
export interface AutosaveProbeArgs {
  /** AUTOSAVE_SCRIPT_RE_SOURCE (case-insensitive) */
  scriptRe: string
  /** AUTOSAVE_TEXT_RE_SOURCE (case-insensitive) */
  textRe: string
}

const AUTOSAVE_ELEMENT_SEL =
  '[data-autosave],[data-auto-save],[id*="autosave" i],[class*="autosave" i],[id*="auto-save" i],[class*="auto-save" i]'

export function autosaveProbe(args: AutosaveProbeArgs): string {
  const SCRIPT_RE = new RegExp(args.scriptRe, 'i')
  const TEXT_RE = new RegExp(args.textRe, 'i')
  const signals: string[] = []
  let scriptHit = ''
  let textHit = ''
  let elHit = ''
  function scan(doc: any, depth: number): void {
    if (!doc || depth > 3) return
    try {
      const ss = doc.querySelectorAll('script:not([src])')
      for (let i = 0; i < ss.length && !scriptHit; i++) {
        const m = SCRIPT_RE.exec(String(ss[i].text || '').slice(0, 400000))
        if (m) scriptHit = m[0]
      }
    } catch (e) {}
    try {
      if (!textHit && doc.body) {
        const t = TEXT_RE.exec(String(doc.body.innerText || '').slice(0, 300000).replace(/\s+/g, ' '))
        if (t) textHit = t[0]
      }
    } catch (e) {}
    try {
      if (!elHit) {
        const els = doc.querySelectorAll(AUTOSAVE_ELEMENT_SEL)
        for (let k = 0; k < els.length; k++) {
          const e = els[k]
          if (e.tagName === 'INPUT' && String(e.type).toLowerCase() === 'search') continue
          elHit = e.id ? '#' + e.id : e.tagName.toLowerCase() + '.' + String(e.className || '').split(/\s+/)[0]
          break
        }
      }
    } catch (e) {}
    try {
      const frames = doc.querySelectorAll('iframe')
      for (let f = 0; f < frames.length; f++) {
        try {
          if (frames[f].contentDocument) scan(frames[f].contentDocument, depth + 1)
        } catch (e) {}
      }
    } catch (e) {}
  }
  scan(document, 0)
  if (scriptHit) signals.push('page script sets up autosave ("' + scriptHit.replace(/\s+/g, ' ').slice(0, 40) + '")')
  if (textHit) signals.push('page says "' + textHit.slice(0, 40) + '"')
  if (elHit) signals.push('autosave element (' + elHit.slice(0, 40) + ')')
  return JSON.stringify({ autosave: signals.length > 0, signals: signals })
}
