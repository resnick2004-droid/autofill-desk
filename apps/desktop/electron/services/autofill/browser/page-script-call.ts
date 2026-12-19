/**
 * The call of a compiled page script (page-bundle.generated.ts): `<module>.run(<JSON args>)`, ONE
 * JavaScript expression that runs the same through Electron `executeJavaScript` and AppleScript
 * `execute javascript`. The arguments travel as a JSON literal; U+2028 / U+2029 are written as
 * escapes (as the string scripts did) so the literal never depends on how a host treats line
 * separators inside source text.
 */
export function pageScriptCall(pageModule: string, args?: unknown): string {
  if (args === undefined) return `${pageModule}.run()`
  const json = JSON.stringify(args).replace(/[\u2028\u2029]/g, (ch) => `\\u${ch.charCodeAt(0).toString(16)}`)
  return `${pageModule}.run(${json})`
}
