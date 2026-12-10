// Read-only page capture for the private real-portal corpus (see docs/live-testing.md §6).
// Runs inside the student's tab as a single expression and returns a JSON string. It never clicks,
// types, or changes the page: it serializes the DOM — including open shadow roots as declarative
// shadow DOM, so web-component LMSs (e.g. D2L) replay faithfully — plus same-origin iframes and the
// live state of form controls (checked / value), which HTML attributes alone don't carry.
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
  const serialize = (doc, shadowRoots) => {
    try {
      return `<!DOCTYPE html><html>${doc.documentElement.getHTML({ serializableShadowRoots: true, shadowRoots })}</html>`
    } catch (e) {
      return `<!DOCTYPE html>${doc.documentElement.outerHTML}`
    }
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
  return JSON.stringify({
    url: location.href,
    title: document.title,
    capturedAt: new Date().toISOString(),
    shadowRootCount: roots.length,
    html: serialize(document, roots),
    controls,
    frames
  })
})()
