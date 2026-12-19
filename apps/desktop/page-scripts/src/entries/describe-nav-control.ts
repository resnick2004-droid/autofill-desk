/**
 * Entry: describe the control about to be clicked. Compiled to `PAGE_DESCRIBE_NAV_CONTROL` and run as `<module>.run(<JSON args>)` by
 * `buildDescribeNavControlScript()` (bench/course-capture.ts).
 */
import { describeNavControl, type DescribeNavControlArgs } from '../bench/describe-nav-control'

export function run(args: DescribeNavControlArgs): string {
  return describeNavControl(args)
}
