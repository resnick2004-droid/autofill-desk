/**
 * Flaws the blind graders found in the app's real-AI output (docs/quality/benchmark.md Part 2; the
 * captain's ask to fix them by shared root cause). Citations are the writer's real answer for the
 * ECON 361 final-project deck. No model call, no network.
 */
import assert from 'node:assert/strict'
import { buildSpeakerScriptMarkdown, type DeliverableBlueprint } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { normalizeSectionSpec, normalizeSlideSpec } from '../../electron/services/autofill/portal/deliver/deliverable-normalize'
import { SUBSTANCE_RULES_SHARED } from '../../electron/services/autofill/portal/deliver/deliverable-prompts'
import { cleanAndDedupeCitations } from '../../electron/services/autofill/portal/deliver/deliverable-references'
import { decodeHtmlEntities } from '../../electron/services/autofill/portal/deliver/text-entities'
import type { TestSuite } from './suites'

export const suite: TestSuite = {
  name: 'Benchmark flaws (entities in slide text, duplicate references, script order, invented life events)',
  run: async (ctx) => {
    ctx.step?.('entities the writer typed as text become the characters, so the file never shows "&amp;apos;"')
    assert.equal(decodeHtmlEntities('Mies&apos;s critique of &quot;catching-up&quot; &amp; growth'), `Mies's critique of "catching-up" & growth`)
    assert.equal(decodeHtmlEntities('Women&#39;s work &#x2014; unpaid'), 'Women\'s work — unpaid')
    assert.equal(decodeHtmlEntities('a double-escaped &amp;apos; too'), "a double-escaped ' too")
    assert.equal(decodeHtmlEntities('R&D spend & 5 < 6; AT&T'), 'R&D spend & 5 < 6; AT&T', 'text with no entity is untouched')
    const slide = normalizeSlideSpec({ heading: 'Care work&apos;s value', bullets: ['Stiglitz&apos;s &quot;ethics&quot; view'], speakerNotes: 'Provisioning isn&#39;t optional.', tableRows: [['a&amp;b', 'c'], ['d', 'e']] })
    assert.equal(slide?.heading, "Care work's value")
    assert.deepEqual(slide?.bullets, ['Stiglitz\'s "ethics" view'])
    assert.equal(slide?.speakerNotes, "Provisioning isn't optional.")
    assert.deepEqual(slide?.tableRows?.[0], ['a&b', 'c'])
    assert.equal(normalizeSectionSpec({ heading: 'Women&apos;s labor', paragraphs: ['It&apos;s unpaid.'] })?.paragraphs[0], "It's unpaid.")

    ctx.step?.('one work cited in two styles ("Author. 2013. Title." and "Author, I. (2015). Title.") is listed once')
    const refs = cleanAndDedupeCitations([
      [
        'DeMartino, George. 2013. Econogenic Harm and the Case for Economy Harm Profile Analysis. Cambridge Symposium Paper.',
        'Mies, Maria. 1993. The Myth of Catching-up Development. Ecofeminism, Zed Books.',
        'Adler-Milstein, Sarah, and Kline, Dara. 2016. Sewing Hope: How One Factory Challenges Sweatshops.',
        'Stiglitz, Joseph. 2013. Ethics, Economic Advice, and Economic Policy. Oxford University Press.'
      ],
      [
        'Adler-Milstein, H., & Kline, J. (2016). Sewing Hope: How One Factory Challenges Sweatshops.',
        "DeMartino, G. F. (2015). Econogenic Harm and the Case for 'Economy Harm Profile' Analysis. Cambridge Symposium Paper.",
        'Mies, M. (1993). Ecofeminism. Zed Books.',
        'Stiglitz, J. E. (2013). Ethics, Economic Advice, and Economic Policy. Oxford University Press Handbook on Professional Economic Ethics.'
      ]
    ])
    assert.deepEqual(
      refs.map((r) => r.split(/[.,]/)[0]),
      ['DeMartino', 'Mies', 'Adler-Milstein', 'Stiglitz'],
      'DeMartino, Adler-Milstein and Stiglitz appear once each'
    )
    const distinct = cleanAndDedupeCitations([['Nussbaum, Martha. 2000. Women and Human Development. Cambridge University Press.', 'Nussbaum, Martha. 2011. Creating Capabilities. Harvard University Press.']])
    assert.equal(distinct.length, 2, 'two different works by one author stay two')

    ctx.step?.('the speaker script opens with the spoken words; the manual steps come last')
    const bp = {
      title: 'Final Project',
      subtitle: 'ECON 361',
      kind: 'presentation',
      slides: [{ heading: 'Opening', bullets: ['x'], speakerNotes: 'Good morning, everyone, and welcome to the final project presentation.' }],
      sections: [],
      citations: ['Mies, M. (1993). Ecofeminism. Zed Books.'],
      humanStepsRemaining: ['Review the prepared files and upload them yourself.']
    } as unknown as DeliverableBlueprint
    const script = buildSpeakerScriptMarkdown(bp)
    const opening = script.indexOf('Good morning')
    const steps = script.indexOf('## Remaining Manual Steps Before Submission')
    assert.ok(opening > 0 && steps > opening, 'the steps follow the spoken text')
    assert.ok(script.indexOf('## References') < steps, 'and the references')
    assert.ok(!buildSpeakerScriptMarkdown({ ...bp, humanStepsRemaining: [] } as DeliverableBlueprint).includes('Remaining Manual Steps'), 'no empty steps block')

    ctx.step?.('the writer is told not to invent events from the student\'s own life')
    assert.match(SUBSTANCE_RULES_SHARED, /NEVER invent events, jobs, family, places or conversations from the student's own life/)
  }
}
