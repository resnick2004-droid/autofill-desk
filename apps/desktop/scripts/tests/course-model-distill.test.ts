/**
 * Model-checked distillation (NOT-5; the captain chose "model-checked practice"): the model reads each
 * source once, goes through the router with pause and resume, and an entry is kept only when its anchor
 * is found word for word in the source. A scripted Gemini endpoint stands in for the model, so this
 * proves the host's behaviour, not a real model's instruction-following.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createModelDistiller } from '../../electron/services/autofill/portal/course-model/model-distiller'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import { resetRateLimitPacerForTests } from '../../electron/services/autofill/rate-limit'
import type { CourseTree } from '../../electron/services/autofill/portal/course/course-source'
import type { TestSuite } from './suites'

const COURSE = 'BIO 120'
const DOC = [
  '--- Page 1 ---',
  'Osmosis is the movement of water across a membrane toward the side with more dissolved particles.',
  '--- Page 2 ---',
  'Diffusion moves particles from where they are crowded to where they are scarce, with no energy spent by the cell.'
].join('\n')

function seed(model: CourseModel): void {
  const tree: CourseTree = {
    version: 1,
    sourceId: 'd2l',
    courseName: COURSE,
    courseUrl: 'https://lms.test/c/120',
    readAt: 1,
    nodes: [
      { id: 'u1', parentId: null, kind: 'module', title: 'Unit 1: Cells', order: 1, readable: false },
      { id: 'file:u1', parentId: 'u1', kind: 'file', title: 'Cells slides', order: 0, readable: true }
    ]
  }
  model.tree.saveTree(tree)
  model.tree.saveItem(COURSE, { nodeId: 'file:u1', doc: { text: DOC, quality: 'text', kind: 'pdf', byteLength: DOC.length } })
}

const reply = (entries: unknown[]): string =>
  JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: JSON.stringify({ entries }) }] }, finishReason: 'STOP' }], usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 50 } })

async function serve(handler: (n: number, res: http.ServerResponse) => void): Promise<{ port: number; hits: () => number; close: () => Promise<void> }> {
  let n = 0
  const srv = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => handler(++n, res))
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
  const addr = srv.address()
  return { port: typeof addr === 'object' && addr ? addr.port : 0, hits: () => n, close: () => new Promise<void>((r) => srv.close(() => r())) }
}

const GOOD = {
  kind: 'definition',
  title: 'Osmosis',
  summary: 'Water moves across a membrane toward the more concentrated side.',
  anchor: 'the movement of water across a membrane toward the side with more dissolved particles',
  keywords: ['osmosis', 'membrane']
}
const INVENTED = { kind: 'definition', title: 'Active transport', summary: 'Cells spend energy to move particles uphill.', anchor: 'cells burn ATP to pump sodium out against its gradient', keywords: ['atp'] }

export const suite: TestSuite = {
  name: 'course-model distillation (model-checked, once per source)',
  async run() {
    const dir = mkdtempSync(join(tmpdir(), 'af-course-distill-'))
    const ctl = new AbortController()
    try {
      // 1. A real anchor is kept with the page it is found on; an invented one is dropped; a second look costs no model call
      resetRateLimitPacerForTests()
      const ok = await serve((_, res) => {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(reply([GOOD, INVENTED]))
      })
      try {
        const model = new CourseModel(dir)
        seed(model)
        const distill = createModelDistiller({ apiKey: 'AIzaScriptedKeyForTests', signal: ctl.signal, endpointOverride: { gemini: `http://127.0.0.1:${ok.port}` } })
        await model.refresh(COURSE, { modelDistiller: distill })
        const titles = model.concepts.load(COURSE)!.entries.map((e) => e.title)
        assert.ok(titles.includes('Osmosis'), 'the entry whose anchor is in the document is kept')
        assert.ok(!titles.includes('Active transport'), 'an entry whose anchor is not in the document is dropped')
        const osmosis = model.concepts.load(COURSE)!.entries.find((e) => e.title === 'Osmosis')!
        assert.equal(osmosis.citations[0].page, 1)
        assert.equal(model.concepts.load(COURSE)!.sources['file:u1'].distilledBy, 'model')
        const first = ok.hits()
        assert.equal(first, 1, 'one model call for the one source')
        await model.refresh(COURSE, { modelDistiller: distill })
        assert.equal(ok.hits(), first, 'the same source is not sent again')
        assert.equal(new CourseModel(dir).concepts.load(COURSE)!.sources['file:u1'].distilledBy, 'model', 'and it is remembered across launches')
      } finally {
        await ok.close()
      }

      // 2. When the model is down the rules distil and the course still has concepts
      rmSync(join(dir, 'course-model'), { recursive: true, force: true })
      resetRateLimitPacerForTests()
      const down = await serve((_, res) => {
        res.writeHead(400, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ error: { code: 400, message: 'bad request', status: 'INVALID_ARGUMENT' } }))
      })
      try {
        const model = new CourseModel(dir)
        seed(model)
        const distill = createModelDistiller({ apiKey: 'AIzaScriptedKeyForTests', signal: ctl.signal, endpointOverride: { gemini: `http://127.0.0.1:${down.port}` } })
        await model.refresh(COURSE, { modelDistiller: distill })
        const idx = model.concepts.load(COURSE)!
        assert.ok(idx.entries.length > 0, 'rules still fill the course')
        assert.notEqual(idx.sources['file:u1'].distilledBy, 'model')
      } finally {
        await down.close()
      }

      // 3. A rate limit pauses and resumes through the router instead of failing
      rmSync(join(dir, 'course-model'), { recursive: true, force: true })
      resetRateLimitPacerForTests()
      const waits: number[] = []
      const limited = await serve((_, res) => {
        // every model the router can fail over to is limited until the caller has been told to wait
        if (waits.length === 0) {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { code: 429, message: 'Quota exceeded. Please retry in 1s.', status: 'RESOURCE_EXHAUSTED' } }))
          return
        }
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(reply([GOOD]))
      })
      try {
        const model = new CourseModel(dir)
        seed(model)
        const distill = createModelDistiller({
          apiKey: 'AIzaScriptedKeyForTests',
          signal: ctl.signal,
          onRateLimitWait: (s) => waits.push(s),
          endpointOverride: { gemini: `http://127.0.0.1:${limited.port}` }
        })
        await model.refresh(COURSE, { modelDistiller: distill })
        assert.ok(waits.length > 0, 'the wait was reported to the caller')
        assert.equal(model.concepts.load(COURSE)!.sources['file:u1'].distilledBy, 'model', 'and the call resumed and finished')

        // Background learning does not wait out a limit: one attempt, no wait, the source stays to be asked again
        rmSync(join(dir, 'course-model'), { recursive: true, force: true })
        resetRateLimitPacerForTests()
        waits.length = 0
        const refused = await serve((_, res) => {
          res.writeHead(429, { 'Content-Type': 'application/json' })
          res.end(JSON.stringify({ error: { code: 429, message: 'Quota exceeded. Please retry in 1s.', status: 'RESOURCE_EXHAUSTED' } }))
        })
        try {
          const m2 = new CourseModel(dir)
          seed(m2)
          const t0 = Date.now()
          await m2.refresh(COURSE, {
            modelDistiller: createModelDistiller({
              apiKey: 'AIzaScriptedKeyForTests',
              signal: ctl.signal,
              pauseOnRateLimit: false,
              onRateLimitWait: (s) => waits.push(s),
              endpointOverride: { gemini: `http://127.0.0.1:${refused.port}` }
            })
          })
          assert.ok(Date.now() - t0 < 4000, 'it did not pause')
          assert.equal(waits.length, 0, 'no wait was started')
          const src = m2.concepts.load(COURSE)!.sources['file:u1']
          assert.ok(!src.modelAsked && src.distilledBy === 'rules', 'the source is left for a later ask, read by rules for now')
        } finally {
          await refused.close()
        }
      } finally {
        await limited.close()
      }
    } finally {
      ctl.abort()
      rmSync(dir, { recursive: true, force: true })
    }
  }
}
