/**
 * Course pages built the way saved Brightspace pages are: the course menu is a `role="menu"` of web
 * components inside a navigation landmark in the page's own header, each item's words inside its
 * shadow root, and the menu links a "Video Assignment" tool; the page's own content sits in
 * `role="main"` under a breadcrumb. The wording is written for the tests (the saved pages are
 * private coursework). Not a suite: imported by suites.
 */
import type { BrowserWindow } from 'electron'
import { buildExtractorScript } from '../../electron/services/autofill/browser/dom-extractor'
import type { DomPageSnapshot } from '../../electron/services/autofill/browser/types'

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

/** A course page as a `data:` URL: the course menu, then `main` under a breadcrumb back to `crumb`. */
export const brightspacePage = (title: string, main: string, crumb = { text: 'Quiz List', href: '/d2l/lms/quizzing/user/quizzes_list.d2l?ou=7001' }): string =>
  'data:text/html;charset=utf-8,' +
  encodeURIComponent(
    `<!DOCTYPE html><html><head><title>${title}</title></head><body>${COURSE_MENU}` +
      `<div role="main"><div class="d2l-page-header"><d2l-breadcrumbs><template shadowrootmode="open"><nav aria-label="Breadcrumb"><div role="list"><slot></slot></div></nav></template>` +
      `<d2l-breadcrumb text="${crumb.text}" href="${crumb.href}" role="listitem"></d2l-breadcrumb></d2l-breadcrumbs></div>` +
      `${main}</div></body></html>`
  )

export async function snapshotOf(win: BrowserWindow, url: string): Promise<DomPageSnapshot> {
  await win.loadURL(url)
  return JSON.parse(await win.webContents.executeJavaScript(buildExtractorScript())) as DomPageSnapshot
}
