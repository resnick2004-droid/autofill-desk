/**
 * The eval's record of model calls (part of the contract in eval/types.ts, which re-exports it):
 * every model call of a case run is recorded; none reaches the network in replay mode. Types only.
 */

/**
 * What a model call is for. Only `answer` calls are "the package sent to the model"; the others are
 * helper calls the harness makes on the way.
 */
export type LlmCallPurpose =
  /** Produces the student-facing answer: field answers, a post, a deck/paper/script blueprint. */
  | 'answer'
  /** Extracts the requirement list from the instructions (spec-coverage). */
  | 'requirements'
  /** Reads the typed format the requirement list's format lines state (portal/deliver/stated-format.ts). */
  | 'stated-format'
  /** Checks a finished answer against the requirement list. */
  | 'coverage-judge'
  /** Decides what to click or open (task launch, course navigator). */
  | 'navigation'
  /** Picks which course pages to open or send (relevance ranker, grounding judge). */
  | 'ranking'
  /** Reads a document the app could not read itself (scanned PDF). */
  | 'material-reader'
  /** Web research for outside sources. */
  | 'research'
  /** Rewrites finished text in the student's voice. */
  | 'voice-polish'
  | 'other'

/** How a recorded call was answered. */
export type LlmAnswerOrigin =
  /** The fixed stand-in (always for `answer`; for helper calls when no cassette entry exists). */
  | 'stand-in'
  /** A helper-call answer recorded earlier in cassette.json. */
  | 'cassette'
  /** A real model call, made only in record mode, then stored in the cassette. */
  | 'live'

export interface RecordedLlmCall {
  /** Order of the call within the case run, from 1. */
  seq: number
  purpose: LlmCallPurpose
  taskRole?: string
  tier: string
  systemInstruction: string
  promptText: string
  imageCount: number
  imageCaptions: string[]
  webSearch: boolean
  /** sha256 of systemInstruction + promptText + schema + image bytes: the cassette key. */
  requestHash: string
  answeredBy: LlmAnswerOrigin
  /** Model that wrote the reply; absent in a package saved before the cost meter, and 'eval-stand-in' when no model ran. */
  model?: string
  responseText: string
}

/** One course source the harness says it gave the writer (from the lookup's own result). */
export interface PackageMaterial {
  title: string
  kind: string
  chars: number
}

/** Everything the harness sent to models for one case. The answer package = calls with purpose `answer`. */
export interface CapturedPackage {
  caseId: string
  calls: RecordedLlmCall[]
  /** Course sources the lookup returned for the writer, when the runner could observe them. */
  materials?: PackageMaterial[]
}

/** Helper-call answers recorded once so later runs are offline and repeatable. */
export interface LlmCassette {
  version: 1
  /** requestHash → answer */
  entries: Record<string, { purpose: LlmCallPurpose; responseText: string; recordedAt: string }>
  /**
   * The synthetic set only (scripts/eval/synthetic-set.ts): one fixed answer per helper purpose,
   * used when no entry matches the request hash (synthetic pages are re-extracted on every run, so
   * their requests cannot be hashed in advance). Never written by `--record`.
   */
  byPurpose?: Partial<Record<LlmCallPurpose, string>>
}

/** `replay`: no network; a helper call missing from the cassette gets a neutral stand-in and is counted. */
/** `real-ai`: helper calls replay as in `replay`; the writer's `answer` call goes to the real model (eval/real-ai.ts). */
export type EvalLlmMode = 'replay' | 'record' | 'real-ai'
