/**
 * Entry: a course's table of contents read as its outline (reads only). Compiled to
 * `PAGE_COURSE_OUTLINE` and run as `<module>.run()` by `buildCourseOutlineScript()`
 * (portal/course/outline-source.ts).
 */
import { courseOutline } from '../course/outline'

export function run(): string {
  return courseOutline()
}
