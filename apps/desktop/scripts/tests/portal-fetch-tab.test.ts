/**
 * `PortalFetch` over a browser tab (portal/course/portal-fetch-tab.ts): a course connector's read-only GET,
 * run with the page's own session. A hidden window on a local page server stands in for the
 * signed-in tab. Checks: bytes arrive whole in several chunks, status and type are reported, another
 * site is refused, a body over the size limit is refused, a stop signal ends the request, and the
 * page keeps nothing afterwards. Local server only — no outside network.
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { createTabPortalFetch } from '../../electron/services/autofill/portal/course/portal-fetch-tab'
import type { SuiteContext, TestSuite } from './suites'

function bigBody(n: number): Buffer {
  const b = Buffer.alloc(n)
  for (let i = 0; i < n; i++) b[i] = (i * 31 + (i >> 8)) & 0xff
  return b
}

async function run(ctx: SuiteContext): Promise<void> {
  const big = bigBody(200_003)
  const seen: Array<{ method: string; path: string }> = []
  const srv = http.createServer((req, res) => {
    const path = (req.url || '').split('?')[0]
    seen.push({ method: req.method || '', path })
    if (path === '/page') {
      res.writeHead(200, { 'content-type': 'text/html' })
      res.end('<!doctype html><html><body><p>Course home</p></body></html>')
    } else if (path === '/api/list') {
      res.writeHead(200, { 'content-type': 'application/json; charset=UTF-8' })
      res.end(JSON.stringify({ Modules: [{ Title: 'Unit 1 — “quoted” ✓' }] }))
    } else if (path === '/files/big.bin') {
      res.writeHead(200, { 'content-type': 'application/pdf' })
      res.end(big)
    } else if (path === '/slow') {
      setTimeout(() => {
        res.writeHead(200, { 'content-type': 'text/plain' })
        res.end('late')
      }, 1500)
    } else {
      res.writeHead(404, { 'content-type': 'text/html' })
      res.end('<html><body>Not found</body></html>')
    }
  })
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r))
  const origin = `http://127.0.0.1:${(srv.address() as AddressInfo).port}`
  try {
    const win = ctx.newWindow()
    await win.loadURL(`${origin}/page`)
    const exec = (js: string): Promise<string> => win.webContents.executeJavaScript(js) as Promise<string>
    const live = new AbortController().signal

    ctx.step?.('json arrives whole, utf-8 intact')
    const pf = createTabPortalFetch(exec, { chunkBytes: 60_000, pollMs: 20 })
    const list = await pf.get(`${origin}/api/list?x=1`, live)
    assert.equal(list.ok, true)
    assert.equal(list.status, 200)
    assert.equal(list.mime, 'application/json')
    assert.equal(JSON.parse(list.bytes!.toString('utf8')).Modules[0].Title, 'Unit 1 — “quoted” ✓')
    assert.ok(!String(list.finalUrl).includes('?'), 'the reported address carries no query string')

    ctx.step?.('binary body in several chunks, byte for byte')
    const file = await pf.get(`${origin}/files/big.bin`, live)
    assert.equal(file.ok, true)
    assert.equal(file.mime, 'application/pdf')
    assert.equal(file.bytes!.length, big.length)
    assert.ok(file.bytes!.equals(big), 'every byte arrived')

    ctx.step?.('a missing address reports its status')
    const missing = await pf.get(`${origin}/nope`, live)
    assert.equal(missing.ok, false)
    assert.equal(missing.status, 404)

    ctx.step?.('another site is refused without a request')
    const before = seen.length
    const other = await pf.get('http://127.0.0.1:9/elsewhere', live)
    assert.equal(other.ok, false)
    assert.equal(other.status, 0)
    assert.match(other.error || '', /other site/)
    assert.equal(seen.length, before)

    ctx.step?.('a body over the limit is refused')
    const small = createTabPortalFetch(exec, { maxBytes: 1000, pollMs: 20 })
    const tooBig = await small.get(`${origin}/files/big.bin`, live)
    assert.equal(tooBig.ok, false)
    assert.equal(tooBig.bytes, null)
    assert.match(tooBig.error || '', /too large/)

    ctx.step?.('a stop signal ends the request')
    const ac = new AbortController()
    const pending = pf.get(`${origin}/slow`, ac.signal)
    setTimeout(() => ac.abort(), 150)
    const stopped = await pending
    assert.equal(stopped.ok, false)
    assert.match(stopped.error || '', /stopped/)

    ctx.step?.('a time limit ends the request')
    const quick = createTabPortalFetch(exec, { timeoutMs: 200, pollMs: 20 })
    const late = await quick.get(`${origin}/slow`, live)
    assert.equal(late.ok, false)
    assert.match(late.error || '', /timed out/)

    ctx.step?.('only GET was sent, and the page keeps nothing')
    assert.ok(seen.every((r) => r.method === 'GET'))
    await new Promise((r) => setTimeout(r, 1700))
    const left = await exec(`String(Object.keys(window.__afPortalFetch||{}).filter(function(k){return !!(window.__afPortalFetch[k]||{}).b}).length)`)
    assert.equal(left, '0')
  } finally {
    await new Promise<void>((r) => srv.close(() => r()))
  }
}

export const suite: TestSuite = { name: 'Portal fetch over a tab', run }
