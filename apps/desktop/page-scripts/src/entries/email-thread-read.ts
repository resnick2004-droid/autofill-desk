/**
 * Entry: strictly read-only email thread reader. Compiled to `PAGE_EMAIL_THREAD_READ`.
 */
import { readEmailThread, type EmailThreadRead } from '../course/email-inbox'

export function run(): EmailThreadRead {
  return readEmailThread()
}

