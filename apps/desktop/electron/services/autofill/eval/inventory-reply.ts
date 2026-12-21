/**
 * The reply a person would write to the course-inventory handoff of a Canvas dashboard: every link
 * whose address is a course's own home (`/courses/<number>`) is an active class named by its link
 * text. Used by the offline stand-in of a practice run (hidden-mode.ts `installStandInAi`) so class
 * finding runs without a model; a page with no such link gets no classes, as before.
 */
export function canvasInventoryReply(promptText: string): string {
  const block = /<portal_links>\n([\s\S]*?)\n<\/portal_links>/.exec(promptText)?.[1] ?? ''
  const seen = new Set<string>()
  const courses: Array<{ name: string; courseUrl: string; termStatus: 'active' }> = []
  for (const m of block.matchAll(/^\[L\d+\] "([^"]*)" -> (\S+)/gm)) {
    const url = m[2]
    if (!/\/courses\/\d+\/?$/.test(url.split(/[?#]/)[0]) || seen.has(url)) continue
    seen.add(url)
    courses.push({ name: m[1].trim(), courseUrl: url, termStatus: 'active' })
  }
  return JSON.stringify({ courses })
}

function clickFirst(promptText: string, labels: string, reason: string, none: string): string {
  const start = promptText.indexOf('<interactive_elements>')
  const end = promptText.indexOf('</interactive_elements>', start + 1)
  const block = start >= 0 && end > start ? promptText.slice(start, end) : ''
  const hit = new RegExp(`^\\[([^\\]\\s]+)\\] \\((?:button|link)[^)]*\\) "(?:${labels})"`, 'im').exec(block)
  return hit ? JSON.stringify({ action: 'click', elementId: hit[1], reason }) : JSON.stringify({ action: 'done', reason: none })
}

/** The reply to the step that asks which control opens the place to write: the one a person would press. */
export function openEditorReply(promptText: string): string {
  return clickFirst(promptText, 'Start Assignment|Start a new thread|New thread|Compose|Reply', 'it opens the place to write', 'no control opens a place to write')
}

/**
 * The reply a person would write to a task-step handoff once the answer is in the box: click the
 * page's own "Post Reply" / "Submit" button, else say done. The app's persist gate still decides
 * whether that click is allowed in the student's mode, so Review first never posts.
 */
export function postButtonReply(promptText: string): string {
  return clickFirst(promptText, 'Post Reply|Post|Submit|Submit Assignment', 'the answer is written; post it', 'nothing left to do on this page')
}
