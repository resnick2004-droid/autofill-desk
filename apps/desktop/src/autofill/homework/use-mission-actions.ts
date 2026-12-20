import { useEffect, useRef, useState } from 'react'
import type { PortalMissionPlan } from '@copilot/shared'
import type { TaskListProps } from './task-list-props'

const isUserStopError = (err?: string): boolean => Boolean(err && /^(?:stopped|class mapping stopped)/i.test(err.trim()))

/**
 * The changes both pages make to the task list: edit a task, remove tasks with a seven-second
 * Undo, and the one "Check for new work" (find the classes first if none are known, then what is
 * due in them). Every call goes through the same bridge the old Today list used.
 */
export function useMissionActions(p: Pick<TaskListProps, 'state' | 'mission' | 'setMission' | 'setPortalScanning' | 'setPortalErr' | 'setClassCandidates' | 'openClasses' | 'setView'>) {
  const api = window.autofillApi!
  const { state, mission, setMission, setPortalScanning, setPortalErr, setClassCandidates, openClasses, setView } = p
  const [undoToast, setUndoToast] = useState<{ message: string; snapshot: PortalMissionPlan } | null>(null)
  const undoTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  useEffect(() => () => {
    if (undoTimer.current) clearTimeout(undoTimer.current)
  }, [])

  const queueUndo = (message: string, snapshot: PortalMissionPlan | null): void => {
    if (!snapshot) return
    if (undoTimer.current) clearTimeout(undoTimer.current)
    setUndoToast({ message, snapshot: { ...snapshot, items: snapshot.items.map((i) => ({ ...i })) } })
    undoTimer.current = setTimeout(() => setUndoToast(null), 7000)
  }

  return {
    undoToast,
    dismissUndo: () => setUndoToast(null),
    undo: async (): Promise<void> => {
      if (!undoToast) return
      if (undoTimer.current) clearTimeout(undoTimer.current)
      const target = undoToast.snapshot
      setUndoToast(null)
      const restored = await api.restoreMission(target)
      if (restored) setMission(restored)
    },
    removeItems: async (ids: string[], label: string): Promise<void> => {
      if (ids.length === 0) return
      const before = mission
      setMission(await api.removeMissionItems(ids))
      queueUndo(label, before)
    },
    patchItem: (id: string, patch: Parameters<typeof api.updateMissionItem>[1]): void => {
      void api.updateMissionItem(id, patch).then(setMission)
    },
    checkForWork: async (): Promise<void> => {
      setPortalScanning(true)
      setPortalErr('')
      try {
        if (state.courseMap.length > 0) {
          const res = await api.runDailySweep()
          if (res.mission) setMission(res.mission)
          if (!res.ok && res.error && !isUserStopError(res.error)) setPortalErr(res.error)
          setView('list')
          return
        }
        const res = await api.discoverClasses()
        if (!res.ok) {
          if (res.error && !isUserStopError(res.error)) setPortalErr(res.error)
          return
        }
        if (res.candidates.length === 0) {
          setPortalErr('No classes found. Open your school portal’s home page, then check again.')
          return
        }
        setClassCandidates(res.candidates)
        openClasses()
      } finally {
        setPortalScanning(false)
      }
    }
  }
}

export type MissionActions = ReturnType<typeof useMissionActions>
