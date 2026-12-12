/**
 * Follow an embedded external tool (LTI frame) into its own tab — the acting half of
 * portal/fallback/embedded-frames.ts. Opening the frame's address in a new tab of the same browser window
 * keeps the student's session, so a tool-launch address signs them into the external platform
 * exactly as the embedded frame did. This is navigation only: nothing on either page is clicked,
 * typed or submitted.
 */
import {
  captureExternalPortalScout,
  executeInLockedTab,
  openNewBrowserTab
} from '../../browser/transport'
import type { BrowserTabTarget, DomPageSnapshot, EmbeddedFrameScan } from '../../browser/types'
import {
  buildEmbeddedFrameScanScript,
  decideEmbeddedToolForScout,
  decideEmbeddedToolForSnapshot,
  snapshotHasOwnWork,
  type EmbeddedToolDecision
} from './embedded-frames'
import type { PortalScoutSnapshot } from '../types'

/** Launch redirects (auto-post forms, SSO bounces) can take a while to land on the tool. */
const TOOL_LAUNCH_TIMEOUT_MS = 20_000

async function pause(ms: number, signal: AbortSignal): Promise<void> {
  await new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    const onAbort = (): void => {
      clearTimeout(t)
      resolve()
    }
    const t = setTimeout(() => {
      signal.removeEventListener('abort', onAbort)
      resolve()
    }, ms)
    signal.addEventListener('abort', onAbort, { once: true })
  })
}

/** Opens a "follow" decision's address in a new tab next to `baseTab`; records it in `followed`. */
export async function openEmbeddedToolTab(
  baseTab: BrowserTabTarget,
  decision: EmbeddedToolDecision,
  signal: AbortSignal,
  followed: Set<string>
): Promise<BrowserTabTarget | null> {
  if (!decision.follow || !decision.url || signal.aborted) return null
  followed.add(decision.url)
  return openNewBrowserTab(baseTab, decision.url, signal, TOOL_LAUNCH_TIMEOUT_MS)
}

async function scanFrames(tab: BrowserTabTarget): Promise<EmbeddedFrameScan | null> {
  try {
    const raw = await executeInLockedTab(tab, buildEmbeddedFrameScanScript())
    return raw ? (JSON.parse(raw) as EmbeddedFrameScan) : null
  } catch {
    return null
  }
}

/**
 * Task run: when the task page is a shell around an embedded tool, open the tool in its own tab.
 * Returns the tool's tab, or null when the page is not such a shell (or the tab didn't open).
 */
export async function followEmbeddedToolFromSnapshot(
  snap: DomPageSnapshot,
  tab: BrowserTabTarget,
  signal: AbortSignal,
  followed: Set<string>
): Promise<{ tab: BrowserTabTarget; decision: EmbeddedToolDecision } | null> {
  // Cheap exit first: a page with its own questions/fields is never a shell.
  if (snapshotHasOwnWork(snap)) return null
  // Snapshot builders that predate the frame scan don't carry it: read it straight from the tab.
  const scan = snap.embeddedFrames ?? (await scanFrames(tab))
  const decision = decideEmbeddedToolForSnapshot(snap, { scan, alreadyFollowed: followed })
  if (!decision.follow) return null
  const opened = await openEmbeddedToolTab(tab, decision, signal, followed)
  return opened ? { tab: opened, decision } : null
}

/**
 * Sweep: when a scouted page is a shell around an embedded tool, open the tool in its own tab and
 * scout it there (waiting once for late-hydrating platforms). The caller closes `spawnedTab`.
 */
export async function scoutThroughEmbeddedTool(
  cap: { target: BrowserTabTarget; scout: PortalScoutSnapshot },
  signal: AbortSignal,
  followed: Set<string>
): Promise<{
  target: BrowserTabTarget
  scout: PortalScoutSnapshot
  spawnedTab: BrowserTabTarget
  decision: EmbeddedToolDecision
} | null> {
  const decision = decideEmbeddedToolForScout(cap.scout, followed)
  if (!decision.follow) return null
  const toolTab = await openEmbeddedToolTab(cap.target, decision, signal, followed)
  if (!toolTab || signal.aborted) return null
  let toolCap = await captureExternalPortalScout(toolTab)
  if (!toolCap && !signal.aborted) {
    // Still mid-launch (auto-post / SSO bounce): give it a moment and read again
    await pause(1500, signal)
    toolCap = await captureExternalPortalScout(toolTab)
  }
  if (toolCap && toolCap.scout.pageText.replace(/\[[A-Z\s&-]+\]/g, '').trim().length < 280 && !signal.aborted) {
    await pause(2600, signal)
    toolCap = (await captureExternalPortalScout(toolCap.target)) ?? toolCap
  }
  if (!toolCap) return { target: toolTab, scout: cap.scout, spawnedTab: toolTab, decision }
  return { target: toolCap.target, scout: toolCap.scout, spawnedTab: toolTab, decision }
}
