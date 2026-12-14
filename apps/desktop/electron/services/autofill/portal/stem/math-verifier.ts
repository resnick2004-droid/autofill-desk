/**
 * Pure-JS Deterministic STEM Verification Engine (mathjs + nerdamer, 0 LLM tokens, <10 ms).
 *
 * Evaluates numeric, unit-aware, matrix, and statistical expressions (`mathjs`), performs symbolic
 * differentiation, integration, equation solving, and algebraic equivalence checks (`nerdamer`),
 * and parses LaTeX expressions safely in-process without Python or external binaries.
 */
import { create, all } from 'mathjs'
import nerdamer from 'nerdamer'

const safeMath = create(all)
// Disable dangerous dynamic extension hooks on our local mathjs instance
safeMath.import(
  {
    import: () => {
      throw new Error('Function import is disabled')
    },
    createUnit: () => {
      throw new Error('Function createUnit is disabled')
    },
    reviver: () => {
      throw new Error('Function reviver is disabled')
    }
  },
  { override: true }
)

const MAX_EXPR_CHARS = 1200

export interface MathEvalResult {
  formatted: string
  numericValue?: number
  unit?: string
}

function normalizeMathInput(raw: string): string {
  return String(raw || '')
    .trim()
    .replace(/×/g, '*')
    .replace(/÷/g, '/')
    .replace(/−/g, '-')
    .replace(/π/g, 'pi')
}

/**
 * Evaluate a numeric, unit-converting, statistical, or matrix expression via mathjs.
 * Examples: `"12 cm to inch"`, `"std([10, 12, 14, 16])"`, `"2^10 + sqrt(144)"`, `"det([[1,2],[3,4]])"`.
 */
export function evaluateMathExpression(expr: string, roundTo?: number): MathEvalResult | null {
  const cleaned = normalizeMathInput(expr)
  if (!cleaned || cleaned.length > MAX_EXPR_CHARS) return null

  try {
    const res = safeMath.evaluate(cleaned)
    if (typeof res === 'number' && Number.isFinite(res)) {
      const formatted =
        typeof roundTo === 'number' && Number.isInteger(roundTo) && roundTo >= 0 && roundTo <= 8
          ? res.toFixed(roundTo)
          : String(Number(res.toPrecision(12)))
      return { formatted, numericValue: res }
    }
    if (res && typeof res === 'object' && 'isUnit' in res && (res as { isUnit?: boolean }).isUnit) {
      const unitObj = res as { toNumber?: () => number; formatUnits?: () => string; toString: () => string }
      const num = typeof unitObj.toNumber === 'function' ? unitObj.toNumber() : undefined
      const unitStr = typeof unitObj.formatUnits === 'function' ? unitObj.formatUnits() : undefined
      if (typeof num === 'number' && Number.isFinite(num) && unitStr) {
        const numStr =
          typeof roundTo === 'number' && Number.isInteger(roundTo) && roundTo >= 0 && roundTo <= 8
            ? num.toFixed(roundTo)
            : String(Number(num.toPrecision(8)))
        return { formatted: `${numStr} ${unitStr}`, numericValue: num, unit: unitStr }
      }
      return { formatted: unitObj.toString(), unit: unitStr }
    }
    if (res !== undefined && res !== null && typeof res !== 'function') {
      const text = safeMath.format(res, { precision: 10 })
      if (text && text !== 'undefined' && text !== 'NaN') {
        return { formatted: text }
      }
    }
    return null
  } catch {
    return null
  }
}

/** Symbolic derivative with respect to `variable` (default `x`). */
export function differentiateExpression(expr: string, variable = 'x'): string | null {
  const cleaned = normalizeMathInput(expr)
  if (!cleaned || cleaned.length > MAX_EXPR_CHARS) return null
  try {
    const out = nerdamer(`diff(${cleaned}, ${variable})`).toString()
    return out ? out.trim() : null
  } catch {
    return null
  }
}

/** Symbolic indefinite integral with respect to `variable` (default `x`). */
export function integrateExpression(expr: string, variable = 'x'): string | null {
  const cleaned = normalizeMathInput(expr)
  if (!cleaned || cleaned.length > MAX_EXPR_CHARS) return null
  try {
    const out = nerdamer(`integrate(${cleaned}, ${variable})`).toString()
    return out ? out.trim() : null
  } catch {
    return null
  }
}

/** Solve a symbolic equation (e.g. `"2*x + 6 = 14"` or `"x^2 - 5*x + 6 = 0"`) for `variable`. */
export function solveSymbolicEquation(equation: string, variable = 'x'): string[] {
  const cleaned = normalizeMathInput(equation)
  if (!cleaned || cleaned.length > MAX_EXPR_CHARS) return []
  try {
    const raw = nerdamer(`solve(${cleaned}, ${variable})`).toString().trim()
    if (!raw) return []
    const inner = raw.replace(/^[\[{]\s*|\s*[\]}]$/g, '').trim()
    if (!inner) return []
    return inner
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
  } catch {
    return []
  }
}

/** Convert a LaTeX math expression (e.g. `\\frac{x^2 - 1}{x - 1}`) to plain symbolic notation. */
export function latexToExpression(latex: string): string | null {
  const cleaned = String(latex || '').trim()
  if (!cleaned || cleaned.length > MAX_EXPR_CHARS) return null
  try {
    const converted = nerdamer.convertFromLaTeX(cleaned).toString()
    return converted ? converted.trim() : null
  } catch {
    return null
  }
}

/**
 * Check whether two algebraic/numeric expressions are mathematically equivalent
 * (e.g. `"(x + 1)^2"` and `"x^2 + 2*x + 1"`, or `"1/2"` and `"0.5"`).
 */
export function areExpressionsEquivalent(exprA: string, exprB: string): boolean {
  const a = normalizeMathInput(exprA)
  const b = normalizeMathInput(exprB)
  if (!a || !b) return false
  if (a === b) return true

  // 1. Fast numeric equality via mathjs
  const evalA = evaluateMathExpression(a)
  const evalB = evaluateMathExpression(b)
  if (
    evalA?.numericValue !== undefined &&
    evalB?.numericValue !== undefined &&
    evalA.unit === evalB.unit
  ) {
    return Math.abs(evalA.numericValue - evalB.numericValue) <= 1e-6 * Math.max(1, Math.abs(evalA.numericValue))
  }

  // 2. Symbolic difference simplification via nerdamer
  try {
    const diff = nerdamer(`expand((${a}) - (${b}))`).toString().trim()
    if (diff === '0') return true
    const simplified = nerdamer(`simplify((${a}) - (${b}))`).toString().trim()
    if (simplified === '0') return true
  } catch {
    // Fall through to multi-point numeric sampling
  }

  // 3. Deterministic multi-point numeric check for single-variable expressions in x
  const samplePoints = [-2.3, -0.7, 1.4, 3.1]
  try {
    let checked = 0
    for (const pt of samplePoints) {
      const va = safeMath.evaluate(a, { x: pt })
      const vb = safeMath.evaluate(b, { x: pt })
      if (typeof va !== 'number' || typeof vb !== 'number' || !Number.isFinite(va) || !Number.isFinite(vb)) {
        return false
      }
      if (Math.abs(va - vb) > 1e-5 * Math.max(1, Math.abs(va))) return false
      checked += 1
    }
    return checked === samplePoints.length
  } catch {
    return false
  }
}
