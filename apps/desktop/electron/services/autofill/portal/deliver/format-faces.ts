/**
 * Type faces the stated-format check knows by name (portal/deliver/file-format-check.ts, and the
 * eval's delivery check). No imports: the eval report reads these too.
 */

/** Faces a "standard font" request is met by (lower case). */
export const STANDARD_FACES = ['times new roman', 'times', 'arial', 'calibri', 'cambria', 'georgia', 'garamond', 'helvetica']

const MONOSPACE = new Set(['courier new', 'courier', 'consolas', 'menlo', 'monaco'])

/** Code keeps its monospace face whatever is stated (format/markup-office.ts): it is not judged. */
export const isMonospaceFace = (font: string): boolean => MONOSPACE.has(font.toLowerCase())
