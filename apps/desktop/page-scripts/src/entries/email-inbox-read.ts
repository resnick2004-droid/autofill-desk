/**
 * Entry: strictly read-only inbox list reader. Compiled to `PAGE_EMAIL_INBOX_READ`.
 */
import { readEmailInbox, type EmailInboxSnapshot } from '../course/email-inbox'

export function run(args?: { maxRows?: number }): EmailInboxSnapshot {
  return readEmailInbox(args?.maxRows)
}

