/**
 * The state of one extractor run. A fresh context is made per run (the compiled script is evaluated
 * anew on every call, so nothing survives between runs except what is stamped on the page).
 */

/** Arguments passed by `buildExtractorScript()` (browser/dom-extractor.ts) as a JSON literal. */
export interface FieldExtractorArgs {
  /** Prefix of field ids (already reduced to [a-zA-Z0-9_]) */
  idPrefix: string
  /** DESCRIPTION_MAX_CHARS */
  descriptionMax: number
  /** PAGE_INSTRUCTIONS_MAX_CHARS */
  instructionsMax: number
}

export interface FieldOption {
  id: string
  label: string
}

/** One answer field, as `DomFieldDescriptor` (browser/types.ts) reads it. Key order is the emitted order. */
export interface FieldRecord {
  id: string
  kind: string
  label: string
  options?: FieldOption[]
  signals?: ControlSignals
  placeholder?: string
  maxLength?: number
  previousWrongValue?: string
  description?: string
  qGroup?: string
}

export interface FigureRecord {
  id: string
  alt: string
  dataBase64?: string
  mimeType?: string
  srcUrl?: string
  description?: string
}

export interface ControlSignals {
  inputType?: string
  name?: string
  autocomplete?: string
  visuallyHidden?: boolean
  inSearch?: boolean
  region?: string
  inLoginForm?: boolean
  /** An editable region (contenteditable): a rich-text editor, not a plain box */
  richText?: boolean
  /** Rendered size in square CSS pixels of a multi-line box (a frame's body: the frame's size) */
  area?: number
}

export interface AnsweredControl {
  kind: string
  label: string
  value: string
  signals?: ControlSignals
  placeholder?: string
  options?: FieldOption[]
}

export interface RadioGroupState {
  answered: boolean
  groupId?: string
}

export interface ExtractorContext {
  idPrefix: string
  descriptionMax: number
  instructionsMax: number
  /** Elements whose text was placed at a marker as a description (not repeated where they sit) */
  consumedDesc: WeakSet<Node>
  /** One figure id per image element, however often its label is read */
  figIdByEl: WeakMap<Element, string | null>
  /** Image descriptions, computed once per element */
  descByEl: WeakMap<Element, string>
  /** Payment fields are never filled in any mode (policy makePayments); counted so the task is flagged. */
  paymentFieldCount: number
  /** One counter for field ids, document ids and anonymous radio names */
  seq: number
  figSeq: number
  fields: FieldRecord[]
  figures: FigureRecord[]
  totalControls: number
  alreadyAnswered: number
  // What each "already answered" control is, so non-answer controls (a search box with text, a sort
  // dropdown, a page number) can be discounted later instead of making a page look like a question page.
  answeredControls: AnsweredControl[]
  seenElements: WeakSet<Element>
  /** doc+name -> { answered, groupId } */
  seenRadioGroups: Map<string, RadioGroupState>
  /** Reading-order text pieces, joined into documentText */
  out: string[]
  /** `out` index where the page chrome being walked began (shared/chrome.ts); -1 outside it */
  chromeFrom: number
  /** `[from, to)` ranges of `out` written inside page chrome: left out of contentText */
  chromeRanges: Array<[number, number]>
}

export function createContext(args: FieldExtractorArgs): ExtractorContext {
  return {
    idPrefix: args.idPrefix,
    descriptionMax: args.descriptionMax,
    instructionsMax: args.instructionsMax,
    consumedDesc: new WeakSet(),
    figIdByEl: new WeakMap(),
    descByEl: new WeakMap(),
    paymentFieldCount: 0,
    seq: 0,
    figSeq: 0,
    fields: [],
    figures: [],
    totalControls: 0,
    alreadyAnswered: 0,
    answeredControls: [],
    seenElements: new WeakSet(),
    seenRadioGroups: new Map(),
    out: [],
    chromeFrom: -1,
    chromeRanges: []
  }
}
