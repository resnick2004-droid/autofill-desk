/**
 * Unit tests for the 3 live-run harness fixes:
 *  1. PPTX builder zero dropped items (`photo-split` rightColumn, `diagram` steps + all bullets,
 *     post-rich `auditDeliverableFiles`, formatted currency/unit table -> native PowerPoint chart,
 *     statement split without callout, auto-split two-column without rightColumn)
 *  2. External tab matching rejects stale OAuth/SSO callback & error URLs (`isStaleAuthCallbackUrl`)
 */
import assert from 'assert'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import {
  maybeAttachPdfDeliverable,
  readDeliverableIntegrityReport,
  writeDeliverableFiles,
  type DeliverableBlueprint
} from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { chartSpecFromTableRows } from '../../electron/services/autofill/portal/deliver/visual-renderer'
import { isStaleAuthCallbackUrl, matchOpenTab } from '../../electron/services/autofill/browser/tab-match'
import type { BrowserTabTarget } from '../../electron/services/autofill/browser/types'

async function main(): Promise<void> {
  const tempDir = mkdtempSync(join(tmpdir(), 'autofill-pptx-tab-fix-'))
  try {
    // -----------------------------------------------------------------------
    // 1. Formatted currency/unit table parsing into native chart spec
    // -----------------------------------------------------------------------
    const wageTable = [
      ['Year', 'Before', 'After'],
      ['2022', '$14.00/hr', '$16.00/hr'],
      ['2023', '$14.50/hr', '$16.75/hr'],
      ['2024', '$15.00/hr', '$17.50/hr']
    ]
    const spec = chartSpecFromTableRows(wageTable, 'Hourly Wages')
    assert.ok(spec, 'formatted $/hr table should parse into chart spec')
    assert.strictEqual(spec!.type, 'line', 'year categories should pick line chart')
    assert.deepStrictEqual(spec!.series[0].data, [14, 14.5, 15])
    assert.deepStrictEqual(spec!.series[1].data, [16, 16.75, 17.5])

    // Wildly incompatible scales (14 vs 32,000) must stay a crisp table rather than a broken chart
    const mixedScaleTable = [
      ['Indicator', 'Value'],
      ['Min Wage', '$16.00/hr'],
      ['Workers Affected', '32,000']
    ]
    assert.strictEqual(
      chartSpecFromTableRows(mixedScaleTable),
      null,
      'wildly incompatible scales should stay as a table rather than distorting the chart'
    )

    // -----------------------------------------------------------------------
    // 2. End-to-end PPTX build + post-rich integrity audit = 0 dropped items
    // -----------------------------------------------------------------------
    const bp: DeliverableBlueprint = {
      title: 'Kaneohe Eco-Tourism Strategy',
      subtitle: 'ECON-320',
      kind: 'presentation',
      slides: [
        {
          heading: 'Guiding sustainable cultural encounters in Kaneohe Bay',
          layout: 'statement',
          bullets: [
            'Ho-okipa Cultural Eco-Tours delivers small-group interpretive hikes.',
            'Operations protect fragile windward reef and valley ecosystems.',
            'Local cultural practitioners co-lead every tour.'
          ],
          speakerNotes: 'Speaker notes for slide 1 covering mission and geography.'
        },
        {
          heading: 'Targeting conscious travelers seeking authentic immersion',
          layout: 'two-column',
          bullets: [
            'Interpretive valley hikes and hands-on lo-i kalo farming.',
            'Operating along windward Oahu near community landmarks.',
            'Attracting travelers who value stewardship over resort lounging.'
          ],
          speakerNotes: 'Speaker notes for slide 2.'
        },
        {
          heading: 'Monopolistic competition shapes our niche tours',
          layout: 'diagram',
          bullets: [
            'Differentiated cultural tours create pricing discretion.',
            'Steeper demand curve retains loyal visitors.',
            'Small groups avoid mass-market price wars.'
          ],
          steps: [
            { stepTitle: 'Product Differentiation', detail: 'Native practitioners and small groups stand apart.' },
            { stepTitle: 'Inelastic Demand', detail: 'Steeper demand curve retains loyal clients.' },
            { stepTitle: 'Pricing Discretion', detail: 'Rates reflect quality without undercutting.' }
          ],
          speakerNotes: 'Speaker notes for slide 3.'
        },
        {
          heading: 'Volcanic landscapes and living Hawaiian traditions',
          layout: 'photo-split',
          bullets: [
            'Steep mountain ridges define windward geography.',
            'Isolation creates fragile endemic ecosystems.'
          ],
          rightHeading: 'Environmental Realities',
          rightColumn: [
            'Volcanic isolation drives global visitor demand.',
            'Ecosystem fragility requires strict carrying limits.'
          ],
          speakerNotes: 'Speaker notes for slide 4.'
        },
        {
          heading: 'Rising local wages reshape tour payrolls',
          layout: 'chart-split',
          bullets: [
            'Hourly minimum wage stepped up from $14 to $17.50.',
            'Experienced guides expect proportional wage growth.'
          ],
          tableRows: wageTable,
          speakerNotes: 'Speaker notes for slide 5.'
        }
      ],
      citations: ['Bonham et al. (2006). Journal of Travel Research.'],
      sections: [],
      humanStepsRemaining: ['Practice timing before presenting.']
    }

    const folder = join(tempDir, 'deck-check')
    const syncSummary = writeDeliverableFiles(bp, 'ECON-320', undefined, { exactFolderPath: folder })
    const richSummary = await maybeAttachPdfDeliverable(bp, syncSummary, {
      course: 'ECON-320',
      allowNetworkMedia: false
    })
    const report = readDeliverableIntegrityReport(folder)
    assert.ok(report, 'post-rich integrity report must be written')
    const dropped = report!.findings.filter((f) => f.bucket === 'D' && f.problem === 'dropped')
    assert.strictEqual(
      dropped.length,
      0,
      `Expected 0 dropped items after buildRichPptxBuffer, got ${dropped.length}: ${JSON.stringify(dropped)}`
    )
    const pptxFile = richSummary.files.find((f) => f.kind === 'pptx')
    assert.ok(pptxFile)
    const pptxBytes = readFileSync(pptxFile!.path)
    // Keynote-safe vector chart renders directly in slide XML with formatted ticks & bar data + crisp PNG icons
    assert.ok(pptxBytes.includes('ppt/media/image-'), 'deck should embed crisp offline vector PNG icons')

    // -----------------------------------------------------------------------
    // 3. Dead OAuth callback tabs must NEVER hijack external tool launches
    // -----------------------------------------------------------------------
    assert.strictEqual(
      isStaleAuthCallbackUrl('https://www.webassign.net/oauth2/callback?code=abc123&state=xyz789'),
      true,
      'OAuth2 callback URL must be treated as stale'
    )
    assert.strictEqual(
      isStaleAuthCallbackUrl('https://sso.cengage.com/auth/callback?token=123'),
      true,
      'auth callback URL must be treated as stale'
    )
    assert.strictEqual(isStaleAuthCallbackUrl('chrome-error://chromewebdata/'), true)
    assert.strictEqual(isStaleAuthCallbackUrl('about:blank'), true)
    assert.strictEqual(
      isStaleAuthCallbackUrl('https://www.webassign.net/web/Student/Assignment-Responses/last?dep=12345'),
      false,
      'real active WebAssign assignment URL must remain valid'
    )

    const baseTab: Omit<BrowserTabTarget, 'url' | 'title'> = {
      appName: 'AppBrowser',
      engine: 'chromium',
      windowId: '1',
      tabId: '1'
    }
    const tabs: BrowserTabTarget[] = [
      {
        ...baseTab,
        tabId: 'dead-oauth',
        url: 'https://www.webassign.net/oauth2/callback?code=3zcrWrZQe16&state=aHR0cHM6Ly93d3cu',
        title: ''
      }
    ]
    assert.strictEqual(
      matchOpenTab(tabs, { workUrl: 'https://www.webassign.net/web/course/123', workLabel: 'WebAssign Cengage' }),
      null,
      'matchOpenTab must ignore dead OAuth callback tab so fresh LTI launch runs'
    )

    tabs.push({
      ...baseTab,
      tabId: 'live-webassign',
      url: 'https://www.webassign.net/web/Student/Home',
      title: 'WebAssign - ECON 321'
    })
    const matched = matchOpenTab(tabs, {
      workUrl: 'https://www.webassign.net/web/course/123',
      workLabel: 'WebAssign Cengage'
    })
    assert.strictEqual(matched?.tabId, 'live-webassign', 'matchOpenTab should pick the live WebAssign tab over the dead callback tab')

    console.log('PASS: pptx-and-tab-fixes.test.ts (0 dropped PPTX items + native chart + stale OAuth tab guard)')
  } finally {
    rmSync(tempDir, { recursive: true, force: true })
  }
}

void main()
