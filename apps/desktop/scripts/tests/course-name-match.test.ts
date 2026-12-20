/**
 * A saved course keeps at most ROUTE_NAME_MAX letters of its name, so a class with a long name must
 * still be found from the checklist's full name. Fault: the 12 practice-course reading-question
 * cases ("SOC 201 Introduction to Sociology: Reading Seminar") never reached the course-first
 * lookup, because the saved name ended "Reading Semin".
 */
import assert from 'node:assert/strict'
import { courseNamesMatch, ROUTE_NAME_MAX } from '../../electron/services/autofill/portal/course-model/route-store'
import type { TestSuite } from './suites'

export const suite: TestSuite = {
  name: 'course names match through the saved name cut',
  run: async (ctx) => {
    const step = ctx.step ?? (() => {})
    step('a long name cut by the route store still matches the full name')
    const full = 'SOC 201 Introduction to Sociology: Reading Seminar'
    const saved = full.slice(0, ROUTE_NAME_MAX)
    assert.equal(saved, 'SOC 201 Introduction to Sociology: Reading Semin')
    assert.equal(courseNamesMatch(saved, full), true)
    assert.equal(courseNamesMatch(full, saved), true)

    step('different classes with a shared start do not match')
    assert.equal(courseNamesMatch(saved, 'SOC 201 Introduction to Sociology: Writing Seminar'), false)
    assert.equal(courseNamesMatch('ECON 101', 'ECON 1011 Micro'), false)
    assert.equal(courseNamesMatch('HIST 210', 'HIST 210 World History'), true)
  }
}
