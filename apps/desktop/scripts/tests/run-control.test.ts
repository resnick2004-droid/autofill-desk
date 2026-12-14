/**
 * Regression tests for stop/cancel responsiveness, scanning-state cleanup ("Checking…"),
 * and automatic mid-run sign-in recovery (`portal/mission/run-control.ts`).
 */
import assert from 'node:assert/strict'
import type { PortalMissionPlan } from '@copilot/shared'
import {
  isAbortLikeError,
  raceNullableWithAbort,
  raceWithAbort,
  RunAbortedError,
  settleScanningStatus,
  stopMissionImmediately,
  waitUntilSignedIn
} from '../../electron/services/autofill/portal/mission/run-control'

function makeMission(status: PortalMissionPlan['status']): PortalMissionPlan {
  return {
    id: 1,
    portalTitle: 'Test Portal',
    portalUrl: 'https://school.edu',
    scannedAt: Date.now(),
    status,
    currentItemId: 'item-1',
    summary: '',
    pacingMode: 'balanced',
    items: []
  }
}

let passed = 0
async function test(name: string, fn: () => Promise<void> | void): Promise<void> {
  await fn()
  passed += 1
  console.log(`  ok - ${name}`)
}

async function main(): Promise<void> {
  console.log('run-control.test.ts')

  await test('raceWithAbort interrupts a hung browser capture immediately on Stop', async () => {
    const ctl = new AbortController()
    const hung = new Promise<string>(() => {
      // Never settles (simulates a stalled executeJavaScript / tab read)
    })
    const t0 = Date.now()
    setTimeout(() => ctl.abort(), 25)
    await assert.rejects(() => raceWithAbort(hung, ctl.signal), (err) => err instanceof RunAbortedError && isAbortLikeError(err))
    const elapsed = Date.now() - t0
    assert.ok(elapsed < 250, `Expected immediate abort (<250 ms), took ${elapsed} ms`)
  })

  await test('raceNullableWithAbort returns null immediately on Stop without throwing', async () => {
    const ctl = new AbortController()
    const hung = new Promise<{ ok: boolean } | null>(() => undefined)
    const t0 = Date.now()
    setTimeout(() => ctl.abort(), 20)
    const res = await raceNullableWithAbort(hung, ctl.signal)
    assert.equal(res, null)
    assert.ok(Date.now() - t0 < 250)
  })

  await test('settleScanningStatus never leaves mission stuck in scanning (Checking…)', () => {
    const abortedMission = makeMission('scanning')
    assert.equal(settleScanningStatus(abortedMission, true), true)
    assert.equal(abortedMission.status, 'stopped')
    assert.equal(abortedMission.currentItemId, null)

    const completedScan = makeMission('scanning')
    assert.equal(settleScanningStatus(completedScan, false), true)
    assert.equal(completedScan.status, 'awaiting-approval')

    const alreadyDone = makeMission('completed')
    assert.equal(settleScanningStatus(alreadyDone, true), false)
    assert.equal(alreadyDone.status, 'completed')
  })

  await test('stopMissionImmediately marks scanning/running/paused as stopped', () => {
    for (const s of ['scanning', 'running', 'paused'] as const) {
      const m = makeMission(s)
      assert.equal(stopMissionImmediately(m), true)
      assert.equal(m.status, 'stopped')
      assert.equal(m.currentItemId, null)
    }
    const idle = makeMission('awaiting-approval')
    assert.equal(stopMissionImmediately(idle), false)
    assert.equal(idle.status, 'awaiting-approval')
  })

  await test('waitUntilSignedIn wakes immediately when sign-in event fires (no Pause/Resume needed)', async () => {
    const ctl = new AbortController()
    let signedIn = false
    let fireWake: (() => void) | null = null
    const t0 = Date.now()
    setTimeout(() => {
      signedIn = true
      fireWake?.()
    }, 35)
    const outcome = await waitUntilSignedIn({
      signal: ctl.signal,
      pollMs: 5000,
      subscribeWake: (onWake) => {
        fireWake = onWake
        return () => {
          fireWake = null
        }
      },
      probe: async () => signedIn
    })
    assert.equal(outcome, 'signed-in')
    assert.ok(Date.now() - t0 < 500, 'Expected wake before 5 s poll interval')
  })

  await test('waitUntilSignedIn aborts immediately when Stop is pressed during sign-in wait', async () => {
    const ctl = new AbortController()
    const t0 = Date.now()
    setTimeout(() => ctl.abort(), 30)
    const outcome = await waitUntilSignedIn({
      signal: ctl.signal,
      pollMs: 5000,
      probe: async () => false
    })
    assert.equal(outcome, 'aborted')
    assert.ok(Date.now() - t0 < 300)
  })

  console.log(`PASS (${passed} checks)`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})

