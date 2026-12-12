/**
 * Entry: the standalone embedded frame scan. Compiled to `PAGE_EMBEDDED_FRAME_SCAN` and run as
 * `<module>.run()` by `buildEmbeddedFrameScanScript()` (portal/fallback/embedded-frames.ts). The
 * field extractor and the portal scout import the scan from shared/embedded-frames directly.
 */
import { afScanEmbeddedFrames } from '../shared/embedded-frames'

export function run(): string {
  try {
    return JSON.stringify(afScanEmbeddedFrames())
  } catch (e) {
    return JSON.stringify({ ownTextLength: 0, viewportWidth: 0, viewportHeight: 0, frames: [] })
  }
}

// TEMPORARY (A6 step 3): the legacy builder in the parity suite's fixture binds this name
export { afScanEmbeddedFrames }
