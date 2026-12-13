/**
 * eval seam (docs/quality/process.md §0): the eval option `--type-on-saving-pages`.
 *
 * In the product no mode types into a page that saves answers while you type
 * (policy/execution-policy.ts `typeIntoAutosavingPage`, browser/autosave-guard.ts): the answers go to
 * a prepared file and the task is flagged. That table is not touched here. This option lets ONE
 * offline eval run type into such a page anyway, so the eval can measure whether each answer lands
 * in that page's own controls and reads back. Only saved pages are ever typed into: the item tab
 * serves nothing but the case's saved pages and refuses every write.
 *
 * The option is on only while ALL of these hold, checked when the run starts and again every time
 * the controller asks:
 *   1. eval mode (`isEvalMode()`: AUTOFILL_EVAL=1 in an unpackaged build);
 *   2. the app data folder is an isolated temp folder (`evalIsolationProblem()` is null);
 *   3. the network is sealed: the eval's fetch guard is the process's fetch and lets nothing through
 *      (replay; record mode lets the model providers through, so it is refused), and the item tab
 *      runs on the eval item session (saved pages only, writes refused, other schemes cancelled).
 *
 * Nothing else reaches it: no setting, no environment variable, no dev-harness route of its own. It is
 * asked for in the body of the eval run request (`EvalRunRequest.typeOnSavingPages`), which the dev
 * harness accepts only from an app in eval mode with isolated app data (`evalAccess()`), and the
 * controller reads it only through the eval overrides (`EvalOverrides.typeOnSavingPages`), which are
 * null in the product.
 */
import { mockBrowser } from '../mock-browser'
import { isSealedItemSession } from './case-pages'
import { evalIsolationProblem, isEvalMode } from './eval-mode'
import { fetchGuardBlocksAll } from './network-guard'

/** What the option depends on, read live. */
export interface SavingPageTypingConditions {
  evalMode: boolean
  /** `evalIsolationProblem()`: null when the app data folder is an isolated temp folder. */
  isolationProblem: string | null
  /** The eval fetch guard is installed and lets nothing through. */
  fetchGuardBlocksAll: boolean
  /** The item tab runs on the eval item session (saved pages only). */
  itemTabSealed: boolean
}

/** Why the option may not be on, or null when it may. Pure. */
export function savingPageTypingProblem(c: SavingPageTypingConditions): string | null {
  if (!c.evalMode) return 'not in eval mode'
  if (c.isolationProblem !== null) return `the app data folder is not isolated (${c.isolationProblem})`
  if (!c.fetchGuardBlocksAll) return 'the eval network guard is not active (or lets a host through)'
  if (!c.itemTabSealed) return 'the item tab is not on the saved-pages session'
  return null
}

/** The conditions as they are now in this process. */
export function currentSavingPageTypingConditions(): SavingPageTypingConditions {
  let itemTabSealed = false
  try {
    itemTabSealed = isSealedItemSession(mockBrowser.getWebContents()?.session)
  } catch {
    itemTabSealed = false
  }
  return {
    evalMode: isEvalMode(),
    isolationProblem: evalIsolationProblem(),
    fetchGuardBlocksAll: fetchGuardBlocksAll(),
    itemTabSealed
  }
}

/**
 * Before a run: the conditions that can be known before any case has opened its tab (the item tab is
 * checked per case, when the controller asks).
 */
export function savingPageTypingStartProblem(): string | null {
  const c = currentSavingPageTypingConditions()
  return savingPageTypingProblem({ ...c, itemTabSealed: true })
}

/** The controller's question, for a run that asked for the option: may it type into this saving page now? */
export function savingPageTypingAllowedNow(): boolean {
  return savingPageTypingProblem(currentSavingPageTypingConditions()) === null
}
