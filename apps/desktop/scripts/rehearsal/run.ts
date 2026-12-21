/**
 * Dress rehearsal of a brand-new student's first week on a practice school (NOT-38 part rehearsal):
 * the built app on a fresh profile, the captain's saved free AI key, first run, five tasks on
 * Review first across four kinds, one Submit for me on the practice school, one study session
 * per course, then six more days of checking for work and studying (the Study clock moves a day at
 * a time; the school and the window keep real time).
 *
 *   npm run rehearsal                      Canvas practice school (REHEARSAL_PLATFORM=moodle for Moodle)
 *   REHEARSAL_OUT=<folder> npm run rehearsal   where findings, pictures and the video go
 *
 * Everything it sees that a first-week student should never meet is a finding (findings.ts); a run
 * is clean when there are none. A free-tier stop that tells the student plainly and carries on is
 * logged as accepted, never as a failure. Needs the practice school up (colima start; see
 * docs/live-testing.md) and the app built (npm run build:desktop).
 */
import { mkdirSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { Desk, launchApp, practiceSchool, savedFreeKey, schoolIsUp, signInPracticeStudent, sleep, repoRoot, type AppHandle, type MissionItem } from './harness'
import { errorLines, FindingLog, isFreeTierStop, SilenceWatch, unclearWords } from './findings'

const platform = process.env.REHEARSAL_PLATFORM === 'moodle' ? 'moodle' : 'canvas'
const OUT = process.env.REHEARSAL_OUT || join(homedir(), 'Library/Application Support/infinitary/rehearsal', platform)
const PROFILE = process.env.REHEARSAL_PROFILE || join(OUT, 'profile')
const FRAMES = join(OUT, 'frames')
const PORT = Number(process.env.REHEARSAL_PORT || 17981)
const WEEK_DAYS = Number(process.env.REHEARSAL_DAYS || 7)

const findings = new FindingLog()
const timeline: string[] = []
let desk: Desk
let app: AppHandle
let frameNo = 0
const silence = new SilenceWatch()

const say = (s: string): void => {
  const line = `${new Date().toLocaleTimeString()} ${s}`
  timeline.push(line)
  console.log(line)
}

async function frame(label: string): Promise<void> {
  try {
    await desk.shot(join(FRAMES, `${String(frameNo++).padStart(5, '0')}.png`))
  } catch {
    /* a window that is closing has no picture */
  }
  const text = await desk.text().catch(() => '')
  for (const line of unclearWords(text, /^study/i.test(label))) findings.add({ kind: 'unclear-word', where: label, text: line })
}

let seenLog = 0
function checkLog(where: string): void {
  const fresh = app.log.slice(seenLog)
  seenLog = app.log.length
  for (const l of errorLines(fresh)) findings.add({ kind: 'error', where, text: l.slice(0, 240) })
  for (const l of fresh) if (/used up for today/.test(l)) findings.add({ kind: 'free-tier-stop', where, text: l.slice(0, 200), accepted: true })
}

/** Waits for `done`, taking a picture every ~8 s and flagging a screen that sat still for over two minutes. */
async function waitFor(label: string, done: () => Promise<boolean>, timeoutMs: number, busy = async (): Promise<boolean> => true): Promise<boolean> {
  const t0 = Date.now()
  silence.reset()
  let lastFrame = 0
  while (Date.now() - t0 < timeoutMs) {
    if (await done()) return true
    if (Date.now() - lastFrame > 8000) {
      await frame(label)
      lastFrame = Date.now()
    }
    const st = await desk.state().catch(() => null)
    const sig = `${await desk.text().catch(() => '')}|${st?.progress?.label}|${st?.progress?.detail}`
    if ((await busy()) && silence.sample(sig)) {
      findings.add({ kind: 'silent-wait', where: label, text: 'The screen did not change for over 2 minutes while the app was working.' })
      silence.reset()
    }
    checkLog(label)
    await sleep(2000)
  }
  findings.add({ kind: 'dead-end', where: label, text: `Still not done after ${Math.round(timeoutMs / 60000)} minutes.` })
  return false
}

const idle = async (): Promise<boolean> => {
  const s = await desk.state()
  const scanning = s.mission?.status === 'scanning' || s.mission?.status === 'running'
  return !s.running && !scanning && !s.progress?.active
}

async function freeTierNote(where: string): Promise<boolean> {
  const text = await desk.text()
  const hit = isFreeTierStop(text)
  if (hit) {
    const line = text.split('\n').find((l) => isFreeTierStop(l)) || ''
    findings.add({ kind: 'free-tier-stop', where, text: line.slice(0, 200), accepted: true })
  }
  return hit
}

async function item(title: string): Promise<MissionItem | undefined> {
  return (await desk.state()).mission?.items.find((i) => i.title.startsWith(title))
}

async function rowAction(title: string, tab: 'To do' | 'Ready to check' | 'Done' = 'To do'): Promise<boolean> {
  await desk.openTab('Homework')
  await sleep(200)
  await desk.clickButton('← Homework')
  await desk.ui(`(() => { const t=[...document.querySelectorAll('.seg-btn')].find((b)=>(b.firstChild?.textContent||'').trim()===${JSON.stringify(tab)}); t&&t.click(); })()`)
  await sleep(300)
  return desk.ui<boolean>(`(() => {
    const row=[...document.querySelectorAll('.hw-row')].find((r)=>(r.querySelector('.hw-title')?.textContent||'').trim().startsWith(${JSON.stringify(title)}));
    const b=row&&row.querySelector('button.hw-row-btn');
    if(!b||b.disabled) return false; b.click(); return true; })()`)
}

/** One task, started from its own row; the outcome is what the student is left with. */
async function doTask(title: string, kind: string): Promise<void> {
  say(`Task (${kind}): ${title}`)
  const before = await item(title)
  if (!before) return void findings.add({ kind: 'dead-end', where: title, text: 'The task is not on the checklist.' })
  if (before.completionMode !== 'fill-and-review') findings.add({ kind: 'error', where: title, text: `New task did not start on Review first (${before.completionMode}).` })
  if (!(await rowAction(title))) return void findings.add({ kind: 'dead-end', where: title, text: 'The row has no Start button.' })
  await sleep(1500)
  await waitFor(title, idle, 25 * 60_000)
  const after = await item(title)
  await frame(title)
  say(`  → ${after?.status}: ${(after?.note || '').slice(0, 160)}`)
  await freeTierNote(title)
  if (!after || after.status === 'error' || after.status === 'pending') {
    findings.add({ kind: 'dead-end', where: title, text: `Ended as "${after?.status}": ${(after?.note || '').slice(0, 200)}` })
  } else if (after.status === 'flagged' && !/for you|your own|hand it in|yourself|paste|upload|manually/i.test(after.note || '')) {
    findings.add({ kind: 'dead-end', where: title, text: `Flagged without saying what is left for the student: ${(after.note || '').slice(0, 200)}` })
  }
  checkLog(title)
}

/** One task handed in by the student's own choice, on the practice school's invented student. */
async function submitForMe(title: string): Promise<void> {
  say(`Submit for me: ${title}`)
  await desk.openTab('Homework')
  await desk.clickButton('← Homework')
  await desk.ui(`(() => { const t=[...document.querySelectorAll('.seg-btn')].find((b)=>(b.firstChild?.textContent||'').trim()==='To do'); t&&t.click(); })()`)
  await sleep(300)
  const opened = await desk.ui<boolean>(`(() => {
    const row=[...document.querySelectorAll('.hw-row')].find((r)=>(r.querySelector('.hw-title')?.textContent||'').trim().startsWith(${JSON.stringify(title)}));
    const b=row&&row.querySelector('button.hw-row-main'); if(!b) return false; b.click(); return true })()`)
  await sleep(600)
  const picked = opened && (await desk.ui<boolean>(`(() => { const c=[...document.querySelectorAll('button.choice-card')].find((b)=>(b.textContent||'').trim().startsWith('Submit for me')); if(!c) return false; c.click(); return true })()`))
  if (!picked) return void findings.add({ kind: 'dead-end', where: title, text: 'No “Submit for me” choice on the task panel.' })
  await frame(`${title} submit choice`)
  await desk.ui(`document.querySelector('button.panel-main')?.click()`)
  await sleep(800)
  const dialog = await desk.ui<string>(`document.querySelector('[role=alertdialog]')?.innerText || ''`)
  if (!dialog) findings.add({ kind: 'dead-end', where: title, text: 'Submit for me did not ask the student to confirm.' })
  else say(`  confirm dialog: ${dialog.replace(/\s+/g, ' ').slice(0, 160)}`)
  await frame(`${title} confirm`)
  await desk.ui(`document.querySelector('[role=alertdialog] button.af-btn--primary')?.click()`)
  await sleep(1500)
  await waitFor(title, idle, 25 * 60_000)
  const after = await item(title)
  await frame(title)
  say(`  → ${after?.status}, submitted=${after?.result?.submitted}: ${(after?.note || '').slice(0, 160)}`)
  if (!after?.result?.submitted) {
    // What the school's page showed when the app stopped, as a picture beside the findings
    const shot = join(OUT, 'submit-stop.png')
    const saved = await desk.post('/student/screenshot', { target: 'portal-tab', outPath: shot }).then(() => true, () => false)
    const page = saved ? 'see submit-stop.png' : 'no picture of the page'
    findings.add({ kind: 'dead-end', where: title, text: `Submit for me did not hand it in: ${(after?.note || after?.status || '').slice(0, 200)} [page: ${page}]` })
  }
  await freeTierNote(title)
}

/** Opens each finished task's Check page, the page a student reads before handing in. */
async function readResults(): Promise<void> {
  for (const it of ((await desk.state()).mission?.items ?? []).filter((i) => i.status === 'ready-review')) {
    await desk.openTab('Homework')
    await desk.clickButton('← Homework')
    await desk.ui(`(() => { const t=[...document.querySelectorAll('.seg-btn')].find((b)=>(b.firstChild?.textContent||'').trim()==='Ready to check'); t&&t.click(); })()`)
    await sleep(300)
    const ok = await rowAction(it.title, 'Ready to check')
    if (!ok) { findings.add({ kind: 'dead-end', where: it.title, text: 'A finished task has no Check button under Ready to check.' }); continue }
    await sleep(1200)
    await frame(`check ${it.title}`)
    say(`Read result: ${it.title}`)
  }
}

async function studyOne(course: string): Promise<void> {
  const where = `study ${course}`
  say(`Study session: ${course}`)
  await desk.openTab('Study')
  await sleep(1500)
  // The Study page works on the course of the exam it shows; an exam row of this course picks it
  await desk.ui(`(() => {
    const row=[...document.querySelectorAll('button,[role=button]')].find((b)=>/ECON|SOC/.test(b.textContent||'')&&(b.textContent||'').includes(${JSON.stringify(course)})&&!/Practise|Full practice|Cheat/.test(b.textContent||''));
    row&&row.click(); })()`)
  await sleep(1200)
  await frame(where)
  if (!(await desk.clickButton('Practise', false))) {
    findings.add({ kind: 'dead-end', where, text: 'No Practise button on the Study page.' })
    return
  }
  for (let q = 0; q < 40; q++) {
    const state = { end: false, question: false }
    const ok = await waitFor(`${where} question ${q + 1}`, async () => {
      state.end = await desk.ui<boolean>(`Boolean(document.querySelector('.practice-end'))`)
      state.question = await desk.ui<boolean>(`Boolean(document.querySelector('.practice-card'))`)
      return state.end || state.question || (await freeTierNote(where))
    }, 6 * 60_000)
    if (!ok || !(state.end || state.question)) return
    if (state.end) {
      await frame(`${where} results`)
      await desk.clickButton('Done')
      await sleep(600)
      break
    }
    await desk.ui(`(() => {
      const c=document.querySelector('.practice-choice');
      if(c){c.click();return}
      const i=document.querySelector('.practice-number');
      if(i){Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(i,'1');i.dispatchEvent(new Event('input',{bubbles:true}));return}
      const t=document.querySelector('.practice-written');
      if(t){Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(t,'It depends on the choices people make when resources are limited, as the reading explains.');t.dispatchEvent(new Event('input',{bubbles:true}))} })()`)
    await sleep(300)
    await desk.clickButton('Check')
    await waitFor(`${where} verdict`, async () => desk.ui<boolean>(`Boolean(document.querySelector('.practice-verdict'))`), 4 * 60_000)
    await sleep(500)
    await desk.clickButton('I had it')
    await sleep(400)
    await frame(where)
    if (!(await desk.clickButton('Continue')) && !(await desk.clickButton('See results'))) {
      await sleep(800)
      if (!(await desk.clickButton('Continue')) && !(await desk.clickButton('See results'))) findings.add({ kind: 'dead-end', where, text: 'No way on from the answer.' })
    }
    await sleep(500)
  }
  checkLog(where)
}

async function main(): Promise<void> {
  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(FRAMES, { recursive: true })
  const school = practiceSchool(platform)
  if (!(await schoolIsUp(school))) throw new Error(`The practice ${platform} is not answering. Start it first (colima start; docs/live-testing.md).`)
  app = await launchApp({ profile: PROFILE, port: PORT, school })
  desk = new Desk(PORT)
  try {
    await sleep(2000)
    say('Day 1: first run')
    await frame('first run')
    let text = await desk.text()
    if (!/Step 2 of 4/.test(text)) findings.add({ kind: 'dead-end', where: 'first run', text: 'A fresh profile on a preset school did not open at the sign-in step.' })
    await signInPracticeStudent(desk, school)
    await waitFor('sign in', async () => /Step 3 of 4/.test(await desk.text()), 60_000)
    await frame('connect the AI')
    await desk.setInput('Your free key', savedFreeKey())
    await desk.clickButton('Test the key')
    await waitFor('test the key', async () => /Step 4 of 4/.test(await desk.text()), 90_000)
    await freeTierNote('test the key')
    await frame('find classes')
    await desk.clickButton('Find my classes')
    await waitFor('find classes', async () => (await desk.ui<number>(`document.querySelectorAll('.class-pick-row').length`)) > 0, 120_000)
    await frame('class picker')
    await desk.clickButton('Use th', false)
    await waitFor('read what is due', async () => !/Set up AutoFill Desk/.test(await desk.text()) && (await idle()), 15 * 60_000)
    await frame('checklist')
    const items = ((await desk.state()).mission?.items ?? []).filter((i) => i.bucket === 'task')
    say(`Checklist: ${items.length} tasks`)
    if (items.length === 0) findings.add({ kind: 'dead-end', where: 'first run', text: 'The first run ended with no tasks.' })

    const plan: Array<[string, string]> =
      platform === 'canvas'
        ? [
            ['Week 1 Discussion: Scarcity', 'discussion post'],
            ['Quiz 1: Scarcity', 'quiz'],
            ['Problem Set 2', 'problem set'],
            ['Paper 1: A Field Observation', 'paper'],
            ['Week 1 Discussion: The sociological', 'discussion post']
          ]
        : []
    for (const [title, kind] of plan) await doTask(title, kind)

    await readResults()
    if (platform === 'canvas') {
      // A hand-in stays on the practice school, so each run takes the first text-entry assignment still open
      const open = ['Reading Questions Set 1', 'Reading Questions Set 2', 'Problem Set 3', 'Problem Set 4'].find((t) => items.some((i) => i.title.startsWith(t)))
      if (open) await submitForMe(open)
      else findings.add({ kind: 'dead-end', where: 'first run', text: 'No text-entry assignment left open on the practice school to hand in; reset the practice school.' })
    }
    for (const course of (await desk.state()).courseMap.map((c) => c.name).filter((n) => /ECON|SOC/i.test(n))) await studyOne(course)
    app.log.length > 0 && checkLog('day 1')

    for (let day = 2; day <= WEEK_DAYS; day++) {
      say(`Day ${day}`)
      await desk.post('/rehearsal/clock', { days: 1 })
      await desk.openTab('Homework')
      await desk.clickButton('Check for new work')
      await sleep(1500)
      await waitFor(`day ${day} check`, idle, 10 * 60_000)
      await frame(`day ${day}`)
      await freeTierNote(`day ${day}`)
      await studyOne(day % 2 ? 'SOC' : 'ECON')
    }
  } catch (e) {
    findings.add({ kind: 'error', where: 'rehearsal', text: e instanceof Error ? e.message : String(e) })
  } finally {
    checkLog('end')
    writeFileSync(join(OUT, 'findings.md'), `# Rehearsal findings (${platform})\n\n${findings.toMarkdown()}\n## Timeline\n\n${timeline.map((l) => `- ${l}`).join('\n')}\n`)
    writeFileSync(join(OUT, 'app.log'), app.log.join('\n') + '\n')
    writeFileSync(join(OUT, 'findings.json'), JSON.stringify(findings.all, null, 1))
    const video = spawnSync('swift', [join(repoRoot, 'apps/desktop/scripts/rehearsal/frames-to-mp4.swift'), FRAMES, join(OUT, `rehearsal-${platform}.mp4`), '0.5'], { encoding: 'utf8' })
    console.log(video.stdout || video.stderr)
    if (process.env.REHEARSAL_KEEP !== '1') await app.stop()
    console.log(`\n${findings.failures.length} failing finding(s); ${findings.all.length} logged. ${join(OUT, 'findings.md')}`)
    process.exitCode = findings.failures.length === 0 ? 0 : 1
  }
}

void existsSync
main().catch((e) => {
  console.error(e)
  process.exit(1)
})
