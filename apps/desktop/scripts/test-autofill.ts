import { installHiddenMode } from '../electron/services/autofill/hidden-mode'
import { CourseModel } from '../electron/services/autofill/portal/course-model/course-model'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { app, BrowserWindow } from 'electron'
import { buildExtractorScript, buildSingleFieldAsyncScript } from '../electron/services/autofill/browser-dom'
import { evaluateSafeCalcExpr, parseSolverJsonWithRepair } from '../electron/services/autofill/calc-engine'
import {
  classifyFailureBucket,
  redactUrlForTrace
} from '../electron/services/autofill/flight-recorder'
import {
  detectProviderFromKey,
  generateStructuredJson,
  providerDisplayName,
  resolveModelForProvider,
  setLlmAttemptObserver,
  type LlmAttemptEvent
} from '../electron/services/autofill/llm-router'
import {
  computeRateLimitWaitMs,
  DailyQuotaExhaustedError,
  formatWaitDuration,
  getProviderCooldownRemainingMs,
  isDailyQuotaError,
  keyFingerprint,
  parseRetryDelayMs,
  isTransientNetworkError,
  isTransientOverload,
  resetRateLimitPacerForTests,
  transientRetryDelayMs,
  withRateLimitPause
} from '../electron/services/autofill/rate-limit'
import {
  applyReferenceCheck,
  cleanAndDedupeCitations,
  detectDeliverablePage,
  fitTextToBox,
  readDeliverableIntegrityReport,
  shortenAtWordBoundary,
  TITLE_MISMATCH_STEP_PREFIX,
  UNVERIFIED_SOURCES_STEP_PREFIX,
  verifyCitationsAgainstEvidence,
  writeDeliverableFiles
} from '../electron/services/autofill/portal/deliver/deliverable-engine'
import { isLowSubstanceSnippet, looksLikeGarbledText } from '../electron/services/autofill/portal/course-model/source-store'
import { auditDeliverableFiles } from '../electron/services/autofill/portal/deliver/output-integrity'
import { findReusableAssignmentTab, normalizeAssignmentAddress } from '../electron/services/autofill/portal/fallback/tab-matching'
import { analyzeSelfTrackingControls, stripSelfTrackingControls } from '../electron/services/autofill/portal/safety/self-tracking'
import { looksLikeScannedPdfText } from '../electron/services/autofill/portal/documents/scanned-document-reader'
import {
  isSafeNavigationItem,
  parseNavigatorDecision,
  runCourseNavigatorLoop,
  type NavItem,
  type NavigatorDecide
} from '../electron/services/autofill/portal/fallback/ai-course-navigator'
import {
  extractTextFromBuffer,
  fetchPublicDocument,
  isPrivateOrLocalHost,
  toDirectDocumentUrl,
  looksLikeDocumentBytes,
  looksLikePlainTextDocument
} from '../electron/services/autofill/portal/documents/document-extractor'
import {
  assessAssignmentContextNeed,
  isUiChromePhrase,
  pickLinkedInstructionDocs,
  offNamedUnit,
  uncoveredNumberedCues,
  looksLikeViewerChrome,
  rankInPageNavEntries
} from '../electron/services/autofill/portal/fallback/reactive-grounding'
import { isLoginWallSnapshot } from '../electron/services/autofill/portal/course/course-discovery'
import { buildStepNavigationScript, mergeMissionPlans } from '../electron/services/autofill/portal-autopilot'
import { startMockPortalServer } from './mock-portal-server'
import { SUITES } from './tests/suites'
import { parseSuiteFilter, selectSuites } from './tests/select-suites'
import { installPageScriptRecorder, pageParitySuites } from './tests/page-parity.test'

async function runUnitTests(): Promise<void> {
  // 1) Exact chi-square 9-cell calculator precision
  const chiSq = evaluateSafeCalcExpr(
    '(10-10.602)**2/10.602 + (14-12.430)**2/12.430 + (10-10.968)**2/10.968 + ' +
      '(12-9.355)**2/9.355 + (12-10.968)**2/10.968 + (6-9.677)**2/9.677 + ' +
      '(7-9.043)**2/9.043 + (8-10.602)**2/10.602 + (14-9.355)**2/9.355',
    3
  )
  assert.equal(chiSq, '5.967', 'Expected exact 9-cell chi-square 5.967')
  assert.equal(evaluateSafeCalcExpr('Math.sqrt(16) + Math.pow(2, 3)'), '12')
  // Reject unsafe code injection
  assert.equal(evaluateSafeCalcExpr('process.exit(1)'), null)
  assert.equal(evaluateSafeCalcExpr('globalThis.foo'), null)
  assert.equal(evaluateSafeCalcExpr('1; alert(1)'), null)

  // 2) Resilient JSON repair (direct, fenced, and truncated mid-array MAX_TOKENS)
  const direct = parseSolverJsonWithRepair('{"answers":[{"id":"af_1","action":"fill","value":"0.01"}]}')
  assert.equal(direct.repaired, false)
  assert.equal(direct.parsed?.answers?.length, 1)

  const fenced = parseSolverJsonWithRepair(
    '```json\n{"answers":[{"id":"af_1","action":"fill","value":"5.967"}]}\n```'
  )
  assert.equal(fenced.repaired, true)
  assert.equal(fenced.parsed?.answers?.length, 1)

  const truncated = parseSolverJsonWithRepair(
    '{"answers":[{"id":"af_1","action":"fill","value":"5.967"},{"id":"af_2","action":"check","value":"af_2_1"},{"id":"af_3","action":"fill","value":"truncat'
  )
  assert.equal(truncated.repaired, true)
  assert.equal(truncated.parsed?.answers?.length, 2, 'Should salvage 2 complete answers before truncation')

  // 3) Secret redaction for flight logs
  assert.equal(
    redactUrlForTrace('https://www.webassign.net/v4cgi/student.pl?UserPass=SECRET_TOKEN&dep=123'),
    'https://www.webassign.net/v4cgi/student.pl'
  )

  // 4) Semantic announcement + assignment deduplication (while preserving CH10 vs CH11)
  const merged = mergeMissionPlans(null, {
    id: 1,
    portalTitle: 'Lamaku',
    portalUrl: 'https://lamaku.hawaii.edu/d2l/home',
    scannedAt: Date.now(),
    pacingMode: 'balanced',
    status: 'awaiting-approval',
    summary: '',
    currentItemId: null,
    items: [
      {
        id: 'a1',
        title: 'Final Project Presentation Reminder',
        course: 'ANTH/SUST-335',
        bucket: 'announcement',
        itemType: 'announcement',
        importance: 'high',
        importanceReason: 'Reminder',
        dueLabel: 'Dec 11',
        dueAt: '2026-12-11T23:59:00',
        summary: 'Bring talking points.',
        url: 'https://lamaku.hawaii.edu/d2l/home',
        completionMode: 'fill-and-review',
        selected: false,
        status: 'pending'
      },
      {
        id: 't1',
        title: 'FINAL PROJECT PRESENTATION',
        course: 'ANTH/SUST-335-001',
        bucket: 'task',
        itemType: 'project',
        importance: 'critical',
        importanceReason: 'Due soon',
        dueLabel: 'Dec 11, 2026 11:59 PM',
        dueAt: '2026-12-11T23:59:00',
        summary: 'Submit deck.',
        url: 'https://lamaku.hawaii.edu/d2l/lms/dropbox/123',
        completionMode: 'fill-and-review',
        selected: false,
        status: 'pending'
      },
      {
        id: 't2',
        title: 'CH10 H.W.',
        course: 'ECON-321',
        bucket: 'task',
        itemType: 'homework',
        importance: 'high',
        importanceReason: 'Due soon',
        dueLabel: 'Dec 10',
        dueAt: '2026-12-10T23:59:00',
        summary: 'Ch 10',
        url: 'https://www.webassign.net/a',
        completionMode: 'fill-and-submit',
        selected: true,
        status: 'pending'
      },
      {
        id: 't3',
        title: 'CH11 H.W.',
        course: 'ECON-321',
        bucket: 'task',
        itemType: 'homework',
        importance: 'high',
        importanceReason: 'Due soon',
        dueLabel: 'Dec 12',
        dueAt: '2026-12-12T23:59:00',
        summary: 'Ch 11',
        url: 'https://www.webassign.net/b',
        completionMode: 'fill-and-submit',
        selected: true,
        status: 'pending'
      }
    ]
  })
  assert.equal(merged.items.length, 3, 'Announcement+Assignment should merge while CH10 & CH11 stay separate')

  // --- Regressions from the live ECON/WGSS-361 run (Dec 10) ---
  // 1. Stale calendar stubs / thin fragments cached by older builds must never count as course material
  const lms = 'https://lamaku.hawaii.edu'
  assert.equal(
    isLowSubstanceSnippet({
      title: 'View Event - FINAL PROJECT PRESENTATION - Due',
      sourceKind: 'reading',
      sourceUrl: `${lms}/d2l/le/calendar/184503/event/1434591/detailsview#1434591`,
      excerpt: 'x'.repeat(136)
    }),
    true,
    'Calendar event stub must be treated as low-substance'
  )
  assert.equal(
    isLowSubstanceSnippet({
      title: 'FINAL PROJECT & PRESENTATION',
      sourceKind: 'reading',
      sourceUrl: `${lms}/d2l/le/content/184503/Home?itemIdentifier=D2L.LE.Content.ContentObject`,
      excerpt: 'x'.repeat(92)
    }),
    true,
    '92-char HTML fragment is below the 260-char page floor'
  )
  assert.equal(
    isLowSubstanceSnippet({
      title: 'Ecofeminsim Explained (26:28)',
      sourceKind: 'reading',
      sourceUrl: 'https://youtu.be/bhqVmlUTLjs',
      excerpt: 'x'.repeat(2527)
    }),
    false,
    'Substantive transcript-backed reading must be kept'
  )
  assert.equal(
    isLowSubstanceSnippet({ title: 'Syllabus.pdf', sourceKind: 'syllabus', sourceUrl: `${lms}/content/enforced/184503/Syllabus.pdf`, excerpt: 'x'.repeat(150) }),
    false,
    'Extracted file attachments only need the 100-char file floor'
  )
  assert.equal(
    isLowSubstanceSnippet({ title: 'my notes', sourceKind: 'local-file', excerpt: 'short' }),
    false,
    'Student-provided local files are always kept'
  )

  // 2. Search cues must not carry trailing punctuation, date fragments, or LMS header chrome
  const cueNeed = assessAssignmentContextNeed({
    title: 'FINAL PROJECT PRESENTATION',
    itemType: 'Presentation',
    pageText:
      'My Home Ryan Resnick Content Grades Classlist. Starts Dec 1, 2026 Ends Jan 15, 2027. ' +
      'Complete the "Economy Harm Profile" for your policy and discuss "development." in your PowerPoint.',
    pageUrl: `${lms}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=184503`,
    isDeliverable: true
  })
  assert.ok(cueNeed.cues.includes('Economy Harm Profile'), `Real assignment cue must survive: ${cueNeed.cues.join(' | ')}`)
  for (const cue of cueNeed.cues) {
    assert.ok(!/[.,;:!?]$/.test(cue), `Cue has trailing punctuation: "${cue}"`)
    assert.notEqual(cue.toLowerCase(), 'development', 'Blacklisted cue leaked through')
    assert.ok(!/\b(?:ends|starts)\s+(?:jan|dec)/i.test(cue), `Date fragment leaked into cues: "${cue}"`)
    assert.ok(!/\sContent$/.test(cue), `LMS header chrome leaked into cues: "${cue}"`)
  }

  // 3. Same work cited twice with different years/styles collapses; different works by one author stay
  const deduped = cleanAndDedupeCitations([
    [
      'Hernandez, I. (2021). Ecofeminism Explained [Video]. Queer Brown Vegan Educational Series.',
      'SEWA. (2021). Clean Energy Solutions for Informal Women Workers: Annual Report on Hariyali Initiative. Self-Employed Women\'s Association, Ahmedabad.',
      'Nussbaum, M. C. (2000). Women and Human Development: The Capabilities Approach. Cambridge University Press.',
      'Nussbaum, M. C. (2011). Creating Capabilities: The Human Development Approach. Harvard University Press.',
      'Sen, A. (1999). Development as Freedom. Oxford University Press.'
    ],
    [
      'Hernandez, I. (2020). Ecofeminism Explained. Environmental Philosophy Educational Series.',
      'SEWA (Self-Employed Women\'s Association). (2023). Annual Report on Hariyali Clean Energy Initiative. Ahmedabad, India.',
      'Sen, A. (1999). Development as Freedom. Oxford University Press.',
      'ECON/WGSS-361 Course Readings and Lecture Notes.'
    ]
  ])
  assert.equal(deduped.filter((c) => c.startsWith('Hernandez')).length, 1, `Hernandez duplicate survived: ${deduped.join(' || ')}`)
  assert.equal(deduped.filter((c) => c.startsWith('SEWA')).length, 1, `SEWA duplicate survived: ${deduped.join(' || ')}`)
  assert.equal(deduped.filter((c) => c.startsWith('Nussbaum')).length, 2, 'Two different Nussbaum books must both be kept')
  assert.equal(deduped.filter((c) => c.startsWith('Sen')).length, 1, 'Exact duplicate must collapse')
  assert.ok(!deduped.some((c) => /Course Readings/i.test(c)), 'Fabricated course-readings placeholder must be stripped')
  assert.equal(deduped.length, 5, `Expected 5 unique real citations, got ${deduped.length}`)

  // 3b. Reference check (Lamaku run 7: the deck cited a made-up "SEWA (2025). Annual Report…").
  // A reference stays in References only when it matches a source that was SENT to the writer, by
  // that source's own identity (its listed title, the head of its own text); a name found only in
  // another source's body (a syllabus reading list, the assignment page) does not count. Anything
  // else moves to the student's review steps. Synthetic sources in several shapes (a reading that
  // opens with its reference line, a syllabus, a video page, research records).
  {
    const evidence = {
      texts: ['Final Project: use the World Bank Gender Data Portal and at least two course readings.'],
      sourceTitles: [],
      courseContextBlock: [
        '<course_materials course="ECON 361">',
        '[Source 1 | instructions] Final Project',
        'Final Project: use the World Bank Gender Data Portal and at least two course readings.',
        '',
        '[Source 2 | syllabus] ECON_WGSS 361 Syllabus Fall 2026',
        'Course description: women in international economic development. Required readings: Kabeer, Naila — "Gender Equality and Women\'s Empowerment: A Critical Analysis of the Third Millennium Development Goal" (Gender & Development). Final project: research an international organization.',
        '',
        '[Source 3 | reading] Economics, She Wrote - Barker & Feiner',
        '[[page 1]]',
        'Barker, D., & Feiner, S. F. (2009). Liberating Economics: Feminist Perspectives on Families, Work, and Globalization. University of Michigan Press.',
        'Central argument: mainstream economics ignores unpaid labor, women, development, workers, reports of annual informal cooperative activity in india and elsewhere.',
        '',
        '[Source 4 | reading] Ecofeminsim Explained (26:28)',
        'Skip navigation 0:00 / 26:28 introduction Ecofeminism explained Isaias Hernandez 5.11K subscribers Subscribe',
        '</course_materials>'
      ].join('\n')
    }
    const cites = [
      'Barker, D., & Feiner, S. F. (2009). Liberating Economics: Feminist Perspectives on Families, Work, and Globalization. University of Michigan Press.',
      'Lasky, J. (2026). ECON 361 / WGSS 361: Women & International Economic Development Course Syllabus. University of Hawaiʻi at Mānoa.',
      'Hernandez, I. (2023). Ecofeminism Explained. YouTube Video Documentary Series.',
      'Kabeer, N. (2005). Gender equality and women\'s empowerment: A critical analysis of the third Millennium Development Goal. Gender & Development, 13(1), 13-24.',
      'World Bank. Gender Data Portal. Washington, DC.',
      "Self-Employed Women's Association (SEWA). (2025). Annual Report on Informal Women Workers and Cooperative Development in India. SEWA Publication Bureau.",
      'Sen, A. (1999). Development as Freedom. Oxford University Press.',
      'Barker, D. (2012). Globalization and Women Workers in India. Journal of Development Studies.'
    ]
    const result = verifyCitationsAgainstEvidence(cites, evidence)
    const { verified, unverified } = result
    // The reading by its own head, the syllabus by its own title, the video page by its own head
    for (const name of ['Barker, D., & Feiner', 'Lasky', 'Hernandez']) {
      assert.ok(verified.some((c) => c.startsWith(name)), `traced citation wrongly rejected: ${name} (unverified: ${unverified.join(' || ')})`)
    }
    // Named only inside the syllabus's reading list / on the assignment page: not a sent source
    for (const name of ['Kabeer', 'World Bank', 'Self-Employed', 'Sen,']) {
      assert.ok(result.noSentSource.some((c) => c.startsWith(name)), `${name} must match no sent source (verified: ${verified.join(' || ')})`)
    }
    // A course author with a title the reading does not carry ("women … workers" are body words)
    assert.deepEqual(result.titleMismatch, [{ citation: cites[7], source: 'Economics, She Wrote - Barker & Feiner' }])
    const checked = applyReferenceCheck(
      { title: 't', subtitle: 's', kind: 'presentation', slides: [], sections: [], citations: cites, humanStepsRemaining: ['Upload the file.'] },
      evidence
    )
    assert.equal(checked.citations.length, verified.length)
    assert.ok(checked.humanStepsRemaining[0].startsWith(UNVERIFIED_SOURCES_STEP_PREFIX) && /SEWA/.test(checked.humanStepsRemaining[0]), 'unconfirmed sources must be listed for the student')
    assert.ok(checked.humanStepsRemaining[1].startsWith(TITLE_MISMATCH_STEP_PREFIX) && /Barker, D\. \(2012\)/.test(checked.humanStepsRemaining[1]), 'a title mismatch is listed on its own')
    assert.equal(checked.humanStepsRemaining.length, 3)
    assert.deepEqual(checked.referenceCheck && { v: checked.referenceCheck.verified, m: checked.referenceCheck.titleMismatch.length, n: checked.referenceCheck.noSentSource.length }, { v: 3, m: 1, n: 4 })
    // Re-checking (e.g. after Refine) replaces the steps instead of stacking a second copy, and keeps
    // what the first check moved out listed and counted
    const again = applyReferenceCheck({ ...checked, citations: [...checked.citations, cites[6]] }, evidence)
    assert.equal(again.humanStepsRemaining.filter((s) => s.startsWith(UNVERIFIED_SOURCES_STEP_PREFIX)).length, 1)
    assert.equal(again.humanStepsRemaining.filter((s) => s.startsWith(TITLE_MISMATCH_STEP_PREFIX)).length, 1)
    assert.deepEqual(again.referenceCheck && { m: again.referenceCheck.titleMismatch.length, n: again.referenceCheck.noSentSource.length }, { m: 1, n: 4 })
  }

  // 3c. Output integrity (Lamaku run 7: statistic captions were chopped at 90 chars mid-citation,
  // and a table slide's bullets were silently never drawn). Everything the model writes must reach
  // the file: renderers shrink text to fit, and only cut at a word boundary as a last resort.
  {
    const caption = 'Proportion of the 1.3 billion people living on under $1/day who are women (Barker & Feiner, 2009, p. 1)'
    const fitted = fitTextToBox(caption, 3193467, 420000, 1050, 800, { linePct: 106000 })
    assert.equal(fitted.cut, false, 'a two-line caption must shrink to fit, not be cut')
    assert.equal(fitted.text, caption)
    assert.ok(fitted.sz < 1050, 'font should shrink for the long caption')
    const huge = 'word '.repeat(400) + 'END'
    const forced = fitTextToBox(huge, 3193467, 420000, 1050, 800)
    assert.ok(forced.cut && forced.text.endsWith('…') && !/\bwor…$/.test(forced.text), 'last-resort cut ends on a whole word')
    assert.equal(shortenAtWordBoundary('Feminist Economics in Practice Social Provisioning Hubs for Informal Workers', 52), 'Feminist Economics in Practice Social Provisioning…')

    const long = (n: number, w = 'evidence'): string => Array.from({ length: n }, (_, i) => `${w}${i}`).join(' ')
    const bp = {
      title: 'Feminist Economics in Practice: Social Provisioning Hubs for Informal Workers in Gujarat',
      subtitle: 'An Ethical Development Framework and Economy Harm Profile for SEWA Co-operatives',
      kind: 'presentation' as const,
      sections: [],
      citations: ['Barker, D., & Feiner, S. F. (2009). Liberating Economics: Feminist Perspectives on Families, Work, and Globalization. University of Michigan Press.'],
      humanStepsRemaining: ['Upload the deck.'],
      slides: [
        { heading: 'Structural Disparities in Global Labor and Income Across the Global South', kicker: 'Empirical context and baseline evidence from course readings', layout: 'metrics' as const, bullets: ['Takeaway one about unpaid care', 'Takeaway two about market metrics', 'Takeaway three about well-being', 'Takeaway four the old renderer dropped'], speakerNotes: 'Notes for the metrics slide.',
          // Live 2026-12-10: a metrics slide's callout + heading were silently dropped.
          callout: 'Stagnant job growth intersects with mandated minimum wage increases.', calloutHeading: 'Economic Climate',
          metrics: [{ value: '70%', label: 'Global Poverty Share Among Women Worldwide', detail: caption }, { value: '+2 Hours', label: 'Daily Work Burden', detail: 'Excess total daily hours worked by women over men due to unpaid care (Barker & Feiner, 2009, p. 1)' }, { value: '1.3B', label: 'People Under $1/Day', detail: long(18) }] },
        { heading: 'Integrated Social Provisioning Hub Initiative', layout: 'process' as const, bullets: ['A multi-stage model combining green technology deployment with collective care infrastructure.'], speakerNotes: 'Process notes.', callout: 'Synthesis: phases build on worker-led audits.', calloutHeading: 'How the phases connect',
          steps: [{ stepTitle: 'Phase 1: Local Care and Labor Audit With Worker Input', detail: long(30) }, { stepTitle: 'Phase 2: Co-op Infrastructure Setup', detail: long(30) }, { stepTitle: 'Phase 3: Public Service Integration', detail: long(25) }, { stepTitle: 'Phase 4: Evaluation', detail: long(20) }] },
        { heading: 'Critical Harm Analysis and Mitigation Strategy', layout: 'table' as const, bullets: ['Conducts a comprehensive Economy Harm Profile to identify risks.', 'Addresses domestic friction and market displacement.', 'Ensures voluntary participation.'], speakerNotes: 'Table notes.', callout: 'Harms are mitigated before scale-up.',
          tableRows: [['Potential Harm', 'Severity', 'Rationale', 'Mitigation'], ['Domestic Backlash', 'High risk for participating women', 'Shift in bargaining power', 'Engage male family members'], ['Middleman Displacement', 'Moderate', 'Direct co-op buyers', 'Transition pathways']] },
        { heading: 'Structural Barriers and Institutional Gaps', layout: 'two-column' as const, leftHeading: 'Structural barriers and the unpaid care burden on informal workers', rightHeading: 'Institutional gaps and vulnerability to market shocks', bullets: [long(14, 'left'), long(16, 'left')], rightColumn: [long(12, 'right'), long(10, 'right')], speakerNotes: 'Two-column notes.' },
        // Live loop: a two-column slide's callout ("Mission Statement") was silently dropped.
        { heading: 'Business Concept', layout: 'two-column' as const, leftHeading: 'Model & offerings', rightHeading: 'Advantages', bullets: ['Mission: educate visitors through low-impact guided walking tours.', 'Small-group tours across Honolulu.'], rightColumn: ['Revenue sharing with conservation groups.', 'Low fixed capital.'], callout: 'Bridging regenerative tourism with authentic cultural education.', calloutHeading: 'Mission Statement', speakerNotes: 'Concept notes.' },
        { heading: 'Feminist Ethics Grounds the Program', kicker: 'Key argument', layout: 'callout' as const, calloutHeading: 'Why social provisioning beats market-only development metrics for this case', callout: long(45, 'hero'), bullets: [long(12, 'support'), long(12, 'support')], speakerNotes: 'Callout notes.' },
        { heading: 'Refined Program Blueprint', layout: 'bullets' as const, bullets: Array.from({ length: 6 }, () => long(22, 'point')), speakerNotes: 'Para one.\nPara two.' },
        // Live D1 re-run: a "bullets" slide the model gave a right column + column headings lost all of them.
        { heading: 'Market Structure of Guided Tours', layout: 'bullets' as const, leftHeading: 'Market structure attributes', rightHeading: 'Differentiating factors', bullets: ['Differentiated products with cultural partners.', 'Many operators, low entry barriers.'], rightColumn: ['Access to local practitioners.', 'Downward-sloping demand with some pricing power.'], speakerNotes: 'Structure notes.' },
        { heading: 'Why the Niche Holds', layout: 'callout' as const, callout: 'Differentiation, not price, keeps visitors loyal.', calloutHeading: 'Core claim', bullets: ['Repeat visitors cite the guides.'], rightColumn: ['Reviews mention cultural depth.'], speakerNotes: 'Niche notes.' }
      ]
    }
    const tempIntegrity = mkdtempSync(join(tmpdir(), 'af-integrity-test-'))
    try {
      const written = writeDeliverableFiles(bp, 'ECON 361', tempIntegrity)
      const report = readDeliverableIntegrityReport(written.folderPath)
      assert.ok(report, 'integrity report must be written beside the deliverable')
      assert.ok(report!.checked > 60, `expected many checked items, got ${report!.checked}`)
      assert.deepEqual(report!.findings, [], `model output lost in rendering: ${JSON.stringify(report!.findings.slice(0, 4))}`)
      assert.ok(!written.files.some((f) => /\bWor - |\bHub - /.test(f.path)), 'file names must not end mid-word')

      // The check must actually catch losses: text missing from the files, and text cut short
      const tampered = JSON.parse(JSON.stringify(bp))
      tampered.slides.find((sl: { heading: string }) => sl.heading === 'Refined Program Blueprint').bullets.push('A bullet that never reached the deck at all because a layout dropped it')
      tampered.slides[0].metrics[0].detail = caption + ' with an extra clause the renderer would have chopped off'
      const audit = auditDeliverableFiles(tampered, written.files)
      assert.ok(audit.findings.some((f) => f.problem === 'dropped' && /bullet 7/.test(f.where)), 'dropped text must be reported')
      assert.ok(audit.findings.some((f) => f.problem === 'cut' && /metric 1 detail/.test(f.where)), 'shortened text must be reported as cut')
      assert.ok(audit.findings.every((f) => f.bucket === 'D'))

      // Text too long for its box even at the smallest font is cut at a word — and REPORTED
      const oversized = JSON.parse(JSON.stringify(bp))
      oversized.slides[1].steps[0].detail = long(90)
      const over = writeDeliverableFiles(oversized, 'ECON 361 oversized', tempIntegrity)
      const overReport = readDeliverableIntegrityReport(over.folderPath)!
      assert.ok(overReport.findings.some((f) => f.problem === 'cut' && /step 1 detail/.test(f.where)), 'an unavoidable cut must be reported, never silent')
      assert.ok(/^Check Slide Deck \(\.pptx\) slide 3: some text had to be shortened/.test(over.humanSteps[0]), `student must be told where to look: ${over.humanSteps[0]}`)
      assert.equal(writeDeliverableFiles(bp, 'ECON 361 clean', tempIntegrity).humanSteps[0], 'Upload the deck.', 'no warning when nothing was lost')
    } finally {
      rmSync(tempIntegrity, { recursive: true, force: true })
    }
  }

  // 3d. Cross-site course documents (live loop, ECON 320: the syllabus sat in an LMS's cloud-storage
  // bucket, so the same-origin in-tab fetch refused it). Such files are fetched WITHOUT the student's
  // session, https only, never from private hosts, and only if the bytes are a real document.
  {
    for (const h of ['localhost', '127.0.0.1', '10.2.3.4', '192.168.1.20', '172.20.0.5', '169.254.1.1', '::1', 'printer.local']) {
      assert.ok(isPrivateOrLocalHost(h), `private host not blocked: ${h}`)
    }
    for (const h of ['d2l-docbuilder-prod-us-east-1-converted.s3.us-east-1.amazonaws.com', 'instructure-uploads.s3.amazonaws.com', 'fdic.gov', 'fcbarcelona.com', '8.8.8.8']) {
      assert.ok(!isPrivateOrLocalHost(h), `public host wrongly blocked: ${h}`)
    }
    assert.ok(looksLikeDocumentBytes(Buffer.from('%PDF-1.7\n%âãÏÓ')))
    assert.ok(looksLikeDocumentBytes(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0, 0, 0, 0])))
    assert.ok(!looksLikeDocumentBytes(Buffer.from('<!DOCTYPE html><html><body>Sign in</body></html>')))
    // Google Slides text export (live 2026-12-10: decks' .pptx export was > 12 MB, text export is KBs):
    // accepted as a document and read as text; a sign-in page served as text/plain is still refused
    const deckText = Buffer.from('BIOL 210: Coral Reefs\nBleaching Thresholds\n\nDegree Heating Weeks measure accumulated heat stress\n')
    assert.ok(looksLikePlainTextDocument(deckText, 'text/plain'))
    assert.ok(!looksLikePlainTextDocument(deckText, 'text/html'), 'only declared plain text')
    assert.ok(!looksLikePlainTextDocument(Buffer.from('<!DOCTYPE html><html><body>Sign in to continue to Google</body></html>'), 'text/plain'))
    assert.ok(!looksLikePlainTextDocument(Buffer.from([0x50, 0x4b, 0x03, 0x04, 0, 0, 0, 0, 0x14, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]), 'text/plain'), 'binary bytes refused')
    assert.match(extractTextFromBuffer(deckText, 'text/plain'), /Degree Heating Weeks/)
    assert.equal((await fetchPublicDocument('http://example.edu/syllabus.pdf')).error, 'not https')
    assert.equal((await fetchPublicDocument('https://127.0.0.1/syllabus.pdf')).error, 'private or local host')
    assert.equal((await fetchPublicDocument('not a url')).ok, false)
  }

  // 3e. Tab reuse (live loop: two courses each had "FINAL PROJECT PRESENTATION" on the same LMS;
  // a title-only match handed ECON 361's page to the ECON 320 task). Reuse needs the same address,
  // or a title no other checklist item shares.
  {
    const tabs = [
      { url: 'https://lms.example.edu/dropbox/submit?db=111&ou=361', title: 'FINAL PROJECT PRESENTATION - Course 361' },
      { url: 'https://lms.example.edu/home/320', title: 'Home - Course 320' }
    ]
    const titles = ['FINAL PROJECT PRESENTATION', 'FINAL PROJECT PRESENTATION', 'CH11 H.W.']
    assert.equal(findReusableAssignmentTab(tabs, { title: 'FINAL PROJECT PRESENTATION', url: 'https://lms.example.edu/dropbox/submit?ou=320&db=222' }, 'https://lms.example.edu/dropbox/submit?ou=320&db=222', titles), null, 'same-named assignment in another course must NOT be reused')
    assert.equal(findReusableAssignmentTab(tabs, { title: 'FINAL PROJECT PRESENTATION', url: 'https://lms.example.edu/dropbox/submit?ou=361&db=111' }, 'https://lms.example.edu/dropbox/submit?ou=361&db=111#top', titles), tabs[0], 'same address (any query order / fragment) is reused')
    const ext = [{ url: 'https://www.webassign.net/web/Student/Assignment-Responses/last?dep=123', title: 'CH11 H.W. - WebAssign' }]
    assert.equal(findReusableAssignmentTab(ext, { title: 'CH11 H.W.', url: 'https://www.webassign.net/v4cgi/launch?x=1' }, 'https://www.webassign.net/v4cgi/launch?x=1', titles), ext[0], 'a unique title still matches across redirects')
    assert.equal(normalizeAssignmentAddress('https://LMS.example.edu/a/?b=2&a=1#x'), 'lms.example.edu/a?a=1&b=2')
  }

  // 3f. Self-tracking controls (live loop: a course's "final project" link was a weekly to-do list whose
  // four progress checkboxes were sent to the solver; on many platforms such boxes save on click).
  // To-do entries and "mark as done" toggles are never fillable; a to-do-only page is not a form.
  {
    const cb = (id: string, label: string) => ({ id, kind: 'checkbox' as const, label })
    const mk = (title: string, text: string, fields: Array<ReturnType<typeof cb> | { id: string; kind: 'text' | 'textarea'; label: string }>) =>
      ({
        target: { appName: 't', engine: 'chromium', windowId: '1', tabId: '1', url: 'https://lms.example.edu/x', title },
        url: 'https://lms.example.edu/x',
        title,
        documentText: `${text} ${fields.map((f) => (f.kind === 'checkbox' ? `[[CHECKBOX id="${f.id}" label="${f.label}"]]` : `[[INPUT id="${f.id}"]]`)).join(' ')}`,
        fields,
        figures: [],
        totalControlsOnPage: fields.length,
        alreadyAnsweredCount: 0,
        stepSubmitGroups: []
      }) as unknown as Parameters<typeof stripSelfTrackingControls>[0]

    const todo = mk('Week 9 To-Do List', 'Your deliverables for the week.', [
      cb('a1', 'Watch the lecture video on project guidelines'),
      cb('a2', 'Complete your presentation slides'),
      cb('a3', 'Reply to two classmates'),
      cb('a4', 'Submit your final project')
    ])
    const todoOut = stripSelfTrackingControls(todo)
    assert.equal(todoOut.fields.length, 0, 'every to-do entry is removed from fillable fields')
    assert.equal(todoOut.selfTracking?.todoChecklist, true)
    assert.deepEqual(todoOut.selfTracking?.entries.length, 4)
    assert.ok(!todoOut.documentText.includes('[[CHECKBOX') && todoOut.documentText.includes('[to-do] Complete your presentation slides'), 'entries stay readable as plain to-do text')
    const todoIntent = detectDeliverablePage(todoOut, { titleHint: 'Final Project' })
    assert.equal(todoIntent.isDeliverablePage, true, 'a to-do list describing slides routes to building the deck')
    assert.equal(todoIntent.kind, 'presentation')

    // Unlabelled-vocabulary list of plain reading tasks: still a to-do list, but no deliverable to build.
    const reading = stripSelfTrackingControls(mk('Module 3', 'Before Friday:', [cb('r1', 'Read chapter 4'), cb('r2', 'Take the practice quiz'), cb('r3', 'Watch the recorded lecture')]))
    assert.equal(reading.selfTracking?.todoChecklist, true)
    assert.equal(detectDeliverablePage(reading).isDeliverablePage, false, 'a reading checklist is not mistaken for a deliverable')

    // A real multi-select question keeps every option, even ones that read like tasks or say "Completed".
    const quizFields = [cb('q1', 'Complete a needs assessment'), cb('q2', 'Submit a budget request'), cb('q3', 'Review stakeholder input'), cb('q4', 'Completed')]
    const quiz = mk('Quiz 2', 'Which of the following are steps in program planning? Select all that apply.', quizFields)
    assert.equal(stripSelfTrackingControls(quiz), quiz, 'a multi-select question is left exactly as extracted')
    assert.equal(analyzeSelfTrackingControls(quiz).isTodoChecklist, false)

    // Ordinary answer checkboxes (not task statements) on a survey stay fillable.
    const survey = mk('Course survey', 'Tell us about your study habits.', [cb('s1', 'Morning'), cb('s2', 'Afternoon'), cb('s3', 'Evening')])
    assert.equal(stripSelfTrackingControls(survey).fields.length, 3)

    // A content page with a real answer box plus a "Mark as complete" toggle: only the toggle goes.
    const mixed = stripSelfTrackingControls(mk('Reflection', 'Write a short reflection.', [{ id: 't1', kind: 'textarea', label: 'Your reflection' }, cb('m1', 'Mark as complete')]))
    assert.deepEqual(mixed.fields.map((f) => f.id), ['t1'], 'progress toggles are never fillable, answer boxes stay')
    assert.equal(mixed.selfTracking?.todoChecklist, false)
    for (const l of ['Mark as done', 'Mark this item as complete', "I've read the syllabus", 'I have completed this activity', 'Done']) {
      assert.equal(analyzeSelfTrackingControls(mk('x', 'x', [{ id: 't', kind: 'text', label: 'Answer' }, cb('z', l)])).trackingFieldIds.join(), 'z', `"${l}" is a progress toggle`)
    }
  }

  // 4. Phrases made only of LMS interface words / dates never occupy a search-cue slot
  for (const junk of ['Attendance More Assignments', 'Hide Assignment Information', 'Due on Dec', 'Table of Contents', 'Nov 16', 'File Record Audio', 'Record Video', 'Paragraph Lato', 'Attendance More Week', 'Do List', 'To Do List']) {
    assert.ok(isUiChromePhrase(junk), `UI chrome phrase not rejected: "${junk}"`)
  }
  // "Due Dec 12 <course>" calendar/to-do widget links are not course material (live loop: one was
  // cached as a "reading" and counted as a successful lookup).
  assert.equal(isLowSubstanceSnippet({ title: 'Due Dec 12 ECON-320-351: Introduction to Tourism Economics', sourceKind: 'reading', sourceUrl: 'https://lms.example.edu/x', excerpt: 'x'.repeat(900) }), true)
  assert.equal(isLowSubstanceSnippet({ title: 'Due process in tourism regulation', sourceKind: 'reading', sourceUrl: 'https://lms.example.edu/y', excerpt: 'x'.repeat(900) }), false)

  // Linked instruction documents (live loop): the project's real spec + rubric was a Google Doc
  // linked from the lesson page (inside its content iframe) and from the assignment page. Share
  // links resolve to the provider's file download; instruction-labelled links are read first.
  assert.equal(toDirectDocumentUrl('https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/edit?usp=sharing'), 'https://docs.google.com/document/d/1AbCdEfGhIjKlMnOp/export?format=docx')
  assert.equal(toDirectDocumentUrl('https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp/edit#slide=id.p'), 'https://docs.google.com/presentation/d/1AbCdEfGhIjKlMnOp/export/txt')
  assert.equal(toDirectDocumentUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=drive_link'), 'https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOp')
  assert.equal(toDirectDocumentUrl('https://www.dropbox.com/s/abc123/rubric.pdf?dl=0'), 'https://www.dropbox.com/s/abc123/rubric.pdf?dl=1')
  assert.equal(toDirectDocumentUrl('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOp/edit'), null)
  assert.equal(toDirectDocumentUrl('https://lms.example.edu/content/view/4'), null)
  {
    const picked = pickLinkedInstructionDocs(
      [
        { text: 'week 6', href: 'https://docs.google.com/presentation/d/1SlidesWeek6xx/edit', share: true, labelled: false },
        { text: 'Project Instructions Video', href: 'https://youtu.be/abc', share: false, labelled: true },
        { text: 'Final Project Instructions', href: 'https://docs.google.com/document/d/1InstructionsDoc/edit', share: true, labelled: true },
        { text: 'This page', href: 'https://lms.example.edu/page', share: false, labelled: false },
        { text: 'Grading rubric', href: 'https://lms.example.edu/files/rubric.pdf', share: false, labelled: true }
      ],
      'https://lms.example.edu/page'
    )
    assert.equal(picked[0].text, 'Final Project Instructions', 'the instructions doc is read first')
    assert.ok(picked.some((p) => p.text === 'Grading rubric'))
    assert.ok(!picked.some((p) => /video/i.test(p.text)), 'videos are not documents')
    assert.ok(!picked.some((p) => p.href === 'https://lms.example.edu/page'), 'never the page itself')
    assert.ok(picked.length <= 3, 'bounded per run')
  }

  // Reactive grounding (live loop): a cached syllabus + Week 1/2 material let a "review the Week 16
  // slides" project skip the lookup. Numbered material the assignment names must actually be saved.
  assert.deepEqual(uncoveredNumberedCues(['Week 16', 'Tourism Economics'], ['Course Syllabus', 'Week 1 To-Do List', 'Week 2: Lecture Video and Slides']), ['Week 16'])
  assert.deepEqual(uncoveredNumberedCues(['Week 16'], ['Week 16: Lecture Video and Slides']), [])
  assert.deepEqual(uncoveredNumberedCues(['Week 1'], ['Week 16 slides']), ['Week 1'], '"Week 16" does not cover "Week 1"')

  // The lookup by navigation gives the writer its chosen sources as they were saved, not cut to
  // share a few thousand characters; and when the assignment names a unit, another unit's material
  // is not offered by word match (docs/quality/benchmark.md "The fallback path's package").
  {
    const skip = offNamedUnit(['Module 10', 'Discussion Title'])
    assert.equal(skip({ title: 'Week 6: Market Structure and Pricing' }), true, 'another unit, whatever it is counted in')
    assert.equal(skip({ title: 'Week 10: Lecture Video and Slides' }), false, 'the named number')
    assert.equal(skip({ title: 'Course Syllabus' }), false, 'no number: stays')
    assert.equal(offNamedUnit(['Tourism Economics'])({ title: 'Week 6: Market Structure' }), false, 'no unit named: nothing is skipped')

    const fbStore = new CourseModel(null).sources
    const para = (word: string, n: number): string => Array.from({ length: n }, (_, i) => `${word} harbour pricing sentence number ${i} about market structure.`).join(' ')
    const deck = para('deck', 600) // about 36,000 characters
    fbStore.upsertSnippet({ courseName: 'FB 101', title: 'Week 10: Market Structure and Pricing', sourceKind: 'slides', excerpt: deck })
    fbStore.upsertSnippet({ courseName: 'FB 101', title: 'Week 6: Harbour Pricing', sourceKind: 'slides', excerpt: para('other', 200) })
    const query = 'Module 10 discussion: market structure and harbour pricing'
    const small = fbStore.retrieveRelevantContext('FB 101', query, 8500)
    const whole = fbStore.retrieveRelevantContext('FB 101', query, 320_000, { skip })
    assert.ok(small.block.length <= 8600 && !small.block.includes('sentence number 599'), 'the old room cut the deck')
    assert.ok(whole.block.includes('deck harbour pricing sentence number 599'), 'saved and sent as read: the last sentence of the deck is there')
    assert.ok(!whole.block.includes('other harbour pricing'), 'another unit\'s deck is not offered by word match')
    assert.deepEqual(whole.sources.map((x) => x.title), ['Week 10: Market Structure and Pricing'])
  }
  assert.deepEqual(uncoveredNumberedCues(['Chapter 4', 'Module 3'], ['Chapter 4 reading', 'module 3 overview']), [])
  for (const real of ['Week 16', 'Module 3', 'Tourism Economics', 'Unit 2 Reading']) {
    assert.ok(!isUiChromePhrase(real), `real cue wrongly rejected: "${real}"`)
  }
  for (const real of ['Economy Harm Profile', 'Week 4', 'Module 3', 'Gender Division of Labor', 'Syllabus']) {
    assert.ok(!isUiChromePhrase(real), `Real cue wrongly rejected as UI chrome: "${real}"`)
  }
  const chromeNeed = assessAssignmentContextNeed({
    title: 'FINAL PROJECT PRESENTATION',
    itemType: 'Presentation',
    pageText:
      'Attendance More Assignments. Hide Assignment Information. Due on Dec 12. ' +
      'Complete the "Economy Harm Profile" for your policy in your PowerPoint.',
    pageUrl: `${lms}/d2l/lms/dropbox/user/folder_submit_files.d2l?ou=184503`,
    isDeliverable: true
  })
  for (const cue of chromeNeed.cues) {
    assert.ok(!isUiChromePhrase(cue), `UI chrome leaked into cues: "${cue}"`)
  }
  assert.ok(chromeNeed.cues.includes('Economy Harm Profile'), `Real cue lost: ${chromeNeed.cues.join(' | ')}`)

  // 5. Script-driven table of contents: syllabus/readings outrank chrome; the open entry is skipped
  const tocRanked = rankInPageNavEntries(
    [
      { text: 'FINAL PROJECT & PRESENTATION', context: 'module: contains 0 sub-modules', selected: true },
      { text: 'Bookmarks', context: '', selected: false },
      { text: 'Table of Contents', context: '', selected: false },
      { text: 'Module 9 - Nov 2–6 Environmental Ethics', context: '', selected: false },
      { text: 'SYLLABUS', context: '', selected: false },
      { text: 'READINGS', context: 'module: contains 12 sub-modules', selected: false }
    ],
    ['Economy Harm Profile'],
    'ECON/WGSS-361 FINAL PROJECT PRESENTATION',
    new Set()
  ).map((e) => e.text)
  assert.equal(tocRanked[0], 'SYLLABUS', `Syllabus should be expanded first: ${tocRanked.join(' | ')}`)
  assert.equal(tocRanked[1], 'READINGS', `Readings should be expanded second: ${tocRanked.join(' | ')}`)
  const openIdx = tocRanked.indexOf('FINAL PROJECT & PRESENTATION')
  assert.ok(openIdx === -1 || openIdx > 1, `Already-open TOC entry must be skipped or demoted below syllabus/readings: ${tocRanked.join(' | ')}`)
  assert.ok(!tocRanked.includes('Bookmarks') && !tocRanked.includes('Table of Contents'), 'TOC chrome must be skipped')
  const childRanked = rankInPageNavEntries(
    [
      { text: 'Module 9 - Nov 2–6 Environmental Ethics', context: '', selected: false },
      { text: 'Week 9 Readings: Ecofeminism', context: '', selected: false }
    ],
    [],
    'ECON/WGSS-361 FINAL PROJECT PRESENTATION',
    new Set(['syllabus', 'readings']),
    new Set(['week 9 readings: ecofeminism'])
  ).map((e) => e.text)
  assert.equal(childRanked[0], 'Week 9 Readings: Ecofeminism', 'Children of an opened folder should be descended into first')

  // 6. Scanned (image-only) PDFs are detected so their pages go to the AI reader instead of
  // caching a repeated database footer as if it were the reading
  const footer = 'Barker, Drucilla, and Feiner, Susan F.. Liberating Economics. Ann Arbor: University of Michigan Press, 2009. ProQuest ebrary.\nCopyright © 2009. University of Michigan Press. All rights reserved.\n'
  assert.ok(looksLikeScannedPdfText(footer.repeat(18), 3_310_468), 'Scanned 3.3 MB chapter with only a repeated footer must be flagged')
  const realText = Array.from({ length: 400 }, (_, i) => `Line ${i}: feminist economists argue that unpaid care work sustains market production (${i}).`).join('\n')
  assert.ok(!looksLikeScannedPdfText(realText, 900_000), 'Text PDF must not be flagged as scanned')
  assert.ok(!looksLikeScannedPdfText('short memo text', 20_000), 'Small PDFs are never flagged')
  assert.ok(
    looksLikeViewerChrome('PDF.js viewer\n\nThumbnails\n\nDocument Outline\n\nAttachments\n\nLayers\n\nCurrent Outline Item\n\nPrevious\n\nNext\n\nHighlight All\n\nMatch Case'),
    'pdf.js toolbar text must never be cached as a reading'
  )
  assert.ok(!looksLikeViewerChrome(realText), 'Real reading text is not viewer chrome')

  // 7. Glyph-code noise from PDFs whose fonts lack a Unicode map is detected and never cached
  const glyphNoise = '!"#$%\n&\n\'&(%)$*%+),"%+-&./"%"#,/&0$1$-"2#$%)\nD>7L!7L!6!\nU!JKHLL\n87LFAB!7N!F>A!PA<6KF5ANF!HW!/H5ANU!\n0ANBAKU!6NB!1AEC687FM!1FCB7AL!6NB!PA<6KF5ANF!HW!"JHNH57JLU!\n'.repeat(40)
  assert.ok(looksLikeGarbledText(glyphNoise), 'Glyph-code noise must be flagged as garbled')
  assert.ok(looksLikeScannedPdfText(glyphNoise, 250_000), 'Garbled PDF text must be routed to the AI page reader')
  assert.ok(!looksLikeGarbledText(realText), 'Real English prose is not garbled')
  // Font-cipher noise like a real syllabus PDF without a Unicode map: each glyph maps to a shifted code
  const prose = 'The final project asks you to design a policy that improves the economic autonomy of women in a community of your choice and to evaluate its harms with the ethical frameworks from this course. '.repeat(12)
  const cipher = prose.replace(/[A-Za-z]/g, (ch) => String.fromCharCode(33 + ((ch.charCodeAt(0) * 7) % 58)))
  assert.ok(looksLikeGarbledText(cipher), 'Substitution-cipher glyph noise must be flagged')
  const formulas = Array.from({ length: 40 }, (_, i) => `In model ${i}, Y = C + I + G + (X - M); the MPC is 0.${i % 9 + 1}, so the multiplier is 1/(1 - MPC) and the change in output equals the multiplier times the change in spending.`).join(' ')
  assert.ok(!looksLikeGarbledText(formulas), 'Formula-heavy but real economics text must not be flagged')
  assert.ok(
    isLowSubstanceSnippet({ title: 'ECON_WGSS 361 Syllabus Fall 2026', sourceKind: 'syllabus', sourceUrl: `${lms}/content/enforced/184503/Syllabus.pdf`, excerpt: glyphNoise }),
    'A cached garbled syllabus must be pruned'
  )

  console.log('✓ Unit tests passed (calc-engine, JSON repair, URL redaction, semantic dedup, grounding/citation regressions)')
}

async function runLlmRouterTests(): Promise<void> {
  // Regression (live loop, 2026-12-10): a free-tier DAILY cap ("…requests per day… Please retry in
  // 15h26m52s") was retried on 15–95 s countdowns that could never succeed, and the waits were
  // invisible in the log. Used-up models are skipped; when every model on every key is used up the
  // call fails once with the real reset time, and the pause lasts until then.
  {
    const dailyBody = (model: string) =>
      JSON.stringify({
        error: {
          code: 429,
          status: 'RESOURCE_EXHAUSTED',
          message: `You exceeded your current quota.\n* Quota exceeded for metric: generativelanguage.googleapis.com/generate_content_free_tier_requests, limit: 20, model: ${model}, description: Generate content requests per day limit exceeded on Free Tier.\nPlease retry in 15h26m52.843030862s.`,
          details: [{ '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '55612s' }]
        }
      })
    const sample = new Error(dailyBody('gemini-x-flash'))
    assert.equal(isDailyQuotaError(sample), true)
    assert.equal(isDailyQuotaError(new Error('429 Too Many Requests: requests per minute')), false)
    const parsed = parseRetryDelayMs(sample)!
    assert.ok(Math.abs(parsed - 55_612_843) < 1000, `parses 15h26m52.8s (got ${parsed})`)
    assert.equal(parseRetryDelayMs(new Error('Please retry in 38.4s')), 38_400)
    assert.equal(formatWaitDuration(42), '42s')
    assert.equal(formatWaitDuration(190), '3m 10s')
    assert.equal(formatWaitDuration(29_520), '8h 12m')

    let backupCapped = false
    const hits = { primary: 0, backup: 0 }
    const srv = http.createServer((req, res) => {
      const role = String(req.headers['x-goog-api-key'] || '').includes('PRIMARY') ? 'primary' : 'backup'
      hits[role]++
      const model = decodeURIComponent((req.url || '').match(/models\/([^:]+):/)?.[1] || '')
      req.resume()
      if (role === 'primary' || backupCapped) {
        res.writeHead(429, { 'content-type': 'application/json' })
        res.end(dailyBody(model))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ candidates: [{ content: { role: 'model', parts: [{ text: '{"ok":true}' }] }, finishReason: 'STOP' }] }))
    })
    await new Promise<void>((r) => srv.listen(0, '127.0.0.1', () => r()))
    const port = (srv.address() as { port: number }).port
    const events: LlmAttemptEvent[] = []
    setLlmAttemptObserver((e) => events.push(e))
    const call = () =>
      generateStructuredJson({
        apiKey: 'AIzaFAKE-PRIMARY-daily-test',
        backupApiKey: 'AIzaFAKE-BACKUP-daily-test',
        tier: 'deep',
        taskRole: 'deliverable',
        systemInstruction: 'Return JSON.',
        promptText: 'x',
        signal: AbortSignal.timeout(10_000),
        endpointOverride: { gemini: `http://127.0.0.1:${port}` }
      })
    try {
      const r1 = await call()
      assert.equal(r1.usedBackup, true, 'used-up primary fails over to the backup key')
      const primaryFirst = hits.primary
      assert.ok(primaryFirst >= 2, 'each primary model was tried once')
      assert.ok(events.some((e) => e.kind === 'daily-cap' && e.keyRole === 'primary'), 'daily cap is reported, not silent')

      hits.primary = 0
      const r2 = await call()
      assert.equal(r2.usedBackup, true)
      assert.equal(hits.primary, 0, 'used-up models are skipped without spending a request')
      assert.ok(events.some((e) => e.kind === 'skipped-daily-cap'))

      backupCapped = true
      const err = await call().then(
        () => null,
        (e: unknown) => e
      )
      assert.ok(err instanceof DailyQuotaExhaustedError, 'every model on every key used up → one clear error')
      const waitMs = computeRateLimitWaitMs(err, 0)
      assert.ok(waitMs > 14 * 3_600_000, `pause lasts until the quota resets, not 95 s (got ${formatWaitDuration(waitMs / 1000)})`)
      assert.ok(!/AIza/.test(events.map((e) => e.detail).join(' ')), 'attempt reports never contain keys')
    } finally {
      setLlmAttemptObserver(null)
      srv.close()
    }
  }

  assert.equal(detectProviderFromKey('AIzaSyFakeGeminiKey12345'), 'gemini')
  assert.equal(detectProviderFromKey('sk-or-v1-fake-openrouter'), 'openrouter')
  assert.equal(detectProviderFromKey('sk-ant-api03-fake-claude'), 'anthropic')
  assert.equal(detectProviderFromKey('sk-proj-fake-openai'), 'openai')
  assert.equal(providerDisplayName('openrouter'), 'OpenRouter')

  // Verify 5-Role late-2026 Pareto model routing
  assert.equal(resolveModelForProvider('openrouter', 'turbo', undefined, 'scan'), 'anthropic/claude-haiku-5.5')
  assert.equal(resolveModelForProvider('openrouter', 'turbo', undefined, 'solve-turbo'), 'openai/gpt-6.1-terra')
  assert.equal(resolveModelForProvider('openrouter', 'deep', undefined, 'solve-deep'), 'google/gemini-4-neon')
  assert.equal(resolveModelForProvider('openrouter', 'deep', undefined, 'deliverable'), 'anthropic/claude-sonnet-5.5')
  assert.equal(resolveModelForProvider('anthropic', 'deep', undefined, 'solve-deep'), 'claude-opus-5-5')
  assert.equal(resolveModelForProvider('gemini', 'deep', undefined, 'deliverable'), 'gemini-3.5-flash')
  assert.equal(resolveModelForProvider('gemini', 'turbo', undefined, 'solve-turbo'), 'gemini-3.5-flash-lite')

  // Regression (Lamaku run 7): a 429 during AI page reading cancelled the reading instead of
  // pausing. withRateLimitPause must pause and resume on quota errors, retry transient overloads,
  // rethrow other errors immediately, and give up only after the wait budget.
  {
    const ac = new AbortController()
    let calls = 0
    const waits: number[] = []
    const out = await withRateLimitPause(
      async () => {
        calls++
        if (calls <= 2) throw new Error('{"error":{"code":429,"message":"You exceeded your current quota"}}')
        return 'ok'
      },
      ac.signal,
      { computeWaitMs: () => 5, onWait: (_sec, attempt) => waits.push(attempt) }
    )
    assert.equal(out, 'ok', 'resumes after rate-limit pauses')
    assert.equal(calls, 3)
    assert.ok(waits.includes(1) && waits.includes(2), 'reports each pause')

    let overloadCalls = 0
    const out2 = await withRateLimitPause(async () => {
      if (++overloadCalls === 1) throw new Error('Gemini HTTP 503 UNAVAILABLE')
      return 'ok2'
    }, ac.signal)
    assert.equal(out2, 'ok2', 'retries transient overloads')

    let otherCalls = 0
    await assert.rejects(
      withRateLimitPause(async () => {
        otherCalls++
        throw new Error('Solver returned no response (RECITATION)')
      }, ac.signal, { computeWaitMs: () => 5 }),
      /RECITATION/
    )
    assert.equal(otherCalls, 1, 'non-rate-limit errors are not retried')

    let capCalls = 0
    await assert.rejects(
      withRateLimitPause(async () => {
        capCalls++
        throw new Error('429 RESOURCE_EXHAUSTED')
      }, ac.signal, { computeWaitMs: () => 2, maxWaits: 3 }),
      /429/
    )
    assert.equal(capCalls, 4, 'stops after the wait budget')
  }

  // Regression (Lamaku run 8): a dropped connection ("fetch failed", DNS hiccup) failed the whole
  // task on the first try. Network drops are transient: retried with a longer backoff.
  {
    const undiciStyle = Object.assign(new TypeError('fetch failed'), { cause: Object.assign(new Error('getaddrinfo ENOTFOUND generativelanguage.googleapis.com'), { code: 'ENOTFOUND' }) })
    for (const e of [undiciStyle, new Error('read ECONNRESET'), new Error('socket hang up'), new Error('connect ETIMEDOUT 1.2.3.4:443'), new Error('getaddrinfo EAI_AGAIN host')]) {
      assert.ok(isTransientNetworkError(e) && isTransientOverload(e), `network drop not treated as transient: ${String(e)}`)
    }
    assert.ok(!isTransientNetworkError(new Error('Gemini HTTP 400: invalid argument')))
    assert.ok(!isTransientNetworkError(new Error('API key not valid')))
    assert.ok(transientRetryDelayMs(undiciStyle, 1) >= 4000, 'network drops wait long enough for Wi-Fi to reconnect')
    // Live loop: a "high demand" 503 failed the ECON 320 deck after ~9 s of retries. Overloads now
    // escalate to minute-long waits before a task may fail.
    assert.equal(transientRetryDelayMs(new Error('503 UNAVAILABLE'), 1), 2000)
    const overloadBudgetMs = [1, 2, 3, 4, 5, 6].reduce((t, n) => t + transientRetryDelayMs(new Error('This model is currently experiencing high demand'), n), 0)
    assert.ok(overloadBudgetMs >= 120_000, `overload retries must span minutes, got ${overloadBudgetMs} ms`)
    const ac2 = new AbortController()
    let netCalls = 0
    const ok = await withRateLimitPause(async () => {
      if (++netCalls === 1) throw undiciStyle
      return 'back online'
    }, ac2.signal)
    assert.equal(ok, 'back online')
  }

  // Verify deterministic Bucket A / B / C / D root-cause classifier
  assert.equal(
    classifyFailureBucket({
      payloadHadField: false,
      expectedFigureAttached: true,
      solverValue: '',
      submittedValue: '',
      expectedValue: '5.967',
      solverMatchesExpected: false
    }).bucket,
    'A-wrapper'
  )
  assert.equal(
    classifyFailureBucket({
      payloadHadField: true,
      expectedFigureAttached: true,
      solverValue: '5.967',
      submittedValue: '3.376',
      expectedValue: '5.967',
      solverMatchesExpected: true
    }).bucket,
    'D-dom-submit'
  )
  assert.equal(
    classifyFailureBucket({
      payloadHadField: true,
      expectedFigureAttached: true,
      solverValue: '18.324',
      submittedValue: '18.324',
      expectedValue: '15.188',
      solverMatchesExpected: false,
      calcExprProvided: false
    }).bucket,
    'C-math-format'
  )
  assert.equal(
    classifyFailureBucket({
      payloadHadField: true,
      expectedFigureAttached: true,
      solverValue: '0',
      submittedValue: '0',
      expectedValue: '3',
      solverMatchesExpected: false,
      calcExprProvided: true
    }).bucket,
    'B-model'
  )

  // 7) External platform stale /logout & session-expired wall detection (zero password inputs)
  assert.equal(
    isLoginWallSnapshot({
      url: 'https://account.cengage.com/logout/success',
      title: 'Logout - Cengage Learning',
      pageText: 'You have been logged out of Cengage. Close this window or log back in.',
      links: [],
      hasPasswordInput: false,
      capturedAt: Date.now()
    }),
    true,
    'Stale /logout/success page must be detected as a login wall even without password inputs'
  )
  assert.equal(
    isLoginWallSnapshot({
      url: 'https://portal.edu/d2l/common/dialogs/quickLink/quickLink.d2l?ou=123',
      title: 'Launch External Tool',
      pageText: 'Click Launch External Tool to open your courseware via Single Sign-On.',
      links: [{ text: 'Launch External Tool', href: 'https://portal.edu/lti/launch', context: '' }],
      hasPasswordInput: false,
      capturedAt: Date.now()
    }),
    false,
    'LTI airlock launch page must NOT be mistaken for a login wall'
  )

  // Local mock server: OpenAI endpoint returns HTTP 429; OpenRouter backup returns HTTP 200 JSON!
  resetRateLimitPacerForTests()
  let primaryHits = 0
  let backupHits = 0
  const mockLlm = http.createServer((req, res) => {
    if (req.url === '/primary') {
      primaryHits++
      res.writeHead(429, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ error: { message: 'Rate limit exceeded (429)' } }))
      return
    }
    backupHits++
    res.writeHead(200, { 'Content-Type': 'application/json' })
    res.end(
      JSON.stringify({
        choices: [{ message: { content: JSON.stringify({ answers: [{ id: 'af_1', value: '42' }] }) }, finish_reason: 'stop' }]
      })
    )
  })
  await new Promise<void>((r) => mockLlm.listen(0, '127.0.0.1', () => r()))
  const addr = mockLlm.address()
  const port = typeof addr === 'object' && addr ? addr.port : 0
  try {
    const primaryKey = 'sk-proj-primary-rate-limited'
    const backupKey = 'sk-or-v1-backup-healthy'
    const fp = keyFingerprint(primaryKey)
    assert.ok(
      fp.length > 0 && !fp.includes('sk-proj') && !fp.includes('primary'),
      'keyFingerprint must never expose raw key characters'
    )

    // 1) Primary returns HTTP 429 -> fails over to Backup and records Primary cooldown
    let failoverFired = false
    const res = await generateStructuredJson({
      apiKey: primaryKey,
      backupApiKey: backupKey,
      tier: 'turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Solve af_1',
      signal: AbortSignal.timeout(5000),
      endpointOverride: {
        openai: `http://127.0.0.1:${port}/primary`,
        openrouter: `http://127.0.0.1:${port}/backup`
      },
      onFailover: (from, to) => {
        if (from === 'openai' && to === 'openrouter') failoverFired = true
      }
    })
    assert.equal(failoverFired, true, 'Expected instant failover callback from openai -> openrouter')
    assert.equal(res.usedBackup, true)
    assert.equal(res.provider, 'openrouter')
    assert.ok(res.text.includes('"42"'))
    assert.equal(primaryHits, 1, 'First call should hit primary once before failing over')
    assert.equal(backupHits, 1, 'First call should fall back to backup once')
    assert.ok(
      getProviderCooldownRemainingMs('openai', primaryKey) > 0,
      'Primary cooldown must be recorded after HTTP 429'
    )

    // 2) Second immediate call with same Primary + Backup keys routes DIRECTLY to Backup (0 primary calls!)
    primaryHits = 0
    backupHits = 0
    let directCooldownReason = ''
    const res2 = await generateStructuredJson({
      apiKey: primaryKey,
      backupApiKey: backupKey,
      tier: 'turbo',
      systemInstruction: 'Return JSON.',
      promptText: 'Solve af_2',
      signal: AbortSignal.timeout(5000),
      endpointOverride: {
        openai: `http://127.0.0.1:${port}/primary`,
        openrouter: `http://127.0.0.1:${port}/backup`
      },
      onFailover: (from, to, reason) => {
        if (from === 'openai' && to === 'openrouter') directCooldownReason = reason
      }
    })
    assert.equal(res2.usedBackup, true, 'Second call during cooldown must use backup')
    assert.equal(res2.provider, 'openrouter')
    assert.equal(primaryHits, 0, 'Second call during active cooldown must make 0 calls to primary')
    assert.equal(backupHits, 1, 'Second call during active cooldown must route directly to backup')
    assert.ok(directCooldownReason.includes('cooldown'), 'Expected cooldown failover notification reason')
    assert.ok(res2.text.includes('"42"'))

    console.log(
      '✓ LLM Router tests passed (4-provider key detection + instant HTTP 429 failover + cooldown direct-to-backup routing)'
    )
  } finally {
    resetRateLimitPacerForTests()
    await new Promise<void>((r) => mockLlm.close(() => r()))
  }
}

const WEBASSIGN_FIXTURE_HTML = `<!doctype html><html><body>
  <header><nav><button type="button" id="nav-grades">Grades</button></nav></header>
  <h1>CH11 H.W. — WebAssign</h1>
  <div class="question" id="q1">
    <h3>1. [– / 5 Points] DETAILS</h3>
    <span class="wa-mark-correct" aria-label="Correct" style="display:none">✓</span>
    <p>Test H<sub>0</sub> at alpha = 10<sup>-3</sup></p>
    <img width="140" height="42" alt="A button hyperlink to the SALT program that reads: Use SALT." src="https://example.com/salt.png" />
    <label for="q1a">Part (a): Sample mean</label>
    <input id="q1a" type="text" value="14.2" />
    <button type="button">Submit Answer</button>
  </div>
  <div class="question" id="q2">
    <h3>2. [8 / 9 Points] DETAILS · 1 of 5 submissions used</h3>
    <div class="part">
      <span class="outer"><span class="inner"><input id="q2a" type="text" value="0.05" /></span></span>
      <span class="mark"><img width="16" height="16" alt="Correct: Your answer is correct." src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" /></span>
    </div>
    <div class="part">
      <span class="outer"><span class="inner"><input id="q2b" type="text" value="3.376" /></span></span>
      <span class="mark"><img width="16" height="16" alt="Incorrect: Your answer is incorrect." src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" /></span>
    </div>
    <button type="button">Submit Answer</button>
  </div>
  <div class="question" id="q3">
    <h3>3. [2 / 5 Points] DETAILS · 4 of 5 submissions used</h3>
    <div>
      <input id="q3a" type="text" value="0.99" />
      <span class="wa-mark-incorrect" aria-label="Incorrect">✗</span>
    </div>
    <button type="button">Submit Answer</button>
  </div>
  <div class="question" id="q4">
    <h3>4. [– / 4 Points] DETAILS</h3>
    <input id="q4a" type="text" />
    <div id="q4b-wrap" style="display:none"><input id="q4b" type="text" aria-label="Part b" /></div>
    <button type="button" onclick="if(document.getElementById('q4a').value) document.getElementById('q4b-wrap').style.display='block';">Submit Answer</button>
  </div>
</body></html>`

async function runDomTests(): Promise<void> {
  const win = new BrowserWindow({ show: false, width: 1000, height: 800 })
  await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(WEBASSIGN_FIXTURE_HTML))
  const script = buildExtractorScript()
  const snap = JSON.parse(await win.webContents.executeJavaScript(script))

  assert.equal(snap.stepSubmitGroups.length, 4)
  const [g1, g2, g3, g4] = snap.stepSubmitGroups
  assert.equal(g1.submissionState, 'unsubmitted', 'Q1 hidden grade icon must not override [– / 5 Points]')
  assert.equal(g1.filledInputCount, 1)
  assert.equal(g2.submissionState, 'submitted')
  assert.equal(g2.incorrectFieldIds.length, 1, 'Q2 nested-span text input with sibling [IMG: Incorrect] must be caught')
  assert.equal(g2.remainingAttempts, 4)
  assert.equal(g3.remainingAttempts, 1, 'Q3 last safety attempt must parse as 1')
  assert.equal(g4.unansweredFieldIds.length, 1)
  assert.equal(snap.figures.length, 0, 'Use SALT button hyperlink image must be filtered out')
  assert.ok(snap.documentText.includes('H_0') && snap.documentText.includes('10^(-3)'))
  assert.ok(snap.documentText.includes('[ALREADY CORRECT: "0.05"]'))
  assert.ok(snap.documentText.includes('PREVIOUS_WRONG_ANSWER="3.376"'))

  // Answer-wall unlock simulation on Q4
  await win.webContents.executeJavaScript(`
    document.getElementById('q4a').value = '4';
    document.querySelector('[data-af-qsubmit="Q4"]').click();
  `)
  const snapAfter = JSON.parse(await win.webContents.executeJavaScript(script))
  assert.equal(snapAfter.stepSubmitGroups[3].unansweredFieldIds.length, 1, 'Part (b) should unlock after Q4 Submit Answer')
  assert.ok(snapAfter.fields.some((f: { label: string }) => f.label === 'Part b'))

  // Ensure final-submit NEVER clicks a top-bar "Grades" navigation button
  const finNav = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit')))
  assert.equal(finNav.kind, 'none', 'final-submit must never click a header/nav Grades link')
  win.close()
  console.log('✓ Headless Electron DOM tests passed (nested-span feedback, hidden icons, attempts, SALT filter, answer-wall, Grades-nav guard)')
}

async function waitForPageLoad(win: BrowserWindow): Promise<void> {
  await new Promise<void>((resolve) => {
    const done = (): void => {
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(done, 1500)
    win.webContents.once('did-finish-load', done)
  })
}

async function runMockPortalE2ETests(): Promise<void> {
  const srv = await startMockPortalServer(0)
  const win = new BrowserWindow({ show: false, width: 1100, height: 850 })
  const instantVis = { speed: 'instant' as const, showGlow: false, scrollToField: false, accent: '#2563eb' }

  try {
    // ── Archetype 1: Multi-Part Quant HW (Dirty Tracker + Calc Engine + Answer Wall + POST Reload) ──
    await win.loadURL(`${srv.url}/portal/quant-hw`)
    const quantAnswers: Record<string, { action: 'fill' | 'check' | 'select'; value: string }> = {
      mq1_chi2: {
        action: 'fill',
        value: evaluateSafeCalcExpr(
          '((42-35)**2/35) + ((8-15)**2/15) + ((28-35)**2/35) + ((22-15)**2/15)',
          3
        )!
      },
      mq1_df: { action: 'fill', value: '1' },
      mq1_pval: { action: 'check', value: '3' }, // index 3 = "P-value < 0.005" (unlocked after Part a/b submit!)
      mq2_fv: { action: 'fill', value: evaluateSafeCalcExpr('2500 * (1 + 0.06/4)**(4*5)', 2)! },
      mq2_interest: { action: 'fill', value: evaluateSafeCalcExpr('2500 * (1 + 0.06/4)**(4*5) - 2500', 2)! },
      mq3_peak: { action: 'check', value: '3' }, // Q4
      mq3_total: { action: 'fill', value: evaluateSafeCalcExpr('12 + 18 + 15 + 27', 0)! },
      mq4_slope: { action: 'fill', value: evaluateSafeCalcExpr('0.80 * (15 / 4)', 0)! },
      mq4_intercept: { action: 'fill', value: evaluateSafeCalcExpr('50 - 3 * 10', 0)! },
      mq4_dir: { action: 'select', value: 'Positive linear association' }
    }

    for (let step = 0; step < 8; step++) {
      const snap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
      assert.equal(snap.figures.length, 1, 'Only the real revenue bar chart figure should be extracted (not tool button)')
      const nextGroup = (snap.stepSubmitGroups as Array<{ groupId: string; unansweredFieldIds: string[] }>).find(
        (g) => g.unansweredFieldIds.length > 0
      )
      if (!nextGroup) break
      const targetFields = (snap.fields as Array<{ id: string; kind: string; label: string }>).filter((f) =>
        nextGroup.unansweredFieldIds.includes(f.id)
      )
      for (const f of targetFields) {
        const domName: string = await win.webContents.executeJavaScript(
          `(function(){ var e = document.querySelector('[data-af-id="${f.id}"], [data-af-id="${f.id}_0"]'); return e ? (e.name || e.id) : ''; })()`
        )
        const plan = quantAnswers[domName]
        assert.ok(plan, `Expected answer plan for ${domName}`)
        const valueToApply =
          f.kind === 'radio-group' && plan.action === 'check'
            ? `${f.id}_${plan.value}`
            : plan.value
        const fillRes = JSON.parse(
          await win.webContents.executeJavaScript(
            buildSingleFieldAsyncScript({ id: f.id, action: plan.action, value: valueToApply }, instantVis)
          )
        )
        assert.equal(fillRes.ok, true, `Fill failed for ${domName}: ${fillRes.reason}`)
      }
      const reloadP = waitForPageLoad(win)
      await win.webContents.executeJavaScript(
        `document.querySelector('[data-af-qsubmit="${nextGroup.groupId}"]').click()`
      )
      await reloadP
    }

    // ── Archetype 2: Single-Page Graded Quiz + Header "Grades" Guard (1 Attempt Only) ──
    await win.loadURL(`${srv.url}/portal/single-page-quiz`)
    const quizSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
    assert.equal(quizSnap.fields.length, 4)
    const quizPlans: Record<string, { action: 'fill' | 'check' | 'select'; value: string }> = {
      qz_q1: { action: 'check', value: '0' },
      qz_q2: { action: 'select', value: 'Central Limit Theorem' },
      qz_q3: { action: 'fill', value: evaluateSafeCalcExpr('1 - 0.35', 2)! },
      qz_q4: { action: 'fill', value: 'We reject the null hypothesis because the observed result is statistically significant.' }
    }
    for (const f of quizSnap.fields as Array<{ id: string; kind: string }>) {
      const domName: string = await win.webContents.executeJavaScript(
        `(function(){ var e = document.querySelector('[data-af-id="${f.id}"], [data-af-id="${f.id}_0"]'); return e ? e.name : ''; })()`
      )
      const plan = quizPlans[domName]
      const val = f.kind === 'radio-group' ? `${f.id}_${plan.value}` : plan.value
      const res = JSON.parse(
        await win.webContents.executeJavaScript(
          buildSingleFieldAsyncScript({ id: f.id, action: plan.action, value: val }, instantVis)
        )
      )
      assert.equal(res.ok, true, `Quiz fill failed on ${domName}`)
    }
    const quizReload = waitForPageLoad(win)
    const quizSubNav = JSON.parse(await win.webContents.executeJavaScript(buildStepNavigationScript('final-submit')))
    assert.equal(quizSubNav.kind, 'clicked', 'final-submit must click Submit Quiz, not header Grades')
    await quizReload

    // ── Archetype 3: Multi-Step Wizard (3 Pages) ──
    await win.loadURL(`${srv.url}/portal/step-wizard`)
    const wizPlans: Record<string, { action: 'fill' | 'check' | 'select'; value: string }> = {
      wiz_1: { action: 'check', value: '1' },
      wiz_2: { action: 'fill', value: evaluateSafeCalcExpr('(110 / 110) * 100', 0)! },
      wiz_3: { action: 'select', value: 'Expansionary monetary policy' }
    }
    for (let wStep = 1; wStep <= 3; wStep++) {
      const wSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
      assert.equal(wSnap.fields.length, 1, `Wizard step ${wStep} should have 1 field`)
      const f = wSnap.fields[0]
      const domName: string = await win.webContents.executeJavaScript(
        `(function(){ var e = document.querySelector('[data-af-id="${f.id}"], [data-af-id="${f.id}_0"]'); return e ? e.name : ''; })()`
      )
      const plan = wizPlans[domName]
      const val = f.kind === 'radio-group' ? `${f.id}_${plan.value}` : plan.value
      const res = JSON.parse(
        await win.webContents.executeJavaScript(
          buildSingleFieldAsyncScript({ id: f.id, action: plan.action, value: val }, instantVis)
        )
      )
      assert.equal(res.ok, true)
      const navReload = waitForPageLoad(win)
      const navRes = JSON.parse(
        await win.webContents.executeJavaScript(
          buildStepNavigationScript(wStep < 3 ? 'advance' : 'final-submit')
        )
      )
      assert.equal(navRes.kind, 'clicked', `Wizard step ${wStep} should click Next/Finish`)
      await navReload
    }

    // ── Archetype 4: Non-Form Project Dropbox (Comments-Trap Guard + Real .pptx / .docx / Script Builder) ──
    await win.loadURL(`${srv.url}/portal/project-dropbox`)
    const dropSnap = JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript()))
    assert.equal(dropSnap.hasFileUpload, true, 'Project dropbox must detect <input type="file">')
    const delivCheck = detectDeliverablePage(dropSnap, {
      titleHint: 'Final Project Presentation & Paper',
      itemTypeHint: 'Presentation'
    })
    assert.equal(delivCheck.isDeliverablePage, true, 'Must classify project dropbox as non-form deliverable')
    assert.equal(delivCheck.hasOnlyCommentInputs, true, 'Must recognize Dropbox Comments textarea as comment-only')
    assert.equal(delivCheck.kind, 'mixed', 'Must detect both Presentation & Paper requirements')
    assert.equal(delivCheck.requiresRecording, true, 'Must detect 5-minute spoken presentation requirement')

    const tempOut = mkdtempSync(join(tmpdir(), 'af-deliv-test-'))
    try {
      const summary = writeDeliverableFiles(
        {
          title: 'Renewable Energy Adoption in Hawaii',
          subtitle: 'SUST-335 Final Project',
          kind: 'mixed',
          slides: [
            {
              heading: 'Executive Thesis',
              bullets: ['Hawaii targets 100% renewable electricity by 2045', 'Solar + battery storage lead transition'],
              speakerNotes: 'Good morning everyone. Today I will examine Hawaii’s path to 100 percent clean energy.'
            },
            {
              heading: 'Policy Comparison',
              bullets: ['RPS mandates accelerated utility investment', 'Grid resilience remains key priority'],
              speakerNotes: 'Next, let us compare renewable portfolio standards across the islands.'
            }
          ],
          sections: [
            {
              heading: 'Introduction',
              paragraphs: ['Hawaii has one of the most ambitious clean energy mandates in the United States.']
            }
          ],
          citations: ['Hawaii State Energy Office (2025). Clean Energy Progress Report.'],
          humanStepsRemaining: [
            'Review slides in PowerPoint or Keynote',
            'Record your 5-minute spoken presentation using the Teleprompter Script',
            'Upload the .pptx file on the assignment submission page'
          ]
        },
        'SUST-335',
        tempOut
      )
      assert.equal(summary.files.length, 3, 'Should generate .pptx, Teleprompter .md, and .docx')
      const mixedIntegrity = readDeliverableIntegrityReport(summary.folderPath)
      assert.ok(mixedIntegrity && mixedIntegrity.findings.length === 0, `mixed deliverable lost model output: ${JSON.stringify(mixedIntegrity?.findings.slice(0, 3))}`)
      const pptxFile = summary.files.find((f) => f.kind === 'pptx')!
      const docxFile = summary.files.find((f) => f.kind === 'docx')!
      const scriptFile = summary.files.find((f) => f.kind === 'script')!
      assert.ok(existsSync(pptxFile.path) && existsSync(docxFile.path) && existsSync(scriptFile.path))
      const pptxBuf = readFileSync(pptxFile.path)
      const docxBuf = readFileSync(docxFile.path)
      // Verify genuine PK\x03\x04 ZIP header & valid OOXML entry names
      assert.equal(pptxBuf.readUInt32LE(0), 0x04034b50, 'Generated .pptx must be a valid ZIP OOXML file')
      assert.ok(pptxBuf.toString('latin1').includes('ppt/slides/slide1.xml'))
      assert.ok(
        pptxBuf.toString('latin1').includes('ppt/notesSlides/notesSlide1.xml'),
        'Generated .pptx must embed native PowerPoint speaker notes'
      )
      assert.equal(docxBuf.readUInt32LE(0), 0x04034b50, 'Generated .docx must be a valid ZIP OOXML file')
      assert.ok(docxBuf.toString('latin1').includes('word/document.xml'))
      assert.ok(
        docxBuf.toString('latin1').includes('word/styles.xml'),
        'Generated .docx must include academic word/styles.xml'
      )
      assert.ok(readFileSync(scriptFile.path, 'utf8').includes('Teleprompter Speaker Script'))
      // Round-trip pure-Node document extraction on generated .pptx & .docx
      const extractedPptx = extractTextFromBuffer(pptxBuf, 'slides.pptx')
      assert.ok(
        extractedPptx.includes('Renewable Energy Adoption in Hawaii') &&
          extractedPptx.includes('100 percent clean energy'),
        'Document extractor must read both slide text and embedded speaker notes from .pptx'
      )
      const extractedDocx = extractTextFromBuffer(docxBuf, 'paper.docx')
      assert.ok(
        extractedDocx.includes('most ambitious clean energy mandates'),
        'Document extractor must read paragraphs from .docx'
      )
    } finally {
      rmSync(tempOut, { recursive: true, force: true })
    }

    // ── Reactive Grounding Triage + Chaos Web-Invariant Fixtures ──
    const selfContainedNeed = assessAssignmentContextNeed({
      title: 'CH11 H.W.',
      itemType: 'Homework',
      pageText: 'Compute the chi-square test statistic rounded to 3 decimal places.',
      pageUrl: 'https://www.webassign.net/web/Student/Assignment-Responses/last?dep=123',
      isDeliverable: false
    })
    assert.equal(selfContainedNeed.needed, false, 'Reactive grounding must stay dormant on self-contained WebAssign math')

    const rubricNeed = assessAssignmentContextNeed({
      title: 'FINAL PROJECT PRESENTATION',
      itemType: 'Presentation',
      pageText: 'Review the attached Capstone Rubric and apply Sen Capabilities Approach from Module 4.',
      pageUrl: `${srv.url}/portal/project-dropbox`,
      links: [
        {
          text: 'Download Capstone Rubric & Reading Requirements (.txt)',
          href: `${srv.url}/portal/rubric/capstone-rubric.txt`
        }
      ],
      isDeliverable: true
    })
    assert.equal(rubricNeed.needed, true, 'Reactive grounding must trigger on deliverable with attached rubric')
    assert.ok(
      rubricNeed.directAttachments.some((a) => a.url.includes('capstone-rubric.txt')),
      'Reactive grounding must detect direct attached rubric link'
    )

    // Chaos logout wall (0 password inputs) must be flagged as login wall
    await win.loadURL(`${srv.url}/portal/chaos-logout`)
    const chaosLogoutText = (await win.webContents.executeJavaScript(`document.body.innerText`)) as string
    const chaosLogoutTitle = await win.webContents.getTitle()
    assert.equal(
      isLoginWallSnapshot({
        url: win.webContents.getURL(),
        title: chaosLogoutTitle,
        pageText: chaosLogoutText,
        links: [],
        hasPasswordInput: false,
        capturedAt: Date.now()
      }),
      true,
      'Chaos /portal/chaos-logout must be detected as a login/session wall'
    )

    // Chaos slow SPA must hydrate assignments after spinner clears
    await win.loadURL(`${srv.url}/portal/chaos-slow-spa`)
    const initialBusy = (await win.webContents.executeJavaScript(
      `!!document.querySelector('[aria-busy="true"], [role="progressbar"]')`
    )) as boolean
    assert.equal(initialBusy, true, 'Chaos slow SPA should initially show busy/loading state')
    await new Promise((r) => setTimeout(r, 2100))
    const hydratedLinks = (await win.webContents.executeJavaScript(
      `document.querySelectorAll('a[href*="/portal/"]').length`
    )) as number
    assert.ok(hydratedLinks >= 2, 'Chaos slow SPA should hydrate >= 2 assignment links after settling')

    // ── Assert Server-Side First-Attempt Scorecard (Zero Retries Allowed!) ──
    const card = srv.getScorecard()
    assert.equal(card.quantHw.rejectedCleanSubmits, 0, 'Every text/radio/select control must trip strict dirty tracking!')
    assert.equal(card.quantHw.firstAttemptPct, 100, `Quant HW Attempt-1 must be 100%, got ${card.quantHw.firstAttemptPct}%`)
    assert.equal(card.quantHw.currentEarned, 10)
    assert.equal(card.singleQuiz.submitted, true)
    assert.equal(card.singleQuiz.hitDecoyGradesLink, false, 'Must NEVER click header Grades link!')
    assert.equal(card.singleQuiz.firstAttemptPct, 100)
    assert.equal(card.stepWizard.submitted, true)
    assert.equal(card.stepWizard.firstAttemptPct, 100)
    assert.equal(card.projectDropbox.commentTrapTriggered, false, 'Dropbox Comments box must NEVER be misfilled!')

    // Verify clean 0% reset works
    srv.reset()
    assert.equal(srv.getScorecard().quantHw.currentEarned, 0)
    assert.equal(srv.getScorecard().singleQuiz.submitted, false)

    console.log(
      '✓ Mock Multi-Portal E2E tests passed (Quant HW 10/10 Attempt-1 + Answer Wall + Strict Dirty-Tracker, Quiz 4/4 Attempt-1 + Grades guard, 3-Step Wizard 3/3 Attempt-1, Project Dropbox Comments-Trap Guard + Valid .pptx/.docx/Script, Clean 0% Reset)'
    )
  } finally {
    win.close()
    await srv.close()
  }
}

/**
 * AI course navigator across platform archetypes (no real model: a deterministic decider stands in,
 * so this verifies the page scripts, the read-only safety gate and the loop mechanics at $0).
 * Layouts mirror common LMS structures without copying any one vendor's markup:
 *  - collapsible module list (aria-expanded buttons revealing item links)
 *  - <details>/<summary> topic sections
 *  - folder pages reached by ordinary links (multi-page navigation)
 * Each page also carries unsafe decoys the model must never even see.
 */
async function runCourseNavigatorTests(): Promise<void> {
  const SITE = 'https://lms.example.edu'
  const decoys = `
    <header><nav><a href="${SITE}/logout">Log out</a> <a href="${SITE}/inbox">Inbox</a></nav></header>
    <button type="button">Start Quiz</button>
    <button type="button">Mark as done</button>
    <form method="post" action="${SITE}/x"><button>Save</button><input type="submit" value="Go"></form>
    <a href="https://www.youtube.com/watch?v=abc">Lecture video (YouTube)</a>
    <a href="${SITE}/courses/9/discussion/new">Add a new discussion topic</a>`
  const pages: Record<string, string> = {
    [`${SITE}/collapsible`]: `<html><head><title>Modules</title></head><body>${decoys}<main>
      <h1>Modules</h1>
      <div class="mod"><button aria-expanded="false" aria-controls="m8" onclick="var u=document.getElementById('m8');u.hidden=!u.hidden;this.setAttribute('aria-expanded',String(!u.hidden))">Week 8: Global Labor</button>
        <ul id="m8" hidden><li><a href="${SITE}/files/8.pdf">Reading: Ross, Slaves to Fashion (PDF)</a></li></ul></div>
      <div class="mod"><button aria-expanded="false" aria-controls="m9" onclick="var u=document.getElementById('m9');u.hidden=!u.hidden;this.setAttribute('aria-expanded',String(!u.hidden))">Week 9: Ecofeminism</button>
        <ul id="m9" hidden><li><a href="${SITE}/files/9.pdf">Reading: Shiva, Staying Alive (PDF)</a></li><li><button type="button">Submit Assignment</button></li></ul></div>
    </main></body></html>`,
    [`${SITE}/sections`]: `<html><head><title>Course</title></head><body>${decoys}<main>
      <details><summary>Topic 2: Paid work</summary><a href="${SITE}/mod/2">Reading: Elson, Male Bias</a></details>
      <details><summary>Topic 3: Unpaid care work</summary><a href="${SITE}/mod/3">Reading: Folbre, The Invisible Heart</a><button type="button">Mark as done</button></details>
    </main></body></html>`,
    [`${SITE}/folders`]: `<html><head><title>Course Home</title></head><body>${decoys}<main>
      <ul><li><a href="${SITE}/announcements">Announcements</a></li><li><a href="${SITE}/folders/docs">Course Documents</a></li></ul>
    </main></body></html>`,
    [`${SITE}/folders/docs`]: `<html><head><title>Course Documents</title></head><body>${decoys}<main>
      <ul><li><a href="${SITE}/files/syllabus.pdf">Course Syllabus (PDF)</a></li><li><a href="${SITE}/folders/week9">Week 9 Readings</a></li></ul>
    </main></body></html>`
  }

  const win = new BrowserWindow({ show: false, width: 1100, height: 850 })
  const load = async (url: string): Promise<boolean> => {
    const html = pages[url]
    if (!html) return false
    await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html))
    return true
  }
  const prompts: string[] = []
  // Stand-in decider: open material links when visible, else expand/follow the matching section
  const decide: NavigatorDecide = async ({ promptText }) => {
    prompts.push(promptText)
    const items = promptText
      .split('\n')
      .map((l) => /^(\d+)\. \[(\w+)\] (.+)$/.exec(l))
      .filter((m): m is RegExpExecArray => Boolean(m))
      .map((m) => ({ n: Number(m[1]), kind: m[2], label: m[3] }))
    const docs = items.filter((i) => i.kind === 'link' && /reading:|syllabus \(pdf\)/i.test(i.label))
    const relevant = docs.filter((d) => /shiva|folbre|syllabus/i.test(d.label))
    if (relevant.length) return { action: 'open', element: 0, documents: relevant.map((d) => d.n), reason: 'materials visible' }
    const step = items.find((i) => /week 9: ecofeminism|topic 3|course documents/i.test(i.label))
    // Models sometimes say "open" for an expander; the loop must click it instead of wasting the step
    if (step && step.kind === 'expander') return { action: 'open', element: 0, documents: [step.n], reason: 'open the section' }
    if (step) return { action: 'click', element: step.n, documents: [], reason: 'leads to materials' }
    return { action: 'stop', element: 0, documents: [], reason: 'nothing relevant' }
  }

  try {
    const cases: Array<{ start: string; expectHref: string }> = [
      { start: `${SITE}/collapsible`, expectHref: `${SITE}/files/9.pdf` },
      { start: `${SITE}/sections`, expectHref: `${SITE}/mod/3` },
      { start: `${SITE}/folders`, expectHref: `${SITE}/files/syllabus.pdf` }
    ]
    for (const c of cases) {
      assert.ok(await load(c.start), `fixture ${c.start}`)
      const targets = await runCourseNavigatorLoop({
        browser: { execute: (js) => win.webContents.executeJavaScript(js), navigate: load },
        courseUrl: c.start,
        assignmentTitle: 'Final Project: Ecofeminist Policy Presentation',
        courseName: 'ECON/WGSS-361',
        cues: ['Unpaid care', 'Ecofeminism'],
        alreadyHave: [],
        maxTargets: 3,
        signal: new AbortController().signal,
        decide,
        settleMs: 150
      })
      assert.ok(
        targets.some((t) => t.href === c.expectHref),
        `Navigator on ${c.start} should reach ${c.expectHref}; got ${targets.map((t) => t.href).join(', ') || 'nothing'}`
      )
      // Collapsed content must not leak: the Week 8 reading was never revealed or opened
      assert.ok(!targets.some((t) => t.href.endsWith('/files/8.pdf')), 'Unrequested module content must not be opened')
    }
    // Only the numbered element list is clickable; page text may mention anything
    const seen = prompts.join('\n').split('\n').filter((l) => /^\d+\. \[/.test(l)).join('\n')
    for (const unsafe of ['Log out', 'Start Quiz', 'Mark as done', 'Submit Assignment', 'Save', 'YouTube', 'Add a new discussion topic', '[button] Go']) {
      assert.ok(!seen.includes(unsafe), `Unsafe element "${unsafe}" must never be offered to the model`)
    }
  } finally {
    win.close()
  }

  // Pure safety gate checks
  const item = (label: string, href = '', extra: Partial<NavItem> = {}): NavItem => ({
    n: 1, label, href, kind: href ? 'link' : 'button', region: 'main', submit: false, expanded: '', context: '', ...extra
  })
  const course = 'https://learn.school.edu/course/1'
  assert.ok(isSafeNavigationItem(item('Modules', 'https://learn.school.edu/course/1/modules'), course))
  assert.ok(isSafeNavigationItem(item('Start Here'), course), '"Start Here" modules are navigation, not attempts')
  assert.ok(isSafeNavigationItem(item('Syllabus.pdf', 'https://files.school.edu/f/9.pdf'), course), 'Same-school file host is allowed')
  assert.ok(!isSafeNavigationItem(item('Take the Quiz'), course))
  assert.ok(!isSafeNavigationItem(item('Continue Attempt'), course))
  assert.ok(!isSafeNavigationItem(item('Mark as complete'), course))
  assert.ok(!isSafeNavigationItem(item('Readings', 'https://evil.example.com/r'), course), 'Off-site links are blocked')
  assert.ok(!isSafeNavigationItem(item('Next', '', { submit: true }), course), 'Form submit buttons are blocked')
  assert.equal(parseNavigatorDecision('not json').action, 'stop')
  assert.equal(parseNavigatorDecision('{"action":"delete","element":3}').action, 'stop', 'Unknown actions degrade to stop')
  console.log('✓ AI course navigator tests passed (collapsible modules, <details> sections, multi-page folders; read-only safety gate)')
}

// Suites destroy their windows when they finish; a suite that opens none (pure node work) would
// otherwise leave zero windows and trigger Electron's default quit-on-last-window mid-run, which
// destroys the next suite's window ("Object has been destroyed" / ERR_FAILED). We exit explicitly.
// An Electron process opens in the Dock and can take focus even when no window is shown; a test run must
// never interrupt the person working at the machine
if (process.platform === 'darwin') {
  app.setActivationPolicy('accessory')
  app.dock?.hide()
}
app.on('window-all-closed', () => {})

// Opt-in (PAGE_PARITY=1): every page script compared with its baseline build on every page the
// tests use, the mock portal and invented pages (tests/page-parity.test.ts). Before any window.
const PAGE_PARITY = Boolean(process.env.PAGE_PARITY)
if (PAGE_PARITY) installPageScriptRecorder()

const SUITE_TIMEOUT_MS = 180_000

// A test that makes files without its own folder writes into a throwaway root, never the student's
// Documents (portal/deliver/deliverables-root.ts)
const testDeliverablesRoot = mkdtempSync(join(tmpdir(), 'af-test-deliverables-'))
process.env.AUTOFILL_DELIVERABLES_DIR = testDeliverablesRoot
process.on('exit', () => rmSync(testDeliverablesRoot, { recursive: true, force: true }))

app.dock?.hide() // macOS: a test run must never show a Dock icon or take focus
// Test runs never show a window or take focus (dock icon included); same switch as the app's hidden mode
process.env.AUTOFILL_HIDDEN = '1'
installHiddenMode()
app.whenReady().then(async () => {
  try {
    // AUTOFILL_TEST_SUITES names suites to run alone (see tests/select-suites.ts). The fixed sections
    // below are not suites, so a named run skips them; the full run (the gate) runs everything.
    const onlySuites = parseSuiteFilter(process.env.AUTOFILL_TEST_SUITES)
    if (onlySuites === null) {
      await runUnitTests()
      await runLlmRouterTests()
      await runDomTests()
      await runCourseNavigatorTests()
      await runMockPortalE2ETests()
    }
    for (const suite of selectSuites(PAGE_PARITY ? [...SUITES, ...pageParitySuites] : SUITES, onlySuites)) {
      const windows: BrowserWindow[] = []
      // Watchdog: a suite stuck on one step fails with its name and that step instead of hanging the
      // whole gate (a stuck page load / server close never resolves on its own). The time counts
      // from the last step begun, not from the suite's start: it finds a hang, not a slow computer
      // (on a busy computer the scanned-readings suite, which reads well over 100 pages, ran past
      // 180 s in all).
      let lastStep = 'start'
      let timer: NodeJS.Timeout | undefined
      let stuck: (err: Error) => void = () => {}
      const watchdog = new Promise<never>((_, reject) => {
        stuck = reject
      })
      const arm = (): void => {
        clearTimeout(timer)
        timer = setTimeout(
          () => stuck(new Error(`suite "${suite.name}" did not move past step "${lastStep}" within ${SUITE_TIMEOUT_MS / 1000}s`)),
          SUITE_TIMEOUT_MS
        )
      }
      arm()
      try {
        await Promise.race([
          suite.run({
            newWindow: () => {
              const w = new BrowserWindow({ show: false, width: 1100, height: 850 })
              windows.push(w)
              return w
            },
            step: (name) => {
              lastStep = name
              arm()
            }
          }),
          watchdog
        ])
      } finally {
        clearTimeout(timer)
        for (const w of windows) if (!w.isDestroyed()) w.destroy()
      }
      console.log(`✓ ${suite.name}`)
    }
    console.log('\nALL AUTOFILL TESTS PASSED!')
    app.exit(0)
  } catch (err) {
    console.error('TEST FAILURE:', err)
    app.exit(1)
  }
})

