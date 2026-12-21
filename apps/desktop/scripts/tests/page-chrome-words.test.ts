/**
 * A course menu's tool names never name the task. Bug fixed 2026-12-21: on saved Brightspace course
 * pages, a quiz's summary page and the course's list pages were read as video recording assignments
 * (a Teleprompter script would have been written instead of the quiz) because the course menu on
 * every page links a "Video Assignment" tool.
 *
 * The pages are built the way those saved pages are: the course menu is a `role="menu"` of web
 * components inside a navigation landmark in the page's own header, each item's words inside its
 * shadow root; the page's own content sits in `role="main"`. The wording is written for the test
 * (the saved pages are private coursework).
 */
import { strict as assert } from 'node:assert'
import type { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'
import { detectDeliverablePage } from '../../electron/services/autofill/portal/deliver/deliverable-engine'
import type { TestSuite } from './suites'

const menuItem = (label: string, href: string): string =>
  `<d2l-menu-item-link text="${label}" href="${href}" role="menuitem" aria-label="${label}">` +
  `<template shadowrootmode="open"><a aria-label="${label}" href="${href}"><div>${label}</div><div><slot name="supporting"></slot></div></a></template>` +
  `</d2l-menu-item-link>`

const COURSE_MENU =
  `<header><nav aria-label="Main"><d2l-labs-navigation><template shadowrootmode="open"><slot></slot></template>` +
  `<div><a href="/d2l/home/7001">ECON-101-001: Principles of Economics [FA26]</a><span>Course site closes Jan 8, 2027</span></div>` +
  `<d2l-labs-navigation-main-footer><d2l-dropdown><d2l-menu label="More" aria-label="More" role="menu">` +
  menuItem('Content', '/d2l/le/content/7001/Home') +
  menuItem('Assignments', '/d2l/lms/dropbox/user/folders_list.d2l?ou=7001') +
  menuItem('Quizzes', '/d2l/lms/quizzing/user/quizzes_list.d2l?ou=7001') +
  menuItem('Discussions', '/d2l/le/7001/discussions/List') +
  menuItem('Grades', '/d2l/lms/grades/index.d2l?ou=7001') +
  menuItem('Classlist', '/d2l/lms/classlist/classlist.d2l?ou=7001') +
  menuItem('Video Assignment', '/d2l/ext/rp/7001/lti/framedlaunch/0c5e') +
  `</d2l-menu></d2l-dropdown></d2l-labs-navigation-main-footer></d2l-labs-navigation></nav></header>`

const page = (title: string, main: string): string =>
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!DOCTYPE html><html><head><title>${title}</title></head><body>${COURSE_MENU}` +
      `<div role="main"><div class="d2l-page-header"><d2l-breadcrumbs><template shadowrootmode="open"><nav aria-label="Breadcrumb"><div role="list"><slot></slot></div></nav></template>` +
      `<d2l-breadcrumb text="Quiz List" href="/d2l/lms/quizzing/user/quizzes_list.d2l?ou=7001" role="listitem"></d2l-breadcrumb></d2l-breadcrumbs></div>` +
      `${main}</div></body></html>`
  )

const QUIZ_SUMMARY = page(
  'Summary - Week 15: Quiz - ECON-101-001: Principles of Economics [FA26]',
  `<h1>Summary - Week 15: Quiz</h1>` +
    `<table><tr><th>Due Date</th><td>Dec 13, 2026 11:59 PM</td></tr><tr><th>Attempts</th><td>Allowed - 1, Completed - 0</td></tr></table>` +
    `<h2>Description</h2><d2l-html-block><template shadowrootmode="open"><div><p>Your last weekly quiz. You get one attempt, so watch the lecture video before starting.</p></div></template></d2l-html-block>` +
    `<button type="button">Start Quiz!</button>`
)

const QUIZ_LIST = page(
  'Quiz List - ECON-101-001: Principles of Economics [FA26]',
  `<h1>Quiz List</h1><table><tr><th>Current Quizzes</th><th>Evaluation Status</th><th>Attempts</th></tr>` +
    ['Week 13: Quiz', 'Week 14: Quiz', 'Week 15: Quiz']
      .map((q, i) => `<tr><td><a href="/d2l/lms/quizzing/user/quiz_summary.d2l?qi=${910 + i}">${q}</a><div>Due on Dec ${i + 1}, 2026 11:59 PM</div></td><td></td><td>0 / 1</td></tr>`)
      .join('') +
    `</table>`
)

/** The same menu above a page whose own words ask for a recording. */
const RECORDING_ASKED = page(
  'Module 3 - ECON-101-001: Principles of Economics [FA26]',
  `<h1>Module 3</h1><p>Record a video of two to three minutes on this week's question and post the link by Sunday.</p>`
)

async function snapshotOf(win: BrowserWindow, url: string): Promise<DomPageSnapshot> {
  await win.loadURL(url)
  return JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
}

export const suite: TestSuite = {
  name: "Page chrome words (a course menu's tools never name the task)",
  run: async (ctx) => {
    const win = ctx.newWindow()

    const quiz = await snapshotOf(win, QUIZ_SUMMARY)
    assert.ok(quiz.documentText.includes('Video Assignment'), 'the course menu is on the page as read')
    assert.ok(!quiz.contentText?.includes('Video Assignment'), "the page's own text leaves the menu out")
    assert.ok(quiz.contentText?.includes('watch the lecture video before starting'), "the page's own text keeps the quiz's description")
    const quizIntent = detectDeliverablePage(quiz, { titleHint: 'Week 15: Quiz', itemTypeHint: 'Quiz' })
    assert.equal(quizIntent.isDeliverablePage, false, `a quiz is not a recording task because the menu links a video tool (${quizIntent.reason})`)
    assert.equal(quizIntent.requiresRecording, false)

    const list = await snapshotOf(win, QUIZ_LIST)
    const listIntent = detectDeliverablePage(list, { titleHint: 'Quizzes list', itemTypeHint: 'Page' })
    assert.equal(listIntent.isDeliverablePage, false, `a list page is not a recording task because the menu links a video tool (${listIntent.reason})`)
    assert.equal(detectDeliverablePage(list).isDeliverablePage, false, 'nor with no item named (a page filled where it stands)')

    const asked = await snapshotOf(win, RECORDING_ASKED)
    const askedIntent = detectDeliverablePage(asked, { titleHint: 'Module 3', itemTypeHint: 'Page' })
    assert.equal(askedIntent.isDeliverablePage, true, "a recording the page's own words ask for is still found")
    assert.equal(askedIntent.kind, 'video-script')
  }
}
