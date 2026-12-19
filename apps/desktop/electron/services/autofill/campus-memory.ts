import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { CampusMemorySummary } from '@copilot/shared'

export interface LearnedCampusRoute {
  label: string
  url: string
  itemsFound: number
  lastVisitedAt: number
}

export interface CampusDomainMemory {
  hostname: string
  routes: LearnedCampusRoute[]
  /** Generalized route patterns (numeric/UUID segments -> `*`) where TypingSaveWatch caught silent saves. */
  autosaveRoutes?: string[]
  totalScans: number
  updatedAt: number
}

const UUID_SEG_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const HEX_OR_OPAQUE_ID_RE = /^(?:\d+|[0-9a-f]{12,}|[a-z0-9_-]*\d{4,}[a-z0-9_-]*)$/i

/**
 * Generalizes a URL into a reusable host + path pattern (`host/courses/* /quizzes/* /take`)
 * by replacing numeric, UUID, and opaque ID segments with `*`.
 * Guardrail: requires >= 2 path segments so root paths like `/` are never generalized to lock out a domain.
 */
export function generalizeAutosaveRoutePattern(rawUrl: string): string | null {
  try {
    const u = new URL(rawUrl)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null
    const host = u.hostname.toLowerCase()
    const segments = u.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean)
    if (segments.length < 2) return null
    const normalized = segments.map((seg) =>
      UUID_SEG_RE.test(seg) || HEX_OR_OPAQUE_ID_RE.test(seg) ? '*' : seg.toLowerCase()
    )
    // Require at least one literal non-wildcard segment so we don't store `host/*/*`
    if (!normalized.some((s) => s !== '*')) return null
    return `${host}/${normalized.join('/')}`
  } catch {
    return null
  }
}

interface CampusMemoryFile {
  version: 1
  domains: Record<string, CampusDomainMemory>
}

/**
 * Local per-domain Campus Memory (`campus-memory.json`).
 * Zero site-specific templates: when the Universal Discovery Agent explores any school
 * portal and finds productive assignment/announcement pages, it remembers those paths
 * locally so future scans on that school's stack run in seconds.
 */
export class CampusMemoryStore {
  private data: CampusMemoryFile | null = null

  constructor(private readonly filePath?: string) {}

  private getFilePath(): string {
    return this.filePath || join(app.getPath('userData'), 'campus-memory.json')
  }

  private load(): CampusMemoryFile {
    if (this.data) return this.data
    try {
      const filePath = this.getFilePath()
      if (existsSync(filePath)) {
        const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<CampusMemoryFile>
        if (parsed && parsed.domains && typeof parsed.domains === 'object') {
          this.data = { version: 1, domains: parsed.domains }
          return this.data
        }
      }
    } catch (error) {
      console.warn('[CampusMemory] Unreadable campus-memory.json, starting fresh:', error)
    }
    this.data = { version: 1, domains: {} }
    return this.data
  }

  private persist(): void {
    if (!this.data) return
    const filePath = this.getFilePath()
    const tmpPath = `${filePath}.tmp`
    try {
      writeFileSync(tmpPath, JSON.stringify(this.data, null, 2), { encoding: 'utf8', mode: 0o600 })
      renameSync(tmpPath, filePath)
    } catch (error) {
      console.error('[CampusMemory] Failed to persist campus-memory.json:', error)
    }
  }

  getSummary(): CampusMemorySummary {
    const file = this.load()
    const entries = Object.values(file.domains)
    const routes = entries.reduce((sum, d) => sum + d.routes.length + (d.autosaveRoutes?.length ?? 0), 0)
    return { domains: entries.length, routes }
  }

  getRoutesForUrl(url: string, max = 5): LearnedCampusRoute[] {
    let host = ''
    try {
      host = new URL(url).hostname.toLowerCase()
    } catch {
      return []
    }
    const domain = this.load().domains[host]
    if (!domain) return []
    return [...domain.routes]
      .sort((a, b) => b.itemsFound - a.itemsFound || b.lastVisitedAt - a.lastVisitedAt)
      .slice(0, max)
  }

  recordAutosaveRoute(rawUrl: string): string | null {
    const pattern = generalizeAutosaveRoutePattern(rawUrl)
    if (!pattern) return null
    let host = ''
    try {
      host = new URL(rawUrl).hostname.toLowerCase()
    } catch {
      return null
    }
    const file = this.load()
    const domain: CampusDomainMemory = file.domains[host] ?? {
      hostname: host,
      routes: [],
      autosaveRoutes: [],
      totalScans: 0,
      updatedAt: Date.now()
    }
    const list = Array.isArray(domain.autosaveRoutes) ? domain.autosaveRoutes : []
    if (!list.includes(pattern)) {
      domain.autosaveRoutes = [...list, pattern].slice(-20)
      domain.updatedAt = Date.now()
      file.domains[host] = domain
      this.persist()
    }
    return pattern
  }

  isKnownAutosaveRoute(rawUrl: string): boolean {
    const pattern = generalizeAutosaveRoutePattern(rawUrl)
    if (!pattern) return false
    let host = ''
    try {
      host = new URL(rawUrl).hostname.toLowerCase()
    } catch {
      return false
    }
    const domain = this.load().domains[host]
    return Boolean(domain?.autosaveRoutes?.includes(pattern))
  }

  recordProductiveRoute(portalUrl: string, routeUrl: string, label: string, itemsFound: number): void {
    if (itemsFound <= 0) return
    let host = ''
    try {
      host = new URL(portalUrl).hostname.toLowerCase()
    } catch {
      return
    }
    const cleanRoute = routeUrl.split('#')[0]
    const cleanPortal = portalUrl.split('#')[0]
    if (!/^https?:\/\//i.test(cleanRoute) || cleanRoute === cleanPortal) return

    const file = this.load()
    const domain: CampusDomainMemory = file.domains[host] ?? {
      hostname: host,
      routes: [],
      totalScans: 0,
      updatedAt: Date.now()
    }

    const existing = domain.routes.find((r) => r.url === cleanRoute)
    if (existing) {
      existing.itemsFound = Math.max(existing.itemsFound, itemsFound)
      existing.label = label.slice(0, 64) || existing.label
      existing.lastVisitedAt = Date.now()
    } else {
      domain.routes.push({
        label: label.slice(0, 64) || cleanRoute,
        url: cleanRoute,
        itemsFound,
        lastVisitedAt: Date.now()
      })
    }

    // Keep top 12 highest-signal routes per school domain
    domain.routes.sort((a, b) => b.itemsFound - a.itemsFound || b.lastVisitedAt - a.lastVisitedAt)
    domain.routes = domain.routes.slice(0, 12)
    domain.totalScans += 1
    domain.updatedAt = Date.now()

    file.domains[host] = domain
    this.persist()
  }

  clear(): void {
    this.data = { version: 1, domains: {} }
    this.persist()
  }
}

