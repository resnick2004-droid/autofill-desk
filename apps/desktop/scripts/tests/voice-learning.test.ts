/**
 * Zero-setup writing voice (portal/writing/voice-learning.ts) + writing-style templates
 * (portal/writing/writing-style.ts) + learned samples in the voice store.
 *
 * Synthetic fixtures with different markup families (Canvas-like nested articles, Moodle-like
 * forum tables with "by <Name> - <date>" posts, a D2L-like page with the post inside a shadow root),
 * served from memory into a hidden window: zero network and zero model calls.
 * Words "lighthouse" mark the student's own text, "pineapple" a classmate's or the instructor's.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BrowserWindow } from 'electron'
import type { WritingVoiceProfile, WritingVoiceSample } from '@copilot/shared'
import {
  buildVoiceLearningPageScript,
  courseVoiceKey,
  findDiscussionIndexLink,
  fingerprintText,
  isReadOnlyLink,
  learnVoiceFromPortal,
  pickTopicLinks,
  toLearnedPost,
  type VoiceLearningOps,
  type VoicePageLink,
  type VoicePageScan
} from '../../electron/services/autofill/portal/writing/voice-learning'
import {
  anchorsFromContext,
  buildWritingStyleBlock,
  parseLengthRequirement,
  voiceProfileForTask
} from '../../electron/services/autofill/portal/writing/writing-style'
import { detectOpenWritingTask, type OpenWritingTask } from '../../electron/services/autofill/portal/writing/open-writing'
import { MAX_PORTAL_SAMPLES_PER_COURSE, WritingVoiceStore } from '../../electron/services/autofill/voice-store'
import { computeVoiceMetrics } from '../../electron/services/autofill/voice-engine'
import type { TestSuite } from './suites'

// ── fixtures ────────────────────────────────────────────────────────────────────────────────────
const S = {
  canvasPost:
    'Honestly I think tiered pricing works best for the ferry because riders already sort themselves by time of day. The lighthouse tour company near my hometown does the same thing, and nobody complains about it.',
  canvasPost2:
    'It also keeps the morning boats from overflowing, which was the whole point of the lighthouse pricing change last summer. I would still keep one cheap sailing for commuters.',
  canvasReply:
    'Jordan, I get the fairness worry, but the lighthouse ferry already has a student discount, so the low-income riders you mention are partly covered. Would a monthly pass fix the rest?',
  moodlePost:
    'Supply shocks hit small islands harder because almost everything is shipped in. When the lighthouse cargo route closed for a week, the price of milk at our store jumped by a third, and it took a month to come back down.',
  moodleReply:
    'Good question Alex. I think elasticity is low for gas on the island since there is no lighthouse ferry alternative for most people, so drivers just pay more instead of driving less.',
  d2lPost:
    'An example of this is the two lighthouse hotels on the north shore. Both sell a room and a view, but one adds a spa and charges twice as much, and people still book it every weekend.'
}
const C = {
  prompt:
    'Instructor prompt: explain how a pineapple ferry operator could use price discrimination, and give an example from this week reading. Respond to two classmates.',
  jordan:
    'I am not sure tiered pricing is fair to pineapple farmers who have to take the early boat, since they cannot change their schedule at all. Sam Rivera made this point too.',
  priya:
    'Replying to Sam: the pineapple cooperative tried a similar scheme and it backfired because the cheap sailing filled up first, so most riders ended up paying the top price anyway.',
  alex:
    'Thanks for posting. Do you think the pineapple shipping costs would fall again if a second cargo line opened, or would the one company just keep the higher prices?',
  jordanMoodle:
    'Elasticity of demand for pineapple imports is pretty high because people can switch to local fruit, so I expect quantities to fall a lot when prices rise.'
}

const canvasChrome = `<header><nav aria-label="Global navigation"><a href="https://lms.example.edu/profile/settings" aria-label="Account"><img alt="Avatar for Sam Rivera" src="data:,"></a><a href="https://lms.example.edu/courses/7/discussion_topics">Discussions</a><a href="https://lms.example.edu/courses/7/grades">Grades</a><a href="https://lms.example.edu/logout">Log out</a></nav></header>`

const SITE_CANVAS: Record<string, string> = {
  // the task page (current week): breadcrumb-free; the course nav has "Discussions"
  'https://lms.example.edu/courses/7/discussion_topics/45': `<html><head><title>Week 5 discussion</title></head><body>${canvasChrome}<main><h1>Week 5: Externalities</h1><p>${C.prompt}</p><button>Reply</button></main></body></html>`,
  'https://lms.example.edu/courses/7/discussion_topics': `<html><head><title>Discussions</title></head><body>${canvasChrome}<main><h1>Discussions</h1>
    <a href="https://lms.example.edu/courses/7/discussion_topics/subscribe_all">Subscribe</a>
    <a href="https://lms.example.edu/courses/7/discussion_topics/mark_all_read">Mark all as read</a>
    <ul>
      <li><a href="https://lms.example.edu/courses/7/discussion_topics/41">Week 4: Pricing strategies</a> <span>12 replies</span></li>
      <li><a href="https://lms.example.edu/courses/7/discussion_topics/42">Week 3: Market structures</a> <span>9 replies</span></li>
      <li><a href="https://lms.example.edu/courses/7/discussion_topics/45">Week 5: Externalities</a> <span>0 replies</span></li>
      <li><a href="https://lms.example.edu/courses/7/assignments">Assignments</a></li>
    </ul></main></body></html>`,
  'https://lms.example.edu/courses/7/discussion_topics/41': `<html><head><title>Week 4: Pricing strategies</title></head><body>${canvasChrome}<main>
    <h1>Week 4: Pricing strategies</h1>
    <article class="topic"><div class="author"><a href="https://lms.example.edu/users/1">Ana Lee</a> <time>Sep 20, 2026</time></div><div class="message"><p>${C.prompt}</p></div></article>
    <ul class="replies">
      <li><article class="entry"><div class="author"><a href="https://lms.example.edu/users/2">Jordan Kim</a> <time>Sep 22, 2026</time></div>
        <div class="message"><p>${C.jordan.replace('Sam Rivera', '<a href="https://lms.example.edu/users/9">Sam Rivera</a>')}</p></div>
        <ul><li><article class="entry"><div class="author"><a href="https://lms.example.edu/users/9">Sam Rivera</a> <time>Sep 23, 2026</time></div>
          <div class="message"><p>${S.canvasReply}</p></div><a href="#" role="button">Reply</a></article></li></ul>
      </article></li>
      <li><article class="entry"><div class="author"><a href="https://lms.example.edu/users/9">Sam Rivera</a> <time>Sep 21, 2026</time></div>
        <div class="message"><p>${S.canvasPost}</p><p>${S.canvasPost2}</p></div>
        <a href="#" role="button">Reply</a> <span>3 likes</span>
        <ul><li><article class="entry"><div class="author"><a href="https://lms.example.edu/users/3">Priya Shah</a> <time>Sep 22, 2026</time></div>
          <div class="message"><p>${C.priya}</p></div></article></li></ul>
      </article></li>
    </ul></main></body></html>`,
  'https://lms.example.edu/courses/7/discussion_topics/42': `<html><head><title>Week 3</title></head><body>${canvasChrome}<main><h1>Week 3: Market structures</h1>
    <ul class="replies"><li><article class="entry"><div class="author"><a href="https://lms.example.edu/users/4">Alex Moreau</a> <time>Sep 14, 2026</time></div><div class="message"><p>${C.alex}</p></div></article></li></ul></main></body></html>`
}

const moodleChrome = `<header><nav class="navbar"><div class="usermenu"><button aria-haspopup="true" aria-label="User menu for Sam Rivera">SR</button></div></nav></header>`
const moodleFooter = `<footer><div>You are logged in as Sam Rivera (<a href="https://moodle.example.org/login/logout.php?sesskey=x">Log out</a>)</div></footer>`
const SITE_MOODLE: Record<string, string> = {
  'https://moodle.example.org/mod/forum/discuss.php?d=20': `<html><head><title>Week 5 forum</title></head><body>${moodleChrome}<main>
    <nav aria-label="Breadcrumb"><ol><li><a href="https://moodle.example.org/course/view.php?id=5">ECON 101</a></li><li><a href="https://moodle.example.org/mod/forum/view.php?id=8">Forums</a></li></ol></nav>
    <h2>Week 5: Trade</h2><p>${C.prompt}</p><button>Reply</button></main>${moodleFooter}</body></html>`,
  'https://moodle.example.org/mod/forum/view.php?id=8': `<html><head><title>Weekly discussion forum</title></head><body>${moodleChrome}<main><h2>Weekly discussion forum</h2>
    <table><tr><th>Discussion</th><th>Started by</th><th>Replies</th><th>Last post</th></tr>
      <tr><td><a href="https://moodle.example.org/mod/forum/discuss.php?d=11">Week 2: Supply shocks</a></td><td>Sam Rivera</td><td>1</td><td><a href="https://moodle.example.org/user/profile.php?id=3">Alex Moreau</a><br>Sep 12, 2026</td></tr>
      <tr><td><a href="https://moodle.example.org/mod/forum/discuss.php?d=12">Week 3: Elasticity</a></td><td>Jordan Kim</td><td>1</td><td>Sam Rivera<br>Sep 19, 2026</td></tr>
      <tr><td><a href="https://moodle.example.org/mod/forum/discuss.php?d=13">Week 4: Market power</a></td><td>Jordan Kim</td><td>0</td><td>Jordan Kim<br>Sep 26, 2026</td></tr>
      <tr><td><a href="https://moodle.example.org/mod/forum/discuss.php?d=20">Week 5: Trade</a></td><td>Ana Lee</td><td>0</td><td>Ana Lee<br>Oct 1, 2026</td></tr>
    </table></main>${moodleFooter}</body></html>`,
  'https://moodle.example.org/mod/forum/discuss.php?d=11': `<html><head><title>Week 2: Supply shocks</title></head><body>${moodleChrome}<main>
    <div role="article" class="forumpost"><header><h3>Week 2: Supply shocks</h3><div>by <a href="https://moodle.example.org/user/profile.php?id=9">Sam Rivera</a> - Tuesday, 9 September 2026, 10:00 AM</div></header>
      <div class="posting"><p>${S.moodlePost}</p></div>
      <div class="replies"><div role="article" class="forumpost"><header><h3>Re: Week 2: Supply shocks</h3><div>by <a href="https://moodle.example.org/user/profile.php?id=3">Alex Moreau</a> - Wednesday, 10 September 2026, 9:00 AM</div></header>
        <div class="posting"><p>${C.alex}</p></div></div></div>
    </div></main>${moodleFooter}</body></html>`,
  'https://moodle.example.org/mod/forum/discuss.php?d=12': `<html><head><title>Week 3: Elasticity</title></head><body>${moodleChrome}<main>
    <div role="article" class="forumpost"><header><h3>Week 3: Elasticity</h3><div>by <a href="https://moodle.example.org/user/profile.php?id=2">Jordan Kim</a> - Monday, 15 September 2026, 8:00 AM</div></header>
      <div class="posting"><p>${C.jordanMoodle}</p></div>
      <div class="replies"><div role="article" class="forumpost"><header><h3>Re: Week 3: Elasticity</h3><div>by <a href="https://moodle.example.org/user/profile.php?id=9">Sam Rivera</a> - Friday, 19 September 2026, 6:00 PM</div></header>
        <div class="posting"><p>${S.moodleReply}</p></div></div></div>
    </div></main>${moodleFooter}</body></html>`,
  'https://moodle.example.org/mod/forum/discuss.php?d=13': `<html><head><title>Week 4</title></head><body>${moodleChrome}<main>
    <div role="article"><header><h3>Week 4: Market power</h3><div>by Jordan Kim - Monday, 22 September 2026</div></header><div class="posting"><p>${C.jordanMoodle}</p></div></div></main>${moodleFooter}</body></html>`
}

/** D2L-like thread page: byline in the page header, post text inside a shadow root, page notices. */
const D2L_LIKE_THREAD = `<html><head><title>Sam Rivera Week 6</title></head><body>
  <header><nav><div class="personal-menu"><button aria-haspopup="true" aria-label="Sam Rivera, avatar">SR</button></div></nav></header>
  <div role="alert"><p>This page automatically marks posts as read as you scroll through the thread.</p></div>
  <div role="main"><div class="page-header"><h2>Sam Rivera Week 6</h2><div class="statuses"><div>Sam Rivera posted Oct 3, 2026 11:02 PM</div></div></div>
    <div class="post"><html-block><template shadowrootmode="open"><div class="rendered"><p>${S.d2lPost}</p></div></template></html-block></div>
    <div class="filters"><span>Filter by:</span> <button>Clear filters</button></div>
    <p>There are no replies in this thread yet.</p>
    <p>Mark all posts on this page as read.</p>
  </div></body></html>`

// ── helpers ─────────────────────────────────────────────────────────────────────────────────────
async function show(win: BrowserWindow, html: string): Promise<void> {
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
}

async function scan(win: BrowserWindow, html: string, knownName = ''): Promise<VoicePageScan> {
  await show(win, html)
  return JSON.parse(await win.webContents.executeJavaScript(buildVoiceLearningPageScript(knownName))) as VoicePageScan
}

function siteOps(win: BrowserWindow, site: Record<string, string>, current: string): { ops: VoiceLearningOps; requested: string[] } {
  const requested: string[] = []
  const go = async (url: string): Promise<string | null> => {
    requested.push(url)
    const html = site[url.split('#')[0]]
    if (!html) return null
    await show(win, html)
    return url
  }
  return {
    requested,
    ops: {
      scanCurrentPage: async (js) => {
        await show(win, site[current])
        return String(await win.webContents.executeJavaScript(js))
      },
      openTemp: go,
      navigateTemp: (_t, url) => go(url),
      scanTemp: async (_t, js) => String(await win.webContents.executeJavaScript(js)),
      closeTemp: async () => undefined
    }
  }
}

const PERSIST_URL_RE = /logout|subscribe|mark_all|profile|settings|grades/i

// ── page script on synthetic markup families ────────────────────────────────────────────────────
async function pageScriptTests(win: BrowserWindow): Promise<void> {
  // Canvas-like: avatar label in the global nav; bare-name author lines in nested articles
  const canvas = await scan(win, SITE_CANVAS['https://lms.example.edu/courses/7/discussion_topics/41'])
  assert.equal(canvas.identity?.name, 'Sam Rivera', 'identity from the account avatar label in the page chrome')
  assert.equal(canvas.posts.length, 2, `Canvas-like: the student's post and reply (got ${canvas.posts.length})`)
  const top = canvas.posts.find((p) => !p.isReply)!
  const reply = canvas.posts.find((p) => p.isReply)!
  assert.ok(top && reply, 'one initial post, one reply nested under a classmate')
  assert.ok(top.body.includes('tiered pricing works best') && top.body.includes('one cheap sailing'), 'both paragraphs of the post')
  assert.ok(!/pineapple/i.test(top.body), "a classmate's reply nested under the post is left out")
  assert.ok(!/likes?\b/.test(top.body), 'like counters are left out')
  assert.ok(reply.body.includes('monthly pass') && !/pineapple/i.test(reply.body), "the reply is the student's text only")
  assert.ok(canvas.posts.every((p) => !/pineapple/i.test(p.body)), 'the @-mention of the student inside a classmate post is not a byline')

  // Moodle-like: "by <Name> - <date>" bylines, nested replies, "You are logged in as" footer
  const moodle11 = await scan(win, SITE_MOODLE['https://moodle.example.org/mod/forum/discuss.php?d=11'])
  assert.equal(moodle11.identity?.name, 'Sam Rivera')
  assert.equal(moodle11.posts.length, 1)
  assert.ok(moodle11.posts[0].body.includes('price of milk') && !/pineapple/i.test(moodle11.posts[0].body), 'nested reply by a classmate excluded')
  assert.equal(moodle11.otherBylines, 1, "the classmate's byline is seen (counted) but not kept")
  assert.match(moodle11.posts[0].title, /Supply shocks/)
  const moodle12 = await scan(win, SITE_MOODLE['https://moodle.example.org/mod/forum/discuss.php?d=12'])
  assert.equal(moodle12.posts.length, 1, "only the student's reply on a classmate's thread")
  assert.ok(moodle12.posts[0].isReply && moodle12.posts[0].body.includes('no lighthouse ferry alternative'))
  assert.ok(!/pineapple/i.test(moodle12.posts[0].body), "the classmate's opening post is not the student's text")

  // Moodle-like forum table: a bare name in a row is only a pointer to the thread, never text
  const forum = await scan(win, SITE_MOODLE['https://moodle.example.org/mod/forum/view.php?id=8'])
  assert.ok(forum.posts.length >= 1 && forum.posts.every((p) => p.body === ''), 'list rows give thread links, not post text')
  assert.ok(forum.posts.some((p) => /discuss\.php\?d=11$/.test(p.threadHref)), '"Started by" row → its thread')

  // D2L-like: byline in the page header, text inside a shadow root, page notices around it
  const d2l = await scan(win, D2L_LIKE_THREAD)
  assert.equal(d2l.identity?.name, 'Sam Rivera', '"<Name>, avatar" menu button')
  assert.equal(d2l.posts.length, 1)
  assert.equal(d2l.posts[0].body, S.d2lPost, 'exactly the post text: no "marks posts as read" / "no replies" notices')
  assert.match(d2l.posts[0].dateText, /Oct 3, 2026/)

  // Not signed in / no account control: no identity, no posts (bare names never match)
  const anon = await scan(win, SITE_CANVAS['https://lms.example.edu/courses/7/discussion_topics/41'].replace(canvasChrome, '<header><nav><a href="https://lms.example.edu/login">Log in</a></nav></header>'))
  assert.equal(anon.identity, null, 'no identity without an account control')
  assert.equal(anon.posts.length, 0, 'without knowing who the student is nothing is learned')
  // The name learned on an earlier page is passed in: bare-name bylines work again
  const known = await scan(win, SITE_CANVAS['https://lms.example.edu/courses/7/discussion_topics/41'].replace(canvasChrome, ''), 'Sam Rivera')
  assert.equal(known.posts.length, 2)
}

// ── crawl (index → topics → threads) on two synthetic sites ────────────────────────────────────
async function crawlTests(win: BrowserWindow): Promise<void> {
  const canvasCur = 'https://lms.example.edu/courses/7/discussion_topics/45'
  const c = siteOps(win, SITE_CANVAS, canvasCur)
  const logs: string[] = []
  const res = await learnVoiceFromPortal({ currentUrl: canvasCur, courseName: 'BUS 210', ops: c.ops, onLog: (_l, m) => logs.push(m) })
  assert.equal(res.status, 'learned')
  assert.equal(res.posts.length, 2, `Canvas-like crawl: post + reply (got ${res.posts.length})`)
  assert.ok(res.posts.every((p) => /lighthouse/.test(p.text) && !/pineapple/.test(p.text)), 'only the student’s text')
  assert.ok(!c.requested.some((u) => PERSIST_URL_RE.test(u)), `never opens account/subscribe/mark-read links: ${c.requested.join(', ')}`)
  assert.ok(!c.requested.includes(canvasCur), 'the task page itself is not reopened')
  assert.ok(logs.some((l) => /Discussion list has 2 topic/.test(l)), 'topics = content links, not nav/assignments/subscribe')

  const moodleCur = 'https://moodle.example.org/mod/forum/discuss.php?d=20'
  const m = siteOps(win, SITE_MOODLE, moodleCur)
  const res2 = await learnVoiceFromPortal({ currentUrl: moodleCur, courseName: 'ECON 101', ops: m.ops })
  assert.equal(res2.posts.length, 2, `Moodle-like crawl: initial post + reply (got ${res2.posts.length}: ${res2.reason})`)
  assert.ok(res2.posts.every((p) => /lighthouse/.test(p.text) && !/pineapple/.test(p.text)))
  assert.ok(!m.requested.some((u) => PERSIST_URL_RE.test(u)), `never opens log out/profile links: ${m.requested.join(', ')}`)
  assert.ok(res2.classmatePostsSeen >= 2, 'classmates’ posts were seen and left out')
  // Rows naming the student are visited first
  assert.match(m.requested[1] || '', /d=11|d=12/)

  // Budget: maxPosts stops the crawl early
  const m2 = siteOps(win, SITE_MOODLE, moodleCur)
  const capped = await learnVoiceFromPortal({ currentUrl: moodleCur, courseName: 'ECON 101', ops: m2.ops, maxPosts: 1 })
  assert.equal(capped.posts.length, 1)
  assert.ok(m2.requested.length < m.requested.length, 'stops once enough posts are found')

  // No discussions link anywhere → honest status, nothing opened
  const bare = siteOps(win, { 'https://x.example.edu/a': '<html><body><main><p>Write a post.</p></main></body></html>' }, 'https://x.example.edu/a')
  const none = await learnVoiceFromPortal({ currentUrl: 'https://x.example.edu/a', courseName: 'X', ops: bare.ops })
  assert.equal(none.status, 'no-discussions')
  assert.equal(bare.requested.length, 0)
}

// ── pure helpers ────────────────────────────────────────────────────────────────────────────────
function pureTests(): void {
  const link = (text: string, href: string, extra: Partial<VoicePageLink> = {}): VoicePageLink => ({
    text,
    href,
    inChrome: false,
    rowText: '',
    rowMentionsMe: false,
    ...extra
  })
  // discussion index link
  assert.equal(findDiscussionIndexLink([link('Grades', 'https://a.edu/g'), link('Discussions', 'https://a.edu/c/1/discussions', { inChrome: true })], 'https://a.edu/c/1/x')?.href, 'https://a.edu/c/1/discussions')
  assert.equal(findDiscussionIndexLink([link('Discussion Board', 'https://a.edu/b')], 'https://a.edu/x')?.text, 'Discussion Board')
  assert.equal(findDiscussionIndexLink([link('Forums', 'https://other.edu/f')], 'https://a.edu/x'), null, 'other sites are ignored')
  assert.equal(findDiscussionIndexLink([link('Discussions about our trip', 'https://a.edu/d')], 'https://a.edu/x'), null, 'a sentence is not the index link')
  // read-only links
  assert.ok(isReadOnlyLink({ text: 'Week 3: Elasticity', href: 'https://a.edu/t/3' }))
  for (const [t, h] of [
    ['Subscribe', 'https://a.edu/s'],
    ['Log out', 'https://a.edu/x'],
    ['Week 3', 'https://a.edu/logout'],
    ['Mark all as read', 'https://a.edu/m'],
    ['Delete', 'https://a.edu/d'],
    ['Week 3', 'javascript:void(0)']
  ]) {
    assert.ok(!isReadOnlyLink({ text: t, href: h }), `${t} (${h}) is not opened`)
  }
  // topic picking: content links of the forum area, current page skipped, rows with my name first
  const topics = pickTopicLinks(
    [
      link('Discussions', 'https://a.edu/c/1/discussions', { inChrome: true }),
      link('Week 1: Intro', 'https://a.edu/c/1/discussions/topics/1/View', { rowText: 'Week 1: Intro 5 posts' }),
      link('Unread for topic Week 1: Intro', 'https://a.edu/c/1/discussions/topics/1/View?filters=unread', { rowText: 'x' }),
      link('Week 2: Prices', 'https://a.edu/c/1/discussions/topics/2/View', { rowText: 'Week 2 last post Sam Rivera', rowMentionsMe: true }),
      link('Week 3: Now', 'https://a.edu/c/1/discussions/topics/3/View', { rowText: 'Week 3' }),
      link('Assignments', 'https://a.edu/c/1/dropbox'),
      link('Subscriptions', 'https://a.edu/c/1/discussions/subscriptions'),
      link('Start a New Thread', 'https://a.edu/c/1/discussions/topics/1/new')
    ],
    'https://a.edu/c/1/discussions/List',
    { skipUrls: ['https://a.edu/c/1/discussions/topics/3/View'] }
  )
  assert.deepEqual(topics.map((t) => t.text), ['Week 2: Prices', 'Week 1: Intro'], JSON.stringify(topics))
  // validation of a scanned post
  const ok = toLearnedPost({ author: 'S', title: 'T', dateText: '', isReply: false, body: S.canvasPost, words: 0, threadHref: '' })
  assert.ok(ok && ok.words >= 25)
  assert.equal(toLearnedPost({ author: 'S', title: 'T', dateText: '', isReply: false, body: 'Too short to learn from.', words: 4, threadHref: '' }), null)
  assert.equal(toLearnedPost({ author: 'S', title: 'T', dateText: '', isReply: false, body: '12 34 56 78 90 '.repeat(20), words: 100, threadHref: '' }), null, 'number tables are not prose')
  assert.equal(fingerprintText(S.canvasPost), fingerprintText(`  ${S.canvasPost.toUpperCase()} `), 'fingerprint ignores case/spacing')
  assert.equal(courseVoiceKey('ECON-320-351: Intro [FA26]'), courseVoiceKey('econ 320 351 intro fa26'))
}

// ── writing-style templates ─────────────────────────────────────────────────────────────────────
function sample(over: Partial<WritingVoiceSample> & { response: string }): WritingVoiceSample {
  return {
    id: Math.random().toString(36).slice(2),
    promptText: 'Discussion post',
    register: 'discussion',
    wordCount: over.response.split(/\s+/).length,
    updatedAt: 1,
    ...over
  }
}
function profileWith(manual: WritingVoiceSample[], learned: WritingVoiceSample[], enabled = true): WritingVoiceProfile {
  return {
    strength: 'match',
    samples: manual,
    metrics: computeVoiceMetrics(manual),
    aiSummary: '',
    avoidWords: [],
    customNotes: '',
    analyzedAt: null,
    learning: { enabled, samples: learned, courses: [] }
  }
}

function writingStyleTests(): void {
  // length parsing
  assert.deepEqual(parseLengthRequirement('Write a 250-300 word post'), { min: 250, max: 300, text: '250-300 word' })
  assert.equal(parseLengthRequirement('Your post should be at least 200 words.')?.min, 200)
  assert.equal(parseLengthRequirement('no more than 150 words')?.max, 150)
  assert.equal(parseLengthRequirement('around 120 words')?.min, 102)
  assert.equal(parseLengthRequirement('Write two paragraphs about your takeaway')?.min, 140)
  assert.equal(parseLengthRequirement('Answer the question of the week.'), null)
  // anchors from the grounding block + numbered cues
  const anchors = anchorsFromContext('<course_materials course="X">\n[Source 1 | reading] Chapter 9: Ecotourism\nbody\n[Source 2 | slides] Week 16 slides\n</course_materials>', 'Reflect on Week 16')
  assert.deepEqual(anchors, ['Chapter 9: Ecotourism (reading)', 'Week 16 slides (slides)', 'Week 16'])

  const disc: OpenWritingTask = detectOpenWritingTask({ title: 'Week 16: What Was Your Biggest Takeaway? (Discussion Post)' })
  assert.equal(disc.kind, 'discussion')
  const course = 'ECON-320-351: Intro to Tourism Economics'
  const learned = [
    sample({ response: S.canvasPost + ' ' + S.canvasPost2, source: 'portal', course, promptText: 'Week 6' }),
    sample({ response: S.moodlePost, source: 'portal', course, promptText: 'Week 13' }),
    sample({ response: S.d2lPost + ' ' + S.d2lPost, source: 'portal', course, promptText: 'Week 15' }),
    sample({ response: S.moodleReply, source: 'portal', course: 'BIO 101', promptText: 'Lab', isReply: true })
  ]
  const prof = profileWith([], learned)

  // discussion: template + voice from this course's past posts; length like their past posts
  const r = buildWritingStyleBlock(disc, prof, { course, promptText: 'Answer the question of the week in a discussion post.', title: 'Week 16 takeaway' })
  assert.ok(r.block.startsWith('<writing_style kind="discussion">'))
  assert.match(r.block, /Open with your direct answer/)
  assert.match(r.block, /Anchor: build the main point around one specific course item and name it in the text — Week 16\./, 'numbered cue from the title')
  const noAnchor = buildWritingStyleBlock(disc, prof, { course, promptText: 'Answer the question of the week.' })
  assert.match(noAnchor.block, /Anchor: build the main point around one specific course item named in the prompt/)
  assert.match(noAnchor.block, /Never invent a reading/)
  assert.match(r.block, /<writing_voice>[\s\S]*VOICE SOURCE: 3 of the samples are this student's own past discussion posts in this course/)
  assert.equal(r.length.source, 'past-posts')
  assert.ok(r.length.min >= 25 && r.length.max <= 90, `length from past posts: ${r.length.min}-${r.length.max}`)
  assert.equal(r.voice.courseLearned, 3)
  assert.equal(r.voice.otherLearned, 0, "other courses' posts are not needed when this course has 2+")
  assert.match(r.summary, /voice from 3 past posts in this course/)
  assert.ok(!r.block.includes('BIO 101'))

  // the prompt's stated length wins; anchors listed
  const r2 = buildWritingStyleBlock(disc, prof, { course, promptText: 'Write 250-300 words about Week 16.', groundingBlock: '[Source 1 | slides] Week 16 slides' })
  assert.equal(r2.length.source, 'prompt')
  assert.match(r2.block, /the prompt asks for "250-300 words"/)
  assert.match(r2.block, /Anchor: build the main point around one specific course item and name it in the text — Week 16 slides \(slides\); Week 16/)

  // reply: etiquette; short default length (no learned replies in this course)
  const rep = buildWritingStyleBlock({ isWriting: true, kind: 'reply', reason: '' }, prof, { course })
  assert.match(rep.block, /Peer-reply etiquette:/)
  assert.match(rep.block, /disagree with the idea, never the person/)
  assert.equal(rep.length.source, 'default')
  assert.deepEqual([rep.length.min, rep.length.max], [75, 150])

  // other kinds
  for (const kind of ['reflection', 'journal', 'short-answer'] as const) {
    const k = buildWritingStyleBlock({ isWriting: true, kind, reason: '' }, null, {})
    assert.ok(k.block.includes(`<writing_style kind="${kind}">`) && !k.block.includes('<writing_voice>'), kind)
  }
  assert.match(buildWritingStyleBlock({ isWriting: true, kind: 'short-answer', reason: '' }, null).block, /Answer the question in the first sentence/)
  // not a writing task → nothing
  assert.equal(buildWritingStyleBlock({ isWriting: false, kind: null, reason: '' }, prof).block, '')

  // voice pool: course first; other courses only when this course has < 2; off / disabled
  const v1 = voiceProfileForTask(prof, 'BIO 101')
  assert.equal(v1.courseLearned, 1)
  assert.equal(v1.otherLearned, 3, 'thin course → other courses help')
  assert.equal(voiceProfileForTask(profileWith([], learned, false), course).profile, null, 'learning off → learned posts unused')
  assert.equal(voiceProfileForTask({ ...prof, strength: 'off' }, course).profile, null, 'voice off → no voice')
  const manual = [sample({ response: 'I usually write short and plain. I like real examples more than big words, honestly.', promptText: 'About me' })]
  const v2 = voiceProfileForTask(profileWith(manual, learned), course)
  assert.equal(v2.manual, 1)
  assert.equal(v2.profile?.samples.length, 4)
  assert.equal(v2.profile?.metrics.sampleCount, 4, 'metrics recomputed over the whole pool')
}

// ── store: learned samples kept apart, capped, deduped, removable, refreshed ───────────────────
function storeTests(): void {
  const dir = mkdtempSync(join(tmpdir(), 'voice-store-'))
  try {
    const file = join(dir, 'writing-voice.json')
    const store = new WritingVoiceStore(file)
    const course = 'ECON-320-351: Intro'
    assert.deepEqual(store.portalLearningDue(course, 1000), { due: true, reason: 'no learned voice for this course yet' })
    store.saveSample({ promptText: 'Manual', register: 'casual', response: 'A manual sample written in the Voice tab, long enough to count as one.' })
    const posts = Array.from({ length: 11 }, (_, i) => ({
      title: `Week ${i + 1}`,
      dateText: `Oct ${i + 1}, 2026`,
      isReply: i === 3,
      text: `Post number ${i + 1}: ${S.moodlePost}`.replace('Supply', `Supply${i}`)
    }))
    posts.push({ ...posts[0] }) // duplicate
    posts.push({ title: 'tiny', dateText: '', isReply: false, text: 'too short' })
    let prof = store.savePortalLearning(course, 'learned', posts, 1000)
    assert.equal(prof.samples.length, 1, 'Voice-tab samples are separate')
    assert.equal(prof.learning?.samples.length, MAX_PORTAL_SAMPLES_PER_COURSE, 'capped per course, duplicates and tiny posts dropped')
    assert.ok(prof.learning!.samples.every((s) => s.source === 'portal' && s.course === course && s.register === 'discussion'))
    assert.equal(prof.learning?.courses[0].count, MAX_PORTAL_SAMPLES_PER_COURSE)
    assert.equal(store.portalLearningDue(course, 1000 + 3600_000).due, false, 'cached: no lookup an hour later')
    assert.equal(store.portalLearningDue(course, 1000 + 8 * 86_400_000).due, true, 'refreshed after a week')

    // the student removes one: never re-learned on refresh
    const gone = prof.learning!.samples[0]
    prof = store.deleteSample(gone.id)
    assert.equal(prof.learning?.samples.length, MAX_PORTAL_SAMPLES_PER_COURSE - 1)
    prof = store.savePortalLearning(course, 'learned', posts, 2000)
    assert.ok(!prof.learning!.samples.some((s) => s.response === gone.response), 'removed post stays removed')

    // a failed lookup keeps what was learned; turning learning off stops lookups
    prof = store.savePortalLearning(course, 'failed', [], 3000)
    assert.ok((prof.learning?.samples.length ?? 0) > 0)
    assert.equal(prof.learning?.courses[0].status, 'failed', 'retried sooner (a day) while the earlier samples stay in use')
    store.updateSettings({ learnFromPortal: false })
    assert.equal(store.getProfile().learning?.enabled, false)
    assert.equal(store.portalLearningDue('Another course', 5000).due, false)
    store.updateSettings({ learnFromPortal: true, strength: 'off' })
    assert.equal(store.portalLearningDue('Another course', 5000).due, false, 'voice off → no lookup')

    // persisted with restrictive permissions; a fresh store reads it back
    const again = new WritingVoiceStore(file).getProfile()
    assert.equal(again.learning?.samples.length, prof.learning?.samples.length)
    const raw = JSON.parse(readFileSync(file, 'utf8')) as { portalRemoved: string[] }
    assert.equal(raw.portalRemoved.length, 1)
    assert.ok(!raw.portalRemoved[0].includes(' '), 'removed posts are remembered by fingerprint, not text')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

export const suite: TestSuite = {
  name: 'Zero-setup voice (own past posts, read-only, Canvas/Moodle/D2L-like markup) + writing-style templates',
  run: async (ctx) => {
    pureTests()
    writingStyleTests()
    storeTests()
    const win = ctx.newWindow()
    await pageScriptTests(win)
    await crawlTests(win)
  }
}
