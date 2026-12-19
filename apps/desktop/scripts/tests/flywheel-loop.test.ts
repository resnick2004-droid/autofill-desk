/**
 * Unit tests for the Zero-Bloat Self-Tuning Feedback Loop (Flywheel):
 *  1. My Voice StyleVector, explicit preferences, and >=2 repeat-fix auto-carryover
 *  2. Background Autosave Route Memory generalization + guardrails
 *  3. Sanitized, zero-PII opt-in Engagement Log (allowlist-only reducer + opt-in persistence)
 */
import assert from 'assert'
import { mkdtempSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { CourseModel } from '../../electron/services/autofill/portal/course-model/course-model'
import { WritingVoiceStore } from '../../electron/services/autofill/voice-store'
import { formatStylePreferencesLines } from '../../electron/services/autofill/portal/writing/baseline-voice'
import {
  generalizeAutosaveRoutePattern
} from '../../electron/services/autofill/portal/course-model/portal-memory'
import {
  classifyLmsFamilyFromUrl,
  ENGAGEMENT_CONSENT_VERSION,
  ENGAGEMENT_SCHEMA_VERSION,
  EngagementLogStore,
  projectEngagementRecord
} from '../../electron/services/autofill/quality/engagement-log'

const tempDir = mkdtempSync(join(tmpdir(), 'autofill-flywheel-test-'))

try {
  // -------------------------------------------------------------------------
  // 1. WritingVoiceStore: StyleVector, preferences & >=2 repeat-fix carryover
  // -------------------------------------------------------------------------
  const voiceFile = join(tempDir, 'voice.json')
  const voice = new WritingVoiceStore(voiceFile)

  // Baseline profile has valid StyleVector and default preferences
  const initial = voice.getProfile()
  assert.ok(initial.styleVector, 'styleVector should always be present')
  assert.strictEqual(initial.preferences?.length, 'standard')
  assert.strictEqual(initial.preferences?.tone, 'balanced')
  assert.strictEqual(initial.preferences?.plainProse, true)

  // Save a short casual sample and verify StyleVector computes numeric metrics
  voice.saveSample({
    promptText: 'Quick reflection',
    register: 'discussion',
    response:
      "I don't think the readings agree on everything here. It's clear that policy lag hurts smaller towns first, and we can't ignore local budgets."
  })
  const afterSample = voice.getProfile()
  assert.ok(afterSample.styleVector!.avgSentenceWords > 5, 'avgSentenceWords should reflect sample')
  assert.ok(afterSample.styleVector!.contractionRate > 0, 'contractionRate should detect contractions')
  assert.ok(
    afterSample.styleVector!.formalityScore >= 0 && afterSample.styleVector!.formalityScore <= 1,
    'formalityScore must be in [0, 1]'
  )

  // Single critique on 1 task must NOT trigger auto-carryover
  const r1 = voice.recordCritiqueTags('paper', 'task-folder-A', ['too-long', 'too-formal'])
  assert.strictEqual(r1.newlyApplied.length, 0, '1 task should not trigger auto-learned bias')
  assert.strictEqual(voice.getProfile().preferences?.length, 'standard')
  assert.strictEqual(voice.getProfile().preferences?.tone, 'balanced')

  // Duplicate critique on the SAME task must STILL not trigger carryover
  const r1Dup = voice.recordCritiqueTags('paper', 'task-folder-A', ['too-long'])
  assert.strictEqual(r1Dup.newlyApplied.length, 0, 'repeat on the same task must not double count')

  // Different taskType on a second task must NOT trigger paper's bias
  const rOtherType = voice.recordCritiqueTags('presentation', 'task-folder-B', ['too-long'])
  assert.strictEqual(rOtherType.newlyApplied.length, 0, 'different taskType must stay separate')

  // Second DISTINCT task of the SAME taskType ('paper') MUST trigger carryover!
  const r2 = voice.recordCritiqueTags('paper', 'task-folder-C', ['too-long', 'too-formal'])
  assert.strictEqual(r2.newlyApplied.length, 2, '2 distinct tasks of same taskType should trigger carryover')
  const tuned = voice.getProfile()
  assert.strictEqual(tuned.preferences?.length, 'shorter', 'too-long x2 should set length=shorter')
  assert.strictEqual(tuned.preferences?.tone, 'casual', 'too-formal x2 should set tone=casual')
  assert.strictEqual(tuned.learnedBiases?.length, 2, 'learnedBiases should record both entries')

  // Format style preference lines should reflect the learned preferences
  const prefLines = formatStylePreferencesLines(tuned.preferences, tuned.learnedBiases)
  assert.ok(
    prefLines.some((l) => /concise|shorter/i.test(l)),
    'prompt block should carry shorter preference'
  )
  assert.ok(
    prefLines.some((l) => /conversational|casual/i.test(l)),
    'prompt block should carry casual preference'
  )

  // Reload from disk verifies persistence
  const voiceReloaded = new WritingVoiceStore(voiceFile)
  assert.strictEqual(voiceReloaded.getProfile().preferences?.length, 'shorter')
  assert.strictEqual(voiceReloaded.getProfile().learnedBiases?.length, 2)

  // Reset learned biases clears history and learnedBiases
  voiceReloaded.updateSettings({ resetLearnedBiases: true })
  assert.strictEqual(voiceReloaded.getProfile().learnedBiases?.length ?? 0, 0)

  // -------------------------------------------------------------------------
  // 2. Background Autosave Route Memory
  // -------------------------------------------------------------------------
  assert.strictEqual(
    generalizeAutosaveRoutePattern('https://lamaku.hawaii.edu/d2l/lms/quizzing/user/attempt/12345/take'),
    'lamaku.hawaii.edu/d2l/lms/quizzing/user/attempt/*/take',
    'numeric segments should generalize to *'
  )
  assert.strictEqual(
    generalizeAutosaveRoutePattern(
      'https://portal.school.edu/courses/550e8400-e29b-41d4-a716-446655440000/quizzes/98765/edit?foo=bar'
    ),
    'portal.school.edu/courses/*/quizzes/*/edit',
    'UUID and numeric segments should generalize and strip query string'
  )
  // Guardrails: root, single-segment, and all-wildcard paths must return null
  assert.strictEqual(generalizeAutosaveRoutePattern('https://portal.school.edu/'), null)
  assert.strictEqual(generalizeAutosaveRoutePattern('https://portal.school.edu/quiz'), null)
  assert.strictEqual(generalizeAutosaveRoutePattern('https://portal.school.edu/12345/67890'), null)
  assert.strictEqual(generalizeAutosaveRoutePattern('javascript:void(0)'), null)

  const mem = new CourseModel(tempDir).portals
  assert.strictEqual(
    mem.isKnownAutosaveRoute('https://portal.school.edu/courses/101/quizzes/55/take'),
    false
  )
  const recorded = mem.recordAutosaveRoute('https://portal.school.edu/courses/101/quizzes/55/take')
  assert.strictEqual(recorded, 'portal.school.edu/courses/*/quizzes/*/take')
  assert.strictEqual(
    mem.isKnownAutosaveRoute('https://portal.school.edu/courses/999/quizzes/88/take'),
    true,
    'different course/quiz IDs matching same route pattern must be recognized'
  )
  assert.strictEqual(
    mem.isKnownAutosaveRoute('https://portal.school.edu/courses/999/discussions/88/post'),
    false,
    'unrelated route on same host must NOT be flagged'
  )

  // Reload from disk verifies persistence and summary count
  const memReloaded = new CourseModel(tempDir).portals
  assert.strictEqual(
    memReloaded.isKnownAutosaveRoute('https://portal.school.edu/courses/777/quizzes/44/take'),
    true
  )
  assert.ok(memReloaded.getSummary().routes >= 1, 'summary should reflect remembered autosave routes')
  memReloaded.clear()
  assert.strictEqual(
    memReloaded.isKnownAutosaveRoute('https://portal.school.edu/courses/777/quizzes/44/take'),
    false
  )

  // -------------------------------------------------------------------------
  // 3. Sanitized, Zero-PII Opt-In Engagement Log
  // -------------------------------------------------------------------------
  assert.strictEqual(classifyLmsFamilyFromUrl('https://lamaku.hawaii.edu/d2l/home/123'), 'd2l')
  assert.strictEqual(classifyLmsFamilyFromUrl('https://my.instructure.com/courses/42/assignments/7'), 'canvas')
  assert.strictEqual(classifyLmsFamilyFromUrl('https://learn.uni.edu/mod/quiz/view.php?id=9'), 'moodle')
  assert.strictEqual(classifyLmsFamilyFromUrl('https://ng.cengage.com/static/nb/ui/evo/index.html'), 'cengage')
  assert.strictEqual(classifyLmsFamilyFromUrl('https://custom.school.org/homework'), 'other')

  // Inject malicious PII fields via cast and confirm pure allowlist reducer strips them all
  const dirtyInput = {
    installId: 'abc12345def67890',
    timestampMs: Date.UTC(2026, 11, 15, 14, 37, 22),
    taskType: 'paper',
    autonomyMode: 'fill-and-review',
    voiceSource: 'manual' as const,
    styleVector: {
      avgSentenceWords: 16.4,
      contractionRate: 1.8,
      formalityScore: 0.42,
      prefersPlainProse: true
    },
    critiqueTags: ['too-long' as const, 'not-a-real-tag' as unknown as 'too-long'],
    freeTextUsed: true,
    revisionRound: 1,
    lengthDeltaRatio: 0.78,
    lmsFamily: 'd2l',
    obstacleType: 'autosave-remembered' as const,
    resolutionStrategy: 'prepare-file' as const,
    resolutionSuccess: true,
    timeToSettleMs: 4200,
    // Forbidden PII keys that MUST NEVER survive projection:
    studentName: 'Jane Doe',
    rawPrompt: 'Make my ECON 320 essay sound less robotic',
    schoolUrl: 'https://lamaku.hawaii.edu/d2l/le/123',
    courseworkText: 'Confidential essay draft content'
  } as unknown as Parameters<typeof projectEngagementRecord>[0]

  const clean = projectEngagementRecord(dirtyInput)
  const serialized = JSON.stringify(clean)
  assert.strictEqual(clean.schemaVersion, ENGAGEMENT_SCHEMA_VERSION)
  assert.strictEqual(clean.consentVersion, ENGAGEMENT_CONSENT_VERSION)
  assert.strictEqual(clean.hourBucketUtc, '2026-12-15T14:00Z')
  assert.deepStrictEqual(clean.critiqueTags, ['too-long'])
  assert.strictEqual(clean.lengthDeltaRatio, 0.78)
  assert.ok(!serialized.includes('Jane Doe'), 'student name must be stripped')
  assert.ok(!serialized.includes('ECON 320'), 'raw prompt must be stripped')
  assert.ok(!serialized.includes('hawaii.edu'), 'school URL must be stripped')
  assert.ok(!serialized.includes('Confidential essay'), 'coursework text must be stripped')

  // Opt-in store: enabled=false writes NOTHING
  const logFile = join(tempDir, 'engagement-log.jsonl')
  const logStore = new EngagementLogStore(logFile)
  assert.strictEqual(logStore.append(false, dirtyInput), null)
  assert.strictEqual(logStore.countEntries(), 0)

  // Opt-in store: enabled=true appends clean JSONL and clear() deletes it
  const written = logStore.append(true, dirtyInput)
  assert.ok(written, 'opt-in append should return record')
  assert.strictEqual(logStore.countEntries(), 1)
  const diskText = readFileSync(logFile, 'utf8')
  assert.ok(!diskText.includes('Jane Doe') && !diskText.includes('hawaii.edu'))
  logStore.clear()
  assert.strictEqual(logStore.countEntries(), 0)

  console.log('PASS: flywheel-loop.test.ts (StyleVector + >=2 carryover + autosave route memory + zero-PII engagement log)')
} finally {
  rmSync(tempDir, { recursive: true, force: true })
}

