import { evaluateMathExpression } from './portal/stem/math-verifier'

const SAFE_CALC_IDENTIFIERS = new Set([
  'Math',
  'sqrt',
  'pow',
  'abs',
  'log',
  'log10',
  'exp',
  'sin',
  'cos',
  'tan',
  'round',
  'floor',
  'ceil',
  'min',
  'max',
  'PI',
  'E'
])

/**
 * Sandboxed pure-arithmetic expression evaluator for quantitative homework (statistics, math,
 * economics, finance, physics, chemistry). Strictly allowlists numbers, arithmetic operators,
 * parentheses, and safe Math.* functions — rejects any other identifier or syntax.
 */
export function evaluateSafeCalcExpr(expr: string, roundTo?: number): string | null {
  const cleaned = expr.trim()
  if (!cleaned || cleaned.length > 1800) return null
  const simpleAllowed = !/[^0-9A-Za-z_+\-*/().,\s]/.test(cleaned)
  if (simpleAllowed) {
    const idents = cleaned.match(/[A-Za-z_][A-Za-z0-9_]*/g) ?? []
    const allLegacy = idents.every((id) => SAFE_CALC_IDENTIFIERS.has(id))
    if (allLegacy) {
      try {
        const val = Function(`"use strict"; return (${cleaned});`)() as unknown
        if (typeof val === 'number' && Number.isFinite(val)) {
          if (typeof roundTo === 'number' && Number.isInteger(roundTo) && roundTo >= 0 && roundTo <= 8) {
            return val.toFixed(roundTo)
          }
          return String(Number(val.toPrecision(12)))
        }
      } catch {
        // Fall through to mathjs engine below
      }
    }
  }
  const mathRes = evaluateMathExpression(cleaned, roundTo)
  return mathRes ? mathRes.formatted : null
}

/**
 * Parse a JSON response from the DOM solver with resilient recovery if the model wraps output
 * in markdown fences or gets truncated mid-array by MAX_TOKENS.
 */
export function parseSolverJsonWithRepair(raw: string): {
  parsed: { answers?: unknown[] } | null
  repaired: boolean
} {
  const trimmed = raw.trim()
  if (!trimmed) return { parsed: null, repaired: false }

  // 1) Fast path: valid JSON directly
  try {
    const direct = JSON.parse(trimmed) as { answers?: unknown[] }
    if (direct && typeof direct === 'object') {
      return { parsed: direct, repaired: false }
    }
  } catch {
    // Fall through to repair
  }

  // 2) Strip accidental markdown fences (```json ... ```)
  const fenceMatch = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i)
  const candidate = fenceMatch ? fenceMatch[1].trim() : trimmed
  try {
    const unfenced = JSON.parse(candidate) as { answers?: unknown[] }
    if (unfenced && typeof unfenced === 'object') {
      return { parsed: unfenced, repaired: true }
    }
  } catch {
    // Fall through to truncated-array recovery
  }

  // 3) Truncated `{"answers":[ {...}, {...}, { partial...` recovery:
  //    Walk characters tracking string escapes and brace depth inside the `answers` array,
  //    and salvage every complete top-level `{...}` answer object before truncation!
  const arrStart = candidate.indexOf('[')
  if (arrStart === -1) return { parsed: null, repaired: false }

  const salvaged: unknown[] = []
  let inString = false
  let escaped = false
  let depth = 0
  let objStart = -1

  for (let i = arrStart + 1; i < candidate.length; i++) {
    const ch = candidate[i]
    if (inString) {
      if (escaped) {
        escaped = false
      } else if (ch === '\\') {
        escaped = true
      } else if (ch === '"') {
        inString = false
      }
      continue
    }
    if (ch === '"') {
      inString = true
      continue
    }
    if (ch === '{') {
      if (depth === 0) objStart = i
      depth += 1
    } else if (ch === '}') {
      depth -= 1
      if (depth === 0 && objStart !== -1) {
        const slice = candidate.slice(objStart, i + 1)
        try {
          const obj = JSON.parse(slice)
          if (obj && typeof obj === 'object') salvaged.push(obj)
        } catch {
          // Skip malformed object
        }
        objStart = -1
      }
    } else if (ch === ']' && depth === 0) {
      break
    }
  }

  if (salvaged.length > 0) {
    return { parsed: { answers: salvaged }, repaired: true }
  }
  return { parsed: null, repaired: false }
}

