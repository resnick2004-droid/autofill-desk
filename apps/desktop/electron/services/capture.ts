import { desktopCapturer, screen, systemPreferences, type Display, type NativeImage } from 'electron'

const CAPTURE_WIDTH = 1280
const CAPTURE_HEIGHT = 720
const JPEG_QUALITY = 75
const FINGERPRINT_WIDTH = 160
const FINGERPRINT_HEIGHT = 90
const CONTEXT_MAX_WIDTH = 1100

export interface CaptureOptions {
  /** Bounding box the thumbnail is scaled to fit (aspect ratio is preserved) */
  maxWidth?: number
  maxHeight?: number
  jpegQuality?: number
  /** Skip JPEG encoding when only the viewport fingerprint is needed */
  fingerprintOnly?: boolean
}

export interface PrimaryScreenCapture {
  imageBase64: string
  /** Smaller JPEG of the same capture for fast read-only previous-screen context */
  contextImageBase64: string
  /** The display that was captured; its bounds map normalized coordinates back to the screen */
  display: Display
  width: number
  height: number
  /** Downscaled central-viewport BGRA bitmap for detecting whether scrolling changed the screen */
  fingerprint: Buffer
}

export interface FingerprintDiff {
  /** Mean absolute RGB channel difference (0–255) */
  mad: number
  /** Fraction of pixels (0–1) whose combined RGB delta is >= 18 */
  changedRatio: number
}

function buildViewportFingerprint(image: NativeImage): Buffer {
  const { width, height } = image.getSize()
  const cropX = Math.floor(width * 0.1)
  const cropY = Math.floor(height * 0.14)
  const cropW = Math.max(1, Math.floor(width * 0.8))
  const cropH = Math.max(1, Math.floor(height * 0.72))

  return image
    .crop({ x: cropX, y: cropY, width: cropW, height: cropH })
    .resize({ width: FINGERPRINT_WIDTH, height: FINGERPRINT_HEIGHT, quality: 'good' })
    .toBitmap()
}

/** Compare two viewport fingerprints (handles sparse white-background webpages accurately) */
export function fingerprintDiff(a: Buffer, b: Buffer): FingerprintDiff {
  const len = Math.min(a.length, b.length)
  if (len < 4) return { mad: 255, changedRatio: 1 }
  let sum = 0
  let pixels = 0
  let changedPixels = 0
  for (let i = 0; i + 3 < len; i += 4) {
    const delta =
      Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2])
    sum += delta
    pixels += 1
    if (delta >= 18) changedPixels += 1
  }
  return pixels > 0
    ? { mad: sum / (pixels * 3), changedRatio: changedPixels / pixels }
    : { mad: 255, changedRatio: 1 }
}

export async function capturePrimaryScreen(options: CaptureOptions = {}): Promise<PrimaryScreenCapture> {
  const {
    maxWidth = CAPTURE_WIDTH,
    maxHeight = CAPTURE_HEIGHT,
    jpegQuality = JPEG_QUALITY,
    fingerprintOnly = false
  } = options

  if (process.platform === 'darwin') {
    const accessStatus = systemPreferences.getMediaAccessStatus('screen')
    if (accessStatus === 'denied' || accessStatus === 'restricted') {
      throw new Error('Screen Recording permission required in System Settings.')
    }
  }

  const primaryDisplay = screen.getPrimaryDisplay()
  const sources = await desktopCapturer.getSources({
    types: ['screen'],
    thumbnailSize: { width: maxWidth, height: maxHeight }
  })

  if (sources.length === 0) {
    throw new Error(
      process.platform === 'darwin'
        ? 'No screen sources — grant Screen Recording permission.'
        : 'Unable to access screen capture sources.'
    )
  }

  const primarySource =
    sources.find((source) => source.display_id === String(primaryDisplay.id)) ?? sources[0]

  if (!primarySource || primarySource.thumbnail.isEmpty()) {
    throw new Error(
      process.platform === 'darwin'
        ? 'Empty capture — grant Screen Recording permission.'
        : 'Captured screen snapshot was empty.'
    )
  }

  const size = primarySource.thumbnail.getSize()
  const fingerprint = buildViewportFingerprint(primarySource.thumbnail)
  const imageBase64 = fingerprintOnly
    ? ''
    : primarySource.thumbnail.toJPEG(jpegQuality).toString('base64')
  const contextImageBase64 = fingerprintOnly
    ? ''
    : size.width > CONTEXT_MAX_WIDTH
      ? primarySource.thumbnail
          .resize({ width: CONTEXT_MAX_WIDTH, quality: 'good' })
          .toJPEG(72)
          .toString('base64')
      : imageBase64

  return {
    imageBase64,
    contextImageBase64,
    display: primaryDisplay,
    width: size.width,
    height: size.height,
    fingerprint
  }
}

export async function capturePrimaryScreenJpegBase64(): Promise<string> {
  const capture = await capturePrimaryScreen()
  return capture.imageBase64
}
