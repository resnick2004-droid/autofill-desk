/**
 * Model-name check (free: no network, no API key). Intent: a model name the product sends must be
 * one the provider accepts, so a misspelt name (the dotted `claude-sonnet-5.5` sent to Anthropic's
 * own API) fails in this check, not on a paid call. Source: the code-health part of the approved
 * plan; the Anthropic spelling fix is NOT-22 on main.
 *
 * Fixture: the real router (resolveModelForProvider) and the real product sources. Expected values
 * come from LLM_MODEL_CATALOG, the list every provider is checked against.
 *
 * Standalone script: run by scripts/tests/run-standalone.mjs.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, relative } from 'node:path'
import { LLM_MODEL_CATALOG } from '../../electron/services/autofill/llm-model-catalog'
import { resolveModelForProvider, type EngineTier, type LlmProvider, type LlmTaskRole } from '../../electron/services/autofill/llm-router'

const PROVIDERS = Object.keys(LLM_MODEL_CATALOG) as LlmProvider[]
const TIERS: EngineTier[] = ['turbo', 'deep']
const ROLES: Array<LlmTaskRole | undefined> = [undefined, 'scan', 'vision', 'solve-turbo', 'solve-deep', 'deliverable']
const ALL_KNOWN = new Set(PROVIDERS.flatMap((p) => LLM_MODEL_CATALOG[p].models))

// Quoted literals in a model's namespace only (gemini-, claude-, ...): header names and connector names are not model IDs.
const MODEL_LITERAL = /['"`]((?:gemini-|claude-|gpt-|llama-|autofill-cloud\/|(?:anthropic|openai|google|openrouter)\/)[a-z0-9./-]*[a-z0-9])['"`]/g

// A check over one source text: the literal names in it that no provider accepts.
function unknownModelLiterals(sourceText: string): string[] {
  const unknown: string[] = []
  for (const match of sourceText.matchAll(MODEL_LITERAL)) {
    if (!ALL_KNOWN.has(match[1])) unknown.push(match[1])
  }
  return unknown
}

// The source tree is live while this check runs: `sed -i` and editors save through a temporary
// file (BSD sed's is `.!<pid>!name.ts`) renamed over its target, so an entry can be listed and be
// gone before it is opened. A gone entry is not product code, and its text is read under the
// target's name, so it is skipped. Any other error, and a missing top-level folder, still fail.
function unlessGone<T>(read: () => T): T | undefined {
  try {
    return read()
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
    throw error
  }
}

function productSources(dir: string): string[] {
  const found: string[] = []
  // The entry's type comes from the listing itself, so no separate stat can find it gone.
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      if (entry.name !== 'node_modules') found.push(...(unlessGone(() => productSources(full)) ?? []))
    } else if (/\.tsx?$/.test(entry.name) && !/\.test\.tsx?$|\.generated\.ts$|\.d\.ts$/.test(entry.name)) {
      found.push(full)
    }
  }
  return found
}

// Each quoted model name no provider accepts, in each listed file still there when it is read.
function unknownModelNamesIn(files: string[]): Array<{ file: string; name: string }> {
  const found: Array<{ file: string; name: string }> = []
  for (const file of files) {
    const text = unlessGone(() => readFileSync(file, 'utf8'))
    if (text === undefined) continue
    for (const name of unknownModelLiterals(text)) found.push({ file, name })
  }
  return found
}

function clearEnvOverrides(): void {
  // A developer's AUTOFILL_MODEL_* override would change what the router returns; this check is about the defaults.
  for (const key of Object.keys(process.env)) if (key.startsWith('AUTOFILL_MODEL_')) delete process.env[key]
}

export function suite(): void {
  clearEnvOverrides()

  // 1. Every name the router can return, per provider, is in that provider's catalog and in its format.
  const returned = new Map<LlmProvider, Set<string>>()
  for (const provider of PROVIDERS) {
    const names = new Set<string>()
    for (const tier of TIERS) for (const role of ROLES) names.add(resolveModelForProvider(provider, tier, undefined, role))
    returned.set(provider, names)
    for (const name of names) {
      assert.ok(LLM_MODEL_CATALOG[provider].models.includes(name), `${provider}: the router returns ${name}, which is not in the catalog`)
    }
  }

  // 2. Every catalog name matches its provider's own spelling rule.
  for (const provider of PROVIDERS) {
    for (const name of LLM_MODEL_CATALOG[provider].models) {
      assert.match(name, LLM_MODEL_CATALOG[provider].format, `${provider}: ${name} does not match the provider's name format`)
    }
  }

  // 3. The check itself catches a dotted Anthropic name: the bug NOT-22 fixed.
  assert.deepEqual(unknownModelLiterals(`const m = 'claude-sonnet-5.5'`), ['claude-sonnet-5.5'])
  assert.deepEqual(unknownModelLiterals(`const m = 'claude-sonnet-5-5'`), [])

  // 4. A file the scan lists and `sed -i` renames away before it is read does not stop the check, and
  // the edit is still checked under its target's name. Intent: the bug this fixes, where one run in
  // ten failed with ENOENT on sed's temporary file while an edit ran in the scanned tree.
  const scratch = mkdtempSync(join(tmpdir(), 'model-catalog-'))
  try {
    const target = join(scratch, 'llm-router.ts')
    const sedTemporary = join(scratch, '.!4242!llm-router.ts')
    writeFileSync(target, "      return 'claude-sonnet-5-5'\n")
    writeFileSync(sedTemporary, "      return 'claude-sonnet-5.5'\n")
    const listed = productSources(scratch)
    renameSync(sedTemporary, target)
    assert.deepEqual(unknownModelNamesIn(listed), [{ file: target, name: 'claude-sonnet-5.5' }])
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }

  // 5. Every quoted model name in product code is a known name.
  const root = join(process.cwd(), 'apps/desktop')
  const problems = ['electron', 'src']
    .flatMap((dir) => unknownModelNamesIn(productSources(join(root, dir))))
    .map(({ file, name }) => `${relative(root, file)}: '${name}' is not a model any provider accepts`)
  assert.deepEqual(problems, [], `Unknown model names in product code:\n${problems.join('\n')}`)

  console.log('model-catalog.test.ts')
  console.log(`  ok - ${ALL_KNOWN.size} catalog models across ${PROVIDERS.length} providers; every router default is listed`)
  console.log('PASS (5 checks)')
}

suite()
