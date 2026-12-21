/**
 * The everyday word "flip" never makes a page a recording task. Bug fixed 2026-12-21: on a saved
 * Brightspace discussion topic, a classmate's post used the verb, and one-click fill on the open
 * page (no item named) read the topic as a video recording assignment for the Flip video tool and
 * would have written a Teleprompter script instead of a discussion post. The tool is still found by
 * its old name and its address.
 *
 * The discussion topic is built the way the saved one is: the topic's instructions in an HTML block,
 * a "Start a New Thread" button, and classmates' threads as a list of posts.
 */
import { strict as assert } from 'node:assert'
import { detectDeliverablePage } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import { brightspacePage, snapshotOf } from './brightspace-page'
import type { TestSuite } from './suites'

const post = (subject: string, author: string, posted: string, text: string): string =>
  `<li class="d2l-datalist-item"><div class="d2l-datalist-item-content"><div class="d2l-le-disc-post">` +
  `<h2>${subject}</h2><div>${author}</div><div>Posted ${posted}</div>` +
  `<d2l-more-less><div class="d2l-htmlblock-untrusted"><p>${text}</p></div></d2l-more-less></div></div></li>`

const DISCUSSION_TOPIC = brightspacePage(
  'Week 6: Who Stands Apart? (Discussion) - ECON-101-001: Principles of Economics [FA26]',
  `<h1>Week 6: Who Stands Apart?</h1><div>Due on Oct 3, 2026 11:59 PM</div>` +
    `<d2l-html-block><template shadowrootmode="open"><div><p>Flip through Chapter 6 on product differentiation, then name one local tourism business that sets itself apart from its rivals and explain how. Reply to two classmates by Sunday.</p></div></template></d2l-html-block>` +
    `<div><button type="button">Start a New Thread</button></div>` +
    `<ul class="d2l-datalist">` +
    post('Kayak tours', 'Jordan Lee', 'Sep 30, 2026 4:12 PM', 'The north shore kayak rental only offers wide sit-on-top boats that are hard to flip, so first-timers book it over the cheaper shop next door.') +
    post('Food trucks', 'Sam Ortiz', 'Oct 1, 2026 9:40 AM', 'One truck near the harbor sells only plate lunches made with local fish, which no other truck on that street offers.') +
    `</ul>`,
  { text: 'Discussions List', href: '/d2l/le/7001/discussions/List' }
)

/** Pages that ask for a video on the Flip tool, by its old name and by its address. */
const FLIPGRID_ASKED = brightspacePage(
  'Module 4 - ECON-101-001: Principles of Economics [FA26]',
  `<h1>Module 4</h1><p>Post a two-minute answer to this week's question in our Flipgrid topic by Sunday.</p>`
)
const FLIP_ADDRESS_GIVEN = brightspacePage(
  'Module 5 - ECON-101-001: Principles of Economics [FA26]',
  `<h1>Module 5</h1><p>Join our class group at flip.com/econ101 and post your answer to this week's question there by Sunday.</p>`
)

export const suite: TestSuite = {
  name: 'Recording tool words (the everyday word flip is not the Flip video tool)',
  run: async (ctx) => {
    const win = ctx.newWindow()

    const topic = await snapshotOf(win, DISCUSSION_TOPIC)
    assert.ok(topic.contentText?.includes('hard to flip'), "the classmate's post is read as the page's own text")
    assert.ok(topic.contentText?.includes('Flip through Chapter 6'), "the topic's instructions are read as the page's own text")
    const topicIntent = detectDeliverablePage(topic)
    assert.equal(topicIntent.isDeliverablePage, false, `a discussion topic is not a recording task because its text says flip (${topicIntent.reason})`)
    assert.equal(topicIntent.requiresRecording, false)

    for (const [url, named] of [
      [FLIPGRID_ASKED, 'its old name'],
      [FLIP_ADDRESS_GIVEN, 'its address']
    ] as const) {
      const asked = detectDeliverablePage(await snapshotOf(win, url))
      assert.equal(asked.isDeliverablePage, true, `a page naming the Flip tool by ${named} is still a recording task (${asked.reason})`)
      assert.equal(asked.kind, 'video-script')
    }
  }
}
