/**
 * Which concepts a test is about, read from the test's own words (its title and description) and, when
 * those are thin, from the reading the test page links to. A quiz asks the named concepts before the rest,
 * so a quiz shorter than the unit's practice still reaches every topic the test names. Pure; no `electron`.
 */

/** A test description shorter than this many words says too little about the topics, so its linked reading fills in. */
export const THIN_TEST_WORDS = 40
/** A concept the test's link names ranks above every concept only the text mentions. */
export const NAMED_BONUS = 4

const words = (s: string): string[] => s.toLowerCase().replace(/\([^)]*\)/g, ' ').split(/[^\p{L}\p{N}]+/u).filter(Boolean)
const MIN_WORD = 4

export const testAboutIsFull = (about: string): boolean => words(about).length >= THIN_TEST_WORDS

/**
 * The text a test's topics are read from: its own words, plus the whole of its linked reading when those are thin. A
 * reading cut to its first pages scored a topic defined later (Ethnography, Unpaid) as unnamed, and its question
 * fell outside the 30-question set.
 */
export function testFocusText(about: string, reading: readonly string[]): string {
  return testAboutIsFull(about) ? about : [about, ...reading].join('\n')
}

/**
 * How strongly the text names each concept: 3 when its title appears as a phrase more than once, 2 once, 1 when only
 * some of its longer words appear, 0 when none does.
 */
export function conceptTiers(concepts: ReadonlyArray<{ id: string; title: string }>, text: string): Map<string, number> {
  const tw = words(text)
  const padded = ` ${tw.join(' ')} `
  const have = new Set(tw)
  const out = new Map<string, number>()
  for (const c of concepts) {
    const cw = words(c.title)
    if (cw.length === 0) continue
    const phrase = ` ${cw.join(' ')} `
    let count = 0
    for (let at = padded.indexOf(phrase); at !== -1; at = padded.indexOf(phrase, at + phrase.length - 1)) count++
    const long = cw.filter((w) => w.length >= MIN_WORD)
    out.set(c.id, count > 1 ? 3 : count === 1 ? 2 : long.some((w) => have.has(w)) ? 1 : 0)
  }
  return out
}
