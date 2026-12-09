import { existsSync, readFileSync, renameSync, writeFileSync } from 'fs'
import { join } from 'path'
import { app } from 'electron'
import type {
  WritingVoiceProfile,
  WritingVoiceRegister,
  WritingVoiceSample,
  WritingVoiceSampleInput,
  WritingVoiceSettingsPatch,
  WritingVoiceStrength
} from '@copilot/shared'
import { computeVoiceMetrics, countWords, DEFAULT_AVOID_WORDS } from './voice-engine'

const VALID_REGISTERS: ReadonlySet<string> = new Set<WritingVoiceRegister>([
  'casual',
  'discussion',
  'academic',
  'analytical',
  'formal'
])

const VALID_STRENGTHS: ReadonlySet<string> = new Set<WritingVoiceStrength>(['off', 'subtle', 'match'])

interface VoiceStoreFile {
  version: 1
  strength: WritingVoiceStrength
  samples: WritingVoiceSample[]
  aiSummary: string
  avoidWords: string[]
  customNotes: string
  analyzedAt: number | null
}

const DEFAULTS: VoiceStoreFile = {
  version: 1,
  strength: 'match',
  samples: [],
  aiSummary: '',
  avoidWords: [...DEFAULT_AVOID_WORDS],
  customNotes: '',
  analyzedAt: null
}

export class WritingVoiceStore {
  private data: VoiceStoreFile | null = null

  private getFilePath(): string {
    return join(app.getPath('userData'), 'writing-voice.json')
  }

  private load(): VoiceStoreFile {
    if (this.data) return this.data

    let parsed: Partial<VoiceStoreFile> = {}
    try {
      const filePath = this.getFilePath()
      if (existsSync(filePath)) {
        parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<VoiceStoreFile>
      }
    } catch (error) {
      console.warn('[Voice] writing-voice.json unreadable, using defaults:', error)
    }

    const rawSamples = Array.isArray(parsed.samples) ? parsed.samples : []
    const samples: WritingVoiceSample[] = rawSamples
      .filter((s): s is WritingVoiceSample => Boolean(s && typeof s === 'object' && typeof s.response === 'string'))
      .map((s) => ({
        id: typeof s.id === 'string' && s.id ? s.id : `vs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        promptId: typeof s.promptId === 'string' ? s.promptId : undefined,
        promptText: typeof s.promptText === 'string' ? s.promptText.slice(0, 300) : 'Custom writing sample',
        register: VALID_REGISTERS.has(s.register) ? s.register : 'academic',
        response: s.response.trim().slice(0, 4000),
        wordCount: countWords(s.response),
        updatedAt: typeof s.updatedAt === 'number' ? s.updatedAt : Date.now()
      }))
      .filter((s) => s.response.length > 0)

    this.data = {
      version: 1,
      strength:
        typeof parsed.strength === 'string' && VALID_STRENGTHS.has(parsed.strength)
          ? (parsed.strength as WritingVoiceStrength)
          : DEFAULTS.strength,
      samples,
      aiSummary: typeof parsed.aiSummary === 'string' ? parsed.aiSummary.slice(0, 800) : '',
      avoidWords: Array.isArray(parsed.avoidWords)
        ? parsed.avoidWords.map((w) => String(w).trim()).filter(Boolean).slice(0, 24)
        : [...DEFAULT_AVOID_WORDS],
      customNotes: typeof parsed.customNotes === 'string' ? parsed.customNotes.slice(0, 600) : '',
      analyzedAt: typeof parsed.analyzedAt === 'number' ? parsed.analyzedAt : null
    }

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
      console.error('[Voice] Failed to write writing-voice.json:', error)
    }
  }

  getProfile(): WritingVoiceProfile {
    const file = this.load()
    return {
      strength: file.strength,
      samples: file.samples.map((s) => ({ ...s })),
      metrics: computeVoiceMetrics(file.samples),
      aiSummary: file.aiSummary,
      avoidWords: [...file.avoidWords],
      customNotes: file.customNotes,
      analyzedAt: file.analyzedAt
    }
  }

  saveSample(input: WritingVoiceSampleInput): WritingVoiceProfile {
    const file = this.load()
    const response = input.response.trim().slice(0, 4000)
    const register: WritingVoiceRegister = VALID_REGISTERS.has(input.register)
      ? input.register
      : 'academic'
    const promptText = (input.promptText || 'Custom writing sample').trim().slice(0, 300)

    // If saving an empty response for an existing prompt/id, remove it cleanly
    if (!response) {
      file.samples = file.samples.filter(
        (s) => s.id !== input.id && (!input.promptId || s.promptId !== input.promptId)
      )
      this.persist()
      return this.getProfile()
    }

    const existingIdx = file.samples.findIndex(
      (s) => (input.id && s.id === input.id) || (input.promptId && s.promptId === input.promptId)
    )

    const nextSample: WritingVoiceSample = {
      id:
        existingIdx >= 0
          ? file.samples[existingIdx].id
          : input.id || `vs_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      promptId: input.promptId,
      promptText,
      register,
      response,
      wordCount: countWords(response),
      updatedAt: Date.now()
    }

    if (existingIdx >= 0) {
      file.samples[existingIdx] = nextSample
    } else {
      file.samples.unshift(nextSample)
    }

    this.persist()
    return this.getProfile()
  }

  deleteSample(sampleId: string): WritingVoiceProfile {
    const file = this.load()
    file.samples = file.samples.filter((s) => s.id !== sampleId)
    this.persist()
    return this.getProfile()
  }

  updateSettings(patch: WritingVoiceSettingsPatch): WritingVoiceProfile {
    const file = this.load()
    if (patch.strength && VALID_STRENGTHS.has(patch.strength)) {
      file.strength = patch.strength
    }
    if (typeof patch.aiSummary === 'string') {
      file.aiSummary = patch.aiSummary.trim().slice(0, 800)
    }
    if (Array.isArray(patch.avoidWords)) {
      file.avoidWords = patch.avoidWords
        .map((w) => String(w).trim().toLowerCase())
        .filter(Boolean)
        .slice(0, 24)
    }
    if (typeof patch.customNotes === 'string') {
      file.customNotes = patch.customNotes.trim().slice(0, 600)
    }
    this.persist()
    return this.getProfile()
  }

  saveAnalysis(summary: string, avoidWords: string[]): WritingVoiceProfile {
    const file = this.load()
    file.aiSummary = summary.trim().slice(0, 800)
    file.avoidWords = avoidWords.map((w) => w.trim().toLowerCase()).filter(Boolean).slice(0, 24)
    file.analyzedAt = Date.now()
    this.persist()
    return this.getProfile()
  }
}

