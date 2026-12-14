/**
 * Entry: open one entry of a course's table of contents — only an entry `course-outline` lists, and
 * only while its text still stands at that place. Compiled to `PAGE_COURSE_OUTLINE_OPEN` and run as
 * `<module>.run({ group, index, text })` by `buildCourseOutlineOpenScript()`
 * (portal/course/outline-source.ts).
 */
import { courseOutlineOpen, type CourseOutlineOpenArgs } from '../course/outline'

export function run(args: CourseOutlineOpenArgs): string {
  return courseOutlineOpen(args)
}
