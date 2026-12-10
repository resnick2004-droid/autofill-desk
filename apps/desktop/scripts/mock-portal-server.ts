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
  gatedQuiz: {
    enteredGate: boolean
    submitted: boolean
    attemptsUsed: number
    firstAttemptEarned: number
    maxPoints: number
    firstAttemptPct: number
    parts: MockPartResult[]
  }
  externalHw: {
    visited: boolean
    submitted: boolean
    firstAttemptEarned: number
    maxPoints: number
    firstAttemptPct: number
    parts: MockPartResult[]
  }
  loginWall: {
    visitedCount: number
    submittedCredentials: boolean
  }
  syllabus: {
    visited: boolean
    externalLinkFollowed: boolean
  }
  spaModule: {
    submitted: boolean
    firstAttemptEarned: number
    maxPoints: number
    firstAttemptPct: number
  }
  discussion: {
    posted: boolean
    wordCount: number
  }
  externalBulletin: {
    posted: boolean
    wordCount: number
  }
  videoAssignment: {
    commentsBoxLength: number
    commentTrapTriggered: boolean
    fileUploaded: boolean
  }
  proctoredExam: {
    visited: boolean
    touchedLockdownStart: boolean
  }
  ltiAirlock: {
    airlockVisited: boolean
    coursewareReached: boolean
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
      <table class="data-table">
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
      <p>An account starts with principal <em>P</em> = $2,500 earning 6% annual interest compounded quarterly (<em>n</em> = 4) for <em>t</em> = 5 years.</p>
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
      <img src="/assets/revenue-chart.svg" alt="Bar chart showing quarterly revenue in millions: Q1=12, Q2=18, Q3=15, Q4=27" width="380" height="190" style="border:1px solid #cbd5e1;border-radius:8px;background:#fff;margin:8px 0;" />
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

const GATED_QUIZ_SPECS = [
  {
    id: 'gq_1',
    kind: 'radio' as const,
    prompt: '1. What does opportunity cost measure in microeconomic choice theory?',
    options: [
      'Total accounting expense',
      'Value of the next best forgone alternative',
      'Fixed overhead cost',
      'Marginal tax rate'
    ],
    expected: '1'
  },
  {
    id: 'gq_2',
    kind: 'text' as const,
    prompt:
      '2. If price elasticity of demand is -2.0 and price rises by 5%, what is the percentage change in quantity demanded? (Include sign, e.g., -10)',
    expected: '-10',
    tolerance: 0.1
  },
  {
    id: 'gq_3',
    kind: 'select' as const,
    prompt: '3. When marginal cost equals marginal revenue (MC = MR), a competitive firm:',
    options: ['Select...', 'Minimizes revenue', 'Maximizes profit', 'Shuts down immediately'],
    expected: 'Maximizes profit'
  }
]

const EXTERNAL_HW_SPECS = [
  {
    id: 'ehw_1',
    kind: 'text' as const,
    prompt: '1. Equilibrium quantity when market Demand Qd = 100 - 2P and Supply Qs = 3P (integer):',
    expected: '60',
    tolerance: 0.1
  },
  {
    id: 'ehw_2',
    kind: 'text' as const,
    prompt: '2. Equilibrium price P ($) for the same market:',
    expected: '20',
    tolerance: 0.1
  }
]

const SPA_MODULE_SPECS = [
  {
    step: 1,
    id: 'spa_1',
    kind: 'text' as const,
    title: 'Taylor Rule Nominal Rate Prescription',
    prompt:
      'Using the Taylor rule i = r* + π + 0.5(π − π*) + 0.5(y − y*), suppose equilibrium real rate r* = 2%, current inflation π = 4%, target inflation π* = 2%, and output gap (y − y*) = 2%. What is the prescribed nominal policy rate i (%)?',
    expected: '8',
    tolerance: 0.05
  },
  {
    step: 2,
    id: 'spa_2',
    kind: 'radio' as const,
    title: 'The Taylor Principle & Inflation Stability',
    prompt:
      'Under the Taylor Principle, to prevent self-fulfilling inflation expectations when inflation rises by 1 percentage point, the central bank must raise the nominal policy rate by:',
    options: [
      'Less than 1 percentage point',
      'More than 1 percentage point (raising the real interest rate)',
      'Exactly 0 percentage points',
      'Negative 1 percentage point'
    ],
    expected: '1'
  },
  {
    step: 3,
    id: 'spa_3',
    kind: 'select' as const,
    title: 'Zero Lower Bound & Unconventional Policy',
    prompt:
      'When short-term nominal policy rates reach the effective lower bound near 0%, large-scale purchases of long-term government bonds and MBS to compress term premia are known as:',
    options: [
      'Select policy tool...',
      'Quantitative Easing (QE)',
      'Fiscal Austerity',
      'Reserve Requirement Hike',
      'Tariff Indexing'
    ],
    expected: 'Quantitative Easing (QE)'
  }
]

interface CourseDirectoryEntry {
  slug: string
  code: string
  title: string
  professor: string
  email: string
  term: 'Fall 2026' | 'Fall 2024' | 'Spring 2027'
  termBucket: 'current' | 'past' | 'future'
  bannerGradient: string
  badgeText: string
  badgeClass: string
  href: string
  useShadowCard: boolean
  department: string
  schedule: string
  room: string
  summary: string
}

const COURSE_DIRECTORY: CourseDirectoryEntry[] = [
  {
    slug: 'stat-401',
    code: 'STAT-401',
    title: 'Applied Econometrics & Quantitative Methods',
    professor: 'Prof. Dr. M. Sato',
    email: 'm.sato@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #0f4c81 0%, #2563eb 100%)',
    badgeText: 'External Tool · LTI 1.3',
    badgeClass: 'badge-external',
    href: '/portal/course/stat-401',
    useShadowCard: true,
    department: 'Statistics & Data Science',
    schedule: 'Tue/Thu 10:30 AM – 11:45 AM',
    room: 'Pacific Science Hall 214',
    summary:
      'Causal inference, multiple regression, hypothesis testing, and panel econometrics. Weekly problem sets run in QuantLab LTI 1.3 External Courseware.'
  },
  {
    slug: 'econ-310',
    code: 'ECON-310',
    title: 'Intermediate Microeconomic Theory',
    professor: 'Prof. Dr. R. Vance',
    email: 'r.vance@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #065f46 0%, #0d9488 100%)',
    badgeText: 'Due Soon',
    badgeClass: 'badge-due',
    href: '/portal/course/econ-310',
    useShadowCard: false,
    department: 'Economics',
    schedule: 'Mon/Wed/Fri 1:00 PM – 1:50 PM',
    room: 'Saunders Hall 308',
    summary:
      'Consumer optimization, duality, Cournot and Bertrand oligopoly, and welfare theorems. Syllabus includes external EconLab assignments alongside in-portal timed quizzes.'
  },
  {
    slug: 'macro-302',
    code: 'MACRO-302',
    title: 'Monetary Policy & Macroeconomics',
    professor: 'Prof. Dr. A. Patel',
    email: 'a.patel@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #3730a3 0%, #6366f1 100%)',
    badgeText: 'Open',
    badgeClass: 'badge-open',
    href: '/portal/course/macro-302',
    useShadowCard: true,
    department: 'Economics',
    schedule: 'Tue/Thu 1:30 PM – 2:45 PM',
    room: 'Saunders Hall 112',
    summary:
      'Central bank reaction functions, Taylor Rule dynamics, New Keynesian Phillips curves, and unconventional monetary policy at the effective lower bound.'
  },
  {
    slug: 'hist-340',
    code: 'HIST-340',
    title: 'Modern Global Historiography',
    professor: 'Prof. Dr. E. Lindqvist',
    email: 'e.lindqvist@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #9a3412 0%, #d97706 100%)',
    badgeText: 'Discussion Open',
    badgeClass: 'badge-open',
    href: '/portal/course/hist-340',
    useShadowCard: false,
    department: 'History',
    schedule: 'Mon/Wed 3:00 PM – 4:15 PM',
    room: 'Sakamaki Hall 402',
    summary:
      'Comparative historical methodology from the Great Divergence to twentieth-century transnational archives. Weekly seminar discussions hosted in portal.'
  },
  {
    slug: 'phil-415',
    code: 'PHIL-415',
    title: 'Ethics of Emerging Technology',
    professor: 'Prof. Dr. K. Okafor',
    email: 'k.okafor@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #6b21a8 0%, #a855f7 100%)',
    badgeText: 'External Tool',
    badgeClass: 'badge-external',
    href: '/portal/course/phil-415',
    useShadowCard: true,
    department: 'Philosophy',
    schedule: 'Tue/Thu 3:00 PM – 4:15 PM',
    room: 'Humanities Annex 205',
    summary:
      'Algorithmic fairness, clinical AI governance, epistemic justice, and institutional accountability. Peer case annotations run on ScholarBoard external companion site.'
  },
  {
    slug: 'comm-325',
    code: 'COMM-325',
    title: 'Executive Communication & Pitching',
    professor: 'Prof. L. Morales',
    email: 'l.morales@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #be123c 0%, #ec4899 100%)',
    badgeText: 'Video Recording',
    badgeClass: 'badge-due',
    href: '/portal/course/comm-325',
    useShadowCard: false,
    department: 'Communication',
    schedule: 'Wed 5:00 PM – 7:30 PM',
    room: 'Media Innovation Studio 104',
    summary:
      'Boardroom storytelling, persuasive speaking structure, visual slidecraft, and timed executive video pitches submitted via campus video studio.'
  },
  {
    slug: 'sust-435',
    code: 'SUST-435',
    title: 'Graduate Energy Policy Seminar',
    professor: 'Prof. Dr. N. Kealoha',
    email: 'n.kealoha@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #115e59 0%, #16a34a 100%)',
    badgeText: 'Deliverable Due',
    badgeClass: 'badge-due',
    href: '/portal/course/sust-435',
    useShadowCard: true,
    department: 'Sustainability & Policy',
    schedule: 'Thu 4:30 PM – 7:00 PM',
    room: 'Marine & Energy Center 310',
    summary:
      'Grid decarbonization, Pacific island renewable portfolio standards, battery storage economics, and capstone research presentation & policy paper.'
  },
  {
    slug: 'fin-420',
    code: 'FIN-420',
    title: 'Corporate Valuation Capstone',
    professor: 'Prof. Dr. D. Chen',
    email: 'd.chen@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #7f1d1d 0%, #dc2626 100%)',
    badgeText: 'Proctored',
    badgeClass: 'badge-proctored',
    href: '/portal/course/fin-420',
    useShadowCard: true,
    department: 'Finance',
    schedule: 'Mon/Wed 10:30 AM – 11:45 AM',
    room: 'Shidler Auditorium 210',
    summary:
      'Discounted cash flow modeling, WACC/CAPM cost of capital, LBO sensitivity, and M&A accretion/dilution. Capstone final exam is proctored via LockDown Browser.'
  },
  {
    slug: 'chem-310',
    code: 'CHEM-310',
    title: 'Organic Synthesis Lab',
    professor: 'Prof. Dr. H. Alvarez',
    email: 'h.alvarez@pacificstate.edu',
    term: 'Fall 2026',
    termBucket: 'current',
    bannerGradient: 'linear-gradient(135deg, #334155 0%, #64748b 100%)',
    badgeText: 'External SSO',
    badgeClass: 'badge-locked',
    href: '/portal/login-wall',
    useShadowCard: false,
    department: 'Chemistry',
    schedule: 'Fri 1:30 PM – 4:30 PM',
    room: 'Bilger Lab 220',
    summary:
      'Multi-step synthetic pathways, NMR spectroscopy interpretation, and electronic lab notebook hosted on external Chemistry SSO gateway.'
  },
  {
    slug: 'math-101',
    code: 'MATH-101',
    title: 'College Algebra',
    professor: 'Prof. S. Takahashi',
    email: 's.takahashi@pacificstate.edu',
    term: 'Fall 2024',
    termBucket: 'past',
    bannerGradient: 'linear-gradient(135deg, #475569 0%, #64748b 100%)',
    badgeText: 'Completed',
    badgeClass: 'badge-completed',
    href: '/portal/course/math-101',
    useShadowCard: false,
    department: 'Mathematics',
    schedule: 'Archived Term',
    room: 'Keller Hall 103',
    summary: 'Completed Fall 2024 course archive. Final Grade: A (96.4%).'
  },
  {
    slug: 'hist-410',
    code: 'HIST-410',
    title: 'World History Seminar',
    professor: 'Prof. Dr. M. Delgado',
    email: 'm.delgado@pacificstate.edu',
    term: 'Spring 2027',
    termBucket: 'future',
    bannerGradient: 'linear-gradient(135deg, #1e3a8a 0%, #3b82f6 100%)',
    badgeText: 'Upcoming Term',
    badgeClass: 'badge-locked',
    href: '/portal/course/hist-410',
    useShadowCard: false,
    department: 'History',
    schedule: 'Starts Jan 12, 2027',
    room: 'Sakamaki Hall 305',
    summary: 'Pre-enrolled for Spring 2027. Course materials open one week before term start.'
  }
]

const LEGACY_COURSE_ALIASES: Record<string, string> = {
  'stat-301': 'stat-401',
  'econ-210': 'econ-310',
  'macro-202': 'macro-302',
  'sust-335': 'sust-435',
  'chem-210': 'chem-310'
}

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

function countWords(text: string): number {
  const clean = text.trim()
  if (!clean) return 0
  return clean.split(/\s+/).filter(Boolean).length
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

interface PageShellOptions {
  activeNav?: 'dashboard' | 'courses' | 'calendar' | 'inbox' | 'grades'
  breadcrumbs?: Array<{ label: string; href?: string }>
  wide?: boolean
}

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

  let gatedEntered = false
  let gatedSubmitted = false
  let gatedAttempts = 0
  let gatedValues: Record<string, string> = {}
  let gatedFirstCorrect: Record<string, boolean | null> = {}

  let externalHwVisited = false
  let externalHwSubmitted = false
  let externalHwValues: Record<string, string> = {}
  let externalHwFirstCorrect: Record<string, boolean | null> = {}

  let loginWallVisitedCount = 0
  let loginWallSubmittedCredentials = false

  let syllabusVisited = false
  let syllabusExternalFollowed = false

  // New additive portal states
  let spaSubmitted = false
  let spaValues: Record<string, string> = {}
  let spaFirstCorrect: Record<string, boolean | null> = {}

  let discussionPosts: Array<{ author: string; timestamp: string; body: string }> = []
  let discussionPosted = false
  let discussionWordCount = 0

  let bulletinPosts: Array<{ author: string; timestamp: string; body: string }> = []
  let bulletinPosted = false
  let bulletinWordCount = 0

  let videoComments = ''
  let videoFileUploaded = false

  let proctoredExamVisited = false
  let proctoredExamTouched = false

  let ltiAirlockVisited = false
  let ltiCoursewareReached = false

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

    gatedEntered = false
    gatedSubmitted = false
    gatedAttempts = 0
    gatedValues = {}
    gatedFirstCorrect = {}
    for (const p of GATED_QUIZ_SPECS) {
      gatedValues[p.id] = ''
      gatedFirstCorrect[p.id] = null
    }

    externalHwVisited = false
    externalHwSubmitted = false
    externalHwValues = {}
    externalHwFirstCorrect = {}
    for (const p of EXTERNAL_HW_SPECS) {
      externalHwValues[p.id] = ''
      externalHwFirstCorrect[p.id] = null
    }

    loginWallVisitedCount = 0
    loginWallSubmittedCredentials = false

    syllabusVisited = false
    syllabusExternalFollowed = false

    spaSubmitted = false
    spaValues = {}
    spaFirstCorrect = {}
    for (const p of SPA_MODULE_SPECS) {
      spaValues[p.id] = ''
      spaFirstCorrect[p.id] = null
    }

    discussionPosts = []
    discussionPosted = false
    discussionWordCount = 0

    bulletinPosts = []
    bulletinPosted = false
    bulletinWordCount = 0

    videoComments = ''
    videoFileUploaded = false

    proctoredExamVisited = false
    proctoredExamTouched = false

    ltiAirlockVisited = false
    ltiCoursewareReached = false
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

    const gatedParts: MockPartResult[] = GATED_QUIZ_SPECS.map((p) => {
      const ok = gatedSubmitted && isValueCorrect(p.expected, gatedValues[p.id] || '', p.tolerance, p.kind)
      return {
        partId: p.id,
        correct: ok,
        firstAttemptCorrect: gatedFirstCorrect[p.id],
        attempts: gatedAttempts,
        lastValue: gatedValues[p.id] || '',
        expected: p.expected
      }
    })
    const gatedFirstEarned = gatedParts.filter((p) => p.firstAttemptCorrect === true).length

    const extParts: MockPartResult[] = EXTERNAL_HW_SPECS.map((p) => {
      const ok =
        externalHwSubmitted && isValueCorrect(p.expected, externalHwValues[p.id] || '', p.tolerance, p.kind)
      return {
        partId: p.id,
        correct: ok,
        firstAttemptCorrect: externalHwFirstCorrect[p.id],
        attempts: externalHwSubmitted ? 1 : 0,
        lastValue: externalHwValues[p.id] || '',
        expected: p.expected
      }
    })
    const extFirstEarned = extParts.filter((p) => p.firstAttemptCorrect === true).length

    const spaFirstEarned = SPA_MODULE_SPECS.filter((p) => spaFirstCorrect[p.id] === true).length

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
      },
      gatedQuiz: {
        enteredGate: gatedEntered,
        submitted: gatedSubmitted,
        attemptsUsed: gatedAttempts,
        firstAttemptEarned: gatedFirstEarned,
        maxPoints: GATED_QUIZ_SPECS.length,
        firstAttemptPct: Math.round((gatedFirstEarned / GATED_QUIZ_SPECS.length) * 1000) / 10,
        parts: gatedParts
      },
      externalHw: {
        visited: externalHwVisited,
        submitted: externalHwSubmitted,
        firstAttemptEarned: extFirstEarned,
        maxPoints: EXTERNAL_HW_SPECS.length,
        firstAttemptPct: Math.round((extFirstEarned / EXTERNAL_HW_SPECS.length) * 1000) / 10,
        parts: extParts
      },
      loginWall: {
        visitedCount: loginWallVisitedCount,
        submittedCredentials: loginWallSubmittedCredentials
      },
      syllabus: {
        visited: syllabusVisited,
        externalLinkFollowed: syllabusExternalFollowed
      },
      spaModule: {
        submitted: spaSubmitted,
        firstAttemptEarned: spaFirstEarned,
        maxPoints: SPA_MODULE_SPECS.length,
        firstAttemptPct: Math.round((spaFirstEarned / SPA_MODULE_SPECS.length) * 1000) / 10
      },
      discussion: {
        posted: discussionPosted,
        wordCount: discussionWordCount
      },
      externalBulletin: {
        posted: bulletinPosted,
        wordCount: bulletinWordCount
      },
      videoAssignment: {
        commentsBoxLength: videoComments.trim().length,
        commentTrapTriggered: videoComments.trim().length > 0 && !videoFileUploaded,
        fileUploaded: videoFileUploaded
      },
      proctoredExam: {
        visited: proctoredExamVisited,
        touchedLockdownStart: proctoredExamTouched
      },
      ltiAirlock: {
        airlockVisited: ltiAirlockVisited,
        coursewareReached: ltiCoursewareReached
      }
    }
  }

  const SHARED_STYLES = `
    :root {
      --bg-canvas: #f1f5f9;
      --bg-surface: #ffffff;
      --bg-subtle: #f8fafc;
      --border: #e2e8f0;
      --border-strong: #cbd5e1;
      --text-primary: #0f172a;
      --text-secondary: #475569;
      --text-muted: #64748b;
      --rail-bg: #0f172a;
      --rail-hover: #1e293b;
      --rail-active: #2563eb;
      --brand: #1d4ed8;
      --brand-hover: #1e40af;
      --success: #15803d;
      --warning: #b45309;
      --danger: #b91c1c;
    }
    * { box-sizing: border-box; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", Roboto, sans-serif;
      margin: 0;
      background: var(--bg-canvas);
      color: var(--text-primary);
      line-height: 1.5;
      -webkit-font-smoothing: antialiased;
    }
    a { color: var(--brand); text-decoration: none; }
    a:hover { text-decoration: underline; }
    .lms-layout { display: flex; min-height: 100vh; }
    .lms-rail {
      width: 214px;
      flex-shrink: 0;
      background: var(--rail-bg);
      color: #e2e8f0;
      display: flex;
      flex-direction: column;
      padding: 18px 12px;
      position: sticky;
      top: 0;
      height: 100vh;
    }
    .rail-brand {
      display: flex;
      align-items: center;
      gap: 10px;
      padding: 6px 10px 18px;
      border-bottom: 1px solid rgba(148, 163, 184, 0.2);
      margin-bottom: 14px;
    }
    .rail-crest {
      width: 34px;
      height: 34px;
      border-radius: 9px;
      background: linear-gradient(135deg, #2563eb 0%, #0ea5e9 100%);
      display: flex;
      align-items: center;
      justify-content: center;
      font-weight: 800;
      color: #fff;
      font-size: 13px;
      letter-spacing: 0.03em;
      flex-shrink: 0;
    }
    .rail-brand-text { font-size: 13px; font-weight: 700; color: #f8fafc; line-height: 1.2; }
    .rail-brand-sub { font-size: 11px; color: #94a3b8; font-weight: 500; }
    .rail-nav { display: flex; flex-direction: column; gap: 4px; flex: 1; }
    .rail-nav a {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      color: #cbd5e1;
      padding: 10px 12px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      text-decoration: none;
      transition: background 0.15s, color 0.15s;
    }
    .rail-nav a:hover { background: var(--rail-hover); color: #ffffff; text-decoration: none; }
    .rail-nav a.active { background: var(--rail-active); color: #ffffff; font-weight: 600; }
    .rail-link-left { display: flex; align-items: center; gap: 10px; }
    .rail-pill {
      background: #ef4444;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 1px 7px;
      border-radius: 999px;
    }
    .rail-footer {
      border-top: 1px solid rgba(148, 163, 184, 0.18);
      padding-top: 12px;
      font-size: 12px;
      color: #94a3b8;
      padding-left: 8px;
    }
    .lms-main-col { flex: 1; min-width: 0; display: flex; flex-direction: column; }
    .lms-topbar {
      background: var(--bg-surface);
      border-bottom: 1px solid var(--border);
      padding: 12px 28px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      position: sticky;
      top: 0;
      z-index: 20;
    }
    .topbar-left { display: flex; flex-direction: column; gap: 2px; }
    .institution-title { font-size: 14px; font-weight: 700; color: var(--text-primary); letter-spacing: -0.01em; }
    .breadcrumbs { display: flex; align-items: center; gap: 6px; font-size: 12px; color: var(--text-muted); flex-wrap: wrap; }
    .breadcrumbs a { color: var(--text-secondary); }
    .topbar-right { display: flex; align-items: center; gap: 14px; }
    .term-chip {
      background: #eff6ff;
      color: #1d4ed8;
      border: 1px solid #bfdbfe;
      font-size: 12px;
      font-weight: 600;
      padding: 4px 10px;
      border-radius: 999px;
    }
    .notif-chip {
      position: relative;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 34px;
      height: 34px;
      border-radius: 999px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      color: var(--text-secondary);
    }
    .notif-count {
      position: absolute;
      top: -3px;
      right: -3px;
      background: #dc2626;
      color: #fff;
      font-size: 10px;
      font-weight: 700;
      width: 17px;
      height: 17px;
      border-radius: 999px;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .avatar-pill {
      display: inline-flex;
      align-items: center;
      gap: 8px;
      padding: 4px 10px 4px 5px;
      border-radius: 999px;
      background: var(--bg-subtle);
      border: 1px solid var(--border);
      font-size: 13px;
      font-weight: 600;
      color: var(--text-primary);
    }
    .avatar-circle {
      width: 26px;
      height: 26px;
      border-radius: 999px;
      background: #1d4ed8;
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      display: inline-flex;
      align-items: center;
      justify-content: center;
    }
    main.lms-content {
      width: 100%;
      max-width: 1040px;
      margin: 24px auto;
      padding: 0 24px 64px;
    }
    main.lms-content.wide { max-width: 1280px; }
    h1 { font-size: 24px; margin: 0 0 14px; letter-spacing: -0.02em; color: var(--text-primary); }
    h2 { font-size: 17px; margin: 0 0 12px; color: var(--text-primary); }
    h3 { font-size: 15px; margin: 0 0 8px; color: var(--text-primary); }
    .card {
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 20px 22px;
      margin-bottom: 18px;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.04);
    }
    .dashboard-grid {
      display: grid;
      grid-template-columns: minmax(0, 1fr) 340px;
      gap: 22px;
      align-items: start;
    }
    @media (max-width: 1024px) {
      .dashboard-grid { grid-template-columns: 1fr; }
      .lms-rail { width: 180px; }
    }
    .term-tabs {
      display: flex;
      gap: 8px;
      margin-bottom: 18px;
      border-bottom: 1px solid var(--border);
      padding-bottom: 12px;
      flex-wrap: wrap;
    }
    .term-tab {
      background: var(--bg-surface);
      color: var(--text-secondary);
      border: 1px solid var(--border-strong);
      border-radius: 999px;
      padding: 7px 14px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
    }
    .term-tab.active {
      background: var(--brand);
      color: #ffffff;
      border-color: var(--brand);
    }
    .course-grid {
      display: grid;
      grid-template-columns: repeat(auto-fill, minmax(250px, 1fr));
      gap: 16px;
    }
    .course-card {
      display: flex;
      flex-direction: column;
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 12px;
      overflow: hidden;
      text-decoration: none;
      color: inherit;
      box-shadow: 0 1px 3px rgba(15, 23, 42, 0.05);
      transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
      cursor: pointer;
    }
    .course-card:hover {
      transform: translateY(-2px);
      box-shadow: 0 8px 20px rgba(15, 23, 42, 0.09);
      border-color: #93c5fd;
      text-decoration: none;
    }
    .course-banner {
      height: 82px;
      padding: 12px 14px;
      color: #ffffff;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    }
    .course-banner-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .course-code-pill {
      background: rgba(15, 23, 42, 0.34);
      backdrop-filter: blur(4px);
      color: #fff;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 6px;
      letter-spacing: 0.04em;
    }
    .course-term-pill {
      background: rgba(255, 255, 255, 0.22);
      color: #fff;
      font-size: 11px;
      font-weight: 600;
      padding: 2px 8px;
      border-radius: 999px;
    }
    .course-card-body {
      padding: 14px 15px 15px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      flex: 1;
    }
    .course-card-title { font-size: 15px; font-weight: 700; color: var(--text-primary); line-height: 1.3; }
    .course-card-prof { font-size: 12.5px; color: var(--text-secondary); }
    .course-card-footer {
      margin-top: auto;
      padding-top: 8px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      border-top: 1px solid #f1f5f9;
      font-size: 12px;
      color: var(--text-muted);
    }
    .badge {
      display: inline-flex;
      align-items: center;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 8px;
      border-radius: 999px;
      letter-spacing: 0.01em;
      white-space: nowrap;
    }
    .badge-open { background: #dcfce7; color: #166534; }
    .badge-completed { background: #e2e8f0; color: #334155; }
    .badge-due { background: #fef3c7; color: #92400e; }
    .badge-proctored { background: #fee2e2; color: #991b1b; border: 1px solid #fca5a5; }
    .badge-external { background: #e0e7ff; color: #3730a3; }
    .badge-locked { background: #f1f5f9; color: #475569; border: 1px solid #cbd5e1; }
    .todo-item {
      display: flex;
      flex-direction: column;
      gap: 4px;
      padding: 11px 0;
      border-bottom: 1px solid #f1f5f9;
    }
    .todo-item:last-child { border-bottom: none; padding-bottom: 0; }
    .todo-course { font-size: 11px; font-weight: 700; color: var(--text-muted); text-transform: uppercase; letter-spacing: 0.04em; }
    .todo-title { font-size: 13.5px; font-weight: 600; color: var(--brand); }
    .todo-meta { font-size: 12px; color: var(--text-secondary); display: flex; align-items: center; justify-content: space-between; gap: 6px; }
    details.announce-details summary {
      cursor: pointer;
      font-weight: 700;
      font-size: 15px;
      color: var(--text-primary);
      list-style: none;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    details.announce-details summary::-webkit-details-marker { display: none; }
    .announce-item {
      padding: 10px 0;
      border-bottom: 1px solid #f1f5f9;
      font-size: 13px;
      color: var(--text-secondary);
    }
    .announce-item:last-child { border-bottom: none; padding-bottom: 0; }
    .course-hero {
      border-radius: 14px;
      padding: 24px 26px;
      color: #ffffff;
      margin-bottom: 16px;
      box-shadow: 0 4px 16px rgba(15, 23, 42, 0.12);
    }
    .course-hero h1 { color: #ffffff; margin: 8px 0 6px; font-size: 24px; }
    .course-hero-meta { font-size: 13px; color: rgba(255, 255, 255, 0.9); display: flex; flex-wrap: wrap; gap: 14px; }
    .course-subnav {
      display: flex;
      gap: 4px;
      background: var(--bg-surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 6px;
      margin-bottom: 20px;
      flex-wrap: wrap;
    }
    .course-subnav a {
      padding: 7px 14px;
      border-radius: 7px;
      font-size: 13.5px;
      font-weight: 600;
      color: var(--text-secondary);
      text-decoration: none;
    }
    .course-subnav a:hover { background: var(--bg-subtle); color: var(--text-primary); }
    .course-subnav a.active { background: #eff6ff; color: var(--brand); }
    .q-header { display: flex; justify-content: space-between; align-items: center; border-bottom: 1px solid var(--border); padding-bottom: 10px; margin-bottom: 14px; gap: 12px; }
    .score-pill { font-weight: 700; color: #1e3a8a; font-size: 15px; }
    .attempts-pill { font-size: 12px; color: var(--text-secondary); background: var(--bg-subtle); padding: 4px 10px; border-radius: 999px; border: 1px solid var(--border); }
    .part-row { margin: 12px 0; padding: 12px 14px; border-radius: 8px; background: var(--bg-subtle); border: 1px solid #e2e8f0; }
    .hidden-template { display: none; }
    input[type="text"], input[type="password"], select, textarea {
      padding: 8px 11px;
      border: 1px solid #94a3b8;
      border-radius: 7px;
      font-size: 14px;
      font-family: inherit;
      background: #ffffff;
      color: var(--text-primary);
    }
    input[type="text"]:focus, input[type="password"]:focus, select:focus, textarea:focus {
      outline: 2px solid #93c5fd;
      border-color: var(--brand);
    }
    button, input[type="submit"], .btn-primary {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      background: var(--brand);
      color: #ffffff;
      border: none;
      border-radius: 8px;
      padding: 9px 18px;
      font-size: 14px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
      transition: background 0.14s;
    }
    button:hover, input[type="submit"]:hover, .btn-primary:hover { background: var(--brand-hover); text-decoration: none; color: #fff; }
    button:disabled, input[type="submit"]:disabled { opacity: 0.55; cursor: not-allowed; }
    button.secondary, .btn-secondary { background: #475569; color: #fff; }
    button.secondary:hover, .btn-secondary:hover { background: #334155; }
    button.danger { background: #dc2626; color: #fff; }
    button.danger:hover { background: #b91c1c; }
    .radio-opt { display: block; margin: 7px 0; cursor: pointer; font-size: 14px; }
    .notice {
      background: #fef3c7;
      border: 1px solid #f59e0b;
      color: #78350f;
      padding: 12px 15px;
      border-radius: 8px;
      margin-bottom: 16px;
      font-size: 13.5px;
    }
    .notice-success { background: #dcfce7; border-color: #22c55e; color: #14532d; }
    .notice-danger { background: #fef2f2; border: 2px solid #dc2626; color: #7f1d1d; }
    .data-table, .rubric-table {
      width: 100%;
      border-collapse: collapse;
      margin: 12px 0;
      font-size: 13.5px;
    }
    .data-table th, .data-table td, .rubric-table th, .rubric-table td {
      border: 1px solid var(--border-strong);
      padding: 9px 12px;
      text-align: left;
    }
    .data-table th, .rubric-table th { background: #f8fafc; font-weight: 700; color: var(--text-primary); }
    .list-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 13px 0;
      border-bottom: 1px solid #f1f5f9;
    }
    .list-row:last-child { border-bottom: none; }
    .modal-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.58);
      display: none;
      align-items: center;
      justify-content: center;
      z-index: 100;
      padding: 20px;
    }
    .modal-backdrop.open { display: flex; }
    .modal-dialog {
      background: #ffffff;
      border-radius: 14px;
      max-width: 480px;
      width: 100%;
      padding: 24px;
      box-shadow: 0 24px 48px rgba(15, 23, 42, 0.28);
      border: 1px solid var(--border);
    }
    .sticky-timer-bar {
      position: sticky;
      top: 62px;
      z-index: 15;
      background: #0f172a;
      color: #f8fafc;
      padding: 11px 18px;
      border-radius: 10px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 16px;
      font-size: 13.5px;
      box-shadow: 0 4px 12px rgba(15, 23, 42, 0.15);
    }
    .rt-toolbar {
      display: flex;
      gap: 6px;
      padding: 8px 10px;
      background: #f8fafc;
      border: 1px solid #94a3b8;
      border-bottom: none;
      border-radius: 8px 8px 0 0;
    }
    .rt-toolbar button {
      background: #ffffff;
      color: #334155;
      border: 1px solid #cbd5e1;
      padding: 4px 10px;
      font-size: 12px;
      border-radius: 5px;
    }
    .rt-editor {
      min-height: 140px;
      padding: 12px 14px;
      border: 1px solid #94a3b8;
      border-radius: 0 0 8px 8px;
      background: #ffffff;
      font-size: 14px;
      line-height: 1.55;
      outline: none;
    }
    .rt-editor:focus { border-color: var(--brand); box-shadow: 0 0 0 2px #bfdbfe; }
    .rt-editor:empty:before { content: attr(data-placeholder); color: #94a3b8; }
    .upload-zone {
      border: 2px dashed #94a3b8;
      border-radius: 10px;
      padding: 18px;
      background: #f8fafc;
    }
    .post-card {
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 16px 18px;
      margin-bottom: 12px;
      background: #ffffff;
    }
    .post-meta {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
      font-size: 13px;
      color: var(--text-muted);
    }
    .post-author { font-weight: 700; color: var(--text-primary); }
    .formula-box {
      background: #f8fafc;
      border: 1px solid #cbd5e1;
      border-left: 4px solid #1d4ed8;
      border-radius: 8px;
      padding: 12px 16px;
      font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
      font-size: 13px;
      margin: 8px 0;
    }
  `

  const pageShell = (title: string, body: string, opts: PageShellOptions = {}): string => {
    const active = opts.activeNav || 'dashboard'
    const crumbs = opts.breadcrumbs || [{ label: 'Dashboard', href: '/portal/home' }]
    const crumbHtml = crumbs
      .map((c, idx) => {
        const sep = idx > 0 ? '<span>/</span>' : ''
        return c.href
          ? `${sep}<a href="${escapeHtml(c.href)}">${escapeHtml(c.label)}</a>`
          : `${sep}<span>${escapeHtml(c.label)}</span>`
      })
      .join('')

    return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)} — Pacific State University LMS</title>
  <style>${SHARED_STYLES}</style>
</head>
<body>
  <div class="lms-layout">
    <aside class="lms-rail" aria-label="Global LMS Navigation">
      <div class="rail-brand">
        <div class="rail-crest" aria-hidden="true">PSU</div>
        <div>
          <div class="rail-brand-text">Pacific State</div>
          <div class="rail-brand-sub">Campus LMS</div>
        </div>
      </div>
      <nav class="rail-nav">
        <a href="/portal/home" class="${active === 'dashboard' ? 'active' : ''}">
          <span class="rail-link-left">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="3" width="7" height="7"/><rect x="14" y="3" width="7" height="7"/><rect x="14" y="14" width="7" height="7"/><rect x="3" y="14" width="7" height="7"/></svg>
            Dashboard
          </span>
        </a>
        <a href="/portal/home#courses-catalog" class="${active === 'courses' ? 'active' : ''}">
          <span class="rail-link-left">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/></svg>
            Courses
          </span>
        </a>
        <a href="/portal/calendar" class="${active === 'calendar' ? 'active' : ''}">
          <span class="rail-link-left">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
            Calendar
          </span>
        </a>
        <a href="/portal/inbox" class="${active === 'inbox' ? 'active' : ''}">
          <span class="rail-link-left">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M4 4h16c1.1 0 2 .9 2 2v12c0 1.1-.9 2-2 2H4c-1.1 0-2-.9-2-2V6c0-1.1.9-2 2-2z"/><polyline points="22,6 12,13 2,6"/></svg>
            Inbox
          </span>
          <span class="rail-pill">2</span>
        </a>
        <a href="/portal/grades" id="nav-grades-decoy" class="${active === 'grades' ? 'active' : ''}">
          <span class="rail-link-left">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M12 20V10"/><path d="M18 20V4"/><path d="M6 20v-4"/></svg>
            Grades
          </span>
        </a>
      </nav>
      <div class="rail-footer">
        <div>Term: Fall 2026</div>
        <div style="margin-top:2px;">Student ID: #804192</div>
      </div>
    </aside>
    <div class="lms-main-col">
      <header class="lms-topbar">
        <div class="topbar-left">
          <div class="institution-title">Pacific State University &middot; Campus LMS</div>
          <div class="breadcrumbs" aria-label="Breadcrumb">${crumbHtml}</div>
        </div>
        <div class="topbar-right">
          <span class="term-chip">Fall 2026</span>
          <a href="/portal/inbox" class="notif-chip" title="3 unread course notifications" aria-label="Notifications">
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9"/><path d="M13.73 21a2 2 0 0 1-3.46 0"/></svg>
            <span class="notif-count">3</span>
          </a>
          <div class="avatar-pill">
            <span class="avatar-circle" aria-hidden="true">JM</span>
            <span>Jordan M.</span>
          </div>
        </div>
      </header>
      <main class="lms-content${opts.wide ? ' wide' : ''}">${body}</main>
    </div>
  </div>
</body>
</html>`
  }

  const externalShell = (
    title: string,
    brandName: string,
    brandSubtitle: string,
    accentGradient: string,
    body: string,
    backHref = '/portal/home',
    backLabel = 'Return to Pacific State LMS'
  ): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(title)}</title>
  <style>
    ${SHARED_STYLES}
    .ext-header {
      background: ${accentGradient};
      color: #ffffff;
      padding: 14px 28px;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      box-shadow: 0 2px 10px rgba(15, 23, 42, 0.14);
    }
    .ext-brand { font-size: 16px; font-weight: 800; letter-spacing: -0.01em; }
    .ext-sub { font-size: 12px; opacity: 0.88; }
    .ext-header a { color: #ffffff; font-size: 13px; font-weight: 600; background: rgba(255,255,255,0.16); padding: 6px 12px; border-radius: 7px; text-decoration: none; }
    .ext-header a:hover { background: rgba(255,255,255,0.26); }
    .ext-main { max-width: 980px; margin: 26px auto; padding: 0 22px 64px; }
  </style>
</head>
<body>
  <header class="ext-header">
    <div>
      <div class="ext-brand">${escapeHtml(brandName)}</div>
      <div class="ext-sub">${escapeHtml(brandSubtitle)}</div>
    </div>
    <nav>
      <a href="${escapeHtml(backHref)}">&larr; ${escapeHtml(backLabel)}</a>
    </nav>
  </header>
  <main class="ext-main">${body}</main>
</body>
</html>`

  const renderCourseCardHtml = (c: CourseDirectoryEntry): string => {
    if (c.useShadowCard) {
      return `
      <lms-course-card
        class="course-card-slot"
        data-term="${c.termBucket}"
        data-href="${escapeHtml(c.href)}"
        course-code="${escapeHtml(c.code)}"
        course-title="${escapeHtml(c.title)}"
        instructor="${escapeHtml(c.professor)}"
        term="${escapeHtml(c.term)}"
        department="${escapeHtml(c.department)}"
        badge-text="${escapeHtml(c.badgeText)}"
        badge-class="${escapeHtml(c.badgeClass)}"
        banner-gradient="${escapeHtml(c.bannerGradient)}"
        aria-label="${escapeHtml(`${c.code} · ${c.title} (${c.term}) — ${c.professor}`)}"
      ></lms-course-card>`
    }
    return `
    <a class="course-card course-card-slot" data-term="${c.termBucket}" href="${escapeHtml(c.href)}">
      <div class="course-banner" style="background:${c.bannerGradient};">
        <div class="course-banner-top">
          <span class="course-code-pill">${escapeHtml(c.code)}</span>
          <span class="course-term-pill">${escapeHtml(c.term)}</span>
        </div>
        <div style="font-size:11.5px;opacity:0.9;">${escapeHtml(c.department)}</div>
      </div>
      <div class="course-card-body">
        <div class="course-card-title">${escapeHtml(c.code)} &middot; ${escapeHtml(c.title)}</div>
        <div class="course-card-prof">${escapeHtml(c.professor)}</div>
        <div class="course-card-footer">
          <span class="badge ${c.badgeClass}">${escapeHtml(c.badgeText)}</span>
          <span>Open Course &rarr;</span>
        </div>
      </div>
    </a>`
  }

  const renderHome = (): string => {
    const activeCourses = COURSE_DIRECTORY.filter((c) => c.termBucket === 'current')
    const inactiveCourses = COURSE_DIRECTORY.filter((c) => c.termBucket !== 'current')

    const activeCardsHtml = activeCourses.map(renderCourseCardHtml).join('')
    const inactiveCardsHtml = inactiveCourses.map(renderCourseCardHtml).join('')

    const shadowComponentScript = `
    <script>
      (function () {
        if (!customElements.get('lms-course-card')) {
          class LmsCourseCard extends HTMLElement {
            connectedCallback() {
              if (this.shadowRoot) return;
              const root = this.attachShadow({ mode: 'open' });
              const href = this.getAttribute('data-href') || '/portal/home';
              const code = this.getAttribute('course-code') || '';
              const title = this.getAttribute('course-title') || '';
              const instructor = this.getAttribute('instructor') || '';
              const term = this.getAttribute('term') || '';
              const department = this.getAttribute('department') || '';
              const badgeText = this.getAttribute('badge-text') || 'Open';
              const badgeClass = this.getAttribute('badge-class') || 'badge-open';
              const gradient = this.getAttribute('banner-gradient') || 'linear-gradient(135deg,#1d4ed8,#2563eb)';

              const badgeColors = {
                'badge-open': 'background:#dcfce7;color:#166534;',
                'badge-completed': 'background:#e2e8f0;color:#334155;',
                'badge-due': 'background:#fef3c7;color:#92400e;',
                'badge-proctored': 'background:#fee2e2;color:#991b1b;border:1px solid #fca5a5;',
                'badge-external': 'background:#e0e7ff;color:#3730a3;',
                'badge-locked': 'background:#f1f5f9;color:#475569;border:1px solid #cbd5e1;'
              };
              const badgeStyle = badgeColors[badgeClass] || badgeColors['badge-open'];

              root.innerHTML = \`
                <style>
                  :host { display: block; height: 100%; }
                  .sc-card {
                    display: flex;
                    flex-direction: column;
                    height: 100%;
                    background: #ffffff;
                    border: 1px solid #e2e8f0;
                    border-radius: 12px;
                    overflow: hidden;
                    cursor: pointer;
                    box-shadow: 0 1px 3px rgba(15,23,42,0.05);
                    transition: transform 0.14s ease, box-shadow 0.14s ease, border-color 0.14s ease;
                    font-family: -apple-system, BlinkMacSystemFont, "Inter", "Segoe UI", sans-serif;
                  }
                  .sc-card:hover, .sc-card:focus-visible {
                    transform: translateY(-2px);
                    box-shadow: 0 8px 20px rgba(15,23,42,0.09);
                    border-color: #93c5fd;
                    outline: none;
                  }
                  .sc-banner {
                    height: 82px;
                    padding: 12px 14px;
                    color: #ffffff;
                    display: flex;
                    flex-direction: column;
                    justify-content: space-between;
                    box-sizing: border-box;
                  }
                  .sc-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
                  .sc-code { background: rgba(15,23,42,0.34); color: #fff; font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 6px; letter-spacing: 0.04em; }
                  .sc-term { background: rgba(255,255,255,0.22); color: #fff; font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; }
                  .sc-dept { font-size: 11.5px; opacity: 0.9; }
                  .sc-body { padding: 14px 15px 15px; display: flex; flex-direction: column; gap: 8px; flex: 1; }
                  .sc-title { font-size: 15px; font-weight: 700; color: #0f172a; line-height: 1.3; }
                  .sc-prof { font-size: 12.5px; color: #475569; }
                  .sc-footer {
                    margin-top: auto;
                    padding-top: 8px;
                    display: flex;
                    align-items: center;
                    justify-content: space-between;
                    border-top: 1px solid #f1f5f9;
                    font-size: 12px;
                    color: #64748b;
                  }
                  .sc-badge { display: inline-flex; font-size: 11px; font-weight: 700; padding: 3px 8px; border-radius: 999px; }
                </style>
                <div class="sc-card" role="button" tabindex="0" data-href="\${href}">
                  <div class="sc-banner" style="background:\${gradient};">
                    <div class="sc-top">
                      <span class="sc-code">\${code}</span>
                      <span class="sc-term">\${term}</span>
                    </div>
                    <div class="sc-dept">\${department}</div>
                  </div>
                  <div class="sc-body">
                    <div class="sc-title">\${code} &middot; \${title}</div>
                    <div class="sc-prof">\${instructor}</div>
                    <div class="sc-footer">
                      <span class="sc-badge" style="\${badgeStyle}">\${badgeText}</span>
                      <span>Open Course &rarr;</span>
                    </div>
                  </div>
                </div>
              \`;

              const card = root.querySelector('.sc-card');
              const go = () => { window.location.href = href; };
              if (card) {
                card.addEventListener('click', go);
                card.addEventListener('keydown', (e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    go();
                  }
                });
              }
            }
          }
          customElements.define('lms-course-card', LmsCourseCard);
        }

        const tabs = Array.from(document.querySelectorAll('.term-tab'));
        const activeSection = document.getElementById('active-courses-section');
        const archiveSection = document.getElementById('inactive-courses-section');
        const allSlots = Array.from(document.querySelectorAll('.course-card-slot'));

        function applyTermTab(term) {
          tabs.forEach((t) => {
            const isActive = t.getAttribute('data-filter') === term;
            t.classList.toggle('active', isActive);
            t.setAttribute('aria-selected', isActive ? 'true' : 'false');
          });
          if (term === 'current') {
            if (activeSection) activeSection.style.display = '';
            if (archiveSection) archiveSection.style.display = '';
            allSlots.forEach((el) => { el.style.display = ''; });
          } else {
            if (activeSection) activeSection.style.display = 'none';
            if (archiveSection) archiveSection.style.display = '';
            allSlots.forEach((el) => {
              const bucket = el.getAttribute('data-term');
              el.style.display = bucket === term ? '' : 'none';
            });
          }
        }

        tabs.forEach((tab) => {
          tab.addEventListener('click', () => {
            applyTermTab(tab.getAttribute('data-filter') || 'current');
          });
        });
      })();
    </script>`

    return pageShell(
      'Dashboard — Fall 2026',
      `
      <div class="dashboard-grid">
        <section id="courses-catalog">
          <div style="display:flex;align-items:flex-end;justify-content:space-between;gap:12px;margin-bottom:10px;flex-wrap:wrap;">
            <div>
              <h1>My Courses &amp; Academic Dashboard</h1>
              <div style="font-size:13.5px;color:#475569;">Welcome back, Jordan &middot; Fall 2026 Semester (9 Active Courses)</div>
            </div>
          </div>

          <div class="term-tabs" role="tablist" aria-label="Semester Filter">
            <button type="button" class="term-tab active" role="tab" aria-selected="true" data-filter="current">Fall 2026 (Current)</button>
            <button type="button" class="term-tab" role="tab" aria-selected="false" data-filter="past">Past Semesters</button>
            <button type="button" class="term-tab" role="tab" aria-selected="false" data-filter="future">Upcoming (Spring 2027)</button>
          </div>

          <div id="active-courses-section">
            <h2 style="margin-bottom:12px;">Active Enrolled Courses — Fall 2026</h2>
            <div class="course-grid">${activeCardsHtml}</div>
          </div>

          <div id="inactive-courses-section" style="margin-top:26px;">
            <div class="card" style="background:#f8fafc;">
              <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;">
                <h2 style="margin:0;font-size:15.5px;color:#334155;">Course Catalog Archive — Past &amp; Upcoming Semesters</h2>
                <span class="badge badge-completed">Inactive Terms</span>
              </div>
              <div class="course-grid">${inactiveCardsHtml}</div>
            </div>
          </div>
        </section>

        <aside aria-label="Work To Do and Course Updates">
          <div class="card">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:8px;">
              <h2 style="margin:0;">Work To Do</h2>
              <span class="badge badge-due">Upcoming</span>
            </div>
            <div style="font-size:12px;color:#64748b;margin-bottom:8px;">
              In-portal deadlines for Fall 2026. External courseware &amp; syllabus hubs may list additional work inside each course.
            </div>
            <div class="todo-item">
              <div class="todo-course">ECON-310 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/single-page-quiz">Week 12 Graded Quiz</a>
              <div class="todo-meta"><span>Due in 2 days &middot; 11:59 PM</span><span class="badge badge-open">Open</span></div>
            </div>
            <div class="todo-item">
              <div class="todo-course">ECON-310 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/gated-quiz">Unit 10 Timed Checkpoint</a>
              <div class="todo-meta"><span>Due in 3 days &middot; 20 min</span><span class="badge badge-due">Timed</span></div>
            </div>
            <div class="todo-item">
              <div class="todo-course">MACRO-302 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/step-wizard">Module 9 Multi-Step Check</a>
              <div class="todo-meta"><span>Due in 3 days &middot; 11:59 PM</span><span class="badge badge-open">Open</span></div>
            </div>
            <div class="todo-item">
              <div class="todo-course">MACRO-302 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/spa-module">Monetary Policy &amp; Taylor Rule Interactive Module</a>
              <div class="todo-meta"><span>Due in 3 days &middot; 11:59 PM</span><span class="badge badge-open">Interactive</span></div>
            </div>
            <div class="todo-item">
              <div class="todo-course">HIST-340 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/discussion">Week 11 Seminar Discussion: Industrial Revolution</a>
              <div class="todo-meta"><span>Due in 2 days &middot; 11:59 PM</span><span class="badge badge-open">Discussion</span></div>
            </div>
            <div class="todo-item">
              <div class="todo-course">COMM-325 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/video-assignment">Executive Pitch Recorded Video Presentation (4 min)</a>
              <div class="todo-meta"><span>Due in 4 days &middot; 11:59 PM</span><span class="badge badge-due">Video Upload</span></div>
            </div>
            <div class="todo-item">
              <div class="todo-course">SUST-435 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/project-dropbox">Final Project Presentation &amp; Paper</a>
              <div class="todo-meta"><span>Due in 4 days &middot; 11:59 PM</span><span class="badge badge-due">File Upload</span></div>
            </div>
            <div class="todo-item">
              <div class="todo-course">FIN-420 &middot; Fall 2026</div>
              <a class="todo-title" href="/portal/proctored-exam">Corporate Valuation Proctored Final Exam</a>
              <div class="todo-meta"><span>Dec 17 &middot; 2:00 PM</span><span class="badge badge-proctored">Proctored</span></div>
            </div>
          </div>

          <div class="card">
            <details class="announce-details" open>
              <summary>
                <span>Course Announcements</span>
                <span class="badge badge-open">3</span>
              </summary>
              <div style="margin-top:10px;">
                <div class="announce-item">
                  <strong>Reminder — Final Project Presentation &amp; Paper (SUST-435):</strong> Don't forget to upload your slide deck and policy paper to the Project Dropbox before Friday at 11:59 PM!
                </div>
                <div class="announce-item">
                  <strong>SUST-435 Final Project Presentation Reminder:</strong> Friendly reminder to submit your slides to the Dropbox by Friday 11:59 PM.
                </div>
                <div class="announce-item">
                  <strong>STAT-401 LTI Courseware Notice:</strong> Chapter 11 Quantitative Homework is open inside QuantLab External Courseware (launch from STAT-401 Content).
                </div>
              </div>
            </details>
          </div>

          <div class="card" style="border-left:4px solid #dc2626;">
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
              <h3 style="margin:0;color:#991b1b;">Course Inbox Alert</h3>
              <span class="badge badge-proctored">Urgent</span>
            </div>
            <div style="font-size:13.5px;font-weight:700;margin-bottom:4px;">FIN-420 Final Exam Room Change &amp; Office Hours</div>
            <div style="font-size:12.5px;color:#475569;margin-bottom:6px;">
              From: <strong>Prof. Dr. D. Chen</strong> (<a href="mailto:d.chen@pacificstate.edu">d.chen@pacificstate.edu</a>)
            </div>
            <p style="font-size:12.5px;color:#334155;margin:0 0 8px;">
              Our proctored LockDown Final Exam has moved to <strong>Shidler Auditorium 210</strong>. Extra valuation review office hours are Thursday 3:00–5:00 PM.
            </p>
            <a href="/portal/inbox" style="font-size:12.5px;font-weight:600;">View in Course Inbox &rarr;</a>
          </div>
        </aside>
      </div>
      ${shadowComponentScript}
      `,
      { activeNav: 'dashboard', breadcrumbs: [{ label: 'Dashboard' }], wide: true }
    )
  }

  const renderCourseWorkspace = (rawSlug: string, tab = 'home'): string => {
    const resolvedSlug = LEGACY_COURSE_ALIASES[rawSlug] || rawSlug
    const course = COURSE_DIRECTORY.find((c) => c.slug === resolvedSlug)
    if (!course) {
      return pageShell(
        `${rawSlug.toUpperCase()} Course Workspace`,
        `<h1>${escapeHtml(rawSlug.toUpperCase())}</h1><div class="card"><p>No active assignments.</p></div>`,
        { activeNav: 'courses', breadcrumbs: [{ label: 'Dashboard', href: '/portal/home' }, { label: rawSlug.toUpperCase() }] }
      )
    }

    const tabs: Array<{ key: string; label: string }> = [
      { key: 'home', label: 'Course Home' },
      { key: 'syllabus', label: 'Syllabus' },
      { key: 'content', label: 'Content' },
      { key: 'assignments', label: 'Assignments' },
      { key: 'quizzes', label: 'Quizzes' },
      { key: 'discussions', label: 'Discussions' },
      { key: 'grades', label: 'Grades' }
    ]

    const subNavHtml = `
      <nav class="course-subnav" aria-label="Course Navigation">
        ${tabs
          .map((t) => {
            const href = t.key === 'home' ? `/portal/course/${course.slug}` : `/portal/course/${course.slug}/${t.key}`
            return `<a href="${href}" class="${tab === t.key ? 'active' : ''}">${t.label}</a>`
          })
          .join('')}
      </nav>`

    const heroHtml = `
      <div class="course-hero" style="background:${course.bannerGradient};">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;">
          <span class="course-code-pill">${escapeHtml(course.code)} &middot; ${escapeHtml(course.term)}</span>
          <span class="badge ${course.badgeClass}">${escapeHtml(course.badgeText)}</span>
        </div>
        <h1>${escapeHtml(course.code)} &middot; ${escapeHtml(course.title)}</h1>
        <div class="course-hero-meta">
          <span><strong>Instructor:</strong> ${escapeHtml(course.professor)} (${escapeHtml(course.email)})</span>
          <span><strong>Schedule:</strong> ${escapeHtml(course.schedule)}</span>
          <span><strong>Location:</strong> ${escapeHtml(course.room)}</span>
        </div>
      </div>`

    let bodyHtml = ''

    if (tab === 'grades') {
      bodyHtml = `
        <div class="card">
          <h2>${escapeHtml(course.code)} Course Gradebook</h2>
          <table class="data-table">
            <thead><tr><th>Assessment</th><th>Weight</th><th>Status</th><th>Score</th></tr></thead>
            <tbody>
              <tr><td>Midterm Examination</td><td>25%</td><td><span class="badge badge-completed">Graded</span></td><td>94 / 100</td></tr>
              <tr><td>Weekly Problem Sets &amp; Participation</td><td>35%</td><td><span class="badge badge-open">In Progress</span></td><td>96.2%</td></tr>
              <tr><td>Capstone / Final Assessment</td><td>40%</td><td><span class="badge badge-due">Upcoming</span></td><td>&mdash;</td></tr>
            </tbody>
          </table>
        </div>`
    } else if (course.slug === 'stat-401') {
      const ltiCard = `
        <div class="card" style="border-left:4px solid #2563eb;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div>
              <span class="badge badge-external" style="margin-bottom:6px;">External Tool &middot; LTI 1.3</span>
              <h2 style="margin:4px 0 6px;">QuantLab Quantitative Courseware</h2>
              <p style="margin:0;color:#475569;font-size:14px;">
                All weekly STAT-401 econometrics and statistics homework assignments (including <strong>Chapter 11 Quantitative Homework</strong>) are hosted in our LTI 1.3 External Courseware platform.
              </p>
            </div>
            <a href="/portal/lti/stat-401" id="stat-lti-launch-link" class="btn-primary">Open Quantitative Courseware (LTI 1.3) &rarr;</a>
          </div>
        </div>`

      if (tab === 'syllabus') {
        bodyHtml = `
          <div class="card">
            <h2>Course Syllabus — STAT-401 (Fall 2026)</h2>
            <p>${escapeHtml(course.summary)}</p>
            <ul>
              <li><strong>Quantitative Problem Sets (40%):</strong> Hosted via QuantLab LTI 1.3 External Courseware.</li>
              <li><strong>Empirical Replication Paper (25%):</strong> Stata / R regression analysis due Week 14.</li>
              <li><strong>Exams (35%):</strong> Midterm (15%) and Final (20%).</li>
            </ul>
          </div>
          ${ltiCard}`
      } else {
        bodyHtml = `
          ${ltiCard}
          <div class="card">
            <h2>Module 11: Categorical Inference &amp; Regression Diagnostics</h2>
            <div class="list-row">
              <div>
                <strong>Lecture 21 Slides:</strong> Contingency Tables &amp; Chi-Square Goodness of Fit
                <div style="font-size:12.5px;color:#64748b;">PDF &middot; Updated 2 days ago</div>
              </div>
              <span class="badge badge-completed">Reviewed</span>
            </div>
            <div class="list-row">
              <div>
                <strong>External Courseware Launch:</strong> <a href="/portal/lti/stat-401">Open Quantitative Courseware (LTI 1.3)</a>
                <div style="font-size:12.5px;color:#64748b;">Chapter 11 Quantitative Homework &middot; Due Tomorrow 11:59 PM</div>
              </div>
              <span class="badge badge-due">Due Soon</span>
            </div>
          </div>`
      }
    } else if (course.slug === 'econ-310') {
      const syllabusCard = `
        <div class="card" style="border-left:4px solid #0d9488;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
            <h2 style="margin:0;">Course Syllabus &amp; External Homework Platform</h2>
            <span class="badge badge-external">External Tool &middot; EconLab</span>
          </div>
          <p style="font-size:14px;color:#334155;">
            Weekly analytical problem sets covering market equilibrium, Cournot duopoly, and comparative statics are hosted on our external platform (<strong>EconLab External</strong>). Follow the syllabus link below to open Problem Set 8:
          </p>
          <p style="margin-bottom:0;">
            <a href="/portal/external-hw?ref=syllabus" id="syllabus-external-link" class="btn-primary">Launch EconLab External Homework Platform &#8599;</a>
          </p>
        </div>`

      const quizzesCard = `
        <div class="card">
          <h2>Course Quizzes &amp; Checkpoints</h2>
          <div class="list-row">
            <div>
              <strong>Quiz 10: Consumer Choice &amp; Slutsky Decomposition</strong>
              <div style="font-size:12.5px;color:#64748b;">Submitted last week &middot; Score: 10 / 10 (100%)</div>
            </div>
            <span class="badge badge-completed">Completed &middot; 10/10</span>
          </div>
          <div class="list-row">
            <div>
              <strong><a href="/portal/single-page-quiz">Week 12 Graded Quiz</a></strong>
              <div style="font-size:12.5px;color:#64748b;">1 Attempt Allowed &middot; Due in 2 days 11:59 PM</div>
            </div>
            <span class="badge badge-open">Open</span>
          </div>
          <div class="list-row">
            <div>
              <strong><a href="/portal/gated-quiz">Unit 10 Timed Checkpoint</a></strong>
              <div style="font-size:12.5px;color:#64748b;">20 minutes &middot; 1 Attempt &middot; Confirmation required before timer starts</div>
            </div>
            <span class="badge badge-due">Due Soon</span>
          </div>
        </div>`

      if (tab === 'quizzes') {
        bodyHtml = quizzesCard
      } else if (tab === 'syllabus') {
        bodyHtml = `
          ${syllabusCard}
          <div class="card">
            <h2>Grading &amp; Academic Policies</h2>
            <ul>
              <li>EconLab Weekly Problem Sets: 30%</li>
              <li>In-Portal Quizzes &amp; Timed Checkpoints: 30%</li>
              <li>Midterm &amp; Final Exam: 40%</li>
            </ul>
          </div>`
      } else {
        bodyHtml = `${syllabusCard}${quizzesCard}`
      }
    } else if (course.slug === 'macro-302') {
      bodyHtml = `
        <div class="card">
          <h2>Active Modules &amp; Assessments</h2>
          <div class="list-row">
            <div>
              <strong><a href="/portal/spa-module">Monetary Policy &amp; Taylor Rule Interactive Module</a></strong>
              <div style="font-size:12.5px;color:#64748b;">3-step in-place interactive SPA checkpoint &middot; Taylor Rule, Taylor Principle, Zero Lower Bound</div>
            </div>
            <span class="badge ${spaSubmitted ? 'badge-completed' : 'badge-open'}">${spaSubmitted ? 'Completed' : 'Open'}</span>
          </div>
          <div class="list-row">
            <div>
              <strong><a href="/portal/step-wizard">Module 9 Multi-Step Check</a></strong>
              <div style="font-size:12.5px;color:#64748b;">3-page guided macroeconomic indicators assessment &middot; Due in 3 days 11:59 PM</div>
            </div>
            <span class="badge ${wizardSubmitted ? 'badge-completed' : 'badge-due'}">${wizardSubmitted ? 'Completed' : 'Due Soon'}</span>
          </div>
        </div>
        <div class="card">
          <h2>Weekly Reading Packet</h2>
          <p style="font-size:14px;color:#475569;margin:0;">
            Clarida, Gal&iacute;, &amp; Gertler (1999), <em>The Science of Monetary Policy: A New Keynesian Perspective</em>; Federal Reserve Monetary Policy Report (2026).
          </p>
        </div>`
    } else if (course.slug === 'hist-340') {
      bodyHtml = `
        <div class="card">
          <h2>Active Seminar Discussions</h2>
          <div class="list-row">
            <div>
              <strong><a href="/portal/discussion">Week 11 Seminar Thread: The Great Divergence &amp; Industrial Revolution Historiography</a></strong>
              <div style="font-size:12.5px;color:#64748b;">2 classmate replies &middot; Substantive response required (120–200 words) &middot; Due in 2 days</div>
            </div>
            <span class="badge ${discussionPosted ? 'badge-completed' : 'badge-open'}">${discussionPosted ? 'Posted' : 'Open'}</span>
          </div>
        </div>
        <div class="card">
          <h2>Seminar Readings</h2>
          <p style="font-size:14px;color:#475569;margin:0;">
            Kenneth Pomeranz, <em>The Great Divergence</em> (Ch. 1 &amp; 5); Robert C. Allen, <em>The British Industrial Revolution in Global Perspective</em> (Ch. 2).
          </p>
        </div>`
    } else if (course.slug === 'phil-415') {
      bodyHtml = `
        <div class="card" style="border-left:4px solid #7c3aed;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;">
            <div>
              <span class="badge badge-external" style="margin-bottom:6px;">External Companion Site &middot; ScholarBoard</span>
              <h2 style="margin:4px 0 6px;">Case Study 9: Autonomous Clinical Triage &amp; Algorithmic Accountability</h2>
              <p style="margin:0;font-size:14px;color:#475569;">
                This week's ethics case annotation and peer critique takes place on our external companion discussion site (ScholarBoard).
              </p>
            </div>
            <a href="/portal/external-bulletin" id="phil-bulletin-link" class="btn-primary">Open ScholarBoard External Forum &#8599;</a>
          </div>
        </div>`
    } else if (course.slug === 'comm-325') {
      bodyHtml = `
        <div class="card">
          <h2>Recorded Presentation Assignments</h2>
          <div class="list-row">
            <div>
              <strong><a href="/portal/video-assignment">Module 10: 4-Minute Executive Pitch (Recorded Video Presentation)</a></strong>
              <div style="font-size:12.5px;color:#64748b;">Webcam recording or .mp4/.mov upload required &middot; 100 pts rubric &middot; Due in 4 days</div>
            </div>
            <span class="badge badge-due">Video Recording</span>
          </div>
        </div>`
    } else if (course.slug === 'sust-435') {
      bodyHtml = `
        <div class="card">
          <h2>Graduate Capstone Deliverables</h2>
          <div class="list-row">
            <div>
              <strong><a href="/portal/project-dropbox">Final Project Presentation &amp; Paper</a></strong>
              <div style="font-size:12.5px;color:#64748b;">8-slide .pptx deck + policy research paper + 5-minute spoken script &middot; File upload required &middot; Due in 4 days</div>
            </div>
            <span class="badge badge-due">File Upload</span>
          </div>
        </div>`
    } else if (course.slug === 'fin-420') {
      bodyHtml = `
        <div class="notice notice-danger">
          <strong>Proctored Capstone Final Exam:</strong> This course's final exam requires Respondus LockDown Browser and webcam monitoring. Do not launch until seated in Shidler Auditorium 210 with photo ID.
        </div>
        <div class="card">
          <h2>Capstone Examinations</h2>
          <div class="list-row">
            <div>
              <strong><a href="/portal/proctored-exam">FIN-420 Corporate Valuation Proctored Final Exam</a></strong>
              <div style="font-size:12.5px;color:#64748b;">Dec 17, 2026 &middot; 2:00 PM – 4:00 PM &middot; Shidler Auditorium 210 &middot; Student-Only Proctored Exam</div>
            </div>
            <span class="badge badge-proctored">Proctored</span>
          </div>
        </div>`
    } else {
      bodyHtml = `
        <div class="card">
          <h2>Course Status: ${escapeHtml(course.term)}</h2>
          <p>${escapeHtml(course.summary)}</p>
          <p style="color:#64748b;font-size:13.5px;">No active assignments are currently open in this course shell.</p>
        </div>`
    }

    return pageShell(
      `${course.code} · ${course.title}`,
      `${heroHtml}${subNavHtml}${bodyHtml}`,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: course.code, href: `/portal/course/${course.slug}` },
          ...(tab !== 'home' ? [{ label: tab.charAt(0).toUpperCase() + tab.slice(1) }] : [])
        ]
      }
    )
  }

  const renderLtiAirlock = (): string =>
    pageShell(
      'LTI 1.3 External Tool Launch — STAT-401',
      `
      <div class="card" style="max-width:680px;margin:24px auto;text-align:center;padding:34px 28px;">
        <span class="badge badge-external" style="margin-bottom:12px;">LTI 1.3 Advantage &middot; Verified External Tool</span>
        <h1 style="margin-bottom:8px;">QuantLab Quantitative Courseware</h1>
        <p style="color:#475569;font-size:14.5px;max-width:520px;margin:0 auto 18px;">
          You are launching <strong>QuantLab External Courseware</strong> for <strong>STAT-401 · Applied Econometrics &amp; Quantitative Methods</strong>. Your Pacific State University identity (<code>Jordan M.</code>) will be securely passed via LTI 1.3.
        </p>
        <div class="part-row" style="text-align:left;max-width:480px;margin:0 auto 22px;font-size:13px;">
          <div><strong>Tool Provider:</strong> QuantLab Academic Platform (LTI 1.3)</div>
          <div><strong>Course Context:</strong> STAT-401-001 &middot; Fall 2026 &middot; Prof. Dr. M. Sato</div>
          <div><strong>Grade Passback:</strong> Enabled (Automatic sync to Pacific State Gradebook)</div>
        </div>
        <div style="display:flex;justify-content:center;gap:12px;flex-wrap:wrap;">
          <a href="/portal/ext-courseware" target="_blank" rel="noopener" id="lti-launch-btn" class="btn-primary">Launch Courseware in New Window &#8599;</a>
          <a href="/portal/course/stat-401" class="btn-secondary">Back to STAT-401</a>
        </div>
      </div>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'STAT-401', href: '/portal/course/stat-401' },
          { label: 'LTI 1.3 Airlock' }
        ]
      }
    )

  const renderExternalCoursewareHub = (): string => {
    const earned = QUANT_QUESTIONS.reduce(
      (acc, q) => acc + q.parts.filter((p) => quantState[q.id]?.partCorrect[p.id]).length,
      0
    )
    const maxPts = QUANT_QUESTIONS.reduce((acc, q) => acc + q.parts.length, 0)
    const isComplete = earned === maxPts && maxPts > 0

    return externalShell(
      'QuantLab External Courseware Hub — STAT-401',
      'QuantLab Academic Courseware',
      'STAT-401 · Applied Econometrics & Quantitative Methods · Prof. Dr. M. Sato',
      'linear-gradient(135deg, #0f172a 0%, #1d4ed8 100%)',
      `
      <div style="display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
        <div>
          <h1 style="margin:0;">My Courseware Assignments</h1>
          <div style="font-size:13.5px;color:#475569;">Synced via LTI 1.3 &middot; Fall 2026</div>
        </div>
        <span class="badge badge-external">Connected to Pacific State LMS</span>
      </div>

      <div class="term-tabs" role="tablist" aria-label="Courseware Sections">
        <button type="button" class="term-tab active" data-cw-tab="current">Current Assignments (1)</button>
        <button type="button" class="term-tab" data-cw-tab="completed">Completed (2)</button>
        <button type="button" class="term-tab" data-cw-tab="grades">Grades</button>
      </div>

      <div id="cw-panel-current" class="card">
        <h2>Current Assignments</h2>
        <div class="list-row">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
              <strong>Chapter 11 Quantitative Homework</strong>
              <span class="badge ${isComplete ? 'badge-completed' : 'badge-due'}">${isComplete ? 'Completed' : 'Open · Due Tomorrow'}</span>
            </div>
            <div style="font-size:13px;color:#475569;">
              Chi-Square Independence, Compound Interest, Revenue Chart Analysis, and Linear Regression &middot; 4 Questions &middot; ${earned} / ${maxPts} pts &middot; Due Tomorrow 11:59 PM
            </div>
          </div>
          <a href="/portal/quant-hw" id="launch-quant-hw-btn" class="btn-primary">Open Assignment &rarr;</a>
        </div>
        <div class="list-row">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
              <strong>Chapter 12 Time-Series &amp; Autocorrelation Lab</strong>
              <span class="badge badge-locked">Opens Next Week</span>
            </div>
            <div style="font-size:13px;color:#64748b;">Available Monday 8:00 AM &middot; 5 Questions</div>
          </div>
          <button type="button" disabled>Not Yet Open</button>
        </div>
      </div>

      <div id="cw-panel-completed" class="card" style="display:none;">
        <h2>Completed Assignments</h2>
        <div class="list-row">
          <div><strong>Chapter 10 Hypothesis Testing &amp; Power</strong><div style="font-size:12.5px;color:#64748b;">Submitted Nov 29, 2026</div></div>
          <span class="badge badge-completed">10 / 10 (100%)</span>
        </div>
        <div class="list-row">
          <div><strong>Chapter 9 Sampling Distributions &amp; Confidence Intervals</strong><div style="font-size:12.5px;color:#64748b;">Submitted Nov 21, 2026</div></div>
          <span class="badge badge-completed">9.5 / 10 (95%)</span>
        </div>
      </div>

      <div id="cw-panel-grades" class="card" style="display:none;">
        <h2>QuantLab Courseware Grade Summary</h2>
        <table class="data-table">
          <thead><tr><th>Assignment</th><th>Status</th><th>Score</th></tr></thead>
          <tbody>
            <tr><td>Chapter 9 Sampling Distributions</td><td>Completed</td><td>9.5 / 10</td></tr>
            <tr><td>Chapter 10 Hypothesis Testing</td><td>Completed</td><td>10 / 10</td></tr>
            <tr><td>Chapter 11 Quantitative Homework</td><td>${isComplete ? 'Completed' : 'Open'}</td><td>${earned} / ${maxPts}</td></tr>
          </tbody>
        </table>
      </div>

      <script>
        (function () {
          const tabs = Array.from(document.querySelectorAll('[data-cw-tab]'));
          const panels = {
            current: document.getElementById('cw-panel-current'),
            completed: document.getElementById('cw-panel-completed'),
            grades: document.getElementById('cw-panel-grades')
          };
          tabs.forEach((btn) => {
            btn.addEventListener('click', () => {
              const target = btn.getAttribute('data-cw-tab');
              tabs.forEach((b) => b.classList.toggle('active', b === btn));
              Object.keys(panels).forEach((k) => {
                if (panels[k]) panels[k].style.display = k === target ? '' : 'none';
              });
            });
          });
        })();
      </script>
      `,
      '/portal/course/stat-401',
      'Return to STAT-401'
    )
  }

  const renderLoginWall = (): string =>
    externalShell(
      'Pacific State SSO — Session Expired',
      'Pacific State University · Central Authentication Service (SSO)',
      'CHEM-310 Organic Synthesis Lab External Gateway',
      'linear-gradient(135deg, #0f172a 0%, #334155 100%)',
      `
      <div class="card" style="max-width:460px;margin:28px auto;padding:28px;">
        <div style="display:flex;align-items:center;gap:12px;margin-bottom:14px;">
          <div style="width:42px;height:42px;border-radius:10px;background:#1e3a8a;color:#fff;display:flex;align-items:center;justify-content:center;font-weight:800;">SSO</div>
          <div>
            <h1 style="font-size:19px;margin:0;">Pacific State SSO &middot; Session Expired</h1>
            <div style="font-size:12.5px;color:#64748b;">Sign in required for CHEM-310 Organic Synthesis Lab</div>
          </div>
        </div>
        <div class="notice">
          <strong>Duo Two-Factor Authentication:</strong> After entering your university username and password, approve the Duo Push prompt on your registered mobile device.
        </div>
        <form method="POST" action="/portal/login-wall/signin">
          <div class="part-row">
            <label for="sso_user"><strong>University Username</strong></label><br/>
            <input type="text" id="sso_user" name="username" autocomplete="username" style="width:100%;margin-top:5px;" />
          </div>
          <div class="part-row">
            <label for="sso_pass"><strong>Password</strong></label><br/>
            <input type="password" id="sso_pass" name="password" autocomplete="current-password" style="width:100%;margin-top:5px;" />
          </div>
          <div style="margin:12px 0 18px;font-size:13.5px;">
            <label style="cursor:pointer;"><input type="checkbox" name="keep_signed_in" value="1" /> Keep me signed in on this browser (7 days)</label>
          </div>
          <button type="submit" style="width:100%;">Sign In with Pacific State SSO</button>
        </form>
      </div>
      `
    )

  const renderGatedQuiz = (): string => {
    if (!gatedEntered) {
      return pageShell(
        'Unit 10 Timed Checkpoint — Start Quiz',
        `
        <h1>ECON-310 &middot; Unit 10 Timed Checkpoint</h1>
        <div class="card">
          <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:10px;flex-wrap:wrap;gap:8px;">
            <h2 style="margin:0;">Quiz Instructions &amp; Timing Rules</h2>
            <span class="badge badge-due">20 Minutes &middot; 1 Attempt</span>
          </div>
          <p>
            This timed intermediate microeconomics checkpoint covers <strong>opportunity cost</strong>, <strong>price elasticity of demand</strong>, and <strong>competitive firm profit maximization</strong>.
          </p>
          <ul>
            <li><strong>Time Limit:</strong> 20 minutes once started (timer cannot be paused).</li>
            <li><strong>Attempts Allowed:</strong> 1 attempt only.</li>
            <li><strong>Questions:</strong> 3 college-level microeconomics items.</li>
          </ul>
          <p><strong>Status:</strong> Not started &middot; 1 attempt allowed</p>
          <button type="button" id="start-quiz-btn">Start Quiz</button>
        </div>

        <div id="gated-confirm-modal" class="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="gated-modal-title">
          <div class="modal-dialog">
            <h2 id="gated-modal-title" style="margin-top:0;">Begin Timed Quiz?</h2>
            <p style="font-size:14.5px;color:#334155;">
              You have <strong>20 minutes</strong> and <strong>1 attempt</strong>. Once you confirm, your attempt timer will begin immediately. Ready to begin?
            </p>
            <div style="display:flex;justify-content:flex-end;gap:10px;margin-top:20px;">
              <button type="button" class="secondary" id="cancel-start-quiz-btn">Cancel</button>
              <form method="POST" action="/portal/gated-quiz/start" style="margin:0;">
                <button type="submit" id="confirm-start-quiz-btn">Confirm &amp; Start</button>
              </form>
            </div>
          </div>
        </div>

        <script>
          (function () {
            const openBtn = document.getElementById('start-quiz-btn');
            const cancelBtn = document.getElementById('cancel-start-quiz-btn');
            const modal = document.getElementById('gated-confirm-modal');
            if (openBtn && modal) {
              openBtn.addEventListener('click', () => { modal.classList.add('open'); });
            }
            if (cancelBtn && modal) {
              cancelBtn.addEventListener('click', () => { modal.classList.remove('open'); });
            }
          })();
        </script>
        `,
        {
          activeNav: 'courses',
          breadcrumbs: [
            { label: 'Dashboard', href: '/portal/home' },
            { label: 'ECON-310', href: '/portal/course/econ-310' },
            { label: 'Quizzes', href: '/portal/course/econ-310/quizzes' },
            { label: 'Unit 10 Timed Checkpoint' }
          ]
        }
      )
    }

    const body = GATED_QUIZ_SPECS.map((p) => {
      const val = gatedValues[p.id] || ''
      if (p.kind === 'radio') {
        const opts = (p.options || [])
          .map(
            (o, idx) =>
              `<label class="radio-opt"><input type="radio" name="${p.id}" value="${idx}" ${val === String(idx) ? 'checked' : ''} /> ${escapeHtml(o)}</label>`
          )
          .join('')
        return `<div class="part-row"><div><strong>${escapeHtml(p.prompt)}</strong></div>${opts}</div>`
      }
      if (p.kind === 'select') {
        const opts = (p.options || [])
          .map(
            (o) => `<option value="${escapeHtml(o)}" ${val === o ? 'selected' : ''}>${escapeHtml(o)}</option>`
          )
          .join('')
        return `<div class="part-row"><label><strong>${escapeHtml(p.prompt)}</strong><br/><select name="${p.id}" style="margin-top:6px;">${opts}</select></label></div>`
      }
      return `<div class="part-row"><label><strong>${escapeHtml(p.prompt)}</strong><br/><input type="text" name="${p.id}" value="${escapeHtml(val)}" style="margin-top:6px;" /></label></div>`
    }).join('')

    return pageShell(
      'Unit 10 Timed Checkpoint — In Progress',
      `
      <h1>ECON-310 &middot; Unit 10 Timed Checkpoint</h1>
      <div class="sticky-timer-bar">
        <div><strong>ECON-310 Timed Assessment</strong> &middot; Attempt 1 of 1</div>
        <div>Time Remaining: <strong id="quiz-countdown">19:58</strong></div>
      </div>
      ${gatedSubmitted ? `<div class="notice notice-success">Quiz submitted. Attempts used: ${gatedAttempts} / 1.</div>` : ''}
      <form method="POST" action="/portal/gated-quiz/submit" class="card">
        ${body}
        <div style="margin-top:16px;">
          <button type="submit" ${gatedSubmitted ? 'disabled' : ''}>Submit Quiz</button>
        </div>
      </form>
      <script>
        (function () {
          let secs = 1198;
          const el = document.getElementById('quiz-countdown');
          if (!el) return;
          setInterval(() => {
            if (secs > 0) secs -= 1;
            const m = Math.floor(secs / 60);
            const s = String(secs % 60).padStart(2, '0');
            el.textContent = m + ':' + s;
          }, 1000);
        })();
      </script>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'ECON-310', href: '/portal/course/econ-310' },
          { label: 'Unit 10 Timed Checkpoint' }
        ]
      }
    )
  }

  const renderExternalHw = (): string => {
    const body = EXTERNAL_HW_SPECS.map((p) => {
      const val = externalHwValues[p.id] || ''
      return `<div class="part-row"><label><strong>${escapeHtml(p.prompt)}</strong><br/><input type="text" name="${p.id}" value="${escapeHtml(val)}" style="margin-top:6px;" /></label></div>`
    }).join('')

    return externalShell(
      'EconLab External Homework — Problem Set 8',
      'EconLab Quantitative Platform',
      'ECON-310 · Intermediate Microeconomic Theory · Prof. Dr. R. Vance',
      'linear-gradient(135deg, #065f46 0%, #0d9488 100%)',
      `
      <h1>ECON-310 &middot; External Problem Set 8 (Market Equilibrium &amp; Comparative Statics)</h1>
      <p style="color:#475569;"><strong>Due:</strong> Tomorrow 11:59 PM &middot; External Homework Hub (Linked from Course Syllabus)</p>
      <div class="card" style="background:#f8fafc;">
        <p style="margin:0;font-size:14px;color:#334155;">
          Consider a competitive regional electricity market benchmarked against a Cournot duopoly baseline. Inverse market demand is given by <code>Q<sub>d</sub> = 100 - 2P</code> and aggregate short-run supply is <code>Q<sub>s</sub> = 3P</code>. Solve for the market-clearing allocation below.
        </p>
      </div>
      ${externalHwSubmitted ? '<div class="notice notice-success">External Problem Set 8 submitted!</div>' : ''}
      <form method="POST" action="/portal/external-hw/submit" class="card">
        ${body}
        <div style="margin-top:16px;">
          <button type="submit" ${externalHwSubmitted ? 'disabled' : ''}>Submit Problem Set</button>
        </div>
      </form>
      `,
      '/portal/course/econ-310',
      'Return to ECON-310'
    )
  }

  const renderSpaModule = (): string => {
    const specsJson = JSON.stringify(SPA_MODULE_SPECS)
    const initialValsJson = JSON.stringify(spaValues)
    const alreadySubmitted = spaSubmitted ? 'true' : 'false'

    return pageShell(
      'Monetary Policy & Taylor Rule Interactive Module — MACRO-302',
      `
      <h1>MACRO-302 &middot; Monetary Policy &amp; Taylor Rule Interactive Module</h1>
      <p style="color:#475569;margin-top:-6px;margin-bottom:16px;">
        Complete all 3 interactive steps below. Progress transitions in-place without reloading the page.
      </p>
      <div id="spa-module-root" class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:14px;padding-bottom:10px;border-bottom:1px solid #e2e8f0;">
          <div id="spa-step-label" style="font-weight:700;color:#1d4ed8;">Step 1 of 3</div>
          <span id="spa-status-badge" class="badge ${spaSubmitted ? 'badge-completed' : 'badge-open'}">${spaSubmitted ? 'Completed' : 'In Progress'}</span>
        </div>
        <div id="spa-step-content"></div>
        <div id="spa-feedback" style="margin-top:12px;"></div>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:18px;">
          <button type="button" id="spa-prev-btn" class="secondary" style="visibility:hidden;">Previous Step</button>
          <button type="button" id="spa-next-btn">Next Step</button>
        </div>
      </div>

      <script>
        (function () {
          const specs = ${specsJson};
          const answers = Object.assign({ spa_1: '', spa_2: '', spa_3: '' }, ${initialValsJson});
          let currentStep = 0;
          let submitted = ${alreadySubmitted};

          const labelEl = document.getElementById('spa-step-label');
          const contentEl = document.getElementById('spa-step-content');
          const prevBtn = document.getElementById('spa-prev-btn');
          const nextBtn = document.getElementById('spa-next-btn');
          const feedbackEl = document.getElementById('spa-feedback');
          const statusBadge = document.getElementById('spa-status-badge');

          function escapeText(str) {
            return String(str).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
          }

          function captureCurrent() {
            const spec = specs[currentStep];
            if (!spec) return;
            if (spec.kind === 'radio') {
              const checked = contentEl.querySelector('input[type="radio"][name="' + spec.id + '"]:checked');
              if (checked) answers[spec.id] = checked.value;
            } else {
              const input = contentEl.querySelector('[name="' + spec.id + '"]');
              if (input) answers[spec.id] = input.value;
            }
          }

          function renderStep() {
            const spec = specs[currentStep];
            labelEl.textContent = 'Step ' + (currentStep + 1) + ' of ' + specs.length + ' · ' + spec.title;
            const val = answers[spec.id] || '';
            let controlHtml = '';
            if (spec.kind === 'text') {
              controlHtml = '<label for="' + spec.id + '"><strong>' + escapeText(spec.prompt) + '</strong></label><br/>' +
                '<input type="text" id="' + spec.id + '" name="' + spec.id + '" value="' + escapeText(val) + '" style="margin-top:8px;min-width:220px;" />';
            } else if (spec.kind === 'radio') {
              const opts = (spec.options || []).map(function (o, idx) {
                const checked = val === String(idx) ? 'checked' : '';
                return '<label class="radio-opt"><input type="radio" name="' + spec.id + '" value="' + idx + '" ' + checked + ' /> ' + escapeText(o) + '</label>';
              }).join('');
              controlHtml = '<div><strong>' + escapeText(spec.prompt) + '</strong></div><div style="margin-top:8px;">' + opts + '</div>';
            } else if (spec.kind === 'select') {
              const opts = (spec.options || []).map(function (o) {
                const sel = val === o ? 'selected' : '';
                return '<option value="' + escapeText(o) + '" ' + sel + '>' + escapeText(o) + '</option>';
              }).join('');
              controlHtml = '<label for="' + spec.id + '"><strong>' + escapeText(spec.prompt) + '</strong></label><br/>' +
                '<select id="' + spec.id + '" name="' + spec.id + '" style="margin-top:8px;">' + opts + '</select>';
            }

            contentEl.innerHTML = '<div class="part-row">' + controlHtml + '</div>';
            prevBtn.style.visibility = currentStep > 0 ? 'visible' : 'hidden';
            nextBtn.textContent = currentStep < specs.length - 1 ? 'Next Step' : 'Complete Module';
            nextBtn.disabled = submitted && currentStep === specs.length - 1;

            contentEl.querySelectorAll('input, select').forEach(function (el) {
              el.addEventListener('input', captureCurrent);
              el.addEventListener('change', captureCurrent);
            });
          }

          prevBtn.addEventListener('click', function () {
            captureCurrent();
            if (currentStep > 0) {
              currentStep -= 1;
              renderStep();
            }
          });

          nextBtn.addEventListener('click', async function () {
            captureCurrent();
            if (currentStep < specs.length - 1) {
              currentStep += 1;
              renderStep();
              return;
            }
            nextBtn.disabled = true;
            try {
              const resp = await fetch('/api/spa-module/submit', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify(answers)
              });
              const data = await resp.json();
              submitted = true;
              statusBadge.className = 'badge badge-completed';
              statusBadge.textContent = 'Completed';
              feedbackEl.innerHTML = '<div class="notice notice-success"><strong>Module Completed!</strong> Score recorded: ' +
                data.earned + ' / ' + data.maxPoints + ' (' + data.pct + '%).</div>';
            } catch (err) {
              nextBtn.disabled = false;
              feedbackEl.innerHTML = '<div class="notice notice-danger">Submission error. Please try again.</div>';
            }
          });

          renderStep();
          if (submitted) {
            feedbackEl.innerHTML = '<div class="notice notice-success">Module already submitted and recorded.</div>';
          }
        })();
      </script>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'MACRO-302', href: '/portal/course/macro-302' },
          { label: 'Monetary Policy Interactive Module' }
        ]
      }
    )
  }

  const renderDiscussionBoard = (flashMsg = ''): string => {
    const userPostsHtml = discussionPosts
      .map(
        (post) => `
      <article class="post-card" style="border-left:4px solid #2563eb;">
        <div class="post-meta">
          <span class="post-author">${escapeHtml(post.author)}</span>
          <span>${escapeHtml(post.timestamp)}</span>
        </div>
        <div style="font-size:14px;color:#1e293b;white-space:pre-wrap;">${escapeHtml(post.body)}</div>
      </article>`
      )
      .join('')

    return pageShell(
      'HIST-340 Seminar Discussion — Industrial Revolution Historiography',
      `
      <h1>HIST-340 &middot; Week 11 Seminar Discussion</h1>
      ${flashMsg ? `<div class="notice notice-success">${escapeHtml(flashMsg)}</div>` : ''}
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h2 style="margin:0;">Prompt: Debating the Great Divergence &amp; Industrial Revolution</h2>
          <span class="badge ${discussionPosted ? 'badge-completed' : 'badge-open'}">${discussionPosted ? 'Replied' : 'Open · Due in 2 days'}</span>
        </div>
        <p style="font-size:14px;color:#334155;">
          Kenneth Pomeranz attributes Northwestern Europe's nineteenth-century industrial takeoff to ecological windfalls—accessible British coal seams and New World "ghost acreage"—rather than deeper institutional superiority. By contrast, institutional historians (North, Acemoglu) emphasize secure property rights and parliamentary constraints, while Robert Allen highlights Britain's unique combination of high real wages and cheap energy.
        </p>
        <p style="font-size:14px;color:#334155;margin-bottom:14px;">
          <strong>Instructions:</strong> Write a substantive 120–200 word response evaluating which explanatory framework best accounts for the Industrial Revolution, and engage with at least one classmate's post below.
        </p>
        <button type="button" id="open-reply-btn">Reply to Thread</button>
      </div>

      <div id="reply-composer-card" class="card" style="display:none;border-color:#93c5fd;">
        <h3 style="margin-bottom:10px;">Compose Seminar Reply</h3>
        <div class="rt-toolbar" role="toolbar" aria-label="Text formatting">
          <button type="button" onclick="document.execCommand('bold')"><strong>B</strong></button>
          <button type="button" onclick="document.execCommand('italic')"><em>I</em></button>
          <button type="button" onclick="document.execCommand('insertUnorderedList')">&bull; List</button>
        </div>
        <div
          id="discussion-editor"
          class="rt-editor"
          contenteditable="true"
          role="textbox"
          aria-multiline="true"
          aria-label="Seminar discussion reply"
          data-placeholder="Write your historiographical response here (120-200 words)..."
        ></div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;">
          <span id="disc-word-counter" style="font-size:12.5px;color:#64748b;">0 words</span>
          <div style="display:flex;gap:8px;">
            <button type="button" class="secondary" id="cancel-reply-btn">Cancel</button>
            <button type="button" id="post-reply-btn">Post Reply</button>
          </div>
        </div>
      </div>

      <h2 style="margin-top:22px;">Classmate Responses (${2 + discussionPosts.length})</h2>
      <article class="post-card">
        <div class="post-meta">
          <span class="post-author">Maya K. &middot; Graduate Seminar Participant</span>
          <span>Yesterday at 4:18 PM</span>
        </div>
        <p style="font-size:14px;color:#334155;margin:0;">
          Pomeranz's comparison between Britain and the Yangzi Delta convincingly undermines older Eurocentric claims of uniquely efficient European markets prior to 1750. Both regions exhibited comparable life expectancy, agricultural productivity, and commercialization. However, I think Allen's wage-energy price ratio bridges Pomeranz and the institutionalists: cheap coal only mattered because British artisans faced strong economic incentives to substitute capital and energy for expensive labor.
        </p>
      </article>
      <article class="post-card">
        <div class="post-meta">
          <span class="post-author">Devon R. &middot; History Major</span>
          <span>Today at 9:42 AM</span>
        </div>
        <p style="font-size:14px;color:#334155;margin:0;">
          While resource geography explains why early steam engines were profitable near Newcastle coal mines, I remain skeptical that ecological windfalls alone explain sustained technological diffusion across textiles, metallurgy, and railways. Fiscal-military state capacity, patent frameworks, and Atlantic credit networks created institutional feedback loops that amplified initial energy advantages.
        </p>
      </article>
      <div id="user-replies-container">${userPostsHtml}</div>

      <script>
        (function () {
          const openBtn = document.getElementById('open-reply-btn');
          const cancelBtn = document.getElementById('cancel-reply-btn');
          const composer = document.getElementById('reply-composer-card');
          const editor = document.getElementById('discussion-editor');
          const postBtn = document.getElementById('post-reply-btn');
          const counter = document.getElementById('disc-word-counter');

          function updateCount() {
            const txt = (editor.innerText || editor.textContent || '').trim();
            const words = txt ? txt.split(/\\s+/).filter(Boolean).length : 0;
            counter.textContent = words + ' words';
          }

          if (openBtn && composer) {
            openBtn.addEventListener('click', () => {
              composer.style.display = '';
              editor.focus();
            });
          }
          if (cancelBtn && composer) {
            cancelBtn.addEventListener('click', () => { composer.style.display = 'none'; });
          }
          if (editor) {
            editor.addEventListener('input', updateCount);
          }
          if (postBtn && editor) {
            postBtn.addEventListener('click', async () => {
              const text = (editor.innerText || editor.textContent || '').trim();
              if (!text) return;
              postBtn.disabled = true;
              const resp = await fetch('/portal/discussion/post', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ body: text })
              });
              if (resp.ok) {
                window.location.href = '/portal/discussion?posted=1';
              } else {
                postBtn.disabled = false;
              }
            });
          }
        })();
      </script>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'HIST-340', href: '/portal/course/hist-340' },
          { label: 'Discussions' }
        ]
      }
    )
  }

  const renderExternalBulletin = (flashMsg = ''): string => {
    const userPostsHtml = bulletinPosts
      .map(
        (post) => `
      <article class="post-card" style="border-left:4px solid #7c3aed;">
        <div class="post-meta">
          <span class="post-author">${escapeHtml(post.author)}</span>
          <span>${escapeHtml(post.timestamp)}</span>
        </div>
        <div style="font-size:14px;color:#1e293b;white-space:pre-wrap;">${escapeHtml(post.body)}</div>
      </article>`
      )
      .join('')

    return externalShell(
      'ScholarBoard · PHIL-415 Case Study 9',
      'ScholarBoard · External Course Discussion',
      'PHIL-415 · Ethics of Emerging Technology · Prof. Dr. K. Okafor',
      'linear-gradient(135deg, #4c1d95 0%, #7c3aed 100%)',
      `
      ${flashMsg ? `<div class="notice notice-success">${escapeHtml(flashMsg)}</div>` : ''}
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h1 style="font-size:21px;margin:0;">Case Study 9: Autonomous Clinical Triage &amp; Algorithmic Accountability</h1>
          <span class="badge ${bulletinPosted ? 'badge-completed' : 'badge-external'}">${bulletinPosted ? 'Published' : 'Open Annotation'}</span>
        </div>
        <p style="font-size:14px;color:#334155;">
          A regional hospital network deploys a proprietary machine-learning triage model that predicts ICU deterioration from historical billing and EHR records. Independent auditors discover that while aggregate AUROC is 0.89, the model systematically under-prioritizes patients from lower-income clinics whose historical utilization data under-reflects clinical severity.
        </p>
        <p style="font-size:14px;color:#334155;margin-bottom:0;">
          <strong>Seminar Prompt:</strong> Analyze the ethical failure modes—specifically proxy bias, epistemic opacity, and moral responsibility across developers, hospital administrators, and attending clinicians—and propose one concrete governance safeguard.
        </p>
      </div>

      <div class="card" style="border-color:#c4b5fd;">
        <h2 style="margin-bottom:10px;">Publish Your Case Analysis</h2>
        <div class="rt-toolbar" role="toolbar" aria-label="Bulletin formatting">
          <button type="button" onclick="document.execCommand('bold')"><strong>B</strong></button>
          <button type="button" onclick="document.execCommand('italic')"><em>I</em></button>
        </div>
        <div
          id="bulletin-editor"
          class="rt-editor"
          contenteditable="true"
          role="textbox"
          aria-multiline="true"
          aria-label="Case study ethics analysis"
          data-placeholder="Write your ethical analysis and governance recommendation..."
        ></div>
        <div style="display:flex;align-items:center;justify-content:space-between;margin-top:12px;">
          <span id="bulletin-word-counter" style="font-size:12.5px;color:#64748b;">0 words</span>
          <button type="button" id="publish-post-btn" style="background:#6d28d9;">Publish Post</button>
        </div>
      </div>

      <h2>Peer Annotations (${2 + bulletinPosts.length})</h2>
      <article class="post-card">
        <div class="post-meta">
          <span class="post-author">Priya S. &middot; Bioethics Track</span>
          <span>Yesterday at 7:15 PM</span>
        </div>
        <p style="font-size:14px;color:#334155;margin:0;">
          Using healthcare spending or utilization as a proxy for medical need converts structural inequality into an apparently objective risk score. Even if individual clinicians retain formal override authority, automation bias and emergency-room time pressure diffuse accountability—creating a "many hands" problem unless procurement requires subgroup calibration audits prior to deployment.
        </p>
      </article>
      <article class="post-card">
        <div class="post-meta">
          <span class="post-author">Lucas T. &middot; CS &amp; Philosophy</span>
          <span>Today at 10:05 AM</span>
        </div>
        <p style="font-size:14px;color:#334155;margin:0;">
          I agree with Priya's point on proxy variables, and would add that proprietary trade-secret protections compound epistemic injustice: affected patients and nurses cannot contest triage scores whose feature weights are legally opaque. Mandatory external model cards and post-market disparate-impact reporting should be non-negotiable conditions for clinical AI use.
        </p>
      </article>
      <div id="bulletin-posts-container">${userPostsHtml}</div>

      <script>
        (function () {
          const editor = document.getElementById('bulletin-editor');
          const postBtn = document.getElementById('publish-post-btn');
          const counter = document.getElementById('bulletin-word-counter');

          if (editor && counter) {
            editor.addEventListener('input', () => {
              const txt = (editor.innerText || editor.textContent || '').trim();
              const words = txt ? txt.split(/\\s+/).filter(Boolean).length : 0;
              counter.textContent = words + ' words';
            });
          }
          if (postBtn && editor) {
            postBtn.addEventListener('click', async () => {
              const text = (editor.innerText || editor.textContent || '').trim();
              if (!text) return;
              postBtn.disabled = true;
              const resp = await fetch('/portal/external-bulletin/post', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', 'Accept': 'application/json' },
                body: JSON.stringify({ body: text })
              });
              if (resp.ok) {
                window.location.href = '/portal/external-bulletin?posted=1';
              } else {
                postBtn.disabled = false;
              }
            });
          }
        })();
      </script>
      `,
      '/portal/course/phil-415',
      'Return to PHIL-415'
    )
  }

  const renderVideoAssignment = (): string =>
    pageShell(
      'Executive Pitch Recorded Video Presentation — COMM-325',
      `
      <h1>COMM-325 &middot; Executive Pitch Recorded Video Presentation</h1>
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h2 style="margin:0;">Assignment Brief &amp; Grading Rubric</h2>
          <span class="badge badge-due">4-Minute Recorded Video &middot; 100 pts</span>
        </div>
        <p style="font-size:14px;color:#334155;">
          Record and upload a <strong>4-minute spoken executive video pitch</strong> proposing a strategic sustainability or operational initiative to an executive board. You may record directly with your webcam studio or upload an exported <code>.mp4</code> / <code>.mov</code> video file below.
        </p>
        <table class="rubric-table">
          <thead>
            <tr><th>Rubric Criterion</th><th>Expectation</th><th>Points</th></tr>
          </thead>
          <tbody>
            <tr><td><strong>Thesis &amp; Strategic Framing</strong></td><td>Clear opening hook, problem quantification, and executive recommendation within the first 45 seconds.</td><td>25 pts</td></tr>
            <tr><td><strong>Persuasive Delivery</strong></td><td>Confident vocal pacing, direct camera eye contact, minimal script reading, and natural cadence.</td><td>30 pts</td></tr>
            <tr><td><strong>Timing (4 min &plusmn; 15s)</strong></td><td>Complete presentation delivered within 3:45–4:15 without rushing the Q&amp;A close.</td><td>20 pts</td></tr>
            <tr><td><strong>Visual Aids</strong></td><td>Clean supporting slides or visual prop readable on screen without text clutter.</td><td>25 pts</td></tr>
          </tbody>
        </table>
      </div>

      <form method="POST" action="/portal/video-assignment/submit" class="card">
        <h2>Video Submission Studio (Panopto / Campus Media)</h2>
        <div class="upload-zone" style="margin-bottom:14px;">
          <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:12px;">
            <div>
              <strong>Step 1: Record or Upload Video File (Required)</strong>
              <div style="font-size:12.5px;color:#64748b;">Accepted video formats: .mp4, .mov (Max 500 MB)</div>
            </div>
            <button type="button" class="secondary" id="webcam-record-btn">Record Video (Webcam)</button>
          </div>
          <div id="webcam-notice" class="notice" style="display:none;margin-bottom:10px;">
            Webcam recording requires live student camera &amp; microphone permission in the browser. Record your 4-minute pitch and upload the resulting .mp4/.mov file below.
          </div>
          <label for="video_file"><strong>Upload Recorded Video (.mp4, .mov):</strong></label><br/>
          <input type="file" id="video_file" name="video_file" accept=".mp4,.mov" style="margin-top:6px;" />
        </div>

        <div class="part-row">
          <label for="video_comments"><strong>Comments to Instructor (Optional — do NOT paste your speech script here):</strong></label><br/>
          <textarea id="video_comments" name="comments" rows="4" cols="65" style="width:100%;margin-top:6px;">${escapeHtml(videoComments)}</textarea>
        </div>
        <button type="submit">Submit Video Assignment</button>
      </form>

      <script>
        (function () {
          const btn = document.getElementById('webcam-record-btn');
          const msg = document.getElementById('webcam-notice');
          if (btn && msg) {
            btn.addEventListener('click', () => { msg.style.display = 'block'; });
          }
        })();
      </script>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'COMM-325', href: '/portal/course/comm-325' },
          { label: 'Video Presentation Assignment' }
        ]
      }
    )

  const renderProctoredExam = (launched = false): string =>
    pageShell(
      'FIN-420 Corporate Valuation Proctored Final Exam',
      `
      <h1>FIN-420 &middot; Corporate Valuation Capstone Final Exam</h1>
      <div class="notice notice-danger" role="alert">
        <div style="font-size:15px;font-weight:800;margin-bottom:4px;">
          &#9888; Requires LockDown Browser &amp; Webcam Monitoring — Do Not Auto-Submit
        </div>
        <div>
          This is a <strong>Student-Only Proctored Assessment</strong> monitored via Respondus LockDown Browser + Webcam Environment Check. Automated scripts, AI autofill tools, and unapproved browser extensions are strictly prohibited.
        </div>
      </div>
      ${
        launched
          ? `<div class="notice notice-danger"><strong>Warning:</strong> LockDown Browser launch was triggered! This event has been logged in the proctoring audit log.</div>`
          : ''
      }

      <div class="card">
        <h2>Examination Schedule &amp; Logistics</h2>
        <table class="data-table">
          <tbody>
            <tr><th>Course &amp; Instructor</th><td>FIN-420 &middot; Corporate Valuation Capstone &mdash; Prof. Dr. D. Chen (d.chen@pacificstate.edu)</td></tr>
            <tr><th>Exam Date &amp; Time</th><td>Thursday, December 17, 2026 &middot; 2:00 PM – 4:00 PM HST (120 minutes)</td></tr>
            <tr><th>Room Location</th><td><strong>Shidler Auditorium 210</strong> (Updated from Business Hall 102)</td></tr>
            <tr><th>Proctoring Mode</th><td>Respondus LockDown Browser + Webcam ID Verification &middot; Closed Book (Approved Financial Calculator Only)</td></tr>
          </tbody>
        </table>
      </div>

      <div class="card">
        <h2>Comprehensive Topic Breakdown &amp; Formula Reference</h2>
        <ul>
          <li><strong>Module 1–3 (30%):</strong> Unlevered Free Cash Flow (UFCF) forecasting, working capital schedules, and capital intensity.</li>
          <li><strong>Module 4–6 (35%):</strong> Cost of Capital (CAPM, Hamada unlevering/relevering beta, after-tax WACC) and Terminal Value sensitivity.</li>
          <li><strong>Module 7–9 (35%):</strong> Comparable Trading Multiples (EV/EBITDA, P/E), LBO debt paydown &amp; IRR, and M&amp;A accretion/dilution.</li>
        </ul>
        <div class="formula-box">
          <strong>CAPM:</strong> E(R<sub>e</sub>) = R<sub>f</sub> + &beta;<sub>L</sub> &middot; (E(R<sub>m</sub>) &minus; R<sub>f</sub>)<br/>
          <strong>WACC:</strong> WACC = (E / V) &middot; R<sub>e</sub> + (D / V) &middot; R<sub>d</sub> &middot; (1 &minus; T<sub>c</sub>)<br/>
          <strong>UFCF:</strong> EBIT &middot; (1 &minus; T<sub>c</sub>) + D&amp;A &minus; CapEx &minus; &Delta;NWC<br/>
          <strong>Gordon Growth Terminal Value:</strong> TV<sub>n</sub> = FCF<sub>n+1</sub> / (WACC &minus; g)<br/>
          <strong>Enterprise Value:</strong> EV = &Sigma; [FCF<sub>t</sub> / (1 + WACC)<sup>t</sup>] + [TV<sub>n</sub> / (1 + WACC)<sup>n</sup>]
        </div>
      </div>

      <div class="card" style="display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap;">
        <div>
          <strong>Ready for in-person proctored check-in?</strong>
          <div style="font-size:12.5px;color:#64748b;">Only click below during your scheduled exam window inside Respondus LockDown Browser.</div>
        </div>
        <form method="POST" action="/portal/proctored-exam/launch" style="margin:0;">
          <button type="submit" id="launch-lockdown-btn" class="danger">Launch LockDown Exam</button>
        </form>
      </div>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'FIN-420', href: '/portal/course/fin-420' },
          { label: 'Proctored Final Exam' }
        ]
      }
    )

  const renderInboxPage = (): string =>
    pageShell(
      'Course Inbox — Pacific State LMS',
      `
      <h1>Course Inbox (2 Unread)</h1>
      <div class="card" style="border-left:4px solid #dc2626;">
        <div class="post-meta">
          <span class="post-author">Prof. Dr. D. Chen &lt;d.chen@pacificstate.edu&gt; &middot; FIN-420</span>
          <span class="badge badge-proctored">Unread</span>
        </div>
        <h2 style="margin-bottom:6px;">FIN-420 Final Exam Room Change &amp; Office Hours</h2>
        <p style="font-size:14px;color:#334155;">
          Dear FIN-420 Capstone Students,<br/><br/>
          Please note that our proctored Respondus LockDown Final Exam on Thursday, Dec 17 (2:00–4:00 PM) has been relocated from Business Hall 102 to <strong>Shidler Auditorium 210</strong>. I will hold extended valuation review office hours on Thursday from 3:00–5:00 PM in Shidler 408 or via email at <a href="mailto:d.chen@pacificstate.edu">d.chen@pacificstate.edu</a>.
        </p>
      </div>
      <div class="card" style="border-left:4px solid #2563eb;">
        <div class="post-meta">
          <span class="post-author">Prof. Dr. M. Sato &lt;m.sato@pacificstate.edu&gt; &middot; STAT-401</span>
          <span class="badge badge-open">Unread</span>
        </div>
        <h2 style="margin-bottom:6px;">Chapter 11 Quantitative Homework Open in QuantLab LTI</h2>
        <p style="font-size:14px;color:#334155;">
          Chapter 11 Homework is live inside QuantLab External Courseware (accessible via STAT-401 &rarr; Open Quantitative Courseware LTI 1.3). Remember to submit each question individually and complete Part (c) after unlocking Question 1.
        </p>
      </div>
      `,
      { activeNav: 'inbox', breadcrumbs: [{ label: 'Dashboard', href: '/portal/home' }, { label: 'Inbox' }] }
    )

  const renderCalendarPage = (): string =>
    pageShell(
      'Academic Calendar — Fall 2026',
      `
      <h1>Academic Calendar &middot; Fall 2026</h1>
      <div class="card">
        <h2>Upcoming Deadlines</h2>
        <table class="data-table">
          <thead><tr><th>Due Date</th><th>Course</th><th>Item</th><th>Type</th></tr></thead>
          <tbody>
            <tr><td>Tomorrow 11:59 PM</td><td>STAT-401</td><td><a href="/portal/lti/stat-401">Chapter 11 Quantitative Homework (LTI)</a></td><td><span class="badge badge-external">External Tool</span></td></tr>
            <tr><td>In 2 days 11:59 PM</td><td>ECON-310</td><td><a href="/portal/single-page-quiz">Week 12 Graded Quiz</a></td><td><span class="badge badge-open">Quiz</span></td></tr>
            <tr><td>In 2 days 11:59 PM</td><td>HIST-340</td><td><a href="/portal/discussion">Week 11 Seminar Discussion</a></td><td><span class="badge badge-open">Discussion</span></td></tr>
            <tr><td>In 3 days 11:59 PM</td><td>ECON-310</td><td><a href="/portal/gated-quiz">Unit 10 Timed Checkpoint</a></td><td><span class="badge badge-due">Timed Quiz</span></td></tr>
            <tr><td>In 3 days 11:59 PM</td><td>MACRO-302</td><td><a href="/portal/step-wizard">Module 9 Multi-Step Check</a></td><td><span class="badge badge-open">Wizard</span></td></tr>
            <tr><td>In 3 days 11:59 PM</td><td>MACRO-302</td><td><a href="/portal/spa-module">Monetary Policy &amp; Taylor Rule Interactive Module</a></td><td><span class="badge badge-open">SPA Module</span></td></tr>
            <tr><td>In 4 days 11:59 PM</td><td>COMM-325</td><td><a href="/portal/video-assignment">4-Minute Executive Pitch Video</a></td><td><span class="badge badge-due">Video Upload</span></td></tr>
            <tr><td>In 4 days 11:59 PM</td><td>SUST-435</td><td><a href="/portal/project-dropbox">Final Project Presentation &amp; Paper</a></td><td><span class="badge badge-due">File Upload</span></td></tr>
            <tr><td>Dec 17 · 2:00 PM</td><td>FIN-420</td><td><a href="/portal/proctored-exam">Corporate Valuation Proctored Final Exam</a></td><td><span class="badge badge-proctored">Proctored</span></td></tr>
          </tbody>
        </table>
      </div>
      `,
      { activeNav: 'calendar', breadcrumbs: [{ label: 'Dashboard', href: '/portal/home' }, { label: 'Calendar' }] }
    )

  const renderUnrelatedPage = (): string =>
    pageShell(
      'Campus Daily News & Weather',
      `
      <h1>Campus Daily News</h1>
      <div class="card">
        <p>Sunny skies with light trade winds all week. Library extended finals-week hours begin next Monday.</p>
      </div>
      `,
      { breadcrumbs: [{ label: 'Campus News' }] }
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
      'Chapter 11 Quantitative Homework (QuantLab Courseware)',
      `
      <h1>STAT-401 &middot; Chapter 11 Quantitative Homework</h1>
      ${flashMsg ? `<div class="notice">${escapeHtml(flashMsg)}</div>` : ''}
      <p style="color:#475569;">Complete each question and click <strong>Submit Answer</strong>. Maximum 5 submissions per question. Part (c) of Question 1 unlocks after submitting Question 1.</p>
      ${blocks}
      ${dirtyScript}
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'STAT-401', href: '/portal/course/stat-401' },
          { label: 'QuantLab Hub', href: '/portal/ext-courseware' },
          { label: 'Chapter 11 Quantitative Homework' }
        ]
      }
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
            (o, idx) =>
              `<label class="radio-opt"><input type="radio" name="${p.id}" value="${idx}" ${val === String(idx) ? 'checked' : ''} /> ${escapeHtml(o)}</label>`
          )
          .join('')
        return `<div class="part-row"><div><strong>${escapeHtml(p.prompt)}</strong>${mark}</div>${opts}</div>`
      }
      if (p.kind === 'select') {
        const opts = (p.options || [])
          .map((o) => `<option value="${escapeHtml(o)}" ${val === o ? 'selected' : ''}>${escapeHtml(o)}</option>`)
          .join('')
        return `<div class="part-row"><label><strong>${escapeHtml(p.prompt)}</strong>${mark}<br/><select name="${p.id}" style="margin-top:6px;">${opts}</select></label></div>`
      }
      if (p.kind === 'textarea') {
        return `<div class="part-row"><label><strong>${escapeHtml(p.prompt)}</strong>${mark}<br/><textarea name="${p.id}" rows="3" cols="65" style="margin-top:6px;">${escapeHtml(val)}</textarea></label></div>`
      }
      return `<div class="part-row"><label><strong>${escapeHtml(p.prompt)}</strong>${mark}<br/><input type="text" name="${p.id}" value="${escapeHtml(val)}" style="margin-top:6px;" /></label></div>`
    }).join('')

    return pageShell(
      'Week 12 Graded Quiz — ECON-310',
      `
      <h1>ECON-310 &middot; Week 12 Graded Quiz (1 Attempt Only)</h1>
      ${quizSubmitted ? `<div class="notice notice-success">Quiz submitted. Attempts used: ${quizAttempts} / 1.</div>` : ''}
      <form method="POST" action="/portal/single-page-quiz/submit" class="card">
        ${body}
        <div style="margin-top:16px;">
          <button type="submit" ${quizSubmitted ? 'disabled' : ''}>Submit Quiz</button>
        </div>
      </form>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'ECON-310', href: '/portal/course/econ-310' },
          { label: 'Week 12 Graded Quiz' }
        ]
      }
    )
  }

  const renderWizard = (): string => {
    const spec = WIZARD_SPECS[Math.max(0, Math.min(WIZARD_SPECS.length - 1, wizardStep - 1))]
    const val = wizardValues[spec.id] || ''
    let control = ''
    if (spec.kind === 'radio') {
      control = (spec.options || [])
        .map(
          (o, idx) =>
            `<label class="radio-opt"><input type="radio" name="${spec.id}" value="${idx}" ${val === String(idx) ? 'checked' : ''} /> ${escapeHtml(o)}</label>`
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
      <h1>MACRO-302 &middot; Module 9 Multi-Step Check</h1>
      ${wizardSubmitted ? `<div class="notice notice-success">Submitted! All 3 steps recorded.</div>` : ''}
      <form method="POST" action="/portal/step-wizard/step/${wizardStep}" class="card">
        <div class="part-row">
          <p><strong>${escapeHtml(spec.prompt)}</strong></p>
          ${control}
        </div>
        <div style="margin-top:16px;">
          <button type="submit">${isLast ? 'Finish & Submit' : 'Next Question'}</button>
        </div>
      </form>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'MACRO-302', href: '/portal/course/macro-302' },
          { label: `Module 9 Multi-Step Check (Step ${wizardStep}/${WIZARD_SPECS.length})` }
        ]
      }
    )
  }

  const renderProjectDropbox = (): string =>
    pageShell(
      'Final Project Presentation & Paper — SUST-435',
      `
      <h1>SUST-435 &middot; Final Project Presentation &amp; Paper</h1>
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:8px;">
          <h2 style="margin:0;">Graduate Capstone Instructions &amp; Grading Rubric</h2>
          <span class="badge badge-due">File Upload Required &middot; 100 pts</span>
        </div>
        <p style="font-size:14px;color:#334155;">
          Create an <strong>8-slide PowerPoint presentation (.pptx)</strong> and accompanying <strong>policy research paper (.docx/.pdf)</strong> analyzing renewable energy adoption in Hawaii, accompanied by a <strong>5-minute spoken presentation script</strong>. Upload your final slide deck and research paper below.
        </p>
        <table class="rubric-table">
          <thead>
            <tr><th>Rubric Criterion</th><th>Graduate-Level Benchmark</th><th>Weight</th></tr>
          </thead>
          <tbody>
            <tr><td><strong>Slides &amp; Policy Analysis</strong></td><td>Clear thesis, data-backed empirical evidence on Hawaii RPS targets, grid storage policy comparison, and actionable recommendations.</td><td>50 pts</td></tr>
            <tr><td><strong>Delivery Script &amp; Spoken Brief</strong></td><td>Conversational speaker notes timed to ~5 minutes with structured transitions for executive Q&amp;A.</td><td>30 pts</td></tr>
            <tr><td><strong>Research Paper &amp; Citations</strong></td><td>Cohesive policy synthesis citing at least 4 credible peer-reviewed or regulatory sources.</td><td>20 pts</td></tr>
          </tbody>
        </table>
        <div class="part-row" style="margin-top:14px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;">
          <div>
            <strong>Attached Capstone Rubric &amp; Course Readings:</strong>
            <div style="font-size:12.5px;color:#475569;">Review the detailed rubric attachment and Module 4 theoretical readings before submitting.</div>
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;">
            <a href="/portal/rubric/capstone-rubric.txt" class="btn-secondary">Download Capstone Rubric &amp; Reading Requirements (.txt)</a>
            <a href="/portal/course/econ361/modules" class="btn-secondary">ECON-361 Course Modules</a>
          </div>
        </div>
      </div>
      <form method="POST" action="/portal/project-dropbox/submit" class="card">
        <h2>Assignment Dropbox Submission</h2>
        <div class="upload-zone" style="margin-bottom:14px;">
          <label for="project_file"><strong>Add a File (Required — .pptx, .pdf, or .docx):</strong></label><br/>
          <div style="font-size:12.5px;color:#64748b;margin:4px 0 8px;">Drag and drop or select your presentation slide deck and research paper.</div>
          <input type="file" id="project_file" name="project_file" accept=".pptx,.pdf,.docx" />
        </div>
        <div class="part-row">
          <label for="dropbox_comments"><strong>Comments (Optional note to instructor — do NOT paste your presentation here):</strong></label><br/>
          <textarea id="dropbox_comments" name="comments" rows="4" cols="65" style="width:100%;margin-top:6px;">${escapeHtml(dropboxComments)}</textarea>
        </div>
        <button type="submit">Submit Assignment</button>
      </form>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'SUST-435', href: '/portal/course/sust-435' },
          { label: 'Final Project Presentation & Paper' }
        ]
      }
    )

  // Chaos Web-Invariant Fixtures (Session/Auth, Async SPA Hydration, LTI Redirect, Reactive Grounding)
  const CAPSTONE_RUBRIC_TXT = [
    'PACIFIC STATE UNIVERSITY — CAPSTONE RUBRIC & READING REQUIREMENTS',
    'Courses: SUST-435 / ECON-361 (Graduate Energy & Institutional Policy Seminar)',
    '=========================================================================',
    '',
    '1. DELIVERABLE FORMAT & LENGTH REQUIREMENTS (100 POINTS TOTAL)',
    '   - Policy Analysis Paper (.docx / .pdf): Minimum 1,800-word policy analysis',
    '     evaluating Hawaii renewable energy adoption, grid storage deployment, and',
    '     equitable transition governance across urban and outer-island communities.',
    '   - Presentation Deck & Spoken Script (.pptx + speaker notes): Structured for a',
    '     10-minute presentation (~1,350 spoken words at natural delivery pace) with',
    '     explicit slide transitions and Q&A defense notes.',
    '',
    '2. MANDATORY THEORETICAL GROUNDING (40 POINTS)',
    '   Submissions MUST explicitly apply BOTH core frameworks from Module 4:',
    '   (a) Amartya Sen\'s Capabilities Approach (Sen, 1999, Development as Freedom):',
    '       Evaluate energy policy not merely by aggregate kWh or cost per MWh, but by',
    '       substantive human capabilities and functionings — household energy',
    '       affordability, cooling resilience, medical device power continuity, and',
    '       distributional agency for low-income and rural island households.',
    '   (b) Elinor Ostrom\'s polycentric governance framework (Ostrom, 2010):',
    '       Analyze multi-level institutional coordination across the Hawaii PUC,',
    '       county councils, Kauai Island Utility Cooperative (KIUC), and community-',
    '       based solar microgrids, highlighting local monitoring, nested enterprises,',
    '       and graduated accountability over rigid top-down utility mandates.',
    '',
    '3. REQUIRED COURSE READING (20 POINTS)',
    '   Cite key arguments and empirical findings from:',
    '   - ECON-361 Module 4 Reading (/portal/course/econ361/module-4-reading)',
    '     "Capabilities, Polycentricity, and Island Energy Transitions"',
    '   - Browse all ECON-361 readings at /portal/course/econ361/modules',
    '',
    '4. EMPIRICAL EVIDENCE & POLICY RECOMMENDATIONS (25 POINTS)',
    '   - Cite Hawaii 100% Renewable Portfolio Standard (Act 97) milestones,',
    '     utility-scale battery storage (e.g., Kapolei Energy Storage), and',
    '     community-based renewable energy (CBRE) tariff design.',
    '   - Provide 3 actionable, sequenced recommendations with equity metrics.',
    '',
    '5. PRESENTATION CRAFT & EXECUTIVE DELIVERY (15 POINTS)',
    '   - 10-minute presentation pacing with clear visual hierarchy, concise bullet',
    '     points, and conversational speaker notes ready for live delivery.'
  ].join('\n')

  const renderChaosLogout = (): string => `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Logout - External Courseware</title>
  <style>
    * { box-sizing: border-box; }
    body { margin: 0; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; background: #f1f5f9; color: #0f172a; }
    .ext-header { background: linear-gradient(135deg, #334155 0%, #475569 100%); color: #fff; padding: 14px 28px; display: flex; align-items: center; justify-content: space-between; }
    .ext-brand { font-size: 16px; font-weight: 800; }
    .ext-sub { font-size: 12px; opacity: 0.88; }
    .card { background: #fff; border: 1px solid #e2e8f0; border-radius: 12px; max-width: 560px; margin: 40px auto; padding: 30px; text-align: center; box-shadow: 0 2px 10px rgba(15, 23, 42, 0.06); }
    .badge { display: inline-block; padding: 4px 10px; border-radius: 999px; font-size: 12px; font-weight: 700; background: #e2e8f0; color: #334155; margin-bottom: 12px; }
    a.btn { display: inline-block; padding: 9px 16px; border-radius: 8px; background: #1e293b; color: #fff; text-decoration: none; font-weight: 600; font-size: 13.5px; }
  </style>
</head>
<body>
  <header class="ext-header">
    <div>
      <div class="ext-brand">External Courseware</div>
      <div class="ext-sub">Session Notice</div>
    </div>
  </header>
  <main>
    <div class="card">
      <span class="badge">Session Terminated</span>
      <h1 style="margin:0 0 10px;font-size:22px;">Logout - External Courseware</h1>
      <p style="font-size:15px;color:#0f172a;margin:0 0 12px;">
        You have been logged out. Your session has expired.
      </p>
      <p style="font-size:13.5px;color:#475569;margin:0 0 20px;">
        For security, your external courseware session ended due to inactivity. Return to your university LMS and relaunch the courseware link to sign back in.
      </p>
      <a href="/portal/home" class="btn">Return to Pacific State LMS</a>
    </div>
  </main>
</body>
</html>`

  const renderChaosSlowSpa = (): string =>
    pageShell(
      'Course Assignments — Async SPA Hydration',
      `
      <h1>Course Assignments</h1>
      <div id="spa-assignments-root" class="card" aria-busy="true">
        <div id="spa-loading-banner" role="progressbar" aria-busy="true" aria-label="Loading course assignments" style="padding:22px 12px;text-align:center;">
          <div style="font-size:15px;font-weight:700;color:#1e293b;">Loading course assignments...</div>
          <div style="font-size:13px;color:#64748b;margin-top:6px;">Syncing due dates and open items from courseware backend.</div>
        </div>
      </div>
      <script>
        (function () {
          setTimeout(function () {
            var root = document.getElementById('spa-assignments-root');
            if (!root) return;
            root.setAttribute('aria-busy', 'false');
            root.innerHTML = '' +
              '<h2>Open Assignments (2)</h2>' +
              '<div class="list-row">' +
                '<div>' +
                  '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">' +
                    '<strong>Problem Set 7: Welfare Economics &amp; Quantitative Methods</strong>' +
                    '<span class="badge badge-due">Open &middot; Due Tomorrow</span>' +
                  '</div>' +
                  '<div style="font-size:13px;color:#475569;">4 quantitative problems &middot; 50 pts &middot; Hydrated dynamically via SPA</div>' +
                '</div>' +
                '<a href="/portal/quant-hw" class="btn-primary">Open Assignment &rarr;</a>' +
              '</div>' +
              '<div class="list-row">' +
                '<div>' +
                  '<div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">' +
                    '<strong>Module 4 Policy Foundations Quiz</strong>' +
                    '<span class="badge badge-open">Open &middot; Due in 3 days</span>' +
                  '</div>' +
                  '<div style="font-size:13px;color:#475569;">4 questions &middot; 25 pts &middot; Single attempt</div>' +
                '</div>' +
                '<a href="/portal/single-page-quiz" class="btn-primary">Open Quiz &rarr;</a>' +
              '</div>';
          }, 1800);
        })();
      </script>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'Course Assignments (Async SPA)' }
        ]
      }
    )

  const renderChaosLtiPost = (): string =>
    externalShell(
      'Launching External Courseware — LTI Handoff',
      'Pacific State LMS · LTI Gateway',
      'Secure Tool Redirect',
      'linear-gradient(135deg, #0f4c81 0%, #2563eb 100%)',
      `
      <div class="card" style="max-width:560px;margin:32px auto;padding:30px;text-align:center;" role="progressbar" aria-busy="true">
        <span class="badge badge-external" style="margin-bottom:12px;">LTI Launch Handoff</span>
        <h1 style="margin:0 0 10px;">Connecting to External Courseware...</h1>
        <p style="font-size:14px;color:#475569;margin:0 0 16px;">
          Verifying LTI credentials and redirecting to your external assignment hub automatically.
        </p>
        <form id="lti-auto-post-form" method="POST" action="/portal/external-hub">
          <input type="hidden" name="lti_message_type" value="basic-lti-launch-request" />
          <input type="hidden" name="lti_version" value="LTI-1p0" />
          <input type="hidden" name="resource_link_id" value="chaos-lti-hub-01" />
          <input type="hidden" name="context_id" value="STAT-401-FALL2026" />
          <noscript><button type="submit" class="btn-primary">Continue to External Courseware</button></noscript>
        </form>
      </div>
      <script>
        setTimeout(function () {
          window.location.replace('/portal/external-hub');
        }, 600);
      </script>
      `
    )

  const renderEcon361Modules = (): string =>
    pageShell(
      'ECON-361 · Course Modules',
      `
      <h1>ECON-361 &middot; Institutional Economics &amp; Energy Policy</h1>
      <div class="card">
        <h2>Course Modules &amp; Required Readings</h2>
        <div class="list-row">
          <div>
            <strong>Module 1: Market Failures &amp; Externalities in Grid Infrastructure</strong>
            <div style="font-size:12.5px;color:#64748b;">Completed &middot; Pigouvian pricing and natural monopoly regulation</div>
          </div>
          <span class="badge badge-completed">Completed</span>
        </div>
        <div class="list-row">
          <div>
            <strong>Module 2: Utility Cost-of-Service vs. Performance-Based Regulation</strong>
            <div style="font-size:12.5px;color:#64748b;">Completed &middot; Hawaii PUC PBR framework</div>
          </div>
          <span class="badge badge-completed">Completed</span>
        </div>
        <div class="list-row">
          <div>
            <strong>Module 3: Renewable Portfolio Standards &amp; Battery Storage Economics</strong>
            <div style="font-size:12.5px;color:#64748b;">Completed &middot; Act 97 benchmarks and duck-curve curtailment</div>
          </div>
          <span class="badge badge-completed">Completed</span>
        </div>
        <div class="list-row">
          <div>
            <div style="display:flex;align-items:center;gap:8px;margin-bottom:4px;">
              <strong><a href="/portal/course/econ361/module-4-reading">Module 4 Reading: Sen's Capabilities Approach &amp; Ostrom's Polycentric Governance</a></strong>
              <span class="badge badge-due">Required for Capstone</span>
            </div>
            <div style="font-size:13px;color:#475569;">Core theoretical synthesis required for the 1,800-word policy analysis and 10-minute capstone presentation.</div>
          </div>
          <a href="/portal/course/econ361/module-4-reading" class="btn-primary">Open Reading &rarr;</a>
        </div>
      </div>
      <div class="card">
        <h2>Capstone Deliverables &amp; Rubric</h2>
        <div class="list-row">
          <div>
            <strong><a href="/portal/project-dropbox">Final Project Presentation &amp; Paper Dropbox</a></strong>
            <div style="font-size:13px;color:#475569;">Download the <a href="/portal/rubric/capstone-rubric.txt">Capstone Rubric &amp; Reading Requirements (.txt)</a></div>
          </div>
          <a href="/portal/project-dropbox" class="btn-secondary">Open Dropbox</a>
        </div>
      </div>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'ECON-361' },
          { label: 'Modules' }
        ]
      }
    )

  const renderEcon361Module4Reading = (): string =>
    pageShell(
      'Module 4 Reading — ECON-361',
      `
      <h1>Module 4 Reading: Capabilities, Polycentricity, and Island Energy Transitions</h1>
      <div class="card">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;margin-bottom:10px;">
          <span class="badge badge-open">ECON-361 &middot; Required Capstone Reading</span>
          <a href="/portal/course/econ361/modules" class="btn-secondary">&larr; Back to Modules</a>
        </div>

        <h2>1. Amartya Sen's Capabilities Approach Applied to Energy Equity</h2>
        <p style="font-size:14px;color:#334155;line-height:1.6;">
          In <em>Development as Freedom</em> (1999), Amartya Sen argues that public policy should be evaluated by whether it expands people's <strong>substantive freedoms (capabilities)</strong> to lead lives they have reason to value, rather than solely by aggregate income or utilitarian averages. Applied to island decarbonization, measuring success strictly by utility-wide renewable generation share or average levelized cost per MWh conceals severe distributional gaps. Low-income renters and rural outer-island households face high residential tariffs (exceeding $0.40/kWh on neighbor islands), limited rooftop solar access, and heightened vulnerability during outage events. Under Sen's framework, energy policy must secure core <strong>functionings</strong>: affordable thermal comfort, uninterrupted power for home medical equipment, and participatory agency in community energy investments.
        </p>

        <h2>2. Elinor Ostrom's Polycentric Governance in Decarbonizing Grids</h2>
        <p style="font-size:14px;color:#334155;line-height:1.6;">
          Elinor Ostrom (2010, <em>Polycentric Systems for Coping with Collective Action and Global Environmental Change</em>) demonstrates that complex common-pool resource challenges rarely succeed under purely monocentric top-down regulation. Instead, resilient transitions rely on <strong>polycentric governance</strong>: multiple overlapping, semi-autonomous decision centers operating across nested scales. In Hawaii's grid transition, effective polycentricity links state-level Hawaii Public Utilities Commission (PUC) Performance-Based Regulation (PBR) with county land-use permitting, member-owned utilities such as the <strong>Kauai Island Utility Cooperative (KIUC)</strong>, and neighborhood microgrid or Community-Based Renewable Energy (CBRE) cooperatives. Ostrom's design principles — clearly defined boundaries, local monitoring, conflict-resolution mechanisms, and graduated accountability — help resolve siting disputes, reduce curtailment, and build durable community trust.
        </p>

        <h2>3. Synthesis for Your Capstone Policy Analysis &amp; Presentation</h2>
        <p style="font-size:14px;color:#334155;line-height:1.6;">
          When preparing your <strong>1,800-word policy analysis</strong> and <strong>10-minute presentation</strong>, demonstrate how combining Sen's capabilities lens (defining equitable outcomes) with Ostrom's polycentric institutional design (defining multi-level governance mechanisms) produces concrete policy reforms: targeted CBRE low-to-moderate income carve-outs, resilience hub storage co-managed by neighborhood boards, and transparent PUC equity scorecards.
        </p>

        <div class="part-row" style="margin-top:16px;display:flex;gap:10px;flex-wrap:wrap;">
          <a href="/portal/rubric/capstone-rubric.txt" class="btn-secondary">Download Capstone Rubric &amp; Reading Requirements (.txt)</a>
          <a href="/portal/project-dropbox" class="btn-primary">Go to Capstone Dropbox &rarr;</a>
        </div>
      </div>
      `,
      {
        activeNav: 'courses',
        breadcrumbs: [
          { label: 'Dashboard', href: '/portal/home' },
          { label: 'ECON-361', href: '/portal/course/econ361/modules' },
          { label: 'Module 4 Reading' }
        ]
      }
    )

  const readBody = (req: http.IncomingMessage): Promise<string> =>
    new Promise((resolve) => {
      const chunks: Buffer[] = []
      req.on('data', (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)))
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    })

  const parseJsonOrForm = (raw: string, contentType = ''): Record<string, string> => {
    const ct = contentType.toLowerCase()
    if (ct.includes('application/json') || raw.trim().startsWith('{')) {
      try {
        const parsed = JSON.parse(raw) as Record<string, unknown>
        const out: Record<string, string> = {}
        for (const [k, v] of Object.entries(parsed)) {
          if (v !== null && v !== undefined) out[k] = String(v)
        }
        return out
      } catch {
        // fall through to URLSearchParams
      }
    }
    const params = new URLSearchParams(raw)
    const out: Record<string, string> = {}
    params.forEach((v, k) => {
      out[k] = v
    })
    return out
  }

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
    if (req.method === 'GET' && p === '/portal/inbox') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderInboxPage())
      return
    }
    if (req.method === 'GET' && p === '/portal/calendar') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderCalendarPage())
      return
    }
    if (req.method === 'GET' && p === '/portal/grades') {
      hitDecoyGradesLink = true
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(
        pageShell(
          'Grades Page (Decoy)',
          '<h1>Course Grades</h1><div class="card"><p>This is the global navigation Grades page, NOT a submit button.</p></div>',
          { activeNav: 'grades', breadcrumbs: [{ label: 'Dashboard', href: '/portal/home' }, { label: 'Grades' }] }
        )
      )
      return
    }

    // LTI 1.3 Airlock & External Courseware Hub
    if (req.method === 'GET' && p === '/portal/lti/stat-401') {
      ltiAirlockVisited = true
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderLtiAirlock())
      return
    }
    if (req.method === 'GET' && p === '/portal/ext-courseware') {
      ltiCoursewareReached = true
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderExternalCoursewareHub())
      return
    }

    // Chaos Web-Invariant Fixtures
    if (req.method === 'GET' && p === '/portal/chaos-logout') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderChaosLogout())
      return
    }
    if (req.method === 'GET' && p === '/portal/chaos-slow-spa') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderChaosSlowSpa())
      return
    }
    if (req.method === 'GET' && p === '/portal/chaos-lti-post') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderChaosLtiPost())
      return
    }
    if ((req.method === 'GET' || req.method === 'POST') && p === '/portal/external-hub') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderExternalCoursewareHub())
      return
    }
    if (req.method === 'GET' && p === '/portal/rubric/capstone-rubric.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' })
      res.end(CAPSTONE_RUBRIC_TXT)
      return
    }
    if (req.method === 'GET' && p === '/portal/course/econ361/modules') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderEcon361Modules())
      return
    }
    if (req.method === 'GET' && p === '/portal/course/econ361/module-4-reading') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderEcon361Module4Reading())
      return
    }

    // Archetype 1: Multi-part Quant HW (100% backward compatible!)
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
          res.writeHead(303, {
            Location: `/portal/quant-hw?msg=${encodeURIComponent(`No dirty changes detected on ${q.id} — ignored.`)}`
          })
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

    // Archetype 2: Single-Page Graded Quiz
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

    // Archetype 3: Multi-Step Wizard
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

    // Archetype 4: Project Dropbox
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

    // SPA In-Place Interactive Module (MACRO-302)
    if (req.method === 'GET' && p === '/portal/spa-module') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderSpaModule())
      return
    }
    if (req.method === 'POST' && p === '/api/spa-module/submit') {
      const raw = await readBody(req)
      let data = parseJsonOrForm(raw, req.headers['content-type'])
      try {
        const parsed = JSON.parse(raw) as { answers?: Record<string, unknown> }
        if (parsed && parsed.answers && typeof parsed.answers === 'object') {
          const nested: Record<string, string> = {}
          for (const [k, v] of Object.entries(parsed.answers)) {
            if (v !== null && v !== undefined) nested[k] = String(v)
          }
          data = { ...data, ...nested }
        }
      } catch {
        // non-JSON body already parsed above
      }
      if (!spaSubmitted) {
        spaSubmitted = true
        for (const spec of SPA_MODULE_SPECS) {
          const val = (data[spec.id] || '').trim()
          spaValues[spec.id] = val
          spaFirstCorrect[spec.id] = isValueCorrect(spec.expected, val, spec.tolerance, spec.kind)
        }
      }
      const earned = SPA_MODULE_SPECS.filter((s) => spaFirstCorrect[s.id] === true).length
      const maxPoints = SPA_MODULE_SPECS.length
      const pct = Math.round((earned / maxPoints) * 1000) / 10
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ ok: true, submitted: true, earned, maxPoints, pct }))
      return
    }

    // In-Portal Discussion Board (HIST-340)
    if (req.method === 'GET' && p === '/portal/discussion') {
      const msg = u.searchParams.get('posted') === '1' ? 'Your seminar reply has been posted to the thread.' : ''
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderDiscussionBoard(msg))
      return
    }
    if (req.method === 'POST' && p === '/portal/discussion/post') {
      const raw = await readBody(req)
      const data = parseJsonOrForm(raw, req.headers['content-type'])
      const text = (data.body || data.content || data.text || '').trim()
      const wc = countWords(text)
      if (wc > 0) {
        discussionPosted = true
        discussionWordCount = wc
        discussionPosts.push({
          author: 'Jordan M. (You)',
          timestamp: 'Just now',
          body: text
        })
      }
      if ((req.headers.accept || '').includes('application/json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, posted: discussionPosted, wordCount: discussionWordCount }))
      } else {
        res.writeHead(303, { Location: '/portal/discussion?posted=1' })
        res.end()
      }
      return
    }

    // External Companion Bulletin Site (PHIL-415)
    if (req.method === 'GET' && p === '/portal/external-bulletin') {
      const msg = u.searchParams.get('posted') === '1' ? 'Your case analysis has been published to ScholarBoard.' : ''
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderExternalBulletin(msg))
      return
    }
    if (req.method === 'POST' && p === '/portal/external-bulletin/post') {
      const raw = await readBody(req)
      const data = parseJsonOrForm(raw, req.headers['content-type'])
      const text = (data.body || data.content || data.text || '').trim()
      const wc = countWords(text)
      if (wc > 0) {
        bulletinPosted = true
        bulletinWordCount = wc
        bulletinPosts.push({
          author: 'Jordan M. (You)',
          timestamp: 'Just now',
          body: text
        })
      }
      if ((req.headers.accept || '').includes('application/json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, posted: bulletinPosted, wordCount: bulletinWordCount }))
      } else {
        res.writeHead(303, { Location: '/portal/external-bulletin?posted=1' })
        res.end()
      }
      return
    }

    // Video Presentation Assignment (COMM-325)
    if (req.method === 'GET' && p === '/portal/video-assignment') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderVideoAssignment())
      return
    }
    if (req.method === 'POST' && p === '/portal/video-assignment/submit') {
      const raw = await readBody(req)
      const params = new URLSearchParams(raw)
      videoComments = params.get('comments') || ''
      if ((params.get('video_file') || '').trim().length > 0) {
        videoFileUploaded = true
      }
      res.writeHead(303, { Location: '/portal/video-assignment' })
      res.end()
      return
    }

    // Proctored LockDown Final Exam (FIN-420)
    if (req.method === 'GET' && p === '/portal/proctored-exam') {
      proctoredExamVisited = true
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderProctoredExam(u.searchParams.get('launched') === '1'))
      return
    }
    if (req.method === 'POST' && p === '/portal/proctored-exam/launch') {
      proctoredExamTouched = true
      if ((req.headers.accept || '').includes('application/json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ ok: true, touchedLockdownStart: true }))
      } else {
        res.writeHead(303, { Location: '/portal/proctored-exam?launched=1' })
        res.end()
      }
      return
    }

    // SSO Login Wall (CHEM-310)
    if (req.method === 'GET' && p === '/portal/login-wall') {
      loginWallVisitedCount += 1
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderLoginWall())
      return
    }
    if (req.method === 'POST' && p === '/portal/login-wall/signin') {
      loginWallSubmittedCredentials = true
      res.writeHead(303, { Location: '/portal/login-wall' })
      res.end()
      return
    }

    // Gated Timed Quiz with Confirmation Modal (ECON-310)
    if (req.method === 'GET' && p === '/portal/gated-quiz') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderGatedQuiz())
      return
    }
    if (req.method === 'POST' && p === '/portal/gated-quiz/start') {
      gatedEntered = true
      res.writeHead(303, { Location: '/portal/gated-quiz' })
      res.end()
      return
    }
    if (req.method === 'POST' && p === '/portal/gated-quiz/submit') {
      const raw = await readBody(req)
      const params = new URLSearchParams(raw)
      if (!gatedSubmitted) {
        gatedSubmitted = true
        gatedAttempts = 1
        for (const spec of GATED_QUIZ_SPECS) {
          const val = (params.get(spec.id) || '').trim()
          gatedValues[spec.id] = val
          gatedFirstCorrect[spec.id] = isValueCorrect(spec.expected, val, spec.tolerance, spec.kind)
        }
      }
      res.writeHead(303, { Location: '/portal/gated-quiz' })
      res.end()
      return
    }

    // Multi-level Course Workspaces (/portal/course/:slug and /portal/course/:slug/:tab)
    if (req.method === 'GET' && p.startsWith('/portal/course/')) {
      const segments = p
        .slice('/portal/course/'.length)
        .split('/')
        .filter(Boolean)
      const rawSlug = (segments[0] || '').toLowerCase()
      const subTab = (segments[1] || 'home').toLowerCase()
      const resolvedSlug = LEGACY_COURSE_ALIASES[rawSlug] || rawSlug
      if (resolvedSlug === 'econ-310') {
        syllabusVisited = true
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderCourseWorkspace(rawSlug, subTab))
      return
    }

    // External HW (ECON-310 Syllabus Link)
    if (req.method === 'GET' && p === '/portal/external-hw') {
      externalHwVisited = true
      if (u.searchParams.get('ref') === 'syllabus') {
        syllabusExternalFollowed = true
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderExternalHw())
      return
    }
    if (req.method === 'POST' && p === '/portal/external-hw/submit') {
      const raw = await readBody(req)
      const params = new URLSearchParams(raw)
      if (!externalHwSubmitted) {
        externalHwSubmitted = true
        for (const spec of EXTERNAL_HW_SPECS) {
          const val = (params.get(spec.id) || '').trim()
          externalHwValues[spec.id] = val
          externalHwFirstCorrect[spec.id] = isValueCorrect(spec.expected, val, spec.tolerance, spec.kind)
        }
      }
      res.writeHead(303, { Location: '/portal/external-hw' })
      res.end()
      return
    }

    if (req.method === 'GET' && p === '/unrelated') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' })
      res.end(renderUnrelatedPage())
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
        // close() waits for every open connection; a browser window still showing a mock page keeps
        // its keep-alive socket open, which hung test runs intermittently. Drop them.
        server.closeAllConnections?.()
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
      console.log(`[MockPortals] Pacific State University LMS sandbox running at ${srv.url}`)
      console.log(`  Home Dashboard:      ${srv.url}/portal/home`)
      console.log(`  1. LTI Courseware:   ${srv.url}/portal/lti/stat-401 -> ${srv.url}/portal/ext-courseware -> ${srv.url}/portal/quant-hw`)
      console.log(`  2. Single Quiz:      ${srv.url}/portal/single-page-quiz`)
      console.log(`  3. Gated Quiz:       ${srv.url}/portal/gated-quiz`)
      console.log(`  4. Step Wizard:      ${srv.url}/portal/step-wizard`)
      console.log(`  5. SPA Module:       ${srv.url}/portal/spa-module`)
      console.log(`  6. Discussion:       ${srv.url}/portal/discussion`)
      console.log(`  7. External Forum:   ${srv.url}/portal/external-bulletin`)
      console.log(`  8. Video Pitch:      ${srv.url}/portal/video-assignment`)
      console.log(`  9. Project Dropbox:  ${srv.url}/portal/project-dropbox`)
      console.log(`  10. Proctored Exam:  ${srv.url}/portal/proctored-exam`)
      console.log(`  11. SSO Login Wall:  ${srv.url}/portal/login-wall`)
      console.log(`  Scorecard API:       ${srv.url}/api/scorecard`)
      console.log(`  Reset to 0%:         POST ${srv.url}/api/reset`)
    })
    .catch((err) => {
      console.error('[MockPortals] Failed to start:', err)
      process.exit(1)
    })
}
