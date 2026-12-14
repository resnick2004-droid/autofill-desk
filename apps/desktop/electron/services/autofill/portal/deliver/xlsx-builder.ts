/**
 * Pure-JS Excel Workbook Builder powered by `exceljs`.
 *
 * Generates multi-sheet `.xlsx` deliverables with styled headers, parsed numeric/currency/percent
 * formats, auto-fitted column widths, and REAL live Excel formulas (`=SUM(...)`, `=AVERAGE(...)`,
 * `=STDEV.S(...)`) so quantitative assignments produce genuinely editable spreadsheets.
 */
import ExcelJS from 'exceljs'
import type { DeliverableBlueprint } from './deliverable-engine'

export interface WorkbookCellFormula {
  formula: string
  result?: number
}

export type WorkbookCellValue = string | number | WorkbookCellFormula

export interface WorkbookTableInput {
  sheetName: string
  headers: string[]
  rows: WorkbookCellValue[][]
  /** When true (default), appends live Excel SUM & AVERAGE summary rows for numeric columns. */
  summaryFormulas?: boolean
}

function sanitizeSheetName(raw: string, fallback: string, used: Set<string>): string {
  const base = String(raw || fallback)
    .replace(/[\\/*?:[\]]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 28) || fallback
  let name = base
  let n = 2
  while (used.has(name.toLowerCase())) {
    name = `${base.slice(0, 24)} ${n++}`
  }
  used.add(name.toLowerCase())
  return name
}

function columnLetter(oneBasedCol: number): string {
  let col = oneBasedCol
  let out = ''
  while (col > 0) {
    const rem = (col - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    col = Math.floor((col - 1) / 26)
  }
  return out
}

interface ParsedCell {
  value: string | number | { formula: string; result?: number }
  numFmt?: string
  isNumeric: boolean
}

function parseCellValue(raw: WorkbookCellValue): ParsedCell {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    return { value: raw, numFmt: Number.isInteger(raw) ? '#,##0' : '#,##0.00', isNumeric: true }
  }
  if (typeof raw === 'object' && raw !== null && 'formula' in raw) {
    return { value: raw, numFmt: '#,##0.00', isNumeric: true }
  }
  const s = String(raw ?? '').trim()
  if (!s) return { value: '', isNumeric: false }

  // Currency e.g. "$1,250.50" or "-$45.00"
  const currencyMatch = s.match(/^([+-]?)\$\s*([\d,]+(?:\.\d+)?)$/)
  if (currencyMatch) {
    const n = Number(`${currencyMatch[1]}${currencyMatch[2].replace(/,/g, '')}`)
    if (Number.isFinite(n)) return { value: n, numFmt: '$#,##0.00', isNumeric: true }
  }

  // Percentage e.g. "18.5%"
  const pctMatch = s.match(/^([+-]?[\d,]+(?:\.\d+)?)\s*%$/)
  if (pctMatch) {
    const n = Number(pctMatch[1].replace(/,/g, '')) / 100
    if (Number.isFinite(n)) return { value: n, numFmt: '0.0%', isNumeric: true }
  }

  // Plain number e.g. "1,420" or "-3.14"
  const numMatch = s.match(/^([+-]?[\d,]+(?:\.\d+)?)$/)
  if (numMatch) {
    const n = Number(numMatch[1].replace(/,/g, ''))
    if (Number.isFinite(n)) {
      return { value: n, numFmt: s.includes('.') ? '#,##0.00' : '#,##0', isNumeric: true }
    }
  }

  return { value: s, isNumeric: false }
}

/** Build a multi-sheet `.xlsx` Buffer with live Excel formulas and publication styling. */
export async function buildXlsxBuffer(opts: {
  title: string
  subtitle?: string
  tables: WorkbookTableInput[]
}): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  wb.creator = 'AutoFill Desk'
  wb.created = new Date()

  const usedNames = new Set<string>()
  const overview = wb.addWorksheet(sanitizeSheetName('Summary', 'Summary', usedNames))
  overview.getCell('A1').value = opts.title || 'Quantitative Deliverable'
  overview.getCell('A1').font = { name: 'Calibri', size: 16, bold: true, color: { argb: 'FF1E293B' } }
  if (opts.subtitle) {
    overview.getCell('A2').value = opts.subtitle
    overview.getCell('A2').font = { name: 'Calibri', size: 11, italic: true, color: { argb: 'FF475569' } }
  }
  overview.getCell('A4').value = 'Worksheet'
  overview.getCell('B4').value = 'Rows'
  overview.getCell('C4').value = 'Columns'
  for (const col of ['A4', 'B4', 'C4']) {
    const cell = overview.getCell(col)
    cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } }
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } }
  }

  let overviewRow = 5
  for (let tIdx = 0; tIdx < opts.tables.length; tIdx++) {
    const tbl = opts.tables[tIdx]
    const sheetName = sanitizeSheetName(tbl.sheetName, `Table ${tIdx + 1}`, usedNames)
    const ws = wb.addWorksheet(sheetName, { views: [{ state: 'frozen', ySplit: 1 }] })

    overview.getRow(overviewRow++).values = [sheetName, tbl.rows.length, tbl.headers.length]

    const headerRow = ws.addRow(tbl.headers)
    headerRow.height = 24
    headerRow.eachCell((cell) => {
      cell.font = { name: 'Calibri', size: 11, bold: true, color: { argb: 'FFFFFFFF' } }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E3A5F' } }
      cell.alignment = { vertical: 'middle', horizontal: 'left' }
      cell.border = { bottom: { style: 'medium', color: { argb: 'FF0F172A' } } }
    })

    const colNumericCounts = new Array<number>(tbl.headers.length).fill(0)
    const colNumFmts = new Array<string | undefined>(tbl.headers.length).fill(undefined)

    const dataStartRow = 2
    for (let rIdx = 0; rIdx < tbl.rows.length; rIdx++) {
      const parsedCells = tbl.headers.map((_, cIdx) => parseCellValue(tbl.rows[rIdx]?.[cIdx] ?? ''))
      const excelRow = ws.addRow(parsedCells.map((p) => p.value))
      excelRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
        const p = parsedCells[colNum - 1]
        if (p?.isNumeric) {
          colNumericCounts[colNum - 1] += 1
          if (p.numFmt) {
            cell.numFmt = p.numFmt
            colNumFmts[colNum - 1] = colNumFmts[colNum - 1] || p.numFmt
          }
          cell.alignment = { horizontal: 'right', vertical: 'middle' }
        } else {
          cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true }
        }
        cell.font = { name: 'Calibri', size: 10.5, color: { argb: 'FF0F172A' } }
        if (rIdx % 2 === 1) {
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF8FAFC' } }
        }
      })
    }
    const dataEndRow = dataStartRow + tbl.rows.length - 1

    const addSummary = tbl.summaryFormulas !== false
    const hasNumericCol = colNumericCounts.some((c) => c >= 2)
    if (addSummary && hasNumericCol && dataEndRow > dataStartRow) {
      const sumValues: WorkbookCellValue[] = tbl.headers.map((_, cIdx) => {
        if (cIdx === 0) return 'Total (SUM)'
        if (colNumericCounts[cIdx] >= 2) {
          const col = columnLetter(cIdx + 1)
          return { formula: `SUM(${col}${dataStartRow}:${col}${dataEndRow})` }
        }
        return ''
      })
      const avgValues: WorkbookCellValue[] = tbl.headers.map((_, cIdx) => {
        if (cIdx === 0) return 'Average (AVERAGE)'
        if (colNumericCounts[cIdx] >= 2) {
          const col = columnLetter(cIdx + 1)
          return { formula: `AVERAGE(${col}${dataStartRow}:${col}${dataEndRow})` }
        }
        return ''
      })

      for (const summaryVals of [sumValues, avgValues]) {
        const sRow = ws.addRow(summaryVals)
        sRow.eachCell({ includeEmpty: true }, (cell, colNum) => {
          cell.font = { name: 'Calibri', size: 10.5, bold: true, color: { argb: 'FF1E293B' } }
          cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } }
          cell.border = { top: { style: 'thin', color: { argb: 'FF94A3B8' } } }
          if (colNum > 1 && colNumFmts[colNum - 1]) {
            cell.numFmt = colNumFmts[colNum - 1]!
            cell.alignment = { horizontal: 'right', vertical: 'middle' }
          }
        })
      }
    }

    // Auto-fit column widths safely
    ws.columns.forEach((col, cIdx) => {
      let maxLen = String(tbl.headers[cIdx] ?? '').length + 4
      for (const row of tbl.rows) {
        const v = row[cIdx]
        const len = typeof v === 'object' && v !== null ? 14 : String(v ?? '').length + 3
        if (len > maxLen) maxLen = len
      }
      col.width = Math.max(12, Math.min(42, maxLen))
    })
  }

  overview.getColumn(1).width = 34
  overview.getColumn(2).width = 12
  overview.getColumn(3).width = 12

  const out = await wb.xlsx.writeBuffer()
  return Buffer.isBuffer(out) ? out : Buffer.from(out)
}

/**
 * Extract quantitative tables from a deliverable blueprint's slides (`tableRows`) so decks or
 * papers containing real numeric data automatically receive a companion editable `.xlsx` workbook.
 */
export function extractQuantTablesFromBlueprint(bp: DeliverableBlueprint): WorkbookTableInput[] {
  const tables: WorkbookTableInput[] = []
  for (const slide of bp.slides || []) {
    const rows = slide.tableRows
    if (!Array.isArray(rows) || rows.length < 3) continue
    const headers = rows[0].map((h) => String(h || '').trim())
    const body = rows.slice(1)
    if (headers.length < 2) continue

    // Require at least 2 numeric cells across the table body so pure-text comparison tables stay out
    let numericCells = 0
    for (const r of body) {
      for (let c = 1; c < headers.length; c++) {
        if (parseCellValue(String(r[c] ?? '')).isNumeric) numericCells += 1
      }
    }
    if (numericCells < 2) continue

    tables.push({
      sheetName: slide.heading || `Data ${tables.length + 1}`,
      headers,
      rows: body,
      summaryFormulas: true
    })
  }
  return tables
}
