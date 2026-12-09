import { execFile } from 'child_process'
import { randomBytes } from 'crypto'
import { readFile, unlink, writeFile } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { promisify } from 'util'
import { nativeImage } from 'electron'

const execFileAsync = promisify(execFile)

export interface DecodedFigureImage {
  dataBase64: string
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp'
}

const MAX_FIGURE_CACHE = 80
const figureCache = new Map<string, DecodedFigureImage>()

export function clearFigureCache(): void {
  figureCache.clear()
}

/**
 * Fetch a cross-origin CDN figure/graph image directly from Electron's main process (no browser
 * CORS canvas taint), automatically decoding GIF/BMP math images into PNG via macOS `/usr/bin/sips`
 * or Electron `nativeImage`, with an in-memory LRU cache.
 */
export async function fetchExternalFigureAsBase64(
  srcUrl: string,
  refererUrl: string,
  signal: AbortSignal
): Promise<DecodedFigureImage | null> {
  const cached = figureCache.get(srcUrl)
  if (cached) return cached

  const tryFetch = async (withReferer: boolean): Promise<Response | null> => {
    try {
      const reqSignal = AbortSignal.any([signal, AbortSignal.timeout(4500)])
      const headers: Record<string, string> = {
        Accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.8',
        'User-Agent':
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
      }
      if (withReferer && refererUrl) headers.Referer = refererUrl
      return await fetch(srcUrl, { headers, signal: reqSignal })
    } catch {
      return null
    }
  }

  try {
    let resp = await tryFetch(true)
    if (!resp || !resp.ok) {
      resp = await tryFetch(false)
    }
    if (!resp || !resp.ok) {
      let host = ''
      try {
        host = new URL(srcUrl).hostname
      } catch {
        // ignore invalid URL
      }
      console.log(`[AutoFill] CDN figure fetch failed (status=${resp?.status ?? 'network'}, host=${host})`)
      return null
    }

    const rawType = (resp.headers.get('content-type') || '').toLowerCase()
    const buf = Buffer.from(await resp.arrayBuffer())
    if (buf.length === 0 || buf.length > 5_000_000) return null

    let result: DecodedFigureImage | null = null
    if (rawType.includes('image/png')) {
      result = { dataBase64: buf.toString('base64'), mimeType: 'image/png' }
    } else if (rawType.includes('image/jpeg') || rawType.includes('image/jpg')) {
      result = { dataBase64: buf.toString('base64'), mimeType: 'image/jpeg' }
    } else if (rawType.includes('image/webp')) {
      result = { dataBase64: buf.toString('base64'), mimeType: 'image/webp' }
    } else {
      const img = nativeImage?.createFromBuffer ? nativeImage.createFromBuffer(buf) : null
      if (img && !img.isEmpty()) {
        const png = img.toPNG()
        if (png.length > 0) {
          result = { dataBase64: png.toString('base64'), mimeType: 'image/png' }
        }
      } else if (process.platform === 'darwin') {
        const token = randomBytes(6).toString('hex')
        const inPath = join(tmpdir(), `af-fig-${token}.img`)
        const outPath = join(tmpdir(), `af-fig-${token}.png`)
        try {
          await writeFile(inPath, buf)
          await execFileAsync('/usr/bin/sips', ['-s', 'format', 'png', inPath, '--out', outPath], {
            timeout: 4000
          })
          const png = await readFile(outPath)
          if (png.length > 0) {
            result = { dataBase64: png.toString('base64'), mimeType: 'image/png' }
          }
        } catch {
          // Fall through to diagnostic log below
        } finally {
          await unlink(inPath).catch(() => undefined)
          await unlink(outPath).catch(() => undefined)
        }
      }
      if (!result) {
        let host = ''
        try {
          host = new URL(srcUrl).hostname
        } catch {
          // ignore
        }
        console.log(
          `[AutoFill] CDN figure decode failed (type=${rawType || 'unknown'}, bytes=${buf.length}, host=${host})`
        )
      }
    }

    if (result) {
      if (figureCache.size >= MAX_FIGURE_CACHE) {
        const firstKey = figureCache.keys().next().value
        if (firstKey) figureCache.delete(firstKey)
      }
      figureCache.set(srcUrl, result)
    }
    return result
  } catch {
    return null
  }
}

