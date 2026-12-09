import { existsSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type { PortalMissionPlan } from '@copilot/shared'

export class MissionStore {
  private getFilePath(): string {
    return join(app.getPath('userData'), 'portal-mission.json')
  }

  load(): { mission: PortalMissionPlan; nextMissionId: number } | null {
    try {
      const filePath = this.getFilePath()
      if (!existsSync(filePath)) return null
      const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as PortalMissionPlan | null
      if (!parsed || !Array.isArray(parsed.items)) return null
      const restoredItems = parsed.items.map((item) => ({
        ...item,
        status: item.status === 'running' ? ('pending' as const) : item.status
      }))
      const restoredStatus =
        parsed.status === 'running' || parsed.status === 'scanning' || parsed.status === 'paused'
          ? ('awaiting-approval' as const)
          : parsed.status
      return {
        mission: {
          ...parsed,
          status: restoredStatus,
          currentItemId: null,
          items: restoredItems
        },
        nextMissionId: Math.max(1, (Number(parsed.id) || 0) + 1)
      }
    } catch {
      return null
    }
  }

  save(mission: PortalMissionPlan | null): void {
    const filePath = this.getFilePath()
    try {
      if (!mission) {
        if (existsSync(filePath)) unlinkSync(filePath)
        return
      }
      if (mission.status === 'scanning' && mission.items.length === 0) return
      const tmpPath = `${filePath}.tmp`
      writeFileSync(tmpPath, JSON.stringify(mission, null, 2), 'utf8')
      renameSync(tmpPath, filePath)
    } catch {
      // Non-fatal persistence error
    }
  }
}

