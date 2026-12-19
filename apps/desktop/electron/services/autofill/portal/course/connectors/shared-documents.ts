/**
 * Read-only connectors for document-sharing services: the cloud documents instructors link from a
 * course page ("Final Project Instructions Google Doc"). A share link opens an editor or viewer
 * page, not the file; each service's own export address gives the file itself, readable when it is
 * shared publicly (otherwise the fetch reports that it needs sign-in).
 *
 * The only place in the app that names these services. The generic readers ask through
 * `sharedDocumentExportUrl` / `isSharedDocumentLink`, and the in-page material reader gets
 * `SHARED_DOCUMENT_LINK_SOURCES` as an argument (page-scripts/src/grounding/material-page.ts), so
 * no page script carries a host name. Adding a service is one entry here.
 */

interface SharedDocumentService {
  /** Short id, for logs and tests. */
  id: string
  /** The service's share-link addresses (whole-address pattern, https only). */
  link: RegExp
  /** The file behind a share link, or null when this link is not one this service can export. */
  exportUrl(u: URL): string | null
}

const SERVICES: SharedDocumentService[] = [
  {
    id: 'google-docs',
    link: /^https:\/\/docs\.google\.com\/(?:document|presentation)/i,
    exportUrl(u) {
      if (u.hostname.toLowerCase() !== 'docs.google.com') return null
      const m = u.pathname.match(/^\/(document|presentation|spreadsheets)\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,})/)
      if (!m) return null
      if (m[1] === 'document') return `https://docs.google.com/document/d/${m[2]}/export?format=docx`
      // Slides as plain text: a deck's .pptx export carries every image (often > 12 MB — live
      // 2026-12-10, lecture decks were skipped); the text export holds all slide text at a few KB
      if (m[1] === 'presentation') return `https://docs.google.com/presentation/d/${m[2]}/export/txt`
      return null // spreadsheets: no reader for them yet
    }
  },
  {
    id: 'google-drive',
    link: /^https:\/\/drive\.google\.com\/(?:file|open)/i,
    exportUrl(u) {
      if (u.hostname.toLowerCase() !== 'drive.google.com') return null
      const id = u.pathname.match(/\/file\/(?:u\/\d+\/)?d\/([A-Za-z0-9_-]{10,})/)?.[1] || u.searchParams.get('id')
      return id && /^[A-Za-z0-9_-]{10,}$/.test(id) ? `https://drive.google.com/uc?export=download&id=${id}` : null
    }
  },
  {
    id: 'dropbox',
    link: /^https:\/\/(?:www\.)?dropbox\.com\/(?:s|scl\/fi)\//i,
    exportUrl(u) {
      const host = u.hostname.toLowerCase()
      if (host !== 'www.dropbox.com' && host !== 'dropbox.com') return null
      if (!/^\/(?:s|scl\/fi)\//.test(u.pathname)) return null
      u.searchParams.set('dl', '1')
      return u.href
    }
  }
]

/**
 * The file behind a cloud-document share link (the service's own export address), or null for
 * anything that is not a share link a service here can export.
 */
export function sharedDocumentExportUrl(url: string): string | null {
  let u: URL
  try {
    u = new URL(url)
  } catch {
    return null
  }
  for (const s of SERVICES) {
    const out = s.exportUrl(u)
    if (out) return out
  }
  return null
}

/** Whether a link is a cloud-document share link (spots instruction docs among a page's links). */
export function isSharedDocumentLink(href: string): boolean {
  return SERVICES.some((s) => s.link.test(href))
}

/** The share-link patterns as sources, for a page script's arguments (compiled there with flag `i`). */
export const SHARED_DOCUMENT_LINK_SOURCES: string[] = SERVICES.map((s) => s.link.source)
