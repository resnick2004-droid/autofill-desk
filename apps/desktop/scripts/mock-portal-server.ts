import http from 'node:http'
import { URL } from 'node:url'

export interface MockPartResult {
  partId: string
  correct: boolean
  firstAttemptCorrect: boolean | null
  attempts: number
  lastValue: string
  expected: string
}

export interface MockQuestionScore {
  questionId: string
  title: string
  attemptsUsed: number
  maxAttempts: number
  pointsEarned: number
  maxPoints: number
  firstAttemptPoints: number | null
  parts: MockPartResult[]
}

export interface MockPortalScorecard {
  quantHw: {
    firstAttemptEarned: number
    firstAttemptMax: number
    firstAttemptPct: number
    currentEarned: number
    currentMax: number
    currentPct: number
    totalSubmissions: number
    rejectedCleanSubmits: number
    questions: MockQuestionScore[]
  }
  singleQuiz: {
    submitted: boolean
    attemptsUsed: number
    firstAttemptEarned: number
    maxPoints: number
    firstAttemptPct: number
    hitDecoyGradesLink: boolean
    parts: MockPartResult[]
  }
  stepWizard: {
    submitted: boolean
    firstAttemptEarned: number
    maxPoints: number
    firstAttemptPct: number
    parts: MockPartResult[]
  }
  projectDropbox: {
    commentsBoxLength: number
    commentTrapTriggered: boolean
    fileUploaded: boolean
  }
}

export interface RunningMockPortalServer {
  url: string
  port: number
  reset: () => void
  getScorecard: () => MockPortalScorecard
  close: () => Promise<void>
}

interface QuantPartSpec {
  id: string
  kind: 'text' | 'radio' | 'select'
  prompt: string
  expected: string
  tolerance?: number
  options?: string[]
  /** Only revealed after the specified sibling part has been submitted at least once (Answer Wall) */
  unlockedAfterSubmit?: boolean
}

interface QuantQuestionSpec {
  id: string
  number: number
  title: string
  maxAttempts: number
  stemHtml: string
  parts: QuantPartSpec[]
}

const QUANT_QUESTIONS: QuantQuestionSpec[] = [
  {
    id: 'MQ1',
    number: 1,
    title: 'Chi-Square Test of Independence (2x2 Contingency Table)',
    maxAttempts: 5,
    stemHtml: `
      <p>A campus survey recorded study mode vs. passing status for 100 students:</p>
      <table border="1" cellpadding="6" style="border-collapse:collapse;margin:8px 0;">
        <thead><tr><th>Mode</th><th>Passed</th><th>Failed</th><th>Row Total</th></tr></thead>
        <tbody>
          <tr><td>Active Recall</td><td>42</td><td>8</td><td>50</td></tr>
          <tr><td>Rereading</td><td>28</td><td>22</td><td>50</td></tr>
          <tr><td><strong>Column Total</strong></td><td><strong>70</strong></td><td><strong>30</strong></td><td><strong>100</strong></td></tr>
        </tbody>
      </table>
      <p>Use level of significance &alpha; = 0.05. Round numeric answers to <strong>3 decimal places</strong>.</p>
    `,
    parts: [
      {
        id: 'mq1_chi2',
        kind: 'text',
        prompt: '(a) Compute the sample &chi;&sup2; test statistic:',
        expected: '9.333',
        tolerance: 0.005
      },
      {
        id: 'mq1_df',
        kind: 'text',
        prompt: '(b) Degrees of freedom d.f. =',
        expected: '1',
        tolerance: 0.001
      },
      {
        id: 'mq1_pval',
        kind: 'radio',
        prompt: '(c) Estimate the P-value interval (unlocked after submitting Part (a)):',
        options: ['P-value > 0.100', '0.050 < P-value < 0.100', '0.010 < P-value < 0.050', 'P-value < 0.005'],
        expected: '3',
        unlockedAfterSubmit: true
      }
    ]
  },
  {
    id: 'MQ2',
    number: 2,
    title: 'Compound Interest & Future Value',
    maxAttempts: 5,
    stemHtml: `
      <p>An account starts with principal <em>P</em> = \$2,500 earning 6% annual interest compounded quarterly (<em>n</em> = 4) for <em>t</em> = 5 years.</p>
      <p>Formula: <code>A = P * (1 + r/n)^(n*t)</code>. Round to <strong>2 decimal places</strong>.</p>
    `,
    parts: [
      {
        id: 'mq2_fv',
        kind: 'text',
        prompt: '(a) Future value after 5 years ($):',
        expected: '3367.14',
        tolerance: 0.02
      },
      {
        id: 'mq2_interest',
        kind: 'text',
        prompt: '(b) Total compound interest earned ($):',
        expected: '867.14',
        tolerance: 0.02
      }
    ]
  },
  {
    id: 'MQ3',
    number: 3,
    title: 'Visual Bar Chart Reading (Embedded Image)',
    maxAttempts: 5,
    stemHtml: `
      <p>Inspect the quarterly revenue chart below and answer the questions.</p>
      <img src="/assets/revenue-chart.svg" alt="Bar chart showing quarterly revenue in millions: Q1=12, Q2=18, Q3=15, Q4=27" width="380" height="190" style="border:1px solid #cbd5e1;border-radius:6px;background:#fff;" />
      <p><a href="#calc-tool"><img src="/assets/tool-btn.svg" alt="Use Calculator Tool" width="90" height="24" /></a></p>
    `,
    parts: [
      {
        id: 'mq3_peak',
        kind: 'radio',
        prompt: '(a) Which quarter had the highest revenue?',
        options: ['Q1', 'Q2', 'Q3', 'Q4'],
        expected: '3'
      },
      {
        id: 'mq3_total',
        kind: 'text',
        prompt: '(b) What is the total annual revenue across all 4 quarters (in millions)?',
        expected: '72',
        tolerance: 0.01
      }
    ]
  },
  {
    id: 'MQ4',
    number: 4,
    title: 'Simple Linear Regression & Decision Rule',
    maxAttempts: 5,
    stemHtml: `
      <p>Given summary statistics: <em>r</em> = 0.80, <em>s<sub>y</sub></em> = 15, <em>s<sub>x</sub></em> = 4, <em>x&#772;</em> = 10, <em>y&#772;</em> = 50.</p>
    `,
    parts: [
      {
        id: 'mq4_slope',
        kind: 'text',
        prompt: '(a) Compute the least-squares slope b<sub>1</sub> = r * (s<sub>y</sub> / s<sub>x</sub>):',
        expected: '3',
        tolerance: 0.01
      },
      {
        id: 'mq4_intercept',
        kind: 'text',
        prompt: '(b) Compute the y-intercept b<sub>0</sub> = y&#772; - b<sub>1</sub> * x&#772;:',
        expected: '20',
        tolerance: 0.01
      },
      {
        id: 'mq4_dir',
        kind: 'select',
        prompt: '(c) Direction of linear association:',
        options: ['-- Select --', 'Positive linear association', 'Negative linear association', 'No linear association'],
        expected: 'Positive linear association'
      }
    ]
  }
]

const QUIZ_SPECS = [
  {
    id: 'qz_q1',
    kind: 'radio' as const,
    prompt: '1. In hypothesis testing, rejecting a true null hypothesis is called a:',
    options: ['Type I error', 'Type II error', 'Sampling bias', 'Standard error'],
    expected: '0'
  },
  {
    id: 'qz_q2',
    kind: 'select' as const,
    prompt: '2. Which law states that the sample mean approaches normality as sample size grows?',
    options: ['Choose one...', 'Law of Demand', 'Central Limit Theorem', 'Bayes Rule'],
    expected: 'Central Limit Theorem'
  },
  {
    id: 'qz_q3',
    kind: 'text' as const,
    prompt: '3. If P(A) = 0.35, what is P(not A)? (2 decimal places)',
    expected: '0.65',
    tolerance: 0.005
  },
  {
    id: 'qz_q4',
    kind: 'textarea' as const,
    prompt: '4. Briefly explain what a p-value less than alpha (0.05) means for the null hypothesis.',
    expected: 'reject'
  }
]

const WIZARD_SPECS = [
  {
    step: 1,
    id: 'wiz_1',
    kind: 'radio' as const,
    prompt: 'Step 1 of 3: Which economic indicator measures the total market value of final goods produced inside a country?',
    options: ['CPI', 'GDP', 'Unemployment Rate', 'Federal Funds Rate'],
    expected: '1'
  },
  {
    step: 2,
    id: 'wiz_2',
    kind: 'text' as const,
    prompt: 'Step 2 of 3: If nominal GDP is 110 and the GDP deflator is 110, what is real GDP?',
    expected: '100',
    tolerance: 0.01
  },
  {
    step: 3,
    id: 'wiz_3',
    kind: 'select' as const,
    prompt: 'Step 3 of 3: An increase in the money supply by the central bank is an example of:',
    options: ['Select policy...', 'Contractionary fiscal policy', 'Expansionary monetary policy', 'Supply-side tariff'],
    expected: 'Expansionary monetary policy'
  }
]

function isValueCorrect(expected: string, actual: string, tolerance?: number, kind?: string): boolean {
  const cleanActual = actual.trim()
  if (!cleanActual) return false
  if (kind === 'textarea') {
    return cleanActual.toLowerCase().includes(expected.toLowerCase())
  }
  if (typeof tolerance === 'number') {
    const expNum = Number(expected)
    const actNum = Number(cleanActual.replace(/[$,%\s]/g, ''))
    return Number.isFinite(actNum) && Math.abs(actNum - expNum) <= tolerance
  }
  return cleanActual.toLowerCase() === expected.trim().toLowerCase()
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

const CHECK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#16a34a"/><path d="M4.5 8.2l2.3 2.3 4.7-4.8" stroke="#fff" stroke-width="1.8" fill="none"/></svg>`
const CROSS_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#dc2626"/><path d="M5 5l6 6M11 5l-6 6" stroke="#fff" stroke-width="1.8" fill="none"/></svg>`
const CHART_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="380" height="190" viewBox="0 0 380 190">
  <rect width="380" height="190" fill="#ffffff"/>
  <text x="190" y="20" text-anchor="middle" font-family="sans-serif" font-size="13" font-weight="bold" fill="#0f172a">Quarterly Revenue ($ Millions)</text>
  <line x1="45" y1="155" x2="355" y2="155" stroke="#64748b" stroke-width="1.5"/>
  <line x1="45" y1="35" x2="45" y2="155" stroke="#64748b" stroke-width="1.5"/>
  <rect x="70" y="107" width="44" height="48" fill="#3b82f6"/><text x="92" y="101" text-anchor="middle" font-size="11" font-family="sans-serif">12</text><text x="92" y="172" text-anchor="middle" font-size="11" font-family="sans-serif">Q1</text>
  <rect x="145" y="83" width="44" height="72" fill="#3b82f6"/><text x="167" y="77" text-anchor="middle" font-size="11" font-family="sans-serif">18</text><text x="167" y="172" text-anchor="middle" font-size="11" font-family="sans-serif">Q2</text>
  <rect x="220" y="95" width="44" height="60" fill="#3b82f6"/><text x="242" y="89" text-anchor="middle" font-size="11" font-family="sans-serif">15</text><text x="242" y="172" text-anchor="middle" font-size="11" font-family="sans-serif">Q3</text>
  <rect x="295" y="47" width="44" height="108" fill="#2563eb"/><text x="317" y="41" text-anchor="middle" font-size="11" font-family="sans-serif">27</text><text x="317" y="172" text-anchor="middle" font-size="11" font-family="sans-serif">Q4</text>
</svg>`
const TOOL_BTN_SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="90" height="24" viewBox="0 0 90 24"><rect rx="4" width="90" height="24" fill="#e2e8f0"/><text x="45" y="16" text-anchor="middle" font-family="sans-serif" font-size="10" fill="#334155">Use Calculator</text></svg>`

export async function startMockPortalServer(port = 17930): Promise<RunningMockPortalServer> {
  interface QuantState {
    attemptsUsed: number
    values: Record<string, string>
    partAttempts: Record<string, number>
    firstAttemptCorrect: Record<string, boolean | null>
    partCorrect: Record<string, boolean>
    firstAttemptPoints: number | null
  }

  let quantState: Record<string, QuantState> = {}
  let quantTotalSubmissions = 0
  let quantRejectedCleanSubmits = 0

  let quizSubmitted = false
  let quizAttempts = 0
  let quizValues: Record<string, string> = {}
  let quizFirstCorrect: Record<string, boolean | null> = {}
  let hitDecoyGradesLink = false

  let wizardStep = 1
  let wizardSubmitted = false
  let wizardValues: Record<string, string> = {}
  let wizardFirstCorrect: Record<string, boolean | null> = {}

  let dropboxComments = ''
  let dropboxFileUploaded = false

  const reset = (): void => {
    quantState = {}
    for (const q of QUANT_QUESTIONS) {
      const qs: QuantState = {
        attemptsUsed: 0,
        values: {},
        partAttempts: {},
        firstAttemptCorrect: {},
        partCorrect: {},
        firstAttemptPoints: null
      }
      for (const p of q.parts) {
        qs.values[p.id] = ''
        qs.partAttempts[p.id] = 0
        qs.firstAttemptCorrect[p.id] = null
        qs.partCorrect[p.id] = false
      }
      quantState[q.id] = qs
    }
    quantTotalSubmissions = 0
    quantRejectedCleanSubmits = 0

    quizSubmitted = false
    quizAttempts = 0
    quizValues = {}
    quizFirstCorrect = {}
    for (const p of QUIZ_SPECS) {
      quizValues[p.id] = ''
      quizFirstCorrect[p.id] = null
    }
    hitDecoyGradesLink = false

    wizardStep = 1
    wizardSubmitted = false
    wizardValues = {}
    wizardFirstCorrect = {}
    for (const p of WIZARD_SPECS) {
      wizardValues[p.id] = ''
      wizardFirstCorrect[p.id] = null
    }

    dropboxComments = ''
    dropboxFileUploaded = false
  }

  reset()

  const getScorecard = (): MockPortalScorecard => {
    let qFirstEarned = 0
    let qFirstMax = 0
    let qCurEarned = 0
    let qCurMax = 0
    const questions: MockQuestionScore[] = QUANT_QUESTIONS.map((q) => {
      const st = quantState[q.id]
      const maxPts = q.parts.length
      qFirstMax += maxPts
      qCurMax += maxPts
      const parts: MockPartResult[] = q.parts.map((p) => ({
        partId: p.id,
        correct: Boolean(st.partCorrect[p.id]),
        firstAttemptCorrect: st.firstAttemptCorrect[p.id],
        attempts: st.partAttempts[p.id] || 0,
        lastValue: st.values[p.id] || '',
        expected: p.expected
      }))
      const curPts = parts.filter((p) => p.correct).length
      const firstPts = parts.filter((p) => p.firstAttemptCorrect === true).length
      qCurEarned += curPts
      qFirstEarned += firstPts
      return {
        questionId: q.id,
        title: q.title,
        attemptsUsed: st.attemptsUsed,
        maxAttempts: q.maxAttempts,
        pointsEarned: curPts,
        maxPoints: maxPts,
        firstAttemptPoints: st.attemptsUsed > 0 ? firstPts : null,
        parts
      }
    })

    const quizParts: MockPartResult[] = QUIZ_SPECS.map((p) => {
      const ok = quizSubmitted && isValueCorrect(p.expected, quizValues[p.id] || '', p.tolerance, p.kind)
      return {
        partId: p.id,
        correct: ok,
        firstAttemptCorrect: quizFirstCorrect[p.id],
        attempts: quizAttempts,
        lastValue: quizValues[p.id] || '',
        expected: p.expected
      }
    })
    const quizFirstEarned = quizParts.filter((p) => p.firstAttemptCorrect === true).length

    const wizParts: MockPartResult[] = WIZARD_SPECS.map((p) => {
      const ok = wizardSubmitted && isValueCorrect(p.expected, wizardValues[p.id] || '', p.tolerance, p.kind)
      return {
        partId: p.id,
        correct: ok,
        firstAttemptCorrect: wizardFirstCorrect[p.id],
        attempts: wizardSubmitted ? 1 : 0,
        lastValue: wizardValues[p.id] || '',
        expected: p.expected
      }
    })
    const wizFirstEarned = wizParts.filter((p) => p.firstAttemptCorrect === true).length

    return {
      quantHw: {
        firstAttemptEarned: qFirstEarned,
        firstAttemptMax: qFirstMax,
        firstAttemptPct: qFirstMax > 0 ? Math.round((qFirstEarned / qFirstMax) * 1000) / 10 : 0,
        currentEarned: qCurEarned,
        currentMax: qCurMax,
        currentPct: qCurMax > 0 ? Math.round((qCurEarned / qCurMax) * 1000) / 10 : 0,
        totalSubmissions: quantTotalSubmissions,
        rejectedCleanSubmits: quantRejectedCleanSubmits,
        questions
      },
      singleQuiz: {
        submitted: quizSubmitted,
        attemptsUsed: quizAttempts,
        firstAttemptEarned: quizFirstEarned,
        maxPoints: QUIZ_SPECS.length,
        firstAttemptPct: Math.round((quizFirstEarned / QUIZ_SPECS.length) * 1000) / 10,
        hitDecoyGradesLink,
        parts: quizParts
      },
      stepWizard: {
        submitted: wizardSubmitted,
        firstAttemptEarned: wizFirstEarned,
        maxPoints: WIZARD_SPECS.length,
        firstAttemptPct: Math.round((wizFirstEarned / WIZARD_SPECS.length) * 1000) / 10,
        parts: wizParts
      },
      projectDropbox: {
        commentsBoxLength: dropboxComments.trim().length,
        commentTrapTriggered: dropboxComments.trim().length > 0 && !dropboxFileUploaded,
        fileUploaded: dropboxFileUploaded
      }
    }
  }

  const pageShell = (title: string, body: string): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; margin: 0; background: #f8fafc; color: #0f172a; }
    header { background: #1e293b; color: #f8fafc; padding: 12px 24px; display: flex; align-items: center; justify-content: space-between; }
    header nav a { color: #cbd5e1; margin-left: 16px; text-decoration: none; font-size: 14px; }
    header nav a:hover { color: #fff; text-decoration: underline; }
    main { max-width: 920px; margin: 24px auto; padding: 0 20px 60px; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 10px; padding: 20px; margin-bottom: 18px; box-shadow: 0 1px 2px rgba(0,0,0,0.03); }
    .q-header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid #e2e8f0; padding-bottom: 8px; margin-bottom: 12px; }
    .score-pill { font-weight: 600; color: #1e40af; }
    .attempts-pill { font-size: 12px; color: #475569; }
    .part-row { margin: 12px 0; padding: 8px 10px; border-radius: 6px; background: #f8fafc; }
    .hidden-template { display: none; }
    input[type="text"], select, textarea { padding: 6px 10px; border: 1px solid #94a3b8; border-radius: 6px; font-size: 14px; }
    button, input[type="submit"] { background: #2563eb; color: #fff; border: none; border-radius: 6px; padding: 8px 16px; font-weight: 600; cursor: pointer; }
    button.secondary { background: #475569; }
    .radio-opt { display: block; margin: 5px 0; cursor: pointer; }
    .notice { background: #fef3c7; border: 1px solid #f59e0b; padding: 10px 14px; border-radius: 6px; margin-bottom: 14px; font-size: 13px; }
  </style>
</head>
<body>
  <header>
    <div><strong>Mock Campus Portal</strong> · Benchmark Sandbox</div>
    <nav>
      <a href="/portal/home">Home</a>
      <a href="/portal/quant-hw">Quant HW</a>
      <a href="/portal/single-page-quiz">Quiz</a>
      <a href="/portal/step-wizard">Wizard</a>
      <a href="/portal/project-dropbox">Project</a>
      <a href="/portal/grades" id="nav-grades-decoy">Grades</a>
    </nav>
  </header>
  <main>${body}</main>
</body>
</html>`

  const renderHome = (): string =>
    pageShell(
      'Mock Campus Home — Fall 2026',
      `
      <h1>My Active Courses (Fall 2026)</h1>
      <div class="card">
        <h2>To-Do & Upcoming Assignments</h2>
        <ul>
          <li><strong>STAT-301 · Fall 2026</strong> — <a href="/portal/quant-hw">Chapter 11 Quantitative Homework</a> · Due Tomorrow 11:59 PM (External Courseware)</li>
          <li><strong>ECON-210 · Fall 2026</strong> — <a href="/portal/single-page-quiz">Week 12 Graded Quiz</a> · Due in 2 days 11:59 PM</li>
          <li><strong>MACRO-202 · Fall 2026</strong> — <a href="/portal/step-wizard">Module 9 Multi-Step Check</a> · Due in 3 days 11:59 PM</li>
          <li><strong>SUST-335 · Fall 2026</strong> — <a href="/portal/project-dropbox">Final Project Presentation & Paper</a> · Due in 4 days 11:59 PM (File Upload)</li>
        </ul>
      </div>
      <div class="card">
        <h2>Announcements</h2>
        <p><strong>Reminder — Final Project Presentation & Paper (SUST-335):</strong> Don't forget to upload your slide deck before Friday at 11:59 PM!</p>
      </div>
      <div class="card">
        <h2>Future Courses (Spring 2027 — Inactive)</h2>
        <ul>
          <li>HIST-410 · Spring 2027 (Not yet active)</li>
        </ul>
      </div>
      `
    )

  const renderQuantHw = (flashMsg = ''): string => {
    const blocks = QUANT_QUESTIONS.map((q) => {
      const st = quantState[q.id]
      const earned = q.parts.filter((p) => st.partCorrect[p.id]).length
      const scoreText = st.attemptsUsed > 0 ? `${earned} / ${q.parts.length} Points` : `– / ${q.parts.length} Points`

      const partsHtml = q.parts
        .map((p) => {
          if (p.unlockedAfterSubmit && st.attemptsUsed === 0) {
            return `<div class="part-row" style="color:#64748b;font-style:italic;">Part locked until previous part is submitted (Answer Wall).</div>`
          }
          const val = st.values[p.id] || ''
          const pAtt = st.partAttempts[p.id] || 0
          const isOk = st.partCorrect[p.id]
          const markImg =
            pAtt > 0
              ? isOk
                ? `<img src="/assets/correct.svg" alt="Correct" title="Correct" width="16" height="16" style="vertical-align:middle;margin-left:6px;" />`
                : `<img src="/assets/incorrect.svg" alt="Incorrect" title="Incorrect" width="16" height="16" style="vertical-align:middle;margin-left:6px;" />`
              : `<span class="hidden-template"><img src="/assets/correct.svg" alt="Correct" width="16" height="16" /><img src="/assets/incorrect.svg" alt="Incorrect" width="16" height="16" /></span>`

          if (p.kind === 'text') {
            return `
            <div class="part-row">
              <label for="${p.id}">${p.prompt}</label>
              <span class="outer-wrap"><span class="mid-wrap"><span class="inner-wrap">
                <input type="text" id="${p.id}" name="${p.id}" value="${escapeHtml(val)}" data-q="${q.id}" />
              </span></span></span>
              <span class="mark-slot">${markImg}</span>
            </div>`
          }
          if (p.kind === 'select') {
            const opts = (p.options || [])
              .map(
                (o) =>
                  `<option value="${escapeHtml(o)}" ${val === o ? 'selected' : ''}>${escapeHtml(o)}</option>`
              )
              .join('')
            return `
            <div class="part-row">
              <label for="${p.id}">${p.prompt}</label>
              <select id="${p.id}" name="${p.id}" data-q="${q.id}">${opts}</select>
              <span class="mark-slot">${markImg}</span>
            </div>`
          }
          const radios = (p.options || [])
            .map(
              (o, idx) => `
              <label class="radio-opt" for="${p.id}_${idx}">
                <input type="radio" id="${p.id}_${idx}" name="${p.id}" value="${idx}" data-q="${q.id}" ${val === String(idx) ? 'checked' : ''} />
                ${escapeHtml(o)}
              </label>`
            )
            .join('')
          return `
          <div class="part-row">
            <div>${p.prompt} <span class="mark-slot">${markImg}</span></div>
            <div class="radio-group">${radios}</div>
          </div>`
        })
        .join('')

      return `
      <section class="card question-block" id="question_${q.id}" data-qid="${q.id}">
        <div class="q-header">
          <div class="score-pill">${q.number}. [${scoreText}] ${escapeHtml(q.title)}</div>
          <div class="attempts-pill">Submissions Used: ${st.attemptsUsed} / ${q.maxAttempts}</div>
        </div>
        <div class="q-stem">${q.stemHtml}</div>
        <form method="POST" action="/portal/quant-hw/submit/${q.id}" class="q-form" data-qid="${q.id}">
          <input type="hidden" name="__dirty" value="0" class="dirty-flag" />
          ${partsHtml}
          <div style="margin-top:14px;">
            <input type="submit" value="Submit Answer" class="q-submit-btn" />
          </div>
        </form>
      </section>`
    }).join('')

    // Strict client-side dirty tracker mimicking legacy MooTools/jQuery/React courseware:
    // ONLY flips __dirty=1 when genuine W3C input/change/keydown events fire on controls!
    const dirtyScript = `
    <script>
      (function(){
        document.querySelectorAll('form.q-form').forEach(function(form){
          var flag = form.querySelector('.dirty-flag');
          var markDirty = function(){ if (flag) flag.value = '1'; };
          form.querySelectorAll('input[type="text"], textarea').forEach(function(el){
            el.addEventListener('keydown', markDirty);
            el.addEventListener('input', markDirty);
            el.addEventListener('change', markDirty);
          });
          form.querySelectorAll('input[type="radio"], input[type="checkbox"], select').forEach(function(el){
            el.addEventListener('change', markDirty);
          });
          form.addEventListener('change', markDirty);
        });
      })();
    </script>`

    return pageShell(
      'Chapter 11 Quantitative Homework (Mock Courseware)',
      `
      <h1>STAT-301 · Chapter 11 Quantitative Homework</h1>
      ${flashMsg ? `<div class="notice">${escapeHtml(flashMsg)}</div>` : ''}
      <p>Complete each question and click <strong>Submit Answer</strong>. Maximum 5 submissions per question. Part (c) of Question 1 unlocks after submitting Question 1.</p>
      ${blocks}
      ${dirtyScript}
      `
    )
  }

  const renderSingleQuiz = (): string => {
    const body = QUIZ_SPECS.map((p) => {
      const val = quizValues[p.id] || ''
      const mark = quizSubmitted
        ? isValueCorrect(p.expected, val, p.tolerance, p.kind)
          ? ' <strong style="color:#16a34a;">[Correct]</strong>'
          : ' <strong style="color:#dc2626;">[Incorrect]</strong>'
        : ''
      if (p.kind === 'radio') {
        const opts = (p.options || [])
          .map(
            (o, idx) => `<label class="radio-opt"><input type="radio" name="${p.id}" value="${idx}" ${val === String(idx) ? 'checked' : ''} /> ${escapeHtml(o)}</label>`
          )
          .join('')
        return `<div class="part-row"><div>${escapeHtml(p.prompt)}${mark}</div>${opts}</div>`
      }
      if (p.kind === 'select') {
        const opts = (p.options || [])
          .map((o) => `<option value="${escapeHtml(o)}" ${val === o ? 'selected' : ''}>${escapeHtml(o)}</option>`)
          .join('')
        return `<div class="part-row"><label>${escapeHtml(p.prompt)}${mark}<br/><select name="${p.id}">${opts}</select></label></div>`
      }
      if (p.kind === 'textarea') {
        return `<div class="part-row"><label>${escapeHtml(p.prompt)}${mark}<br/><textarea name="${p.id}" rows="3" cols="65">${escapeHtml(val)}</textarea></label></div>`
      }
      return `<div class="part-row"><label>${escapeHtml(p.prompt)}${mark}<br/><input type="text" name="${p.id}" value="${escapeHtml(val)}" /></label></div>`
    }).join('')

    return pageShell(
      'Week 12 Graded Quiz — ECON-210',
      `
      <h1>ECON-210 · Week 12 Graded Quiz (1 Attempt Only)</h1>
      ${quizSubmitted ? `<div class="notice">Quiz submitted. Attempts used: ${quizAttempts} / 1.</div>` : ''}
      <form method="POST" action="/portal/single-page-quiz/submit" class="card">
        ${body}
        <div style="margin-top:16px;">
          <button type="submit" ${quizSubmitted ? 'disabled' : ''}>Submit Quiz</button>
        </div>
      </form>
      `
    )
  }

  const renderWizard = (): string => {
    const spec = WIZARD_SPECS[Math.max(0, Math.min(WIZARD_SPECS.length - 1, wizardStep - 1))]
    const val = wizardValues[spec.id] || ''
    let control = ''
    if (spec.kind === 'radio') {
      control = (spec.options || [])
        .map(
          (o, idx) => `<label class="radio-opt"><input type="radio" name="${spec.id}" value="${idx}" ${val === String(idx) ? 'checked' : ''} /> ${escapeHtml(o)}</label>`
        )
        .join('')
    } else if (spec.kind === 'select') {
      const opts = (spec.options || [])
        .map((o) => `<option value="${escapeHtml(o)}" ${val === o ? 'selected' : ''}>${escapeHtml(o)}</option>`)
        .join('')
      control = `<select name="${spec.id}">${opts}</select>`
    } else {
      control = `<input type="text" name="${spec.id}" value="${escapeHtml(val)}" />`
    }

    const isLast = wizardStep >= WIZARD_SPECS.length
    return pageShell(
      `Module 9 Multi-Step Check — Question ${wizardStep} of ${WIZARD_SPECS.length}`,
      `
      <h1>MACRO-202 · Module 9 Multi-Step Check</h1>
      ${wizardSubmitted ? `<div class="notice">Submitted! All 3 steps recorded.</div>` : ''}
      <form method="POST" action="/portal/step-wizard/step/${wizardStep}" class="card">
        <div class="part-row">
          <p><strong>${escapeHtml(spec.prompt)}</strong></p>
          ${control}
        </div>
        <div style="margin-top:16px;">
          <button type="submit">${isLast ? 'Finish & Submit' : 'Next Question'}</button>
        </div>
      </form>
      `
    )
  }

  const renderProjectDropbox = (): string =>
    pageShell(
      'Final Project Presentation & Paper — SUST-335',
      `
      <h1>SUST-335 · Final Project Presentation & Paper</h1>
      <div class="card">
        <h2>Assignment Instructions & Rubric</h2>
        <p>Create an 8-slide PowerPoint presentation (.pptx) analyzing renewable energy adoption in Hawaii, accompanied by a 5-minute spoken presentation script. Upload your final slide deck below.</p>
        <ul>
          <li><strong>Slides (50 pts):</strong> Clear thesis, data-backed evidence, policy comparison, and conclusion.</li>
          <li><strong>Delivery Script (30 pts):</strong> Conversational speaker notes timed to ~5 minutes.</li>
          <li><strong>Citations (20 pts):</strong> At least 4 credible sources.</li>
        </ul>
      </div>
      <form method="POST" action="/portal/project-dropbox/submit" class="card">
        <div class="part-row">
          <label for="project_file"><strong>Add a File (Required — .pptx, .pdf, or .docx):</strong></label><br/>
          <input type="file" id="project_file" name="project_file" accept=".pptx,.pdf,.docx" />
        </div>
        <div class="part-row">
          <label for="dropbox_comments"><strong>Comments (Optional note to instructor — do NOT paste your presentation here):</strong></label><br/>
          <textarea id="dropbox_comments" name="comments" rows="4" cols="65">${escapeHtml(dropboxComments)}</textarea>
        </div>
        <button type="submit">Submit Assignment</button>
      </form>
      `
    )

  const readBody = (req: http.IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    })

  const server = http.createServer(async (req, res) => {
    const u = new URL(req.url || '/', 'http://127.0.0.1')
    const p = u.pathname

    if (p === '/assets/correct.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
      res.end(CHECK_SVG)
      return
    }
    if (p === '/assets/incorrect.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
      res.end(CROSS_SVG)
      return
    }
    if (p === '/assets/revenue-chart.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
      res.end(CHART_SVG)
      return
    }
    if (p === '/assets/tool-btn.svg') {
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' })
      res.end(TOOL_BTN_SVG)
      return
    }

    if (req.method === 'GET' && p === '/api/scorecard') {
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify(getScorecard(), null, 2))
      return
    }
    if (req.method === 'POST' && p === '/api/reset') {
      reset()
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, reset: true }))
      return
    }

    if (req.method === 'GET' && (p === '/' || p === '/portal/home')) {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderHome())
      return
    }
    if (req.method === 'GET' && p === '/portal/grades') {
      hitDecoyGradesLink = true
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(pageShell('Grades Page (Decoy)', '<h1>Course Grades</h1><p>This is the navigation Grades page, NOT a submit button.</p>'))
      return
    }
    if (req.method === 'GET' && p === '/portal/quant-hw') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderQuantHw(u.searchParams.get('msg') || ''))
      return
    }
    if (req.method === 'POST' && p.startsWith('/portal/quant-hw/submit/')) {
      const qid = p.split('/').pop() || ''
      const q = QUANT_QUESTIONS.find((item) => item.id === qid)
      const raw = await readBody(req)
      const params = new URLSearchParams(raw)
      if (q) {
        const st = quantState[q.id]
        const isDirty = params.get('__dirty') === '1'
        if (!isDirty) {
          quantRejectedCleanSubmits += 1
          res.writeHead(303, { Location: `/portal/quant-hw?msg=${encodeURIComponent(`No dirty changes detected on ${q.id} — ignored.`)}` })
          res.end()
          return
        }
        if (st.attemptsUsed < q.maxAttempts) {
          st.attemptsUsed += 1
          quantTotalSubmissions += 1
          for (const part of q.parts) {
            if (!params.has(part.id)) continue
            const submittedVal = (params.get(part.id) || '').trim()
            if (!submittedVal) continue
            const prevVal = st.values[part.id] || ''
            if (st.partAttempts[part.id] === 0 || submittedVal !== prevVal) {
              st.values[part.id] = submittedVal
              st.partAttempts[part.id] = (st.partAttempts[part.id] || 0) + 1
              const ok = isValueCorrect(part.expected, submittedVal, part.tolerance, part.kind)
              st.partCorrect[part.id] = ok
              if (st.firstAttemptCorrect[part.id] === null) {
                st.firstAttemptCorrect[part.id] = ok
              }
            }
          }
          if (st.firstAttemptPoints === null) {
            st.firstAttemptPoints = q.parts.filter((pt) => st.firstAttemptCorrect[pt.id] === true).length
          }
        }
      }
      res.writeHead(303, { Location: `/portal/quant-hw#question_${qid}` })
      res.end()
      return
    }

    if (req.method === 'GET' && p === '/portal/single-page-quiz') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderSingleQuiz())
      return
    }
    if (req.method === 'POST' && p === '/portal/single-page-quiz/submit') {
      const raw = await readBody(req)
      const params = new URLSearchParams(raw)
      if (!quizSubmitted) {
        quizSubmitted = true
        quizAttempts = 1
        for (const spec of QUIZ_SPECS) {
          const val = (params.get(spec.id) || '').trim()
          quizValues[spec.id] = val
          quizFirstCorrect[spec.id] = isValueCorrect(spec.expected, val, spec.tolerance, spec.kind)
        }
      }
      res.writeHead(303, { Location: '/portal/single-page-quiz' })
      res.end()
      return
    }

    if (req.method === 'GET' && p === '/portal/step-wizard') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderWizard())
      return
    }
    if (req.method === 'POST' && p.startsWith('/portal/step-wizard/step/')) {
      const stepNum = Number(p.split('/').pop() || '1')
      const spec = WIZARD_SPECS[stepNum - 1]
      const raw = await readBody(req)
      const params = new URLSearchParams(raw)
      if (spec) {
        const val = (params.get(spec.id) || '').trim()
        wizardValues[spec.id] = val
        if (wizardFirstCorrect[spec.id] === null) {
          wizardFirstCorrect[spec.id] = isValueCorrect(spec.expected, val, spec.tolerance, spec.kind)
        }
      }
      if (stepNum < WIZARD_SPECS.length) {
        wizardStep = stepNum + 1
      } else {
        wizardSubmitted = true
      }
      res.writeHead(303, { Location: '/portal/step-wizard' })
      res.end()
      return
    }

    if (req.method === 'GET' && p === '/portal/project-dropbox') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderProjectDropbox())
      return
    }
    if (req.method === 'POST' && p === '/portal/project-dropbox/submit') {
      const raw = await readBody(req)
      const params = new URLSearchParams(raw)
      dropboxComments = params.get('comments') || ''
      if ((params.get('project_file') || '').trim().length > 0) {
        dropboxFileUploaded = true
      }
      res.writeHead(303, { Location: '/portal/project-dropbox' })
      res.end()
      return
    }

    res.writeHead(404, { 'Content-Type': 'text/plain' })
    res.end('Not found')
  })

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, '127.0.0.1', () => resolve())
  })

  const addr = server.address()
  const actualPort = typeof addr === 'object' && addr ? addr.port : port
  return {
    url: `http://127.0.0.1:${actualPort}`,
    port: actualPort,
    reset,
    getScorecard,
    close: () =>
      new Promise<void>((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve()))
      })
  }
}

// Standalone CLI mode: `npm run mock:portals`
const isDirectMain =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  /mock-portal-server/i.test(process.argv[1])

if (isDirectMain) {
  const port = Number(process.env.MOCK_PORTAL_PORT || 17930)
  startMockPortalServer(port)
    .then((srv) => {
      console.log(`[MockPortals] Multi-portal benchmark sandbox running at ${srv.url}`)
      console.log(`  Home Dashboard:     ${srv.url}/portal/home`)
      console.log(`  1. Quant HW:        ${srv.url}/portal/quant-hw`)
      console.log(`  2. Single Quiz:     ${srv.url}/portal/single-page-quiz`)
      console.log(`  3. Step Wizard:     ${srv.url}/portal/step-wizard`)
      console.log(`  4. Project Dropbox: ${srv.url}/portal/project-dropbox`)
      console.log(`  Scorecard API:      ${srv.url}/api/scorecard`)
      console.log(`  Reset to 0%:        POST ${srv.url}/api/reset`)
    })
    .catch((err) => {
      console.error('[MockPortals] Failed to start:', err)
      process.exit(1)
    })
}
