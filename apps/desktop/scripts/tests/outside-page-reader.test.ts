/**
 * The reading ladder for outside pages (portal/outside-page-reader.ts): document link → page text
 * in a background tab → the same page shown (boards that draw only when visible) → a picture of the
 * page → nothing. Fakes only; no browser, no network, no model.
 */
import assert from 'node:assert/strict'
import {
  createOutsidePageReader,
  type OutsidePageReaderDeps,
  type OutsidePageText
} from '../../electron/services/autofill/portal/outside-page-reader'
import type { TestSuite } from './suites'

interface FakeTab {
  url: string
  shown: boolean
}

interface World {
  /** What the page's text is while hidden / while shown. */
  hiddenText: string
  shownText: string
  /** The page reports itself visible even in the background. */
  alwaysVisible?: boolean
  signInWall?: boolean
  opens?: boolean
  picture?: string | null
  document?: { title: string; text: string } | null
}

function harness(w: World, withShow = true, withPicture = false) {
  const calls = { open: 0, show: 0, putBack: 0, close: 0, picture: 0, doc: 0 }
  const logs: string[] = []
  const deps: OutsidePageReaderDeps<FakeTab> = {
    open: async (url) => {
      calls.open++
      return w.opens === false ? null : { url, shown: false }
    },
    readText: async (tab): Promise<OutsidePageText> => ({
      title: 'Board',
      text: tab.shown ? w.shownText : w.hiddenText,
      hidden: w.alwaysVisible ? false : !tab.shown,
      signInWall: Boolean(w.signInWall)
    }),
    close: async () => {
      calls.close++
    },
    wait: async () => undefined,
    onLog: (_l, m) => logs.push(m)
  }
  if (w.document !== undefined) {
    deps.readDocumentLink = async () => {
      calls.doc++
      return w.document ?? null
    }
  }
  if (withShow) {
    deps.show = async (tab) => {
      calls.show++
      tab.shown = true
      return async () => {
        calls.putBack++
        tab.shown = false
      }
    }
  }
  if (withPicture) {
    deps.readScreenshot = async () => {
      calls.picture++
      return w.picture ?? null
    }
  }
  return { read: createOutsidePageReader(deps, { settleTries: 4, settleMs: 1 }), calls, logs }
}

const LINK = { text: 'Group board', href: 'https://boards.example.test/b/abc?token=SECRET' }
const live = (): AbortSignal => new AbortController().signal
const long = (n: number): string => 'Question one: explain the trade-off. '.repeat(Math.ceil(n / 37)).slice(0, n)

async function run(): Promise<void> {
  // 1. Enough text in the background: read as is, tab never shown, tab closed.
  {
    const h = harness({ hiddenText: long(4000), shownText: long(9000) })
    const r = await h.read(LINK, live())
    assert.equal(r?.how, 'text')
    assert.equal(r?.text.length, long(4000).trim().length)
    assert.deepEqual([h.calls.show, h.calls.close], [0, 1])
  }
  // 2. Thin while hidden, full when shown: the visible read wins and what was in front is put back.
  {
    const h = harness({ hiddenText: long(820), shownText: long(9000) })
    const r = await h.read(LINK, live())
    assert.equal(r?.how, 'visible-tab')
    assert.equal(r?.text.length, long(9000).trim().length)
    assert.deepEqual([h.calls.show, h.calls.putBack, h.calls.close], [1, 1, 1])
    assert.ok(h.logs.some((l) => /only when shown/.test(l)))
  }
  // 3. A short page that is already visible is just a short page: no tab is brought forward.
  {
    const h = harness({ hiddenText: long(300), shownText: long(300), alwaysVisible: true })
    const r = await h.read(LINK, live())
    assert.equal(r?.how, 'text')
    assert.equal(h.calls.show, 0)
  }
  // 4. Showing does not help; a picture of the page does.
  {
    const h = harness({ hiddenText: 'Loading', shownText: 'Loading', picture: long(2500) }, true, true)
    const r = await h.read(LINK, live())
    assert.equal(r?.how, 'screenshot')
    assert.equal(r?.text.length, long(2500).trim().length)
    assert.deepEqual([h.calls.show, h.calls.picture, h.calls.putBack, h.calls.close], [1, 1, 1, 1])
  }
  // 5. Nothing readable anywhere: null, and still cleaned up.
  {
    const h = harness({ hiddenText: '', shownText: 'Loading', picture: null }, true, true)
    assert.equal(await h.read(LINK, live()), null)
    assert.deepEqual([h.calls.putBack, h.calls.close], [1, 1])
    assert.ok(h.logs.some((l) => /nothing readable/.test(l)))
  }
  // 6. A sign-in wall is not content.
  {
    const h = harness({ hiddenText: long(3000), shownText: long(3000), signInWall: true })
    assert.equal(await h.read(LINK, live()), null)
    assert.equal(h.calls.close, 1)
  }
  // 7. The page does not open.
  {
    const h = harness({ hiddenText: '', shownText: '', opens: false })
    assert.equal(await h.read(LINK, live()), null)
    assert.equal(h.calls.close, 0)
  }
  // 8. A document link is read as a document and no tab is opened.
  {
    const h = harness({ hiddenText: '', shownText: '', document: { title: 'Reading', text: long(6000) } })
    const r = await h.read(LINK, live())
    assert.equal(r?.title, 'Reading')
    assert.equal(r?.how, 'text')
    assert.deepEqual([h.calls.doc, h.calls.open], [1, 0])
  }
  // 9. Not a document after all: falls through to the page.
  {
    const h = harness({ hiddenText: long(2000), shownText: long(2000), document: null })
    const r = await h.read(LINK, live())
    assert.equal(r?.how, 'text')
    assert.deepEqual([h.calls.doc, h.calls.open], [1, 1])
  }
  // 10. No way to show the tab: the thin text is still returned when it is more than nothing.
  {
    const h = harness({ hiddenText: long(400), shownText: long(9000) }, false)
    const r = await h.read(LINK, live())
    assert.equal(r?.how, 'text')
    assert.equal(r?.text.length, long(400).trim().length)
  }
  // 11. Logs never carry the address's path or query.
  {
    const h = harness({ hiddenText: long(820), shownText: long(9000) })
    await h.read(LINK, live())
    assert.ok(h.logs.length > 0)
    assert.ok(h.logs.every((l) => !/SECRET|\/b\/abc/.test(l)))
  }
  // 12. Stopped before it starts.
  {
    const h = harness({ hiddenText: long(4000), shownText: long(4000) })
    const ac = new AbortController()
    ac.abort()
    assert.equal(await h.read(LINK, ac.signal), null)
    assert.equal(h.calls.open, 0)
  }
}

export const suite: TestSuite = { name: 'Outside page reader (reading ladder)', run }
