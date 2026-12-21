import { app, shell } from 'electron'
import { harvestInstructorContactsForCourses } from '../portal/course/instructor-contacts'
import { applyEmailSweepToMission, extractEmailAssignmentsAndUpdates, readMatchingEmailThreads } from '../portal/course/email-sweep'
import { openEmbeddedToolTab, scoutThroughEmbeddedTool } from '../portal/fallback/embedded-tool-follow'
import { decideEmbeddedToolForScout } from '../portal/fallback/embedded-frames'
import { courseSourceFor, courseUrlFromItems } from '../portal/course/course-context'
import { loadWithOneRetry, stopLoadFailed, uncheckedClassAlert, type ClassDueResult } from '../portal/mission/course-due'
import { gateReadingWalkAddress, gateReadingWalkClick, gateReadingWalkControl, navControlDescription, resolveReloadedNavElement } from '../portal/safety/persist-gate'
import { isAbortLikeError, raceNullableWithAbort, settleScanningStatus } from '../portal/mission/run-control'
import { type AutoFillState, type CourseMapEntry, type CourseWorkLocation, type DiscoveredClassCandidate, type PortalMissionPlan, type PortalPacingMode } from '@copilot/shared'
import { captureBrowserUniversalActionMap, captureExternalPortalScout, clickAndFollowNewTab, clickBrowserNavElement, closeBrowserTab, detectActiveBrowserTab, findMatchingOpenBrowserTab, listBrowserWindowTabs, navigateBrowserTabAndWait, openNewBrowserTab, type BrowserTabTarget } from '../browser-dom'
import { isUsableCourseWorkUrl } from '../portal/course-model/route-store'
import { redactUrlForTrace } from '../flight-recorder'
import { analyzeCourseWorkspace, decideDiscoveryTargets, decideExternalLaunchStep, detectExternalToolFromSyllabus, extractCoursesFromActionMap, isLoginWallSnapshot, looksLikePortalDashboard, mergeMissionPlans, scoutPortalDashboard, type DiscoveredCourseLink, type PortalScoutSnapshot } from '../portal-autopilot'
import { formatWaitDuration } from '../rate-limit'
import type { CourseDueReader, SweepContext } from './contexts'
import { delay, describeError, shortHudError } from './helpers'

export class SweepRunner {
  constructor(
    private readonly ctx: SweepContext,
    private readonly courseDue: CourseDueReader
  ) {}

  protected async reachAndScoutExternalPlatform(params: {
    baseTab: BrowserTabTarget
    portalDomain: string
    courseName: string
    expectedPlatform: string
    startUrl: string
    apiKey: string
    model: string
    pacingMode: PortalPacingMode
    signal: AbortSignal
    progressLabel: string
    maxHops?: number
  }): Promise<{
    baseTab: BrowserTabTarget
    plan: PortalMissionPlan | null
    reachedUrl: string
    loginNeeded: boolean
    fromOpenTab: boolean
    /** The stop ended on a failed load (judged from outcomes, portal/mission/course-due.ts `stopLoadFailed`). */
    loadFailed?: boolean
  }> {
    const EXTERNAL_DEST_BUDGET_MS = 45_000
    const destDeadline = Date.now() + EXTERNAL_DEST_BUDGET_MS
    const hopLimit = Math.max(1, Math.min(6, params.maxHops ?? 5))

    // 1) Check if the student ALREADY has this external platform open in another Chrome/Safari tab
    const openMatch = await raceNullableWithAbort(
      findMatchingOpenBrowserTab(params.baseTab, {
        workUrl: params.startUrl,
        workLabel: params.expectedPlatform,
        excludePortalDomain: params.portalDomain
      }),
      params.signal
    )
    if (openMatch && !params.signal.aborted) {
      const openCap = await raceNullableWithAbort(captureExternalPortalScout(openMatch), params.signal)
      if (openCap && !isLoginWallSnapshot(openCap.scout)) {
        this.ctx.log(
          'info',
          `[External] ${params.courseName}: reading already-open tab "${openCap.scout.title || openMatch.url}"`
        )
        const openPlan = await scoutPortalDashboard({
          apiKey: params.apiKey,
          backupApiKey: this.ctx.getBackupKey(),
          model: params.model,
          scout: openCap.scout,
          sourceName: `${params.courseName} · ${params.expectedPlatform}`,
          writingVoice: this.ctx.voiceStore.getProfile(),
          pacingMode: params.pacingMode,
          missionId: this.ctx.nextMissionId++,
          signal: params.signal,
          onRateLimitWait: (sec) => {
            this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.ctx.emitPause(sec, `${params.progressLabel} · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
          }
        })
        for (const item of openPlan.items) {
          if (!item.course || item.course.toLowerCase() === 'general') item.course = params.courseName
        }
        // Only trust the already-open tab shortcut if it actually yielded tasks/alerts OR we have
        // no course launch URL to follow. If an open tab returned 0 items (e.g. stale landing or
        // expired session page), fall through and follow the real LTI launch URL!
        if (openPlan.items.length > 0 || !params.startUrl) {
          return {
            baseTab: params.baseTab,
            plan: openPlan,
            reachedUrl: openCap.scout.url,
            loginNeeded: false,
            fromOpenTab: true
          }
        }
        this.ctx.log(
          'info',
          `[External] ${params.courseName}: open tab "${openCap.scout.title || openMatch.url}" had 0 items — following course LTI launch instead.`
        )
      }
    }

    // 2) Navigate baseTab to the wrapper/launch URL if needed
    let baseTab = params.baseTab
    if (params.startUrl && baseTab.url.split('#')[0] !== params.startUrl.split('#')[0]) {
      const nav = await navigateBrowserTabAndWait(baseTab, params.startUrl, params.signal, 10_000)
      if (!nav || params.signal.aborted) {
        return { baseTab, plan: null, reachedUrl: params.startUrl, loginNeeded: false, fromOpenTab: false, loadFailed: !nav }
      }
      baseTab = nav
    }

    // 3) Up to 6 universal launch hops across LTI airlocks, VitalSource wrappers, publisher course hubs & new tabs
    let activeExternalTab: BrowserTabTarget = baseTab
    const spawnedTabs: BrowserTabTarget[] = []
    let finalScout: PortalScoutSnapshot | null = null
    let loginNeeded = false

    const sleepMs = async (ms: number): Promise<void> => {
      await new Promise<void>((r) => {
        if (params.signal.aborted) return r()
        const onAbort = (): void => {
          clearTimeout(t)
          r()
        }
        const t = setTimeout(() => {
          params.signal.removeEventListener('abort', onAbort)
          r()
        }, ms)
        params.signal.addEventListener('abort', onAbort, { once: true })
      })
    }

    const captureWithRetry = async (
      tab: BrowserTabTarget
    ): Promise<{ target: BrowserTabTarget; scout: PortalScoutSnapshot } | null> => {
      if (params.signal.aborted) return null
      let cap = await raceNullableWithAbort(captureExternalPortalScout(tab), params.signal)
      if (!cap && !params.signal.aborted) {
        await sleepMs(1400)
        if (!params.signal.aborted) cap = await raceNullableWithAbort(captureExternalPortalScout(tab), params.signal)
      }
      if (cap && !params.signal.aborted) {
        const txt = (cap.scout.pageText || '').replace(/\[[A-Z\s&-]+\]/g, '').trim()
        const looksSparselyHydrated =
          txt.length < 280 ||
          /\b(loading|redirecting|please wait|launching)\b/i.test(txt.slice(0, 220))
        if (looksSparselyHydrated) {
          await sleepMs(2200)
          if (!params.signal.aborted) {
            const refreshed = await raceNullableWithAbort(captureExternalPortalScout(cap.target), params.signal)
            if (refreshed) cap = refreshed
          }
        }
      }
      return cap
    }

    const followedEmbedded = new Set<string>()
    let freeEmbeddedHops = 0
    for (let hop = 0; hop < hopLimit; hop++) {
      if (params.signal.aborted || Date.now() > destDeadline) break
      const cap = await captureWithRetry(activeExternalTab)
      if (!cap) {
        this.ctx.log(
          'warn',
          `[External] ${params.courseName}: hop ${hop + 1} could not read tab ${redactUrlForTrace(activeExternalTab.url)}`
        )
        break
      }
      activeExternalTab = cap.target
      finalScout = cap.scout
      // The browser's own error page or an empty document: nothing to decide on, nothing to scout
      if (stopLoadFailed({ navigated: true, scout: cap.scout }).failed) break

      if (isLoginWallSnapshot(cap.scout)) {
        this.ctx.log(
          'warn',
          `[External] ${params.courseName}: hop ${hop + 1} sign-in wall at ${redactUrlForTrace(cap.scout.url)}`
        )
        loginNeeded = true
        break
      }

      // A page that only wraps an embedded external tool (e.g. an LTI frame in a shadow root): open the
      // tool's own address in its own tab and keep scouting there (portal/fallback/embedded-frames.ts).
      const embedded = decideEmbeddedToolForScout(cap.scout, followedEmbedded)
      const toolTab = embedded.follow
        ? await openEmbeddedToolTab(activeExternalTab, embedded, params.signal, followedEmbedded)
        : null
      if (toolTab) {
        spawnedTabs.push(toolTab)
        activeExternalTab = toolTab
        // Following an embedded LTI frame (e.g. LMS content page -> Cengage/WebAssign frame)
        // is an automatic wrapper handoff, not a user click — don't burn a navigation hop (up to 2).
        if (freeEmbeddedHops < 2) {
          freeEmbeddedHops += 1
          hop -= 1
        }
        this.ctx.log('info', `[External] ${params.courseName}: hop ${hop + 1} opened embedded tool in its own tab — ${embedded.reason}`)
        continue
      }

      const actionMap = await raceNullableWithAbort(captureBrowserUniversalActionMap(activeExternalTab), params.signal)
      if (params.signal.aborted) break
      const decision = await decideExternalLaunchStep({
        apiKey: params.apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: params.model,
        courseName: params.courseName,
        expectedPlatform: params.expectedPlatform,
        portalDomain: params.portalDomain,
        scout: cap.scout,
        actionMap,
        signal: params.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec, `${params.progressLabel} · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
        }
      })

      if (decision.action === 'ready') {
        this.ctx.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} ready on ${redactUrlForTrace(cap.scout.url)} (${cap.scout.pageText.length} chars, ${cap.scout.links.length} links)`
        )
        break
      }
      if (decision.action === 'login-needed') {
        this.ctx.log(
          'warn',
          `[External] ${params.courseName}: hop ${hop + 1} login-needed on ${redactUrlForTrace(cap.scout.url)} (${decision.reason})`
        )
        loginNeeded = true
        break
      }
      if (decision.action === 'stop') {
        this.ctx.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} stopped on ${redactUrlForTrace(cap.scout.url)} (${decision.reason}; ${cap.scout.pageText.length} chars, ${cap.scout.links.length} links)`
        )
        break
      }

      if (decision.action === 'click' && decision.elementId) {
        // Persist gate: this walk only reads, so it is held to the strictest mode whatever the
        // student chose for tasks. The model's pick is never the last word on what is clicked.
        const pickedEl = actionMap?.elements.find((e) => e.id === decision.elementId)
        const gate = gateReadingWalkClick(pickedEl, { path: 'sweep', stage: 'external-launch' })
        if (!gate.allowed) {
          this.ctx.log('warn', `[External] ${params.courseName}: hop ${hop + 1} ${gate.reason}`)
          this.ctx.flightRecorder.record('click_blocked', { stage: 'external-launch', label: (pickedEl?.label || '').slice(0, 60), effect: gate.effect })
          break
        }
        const clk = await clickAndFollowNewTab(activeExternalTab, decision.elementId, params.signal, gate.ticket!)
        if (!clk.ok) {
          this.ctx.log(
            'warn',
            `[External] ${params.courseName}: hop ${hop + 1} click "${decision.elementId}" did not complete`
          )
          break
        }
        if (clk.openedNewTab) {
          spawnedTabs.push(clk.target)
          activeExternalTab = clk.target
        } else {
          activeExternalTab = clk.target
          if (activeExternalTab.tabId === baseTab.tabId) baseTab = activeExternalTab
        }
        this.ctx.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} clicked "${clk.label || decision.elementId}"${
            clk.openedNewTab ? ` → followed new tab (${redactUrlForTrace(clk.target.url)})` : ''
          }`
        )
        continue
      }

      if (decision.action === 'open-url' && decision.url) {
        const gate = gateReadingWalkAddress(decision.url, { path: 'sweep' })
        if (!gate.allowed) {
          this.ctx.log('warn', `[External] ${params.courseName}: hop ${hop + 1} not opening ${redactUrlForTrace(decision.url)} — ${gate.reason}`)
          this.ctx.flightRecorder.record('click_blocked', { stage: 'external-launch', label: 'address', effect: gate.effect })
          break
        }
        const nav = await navigateBrowserTabAndWait(activeExternalTab, decision.url, params.signal, 12_000)
        if (!nav) break
        activeExternalTab = nav
        if (activeExternalTab.tabId === baseTab.tabId) baseTab = activeExternalTab
        this.ctx.log(
          'info',
          `[External] ${params.courseName}: hop ${hop + 1} opened ${redactUrlForTrace(decision.url)}`
        )
        continue
      }
      break
    }

    // Re-capture final page after last hop if needed
    if (!loginNeeded && !params.signal.aborted) {
      const cap = await captureWithRetry(activeExternalTab)
      if (cap) {
        activeExternalTab = cap.target
        finalScout = cap.scout
        if (isLoginWallSnapshot(cap.scout)) loginNeeded = true
      }
    }

    let plan: PortalMissionPlan | null = null
    const loadFailed = !loginNeeded && !params.signal.aborted && stopLoadFailed({ navigated: true, scout: finalScout }).failed
    if (loadFailed) {
      this.ctx.log('warn', `[External] ${params.courseName}: the page did not load (${redactUrlForTrace(finalScout?.url || activeExternalTab.url)})`)
    }
    if (finalScout && !loginNeeded && !loadFailed && !params.signal.aborted) {
      plan = await scoutPortalDashboard({
        apiKey: params.apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: params.model,
        scout: finalScout,
        sourceName: `${params.courseName} · ${params.expectedPlatform}`,
        writingVoice: this.ctx.voiceStore.getProfile(),
        pacingMode: params.pacingMode,
        missionId: this.ctx.nextMissionId++,
        signal: params.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec, `${params.progressLabel} · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
        }
      })

      // Late SPA hydration safety net: if an external platform returned 0 items on first read,
      // wait briefly for XHR/React assignment rows to finish rendering and re-scout once if DOM grew.
      if (plan.items.length === 0 && !params.signal.aborted) {
        const prevLen = finalScout.pageText.length
        await sleepMs(3000)
        if (!params.signal.aborted) {
          const lateCap = await captureExternalPortalScout(activeExternalTab)
          if (lateCap && !isLoginWallSnapshot(lateCap.scout) && lateCap.scout.pageText.length > prevLen + 120) {
            activeExternalTab = lateCap.target
            finalScout = lateCap.scout
            this.ctx.log(
              'info',
              `[External] ${params.courseName}: late SPA content arrived (${prevLen} → ${lateCap.scout.pageText.length} chars) — re-scanning…`
            )
            plan = await scoutPortalDashboard({
              apiKey: params.apiKey,
              backupApiKey: this.ctx.getBackupKey(),
              model: params.model,
              scout: finalScout,
              sourceName: `${params.courseName} · ${params.expectedPlatform}`,
              writingVoice: this.ctx.voiceStore.getProfile(),
              pacingMode: params.pacingMode,
              missionId: this.ctx.nextMissionId++,
              signal: params.signal
            })
          }
        }
      }

      for (const item of plan.items) {
        if (!item.course || item.course.toLowerCase() === 'general') item.course = params.courseName
      }
      this.ctx.log(
        'info',
        `[External] ${params.courseName}: scouted ${plan.items.length} item(s) on ${redactUrlForTrace(finalScout.url)}`
      )
    }

    // Close temporary spawned LTI tabs cleanly when finished (leave open if sign-in is needed so user can log in!)
    if (!loginNeeded && spawnedTabs.length > 0) {
      for (const tmpTab of spawnedTabs) {
        await closeBrowserTab(tmpTab)
      }
    }

    return {
      baseTab,
      plan,
      reachedUrl: finalScout?.url || params.startUrl,
      loginNeeded,
      fromOpenTab: false,
      loadFailed
    }
  }

  /**
   * Inspect ONE course inside the locked real browser tab:
   * - Opens the course URL
   * - Uses Universal analyzeCourseWorkspace (zero hardcoded vendors) to spot native tabs OR external LTI tools (Cengage, WebAssign, Pearson, etc.)
   * - Follows 1 hop if needed to reach the real assignment list or external platform
   * - Saves the learned destination to RouteStore & returns any harvested assignments
   */
  protected async inspectSingleCourseInTab(params: {
    tabTarget: BrowserTabTarget
    courseName: string
    courseUrl: string
    portalDomain: string
    apiKey: string
    model: string
    pacingMode: PortalPacingMode
    signal: AbortSignal
    progressLabel?: string
  }): Promise<{
    tabTarget: BrowserTabTarget
    entry: CourseMapEntry
    plan: PortalMissionPlan | null
  }> {
    let activeTarget = params.tabTarget
    const stepLabel = params.progressLabel || `Inspecting ${params.courseName}`

    if (params.courseUrl && activeTarget.url.split('#')[0] !== params.courseUrl.split('#')[0]) {
      const nav = await navigateBrowserTabAndWait(activeTarget, params.courseUrl, params.signal)
      if (!nav || params.signal.aborted) {
        const fallback = this.ctx.courseModel.routes.upsert({
          name: params.courseName,
          portalDomain: params.portalDomain,
          courseUrl: params.courseUrl,
          location: 'unknown',
          workUrl: params.courseUrl,
          workLabel: 'Could not open'
        })
        return { tabTarget: activeTarget, entry: fallback, plan: null }
      }
      activeTarget = nav
    }

    const firstCap = await captureExternalPortalScout(activeTarget)
    if (!firstCap || params.signal.aborted) {
      const fallback = this.ctx.courseModel.routes.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'unknown',
        workUrl: params.courseUrl,
        workLabel: 'Course Page'
      })
      return { tabTarget: activeTarget, entry: fallback, plan: null }
    }
    activeTarget = firstCap.target

    if (isLoginWallSnapshot(firstCap.scout)) {
      const entry = this.ctx.courseModel.routes.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'external',
        workUrl: firstCap.scout.url,
        workLabel: this.ctx.getHostname(firstCap.scout.url) || 'External Login',
        enabled: true,
        needsSignIn: true,
        notes: 'Sign in once on this site in Chrome/Safari so the app can read your assignments.'
      })
      return { tabTarget: activeTarget, entry, plan: null }
    }

    const actionMap = await captureBrowserUniversalActionMap(activeTarget)
    const analysis = await analyzeCourseWorkspace({
      apiKey: params.apiKey,
      backupApiKey: this.ctx.getBackupKey(),
      model: params.model,
      courseName: params.courseName,
      scout: firstCap.scout,
      actionMap,
      portalDomain: params.portalDomain,
      signal: params.signal,
      onRateLimitWait: (sec) => {
        this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
        this.ctx.emitPause(sec, `${stepLabel} · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
      }
    })

    let finalScout = firstCap.scout
    if (analysis.needsFollowUp && !params.signal.aborted) {
      if (analysis.workUrl && analysis.workUrl.split('#')[0] !== firstCap.scout.url.split('#')[0]) {
        const addrGate = gateReadingWalkAddress(analysis.workUrl, { path: 'sweep' })
        if (!addrGate.allowed) {
          this.ctx.log('warn', `[CourseMap] ${params.courseName}: not opening ${redactUrlForTrace(analysis.workUrl)} — ${addrGate.reason}`)
          this.ctx.flightRecorder.record('click_blocked', { stage: 'course-inspect', label: 'address', effect: addrGate.effect })
        } else {
          const nav = await navigateBrowserTabAndWait(activeTarget, analysis.workUrl, params.signal)
          if (nav) {
            activeTarget = nav
            const secondCap = await captureExternalPortalScout(activeTarget)
            if (secondCap) {
              activeTarget = secondCap.target
              finalScout = secondCap.scout
            }
          }
        }
      } else if (analysis.nextClickElementId) {
        const pickedEl = actionMap?.elements.find((e) => e.id === analysis.nextClickElementId)
        const clkGate = gateReadingWalkClick(pickedEl, { path: 'sweep', stage: 'course-inspect' })
        if (!clkGate.allowed) {
          this.ctx.log('warn', `[CourseMap] ${params.courseName}: ${clkGate.reason}`)
          this.ctx.flightRecorder.record('click_blocked', { stage: 'course-inspect', label: (pickedEl?.label || '').slice(0, 60), effect: clkGate.effect })
        } else {
          const clk = await clickBrowserNavElement(activeTarget, pickedEl!.id, params.signal, clkGate.ticket!)
          if (clk.ok) {
            activeTarget = { ...activeTarget, url: clk.url }
            await delay(900, params.signal)
            const secondCap = await captureExternalPortalScout(activeTarget)
            if (secondCap) {
              activeTarget = secondCap.target
              finalScout = secondCap.scout
            }
          }
        }
      }
    }

    const finalHost = this.ctx.getHostname(finalScout.url)
    const resolvedLocation: CourseWorkLocation =
      analysis.location === 'in-person' || analysis.location === 'email'
        ? analysis.location
        : params.portalDomain && finalHost && finalHost !== params.portalDomain
          ? 'external'
          : analysis.location

    if (isLoginWallSnapshot(finalScout)) {
      const entry = this.ctx.courseModel.routes.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'external',
        workUrl: finalScout.url,
        workLabel: analysis.workLabel || finalHost || 'External Platform',
        enabled: true,
        needsSignIn: true,
        notes: 'Sign in once on this external platform in Chrome/Safari to sync assignments.'
      })
      return { tabTarget: activeTarget, entry, plan: null }
    }

    if (resolvedLocation === 'in-person') {
      const entry = this.ctx.courseModel.routes.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'in-person',
        workUrl: '',
        workLabel: analysis.workLabel || 'In-Person Only',
        enabled: false,
        notes: analysis.notes || 'No online homework detected.',
        lastCheckedAt: Date.now(),
        lastFoundCount: 0
      })
      return { tabTarget: activeTarget, entry, plan: null }
    }

    // If this class hosts homework on an EXTERNAL platform (e.g. WebAssign Cengage, Pearson, VitalSource),
    // automatically cross LTI airlocks / new browser tabs OR read an already-open tab!
    if (resolvedLocation === 'external' && !params.signal.aborted) {
      const extLabel = analysis.workLabel || finalHost || 'External Platform'
      const extStartUrl = analysis.workUrl || finalScout.url
      const extRes = await this.reachAndScoutExternalPlatform({
        baseTab: activeTarget,
        portalDomain: params.portalDomain,
        courseName: params.courseName,
        expectedPlatform: extLabel,
        startUrl: extStartUrl,
        apiKey: params.apiKey,
        model: params.model,
        pacingMode: params.pacingMode,
        signal: params.signal,
        progressLabel: stepLabel
      })
      activeTarget = extRes.baseTab
      let mergedExtPlan = extRes.plan

      // If this class ALSO has a portal Assignments tab alongside the external tool, check it too!
      if (
        analysis.secondaryWorkUrl &&
        !params.signal.aborted &&
        analysis.secondaryWorkUrl.split('#')[0] !== extRes.reachedUrl.split('#')[0]
      ) {
        const secNav = await navigateBrowserTabAndWait(activeTarget, analysis.secondaryWorkUrl, params.signal, 9000)
        if (secNav && !params.signal.aborted) {
          activeTarget = secNav
          const secCap = await captureExternalPortalScout(activeTarget)
          if (secCap && !isLoginWallSnapshot(secCap.scout)) {
            activeTarget = secCap.target
            const secPlan = await scoutPortalDashboard({
              apiKey: params.apiKey,
              backupApiKey: this.ctx.getBackupKey(),
              model: params.model,
              scout: secCap.scout,
              sourceName: `${params.courseName} · Portal`,
              writingVoice: this.ctx.voiceStore.getProfile(),
              pacingMode: params.pacingMode,
              missionId: this.ctx.nextMissionId++,
              signal: params.signal
            })
            for (const item of secPlan.items) {
              if (!item.course || item.course.toLowerCase() === 'general') item.course = params.courseName
            }
            if (secPlan.items.length > 0) {
              mergedExtPlan = mergedExtPlan ? mergeMissionPlans(mergedExtPlan, secPlan) : secPlan
            }
          }
        }
      }

      const extTasks = mergedExtPlan?.items.filter((i) => i.bucket === 'task').length ?? 0
      const extAlerts = mergedExtPlan?.items.filter((i) => i.bucket !== 'task').length ?? 0
      const reachedHost = this.ctx.getHostname(extRes.reachedUrl)
      // Keep the real external URL only if we crossed off the portal domain, did NOT hit a login/logout wall,
      // and actually found work; otherwise preserve the course's LTI launch URL so future sweeps re-authenticate cleanly!
      const savedUrl =
        !extRes.loginNeeded &&
        reachedHost &&
        reachedHost !== params.portalDomain &&
        !this.ctx.isStaleAuthUrl(extRes.reachedUrl) &&
        (mergedExtPlan?.items.length ?? 0) > 0
          ? extRes.reachedUrl
          : extStartUrl

      this.ctx.log(
        'info',
        `[Map] ${params.courseName} → ${extLabel}${extRes.fromOpenTab ? ' (open tab)' : ''} (${extTasks} assignment(s), ${extAlerts} alert(s))`
      )

      const entry = this.ctx.courseModel.routes.upsert({
        name: params.courseName,
        portalDomain: params.portalDomain,
        courseUrl: params.courseUrl,
        location: 'external',
        workUrl: savedUrl,
        workLabel: extLabel,
        enabled: true,
        notes: extRes.loginNeeded
          ? `Sign in once on ${extLabel} in Chrome/Safari — the app will read it the next time it checks for new work.`
          : extRes.fromOpenTab
            ? `Synced directly from your open ${extLabel} tab.`
            : analysis.notes,
        lastCheckedAt: Date.now(),
        lastFoundCount: mergedExtPlan?.items.length ?? 0
      })

      return { tabTarget: activeTarget, entry, plan: mergedExtPlan }
    }

    // If we landed on the course's Syllabus page directly, run the Syllabus "Tool Radar" FIRST
    // (never treat a syllabus page itself as a live assignment queue!)
    const landedOnSyllabus = Boolean(
      analysis.syllabusUrl &&
        finalScout.url.split('#')[0] === analysis.syllabusUrl.split('#')[0]
    )
    if (landedOnSyllabus && !params.signal.aborted) {
      const radar = await detectExternalToolFromSyllabus({
        apiKey: params.apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: params.model,
        courseName: params.courseName,
        portalDomain: params.portalDomain,
        scout: finalScout,
        signal: params.signal
      })
      if (radar.hasExternalTool) {
        this.ctx.log(
          'info',
          `[Syllabus Radar] ${params.courseName} uses external platform: ${radar.platformName}`
        )
        const extRes = await this.reachAndScoutExternalPlatform({
          baseTab: activeTarget,
          portalDomain: params.portalDomain,
          courseName: params.courseName,
          expectedPlatform: radar.platformName,
          startUrl: radar.externalUrl || params.courseUrl,
          apiKey: params.apiKey,
          model: params.model,
          pacingMode: params.pacingMode,
          signal: params.signal,
          progressLabel: stepLabel
        })
        activeTarget = extRes.baseTab
        const safeWorkUrl =
          !extRes.loginNeeded &&
          extRes.reachedUrl &&
          !this.ctx.isStaleAuthUrl(extRes.reachedUrl) &&
          (extRes.plan?.items.length ?? 0) > 0
            ? extRes.reachedUrl
            : radar.externalUrl || params.courseUrl
        const entry = this.ctx.courseModel.routes.upsert({
          name: params.courseName,
          portalDomain: params.portalDomain,
          courseUrl: params.courseUrl,
          location: 'external',
          workUrl: safeWorkUrl,
          workLabel: radar.platformName,
          enabled: true,
          notes:
            radar.note ||
            `Detected ${radar.platformName} in syllabus — open it in Chrome or click Link Tab.`,
          lastCheckedAt: Date.now(),
          lastFoundCount: extRes.plan?.items.length ?? 0
        })
        return { tabTarget: activeTarget, entry, plan: extRes.plan }
      }
    }

    // Scout any open assignments on the primary destination page!
    let subPlan = await scoutPortalDashboard({
      apiKey: params.apiKey,
      backupApiKey: this.ctx.getBackupKey(),
      model: params.model,
      scout: finalScout,
      sourceName: `${params.courseName} · ${analysis.workLabel || finalHost || 'Course'}`,
      writingVoice: this.ctx.voiceStore.getProfile(),
      pacingMode: params.pacingMode,
      missionId: this.ctx.nextMissionId++,
      signal: params.signal,
      onRateLimitWait: (sec) => {
        this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
        this.ctx.emitPause(sec, `${stepLabel} · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
      }
    })

    // Also check secondary coursework tab (e.g. Quizzes or Content/External Tool alongside Assignments)
    if (
      analysis.secondaryWorkUrl &&
      !params.signal.aborted &&
      analysis.secondaryWorkUrl.split('#')[0] !== finalScout.url.split('#')[0]
    ) {
      const secNav = await navigateBrowserTabAndWait(activeTarget, analysis.secondaryWorkUrl, params.signal, 9000)
      if (secNav && !params.signal.aborted) {
        activeTarget = secNav
        const secCap = await captureExternalPortalScout(activeTarget)
        if (secCap && !isLoginWallSnapshot(secCap.scout)) {
          activeTarget = secCap.target
          const secPlan = await scoutPortalDashboard({
            apiKey: params.apiKey,
            backupApiKey: this.ctx.getBackupKey(),
            model: params.model,
            scout: secCap.scout,
            sourceName: `${params.courseName} · Secondary`,
            writingVoice: this.ctx.voiceStore.getProfile(),
            pacingMode: params.pacingMode,
            missionId: this.ctx.nextMissionId++,
            signal: params.signal
          })
          if (secPlan.items.length > 0) {
            subPlan = mergeMissionPlans(subPlan, secPlan)
            // If primary tab had 0 items and secondary had items, remember the productive secondary URL!
            if (subPlan.items.length === secPlan.items.length) {
              finalScout = secCap.scout
            }
          }
        }
      }
    }

    // Syllabus "Tool Radar" fallback: if a portal class returned 0 tasks, check its Syllabus ONCE
    // purely to see if homework lives on an external platform (never trusting static syllabus dates!).
    if (
      subPlan.items.filter((i) => i.bucket === 'task').length === 0 &&
      analysis.syllabusUrl &&
      !params.signal.aborted
    ) {
      const sylNav = await navigateBrowserTabAndWait(activeTarget, analysis.syllabusUrl, params.signal, 9000)
      if (sylNav && !params.signal.aborted) {
        activeTarget = sylNav
        const sylCap = await captureExternalPortalScout(activeTarget)
        if (sylCap && !isLoginWallSnapshot(sylCap.scout)) {
          activeTarget = sylCap.target
          const radar = await detectExternalToolFromSyllabus({
            apiKey: params.apiKey,
            backupApiKey: this.ctx.getBackupKey(),
            model: params.model,
            courseName: params.courseName,
            portalDomain: params.portalDomain,
            scout: sylCap.scout,
            signal: params.signal
          })
          if (radar.hasExternalTool) {
            this.ctx.log(
              'info',
              `[Syllabus Radar] ${params.courseName} uses external platform: ${radar.platformName}`
            )
            const extRes = await this.reachAndScoutExternalPlatform({
              baseTab: activeTarget,
              portalDomain: params.portalDomain,
              courseName: params.courseName,
              expectedPlatform: radar.platformName,
              startUrl: radar.externalUrl || params.courseUrl,
              apiKey: params.apiKey,
              model: params.model,
              pacingMode: params.pacingMode,
              signal: params.signal,
              progressLabel: stepLabel
            })
            activeTarget = extRes.baseTab
            if (extRes.plan && extRes.plan.items.length > 0) {
              subPlan = mergeMissionPlans(subPlan, extRes.plan)
            }
            const safeWorkUrl =
              !extRes.loginNeeded &&
              extRes.reachedUrl &&
              !this.ctx.isStaleAuthUrl(extRes.reachedUrl) &&
              (extRes.plan?.items.length ?? 0) > 0
                ? extRes.reachedUrl
                : radar.externalUrl || params.courseUrl
            const entry = this.ctx.courseModel.routes.upsert({
              name: params.courseName,
              portalDomain: params.portalDomain,
              courseUrl: params.courseUrl,
              location: 'external',
              workUrl: safeWorkUrl,
              workLabel: radar.platformName,
              enabled: true,
              notes:
                radar.note ||
                `Detected ${radar.platformName} in syllabus — open it in Chrome or click Link Tab.`,
              lastCheckedAt: Date.now(),
              lastFoundCount: subPlan.items.length
            })
            return { tabTarget: activeTarget, entry, plan: subPlan }
          }
        }
      }
    }

    // Ensure items found inside a course page carry the course name if the page omitted it
    for (const item of subPlan.items) {
      if (!item.course || item.course.toLowerCase() === 'general') {
        item.course = params.courseName
      }
    }

    const foundTasks = subPlan.items.filter((i) => i.bucket === 'task').length
    const foundAlerts = subPlan.items.filter((i) => i.bucket !== 'task').length
    this.ctx.log(
      'info',
      `[Map] ${params.courseName} → ${analysis.workLabel || finalHost || 'Course Page'} (${foundTasks} assignment(s), ${foundAlerts} alert(s))`
    )

    const workUrl = analysis.workUrl || finalScout.url
    if (subPlan.items.length > 0 && workUrl) {
      this.ctx.courseModel.portals.recordProductiveRoute(
        params.courseUrl || finalScout.url,
        workUrl,
        `${params.courseName} (${analysis.workLabel})`,
        subPlan.items.length
      )
    }

    const entry = this.ctx.courseModel.routes.upsert({
      name: params.courseName,
      portalDomain: params.portalDomain,
      courseUrl: params.courseUrl,
      location: resolvedLocation,
      workUrl,
      workLabel: analysis.workLabel || finalHost || 'Course Page',
      enabled: true,
      notes: analysis.notes,
      lastCheckedAt: Date.now(),
      lastFoundCount: subPlan.items.length
    })

    return { tabTarget: activeTarget, entry, plan: subPlan }
  }

  /**
   * Step 1 of "Map My Classes": Fast 2-second class discovery pass.
   * Lists every class found on the student's school portal tagged as active / past / future
   * so the user can confirm their exact current-semester classes BEFORE we scrape anything.
   */
  async discoverClasses(): Promise<{
    ok: boolean
    portalTitle?: string
    portalUrl?: string
    candidates: DiscoveredClassCandidate[]
    error?: string
  }> {
    if (this.ctx.run) {
      return { ok: false, candidates: [], error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return { ok: false, candidates: [], error: 'Add an API key under Settings first.' }
    }

    const settings = this.ctx.store.getSettings()
    const run = new AbortController()
    this.ctx.run = run
    this.ctx.registerAbortKey()

    try {
      this.ctx.setStatus('capturing')
      this.ctx.emitHud('Finding classes…', 'working')
      this.ctx.position.startSweep()
      this.ctx.emitOverlay(
        'reading',
        'Finding your current classes…',
        'Checking dashboard for active semester courses',
        0,
        0,
        true,
        undefined,
        undefined,
        { step: 'finding-work', item: 'Your portal’s home page' }
      )

      const appStart = await this.ctx.appBrowserStart(run.signal, 'Finding classes')
      if (appStart && 'error' in appStart) return { ok: false, candidates: [], error: appStart.error }
      const captured = appStart ? await captureExternalPortalScout(appStart.tab) : await captureExternalPortalScout()
      if (!captured) {
        const msg = this.ctx.noPortalPage('Finding classes', 'portal home screen', appStart ? appStart.tab : null)
        return { ok: false, candidates: [], error: msg }
      }

      const activeTab = captured.target
      this.ctx.missionTabTarget = activeTab
      if (/^https?:\/\//i.test(captured.scout.url) && !isLoginWallSnapshot(captured.scout)) {
        this.ctx.store.update({ portalHomeUrl: captured.scout.url })
      }
      const actionMap = await captureBrowserUniversalActionMap(activeTab)

      this.ctx.setStatus('thinking')
      const inv = await extractCoursesFromActionMap({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        scout: captured.scout,
        actionMap,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec, `Finding classes · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
        }
      })

      const candidates: DiscoveredClassCandidate[] = inv.courses.map((c) => {
        const existing = this.ctx.courseModel.routes.find(c.name, c.courseUrl)
        return {
          name: c.name,
          courseUrl: c.courseUrl,
          elementId: c.elementId,
          termLabel: c.termLabel,
          termStatus: c.termStatus,
          // Pre-check only current active semester classes (or ones the user already explicitly enabled)
          selected: existing ? existing.enabled : c.termStatus === 'active'
        }
      })

      // Sort active classes first so current semester is right at the top
      const rank = { active: 0, future: 1, past: 2 }
      candidates.sort((a, b) => rank[a.termStatus] - rank[b.termStatus])

      this.ctx.emitOverlay(
        'done',
        `Found ${candidates.filter((c) => c.selected).length} active class(es)`,
        'Confirm your classes in AutoFill Desk',
        1,
        1,
        false,
        3000
      )
      this.ctx.window.show()
      return {
        ok: true,
        portalTitle: captured.scout.title,
        portalUrl: captured.scout.url,
        candidates
      }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        return { ok: false, candidates: [], error: 'Stopped finding classes.' }
      }
      const errMsg = describeError(error, settings.model)
      this.ctx.fail(errMsg, shortHudError(error))
      return { ok: false, candidates: [], error: errMsg }
    } finally {
      this.ctx.endPosition()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /**
   * Step 2 of "Map My Classes": Maps ONLY the user's confirmed active classes
   * (skipping past/future semester classes cleanly) and merges their assignments.
   */
  async mapClasses(selectedCandidates?: DiscoveredClassCandidate[]): Promise<{
    ok: boolean
    state: AutoFillState
    mission: PortalMissionPlan | null
    error?: string
  }> {
    if (this.ctx.run) {
      return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: 'Add an API key under Settings first.' }
    }

    const settings = this.ctx.store.getSettings()
    const run = new AbortController()
    this.ctx.run = run
    this.ctx.registerAbortKey()
    this.ctx.overlay.clearDismissed()

    try {
      this.ctx.setStatus('capturing')
      this.ctx.emitHud('Mapping classes…', 'working')
      this.ctx.position.startSweep()
      this.ctx.emitOverlay(
        'reading',
        'Setting up your classes · Reading your portal’s home page',
        'Checking where each active class hosts its homework',
        0,
        0,
        true,
        undefined,
        undefined,
        { step: 'finding-work', item: 'Your portal’s home page' }
      )

      const appStart = await this.ctx.appBrowserStart(run.signal, 'Mapping classes')
      if (appStart && 'error' in appStart) {
        return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: appStart.error }
      }
      const captured = appStart ? await captureExternalPortalScout(appStart.tab) : await captureExternalPortalScout()
      if (!captured) {
        const msg = this.ctx.noPortalPage('Mapping classes', 'portal dashboard', appStart ? appStart.tab : null)
        return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: msg }
      }

      let activeTab = captured.target
      const portalUrl = captured.scout.url
      const portalDomain = this.ctx.getHostname(portalUrl)
      this.ctx.missionTabTarget = activeTab
      if (/^https?:\/\//i.test(portalUrl) && !isLoginWallSnapshot(captured.scout)) {
        this.ctx.store.update({ portalHomeUrl: portalUrl })
      }

      this.ctx.setStatus('thinking')
      let combined: PortalMissionPlan = await scoutPortalDashboard({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        scout: captured.scout,
        writingVoice: this.ctx.voiceStore.getProfile(),
        pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
        missionId: this.ctx.nextMissionId++,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec, `Setting up your classes · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
        }
      })

      let discovered: DiscoveredCourseLink[] = []
      if (selectedCandidates && selectedCandidates.length > 0) {
        // User explicitly confirmed their current-semester classes!
        // Only inspect & map the checked ones; never scrape past/future unchecked ones.
        discovered = selectedCandidates
          .filter((c) => c.selected)
          .map((c) => ({
            name: c.name,
            courseUrl: c.courseUrl,
            elementId: c.elementId,
            termLabel: c.termLabel,
            termStatus: c.termStatus
          }))
      } else {
        // Fallback when called directly without pre-selection: auto-filter to active semester only!
        const homeActionMap = await captureBrowserUniversalActionMap(activeTab)
        const homeInventory = await extractCoursesFromActionMap({
          apiKey,
          backupApiKey: this.ctx.getBackupKey(),
          model: settings.model,
          scout: captured.scout,
          actionMap: homeActionMap,
          signal: run.signal
        })
        discovered = homeInventory.courses.filter((c) => c.termStatus === 'active')
      }

      // Filter dashboard items to keep only active classes (if user picked specific classes, drop unchecked past/future classes!)
      if (selectedCandidates && selectedCandidates.length > 0) {
        const excluded = selectedCandidates.filter((c) => !c.selected)
        if (excluded.length > 0) {
          combined.items = combined.items.filter(
            (item) => !excluded.some((ex) => this.ctx.courseNameMatchesItem(ex.name, item.course))
          )
        }
      }

      this.ctx.mission = { ...combined, status: 'scanning', silentCourses: [] }
      this.ctx.broadcastMission()

      // Inspect EVERY confirmed active class so assignments inside course tabs / external tools
      // (like Assignments, Quizzes, Content, WebAssign Cengage) are harvested right into Workload!
      const toInspect: DiscoveredCourseLink[] = []
      for (const course of discovered) {
        const homeTasks = combined.items.filter(
          (i) => i.bucket === 'task' && this.ctx.courseNameMatchesItem(course.name, i.course)
        ).length
        // A class the portal's home names only through its work (no link to the course there): the
        // course's address is worked out from one of its own items, by the connector that knows them
        if (!course.courseUrl && !course.elementId && homeTasks > 0) {
          const itemUrls = combined.items.filter((i) => i.bucket === 'task' && this.ctx.courseNameMatchesItem(course.name, i.course)).map((i) => i.url)
          const found = await courseUrlFromItems(itemUrls, (u) => this.courseDue.courseDueContext(activeTab, u, run.signal)).catch(() => null)
          if (found) {
            course.courseUrl = found
            this.ctx.log('info', `[Course data] "${course.name}": the course's address was found from its own work — ${redactUrlForTrace(found)}`)
          }
        }
        const existing = this.ctx.courseModel.routes.find(course.name, course.courseUrl)
        if (course.courseUrl || course.elementId) {
          toInspect.push(course)
        } else if (homeTasks > 0) {
          this.ctx.courseModel.routes.upsert({
            name: course.name,
            portalDomain,
            courseUrl: course.courseUrl,
            location: 'dashboard',
            workUrl: portalUrl,
            workLabel: 'Portal Home',
            enabled: true,
            lastCheckedAt: Date.now(),
            lastFoundCount: homeTasks
          })
        } else {
          this.ctx.courseModel.routes.upsert({
            name: course.name,
            portalDomain,
            courseUrl: '',
            location: existing?.location ?? 'unknown',
            workUrl: existing?.workUrl ?? '',
            workLabel: existing?.workLabel ?? 'Link open tab',
            enabled: existing?.enabled ?? true
          })
        }
      }

      // Inspect every confirmed class (up to 10)
      const maxCourses = Math.min(toInspect.length, 10)
      const mapDue: ClassDueResult[] = []
      for (let i = 0; i < maxCourses; i++) {
        if (run.signal.aborted) break
        const course = toInspect[i]
        this.ctx.emitHud(`Mapping ${i + 1}/${maxCourses}`, 'working')
        this.ctx.emitOverlay(
          'reading',
          `Mapping ${i + 1}/${maxCourses} · ${course.name}`,
          'Finding assignments & external tools for this class…',
          i,
          maxCourses,
          true,
          undefined,
          undefined,
          { step: 'finding-work', course: course.name, item: course.name, itemIndex: i + 1, itemTotal: maxCourses }
        )

        let resolvedCourseUrl = course.courseUrl
        // If this course was a clickable JS card without a direct URL, return to home,
        // re-tag fresh [E#] elements (since page reload clears old tags), and click by name!
        if (!resolvedCourseUrl && course.elementId) {
          if (activeTab.url.split('#')[0] !== portalUrl.split('#')[0]) {
            const back = await navigateBrowserTabAndWait(activeTab, portalUrl, run.signal, 9000)
            if (back) activeTab = back
          }
          const freshMap = await captureBrowserUniversalActionMap(activeTab)
          const normTarget = this.ctx.normalizeCourseTag(course.name)
          const matchedEl =
            freshMap?.elements.find((e) => {
              const normLabel = this.ctx.normalizeCourseTag(`${e.label} ${e.context}`)
              return normTarget && normLabel.includes(normTarget)
            }) ?? resolveReloadedNavElement(freshMap, { label: course.name, elementId: course.elementId }, true)
          if (matchedEl?.href) {
            const addrGate = gateReadingWalkAddress(matchedEl.href, { path: 'sweep' })
            if (addrGate.allowed) {
              resolvedCourseUrl = matchedEl.href
            } else {
              this.ctx.log('warn', `[CourseMap] ${course.name}: not opening ${redactUrlForTrace(matchedEl.href)} — ${addrGate.reason}`)
              this.ctx.flightRecorder.record('click_blocked', { stage: 'map-classes', label: matchedEl.label.slice(0, 60), effect: addrGate.effect })
            }
          } else {
            // Never fall back to a stale course.elementId after reload; require a fresh gated match.
            // The element was matched to a class the portal's own course list named, so it is a course
            // entry: opening it is reading. Described as a disclosure, which settles only a control the
            // labels leave unknown; a saving label, a payment form or a changing request still block.
            const clkGate = matchedEl
              ? gateReadingWalkControl({ ...navControlDescription(matchedEl), evidence: matchedEl.evidence ?? 'disclosure' }, { path: 'sweep', stage: 'map-classes' })
              : gateReadingWalkClick(matchedEl, { path: 'sweep', stage: 'map-classes' })
            if (!clkGate.allowed) {
              this.ctx.log('warn', `[CourseMap] ${course.name}: ${clkGate.reason}`)
              this.ctx.flightRecorder.record('click_blocked', { stage: 'map-classes', label: (matchedEl?.label || course.name).slice(0, 60), effect: clkGate.effect })
            } else {
              const clk = await clickBrowserNavElement(activeTab, matchedEl!.id, run.signal, clkGate.ticket!)
              if (clk.ok) {
                activeTab = { ...activeTab, url: clk.url }
                await delay(900, run.signal)
                resolvedCourseUrl = clk.url
              }
            }
          }
        }

        const result = await this.inspectSingleCourseInTab({
          tabTarget: activeTab,
          courseName: course.name,
          courseUrl: resolvedCourseUrl,
          portalDomain,
          apiKey,
          model: settings.model,
          pacingMode: combined.pacingMode,
          signal: run.signal,
          progressLabel: `Map ${i + 1}/${maxCourses} · ${course.name}`
        })
        activeTab = result.tabTarget
        // Course data first (portal/mission/course-due.ts): a class its data answers for keeps only
        // what an outside tool lists from the page reading; its own items come from the data
        const due = resolvedCourseUrl ? await this.courseDue.readClassDueFor(activeTab, course.name, resolvedCourseUrl, run.signal) : null
        if (due) mapDue.push(due)
        const keepScouted = !due?.served || result.entry.location === 'external'
        if (result.plan && result.plan.items.length > 0 && keepScouted) {
          combined = mergeMissionPlans(combined, result.plan)
          this.ctx.mission = { ...combined, status: 'scanning', silentCourses: [] }
          this.ctx.broadcastMission()
        }
      }

      // The course-data items of every class its data answers for, annotated by one call
      const mapDuePlan = run.signal.aborted ? null : await this.courseDue.courseDuePlanFor(mapDue, combined, apiKey, settings.model, run.signal, 'Setting up your classes')
      if (mapDuePlan) {
        combined = mergeMissionPlans(combined, mapDuePlan)
        this.ctx.mission = { ...combined, status: 'scanning', silentCourses: [] }
        this.ctx.broadcastMission()
      }

      // If the home portal exposes a dedicated "Work To Do" / "Upcoming" rollup page, check it once too
      const normUrlPath = (u: string): string => {
        try {
          const parsed = new URL(u)
          return `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}`
        } catch {
          return u.split('#')[0].split('?')[0].replace(/\/+$/, '')
        }
      }
      const portalPath = normUrlPath(portalUrl)
      const alreadyScoutedPaths = new Set<string>([
        portalPath,
        ...toInspect
          .slice(0, maxCourses)
          .map((c) => (c.courseUrl ? normUrlPath(c.courseUrl) : ''))
          .filter(Boolean),
        ...combined.items
          .map((i) => (i.url ? normUrlPath(i.url) : ''))
          .filter(Boolean)
      ])
      const hasMappedTasks = combined.items.some((i) => i.bucket === 'task')
      const workToDoLink = captured.scout.links.find((l) => {
        if (!/worktodo|to-?do|upcoming|planner/i.test(`${l.text} ${l.href}`)) return false
        const linkPath = normUrlPath(l.href)
        if (!linkPath || linkPath === portalPath) return false
        if (hasMappedTasks && alreadyScoutedPaths.has(linkPath)) return false
        return true
      })
      if (workToDoLink && !run.signal.aborted) {
        const wNav = await navigateBrowserTabAndWait(activeTab, workToDoLink.href, run.signal, 9000)
        if (wNav && !run.signal.aborted) {
          activeTab = wNav
          const wCap = await captureExternalPortalScout(activeTab)
          if (
            wCap &&
            !isLoginWallSnapshot(wCap.scout) &&
            (!hasMappedTasks || normUrlPath(wCap.scout.url) !== portalPath)
          ) {
            activeTab = wCap.target
            const wPlan = await scoutPortalDashboard({
              apiKey,
              backupApiKey: this.ctx.getBackupKey(),
              model: settings.model,
              scout: wCap.scout,
              sourceName: 'Work To Do',
              writingVoice: this.ctx.voiceStore.getProfile(),
              pacingMode: combined.pacingMode,
              missionId: this.ctx.nextMissionId++,
              signal: run.signal
            })
            if (selectedCandidates && selectedCandidates.length > 0) {
              const excluded = selectedCandidates.filter((c) => !c.selected)
              wPlan.items = wPlan.items.filter(
                (item) => !excluded.some((ex) => this.ctx.courseNameMatchesItem(ex.name, item.course))
              )
            }
            if (wPlan.items.length > 0) {
              combined = mergeMissionPlans(combined, wPlan)
            }
          }
        }
      }

      // Return cleanly to the student's starting portal home page
      if (!run.signal.aborted && activeTab.url.split('#')[0] !== portalUrl.split('#')[0]) {
        await navigateBrowserTabAndWait(activeTab, portalUrl, run.signal, 9000, 'skip')
      }

      this.courseDue.dropSelfTrackingFrom(combined, mapDue)
      const finalTasks = combined.items.filter((i) => i.bucket === 'task').length
      const finalAlerts = combined.items.filter((i) => i.bucket !== 'task').length
      combined.summary = `${finalTasks} assignment${finalTasks === 1 ? '' : 's'} · ${finalAlerts} alert${
        finalAlerts === 1 ? '' : 's'
      }`
      combined.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
      combined.silentCourses = this.ctx.computeSilentCourses(discovered, combined.items, portalUrl)
      this.ctx.mission = combined
      this.ctx.broadcastMission()

      if (run.signal.aborted) {
        return { ok: false, state: this.ctx.getState(), mission: combined, error: 'Class mapping stopped.' }
      }

      const mappedCount = this.ctx.courseModel.routes.list().length
      const taskCount = combined.items.filter((i) => i.bucket === 'task').length
      this.ctx.log(
        'success',
        `Mapped ${mappedCount} class(es) & found ${taskCount} assignment(s). Future Daily Sweeps will jump straight to your saved destinations.`
      )
      this.ctx.emitHud(`Mapped (${mappedCount})`, 'success', 3500)
      this.ctx.emitOverlay(
        'done',
        `Mapped ${mappedCount} class${mappedCount === 1 ? '' : 'es'} · ${taskCount} task${taskCount === 1 ? '' : 's'}`,
        'Your classes and what is due are on Today',
        maxCourses || 1,
        maxCourses || 1,
        false,
        4500
      )
      this.ctx.window.show()
      return { ok: true, state: this.ctx.getState(), mission: combined }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        if (settleScanningStatus(this.ctx.mission, true)) this.ctx.broadcastMission()
        return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: 'Class mapping stopped.' }
      }
      if (settleScanningStatus(this.ctx.mission, false)) this.ctx.broadcastMission()
      const errMsg = describeError(error, settings.model)
      this.ctx.fail(errMsg, shortHudError(error))
      return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.ctx.mission, run.signal.aborted)) this.ctx.broadcastMission()
      this.ctx.endPosition()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /** Inspect ONE specific class (e.g. from the Silent Class banner or Course Map) and merge its work */
  async inspectCourse(input: {
    courseId?: string
    name: string
    courseUrl?: string
  }): Promise<{
    ok: boolean
    state: AutoFillState
    mission: PortalMissionPlan | null
    error?: string
  }> {
    if (this.ctx.run) {
      return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: 'Add an API key under Settings → Advanced first.' }
    }

    const existing = input.courseId
      ? this.ctx.courseModel.routes.findById(input.courseId)
      : this.ctx.courseModel.routes.find(input.name, input.courseUrl)
    const courseName = existing?.name || input.name.trim()
    const targetUrl =
      (existing?.workUrl && isUsableCourseWorkUrl(existing.workUrl) ? existing.workUrl : '') ||
      existing?.courseUrl ||
      input.courseUrl ||
      ''
    if (!targetUrl) {
      return {
        ok: false,
        state: this.ctx.getState(),
        mission: this.ctx.mission,
        error: `No URL saved for ${courseName} yet — open it in Chrome/Safari and click "Link open tab".`
      }
    }

    const settings = this.ctx.store.getSettings()
    const run = new AbortController()
    this.ctx.run = run
    this.ctx.registerAbortKey()
    this.ctx.overlay.clearDismissed()

    try {
      this.ctx.setStatus('capturing')
      this.ctx.emitHud(`Checking ${courseName}`, 'working')
      this.ctx.emitOverlay(
        'reading',
        `Inspecting ${courseName}…`,
        'Finding where assignments & external tools live for this class',
        0,
        1,
        true
      )

      // App-browser mode: the app's own tab on the portal (or a new one, not shown); signed out → no start
      const appStart = await this.ctx.appBrowserStart(run.signal, `Checking ${courseName}`)
      if (appStart && 'error' in appStart) {
        return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: appStart.error }
      }
      let activeTab = appStart ? appStart.tab : this.ctx.missionTabTarget ?? (await detectActiveBrowserTab())
      if (!activeTab) {
        void shell.openExternal(targetUrl)
        await delay(1400, run.signal)
        activeTab = await detectActiveBrowserTab()
      }
      if (!activeTab) {
        const error = this.ctx.noPortalPage(`Checking ${courseName}`, 'class page', null)
        return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error }
      }
      const startUrl = activeTab.url
      const portalDomain = existing?.portalDomain || this.ctx.getHostname(startUrl)

      const result = await this.inspectSingleCourseInTab({
        tabTarget: activeTab,
        courseName,
        courseUrl: existing?.courseUrl || targetUrl,
        portalDomain,
        apiKey,
        model: settings.model,
        pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
        signal: run.signal,
        progressLabel: `Inspecting ${courseName}`
      })

      if (result.plan && result.plan.items.length > 0) {
        const merged = this.ctx.mission ? mergeMissionPlans(this.ctx.mission, result.plan) : result.plan
        merged.silentCourses = (merged.silentCourses ?? []).filter(
          (s) => !this.ctx.courseNameMatchesItem(s.name, courseName)
        )
        this.ctx.mission = merged
      } else if (this.ctx.mission?.silentCourses) {
        this.ctx.mission.silentCourses = this.ctx.mission.silentCourses.filter(
          (s) => !this.ctx.courseNameMatchesItem(s.name, courseName)
        )
      }
      this.ctx.broadcastMission()

      const found = result.plan?.items.length ?? 0
      this.ctx.log(
        'success',
        `Mapped ${courseName} → ${result.entry.workLabel}${found > 0 ? ` (${found} item(s) merged)` : ''}.`
      )
      this.ctx.emitHud(`Mapped ${courseName}`, 'success', 3000)
      this.ctx.emitOverlay(
        'done',
        `${courseName} → ${result.entry.workLabel}`,
        found > 0 ? `Added ${found} item(s) to your workspace` : result.entry.notes || 'Saved to My Classes',
        1,
        1,
        false,
        4000
      )
      this.ctx.window.show()
      return { ok: true, state: this.ctx.getState(), mission: this.ctx.mission }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        if (settleScanningStatus(this.ctx.mission, true)) this.ctx.broadcastMission()
        return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: 'Stopped checking class.' }
      }
      const errMsg = describeError(error, settings.model)
      this.ctx.fail(errMsg, shortHudError(error))
      return { ok: false, state: this.ctx.getState(), mission: this.ctx.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.ctx.mission, run.signal.aborted)) this.ctx.broadcastMission()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /**
   * Fast Everyday "Daily Sweep":
   * Reads the portal home screen once, then jumps DIRECTLY to every enabled non-dashboard
   * class destination in RouteStore (e.g. Cengage, Course Modules, External site) + saved
   * Portal Sources — zero slow exploratory crawling.
   */
  async runDailySweep(): Promise<{
    ok: boolean
    mission: PortalMissionPlan | null
    error?: string
  }> {
    if (this.ctx.run) {
      return { ok: false, mission: this.ctx.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return { ok: false, mission: this.ctx.mission, error: 'Add an API key under Settings → Advanced first.' }
    }

    const settings = this.ctx.store.getSettings()
    const run = new AbortController()
    this.ctx.run = run
    this.ctx.registerAbortKey()
    this.ctx.overlay.clearDismissed()

    try {
      this.ctx.setStatus('capturing')
      this.ctx.emitHud('Checking for new work…', 'working')
      this.ctx.position.startSweep()
      this.ctx.emitOverlay('reading', 'Checking for new work · Reading your portal’s home page', 'Finding what is due in your classes', 0, 1, true, undefined, undefined, {
        step: 'finding-work',
        item: 'Your portal’s home page'
      })

      const savedHomeUrl = settings.portalHomeUrl
      // App-browser mode: start from the app's own tab on the portal (or a new one, not shown)
      const appStart = await this.ctx.appBrowserStart(run.signal, 'Checking for new work')
      if (run.signal.aborted) return { ok: false, mission: this.ctx.mission, error: 'Stopped checking for new work.' }
      if (appStart && 'error' in appStart) return { ok: false, mission: this.ctx.mission, error: appStart.error }
      let captured = appStart
        ? await raceNullableWithAbort(captureExternalPortalScout(appStart.tab), run.signal)
        : await raceNullableWithAbort(captureExternalPortalScout(), run.signal)
      if (run.signal.aborted) return { ok: false, mission: this.ctx.mission, error: 'Stopped checking for new work.' }
      if (!captured && !appStart && savedHomeUrl && !run.signal.aborted) {
        this.ctx.log('info', `[Daily Sweep] Opening saved portal home (${this.ctx.getHostname(savedHomeUrl)})…`)
        void shell.openExternal(savedHomeUrl)
        await delay(1500, run.signal)
        if (!run.signal.aborted) {
          captured = await raceNullableWithAbort(captureExternalPortalScout(), run.signal)
        }
      }
      if (run.signal.aborted) return { ok: false, mission: this.ctx.mission, error: 'Stopped checking for new work.' }
      if (!captured) {
        const msg = this.ctx.noPortalPage('Checking for new work', 'portal', appStart ? appStart.tab : null)
        return { ok: false, mission: this.ctx.mission, error: msg }
      }

      if (savedHomeUrl && !run.signal.aborted) {
        const cleanComparable = (u: string): string => u.split('#')[0].replace(/\/+$/, '').toLowerCase()
        const activeClean = cleanComparable(captured.scout.url)
        const savedClean = cleanComparable(savedHomeUrl)
        const activeHost = this.ctx.getHostname(captured.scout.url)
        const savedHost = this.ctx.getHostname(savedHomeUrl)
        if (savedClean && activeClean && activeClean !== savedClean) {
          let portalTab: BrowserTabTarget | null = null
          try {
            const openTabs = await listBrowserWindowTabs(
              captured.target.appName,
              captured.target.engine,
              captured.target.windowId
            )
            const exactPortalTab = openTabs.find((t) => cleanComparable(t.url) === savedClean)
            const sameHostTab = openTabs.find((t) => this.ctx.getHostname(t.url) === savedHost)
            if (exactPortalTab) {
              portalTab = exactPortalTab
            } else if (sameHostTab) {
              portalTab =
                (await navigateBrowserTabAndWait(sameHostTab, savedHomeUrl, run.signal, 10_000)) ??
                sameHostTab
            } else {
              portalTab =
                (await openNewBrowserTab(captured.target, savedHomeUrl, run.signal)) ??
                (await navigateBrowserTabAndWait(captured.target, savedHomeUrl, run.signal, 10_000))
            }
          } catch {
            portalTab = await navigateBrowserTabAndWait(captured.target, savedHomeUrl, run.signal, 10_000)
          }
          if (portalTab && !run.signal.aborted) {
            const reCap = await captureExternalPortalScout(portalTab)
            if (reCap) {
              this.ctx.log(
                'info',
                `[Daily Sweep] Returned from ${activeHost || 'active tab'} to saved portal home (${savedHost}).`
              )
              captured = reCap
            }
          }
        }
      }

      let activeTab = captured.target
      const startUrl = captured.scout.url
      this.ctx.missionTabTarget = activeTab

      // Skip the redundant home-page LLM scout whenever every enabled class in the student's
      // course map is already served by a read-only course-data connector (or is external/in-person).
      // Saves an entire large free-tier LLM call on every sweep!
      const enabledCourses = this.ctx.courseModel.routes.list().filter((c) => c.enabled)
      const allServedWithoutHomeScout =
        enabledCourses.length > 0 &&
        enabledCourses.some((c) => Boolean(c.courseUrl && courseSourceFor(c.courseUrl))) &&
        enabledCourses.every(
          (c) =>
            c.location === 'in-person' ||
            c.location === 'external' ||
            Boolean(c.courseUrl && courseSourceFor(c.courseUrl))
        )

      let combined: PortalMissionPlan = allServedWithoutHomeScout
        ? {
            id: this.ctx.nextMissionId++,
            portalTitle: captured.scout.title || this.ctx.getHostname(startUrl) || 'School Portal',
            portalUrl: startUrl,
            scannedAt: Date.now(),
            status: 'scanning',
            currentItemId: null,
            summary: '',
            pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
            items: []
          }
        : await scoutPortalDashboard({
            apiKey,
            backupApiKey: this.ctx.getBackupKey(),
            model: settings.model,
            scout: captured.scout,
            writingVoice: this.ctx.voiceStore.getProfile(),
            pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
            missionId: this.ctx.nextMissionId++,
            signal: run.signal,
            onRateLimitWait: (sec) => {
              this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
              this.ctx.emitPause(sec, `Checking for new work · resuming in ${formatWaitDuration(sec)}`, this.ctx.aiPauseReason(), 0, 0, true)
            }
          })
      if (allServedWithoutHomeScout) {
        this.ctx.log('info', '[Daily Sweep] Reading all classes directly from course data (skipped redundant home-page AI scan).')
      }

      const discovered = (combined as PortalMissionPlan & {
        discoveredCourses?: Array<{ name: string; courseUrl: string }>
      }).discoveredCourses ?? []

      const visited = new Set<string>([startUrl.split('#')[0]])
      const destinations: Array<{
        label: string
        url: string
        courseUrl?: string
        courseId?: string
        courseName?: string
        isExternal?: boolean
        workLabel?: string
      }> = []

      // 1) Add every enabled non-dashboard Course Map destination (e.g. Cengage, Modules, WebAssign)
      for (const c of this.ctx.courseModel.routes.list()) {
        if (!c.enabled || c.location === 'dashboard' || c.location === 'in-person') continue
        // Self-heal if an earlier sweep accidentally saved a broken/stale URL: fall back to courseUrl!
        const rawUrl =
          c.workUrl && isUsableCourseWorkUrl(c.workUrl)
            ? c.workUrl
            : c.courseUrl || c.workUrl
        const clean = rawUrl.split('#')[0]
        if (!clean || visited.has(clean)) continue
        visited.add(clean)
        destinations.push({
          label: `${c.name} (${c.workLabel || 'External'})`,
          url: rawUrl,
          courseUrl: c.courseUrl,
          courseId: c.id,
          courseName: c.name,
          isExternal: c.location === 'external',
          workLabel: c.workLabel
        })
      }

      // 2) Add extra saved Portal Sources (non-email portals go through page scouting; email sources
      // run through the dedicated syllabus-filtered read-only School Email Scanner below!)
      const emailSources = settings.portalSources.filter((s) => s.kind === 'email' && /^https?:\/\//i.test(s.url))
      for (const src of settings.portalSources) {
        if (src.kind === 'email') continue
        const clean = src.url.split('#')[0]
        if (!clean || visited.has(clean)) continue
        visited.add(clean)
        destinations.push({ label: src.name, url: src.url })
      }

      // Course data first (portal/mission/course-due.ts): for every mapped class a connector serves,
      // what is due comes from the course's own data, and its course pages are not read by a model
      const dueClasses: ClassDueResult[] = []
      const dueServed = new Map<string, ClassDueResult>()
      const dataClasses = this.ctx.courseModel.routes.list().filter((c) => c.enabled && c.courseUrl && courseSourceFor(c.courseUrl))
      for (const [n, c] of dataClasses.entries()) {
        if (run.signal.aborted) break
        this.ctx.emitOverlay(
          'reading',
          'Checking for new work · Reading what your classes list as due',
          `${c.name} · class ${n + 1} of ${dataClasses.length}`,
          n,
          dataClasses.length,
          true,
          undefined,
          undefined,
          { step: 'finding-work', course: c.name, item: c.name, itemIndex: n + 1, itemTotal: dataClasses.length }
        )
        const due = await this.courseDue.readClassDueFor(activeTab, c.name, c.courseUrl, run.signal)
        if (!due) continue
        dueClasses.push(due)
        if (due.served) dueServed.set(c.id, due)

        // Universal external-tool discovery: whenever a class's course tree contains an external
        // homework/courseware LTI tool (Cengage, WebAssign, Pearson, McGraw Hill, Gradescope, etc.),
        // NEVER let LMS course-data skip it — auto-promote to an external destination so Daily Sweep
        // always launches directly into the external tool and reads its due assignments!
        if (due.externalTools.length > 0) {
          const primaryTool = due.externalTools[0]
          if (c.location !== 'external' || !isUsableCourseWorkUrl(c.workUrl)) {
            this.ctx.log(
              'info',
              `[Daily Sweep] ${c.name}: detected external tool "${primaryTool.title}" in course data — sweeping it directly.`
            )
            this.ctx.courseModel.routes.update(c.id, {
              location: 'external',
              workUrl: primaryTool.url,
              workLabel: primaryTool.title
            })
          }
          const existingIdx = destinations.findIndex((d) => d.courseId === c.id)
          if (existingIdx >= 0) {
            destinations[existingIdx] = {
              ...destinations[existingIdx],
              label: `${c.name} (${primaryTool.title})`,
              url: isUsableCourseWorkUrl(destinations[existingIdx].url) && destinations[existingIdx].isExternal
                ? destinations[existingIdx].url
                : primaryTool.url,
              courseUrl: c.courseUrl,
              isExternal: true,
              workLabel: primaryTool.title
            }
          } else {
            destinations.push({
              label: `${c.name} (${primaryTool.title})`,
              url: primaryTool.url,
              courseUrl: c.courseUrl,
              courseId: c.id,
              courseName: c.name,
              isExternal: true,
              workLabel: primaryTool.title
            })
          }
        }
      }
      const duePlan = await this.courseDue.courseDuePlanFor(dueClasses, combined, apiKey, settings.model, run.signal, 'Checking for new work', this.ctx.mission ? { items: this.ctx.mission.items, atMs: this.ctx.mission.scannedAt } : undefined)
      if (duePlan) combined = mergeMissionPlans(combined, duePlan)

      // A class its course data answers for is done: its course page is not a stop (an outside tool
      // still is), so the steps counted below are the ones really taken
      for (let i = destinations.length - 1; i >= 0; i--) {
        const dest = destinations[i]
        const dueFor = dest.courseId ? dueServed.get(dest.courseId) : undefined
        if (!dueFor || dest.isExternal) continue
        this.ctx.log('info', `[Daily Sweep] ${dest.label}: ${dueFor.listed.length} item(s) from the course data — page not read`)
        this.ctx.courseModel.routes.upsert({
          name: dest.courseName || dest.label,
          portalDomain: this.ctx.getHostname(startUrl),
          location: this.ctx.courseModel.routes.findById(dest.courseId!)?.location ?? 'course-page',
          needsSignIn: false,
          lastCheckedAt: Date.now(),
          lastFoundCount: dueFor.listed.length
        })
        destinations.splice(i, 1)
      }

      const totalSteps = destinations.length + 1
      this.ctx.mission = { ...combined, status: destinations.length > 0 ? 'scanning' : 'awaiting-approval' }
      this.ctx.broadcastMission()

      for (let i = 0; i < destinations.length; i++) {
        if (run.signal.aborted) break
        const dest = destinations[i]
        this.ctx.emitHud(`Sweep ${i + 2}/${totalSteps}`, 'working')
        this.ctx.emitOverlay(
          'reading',
          `Checking for new work · ${i + 2} of ${totalSteps}`,
          dest.courseName ? `Finding what is due in ${dest.courseName}` : `Checking ${dest.label}…`,
          i + 1,
          totalSteps,
          true,
          undefined,
          undefined,
          { step: 'finding-work', item: dest.label, itemIndex: i + 2, itemTotal: totalSteps, ...(dest.courseName ? { course: dest.courseName } : {}) }
        )

        let subPlan: PortalMissionPlan | null = null
        // A stop that ended on a failed load twice: an alert on the checklist, never "nothing due"
        const recordUnchecked = (why: string): void => {
          this.ctx.log('warn', `[Daily Sweep] ${dest.label}: could not be checked (${why}, tried twice) — shown as an alert, not as "nothing due"`)
          const alert = uncheckedClassAlert({ courseName: dest.courseName || dest.label, label: dest.label, url: dest.url, why, missionId: combined.id, index: i })
          combined = mergeMissionPlans(combined, { ...combined, items: [alert] })
          this.ctx.mission = { ...combined, status: 'scanning' }
          this.ctx.broadcastMission()
        }
        if (dest.isExternal) {
          // Self-heal poisoned or stale saved workUrls (e.g. chrome-error://, /oauth2/callback)
          // directly back to the course's LMS LTI launch page before navigating!
          const initialExtUrl = isUsableCourseWorkUrl(dest.url)
            ? dest.url
            : isUsableCourseWorkUrl(dest.courseUrl)
              ? dest.courseUrl!
              : dest.url
          if (initialExtUrl !== dest.url && dest.courseId) {
            this.ctx.log(
              'info',
              `[Daily Sweep] ${dest.label}: healed invalid saved external URL → launching via course page`
            )
            this.ctx.courseModel.routes.update(dest.courseId, { workUrl: initialExtUrl })
          }

          // For external platforms (e.g. WebAssign Cengage, Pearson, McGraw Hill), check already-open
          // tabs first, then follow LTI launch + newly opened tabs automatically!
          let extRes = await this.reachAndScoutExternalPlatform({
            baseTab: activeTab,
            portalDomain: this.ctx.getHostname(startUrl),
            courseName: dest.courseName || dest.label,
            expectedPlatform: dest.workLabel || dest.label,
            startUrl: initialExtUrl,
            apiKey,
            model: settings.model,
            pacingMode: combined.pacingMode,
            signal: run.signal,
            progressLabel: `Checking for new work (${i + 2}/${totalSteps})`,
            maxHops: 5
          })
          activeTab = extRes.baseTab

          // If a saved direct external URL failed to load, hit a login wall, or returned 0 items,
          // automatically retry via the course's LMS LTI launch page so SSO re-authenticates seamlessly!
          const canRetryViaCourseLti =
            !run.signal.aborted &&
            Boolean(dest.courseUrl && isUsableCourseWorkUrl(dest.courseUrl)) &&
            dest.courseUrl!.split('#')[0] !== initialExtUrl.split('#')[0]
          const shouldRetryViaLti =
            canRetryViaCourseLti &&
            (extRes.loginNeeded || extRes.loadFailed || (extRes.plan?.items.length ?? 0) === 0)

          if (shouldRetryViaLti) {
            const why = extRes.loginNeeded
              ? 'external session expired'
              : extRes.loadFailed
                ? 'saved external URL did not load'
                : 'saved external page showed no assignments'
            this.ctx.log(
              'info',
              `[Daily Sweep] ${dest.label} (${why}) — retrying via course LTI launch…`
            )
            extRes = await this.reachAndScoutExternalPlatform({
              baseTab: activeTab,
              portalDomain: this.ctx.getHostname(startUrl),
              courseName: dest.courseName || dest.label,
              expectedPlatform: dest.workLabel || dest.label,
              startUrl: dest.courseUrl!,
              apiKey,
              model: settings.model,
              pacingMode: combined.pacingMode,
              signal: run.signal,
              progressLabel: `Checking for new work (${i + 2}/${totalSteps})`,
              maxHops: 5
            })
            activeTab = extRes.baseTab
          }

          if (extRes.loadFailed && !extRes.loginNeeded && !run.signal.aborted) {
            const retryUrl = canRetryViaCourseLti ? dest.courseUrl! : initialExtUrl
            this.ctx.log('warn', `[Daily Sweep] ${dest.label}: the page did not load — trying once more…`)
            extRes = await this.reachAndScoutExternalPlatform({
              baseTab: activeTab,
              portalDomain: this.ctx.getHostname(startUrl),
              courseName: dest.courseName || dest.label,
              expectedPlatform: dest.workLabel || dest.label,
              startUrl: retryUrl,
              apiKey,
              model: settings.model,
              pacingMode: combined.pacingMode,
              signal: run.signal,
              progressLabel: `Checking for new work (${i + 2}/${totalSteps})`,
              maxHops: 5
            })
            activeTab = extRes.baseTab
            if (extRes.loadFailed && !extRes.loginNeeded && !run.signal.aborted) {
              recordUnchecked('the page did not load')
              continue
            }
          }

          subPlan = extRes.plan
          if (extRes.loginNeeded) {
            this.ctx.log('warn', `[Daily Sweep] ${dest.label} needs sign-in — left tab open for you.`)
            if (dest.courseId) {
              this.ctx.courseModel.routes.update(dest.courseId, { needsSignIn: true })
            }
          } else if (dest.courseId) {
            const reachedHost = extRes.reachedUrl ? this.ctx.getHostname(extRes.reachedUrl) : ''
            const portalHost = this.ctx.getHostname(startUrl)
            const savedCourse = this.ctx.courseModel.routes.findById(dest.courseId)
            const canSaveWorkUrl =
              Boolean(reachedHost) &&
              reachedHost !== portalHost &&
              Boolean(extRes.reachedUrl) &&
              !this.ctx.isStaleAuthUrl(extRes.reachedUrl) &&
              (subPlan?.items.length ?? 0) > 0
            const shouldHealSavedUrl = Boolean(
              dest.courseUrl && savedCourse?.workUrl && this.ctx.isStaleAuthUrl(savedCourse.workUrl)
            )
            this.ctx.courseModel.routes.update(dest.courseId, {
              needsSignIn: false,
              ...(canSaveWorkUrl
                ? { workUrl: extRes.reachedUrl }
                : shouldHealSavedUrl
                  ? { workUrl: dest.courseUrl }
                  : {})
            })
          }
        } else {
          const load = await loadWithOneRetry(async () => {
            const nav = await navigateBrowserTabAndWait(activeTab, dest.url, run.signal)
            if (nav) activeTab = nav
            const cap = nav && !run.signal.aborted ? await raceNullableWithAbort(captureExternalPortalScout(activeTab), run.signal) : null
            return { value: cap, ...stopLoadFailed({ navigated: Boolean(nav), scout: cap?.scout ?? null }) }
          }, run.signal)
          if (run.signal.aborted) continue
          let subCap = load.failed ? null : load.value
          if (!subCap) {
            recordUnchecked(load.why || 'the page could not be read')
            continue
          }
          activeTab = subCap.target
          // Page only wraps an embedded external tool: scout the tool in its own tab instead.
          const viaTool = await scoutThroughEmbeddedTool(subCap, run.signal, new Set<string>())
          if (viaTool) {
            this.ctx.log('info', `[Daily Sweep] ${dest.label}: opened embedded tool — ${viaTool.decision.reason}`)
            subCap = { target: activeTab, scout: viaTool.scout }
            await closeBrowserTab(viaTool.spawnedTab)
          }

          if (isLoginWallSnapshot(subCap.scout)) {
            this.ctx.log('warn', `[Daily Sweep] ${dest.label} needs sign-in — skipped cleanly.`)
            if (dest.courseId) {
              this.ctx.courseModel.routes.update(dest.courseId, { needsSignIn: true })
            }
            continue
          }

          subPlan = await scoutPortalDashboard({
            apiKey,
            backupApiKey: this.ctx.getBackupKey(),
            model: settings.model,
            scout: subCap.scout,
            sourceName: dest.label,
            writingVoice: this.ctx.voiceStore.getProfile(),
            pacingMode: combined.pacingMode,
            missionId: this.ctx.nextMissionId++,
            signal: run.signal,
            onRateLimitWait: (sec) => {
              this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
              this.ctx.emitPause(sec, `Checking for new work · resuming in ${formatWaitDuration(sec)}`, `Paused cleanly on ${dest.label}`, i + 1, totalSteps, true)
            }
          })
        }

        if (!subPlan) continue

        if (dest.courseName) {
          for (const item of subPlan.items) {
            if (!item.course || item.course.toLowerCase() === 'general') {
              item.course = dest.courseName
            }
          }
        }
        if (dest.courseId) {
          this.ctx.courseModel.routes.upsert({
            name: dest.courseName || dest.label,
            portalDomain: this.ctx.getHostname(startUrl),
            location: this.ctx.courseModel.routes.findById(dest.courseId)?.location ?? 'external',
            needsSignIn: false,
            lastCheckedAt: Date.now(),
            lastFoundCount: subPlan.items.length
          })
        }

        combined = mergeMissionPlans(combined, subPlan)
        this.ctx.mission = { ...combined, status: 'scanning' }
        this.ctx.broadcastMission()
      }

      // 3) Read-only School Email Scanner (professor emails matched from syllabi + course codes)
      if (!run.signal.aborted && emailSources.length > 0) {
        const mappedCourseNames = this.ctx.courseModel.routes
          .list()
          .filter((c) => c.enabled)
          .map((c) => c.name)
        const userDataDir = app.getPath('userData')
        const contactBook = harvestInstructorContactsForCourses({
          userDataDir,
          courseNames: mappedCourseNames
        })
        const knownProfCount = contactBook.allEmails.size
        for (const emailSrc of emailSources) {
          if (run.signal.aborted) break
          this.ctx.emitHud('Checking email…', 'working')
          this.ctx.emitOverlay(
            'reading',
            `Checking professor emails · ${emailSrc.name}`,
            knownProfCount > 0
              ? `Matching against ${knownProfCount} instructor email${knownProfCount === 1 ? '' : 's'} from your syllabi`
              : 'Scanning recent course emails (read-only)',
            totalSteps,
            totalSteps + 1,
            true,
            undefined,
            undefined,
            { step: 'finding-work', item: emailSrc.name }
          )
          try {
            const readRes = await readMatchingEmailThreads({
              baseTab: activeTab,
              emailUrl: emailSrc.url,
              contactBook,
              courseNames: mappedCourseNames,
              userDataDir,
              signal: run.signal,
              onProgress: (detail, done, total) => {
                this.ctx.emitOverlay(
                  'reading',
                  `Checking professor emails · ${emailSrc.name}`,
                  detail,
                  done,
                  Math.max(1, total),
                  true,
                  undefined,
                  undefined,
                  { step: 'finding-work', item: emailSrc.name, itemIndex: done + 1, itemTotal: total }
                )
              }
            })

            if (readRes.needsSignIn) {
              this.ctx.log(
                'warn',
                `[Email Sweep] ${emailSrc.name} needs sign-in — open Settings → School and sign-in to sign in to school email.`
              )
              const alert = uncheckedClassAlert({
                courseName: emailSrc.name,
                label: emailSrc.name,
                url: emailSrc.url,
                why: 'sign in to school email in Settings first',
                missionId: combined.id,
                index: combined.items.length
              })
              combined = mergeMissionPlans(combined, { ...combined, items: [alert] })
              continue
            }

            if (!readRes.ok) {
              this.ctx.log('warn', `[Email Sweep] ${emailSrc.name}: ${readRes.error || 'could not read inbox'}`)
              continue
            }

            if (readRes.threads.length === 0) {
              this.ctx.log(
                'info',
                `[Email Sweep] ${emailSrc.name}: scanned ${readRes.scannedRows} inbox row(s) — no new professor emails.`
              )
              continue
            }

            const extraction = await extractEmailAssignmentsAndUpdates({
              apiKey,
              backupApiKey: this.ctx.getBackupKey(),
              model: settings.model,
              threads: readRes.threads,
              enrolledCourses: mappedCourseNames,
              existingItems: combined.items.map((it) => ({
                course: it.course,
                title: it.title,
                dueLabel: it.dueLabel
              })),
              signal: run.signal
            })

            const merged = applyEmailSweepToMission({
              mission: combined,
              extraction,
              emailUrl: emailSrc.url,
              defaultCompletionMode: settings.defaultCompletionMode,
              courseContext: this.ctx.courseModel.sources
            })
            combined = merged.mission
            this.ctx.mission = { ...combined, status: 'scanning' }
            this.ctx.broadcastMission()
            this.ctx.log(
              'info',
              `[Email Sweep] ${emailSrc.name}: scanned ${readRes.scannedRows} row(s) → ${readRes.threads.length} professor email(s) → +${merged.addedTasks} new, ${merged.updatedTasks} updated, ${merged.savedNotes} note(s) saved.`
            )
          } catch (emailErr) {
            if (run.signal.aborted || isAbortLikeError(emailErr)) break
            this.ctx.log(
              'warn',
              `[Email Sweep] ${emailSrc.name} skipped cleanly (${emailErr instanceof Error ? emailErr.message : String(emailErr)})`
            )
          }
        }
      }

      if (!run.signal.aborted && destinations.length > 0 && activeTab.url.split('#')[0] !== startUrl.split('#')[0]) {
        await navigateBrowserTabAndWait(activeTab, startUrl, run.signal, 9000, 'skip')
      }

      // Exclude any items belonging to paused/disabled classes in the user's Course Map
      const pausedCourses = this.ctx.courseModel.routes.list().filter((c) => !c.enabled)
      if (pausedCourses.length > 0) {
        combined.items = combined.items.filter(
          (item) => !pausedCourses.some((pc) => this.ctx.courseNameMatchesItem(pc.name, item.course))
        )
      }
      this.courseDue.dropSelfTrackingFrom(combined, dueClasses)

      const finalTasks = combined.items.filter((i) => i.bucket === 'task').length
      const finalAlerts = combined.items.filter((i) => i.bucket !== 'task').length
      combined.summary = `${finalTasks} assignment${finalTasks === 1 ? '' : 's'} · ${finalAlerts} alert${
        finalAlerts === 1 ? '' : 's'
      }`
      combined.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
      combined.silentCourses = this.ctx.computeSilentCourses(discovered, combined.items, startUrl)

      // Preserve finished / ready-review work, deliverables, results & user preferences across Daily Sweeps
      const prevItems = this.ctx.mission?.items ?? []
      if (prevItems.length > 0) {
        const keyOf = (i: (typeof prevItems)[number]): string =>
          (i.url || `${i.course}::${i.title}`).toLowerCase().replace(/#.*$/, '').trim()
        const prevByKey = new Map(prevItems.map((i) => [keyOf(i), i]))
        const seenKeys = new Set<string>()
        combined.items = combined.items.map((fresh) => {
          const k = keyOf(fresh)
          seenKeys.add(k)
          const old = prevByKey.get(k)
          if (!old) return fresh
          const keepStatus =
            old.status === 'completed' || old.status === 'ready-review' || old.status === 'flagged'
          return {
            ...fresh,
            id: old.id,
            completionMode: old.completionMode,
            ...(old.topicHint ? { topicHint: old.topicHint } : {}),
            ...(old.studentQuestion ? { studentQuestion: old.studentQuestion } : {}),
            ...(keepStatus
              ? {
                  status: old.status,
                  selected: false,
                  filledCount: old.filledCount,
                  totalFields: old.totalFields,
                  note: old.note,
                  deliverable: old.deliverable,
                  result: old.result
                }
              : {})
          }
        })
        // Keep recently completed items in Done even if the portal dropped them from its open due list
        for (const old of prevItems) {
          if (old.status === 'completed' && !seenKeys.has(keyOf(old))) {
            combined.items.push(old)
          }
        }
      }

      this.ctx.mission = combined
      this.ctx.broadcastMission()

      if (run.signal.aborted) {
        return { ok: false, mission: combined, error: 'Stopped checking for new work.' }
      }

      const taskCount = combined.items.filter((i) => i.bucket === 'task' && i.status !== 'completed').length
      this.ctx.log(
        'success',
        taskCount > 0
          ? `Daily Sweep complete: ${taskCount} open assignment(s) across ${totalSteps} stop(s).`
          : `Up to date — no new work found across ${totalSteps} stop(s).`
      )
      this.ctx.emitHud(taskCount > 0 ? `Sweep (${taskCount})` : 'Up to date', 'success', 3500)
      this.ctx.emitOverlay(
        'done',
        taskCount > 0
          ? `Checked · ${taskCount} task${taskCount === 1 ? '' : 's'} to do`
          : 'Up to date — no new work found',
        'Your list is on Today',
        totalSteps,
        totalSteps,
        false,
        4500
      )
      this.ctx.window.show()
      return { ok: true, mission: combined }
    } catch (error) {
      if (run.signal.aborted || isAbortLikeError(error)) {
        if (settleScanningStatus(this.ctx.mission, true)) this.ctx.broadcastMission()
        return { ok: false, mission: this.ctx.mission, error: 'Stopped checking for new work.' }
      }
      if (settleScanningStatus(this.ctx.mission, false)) this.ctx.broadcastMission()
      const errMsg = describeError(error, settings.model)
      this.ctx.fail(errMsg, shortHudError(error))
      return { ok: false, mission: this.ctx.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.ctx.mission, run.signal.aborted)) this.ctx.broadcastMission()
      this.ctx.endPosition()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /**
   * Universal Discovery Explorer (Zero site templates):
   * 1) Checks local Campus Memory for previously learned high-signal pages on this school's domain.
   * 2) When deepCourses is enabled OR the home dashboard didn't list individual assignments,
   *    uses the Universal Action Map [E1..E120] + AI Navigator to dynamically open tabs/courses/views,
   *    extract specific assignment titles & deadlines, and save productive routes to Campus Memory.
   */
  protected async explorePortalUniversally(params: {
    basePlan: PortalMissionPlan
    portalUrl: string
    tabTarget: BrowserTabTarget
    sourcePrefix?: string
    deepCourses: boolean
    apiKey: string
    model: string
    signal: AbortSignal
  }): Promise<PortalMissionPlan> {
    let plan = params.basePlan
    let activeTarget = params.tabTarget
    const homeTaskCount = plan.items.filter((i) => i.bucket === 'task').length
    const learnedRoutes = this.ctx.courseModel.portals.getRoutesForUrl(params.portalUrl, 4)

    const shouldExplore =
      params.deepCourses || learnedRoutes.length > 0 || homeTaskCount < 2
    if (!shouldExplore || params.signal.aborted) return plan

    const visited = new Set<string>([params.portalUrl.split('#')[0]])
    const targets: Array<{ label: string; url?: string; elementId?: string }> = []
    let latestPortalMap: Awaited<ReturnType<typeof captureBrowserUniversalActionMap>> = null

    for (const r of learnedRoutes) {
      if (visited.has(r.url)) continue
      targets.push({ label: r.label, url: r.url })
    }

    if (targets.length < 4 && (params.deepCourses || homeTaskCount < 2)) {
      if (activeTarget.url.split('#')[0] !== params.portalUrl.split('#')[0]) {
        const nav = await navigateBrowserTabAndWait(activeTarget, params.portalUrl, params.signal)
        if (!nav || params.signal.aborted) return plan
        activeTarget = nav
      }

      const actionMap = await captureBrowserUniversalActionMap(activeTarget)
      latestPortalMap = actionMap
      if (actionMap && !actionMap.safetyFlag && !params.signal.aborted) {
        const picked = await decideDiscoveryTargets({
          apiKey: params.apiKey,
          backupApiKey: this.ctx.getBackupKey(),
          model: params.model,
          actionMap,
          visitedUrls: visited,
          maxTargets: Math.max(1, 5 - targets.length),
          signal: params.signal,
          onRateLimitWait: (sec) => {
            this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.ctx.emitPause(sec,
              `Paused · resuming in ${formatWaitDuration(sec)}`,
              'Paused cleanly during universal portal discovery',
              0,
              0,
              true
            )
          }
        })
        for (const p of picked) {
          const cleanHref = p.href ? p.href.split('#')[0] : ''
          if (cleanHref && targets.some((t) => t.url === cleanHref)) continue
          targets.push({ label: p.label, url: p.href || undefined, elementId: p.elementId })
        }
      }
    }

    const maxHops = Math.min(5, targets.length)
    for (let i = 0; i < maxHops; i++) {
      if (params.signal.aborted) break
      const t = targets[i]
      if (t.url && visited.has(t.url.split('#')[0])) continue

      this.ctx.emitOverlay(
        'reading',
        `Exploring ${i + 1}/${maxHops} · ${t.label}`,
        'Finding exact assignment titles, due dates & announcements…',
        i,
        maxHops,
        true,
        undefined,
        undefined,
        { step: 'finding-work', item: t.label, itemIndex: i + 1, itemTotal: maxHops }
      )

      let reachedUrl = ''
      if (t.url) {
        const addrGate = gateReadingWalkAddress(t.url, { path: 'sweep' })
        if (!addrGate.allowed) {
          this.ctx.log('warn', `[Discovery] Not opening ${redactUrlForTrace(t.url)} — ${addrGate.reason}`)
          this.ctx.flightRecorder.record('click_blocked', { stage: 'discovery', label: t.label.slice(0, 60), effect: addrGate.effect })
          continue
        }
        const loaded = await navigateBrowserTabAndWait(activeTarget, t.url, params.signal)
        if (!loaded || params.signal.aborted) continue
        activeTarget = loaded
        reachedUrl = loaded.url
      } else if (t.elementId) {
        let reloaded = false
        if (activeTarget.url.split('#')[0] !== params.portalUrl.split('#')[0]) {
          const back = await navigateBrowserTabAndWait(activeTarget, params.portalUrl, params.signal)
          if (!back || params.signal.aborted) continue
          activeTarget = back
          latestPortalMap = await captureBrowserUniversalActionMap(activeTarget)
          reloaded = true
        }
        const pickedEl = resolveReloadedNavElement(latestPortalMap, { elementId: t.elementId, label: t.label }, reloaded)
        const clkGate = gateReadingWalkClick(pickedEl, { path: 'sweep', stage: 'discovery' })
        if (!clkGate.allowed) {
          this.ctx.log('warn', `[Discovery] ${t.label}: ${clkGate.reason}`)
          this.ctx.flightRecorder.record('click_blocked', { stage: 'discovery', label: (pickedEl?.label || t.label).slice(0, 60), effect: clkGate.effect })
          continue
        }
        const clicked = await clickBrowserNavElement(activeTarget, pickedEl!.id, params.signal, clkGate.ticket!)
        if (!clicked.ok || params.signal.aborted) continue
        reachedUrl = clicked.url
        activeTarget = { ...activeTarget, url: reachedUrl }
      } else {
        continue
      }

      if (reachedUrl) visited.add(reachedUrl.split('#')[0])
      const subCaptured = await captureExternalPortalScout(activeTarget)
      if (!subCaptured || params.signal.aborted) continue
      activeTarget = subCaptured.target

      const subPlan = await scoutPortalDashboard({
        apiKey: params.apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: params.model,
        scout: subCaptured.scout,
        sourceName: params.sourcePrefix ? `${params.sourcePrefix} · ${t.label}` : t.label,
        writingVoice: this.ctx.voiceStore.getProfile(),
        pacingMode: plan.pacingMode,
        missionId: this.ctx.nextMissionId++,
        signal: params.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec,
            `Paused · resuming in ${formatWaitDuration(sec)}`,
            `Paused cleanly while reading ${t.label}`,
            i,
            maxHops,
            true
          )
        }
      })

      const foundCount = subPlan.items.length
      if (foundCount > 0 && reachedUrl) {
        this.ctx.courseModel.portals.recordProductiveRoute(params.portalUrl, reachedUrl, t.label, foundCount)
      }
      plan = mergeMissionPlans(plan, subPlan)
    }

    return plan
  }

  async scanPortal(
    preCaptured?: { target: BrowserTabTarget; scout: PortalScoutSnapshot } | null,
    opts?: { merge?: boolean; deepCourses?: boolean; sourceName?: string }
  ): Promise<{ ok: boolean; mission: PortalMissionPlan | null; error?: string }> {
    if (this.ctx.run) {
      return { ok: false, mission: this.ctx.mission, error: 'Another task is currently running.' }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return {
        ok: false,
        mission: this.ctx.mission,
        error: 'Add an API key under Settings → Advanced first.'
      }
    }

    const settings = this.ctx.store.getSettings()
    const run = new AbortController()
    this.ctx.run = run
    this.ctx.registerAbortKey()
    this.ctx.overlay.clearDismissed()

    const previousMission = opts?.merge ? this.ctx.mission : null
    const missionId = previousMission?.id ?? this.ctx.nextMissionId++
    if (!previousMission) {
      this.ctx.mission = {
        id: missionId,
        portalTitle: preCaptured?.scout.title || 'School Portal',
        portalUrl: preCaptured?.scout.url || '',
        scannedAt: Date.now(),
        pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
        status: 'scanning',
        summary: 'Scanning full page top-to-bottom for assignments, emails & deadlines…',
        currentItemId: null,
        items: []
      }
      this.ctx.broadcastMission()
    }

    try {
      this.ctx.setStatus('capturing')
      this.ctx.emitHud('Scanning page…', 'working')
      this.ctx.emitOverlay(
        'reading',
        opts?.merge ? 'Scanning & merging page…' : 'Scanning page top-to-bottom…',
        'Capturing every assignment, due date, email & announcement',
        0,
        0,
        true
      )

      // App-browser mode (no tab handed in): the app's own tab on the portal, or a new one not shown
      let appStartTab: BrowserTabTarget | null = null
      if (!preCaptured) {
        const appStart = await this.ctx.appBrowserStart(run.signal, 'Scanning your portal')
        if (appStart && 'error' in appStart) {
          if (!previousMission && this.ctx.mission) {
            this.ctx.mission = { ...this.ctx.mission, status: 'error', error: appStart.error }
            this.ctx.broadcastMission()
          }
          return { ok: false, mission: this.ctx.mission, error: appStart.error }
        }
        appStartTab = appStart ? appStart.tab : null
      }
      const captured =
        preCaptured ?? (appStartTab ? await captureExternalPortalScout(appStartTab) : await captureExternalPortalScout())
      if (!captured) {
        const msg = this.ctx.noPortalPage('Scanning your portal', 'dashboard, email inbox, or homework site', appStartTab)
        if (!previousMission && this.ctx.mission) {
          this.ctx.mission = { ...this.ctx.mission, status: 'error', error: msg }
          this.ctx.broadcastMission()
        }
        return { ok: false, mission: this.ctx.mission, error: msg }
      }

      const { target: tabTarget, scout } = captured
      this.ctx.missionTabTarget = tabTarget
      if (
        !opts?.merge &&
        /^https?:\/\//i.test(scout.url) &&
        !isLoginWallSnapshot(scout) &&
        (looksLikePortalDashboard(null, scout) || !this.ctx.store.getSettings().portalHomeUrl)
      ) {
        this.ctx.store.update({ portalHomeUrl: scout.url })
      }

      this.ctx.setStatus('thinking')
      this.ctx.emitHud('Organizing queue…', 'working')
      this.ctx.emitOverlay(
        'solving',
        'Extracting exact assignments & deadlines…',
        'Prioritizing critical exams, urgent due dates & emails',
        0,
        0,
        true
      )

      let plan = await scoutPortalDashboard({
        apiKey,
        backupApiKey: this.ctx.getBackupKey(),
        model: settings.model,
        scout,
        sourceName: opts?.sourceName,
        writingVoice: this.ctx.voiceStore.getProfile(),
        pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
        missionId,
        signal: run.signal,
        onRateLimitWait: (sec) => {
          this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
          this.ctx.emitPause(sec,
            `Paused · resuming in ${formatWaitDuration(sec)}`,
            'Paused cleanly on portal scan — will continue automatically',
            0,
            0,
            true
          )
        }
      })

      const discoveredFromScan = (plan as PortalMissionPlan & {
        discoveredCourses?: Array<{ name: string; courseUrl: string }>
      }).discoveredCourses

      // Universal Discovery Explorer + Campus Memory (zero site-specific URL rules)
      plan = await this.explorePortalUniversally({
        basePlan: plan,
        portalUrl: scout.url,
        tabTarget,
        sourcePrefix: opts?.sourceName,
        deepCourses: Boolean(opts?.deepCourses),
        apiKey,
        model: settings.model,
        signal: run.signal
      })

      const finalPlan = previousMission ? mergeMissionPlans(previousMission, plan) : plan
      finalPlan.silentCourses = this.ctx.computeSilentCourses(
        discoveredFromScan,
        finalPlan.items,
        scout.url
      )
      this.ctx.mission = finalPlan
      this.ctx.broadcastMission()

      const taskCount = finalPlan.items.filter((i) => i.bucket === 'task').length
      const alertCount = finalPlan.items.filter((i) => i.bucket !== 'task').length
      this.ctx.log(
        'success',
        `Portal Scout ready: ${taskCount} task(s) & ${alertCount} alert(s) awaiting approval.`
      )
      this.ctx.emitHud(`Queue ready (${taskCount})`, 'success', 3500)
      this.ctx.emitOverlay(
        'done',
        `Found ${taskCount} task${taskCount === 1 ? '' : 's'}`,
        'Your list is on Today',
        taskCount,
        taskCount,
        false,
        4500
      )
      this.ctx.window.show()
      return { ok: true, mission: finalPlan }
    } catch (error) {
      if (run.signal.aborted) {
        if (this.ctx.mission) {
          this.ctx.mission.status = 'stopped'
          this.ctx.broadcastMission()
        }
        return { ok: false, mission: this.ctx.mission, error: 'Scan stopped.' }
      }
      const errMsg = describeError(error, settings.model)
      if (this.ctx.mission && !previousMission) {
        this.ctx.mission.status = 'error'
        this.ctx.mission.error = errMsg
        this.ctx.broadcastMission()
      }
      this.ctx.fail(errMsg, shortHudError(error))
      return { ok: false, mission: this.ctx.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.ctx.mission, run.signal.aborted)) this.ctx.broadcastMission()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

  /** Sweep across ALL saved School Sources (University Portal, Email Inbox, VitalSource, WebAssign, etc.) */
  async scanAllPortalSources(opts?: {
    deepCourses?: boolean
  }): Promise<{ ok: boolean; mission: PortalMissionPlan | null; error?: string }> {
    if (this.ctx.run) {
      return { ok: false, mission: this.ctx.mission, error: 'Another task is currently running.' }
    }
    const sources = this.ctx.store.getSettings().portalSources
    if (sources.length === 0) {
      return {
        ok: false,
        mission: this.ctx.mission,
        error: 'Add at least one School Source (portal, email, or homework site) first.'
      }
    }
    const { key: apiKey } = this.ctx.store.getApiKey()
    if (!apiKey) {
      return { ok: false, mission: this.ctx.mission, error: 'Add an API key under Settings → Advanced first.' }
    }

    const settings = this.ctx.store.getSettings()
    const run = new AbortController()
    this.ctx.run = run
    this.ctx.registerAbortKey()
    this.ctx.overlay.clearDismissed()

    const missionId = this.ctx.nextMissionId++
    let combined: PortalMissionPlan | null = null
    this.ctx.mission = {
      id: missionId,
      portalTitle: `Scanning ${sources.length} School Source${sources.length === 1 ? '' : 's'}…`,
      portalUrl: sources[0].url,
      scannedAt: Date.now(),
      pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
      status: 'scanning',
      summary: `Checking ${sources.map((s) => s.name).join(', ')}…`,
      currentItemId: null,
      items: []
    }
    this.ctx.broadcastMission()

    try {
      // App-browser mode: the app's own tab on the portal (or a new one, not shown); signed out → no start
      const appStart = await this.ctx.appBrowserStart(run.signal, 'Scanning your sources')
      if (appStart && 'error' in appStart) {
        this.ctx.mission = { ...this.ctx.mission!, status: 'error', error: appStart.error }
        this.ctx.broadcastMission()
        return { ok: false, mission: this.ctx.mission, error: appStart.error }
      }
      let activeTab = appStart ? appStart.tab : this.ctx.missionTabTarget ?? (await detectActiveBrowserTab())
      if (!activeTab) {
        void shell.openExternal(sources[0].url)
        await delay(1400, run.signal)
        activeTab = await detectActiveBrowserTab()
      }
      if (!activeTab) {
        const msg = this.ctx.noPortalPage('Scanning your sources', 'portal', null)
        this.ctx.mission = { ...this.ctx.mission!, status: 'error', error: msg }
        this.ctx.broadcastMission()
        return { ok: false, mission: this.ctx.mission, error: msg }
      }
      this.ctx.missionTabTarget = activeTab

      for (let i = 0; i < sources.length; i++) {
        if (run.signal.aborted) break
        const src = sources[i]
        this.ctx.setStatus('capturing')
        this.ctx.emitHud(`Source ${i + 1}/${sources.length}`, 'working')
        this.ctx.emitOverlay(
          'reading',
          `Source ${i + 1}/${sources.length} · ${src.name}`,
          'Scrolling full page to capture every task, email & due date…',
          i,
          sources.length,
          true
        )

        const loaded = await navigateBrowserTabAndWait(activeTab, src.url, run.signal)
        if (!loaded || run.signal.aborted) continue
        activeTab = loaded

        const captured = await captureExternalPortalScout(activeTab)
        if (!captured || run.signal.aborted) continue
        activeTab = captured.target
        const { scout } = captured

        this.ctx.setStatus('thinking')
        this.ctx.emitOverlay(
          'solving',
          `Source ${i + 1}/${sources.length} · Reading ${src.name}`,
          'Extracting specific assignments, dates & messages…',
          i,
          sources.length,
          true
        )

        let srcPlan = await scoutPortalDashboard({
          apiKey,
          backupApiKey: this.ctx.getBackupKey(),
          model: settings.model,
          scout,
          sourceName: src.name,
          writingVoice: this.ctx.voiceStore.getProfile(),
          pacingMode: this.ctx.mission?.pacingMode ?? 'balanced',
          missionId: this.ctx.nextMissionId++,
          signal: run.signal,
          onRateLimitWait: (sec) => {
            this.ctx.emitHud(`Cooling ${formatWaitDuration(sec)}…`, 'warn')
            this.ctx.emitPause(sec,
              `Paused · resuming in ${formatWaitDuration(sec)}`,
              `Paused cleanly on ${src.name} — will continue automatically`,
              i,
              sources.length,
              true
            )
          }
        })

        if (src.kind === 'portal' && !run.signal.aborted) {
          srcPlan = await this.explorePortalUniversally({
            basePlan: srcPlan,
            portalUrl: scout.url,
            tabTarget: activeTab,
            sourcePrefix: src.name,
            deepCourses: Boolean(opts?.deepCourses),
            apiKey,
            model: settings.model,
            signal: run.signal
          })
        }

        combined = mergeMissionPlans(combined, srcPlan)
        this.ctx.mission = { ...combined, status: 'scanning' }
        this.ctx.broadcastMission()
      }

      if (!combined) {
        const msg =
          'Could not read any saved sources — verify you are logged in inside Chrome or Safari.'
        this.ctx.mission = { ...this.ctx.mission!, status: 'error', error: msg }
        this.ctx.broadcastMission()
        return { ok: false, mission: this.ctx.mission, error: msg }
      }

      combined.status = run.signal.aborted ? 'stopped' : 'awaiting-approval'
      this.ctx.mission = combined
      this.ctx.broadcastMission()

      const taskCount = combined.items.filter((i) => i.bucket === 'task').length
      this.ctx.emitHud(`Unified (${taskCount})`, 'success', 3500)
      this.ctx.emitOverlay(
        'done',
        `Scanned ${sources.length} source${sources.length === 1 ? '' : 's'} · ${taskCount} task(s)`,
        'Your list is on Today',
        sources.length,
        sources.length,
        false,
        4500
      )
      this.ctx.window.show()
      return { ok: true, mission: combined }
    } catch (error) {
      const errMsg = describeError(error, settings.model)
      if (this.ctx.mission) {
        this.ctx.mission.status = 'error'
        this.ctx.mission.error = errMsg
        this.ctx.broadcastMission()
      }
      this.ctx.fail(errMsg, shortHudError(error))
      return { ok: false, mission: this.ctx.mission, error: errMsg }
    } finally {
      if (settleScanningStatus(this.ctx.mission, run.signal.aborted)) this.ctx.broadcastMission()
      this.ctx.unregisterAbortKey()
      this.ctx.run = null
      if (this.ctx.status !== 'error') this.ctx.setStatus(this.ctx.listening ? 'listening' : 'idle')
    }
  }

}
