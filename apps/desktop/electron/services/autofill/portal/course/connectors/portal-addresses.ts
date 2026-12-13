/**
 * What the portal connectors know about their portals' addresses, decided from the address alone
 * (no request): a course's home page, an address that serves a stored file without a file name
 * extension, an address that is a reminder or a hand-in folder rather than course material, and a
 * hand-off address on the way to a tool.
 *
 * The only place the generic readers' address rules name a portal. It imports nothing, so the
 * generic readers (the scout's course links, the click-navigation fallback, the saved-course
 * filters, the course span) can ask without importing the connectors' course readers. A portal not
 * listed here is read by the generic address conventions alone (a file extension, `/files/<n>`,
 * `/attachments/`, `/download`, `/calendar`, `/events`, an `event_id` parameter).
 *
 * Moved here unchanged from the generic modules (plan task B8); each pattern is what those modules
 * matched, so every decision is the same as before.
 */

interface PortalAddressForms {
  /** Short id, as the connector's `CourseSource.id` where there is one. */
  id: string
  /** A course's home page (a course link on a dashboard). */
  courseHome?: RegExp
  /** An address that serves one stored file, whatever its name. */
  storedFile?: RegExp
  /** A calendar entry, a hand-in folder or its upload page: a reminder of the work, never material. */
  reminder?: RegExp
  /** A stop on the way to a tool or a sign-in (the browser wait never settles there). */
  handOff?: RegExp
}

const FORMS: PortalAddressForms[] = [
  {
    // D2L Brightspace (connectors/d2l.ts reads its courses)
    id: 'd2l',
    courseHome: /\/d2l\/home\/\d+/i,
    storedFile: /\/(?:content\/enforced\/|d2l\/common\/viewFile)/i,
    reminder: /\/(?:detailsview|folder_submit|dropbox)\b/i,
    handOff: /quicklink\.d2l/i
  },
  {
    // Moodle (connectors/moodle.ts reads its courses): a course page `<base>/course/view.php?id=<n>`,
    // a stored file `<base>/pluginfile.php/<context>/<component>/<area>/…`
    id: 'moodle',
    courseHome: /\/course\/view\.php\?(?:[^#]*&)?id=\d+/i,
    storedFile: /\/pluginfile\.php\//i
  },
  {
    // Blackboard Learn: its stored-file address only; its course reader is not built yet
    id: 'blackboard',
    storedFile: /\/bbcswebdav\//i
  }
]

/** A course's home page on a portal a connector knows. */
export function isPortalCourseHome(url: string): boolean {
  return FORMS.some((f) => Boolean(f.courseHome && f.courseHome.test(url)))
}

/** An address that serves one stored file on a portal a connector knows. */
export function isPortalStoredFile(url: string): boolean {
  return FORMS.some((f) => Boolean(f.storedFile && f.storedFile.test(url)))
}

/** A calendar entry or hand-in folder address on a portal a connector knows (never material). */
export function isPortalReminderAddress(url: string): boolean {
  return FORMS.some((f) => Boolean(f.reminder && f.reminder.test(url)))
}

/** A hand-off address on a portal a connector knows (a tool launch on its way). */
export function isPortalHandOff(url: string): boolean {
  return FORMS.some((f) => Boolean(f.handOff && f.handOff.test(url)))
}
