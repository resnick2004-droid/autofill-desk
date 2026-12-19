/**
 * Entry: one same-origin attachment through the signed-in tab. Compiled to `PAGE_ATTACHMENT_FETCH` and run as `<module>.run(<JSON args>)` by
 * `buildBrowserAttachmentFetchScript()` (portal/documents/document-extractor.ts).
 */
import { attachmentFetch, type AttachmentFetchArgs } from '../grounding/attachment-fetch'

export function run(args: AttachmentFetchArgs): string {
  return attachmentFetch(args)
}
