/**
 * Entry: strictly read-only email row opener. Compiled to `PAGE_EMAIL_ROW_OPEN`.
 */
import { openEmailRow } from '../course/email-inbox'

export function run(args: { index: number; expectedSubject?: string; expectedSender?: string }): {
  ok: boolean
  reason?: string
  href?: string
} {
  return openEmailRow(args)
}

