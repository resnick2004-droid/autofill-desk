import { existsSync, readFileSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app, screen } from 'electron'
import type { BookmarkTheme } from '@copilot/shared'

export interface SavedHudState {
  x: number
  y: number
  theme: BookmarkTheme
}

export const HUD_WINDOW_WIDTH = 152
export const HUD_WINDOW_HEIGHT = 28

export const VALID_THEMES: readonly BookmarkTheme[] = [
  'chrome-black',
  'chrome-warm',
  'chrome-light',
  'transparent'
]

export class PreferencesStore {
  private state: SavedHudState | null = null

  private getFilePath(): string {
    return join(app.getPath('userData'), 'hud-state.json')
  }

  private getDefaultState(): SavedHudState {
    const primaryDisplay = screen.getPrimaryDisplay()
    const { x: displayX, y: displayY, width: screenWidth } = primaryDisplay.bounds
    const defaultOffsetX = Math.min(Math.round(screenWidth * 0.72), Math.max(24, screenWidth - 240))
    const defaultOffsetY = process.platform === 'darwin' ? 114 : 84
    return {
      x: displayX + defaultOffsetX,
      y: displayY + defaultOffsetY,
      theme: 'chrome-black'
    }
  }

  clampToVirtualDesktop(x: number, y: number): { x: number; y: number } {
    const displays = screen.getAllDisplays()
    let minX = Infinity
    let minY = Infinity
    let maxX = -Infinity
    let maxY = -Infinity

    for (const d of displays) {
      minX = Math.min(minX, d.bounds.x)
      minY = Math.min(minY, d.bounds.y)
      maxX = Math.max(maxX, d.bounds.x + d.bounds.width - HUD_WINDOW_WIDTH)
      maxY = Math.max(maxY, d.bounds.y + d.bounds.height - HUD_WINDOW_HEIGHT)
    }

    return {
      x: Math.round(Math.min(maxX, Math.max(minX, x))),
      y: Math.round(Math.min(maxY, Math.max(minY, y)))
    }
  }

  load(): SavedHudState {
    if (this.state) return this.state

    const fallback = this.getDefaultState()
    try {
      const filePath = this.getFilePath()
      if (existsSync(filePath)) {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<SavedHudState>
        const clamped = this.clampToVirtualDesktop(
          typeof parsed.x === 'number' ? parsed.x : fallback.x,
          typeof parsed.y === 'number' ? parsed.y : fallback.y
        )
        const theme =
          parsed.theme && VALID_THEMES.includes(parsed.theme) ? parsed.theme : fallback.theme
        this.state = { x: clamped.x, y: clamped.y, theme }
        return this.state
      }
    } catch {
      // Fall back to default state
    }

    const clamped = this.clampToVirtualDesktop(fallback.x, fallback.y)
    this.state = { ...fallback, x: clamped.x, y: clamped.y }
    return this.state
  }

  update(patch: Partial<SavedHudState>, persist = true): SavedHudState {
    const current = this.load()
    const nextX = patch.x ?? current.x
    const nextY = patch.y ?? current.y
    const clamped = this.clampToVirtualDesktop(nextX, nextY)
    const nextTheme =
      patch.theme && VALID_THEMES.includes(patch.theme) ? patch.theme : current.theme

    this.state = { x: clamped.x, y: clamped.y, theme: nextTheme }
    if (persist) {
      this.persist()
    }
    return this.state
  }

  persist(): void {
    if (!this.state) return
    try {
      writeFileSync(this.getFilePath(), JSON.stringify(this.state), 'utf8')
    } catch {
      // Non-fatal if userData isn't writable
    }
  }
}

