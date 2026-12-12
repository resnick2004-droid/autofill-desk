/** In-repo synthetic cases (invented pages only). Private real cases live in app data, never here. */
import type { DeliverableBlueprint } from '../../../electron/services/autofill/portal/deliver/deliverable-engine'
import type { QualityCase } from '../../../electron/services/autofill/quality/case-file'
import type { CorpusPage } from '../case-replay'
import { todoListToLinkedInstructions } from './todo-list-to-linked-instructions'

export interface SyntheticCase {
  case: QualityCase
  pages: Record<string, CorpusPage>
  blueprint?: DeliverableBlueprint
}

export const SYNTHETIC_CASES: SyntheticCase[] = [todoListToLinkedInstructions]
