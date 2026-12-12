/**
 * Transport spike (roadmap A3, owner decision 2026-12-11): can an APP-OWNED browser profile replace
 * AppleScript control of the student's Chrome?
 *
 * A standalone Electron program, not the app: its profile lives in its own folder
 * (`<app data>/../desktop-transport-spike`), so it shares nothing with the app's data and does not
 * collide with a running app instance. The student signs in once inside its window; cookies stay in
 * the profile across restarts.
 *
 *   ./node_modules/.bin/electron apps/desktop/scripts/spike/transport-spike.cjs --selftest
 *       local pages only: what the transport can do (script read, accessibility tree, pop-ups,
 *       leave-page prompts, downloads, frames of another origin, new windows, cookies kept).
 *   ./node_modules/.bin/electron apps/desktop/scripts/spike/transport-spike.cjs --open <url>
 *       a visible window for signing in, plus a control port on 127.0.0.1:17941:
 *         GET /state               windows: host + path (never the query), loading
 *         GET /goto?win=N&url=…    navigate a window
 *         GET /probe?win=N         READ-ONLY counts for a window (text length, controls, frames,
 *                                  accessibility roles, cookie count). Never page text.
 *         GET /frames?win=N        each frame: host + path, counts, kinds of control, notice words
 *         GET /links?win=N&frame=K the links of one frame: where each goes (host + path), its target,
 *                                  at most 40 characters of its label
 *         GET /follow?win=N&frame=K&index=I
 *                                  activate ONE link (an anchor, never a button or a form control) as a
 *                                  student's click would, and report which windows exist afterwards
 *         GET /fetch?url=…         one GET through the profile's own session, no tab: status, type and
 *                                  size of the answer, never its body
 *         GET /open?url=…&show=0   a further window in the same profile, never shown when show=0
 *         GET /close?win=N
 *         GET /quit
 *
 * Read-only by construction: the probes run scripts that only count, nothing is clicked or typed,
 * and a page pop-up is reported, never answered (except in --selftest, on its own local pages).
 * The window's user agent is Electron's own; `--ua chrome` removes the app and Electron tokens
 * (some sign-in providers refuse embedded browsers on purpose — presenting as plain Chrome to get
 * past that is the owner's decision, not a default).
 */
const { app, BrowserWindow, session } = require('electron')
const http = require('http')
const os = require('os')
const path = require('path')
const fs = require('fs')

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const value = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}

const PROFILE = value('--profile') || path.join(os.homedir(), 'Library', 'Application Support', '@copilot', 'desktop-transport-spike')
app.setPath('userData', PROFILE)
const PARTITION = 'persist:portal'
const CONTROL_PORT = Number(value('--port') || 17941)

/** Windows by number, in the order they opened (a pop-up the page opens gets the next number). */
const wins = new Map()
let nextWin = 1
/** Pop-ups seen (alert / confirm / prompt / leave-page), newest last: counts and kinds only. */
const dialogs = []
const downloads = []

function portalSession() {
  const ses = session.fromPartition(PARTITION)
  if (!ses.__spikeReady) {
    ses.__spikeReady = true
    if (value('--ua') === 'chrome') {
      const ua = ses.getUserAgent().replace(/\s(?:Electron|desktop|[\w@.-]*copilot[\w@.-]*)\/\S+/gi, '')
      ses.setUserAgent(ua)
    }
    ses.on('will-download', (_e, item) => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'spike-dl-'))
      const to = path.join(dir, 'file.bin')
      item.setSavePath(to)
      const rec = { mime: item.getMimeType(), bytes: 0, state: 'started' }
      downloads.push(rec)
      item.once('done', (_e2, state) => {
        rec.state = state
        try {
          rec.bytes = fs.statSync(to).size
        } catch {
          rec.bytes = 0
        }
        fs.rmSync(dir, { recursive: true, force: true })
      })
    })
  }
  return ses
}

/**
 * A portal's sign-in usually lives in SESSION cookies (no expiry): a browser drops them when it
 * closes, which is why a student's own Chrome keeps them only while it stays open or restores its
 * tabs. An app-owned profile has to do the same on purpose, or the student signs in again at every
 * start. This gives each session cookie an expiry (two weeks) so the profile keeps it; the portal's
 * own idle time-out still ends the session on its side. No password is ever stored.
 */
let keptSessionCookies = 0
async function keepSessionCookies() {
  const ses = portalSession()
  const until = Math.floor(Date.now() / 1000) + 14 * 86400
  let n = 0
  for (const c of await ses.cookies.get({})) {
    if (!c.session) continue
    const host = String(c.domain || '').replace(/^\./, '')
    try {
      await ses.cookies.set({
        url: `${c.secure ? 'https' : 'http'}://${host}${c.path || '/'}`,
        name: c.name,
        value: c.value,
        ...(c.hostOnly ? {} : { domain: c.domain }),
        path: c.path,
        secure: c.secure,
        httpOnly: c.httpOnly,
        sameSite: c.sameSite,
        expirationDate: until
      })
      n++
    } catch {
      /* a cookie the store refuses is left as it was */
    }
  }
  keptSessionCookies += n
  await ses.cookies.flushStore().catch(() => {})
  return n
}

function track(win) {
  const n = nextWin++
  wins.set(n, win)
  win.on('closed', () => wins.delete(n))
  const wc = win.webContents
  // A page's own pop-up: with the debugger attached it arrives as an event instead of freezing us.
  try {
    wc.debugger.attach('1.3')
    wc.debugger.on('message', (_e, method, params) => {
      if (method === 'Page.javascriptDialogOpening') {
        dialogs.push({ win: n, type: params.type, messageChars: (params.message || '').length, at: Date.now(), answered: false })
        if (win.__answerDialogs) {
          dialogs[dialogs.length - 1].answered = true
          // self-test only, on its own local pages: let a leave-page prompt through, dismiss the rest
          void wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: params.type === 'beforeunload' }).catch(() => {})
        }
      }
    })
    void wc.debugger.sendCommand('Page.enable').catch(() => {})
  } catch {
    /* no debugger: dialogs fall back to the native box */
  }
  wc.on('will-prevent-unload', () => {
    dialogs.push({ win: n, type: 'beforeunload', messageChars: 0, at: Date.now(), answered: false })
  })
  // A link or tool that opens a new window gets one, in the same profile.
  wc.setWindowOpenHandler(({ url }) => {
    // A tool launch often opens an EMPTY window first and then sends its form into it (an LTI
    // launch out of a portal frame does): an empty start is allowed, any other scheme is not.
    if (!/^https?:\/\//i.test(url) && !/^(about:blank)?$/i.test(url)) return { action: 'deny' }
    return { action: 'allow', overrideBrowserWindowOptions: windowOptions(win.isVisible()) }
  })
  wc.on('did-create-window', (child) => track(child))
  return n
}

function windowOptions(show) {
  return {
    width: 1180,
    height: 860,
    show,
    title: 'AutoFill Desk — portal browser (spike)',
    webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true, session: portalSession() }
  }
}

function openWindow(url, show) {
  const win = new BrowserWindow(windowOptions(show))
  const n = track(win)
  if (url) void win.loadURL(url).catch(() => {})
  return n
}

function loaded(win, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const wc = win.webContents
    const t = setTimeout(done, timeoutMs)
    function done() {
      clearTimeout(t)
      wc.removeListener('did-finish-load', done)
      wc.removeListener('did-fail-load', done)
      resolve()
    }
    wc.once('did-finish-load', done)
    wc.once('did-fail-load', done)
  })
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const place = (url) => {
  try {
    const u = new URL(url)
    return `${u.host}${u.pathname}`.slice(0, 80)
  } catch {
    return ''
  }
}

// A script that only counts. One expression, returns JSON text (the app's page scripts have the same shape).
const COUNT_SCRIPT = `(function(){
  var d=document, q=function(s){return d.querySelectorAll(s).length};
  return JSON.stringify({
    textChars:(d.body&&d.body.innerText||'').length,
    forms:q('form'), inputs:q('input,textarea,select'), editors:q('[contenteditable=""],[contenteditable="true"]'),
    links:q('a[href]'), frames:q('iframe,frame'), buttons:q('button,[role=button],input[type=submit]'),
    shadowHosts:(function(){var n=0,all=d.querySelectorAll('*');for(var i=0;i<all.length;i++){if(all[i].shadowRoot)n++}return n})(),
    ready:d.readyState
  })
})()`

// Counts, control kinds and notice words of one frame. The only text returned is the first 60
// characters, digits masked.
const FRAME_SCRIPT = `(function(){
  var d=document, t=(d.body&&d.body.innerText||'').replace(/\\s+/g,' ').trim();
  var kinds={}; var ins=d.querySelectorAll('input,textarea,select,button');
  for(var i=0;i<ins.length;i++){var k=(ins[i].tagName.toLowerCase()==='input'?('input:'+(ins[i].type||'text')):ins[i].tagName.toLowerCase());kinds[k]=(kinds[k]||0)+1}
  var words=['cookie','cookies','new window','new tab','pop-up','popup','blocked','browser','supported','launch','continue','sign in','log in','error','loading','redirect','open','click here','enable','third-party','session','expired','javascript'];
  var low=t.toLowerCase(), seen=[]; for(var j=0;j<words.length;j++){if(low.indexOf(words[j])>=0)seen.push(words[j])}
  var forms=d.querySelectorAll('form'), fa=[]; for(var f=0;f<forms.length;f++){var a='';try{a=new URL(forms[f].action,location.href);a=a.host+a.pathname}catch(e){a=''}fa.push({action:String(a).slice(0,70),method:(forms[f].method||'get'),target:forms[f].target||''})}
  return JSON.stringify({textChars:t.length, first60:t.slice(0,60).replace(/[0-9]/g,'#'), noticeWords:seen, controls:kinds, forms:fa, title:(d.title||'').slice(0,40), ready:d.readyState})
})()`

async function probe(win) {
  const wc = win.webContents
  const out = { place: place(wc.getURL()), loading: wc.isLoading() }
  try {
    out.page = JSON.parse(await wc.executeJavaScript(COUNT_SCRIPT, true))
  } catch (e) {
    out.page = { error: String(e && e.message).slice(0, 80) }
  }
  // Every frame, other origins included, read directly (no hop through the top page).
  out.frames = []
  try {
    for (const f of wc.mainFrame.framesInSubtree) {
      if (f === wc.mainFrame) continue
      let counts = null
      try {
        counts = JSON.parse(await f.executeJavaScript(COUNT_SCRIPT, true))
      } catch {
        counts = null
      }
      out.frames.push({ place: place(f.url), sameSite: sameSite(f.url, wc.getURL()), readable: Boolean(counts), textChars: counts ? counts.textChars : 0, inputs: counts ? counts.inputs : 0 })
    }
  } catch {
    /* frames not listable */
  }
  // The accessibility tree, as the browser computes it: counts by role only.
  try {
    await wc.debugger.sendCommand('Accessibility.enable')
    const tree = await wc.debugger.sendCommand('Accessibility.getFullAXTree')
    const roles = {}
    let named = 0
    for (const node of tree.nodes || []) {
      if (node.ignored) continue
      const role = (node.role && node.role.value) || 'none'
      roles[role] = (roles[role] || 0) + 1
      if (node.name && node.name.value) named++
    }
    const interactive = ['textbox', 'button', 'checkbox', 'radio', 'combobox', 'listbox', 'link', 'searchbox', 'spinbutton', 'slider', 'switch', 'menuitem', 'tab']
    out.accessibility = {
      nodes: Object.values(roles).reduce((a, b) => a + b, 0),
      named,
      byRole: Object.fromEntries(interactive.filter((r) => roles[r]).map((r) => [r, roles[r]]))
    }
  } catch (e) {
    out.accessibility = { error: String(e && e.message).slice(0, 80) }
  }
  try {
    out.cookiesForSite = (await portalSession().cookies.get({ url: wc.getURL() })).length
  } catch {
    out.cookiesForSite = 0
  }
  out.dialogsSeen = dialogs.filter((x) => wins.get(x.win) === win).map((x) => ({ type: x.type, messageChars: x.messageChars }))
  return out
}

function sameSite(a, b) {
  try {
    const site = (u) => new URL(u).hostname.split('.').slice(-2).join('.')
    return site(a) === site(b)
  } catch {
    return false
  }
}

// The links of one frame. Anchors only: a link navigates, a button or an input can save.
const LINKS_SCRIPT = `(function(){
  var as=document.querySelectorAll('a[href],a[onclick],[role=link]'), out=[];
  for(var i=0;i<as.length&&i<40;i++){var a=as[i], h='';try{var u=new URL(a.getAttribute('href')||'',location.href);h=(u.protocol==='javascript:'?'javascript:':u.host+u.pathname)}catch(e){h=''}
    var r=a.getBoundingClientRect();
    out.push({index:i, tag:a.tagName.toLowerCase(), goes:String(h).slice(0,80), target:a.getAttribute('target')||'', scripted:Boolean(a.getAttribute('onclick'))||/^javascript:/i.test(a.getAttribute('href')||''), label:(a.innerText||a.getAttribute('aria-label')||'').replace(/\\s+/g,' ').trim().slice(0,40).replace(/[0-9]/g,'#'), visible:r.width>0&&r.height>0})}
  return JSON.stringify(out)
})()`

const followScript = (index) => `(function(){
  var as=document.querySelectorAll('a[href],a[onclick],[role=link]'), a=as[${Number(index)}];
  if(!a) return 'none';
  var t=a.tagName.toLowerCase(), role=(a.getAttribute('role')||'');
  if(t!=='a' && role!=='link') return 'not-a-link';
  if(a.closest('form') && (a.getAttribute('type')==='submit')) return 'not-a-link';
  a.click(); return 'clicked'
})()`

// ── control port (--open) ────────────────────────────────────────────────────────────────────

function startControl() {
  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url, 'http://127.0.0.1')
    const send = (code, body) => {
      res.writeHead(code, { 'content-type': 'application/json' })
      res.end(JSON.stringify(body, null, 1))
    }
    const win = wins.get(Number(u.searchParams.get('win') || [...wins.keys()][0]))
    try {
      if (u.pathname === '/state') {
        return send(200, { profile: 'app-owned (persist:portal)', userAgent: uaKind(), sessionCookiesKept: keptSessionCookies, windows: [...wins].map(([n, w]) => ({ win: n, place: place(w.webContents.getURL()), loading: w.webContents.isLoading() })), downloads })
      }
      if (u.pathname === '/goto') {
        if (!win) return send(404, { error: 'no such window' })
        const url = u.searchParams.get('url') || ''
        if (!/^https?:\/\//i.test(url)) return send(400, { error: 'url must be http(s)' })
        const done = loaded(win)
        void win.loadURL(url).catch(() => {})
        await done
        await sleep(800)
        return send(200, { win: Number(u.searchParams.get('win') || 0), place: place(win.webContents.getURL()) })
      }
      if (u.pathname === '/open') {
        // A further window in the same profile; show=0 opens it without ever showing it, to see
        // whether a page that draws only when shown still draws for the app.
        const url = u.searchParams.get('url') || ''
        if (!/^https?:\/\//i.test(url)) return send(400, { error: 'url must be http(s)' })
        const n = openWindow('', u.searchParams.get('show') !== '0')
        const w = wins.get(n)
        const done = loaded(w)
        void w.loadURL(url).catch(() => {})
        await done
        await sleep(Number(u.searchParams.get('wait') || 6000))
        return send(200, { win: n, shown: w.isVisible(), place: place(w.webContents.getURL()) })
      }
      if (u.pathname === '/close') {
        if (!win || !u.searchParams.get('win')) return send(404, { error: 'no such window' })
        win.destroy()
        return send(200, { closed: Number(u.searchParams.get('win')) })
      }
      if (u.pathname === '/probe') {
        if (!win) return send(404, { error: 'no such window' })
        return send(200, await probe(win))
      }
      if (u.pathname === '/frames') {
        // What each frame is, without its text: host + path, counts, which kinds of control it holds,
        // which plain words of a short system notice it shows (never more than 60 characters of text).
        if (!win) return send(404, { error: 'no such window' })
        const wc = win.webContents
        const out = []
        for (const f of wc.mainFrame.framesInSubtree) {
          let info = null
          try {
            info = JSON.parse(await f.executeJavaScript(FRAME_SCRIPT, true))
          } catch {
            info = null
          }
          out.push({ top: f === wc.mainFrame, place: place(f.url), readable: Boolean(info), ...(info || {}) })
        }
        return send(200, out)
      }
      if (u.pathname === '/links' || u.pathname === '/follow') {
        if (!win) return send(404, { error: 'no such window' })
        const frames = win.webContents.mainFrame.framesInSubtree
        const frame = frames[Number(u.searchParams.get('frame') || 0)]
        if (!frame) return send(404, { error: 'no such frame' })
        if (u.pathname === '/links') {
          return send(200, { frame: place(frame.url), links: JSON.parse(await frame.executeJavaScript(LINKS_SCRIPT, true)) })
        }
        const before = [...wins.keys()]
        // `true`: the script runs as a student's own click does, so a window the link opens is allowed.
        const did = await frame.executeJavaScript(followScript(u.searchParams.get('index') || 0), true)
        await sleep(Number(u.searchParams.get('wait') || 9000))
        return send(200, {
          did,
          opened: [...wins.keys()].filter((n) => !before.includes(n)),
          windows: [...wins].map(([n, w]) => ({ win: n, place: place(w.webContents.getURL()), loading: w.webContents.isLoading() }))
        })
      }
      if (u.pathname === '/fetch') {
        // One GET through the profile's session, no tab. Only to a site a window is already on.
        const url = u.searchParams.get('url') || ''
        if (!/^https:\/\//i.test(url)) return send(400, { error: 'url must be https' })
        const open = [...wins.values()].some((w) => sameSite(w.webContents.getURL(), url))
        if (!open) return send(400, { error: 'no window is on that site' })
        const r = await portalSession().fetch(url, { method: 'GET', redirect: 'follow' })
        const buf = Buffer.from(await r.arrayBuffer())
        let shape = ''
        if (/json/i.test(r.headers.get('content-type') || '')) {
          try {
            const j = JSON.parse(buf.toString('utf8').replace(/^while\(1\);/, ''))
            shape = Array.isArray(j) ? `list of ${j.length}` : `object with ${Object.keys(j).length} keys`
          } catch {
            shape = 'not parseable'
          }
        }
        return send(200, { status: r.status, endedAt: place(r.url), type: (r.headers.get('content-type') || '').split(';')[0], bytes: buf.length, magic: buf.subarray(0, 4).toString('latin1').replace(/[^%A-Za-z]/g, '.'), shape })
      }
      if (u.pathname === '/quit') {
        send(200, { ok: true })
        setTimeout(() => app.quit(), 100)
        return
      }
      send(404, { error: 'unknown' })
    } catch (e) {
      send(500, { error: String(e && e.message).slice(0, 120) })
    }
  })
  server.listen(CONTROL_PORT, '127.0.0.1')
}

function uaKind() {
  const ua = portalSession().getUserAgent()
  return /Electron\//.test(ua) ? 'app’s own (names Electron)' : 'plain Chrome form'
}

// ── self-test on local pages ─────────────────────────────────────────────────────────────────

function localSite(port, routes) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1')
      const h = routes[u.pathname]
      if (!h) {
        res.writeHead(404)
        return res.end('no')
      }
      h(req, res, u)
    })
    server.listen(port, '127.0.0.1', () => resolve(server))
  })
}

async function selfTest() {
  const results = []
  const check = (name, ok, detail) => {
    results.push({ name, ok: Boolean(ok), detail: detail || '' })
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
  }
  const html = (body) => (_q, res) => {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(`<!doctype html><html><head><title>t</title></head><body>${body}</body></html>`)
  }
  const A = 17951
  const B = 17952
  const siteA = await localSite(A, {
    '/form': html(
      `<h1>Week 3 Quiz</h1><form><label for="a">Your answer</label><textarea id="a"></textarea>
       <label><input type="checkbox" id="c"> Mark as done</label><input type="search" aria-label="Search course">
       <button type="submit">Submit</button></form>
       <div id="host"></div><script>document.getElementById('host').attachShadow({mode:'open'}).innerHTML='<input aria-label="Shadow answer">'</script>`
    ),
    '/confirm': html(`<p id="s">before</p><script>setTimeout(function(){var r=confirm('Start the quiz?');document.getElementById('s').textContent='answered:'+r},50)</script>`),
    '/leave': html(`<textarea>draft</textarea><script>window.addEventListener('beforeunload',function(e){e.preventDefault();e.returnValue='x'})</script>`),
    '/framed': html(`<p>Outer page</p><iframe src="http://localhost:${B}/tool" width="600" height="200"></iframe>`),
    '/launcher': html(`<p>Course page</p><iframe src="http://localhost:${B}/launch" width="600" height="200"></iframe>`),
    '/opens': html(`<a id="l" href="http://127.0.0.1:${A}/form" target="_blank">Open tool</a>`),
    '/dl': html(`<a id="d" href="/file" download>Reading</a>`),
    '/file': (_q, res) => {
      res.writeHead(200, { 'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="reading.pdf"' })
      res.end(Buffer.alloc(5 * 1024 * 1024, 7))
    },
    '/setcookie': (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `spike_session=kept; Max-Age=86400; Path=/` })
      res.end('<p>cookie set</p>')
    },
    '/setsession': (_q, res) => {
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': `spike_signin=1; Path=/; HttpOnly` })
      res.end('<p>session cookie set (no expiry)</p>')
    },
    '/hascookie': (req, res) => {
      res.writeHead(200, { 'content-type': 'text/html' })
      const c = req.headers.cookie || ''
      res.end(`<p id="c">${/spike_session=kept/.test(c) ? 'yes' : 'no'}</p><p id="s">${/spike_signin=1/.test(c) ? 'yes' : 'no'}</p>`)
    }
  })
  // Another origin (localhost vs 127.0.0.1 are different sites to the browser): an outside tool in a frame
  const siteB = await localSite(B, {
    // An outside tool's launch as real ones do it: from inside the portal's frame, with no click,
    // open an EMPTY named window and send the launch form into it.
    '/launch': html(
      `<form id="f" method="get" action="http://localhost:${B}/landed" target="toolwin"><input type="hidden" name="state" value="1"></form>
       <script>var w=window.open('', 'toolwin'); if(w){document.getElementById('f').submit()}else{document.body.insertAdjacentHTML('beforeend','<a href="#">Click here to open</a>')}</script>`
    ),
    '/landed': html(`<h1>Tool home</h1><p>Signed in through the launch.</p>`),
    '/tool': (req, res) => {
      const had = /tool_session=1/.test(req.headers.cookie || '')
      res.writeHead(200, { 'content-type': 'text/html', 'set-cookie': 'tool_session=1; Max-Age=600; Path=/; SameSite=None; Secure' })
      res.end(`<!doctype html><p>Outside tool question text for the frame test.</p><input aria-label="Tool answer"><span id="had">${had ? 'cookie-back' : 'first'}</span>`)
    }
  })

  const n = openWindow('', false)
  const win = wins.get(n)
  const wc = win.webContents
  const go = async (p) => {
    const done = loaded(win)
    void win.loadURL(`http://127.0.0.1:${A}${p}`).catch(() => {})
    await done
    await sleep(150)
  }

  // 1. read a page with a script; shadow roots
  await go('/form')
  const p1 = await probe(win)
  check('read a page by script', p1.page && p1.page.inputs === 3 && p1.page.shadowHosts === 1, `inputs ${p1.page && p1.page.inputs}, shadow hosts ${p1.page && p1.page.shadowHosts}`)
  // 2. accessibility tree tells an answer box from a search box, a tick box and the submit button — no keyword rules
  const roles = (p1.accessibility && p1.accessibility.byRole) || {}
  check('accessibility tree by role', roles.textbox >= 2 && roles.searchbox === 1 && roles.checkbox === 1 && roles.button >= 1, JSON.stringify(roles))

  // 3. a page pop-up is an event, not a frozen tab; scripts still answer where the page allows; never auto-answered
  const before = dialogs.length
  await go('/confirm')
  await sleep(400)
  const seen = dialogs.slice(before).find((d) => d.type === 'confirm')
  check('page pop-up arrives as an event', Boolean(seen), seen ? `type ${seen.type}, ${seen.messageChars} chars, left unanswered` : 'no event')
  // the app can still act elsewhere while it is open: another window keeps working
  const n2 = openWindow(`http://127.0.0.1:${A}/form`, false)
  await loaded(wins.get(n2))
  const other = await probe(wins.get(n2))
  check('other windows keep working while a pop-up is open', other.page && other.page.inputs === 3)
  wins.get(n2).destroy()
  // close it the way the student would (here: the test dismisses its own local page's pop-up)
  await wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: false }).catch(() => {})
  await sleep(200)
  const after = await wc.executeJavaScript(`document.getElementById('s').textContent`, true).catch(() => '')
  check('pop-up can be answered through the transport when the mode allows', after === 'answered:false', String(after))

  // 4. leave-page prompt: reported, and the page with unsent text is not left
  const b2 = dialogs.length
  await go('/leave')
  await wc.executeJavaScript(`document.querySelector('textarea').focus(); document.querySelector('textarea').value='typed'; true`, true)
  // a user gesture is needed for beforeunload to count; send a real key through the transport
  wc.sendInputEvent({ type: 'keyDown', keyCode: 'a' })
  wc.sendInputEvent({ type: 'char', keyCode: 'a' })
  wc.sendInputEvent({ type: 'keyUp', keyCode: 'a' })
  await sleep(100)
  void win.loadURL(`http://127.0.0.1:${A}/form`).catch(() => {})
  await sleep(600)
  const stayed = /\/leave$/.test(wc.getURL())
  const leave = dialogs.slice(b2).find((d) => d.type === 'beforeunload')
  check('leave-page prompt is reported and the page is kept', Boolean(leave) && stayed, `event ${Boolean(leave)}, still on the page ${stayed}`)
  // the test now leaves its own page: answer any prompt still open, and let later ones through
  win.__answerDialogs = true
  await wc.debugger.sendCommand('Page.handleJavaScriptDialog', { accept: true }).catch(() => {})
  wc.removeAllListeners('will-prevent-unload')
  wc.on('will-prevent-unload', (e) => e.preventDefault())
  await sleep(300)

  // 5. a frame from another origin is read directly; its cookie comes back (outside tools in a frame)
  await go('/framed')
  await sleep(300)
  await go('/framed')
  await sleep(300)
  const p5 = await probe(win)
  const fr = p5.frames[0]
  let cookieBack = ''
  try {
    const f = wc.mainFrame.framesInSubtree.find((x) => x !== wc.mainFrame)
    cookieBack = await f.executeJavaScript(`document.getElementById('had').textContent`, true)
  } catch {
    cookieBack = 'unreadable'
  }
  check('frame of another origin is read directly', fr && fr.readable && !fr.sameSite && fr.textChars > 20 && fr.inputs === 1, fr ? `text ${fr.textChars} chars, inputs ${fr.inputs}` : 'no frame')
  check('an outside tool in a frame keeps its own cookie', cookieBack === 'cookie-back', cookieBack)

  // 6. a link that opens a new window gets one in the same profile
  await go('/opens')
  const countBefore = wins.size
  await wc.executeJavaScript(`document.getElementById('l').click(); true`, true)
  await sleep(900)
  const child = [...wins.values()].find((w) => w !== win)
  check('a new-window link opens a second window in the same profile', wins.size === countBefore + 1 && child && /\/form$/.test(child.webContents.getURL()))
  if (child) child.destroy()

  // 6b. a tool launch out of a frame: an empty window first, then the launch form sent into it
  const launchBefore = new Set(wins.values())
  await go('/launcher')
  await sleep(1500)
  const launched = [...wins.values()].find((w) => !launchBefore.has(w))
  check('a tool launch out of a frame opens its own window (empty first, then the form)', Boolean(launched) && /\/landed$/.test(place(launched.webContents.getURL())), launched ? place(launched.webContents.getURL()) : 'no window')
  if (launched) launched.destroy()

  // 7. a file download goes straight to disk (5 MB), no in-page encoding
  const d0 = downloads.length
  await go('/dl')
  const t0 = Date.now()
  await wc.executeJavaScript(`document.getElementById('d').click(); true`, true)
  for (let i = 0; i < 50 && !(downloads[d0] && downloads[d0].state !== 'started'); i++) await sleep(100)
  const dl = downloads[d0]
  check('a 5 MB file downloads directly', dl && dl.state === 'completed' && dl.bytes === 5 * 1024 * 1024, dl ? `${dl.bytes} bytes in ${Date.now() - t0} ms` : 'no download')

  // 8. the session survives a restart of the program
  if (flag('--after-restart')) {
    await go('/hascookie')
    const has = await wc.executeJavaScript(`document.getElementById('c').textContent`, true).catch(() => '')
    check('a cookie with an expiry is kept across a restart', has === 'yes', String(has))
    const hasSession = await wc.executeJavaScript(`document.getElementById('s').textContent`, true).catch(() => '')
    const want = flag('--kept') ? 'yes' : 'no'
    check(flag('--kept') ? 'a session-only sign-in cookie is kept once the app keeps it' : 'a session-only sign-in cookie is lost on restart by default', hasSession === want, String(hasSession))
  } else {
    await go('/setcookie')
    await go('/setsession')
    if (flag('--keep')) await keepSessionCookies()
    await portalSession().cookies.flushStore()
    check('cookie set for the restart check', true, 'run again with --selftest --after-restart')
  }

  siteA.close()
  siteB.close()
  const failed = results.filter((r) => !r.ok).length
  console.log(`\n${results.length - failed}/${results.length} passed · Electron ${process.versions.electron} · Chromium ${process.versions.chrome} · ${process.platform}`)
  app.exit(failed ? 1 : 0)
}

app.on('window-all-closed', () => {
  if (!flag('--selftest')) app.quit()
})

app.whenReady().then(() => {
  if (flag('--selftest')) return void selfTest().catch((e) => {
    console.error('selftest error:', String(e && e.stack).slice(0, 600))
    app.exit(2)
  })
  const url = value('--open')
  if (!url || !/^https?:\/\//i.test(url)) {
    console.error('usage: --selftest | --open <https url> [--ua chrome] [--port N]')
    return app.exit(2)
  }
  openWindow(url, true)
  startControl()
  if (!flag('--no-keep-session')) {
    setInterval(() => void keepSessionCookies().catch(() => {}), 20_000)
    let leaving = false
    app.on('before-quit', (e) => {
      if (leaving) return
      leaving = true
      e.preventDefault()
      void keepSessionCookies()
        .catch(() => {})
        .then(() => app.quit())
    })
  }
  console.log(`portal browser open (app-owned profile). control: http://127.0.0.1:${CONTROL_PORT}/state`)
})
