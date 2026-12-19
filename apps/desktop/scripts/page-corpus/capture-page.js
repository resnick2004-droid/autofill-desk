// Read-only page capture for the private real-portal corpus (see docs/live-testing.md §6).
// Runs inside the student's tab as a single expression and returns a JSON string. It never clicks,
// types, or changes the page: it serializes the DOM — including open shadow roots as declarative
// shadow DOM, so web-component LMSs (e.g. D2L) replay faithfully — plus same-origin iframes and the
// live state of form controls (checked / value), which HTML attributes alone don't carry.
// Stylesheets don't travel with the DOM (often on a CDN), so what the live layout HID is recorded
// on the copy: data-af-h="n" (display:none), "v" (visibility:hidden), "s" (screen-reader-only
// 1px box). The marks are set on the live elements only while serializing and removed right after
// (in-page attributes, nothing sent anywhere); replays restyle them so text extraction sees what the
// student's browser showed. The opposite case is recorded too: an element whose own inline style
// says hidden but which the live page SHOWED (a stylesheet rule overrode it, e.g. a rich-text editor's
// container) gets data-af-s="v" (visible) and/or "d-<display>", so the copy does not hide it.
(() => {
  const roots = []
  const walk = (root) => {
    root.querySelectorAll('*').forEach((el) => {
      if (el.shadowRoot) {
        roots.push(el.shadowRoot)
        walk(el.shadowRoot)
      }
    })
  }
  walk(document)
  const marked = []
  const shown = []
  const markHidden = (rootList, win) => {
    const hiddenAncestor = (el) => {
      for (let p = el.parentElement; p; p = p.parentElement) if (p.hasAttribute('data-af-h')) return true
      return false
    }
    rootList.forEach((r) =>
      // A shadow root has no <body>: "body *" matches nothing inside it, so its elements are walked directly
      r.querySelectorAll(r.nodeType === 11 ? '*' : 'body *').forEach((el) => {
        if (marked.length > 20000 || hiddenAncestor(el)) return
        let cs
        try {
          cs = win.getComputedStyle(el)
        } catch (e) {
          return
        }
        let mark = ''
        if (cs.display === 'none') mark = 'n'
        else if (cs.visibility === 'hidden') mark = 'v'
        // Text the page holds but never draws (a web component's unslotted children, content of a
        // closed shadow host): no box at all. Form options and display:contents wrappers have no box
        // either but do show, so they are left alone.
        else if (
          cs.display !== 'contents' &&
          !/^(OPTION|OPTGROUP|BR|WBR|SLOT|TEMPLATE|STYLE|SCRIPT|AREA|MAP)$/.test(el.tagName) &&
          !el.closest('select, svg') &&
          el.getClientRects().length === 0 &&
          (el.textContent || '').trim()
        )
          mark = 'n'
        else if (cs.position === 'absolute' || cs.position === 'fixed') {
          const rect = el.getBoundingClientRect()
          if (rect.width <= 2 && rect.height <= 2 && (cs.overflow === 'hidden' || cs.clip !== 'auto' || cs.clipPath !== 'none')) mark = 's'
        }
        if (mark) {
          el.setAttribute('data-af-h', mark)
          marked.push(el)
        } else if (el.style && (el.style.visibility || el.style.display)) {
          const shownAs = []
          if (/^(hidden|collapse)$/.test(el.style.visibility) && cs.visibility === 'visible') shownAs.push('v')
          if (el.style.display === 'none' && /^[a-z-]+$/.test(cs.display)) shownAs.push('d-' + cs.display)
          if (shownAs.length) {
            el.setAttribute('data-af-s', shownAs.join(' '))
            shown.push(el)
          }
        }
      })
    )
  }
  const serialize = (doc, shadowRoots) => {
    try {
      return `<!DOCTYPE html><html>${doc.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots })}</html>`
    } catch (e) {
      return `<!DOCTYPE html>${doc.documentElement.outerHTML}`
    }
  }
  try {
    markHidden([document, ...roots], window)
  } catch (e) {
    // a page we can't measure is saved unmarked
  }
  const controls = []
  const collectControls = (root, scope) => {
    root.querySelectorAll('input, textarea, select, [contenteditable="true"]').forEach((el, i) => {
      if (controls.length >= 400) return
      controls.push({
        scope,
        i,
        tag: el.tagName.toLowerCase(),
        type: el.getAttribute('type') || '',
        id: el.id || '',
        name: el.getAttribute('name') || '',
        label: (el.getAttribute('aria-label') || (el.labels && el.labels[0] && el.labels[0].innerText) || '').slice(0, 160),
        checked: typeof el.checked === 'boolean' ? el.checked : null,
        valueLength: typeof el.value === 'string' ? el.value.length : null
      })
    })
  }
  collectControls(document, 'top')
  roots.forEach((r, i) => collectControls(r, `shadow${i}`))
  const frames = []
  // Frames can sit inside web components' shadow roots (e.g. an LMS's embedded-tool viewer)
  const frameEls = [document, ...roots].flatMap((r) => Array.from(r.querySelectorAll('iframe, frame')))
  frameEls.forEach((f, i) => {
    const entry = {
      i,
      src: f.getAttribute('src') || '',
      resolvedSrc: f.src || '',
      title: f.getAttribute('title') || '',
      name: f.getAttribute('name') || '',
      inShadowRoot: f.getRootNode() !== document
    }
    try {
      const d = f.contentDocument
      if (d && d.documentElement) {
        const fr = []
        d.querySelectorAll('*').forEach((el) => el.shadowRoot && fr.push(el.shadowRoot))
        entry.url = d.location.href
        try {
          markHidden([d, ...fr], d.defaultView || window)
        } catch (e) {
          // unmarked frame
        }
        entry.html = serialize(d, fr).slice(0, 4000000)
      } else {
        entry.html = null
        entry.note = 'no document'
      }
    } catch (e) {
      entry.html = null
      entry.note = 'cross-origin (capture its src separately)'
    }
    frames.push(entry)
  })
  const html = serialize(document, roots)
  marked.forEach((el) => el.removeAttribute('data-af-h'))
  shown.forEach((el) => el.removeAttribute('data-af-s'))
  return JSON.stringify({
    url: location.href,
    title: document.title,
    capturedAt: new Date().toISOString(),
    shadowRootCount: roots.length,
    hiddenMarks: marked.length,
    html,
    controls,
    frames
  })
})()
