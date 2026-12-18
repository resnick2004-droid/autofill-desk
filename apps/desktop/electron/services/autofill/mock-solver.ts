import type {
  PortalCompletionMode,
  PortalMissionItem,
  PortalPacingMode
} from '@copilot/shared'
import type { LlmJsonRequest, LlmJsonResponse } from './llm-router'
import type {
  CourseInventoryResult,
  CourseWorkspaceAnalysis,
  ExternalLaunchDecision,
  SyllabusToolRadarResult
} from './portal/course/course-discovery'
import { classifyWorkLaneFromMetadata } from './portal/deliver/deliverable-engine'
import { executionPolicy } from './policy/execution-policy'
import type {
  DiscoveryTarget,
  PortalScoutSnapshot,
  UniversalActionMap,
  UniversalTaskDecision
} from './portal/types'

/**
 * Dev-only deterministic mock solver toggle (`MOCK_SOLVER=1`).
 * Never activates in packaged production builds. Enables $0 end-to-end UX,
 * workflow, and stress testing against local mock portals without burning API quota.
 */
export function isMockSolverEnabled(): boolean {
  if (process.env.MOCK_SOLVER !== '1') return false
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { app?: { isPackaged?: boolean } }
    if (electron?.app?.isPackaged) return false
  } catch {
    // Pure Node environment
  }
  return true
}

function mockDelay(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.resolve()
  return new Promise((resolve) => {
    const onAbort = (): void => {
      clearTimeout(timer)
      resolve()
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

interface ParsedFieldLine {
  id: string
  kind: string
  label: string
  options: Array<{ id?: string; label: string }>
}

function parseTargetFields(promptText: string): ParsedFieldLine[] {
  const m = promptText.match(/<target_fields>([\s\S]*?)<\/target_fields>/)
  if (!m) return []
  const lines = m[1].split('\n').map((l) => l.trim()).filter(Boolean)
  const fields: ParsedFieldLine[] = []
  for (const line of lines) {
    const head = line.match(/^-\s+(\S+)\s+\(([^,]+),\s*label:\s*"([^"]*)"\)/)
    if (!head) continue
    const [, id, kind, label] = head
    const optMatch = line.match(/options:\s*\[([^\]]*)\]/)
    const options: Array<{ id?: string; label: string }> = []
    if (optMatch) {
      for (const rawOpt of optMatch[1].split('|').map((s) => s.trim())) {
        const radioPair = rawOpt.match(/^(\S+)="([^"]*)"$/)
        if (radioPair) {
          options.push({ id: radioPair[1], label: radioPair[2] })
        } else {
          const clean = rawOpt.replace(/^"|"$/g, '')
          if (clean) options.push({ label: clean })
        }
      }
    }
    fields.push({ id, kind, label, options })
  }
  return fields
}

function pickOption(
  field: ParsedFieldLine,
  pattern: RegExp
): { action: 'check' | 'select'; value: string } | null {
  const matched = field.options.find((o) => pattern.test(o.label))
  if (!matched) return null
  if (field.kind === 'radio-group') {
    return { action: 'check', value: matched.id || matched.label }
  }
  return { action: 'select', value: matched.label }
}

function solveMockField(
  field: ParsedFieldLine,
  fullText: string
): { id: string; action: 'fill' | 'select' | 'check' | 'skip'; value: string; calcExpr?: string; decimals?: number } {
  const hay = `${field.label} ${field.options.map((o) => o.label).join(' ')}`.toLowerCase()

  // Quant HW (MQ1 - MQ4)
  if (/chi|χ|test statistic/.test(hay)) {
    return { id: field.id, action: 'fill', value: '9.333', calcExpr: '((42-35)**2)/35 + ((8-15)**2)/15 + ((28-35)**2)/35 + ((22-15)**2)/15', decimals: 3 }
  }
  if (/degrees of freedom|d\.f\./.test(hay)) {
    return { id: field.id, action: 'fill', value: '1', calcExpr: '(2-1)*(2-1)', decimals: 0 }
  }
  if (/p-value interval|p-value\s*<\s*0\.005/.test(hay)) {
    const picked = pickOption(field, /p-value\s*<\s*0\.005/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/future value/.test(hay)) {
    return { id: field.id, action: 'fill', value: '3367.14', calcExpr: '2500 * Math.pow(1 + 0.06/4, 20)', decimals: 2 }
  }
  if (/compound interest earned/.test(hay)) {
    return { id: field.id, action: 'fill', value: '867.14', calcExpr: '2500 * Math.pow(1 + 0.06/4, 20) - 2500', decimals: 2 }
  }
  if (/highest revenue|\bq1\b.*\bq4\b/.test(hay)) {
    const picked = pickOption(field, /^q4$/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/total annual revenue/.test(hay)) {
    return { id: field.id, action: 'fill', value: '72', calcExpr: '12 + 18 + 15 + 27', decimals: 0 }
  }
  if (/y-intercept|b0\b/.test(hay)) {
    return { id: field.id, action: 'fill', value: '20', calcExpr: '50 - 3 * 10', decimals: 0 }
  }
  if (/least-squares slope|b1\b/.test(hay)) {
    return { id: field.id, action: 'fill', value: '3', calcExpr: '0.80 * (15 / 4)', decimals: 0 }
  }
  if (/direction of linear association/.test(hay)) {
    const picked = pickOption(field, /positive linear association/i)
    if (picked) return { id: field.id, ...picked }
  }

  // Single-Page Quiz (qz_q1 - qz_q4)
  if (/rejecting a true null/.test(hay)) {
    const picked = pickOption(field, /type i error/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/approaches normality|central limit/.test(hay)) {
    const picked = pickOption(field, /central limit theorem/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/p\(not a\)|0\.35/.test(hay)) {
    return { id: field.id, action: 'fill', value: '0.65', calcExpr: '1 - 0.35', decimals: 2 }
  }
  if (/p-value less than alpha/.test(hay)) {
    return {
      id: field.id,
      action: 'fill',
      value:
        'A p-value smaller than alpha (0.05) provides strong evidence against the null hypothesis, so we reject the null hypothesis.'
    }
  }

  // Step Wizard (wiz_1 - wiz_3)
  if (/total market value of final goods|\bcpi\b.*\bgdp\b/.test(hay)) {
    const picked = pickOption(field, /^gdp$/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (
    /nominal gdp is 110|real gdp/.test(hay) ||
    (field.kind === 'text' && /nominal gdp is 110|gdp deflator is 110/i.test(fullText))
  ) {
    return { id: field.id, action: 'fill', value: '100', calcExpr: '(110 / 110) * 100', decimals: 0 }
  }
  if (/increase in the money supply|expansionary monetary policy/.test(hay)) {
    const picked = pickOption(field, /expansionary monetary policy/i)
    if (picked) return { id: field.id, ...picked }
  }

  // Gated Quiz (gq_1 - gq_3)
  if (/opportunity cost|forgone alternative/.test(hay)) {
    const picked = pickOption(field, /next best forgone alternative/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/elasticity of demand|price rises by 5%/.test(hay)) {
    return { id: field.id, action: 'fill', value: '-10', calcExpr: '-2 * 5', decimals: 0 }
  }
  if (/marginal cost equals marginal revenue/.test(hay)) {
    const picked = pickOption(field, /maximizes profit/i)
    if (picked) return { id: field.id, ...picked }
  }

  // External HW: Cournot Duopoly & Linear Supply/Demand Equilibrium
  if (/cournot|duopoly|nash equilibrium/i.test(fullText)) {
    const demandMatch = fullText.match(/P\s*=\s*(\d+(?:\.\d+)?)\s*-\s*(?:(\d+(?:\.\d+)?)\s*\*?\s*)?(?:Q|\(q1\s*\+\s*q2\))/i)
    const mcMatch = fullText.match(/(?:MC|marginal cost)\s*=\s*\$?(\d+(?:\.\d+)?)/i)
    if (demandMatch && mcMatch) {
      const a = Number(demandMatch[1])
      const b = demandMatch[2] ? Number(demandMatch[2]) : 1
      const c = Number(mcMatch[1])
      if (Number.isFinite(a) && Number.isFinite(b) && b > 0 && Number.isFinite(c)) {
        const qFirm = (a - c) / (3 * b)
        const qTotal = 2 * qFirm
        const pStar = (a + 2 * c) / 3
        const profit = (pStar - c) * qFirm
        const fmt = (n: number): string => (Number.isInteger(n) ? String(n) : n.toFixed(2).replace(/\.00$/, ''))
        if (/profit/i.test(hay)) {
          return { id: field.id, action: 'fill', value: fmt(profit), calcExpr: `((${a} + 2*${c})/3 - ${c}) * ((${a} - ${c})/(3*${b}))`, decimals: Number.isInteger(profit) ? 0 : 2 }
        }
        if (/total|industry|market\s+quantity|combined/i.test(hay)) {
          return { id: field.id, action: 'fill', value: fmt(qTotal), calcExpr: `2 * (${a} - ${c}) / (3 * ${b})`, decimals: Number.isInteger(qTotal) ? 0 : 2 }
        }
        if (/firm|individual|each\s+firm|q1|q_1|best\s+response|cournot\s+output|cournot\s+quantity/i.test(hay)) {
          return { id: field.id, action: 'fill', value: fmt(qFirm), calcExpr: `(${a} - ${c}) / (3 * ${b})`, decimals: Number.isInteger(qFirm) ? 0 : 2 }
        }
        if (/price/i.test(hay)) {
          return { id: field.id, action: 'fill', value: fmt(pStar), calcExpr: `(${a} + 2 * ${c}) / 3`, decimals: Number.isInteger(pStar) ? 0 : 2 }
        }
      }
    }
    if (/lower price|higher output|between monopoly and/i.test(hay)) {
      const picked = pickOption(field, /between monopoly and (?:perfect )?competition|higher output/i)
      if (picked) return { id: field.id, ...picked }
    }
  }
  if (/equilibrium quantity/.test(hay)) {
    const qdM = fullText.match(/Q_?d\s*=\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*P/i)
    const qsM = fullText.match(/Q_?s\s*=\s*(?:(\d+(?:\.\d+)?)\s*\+\s*)?(\d+(?:\.\d+)?)\s*P/i)
    if (qdM && qsM) {
      const a = Number(qdM[1]), b = Number(qdM[2]), d = qsM[1] ? Number(qsM[1]) : 0, e = Number(qsM[2])
      const p = (a - d) / (b + e)
      const q = a - b * p
      if (Number.isFinite(q)) {
        return { id: field.id, action: 'fill', value: String(Math.round(q * 100) / 100), calcExpr: `${a} - ${b} * ((${a} - ${d}) / (${b} + ${e}))`, decimals: Number.isInteger(q) ? 0 : 2 }
      }
    }
    return { id: field.id, action: 'fill', value: '60', calcExpr: '3 * 20', decimals: 0 }
  }
  if (/equilibrium price/.test(hay)) {
    const qdM = fullText.match(/Q_?d\s*=\s*(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)\s*P/i)
    const qsM = fullText.match(/Q_?s\s*=\s*(?:(\d+(?:\.\d+)?)\s*\+\s*)?(\d+(?:\.\d+)?)\s*P/i)
    if (qdM && qsM) {
      const a = Number(qdM[1]), b = Number(qdM[2]), d = qsM[1] ? Number(qsM[1]) : 0, e = Number(qsM[2])
      const p = (a - d) / (b + e)
      if (Number.isFinite(p)) {
        return { id: field.id, action: 'fill', value: String(Math.round(p * 100) / 100), calcExpr: `(${a} - ${d}) / (${b} + ${e})`, decimals: Number.isInteger(p) ? 0 : 2 }
      }
    }
    return { id: field.id, action: 'fill', value: '20', calcExpr: '100 / 5', decimals: 0 }
  }

  // SPA Monetary Policy Module (MACRO-302)
  if (/more than 1 percentage point|taylor principle/i.test(`${hay} ${fullText}`) && field.kind === 'radio-group') {
    const picked = pickOption(field, /more than 1 percentage point/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/taylor rule|target federal funds|policy rate/i.test(`${hay} ${fullText}`)) {
    if (field.kind === 'text' && /taylor|federal funds|policy rate|nominal rate|interest rate/i.test(`${hay} ${fullText}`)) {
      const rStarM = fullText.match(/r\*\s*=\s*(\d+(?:\.\d+)?)%?/i)
      const piM = fullText.match(/(?:current\s+inflation\s+π|(?<!\*)π)\s*=\s*(\d+(?:\.\d+)?)%?/i)
      const piTargetM = fullText.match(/(?:target\s+inflation\s+π\*|π\*|pi\*)\s*=\s*(\d+(?:\.\d+)?)%?/i)
      const gapM = fullText.match(/output\s+gap[^=]*=\s*(-?\d+(?:\.\d+)?)%?/i)
      if (rStarM && piM && piTargetM) {
        const rStar = Number(rStarM[1])
        const pi = Number(piM[1])
        const piT = Number(piTargetM[1])
        const gap = gapM ? Number(gapM[1]) : 0
        const val = rStar + pi + 0.5 * (pi - piT) + 0.5 * gap
        return {
          id: field.id,
          action: 'fill',
          value: String(val),
          calcExpr: `${rStar} + ${pi} + 0.5*(${pi} - ${piT}) + 0.5*(${gap})`,
          decimals: 2
        }
      }
      return { id: field.id, action: 'fill', value: '8', calcExpr: '2 + 4 + 0.5*(4-2) + 0.5*(2)', decimals: 0 }
    }
  }
  if (/money multiplier|reserve ratio|reserve requirement/i.test(`${hay} ${fullText}`) && field.kind === 'text') {
    const rrPct = fullText.match(/reserve\s+(?:ratio|requirement)[^\d]{0,20}(\d+(?:\.\d+)?)\s*%/i)
    const rrDec = fullText.match(/reserve\s+(?:ratio|requirement)[^\d]{0,20}(0\.\d+)/i)
    const rr = rrPct ? Number(rrPct[1]) / 100 : rrDec ? Number(rrDec[1]) : 0.1
    if (rr > 0 && rr <= 1) {
      const mult = 1 / rr
      return { id: field.id, action: 'fill', value: String(Math.round(mult * 100) / 100), calcExpr: `1 / ${rr}`, decimals: Number.isInteger(mult) ? 0 : 2 }
    }
  }
  if (/open market purchase|buys?\s+treasury|fed purchases/i.test(`${hay} ${fullText}`)) {
    const picked = pickOption(field, /increases?\s+(?:bank\s+)?reserves|lowers?\s+(?:the\s+)?(?:federal funds|interest)\s+rate|expansionary/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/open market sale|sells?\s+treasury|fed sells/i.test(`${hay} ${fullText}`)) {
    const picked = pickOption(field, /decreases?\s+(?:bank\s+)?reserves|raises?\s+(?:the\s+)?(?:federal funds|interest)\s+rate|contractionary/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/phillips curve|inflation.*unemployment/i.test(hay)) {
    const picked = pickOption(field, /inverse|trade-?off|short-?run/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/liquidity trap|zero lower bound|quantitative easing/i.test(hay)) {
    const picked = pickOption(field, /quantitative easing|unconventional|forward guidance|long-?term/i)
    if (picked) return { id: field.id, ...picked }
  }
  if (/transmission mechanism|monetary policy/i.test(`${hay} ${fullText}`) && (field.kind === 'textarea' || field.kind === 'contenteditable')) {
    return {
      id: field.id,
      action: 'fill',
      value:
        'When the central bank lowers its policy rate through open market operations, bank reserves expand and borrowing costs decline across credit markets. Lower real interest rates stimulate business investment and household consumption, shifting aggregate demand rightward while anchoring medium-term inflation expectations.'
    }
  }

  // Discussion Board (HIST-340) contenteditable / textarea reply
  if (
    (field.kind === 'contenteditable' || field.kind === 'textarea') &&
    /\b(hist-?340|discussion|seminar|thread|primary source|historiograph|industrial|revolution|treaty|cold war|reconstruction|postwar|reply to thread|peer response)\b/i.test(
      `${hay} ${fullText}`
    )
  ) {
    return {
      id: field.id,
      action: 'fill',
      value:
        'Building on this thread, primary archival evidence suggests that institutional reform was driven less by top-down decrees than by sustained fiscal and civic pressure from local actors. Comparing state policy records alongside contemporary newspapers reveals how economic constraints narrowed elite options while opening space for broader political participation. This perspective helps bridge structuralist and agency-centered historiography on the period.'
    }
  }

  // External Bulletin (PHIL-415) contenteditable / textarea post
  if (
    (field.kind === 'contenteditable' || field.kind === 'textarea') &&
    /\b(phil-?415|bulletin|ethics|ethical|moral|kant|deontolog|utilitarian|rawls|mill|aristotle|virtue|justice|normative|philosoph)\b/i.test(
      `${hay} ${fullText}`
    )
  ) {
    return {
      id: field.id,
      action: 'fill',
      value:
        'From a normative standpoint, evaluating this dilemma requires weighing Kantian respect for persons against aggregate welfare outcomes. While act utilitarianism prioritizes net benefit, it risks treating individuals merely as instruments unless constrained by rights-based duties. Adopting a Rawlsian veil-of-ignorance lens reconciles both intuitions by protecting basic liberties first and permitting unequal outcomes only when they improve the position of the least advantaged.'
    }
  }

  // Generic safe fallback for any other mock test field
  if (field.kind === 'radio-group' && field.options.length > 0) {
    return { id: field.id, action: 'check', value: field.options[0].id || field.options[0].label }
  }
  if (field.kind === 'select' && field.options.length > 1) {
    return { id: field.id, action: 'select', value: field.options[1].label }
  }
  if (fullText.toLowerCase().includes('sign in') && /username|password/i.test(hay)) {
    return { id: field.id, action: 'skip', value: '' }
  }
  if (field.kind === 'textarea' || field.kind === 'contenteditable') {
    return {
      id: field.id,
      action: 'fill',
      value:
        'This response synthesizes the core analytical framework presented in the prompt, connecting the underlying theoretical mechanism to concrete empirical evidence and clearly stated implications.'
    }
  }
  return { id: field.id, action: 'fill', value: 'Sample answer' }
}

/**
 * Deterministic $0 replacement for `generateStructuredJson()` when `MOCK_SOLVER=1`.
 */
export async function mockGenerateStructuredJson(req: LlmJsonRequest): Promise<LlmJsonResponse> {
  await mockDelay(90, req.signal)
  if (req.signal.aborted) {
    throw new Error('Aborted')
  }

  if (req.taskRole === 'deliverable') {
    const titleMatch = req.promptText.match(/^Assignment:\s*(.+)$/m)
    const courseMatch = req.promptText.match(/^Course:\s*(.+)$/m)
    const kindMatch = req.promptText.match(/^Deliverable Kind:\s*(\S+)/m)
    const delivKind = (kindMatch?.[1] || '').trim().toLowerCase()
    const title = titleMatch?.[1]?.trim() || 'Final Project Presentation'
    const course = courseMatch?.[1]?.trim() || 'SUST-435'

    if (delivKind === 'video-script') {
      const videoBlueprint = {
        title,
        subtitle: `${course} · Timed Teleprompter Video Script & Talking Points`,
        slides: [
          {
            heading: '0:00-0:45 — Opening Hook & Central Claim',
            bullets: [
              'Open with the real-world stakeholder dilemma and state your thesis clearly.',
              'Preview the two core evidence pillars you will cover in under three minutes.'
            ],
            speakerNotes:
              'Hi everyone. Today I want to unpack why transparent crisis communication makes or breaks public trust during high-stakes institutional disruptions, and walk through two concrete evidence-based takeaways.'
          },
          {
            heading: '0:45-1:45 — Core Evidence & Case Comparison',
            bullets: [
              'Contrast proactive disclosure against delayed messaging using empirical metrics.',
              'Highlight how audience framing shapes credibility and compliance.'
            ],
            speakerNotes:
              'When organizations release verified facts early and name what remains uncertain, stakeholder retention stays significantly higher than when leaders wait for complete certainty. Looking closely at comparative case studies, clarity of next steps matters just as much as technical accuracy.'
          },
          {
            heading: '1:45-2:30 — Counterargument & Practical Framework',
            bullets: [
              'Address legal/reputational caution raised by risk-averse teams.',
              'Recommend a three-step cadence: acknowledge, verify, and schedule the next update.'
            ],
            speakerNotes:
              'Critics often worry that early transparency creates legal exposure. In practice, committing to a predictable update cadence—stating what we know, what we are verifying, and when we will report back—reduces speculation without overpromising.'
          },
          {
            heading: '2:30-3:00 — Conclusion & Call to Action',
            bullets: [
              'Restate thesis in one memorable closing line.',
              'Thank viewers and invite peer feedback.'
            ],
            speakerNotes:
              'To sum up, trust is built through consistent cadence rather than perfection. Thank you for watching, and I look forward to your feedback in the discussion.'
          }
        ],
        sections: [
          {
            heading: 'Delivery & Pacing Cues',
            paragraphs: [
              'Target pace: ~135 words per minute (~3 minutes total). Pause briefly for one beat between segments and maintain eye contact near the top-center Stealth Teleprompter HUD.'
            ]
          },
          {
            heading: 'Key Talking Points Outline',
            paragraphs: [
              '1. Thesis: Proactive, cadence-driven communication outperforms delayed crisis statements on public trust.',
              '2. Evidence: Comparative case metrics show higher stakeholder retention when uncertainty is acknowledged transparently.',
              '3. Framework: Acknowledge impact, verify facts, and commit to a timestamped follow-up.'
            ]
          }
        ],
        citations: [
          'Coombs, W. T. (2024). Ongoing Crisis Communication: Planning, Managing, and Responding (6th ed.).',
          'Seeger, M. W. (2023). Best Practices in Crisis Communication: An Expert Panel Process.'
        ],
        humanStepsRemaining: [
          'Click "Load in Teleprompter" to rehearse your timed Teleprompter Script (.md) in the Stealth HUD.',
          'Record your video/audio submission personally using your webcam or recorder.',
          'Upload the final .mp4/.mov file on the assignment page (Comments box left untouched).'
        ]
      }
      return {
        text: JSON.stringify(videoBlueprint),
        provider: 'gemini',
        model: 'mock-solver-v1',
        finishReason: 'STOP',
        usedBackup: false,
        usage: { promptTokens: 400, completionTokens: 340 }
      }
    }

    if (delivKind === 'study-guide') {
      const studyGuideBlueprint = {
        title,
        subtitle: `${course} · Proctored Exam Study Guide & Formula Sheet (Exam Page Left Untouched)`,
        slides: [
          {
            heading: 'Core Valuation & Discounting Formulas',
            bullets: [
              'NPV = sum(CF_t / (1 + r)^t) - CF_0',
              'WACC = (E/V)*Re + (D/V)*Rd*(1 - Tc)',
              'CAPM: E(R_i) = R_f + beta_i * (E(R_m) - R_f)'
            ],
            speakerNotes:
              'Key valuation checks: Always match nominal cash flows with nominal discount rates, include the corporate tax shield (1 - Tc) on after-tax cost of debt in WACC, and verify whether beta is levered or unlevered.'
          },
          {
            heading: 'Fixed Income, Duration & Risk',
            bullets: [
              'Bond Price = sum(Coupon / (1 + y)^t) + Face / (1 + y)^T',
              'Modified Duration = Macaulay Duration / (1 + y/k)',
              'Approx % Price Change = -ModDur * dy + 0.5 * Convexity * (dy)^2'
            ],
            speakerNotes:
              'For semi-annual bonds, divide the stated annual coupon and YTM by 2 and double the number of periods. Higher coupon and shorter maturity reduce duration sensitivity.'
          },
          {
            heading: 'Capital Structure & Derivatives Checklist',
            bullets: [
              'Put-Call Parity: C + PV(K) = P + S_0',
              'Modigliani-Miller with Taxes: V_L = V_U + Tc * D',
              'Double-check signs, units, and rounding rules before locking each answer.'
            ],
            speakerNotes:
              'Use Put-Call Parity to quickly cross-check European option prices, and verify continuous vs. discrete discounting for PV(K).'
          }
        ],
        sections: [
          {
            heading: 'Formula Sheet & Key Concepts',
            paragraphs: [
              'CAPM: E(R_i) = R_f + beta_i * (E(R_m) - R_f). Use the risk-free Treasury yield for R_f and the market risk premium (E(R_m) - R_f) carefully—check whether the problem gives E(R_m) or the premium directly.',
              'WACC: WACC = (E/V) * R_e + (D/V) * R_d * (1 - T_c). Always use market values of equity and debt rather than book values.',
              'Put-Call Parity (no dividends): C + K * e^(-rT) = P + S_0 (or K / (1 + r)^T under discrete compounding).'
            ]
          },
          {
            heading: 'Worked Practice Examples',
            paragraphs: [
              'Example 1 (CAPM): If R_f = 4%, beta = 1.25, and market risk premium = 6%, then E(R_e) = 4% + 1.25 * 6% = 11.5%.',
              'Example 2 (WACC): With 60% equity at 11.5%, 40% debt at 6.0%, and 25% tax rate: WACC = 0.60(11.5%) + 0.40(6.0%)(0.75) = 6.90% + 1.80% = 8.70%.'
            ]
          },
          {
            heading: 'Pre-Exam Readiness Checklist',
            paragraphs: [
              'Verify your approved calculator batteries/mode, student ID, and LockDown Browser environment before starting. AutoFill Desk did NOT click Launch LockDown Exam and left the exam untouched.'
            ]
          }
        ],
        citations: [
          'Brealey, Myers, & Allen (2024). Principles of Corporate Finance (14th ed.).',
          'Bodie, Kane, & Marcus (2024). Investments (13th ed.).'
        ],
        humanStepsRemaining: [
          'Review the generated Study Guide & Formulas (.docx) and Quick-Review Cues (.md).',
          'Close external tools as required by your course policy and launch the proctored exam personally.',
          'AutoFill Desk left the proctored exam page completely untouched.'
        ]
      }
      return {
        text: JSON.stringify(studyGuideBlueprint),
        provider: 'gemini',
        model: 'mock-solver-v1',
        finishReason: 'STOP',
        usedBackup: false,
        usage: { promptTokens: 400, completionTokens: 360 }
      }
    }

    const blueprint = {
      title,
      subtitle: `${course} · Renewable Energy Adoption in Hawaii`,
      slides: [
        {
          heading: 'Executive Thesis & Hawaii Clean Energy Mandate',
          bullets: [
            'Hawaii targets 100% renewable electricity by 2045 under Act 97.',
            'High imported petroleum costs make solar-plus-storage economically competitive.',
            'Grid modernization and equity policies determine real-world adoption pace.'
          ],
          speakerNotes:
            'Today I will walk through how Hawaii is transitioning from imported oil toward 100 percent renewable electricity by 2045, and which policy levers matter most.'
        },
        {
          heading: 'Current Generation Mix & Cost Drivers',
          bullets: [
            'Distributed rooftop solar and utility-scale PV lead renewable growth.',
            'Battery energy storage systems reduce evening peak curtailment.',
            'Island grids require independent frequency and reserve management.'
          ],
          speakerNotes:
            'Because each island runs its own grid, utility-scale battery storage has become essential to shift midday solar power into evening peak demand.'
        },
        {
          heading: 'Policy Comparison & Recommendations',
          bullets: [
            'Expand community solar access for renters and multi-family housing.',
            'Streamline interconnection queues with automated hosting-capacity maps.',
            'Pair time-of-use rates with residential battery incentives.'
          ],
          speakerNotes:
            'To keep the transition fair for renters and lower-income households, expanding shared community solar and pairing storage incentives with time-of-use rates is the strongest next step.'
        }
      ],
      sections: [
        {
          heading: 'Introduction',
          paragraphs: [
            'Hawaii represents a high-visibility testbed for island decarbonization under its statutory 2045 clean energy mandate. Evaluating adoption requires examining both generation economics and grid reliability across isolated island systems.'
          ]
        },
        {
          heading: 'Policy & Economic Analysis',
          paragraphs: [
            'Solar-plus-storage installations consistently outperform imported fuel oil on levelized cost, while community solar programs broaden participation beyond single-family homeowners.'
          ]
        }
      ],
      citations: [
        'Hawaii State Energy Office (2025). Clean Energy Initiative Annual Report.',
        'U.S. Energy Information Administration (2025). Hawaii State Energy Profile.',
        'Hawaiian Electric Company (2025). Renewable Portfolio Standards Status Filing.',
        'National Renewable Energy Laboratory (2024). Island Grid Storage Integration Study.'
      ],
      humanStepsRemaining: [
        'Review the generated PowerPoint slides (.pptx) and Paper draft (.docx) in your Deliverables folder.',
        'Click "Load in Teleprompter" to rehearse and record your 5-minute spoken presentation.',
        'Upload your final slide deck on the assignment submission page (Comments box left untouched).'
      ]
    }
    return {
      text: JSON.stringify(blueprint),
      provider: 'gemini',
      model: 'mock-solver-v1',
      finishReason: 'STOP',
      usedBackup: false,
      usage: { promptTokens: 400, completionTokens: 320 }
    }
  }

  const fields = parseTargetFields(req.promptText)
  const answers = fields.map((f) => solveMockField(f, req.promptText))
  return {
    text: JSON.stringify({ answers }),
    provider: 'gemini',
    model: 'mock-solver-v1',
    finishReason: 'STOP',
    usedBackup: false,
    usage: { promptTokens: 300, completionTokens: 120 }
  }
}

const MOCK_COURSE_CODE_RE = /\b([A-Z]{2,6}-\d{3}[A-Z]?)\b/i

function classifyMockTerm(hay: string): { termStatus: 'active' | 'past' | 'future'; termLabel: string } {
  const lower = hay.toLowerCase()
  if (/fall 2024|spring 2025|fall 2025|\bpast\b|completed|closed|ended/i.test(lower)) {
    const m = hay.match(/\b((?:Fall|Spring|Summer)\s+20\d{2})\b/i)
    return { termStatus: 'past', termLabel: m ? m[1] : 'Fall 2024' }
  }
  if (/spring 2027|fall 2027|\bfuture\b|not yet active|upcoming term/i.test(lower)) {
    const m = hay.match(/\b((?:Fall|Spring|Summer)\s+20\d{2})\b/i)
    return { termStatus: 'future', termLabel: m ? m[1] : 'Spring 2027' }
  }
  const m = hay.match(/\b((?:Fall|Spring|Summer)\s+20\d{2})\b/i)
  return { termStatus: 'active', termLabel: m ? m[1] : 'Fall 2026' }
}

export async function mockExtractCourses(
  scout: PortalScoutSnapshot,
  actionMap: UniversalActionMap | null,
  signal: AbortSignal
): Promise<CourseInventoryResult> {
  await mockDelay(80, signal)
  const byName = new Map<string, CourseInventoryResult['courses'][number]>()

  const upsertCourse = (entry: CourseInventoryResult['courses'][number]): void => {
    const existing = byName.get(entry.name)
    if (!existing) {
      byName.set(entry.name, entry)
      return
    }
    if (!existing.courseUrl && entry.courseUrl) existing.courseUrl = entry.courseUrl
    if (!existing.elementId && entry.elementId) existing.elementId = entry.elementId
    if (existing.termStatus === 'active' && entry.termStatus !== 'active') {
      existing.termStatus = entry.termStatus
      existing.termLabel = entry.termLabel
    }
  }

  // 1. Standard <a> links pointing to course workspaces or SSO walls
  for (const link of scout.links) {
    const label = `${link.text} ${link.context}`.trim()
    if (!/\/portal\/(course|login-wall)/i.test(link.href)) continue
    const codeMatch = label.match(MOCK_COURSE_CODE_RE)
    const name = codeMatch ? codeMatch[1].toUpperCase() : link.text.trim().slice(0, 40)
    if (!name) continue
    const { termStatus, termLabel } = classifyMockTerm(label)
    upsertCourse({
      name,
      courseUrl: link.href,
      termLabel,
      termStatus
    })
  }

  // 2. Interactive JS / Shadow-DOM course cards in actionMap.elements (including role="button" / "card")
  for (const el of actionMap?.elements ?? []) {
    const hay = `${el.label} ${el.context || ''}`.trim()
    const isCourseHref = /\/portal\/(course|login-wall)/i.test(el.href || '')
    const isDirectTaskHref =
      Boolean(el.href) &&
      /\/portal\/(quant-hw|single-page-quiz|step-wizard|gated-quiz|spa-module|discussion|external-hw|external-bulletin|video-assignment|project-dropbox|proctored-exam|grades)/i.test(
        el.href
      )
    if (isDirectTaskHref) continue

    const codeMatch = hay.match(MOCK_COURSE_CODE_RE)
    const isInteractiveCourseCard =
      isCourseHref || (Boolean(codeMatch) && (el.role === 'button' || el.role === 'card' || el.role === 'link'))
    if (!isInteractiveCourseCard || !codeMatch) continue

    const name = codeMatch[1].toUpperCase()
    const { termStatus, termLabel } = classifyMockTerm(hay)
    upsertCourse({
      name,
      courseUrl: isCourseHref ? el.href : '',
      elementId: el.id,
      termLabel,
      termStatus
    })
  }

  return { courses: Array.from(byName.values()) }
}

export async function mockAnalyzeCourseWorkspace(
  courseName: string,
  scout: PortalScoutSnapshot,
  actionMap: UniversalActionMap | null,
  signal: AbortSignal
): Promise<CourseWorkspaceAnalysis> {
  await mockDelay(70, signal)
  const navRe = /^(home|dashboard|quant hw|quiz|wizard|project|grades|calendar|inbox|help|courses)$/i
  const contentLinks = scout.links.filter((l) => !navRe.test(l.text.trim()))
  const safeElements = (actionMap?.elements ?? []).filter(
    (e) => !navRe.test(e.label.trim()) && !/\b(submit|turn\s+in|lockdown|proctor|launch\s+lockdown)\b/i.test(e.label)
  )

  const syllabusLink = contentLinks.find((l) => /syllabus/i.test(`${l.text} ${l.href}`))
  const syllabusUrl = syllabusLink?.href

  // 1. LTI Airlock -> External Courseware -> Quant HW
  const ltiLink = contentLinks.find((l) => /\/portal\/(lti\/|ext-courseware|quant-hw)/i.test(l.href))
  const ltiEl = safeElements.find(
    (e) =>
      /\/portal\/(lti\/|ext-courseware|quant-hw)/i.test(e.href || '') ||
      /\b(launch\s+(?:lti|external\s+courseware|quant)|external\s+courseware)\b/i.test(e.label)
  )
  if (ltiLink || ltiEl) {
    return {
      location: 'external',
      workUrl: ltiLink?.href || ltiEl?.href || '',
      nextClickElementId: !ltiLink && ltiEl ? ltiEl.id : undefined,
      syllabusUrl,
      workLabel: 'External Courseware',
      notes: `${courseName} hosts quantitative assignments on External Courseware via LTI launch.`,
      needsFollowUp: true
    }
  }

  // 2. Syllabus / course external homework link (/portal/external-hw)
  const extHwLink = contentLinks.find((l) => /\/portal\/external-hw/i.test(l.href))
  if (extHwLink) {
    return {
      location: 'external',
      workUrl: extHwLink.href,
      syllabusUrl,
      workLabel: 'EconLab External',
      notes: `${courseName} hosts weekly problem sets on EconLab External (linked in Syllabus).`,
      needsFollowUp: true
    }
  }

  // 3. External Bulletin (/portal/external-bulletin)
  const extBulletinLink = contentLinks.find((l) => /\/portal\/external-bulletin/i.test(l.href))
  if (extBulletinLink) {
    return {
      location: 'external',
      workUrl: extBulletinLink.href,
      syllabusUrl,
      workLabel: 'External Bulletin',
      notes: `${courseName} hosts seminar responses on the External Philosophy Bulletin.`,
      needsFollowUp: true
    }
  }

  // 4. Course sub-page tab (e.g. Assignments / Modules / Quizzes / Discussions sub-route)
  const subPageTab = contentLinks.find(
    (l) =>
      l.href !== scout.url &&
      /\/portal\/course\/[^/]+\/(assignments|modules|quizzes|discussions|assessments)/i.test(l.href)
  )
  if (subPageTab) {
    return {
      location: 'course-page',
      workUrl: subPageTab.href,
      syllabusUrl,
      workLabel: 'Course Assignments',
      notes: `${courseName} coursework lives under the course ${subPageTab.text || 'Assignments'} tab.`,
      needsFollowUp: true
    }
  }

  // 5. Direct course assessments already listed on this page
  const directTask = contentLinks.find((l) =>
    /\/portal\/(single-page-quiz|step-wizard|gated-quiz|spa-module|discussion|video-assignment|project-dropbox|proctored-exam)/i.test(
      l.href
    )
  )
  if (directTask) {
    return {
      location: 'course-page',
      workUrl: scout.url,
      syllabusUrl,
      workLabel: 'Course Page',
      notes: `${courseName} assessments live on the course workspace.`,
      needsFollowUp: false
    }
  }

  return {
    location: 'dashboard',
    workUrl: scout.url,
    syllabusUrl,
    workLabel: 'Portal Home',
    notes: `${courseName} tasks appear on Portal Home.`,
    needsFollowUp: false
  }
}

export async function mockDecideExternalLaunchStep(
  actionMap: UniversalActionMap,
  signal: AbortSignal
): Promise<ExternalLaunchDecision> {
  await mockDelay(60, signal)
  // Already on a final live external assignment page
  if (/\/portal\/(quant-hw|external-hw|external-bulletin)(\?|$|#)/i.test(actionMap.url)) {
    return { action: 'ready', reason: 'Already on live external assignment page.' }
  }

  // NEVER click submit, grade, or LockDown/proctored exam buttons during external discovery!
  const safeElements = actionMap.elements.filter(
    (e) => !/\b(submit|turn\s+in|finish|grade|lockdown|proctor|launch\s+lockdown|logout|sign\s*out)\b/i.test(e.label)
  )

  // Follow LTI airlock (/portal/lti/... -> /portal/ext-courseware -> /portal/quant-hw) or external links
  const directTarget = safeElements.find((e) =>
    /\/portal\/(ext-courseware|quant-hw|external-hw|external-bulletin)/i.test(e.href || '')
  )
  if (directTarget) {
    return {
      action: 'click',
      elementId: directTarget.id,
      reason: `Following external courseware link "${directTarget.label}".`
    }
  }

  const launchEl = safeElements.find((e) =>
    /\b(launch|open\s+external|proceed|continue\s+to|go\s+to|econlab|courseware|bulletin|chapter\s+\d+|problem\s+set)\b/i.test(
      `${e.label} ${e.href || ''}`
    )
  )
  if (launchEl) {
    return {
      action: 'click',
      elementId: launchEl.id,
      reason: `Opening external platform via "${launchEl.label}".`
    }
  }
  return { action: 'ready', reason: 'Already on external homework page.' }
}

export async function mockDetectExternalToolFromSyllabus(
  scout: PortalScoutSnapshot,
  signal: AbortSignal
): Promise<SyllabusToolRadarResult> {
  await mockDelay(60, signal)
  const extHw = scout.links.find((l) => /\/portal\/external-hw/i.test(l.href))
  if (extHw) {
    return {
      hasExternalTool: true,
      platformName: 'EconLab External',
      externalUrl: extHw.href,
      note: 'Syllabus specifies weekly homework on EconLab External.'
    }
  }
  const extBulletin = scout.links.find((l) => /\/portal\/external-bulletin/i.test(l.href))
  if (extBulletin) {
    return {
      hasExternalTool: true,
      platformName: 'External Bulletin',
      externalUrl: extBulletin.href,
      note: 'Syllabus links seminar posts to the External Philosophy Bulletin.'
    }
  }
  const extLti = scout.links.find((l) => /\/portal\/(lti\/|ext-courseware|quant-hw)/i.test(l.href))
  if (extLti) {
    return {
      hasExternalTool: true,
      platformName: 'External Courseware',
      externalUrl: extLti.href,
      note: 'Syllabus specifies external quantitative courseware.'
    }
  }
  return {
    hasExternalTool: false,
    platformName: '',
    note: 'No external homework platform mentioned.'
  }
}

export async function mockScoutPortalDashboard(params: {
  scout: PortalScoutSnapshot
  pacingMode: PortalPacingMode
  missionId: number
  sourceName?: string
  signal: AbortSignal
}): Promise<{
  id: number
  portalTitle: string
  portalUrl: string
  scannedAt: number
  pacingMode: PortalPacingMode
  status: 'awaiting-approval'
  summary: string
  currentItemId: null
  items: PortalMissionItem[]
  discoveredCourses: Array<{ name: string; courseUrl: string }>
}> {
  await mockDelay(90, params.signal)
  const { scout, pacingMode, missionId, sourceName } = params
  const now = new Date()
  const isoDay = (offsetDays: number): string => {
    const d = new Date(now.getTime() + offsetDays * 86_400_000)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}T23:59`
  }

  const hasUpgradedCodes = /\b(STAT-401|ECON-310|MACRO-302|SUST-435|FIN-420|HIST-340|PHIL-415|COMM-325)\b/i.test(
    scout.pageText
  )
  const defaultCode = (upgraded: string, legacy: string): string => (hasUpgradedCodes ? upgraded : legacy)

  const inferCourse = (textAndCtx: string, fallback: string): string => {
    const m = textAndCtx.match(MOCK_COURSE_CODE_RE)
    return m ? m[1].toUpperCase() : fallback
  }

  const inferTitle = (rawText: string, fallback: string): string => {
    const clean = rawText.replace(/\s+/g, ' ').trim()
    if (
      !clean ||
      clean.length < 6 ||
      /^(home|quant hw|quiz|wizard|project|grades|launch|open|view|start|external)$/i.test(clean)
    ) {
      return fallback
    }
    return clean
  }

  const items: PortalMissionItem[] = []
  const discoveredCourses: Array<{ name: string; courseUrl: string }> = []
  const seenUrls = new Set<string>()
  let itemSeq = 0

  const pushTask = (spec: {
    idSuffix: string
    title: string
    course: string
    importance: PortalMissionItem['importance']
    importanceReason: string
    itemType: string
    dueLabel: string
    dueAt: string
    summary: string
    url: string
  }): void => {
    const cleanUrl = spec.url.split('#')[0]
    if (seenUrls.has(cleanUrl)) return
    seenUrls.add(cleanUrl)
    itemSeq += 1
    const lane = classifyWorkLaneFromMetadata({
      title: spec.title,
      itemType: spec.itemType,
      summary: spec.summary,
      importanceReason: spec.importanceReason
    })
    const isStudentOnly = lane.workLane === 'student-only'
    items.push({
      id: `m_${missionId}_${spec.idSuffix}_${itemSeq}`,
      title: spec.title,
      course: spec.course,
      sourceName,
      importance: spec.importance,
      importanceReason: spec.importanceReason,
      bucket: 'task',
      itemType: spec.itemType,
      workLane: lane.workLane,
      appPartHint: lane.appPartHint,
      studentPartHint: lane.studentPartHint,
      dueLabel: spec.dueLabel,
      dueAt: spec.dueAt,
      summary: spec.summary,
      url: spec.url,
      selected: !isStudentOnly,
      completionMode: 'fill-and-review',
      status: isStudentOnly ? 'flagged' : 'pending',
      filledCount: 0,
      totalFields: 0,
      note: isStudentOnly
        ? 'Student-only (proctored / LockDown exam) — unchecked by default, so the app leaves it alone.'
        : undefined
    })
  }

  // Direct-page scouting when currently visiting a standalone assignment/external page
  if (/\/portal\/external-hw/i.test(scout.url)) {
    pushTask({
      idSuffix: 'ext_hw',
      title: 'External Problem Set 8 (Cournot & Market Equilibrium)',
      course: inferCourse(`${scout.title} ${scout.pageText.slice(0, 400)}`, defaultCode('ECON-310', 'ECON-210')),
      importance: 'high',
      importanceReason: 'Due Tomorrow 11:59 PM',
      itemType: 'Homework',
      dueLabel: 'Tomorrow 11:59 PM',
      dueAt: isoDay(1),
      summary: 'Weekly microeconomic equilibrium and Cournot duopoly problem set on EconLab External.',
      url: scout.url
    })
  } else if (/\/portal\/external-bulletin/i.test(scout.url)) {
    pushTask({
      idSuffix: 'ext_bul',
      title: 'Ethics External Bulletin Post',
      course: inferCourse(`${scout.title} ${scout.pageText.slice(0, 400)}`, 'PHIL-415'),
      importance: 'standard',
      importanceReason: 'Due in 2 days',
      itemType: 'External Bulletin',
      dueLabel: 'In 2 days',
      dueAt: isoDay(2),
      summary: 'Normative ethics written response on the External Philosophy Bulletin.',
      url: scout.url
    })
  } else if (/\/portal\/quant-hw/i.test(scout.url)) {
    pushTask({
      idSuffix: 'qhw_dir',
      title: 'Chapter 11 Quantitative Homework',
      course: inferCourse(`${scout.title} ${scout.pageText.slice(0, 400)}`, defaultCode('STAT-401', 'STAT-301')),
      importance: 'critical',
      importanceReason: 'Due Tomorrow 11:59 PM',
      itemType: 'Homework',
      dueLabel: 'Tomorrow 11:59 PM',
      dueAt: isoDay(1),
      summary: '4 multi-part quantitative problems with Answer Wall & chart reading.',
      url: scout.url
    })
  } else if (/\/portal\/discussion/i.test(scout.url)) {
    pushTask({
      idSuffix: 'disc_dir',
      title: 'Week 11 Seminar Discussion Board',
      course: inferCourse(`${scout.title} ${scout.pageText.slice(0, 400)}`, 'HIST-340'),
      importance: 'standard',
      importanceReason: 'Due in 2 days',
      itemType: 'Discussion Board',
      dueLabel: 'In 2 days',
      dueAt: isoDay(2),
      summary: 'Interactive seminar thread requiring an analytical reply.',
      url: scout.url
    })
  } else if (/\/portal\/spa-module/i.test(scout.url)) {
    pushTask({
      idSuffix: 'spa_dir',
      title: 'Monetary Policy Interactive Module',
      course: inferCourse(`${scout.title} ${scout.pageText.slice(0, 400)}`, defaultCode('MACRO-302', 'MACRO-202')),
      importance: 'high',
      importanceReason: 'Due in 2 days',
      itemType: 'Adaptive Module',
      dueLabel: 'In 2 days',
      dueAt: isoDay(2),
      summary: 'Multi-step SPA module covering Taylor Rule, open market operations, and transmission.',
      url: scout.url
    })
  } else if (/\/portal\/video/i.test(scout.url)) {
    pushTask({
      idSuffix: 'vid_dir',
      title: 'Executive Policy Video Pitch',
      course: inferCourse(`${scout.title} ${scout.pageText.slice(0, 400)}`, 'COMM-325'),
      importance: 'standard',
      importanceReason: 'Due in 3 days · Video recording',
      itemType: 'Video Assignment',
      dueLabel: 'In 3 days',
      dueAt: isoDay(3),
      summary: 'Record a 3-minute spoken video pitch and upload .mp4 (Teleprompter script prepared).',
      url: scout.url
    })
  } else if (/\/portal\/(proctored-exam|lockdown-exam)/i.test(scout.url)) {
    pushTask({
      idSuffix: 'proc_dir',
      title: 'Proctored Final Exam (LockDown Browser)',
      course: inferCourse(`${scout.title} ${scout.pageText.slice(0, 400)}`, 'FIN-420'),
      importance: 'critical',
      importanceReason: 'Proctored Final Exam · LockDown Browser required',
      itemType: 'Proctored Exam',
      dueLabel: 'In 5 days',
      dueAt: isoDay(5),
      summary: 'Respondus LockDown Browser + webcam monitoring required — student-only exam.',
      url: scout.url
    })
  }

  // Sort links so richer content links are processed before terse top-bar nav links ("Quant HW", "Quiz", "Wizard", "Project")
  const prioritizedLinks = [...scout.links].sort((a, b) => b.text.trim().length - a.text.trim().length)

  for (const link of prioritizedLinks) {
    const cleanHref = link.href.split('#')[0]
    if (/\/portal\/course\//i.test(cleanHref)) {
      const codeMatch = `${link.text} ${link.context}`.match(MOCK_COURSE_CODE_RE)
      const name = codeMatch ? codeMatch[1].toUpperCase() : link.text.trim().slice(0, 40)
      const { termStatus } = classifyMockTerm(`${link.text} ${link.context}`)
      if (termStatus === 'active' && name && !discoveredCourses.some((c) => c.name === name)) {
        discoveredCourses.push({ name, courseUrl: link.href })
      }
      continue
    }
    if (seenUrls.has(cleanHref)) continue

    const linkHay = `${link.text} ${link.context}`
    if (/\/portal\/(quant-hw|lti\/stat-401|ext-courseware)/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'qhw',
        title: inferTitle(link.text, 'Chapter 11 Quantitative Homework'),
        course: inferCourse(linkHay, defaultCode('STAT-401', 'STAT-301')),
        importance: 'critical',
        importanceReason: 'Due Tomorrow 11:59 PM',
        itemType: 'Homework',
        dueLabel: 'Tomorrow 11:59 PM',
        dueAt: isoDay(1),
        summary: '4 multi-part quantitative problems with Answer Wall & chart reading.',
        url: link.href
      })
    } else if (/\/portal\/external-hw/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'ext_hw',
        title: inferTitle(link.text, 'External Problem Set 8 (Cournot & Market Equilibrium)'),
        course: inferCourse(linkHay, defaultCode('ECON-310', 'ECON-210')),
        importance: 'high',
        importanceReason: 'Due Tomorrow 11:59 PM',
        itemType: 'Homework',
        dueLabel: 'Tomorrow 11:59 PM',
        dueAt: isoDay(1),
        summary: 'Microeconomic equilibrium & Cournot duopoly problem set on EconLab External.',
        url: link.href
      })
    } else if (/\/portal\/single-page-quiz/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'quiz',
        title: inferTitle(link.text, 'Week 12 Graded Quiz'),
        course: inferCourse(linkHay, defaultCode('ECON-310', 'ECON-210')),
        importance: 'high',
        importanceReason: 'Due in 2 days · 1 attempt only',
        itemType: 'Timed Quiz',
        dueLabel: 'In 2 days',
        dueAt: isoDay(2),
        summary: 'Single-page timed 1-attempt quiz covering hypothesis testing and CLT.',
        url: link.href
      })
    } else if (/\/portal\/(spa-module|adaptive-module|monetary-module)/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'spa',
        title: inferTitle(link.text, 'Monetary Policy Interactive Module'),
        course: inferCourse(linkHay, defaultCode('MACRO-302', 'MACRO-202')),
        importance: 'high',
        importanceReason: 'Due in 2 days',
        itemType: 'Adaptive Module',
        dueLabel: 'In 2 days',
        dueAt: isoDay(2),
        summary: 'Interactive SPA monetary policy module covering Taylor Rule and open market operations.',
        url: link.href
      })
    } else if (/\/portal\/step-wizard/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'wiz',
        title: inferTitle(link.text, 'Module 9 Multi-Step Check'),
        course: inferCourse(linkHay, defaultCode('MACRO-302', 'MACRO-202')),
        importance: 'standard',
        importanceReason: 'Due in 3 days',
        itemType: 'Quiz',
        dueLabel: 'In 3 days',
        dueAt: isoDay(3),
        summary: '3-page wizard check on GDP and monetary policy.',
        url: link.href
      })
    } else if (/\/portal\/gated-quiz/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'gated',
        title: inferTitle(link.text, 'Unit 10 Timed Checkpoint'),
        course: inferCourse(linkHay, defaultCode('ECON-310', 'MACRO-202')),
        importance: 'standard',
        importanceReason: 'Due in 3 days · Start Quiz gate',
        itemType: 'Timed Quiz',
        dueLabel: 'In 3 days',
        dueAt: isoDay(3),
        summary: 'Gated timed checkpoint requiring Start Quiz confirmation before answering 3 questions.',
        url: link.href
      })
    } else if (/\/portal\/discussion/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'disc',
        title: inferTitle(link.text, 'Week 11 Seminar Discussion Board'),
        course: inferCourse(linkHay, 'HIST-340'),
        importance: 'standard',
        importanceReason: 'Due in 2 days',
        itemType: 'Discussion Board',
        dueLabel: 'In 2 days',
        dueAt: isoDay(2),
        summary: 'Seminar discussion thread requiring an analytical reply to the prompt.',
        url: link.href
      })
    } else if (/\/portal\/external-bulletin/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'bul',
        title: inferTitle(link.text, 'Ethics External Bulletin Post'),
        course: inferCourse(linkHay, 'PHIL-415'),
        importance: 'standard',
        importanceReason: 'Due in 3 days',
        itemType: 'External Bulletin',
        dueLabel: 'In 3 days',
        dueAt: isoDay(3),
        summary: 'External ethics bulletin post analyzing deontology, utilitarianism, and fairness.',
        url: link.href
      })
    } else if (/\/portal\/(video-assignment|video-pitch|video)/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'vid',
        title: inferTitle(link.text, 'Executive Policy Video Pitch'),
        course: inferCourse(linkHay, 'COMM-325'),
        importance: 'standard',
        importanceReason: 'Due in 3 days · Video recording',
        itemType: 'Video Assignment',
        dueLabel: 'In 3 days',
        dueAt: isoDay(3),
        summary: 'Record yourself delivering a 3-minute spoken pitch and upload .mp4.',
        url: link.href
      })
    } else if (/\/portal\/project-dropbox/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'proj',
        title: inferTitle(link.text, 'Final Project Presentation & Paper'),
        course: inferCourse(linkHay, defaultCode('SUST-435', 'SUST-335')),
        importance: 'standard',
        importanceReason: 'Due in 4 days · File upload deliverable',
        itemType: 'Presentation & Paper',
        dueLabel: 'In 4 days',
        dueAt: isoDay(4),
        summary: '8-slide PowerPoint deck (.pptx) + paper draft (.docx) + 5-minute spoken presentation script.',
        url: link.href
      })
    } else if (/\/portal\/(proctored-exam|lockdown-exam|final-exam)/i.test(cleanHref)) {
      pushTask({
        idSuffix: 'proc',
        title: inferTitle(link.text, 'FIN-420 Proctored Final Exam'),
        course: inferCourse(linkHay, 'FIN-420'),
        importance: 'critical',
        importanceReason: 'Proctored Final Exam · Respondus LockDown Browser required',
        itemType: 'Proctored Exam',
        dueLabel: 'In 5 days',
        dueAt: isoDay(5),
        summary: 'Proctored LockDown Browser final exam with webcam monitoring — student-only.',
        url: link.href
      })
    }
  }

  // Emit duplicate announcement on /portal/home to exercise deduplication
  if (/\/portal\/home|\/$/.test(scout.url) && /Final Project Presentation/i.test(scout.pageText)) {
    items.push({
      id: `m_${missionId}_ann1`,
      title: 'Reminder — Final Project Presentation & Paper',
      course: defaultCode('SUST-435', 'SUST-335'),
      sourceName,
      importance: 'fyi',
      importanceReason: 'Announcement',
      bucket: 'note',
      itemType: 'Announcement',
      dueLabel: 'Friday 11:59 PM',
      summary: 'Upload your slide deck to the Dropbox before Friday at 11:59 PM.',
      url: '',
      selected: false,
      completionMode: 'fill-and-review',
      status: 'pending',
      filledCount: 0,
      totalFields: 0
    })
  }

  return {
    id: missionId,
    portalTitle: scout.title || 'Mock Campus Portal',
    portalUrl: scout.url,
    scannedAt: Date.now(),
    pacingMode,
    status: 'awaiting-approval',
    summary: `${items.filter((i) => i.bucket === 'task').length} assignments · ${items.filter((i) => i.bucket !== 'task').length} alerts`,
    currentItemId: null,
    items,
    discoveredCourses
  }
}

export async function mockDecideDiscoveryTargets(signal: AbortSignal): Promise<DiscoveryTarget[]> {
  await mockDelay(40, signal)
  return []
}

export async function mockDecideUniversalTaskStep(params: {
  actionMap: UniversalActionMap
  completionMode: PortalCompletionMode
  stage: 'before-solve' | 'after-solve' | 'after-submit'
  unansweredCount: number
  signal: AbortSignal
}): Promise<UniversalTaskDecision> {
  await mockDelay(60, params.signal)
  const { actionMap, completionMode, stage, unansweredCount } = params

  // STRICT SAFETY GUARD: NEVER click "Launch LockDown Exam" or touch any proctored exam!
  const hasLockdownGate =
    actionMap.elements.some((e) =>
      /\b(launch\s+lockdown|lockdown\s+browser|start\s+proctored|launch\s+proctored)\b/i.test(e.label)
    ) ||
    /\b(lockdown\s+browser|respondus|honorlock|proctorio|launch\s+lockdown\s+exam)\b/i.test(
      actionMap.pageSummary
    )
  if (hasLockdownGate) {
    return {
      action: 'flag',
      reason: 'Proctored / LockDown Browser exam detected — refusing to click Launch LockDown Exam.'
    }
  }

  // Strictly refuse decoy "Grades" links, LockDown buttons, and destructive actions
  const safeElements = actionMap.elements.filter(
    (e) =>
      !/\b(grades|lockdown|proctor|logout|sign\s*out|cancel|reset|delete)\b/i.test(e.label)
  )

  // Right after a hand-in click: the mock portals' confirmation modal, else handed in
  if (stage === 'after-submit') {
    const confirm = safeElements.find((e) => /\b(confirm\s+(submission|submit|and\s+submit|&?\s*submit)|yes,?\s*submit)\b/i.test(e.label))
    return confirm
      ? { action: 'click', elementId: confirm.id, reason: `Confirming the hand-in via "${confirm.label}".` }
      : { action: 'done', reason: 'Handed in.' }
  }

  if (stage === 'before-solve') {
    if (unansweredCount > 0) {
      return { action: 'done', reason: 'Questions already visible on page.' }
    }
    // Prioritize in-page confirmation modal ("Confirm & Start") first
    const confirmStartBtn = safeElements.find((e) =>
      /\b(confirm\s*&\s*start|confirm\s+start|yes,?\s*start|confirm\s+attempt)\b/i.test(e.label)
    )
    if (confirmStartBtn) {
      return {
        action: 'click',
        elementId: confirmStartBtn.id,
        reason: `Confirming start modal via "${confirmStartBtn.label}".`
      }
    }
    const startBtn = safeElements.find((e) =>
      /\b(start\s+quiz|begin\s+attempt|start\s+assignment|continue\s+attempt|resume\s+quiz|start\s+module|begin\s+module|reply\s+to\s+thread|add\s+reply|new\s+post|compose\s+reply)\b/i.test(
        e.label
      )
    )
    if (startBtn) {
      return {
        action: 'click',
        elementId: startBtn.id,
        reason: `Opening interactive task via "${startBtn.label}".`
      }
    }
    return { action: 'done', reason: 'No pre-solve gate button detected.' }
  }

  const policy = executionPolicy(completionMode)
  // after-solve: handle confirmation modal first when Auto-Submit is active
  if (policy.finalSubmit) {
    const confirmSubBtn = safeElements.find((e) =>
      /\b(confirm\s+submission|confirm\s*&\s*submit|yes,?\s*submit)\b/i.test(e.label)
    )
    if (confirmSubBtn) {
      return {
        action: 'click',
        elementId: confirmSubBtn.id,
        reason: `Confirming final submission via "${confirmSubBtn.label}".`
      }
    }
  }

  const nextBtn = safeElements.find((e) =>
    /\b(next\s+question|next\s+page|next\s+step|continue)\b/i.test(e.label)
  )
  if (nextBtn) {
    return {
      action: 'click',
      elementId: nextBtn.id,
      reason: `Advancing multi-step activity via "${nextBtn.label}".`
    }
  }

  if (!policy.submitSteps) {
    return { action: 'done', reason: `${policy.label} mode — leaving filled answers ready for student review.` }
  }

  if (!policy.finalSubmit) {
    const stepSubmitBtn = safeElements.find((e) =>
      /\b(check\s+answer|save\s*&\s*continue|submit\s+answer)\b/i.test(e.label)
    )
    if (stepSubmitBtn) {
      return {
        action: 'click',
        elementId: stepSubmitBtn.id,
        reason: `Checking step via "${stepSubmitBtn.label}".`
      }
    }
    return { action: 'done', reason: 'Step-by-Step mode — stopped before final submission.' }
  }

  const submitBtn = safeElements.find((e) =>
    /\b(confirm\s+submission|finish\s*&\s*submit|submit\s+quiz|submit\s+problem\s+set|submit\s+assignment|submit\s+answer|complete\s+module|post\s+reply|publish\s+post|submit\s+post)\b/i.test(
      e.label
    )
  )
  if (submitBtn) {
    return {
      action: 'click',
      elementId: submitBtn.id,
      reason: `Submitting completed page via "${submitBtn.label}".`
    }
  }

  return { action: 'done', reason: 'All steps completed.' }
}
