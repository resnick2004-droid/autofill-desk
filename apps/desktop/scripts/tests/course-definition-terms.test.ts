/**
 * A definition the rule distiller makes names a term, and a numbered line it reads as a heading names a
 * section. On a real course's readings (2026-12-20) about three quarters of its definitions were a sentence's
 * first words or a scrap of text ("His wife agrees", "These countries have several things in common", a
 * reference list's titles, a quotation, a discussion question), and footnotes, page numbers, a book's running
 * header and words misread from a page's picture were headings ("1 WOITICH", "18 CORK Piovey Fhest TE Lo 3 :",
 * "64 Handbook of economics and ethics"). They filled Study's concept list and practice and were looked up
 * as thin concepts. The text below is made up in the shape of each case. Local only: no window, no network,
 * no model.
 */
import assert from 'node:assert/strict'
import { distillSourceDeterministic } from '../../electron/services/autofill/portal/course-model/concept-distill'
import type { TestSuite } from './suites'

const READING = [
  '--- Page 1 ---',
  // A sentence's first words with a colon at the start of a line
  "His wife agrees: the money is better spent on the children's school fees than on a new roof.",
  'Most families in the survey sent money home every month, and the amounts rose after each failed harvest.',
  // A line of prose after a sentence of prose, its words never used again
  'The northern province deserves a closer look: although its farms are poor, almost every child there finishes primary school.',
  // In the middle of a line
  'Clinics closed in three districts. The Ministry replied: the money for nurses had been spent on roads instead.',
  'Voices from the villages',
  'One villager put the choice simply: “We send the oldest son to the city so the others can stay in school.”',
  'Two maps of the region',
  // Cut at a bracket the term's letters do not close
  'Compare the two maps (above: the districts in the north are shaded darker than those in the south.',
  'Fieldwork ran for two years in four districts.',
  'The lower-left corner is the place where neither the market nor the state reaches the household.',
  'Wages in the towns rose faster than prices for most of the period.',
  'The demographic dividend is the rise in income per person that follows when the share of working-age adults grows.',
  'Its size depends on whether there are jobs for the young adults.',
  'Social capital refers to the trust and the ties that let neighbours lend to one another without a contract.',
  // "means" is a noun here
  'New roads provide the means for traders to reach the city markets each week.',
  'Credit from a bank was out of reach for nearly all of them.',
  'This is the reason most families keep a small plot of land in the village.',
  'Land is also where the old are cared for.',
  'One reason for this is the cost of school fees for a fourth or fifth child.',
  'Girls left school first when fees rose.',
  'An example is the loss of grazing land when a dam floods the valley.',
  'Herders then move to the towns.',
  'The demographic dividend lasts only while that share keeps growing.',
  // A reference list: an entry's authors and year, then the work's title; a citation's year in brackets
  'Doe, Jane, and Richard Roe (1994).',
  'Fertility Decline in Rural Asia: what village surveys tell us about family size and spacing.',
  'Population Review 12: 33–51.',
  'Moreno L (2004) Household bargaining: how couples divide the money that each of them earns.',
  '--- Page 2 ---',
  'Trade agreements',
  'Most favored nation status: each member gives every other member the lowest tariff it gives anyone.',
  'Local content rules: a share of each product must be made inside the trading bloc.',
  'Discussion: what would change for a family if the nearest clinic were twice as far away?',
  '--- Page 3 ---',
  'Office hours: write to the teaching assistant at ta.office@example.edu before Friday noon.',
  '--- Page 4 ---',
  // A page whose letters were read spaced apart
  'N o t e s : t h e f i e l d w o r k s e a s o n r a n f r o m m a y t o j u l y',
  '--- Page 5 ---',
  // A contents line names its section with the section's number
  'Contents',
  '2 Remittances',
  // A word misread from a page's picture, used nowhere else
  '1 WOITICH',
  'The figures below come from the household survey and cover the years before the drought.',
  // A line leading into what follows
  '18 Field notes from the clinic visit:',
  'Nurses recorded the age of every mother and the number of children she had.',
  // A footnote cut where its line wrapped
  '3 For survey purposes, the figures for the capital leave out the islands and',
  'Port Elena, which are shown separately in the appendix to this chapter.',
  // A page number before a book's running title
  '160 Handbook of development and welfare',
  'Chapter twelve turns from households to the state and asks what governments owe families.',
  '2 Remittances',
  'Money sent home by workers abroad now exceeds foreign aid in many poor countries.',
  'Remittances rise when harvests fail and fall when they recover.',
  // A book's running header beside each page's number
  '--- Page 6 ---',
  '24 Women and work',
  'Most of the women in the survey worked on the family farm without a wage.',
  '--- Page 7 ---',
  '26 Women and work',
  'Those who earned a wage kept less than half of it for themselves.'
].join('\n')

export const suite: TestSuite = {
  name: "definition terms (a definition names a term, not a sentence's first words or a scrap)",
  async run() {
    const drafts = distillSourceDeterministic({ sourceId: 'file:reading', title: 'Households and the State', text: READING })
    const titles = (kind: string): string[] => drafts.filter((d) => d.kind === kind).map((d) => d.title).sort()
    assert.deepEqual(
      titles('definition'),
      ['Local content rules', 'Most favored nation status', 'Social capital', 'The demographic dividend'],
      'definitions are the terms: a slide list’s labels, a term the reading names again, one it says it defines'
    )
    assert.deepEqual(titles('concept'), ['Remittances'], 'a numbered heading names a section the source talks about')
  }
}
