/**
 * Quality tooling only (scripts/quality/case-replay.ts, `npm run quality:replay`): puts each saved
 * same-origin frame's document back into its frame element (as `srcdoc`, sandbox removed) and waits
 * for each to load (3 s at most). Frames are counted in document order, open shadow roots' frames
 * after the document's. Resolves to the number of frames filled, as a string.
 */

export interface InjectFramesArgs {
  frames: Array<{ i: number; html: string }>
}

export async function injectFrames(args: InjectFramesArgs): Promise<string> {
  const frames = args.frames
  const roots: any[] = [document]
  ;(function walk(r: any): void {
    r.querySelectorAll('*').forEach(function (el: any) {
      if (el.shadowRoot) {
        roots.push(el.shadowRoot)
        walk(el.shadowRoot)
      }
    })
  })(document)
  const els: any[] = []
  roots.forEach(function (r) {
    r.querySelectorAll('iframe, frame').forEach(function (f: any) {
      els.push(f)
    })
  })
  const waits: Array<Promise<unknown>> = []
  frames.forEach(function (fr) {
    const el = els[fr.i]
    if (!el) return
    el.removeAttribute('sandbox')
    waits.push(
      new Promise(function (res) {
        el.addEventListener(
          'load',
          function () {
            res(undefined)
          },
          { once: true }
        )
        setTimeout(res, 3000)
      })
    )
    el.srcdoc = fr.html
  })
  await Promise.all(waits)
  return String(waits.length)
}
