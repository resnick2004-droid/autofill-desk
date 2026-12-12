/**
 * Writer of a rich-text (contenteditable) box. With `rich` blocks (format/markup.ts, read once in
 * Node) it builds the box's own elements — paragraphs, headings, lists, emphasis, links, tables —
 * node by node, never innerHTML. Without them: blank-line-separated paragraphs become <p> elements
 * so a multi-paragraph post doesn't collapse into one block; single-line text stays plain.
 */
import { AF_WRITTEN_ATTR } from '../shared/attributes'

function buildRichBlocks(doc: any, el: any, blocks: any[]): void {
  function addRuns(parent: any, runs: any[]): void {
    for (let i = 0; i < runs.length; i++) {
      const r = runs[i]
      if (r.br) {
        parent.appendChild(doc.createElement('br'))
        continue
      }
      let node = doc.createTextNode(r.text)
      const tags: string[] = []
      if (r.code) tags.push('code')
      if (r.strike) tags.push('s')
      if (r.italic) tags.push('em')
      if (r.bold) tags.push('strong')
      if (r.href) tags.push('a')
      for (let t = 0; t < tags.length; t++) {
        const w = doc.createElement(tags[t])
        w.appendChild(node)
        node = w
      }
      if (r.href) node.setAttribute('href', r.href)
      parent.appendChild(node)
    }
  }
  function block(tag: string, runs: any[] | null | undefined, parent?: any): any {
    const n = doc.createElement(tag)
    addRuns(n, runs || [])
    ;(parent || el).appendChild(n)
    return n
  }
  let open: Array<{ list: any; id: any; li: any }> = []
  for (let b = 0; b < blocks.length; b++) {
    const bl = blocks[b]
    if (bl.kind === 'item') {
      while (open.length > bl.depth + 1) open.pop()
      if (open.length === bl.depth + 1 && open[bl.depth].id !== bl.listId) open.pop()
      while (open.length < bl.depth + 1) {
        const host = open.length > 0 && open[open.length - 1].li ? open[open.length - 1].li : el
        const list = doc.createElement(bl.ordered ? 'ol' : 'ul')
        if (bl.ordered && bl.number !== 1 && open.length === bl.depth) list.setAttribute('start', String(bl.number))
        host.appendChild(list)
        open.push({ list: list, id: open.length === bl.depth ? bl.listId : -1, li: null })
      }
      const li = doc.createElement('li')
      addRuns(li, bl.runs)
      open[bl.depth].list.appendChild(li)
      open[bl.depth].li = li
      continue
    }
    if (bl.kind === 'paragraph' && bl.indent && open.length >= bl.indent && open[bl.indent - 1].li) {
      while (open.length > bl.indent) open.pop()
      block('p', bl.runs, open[bl.indent - 1].li)
      continue
    }
    open = []
    if (bl.kind === 'heading') {
      block('h' + Math.min(6, Math.max(3, bl.level + 1)), bl.runs)
    } else if (bl.kind === 'paragraph') {
      if (bl.quote) block('p', bl.runs, block('blockquote', []))
      else block('p', bl.runs)
    } else if (bl.kind === 'code') {
      const pre = doc.createElement('pre')
      pre.appendChild(doc.createTextNode(bl.text))
      el.appendChild(pre)
    } else if (bl.kind === 'table') {
      const table = doc.createElement('table')
      const body = doc.createElement('tbody')
      table.appendChild(body)
      for (let r2 = 0; r2 < bl.rows.length; r2++) {
        const tr = doc.createElement('tr')
        for (let c = 0; c < bl.rows[r2].length; c++) block(bl.header && r2 === 0 ? 'th' : 'td', bl.rows[r2][c], tr)
        body.appendChild(tr)
      }
      el.appendChild(table)
    }
  }
}

export function writeRichText(el: any, value: unknown, rich: any[] | undefined): void {
  try {
    el.setAttribute(AF_WRITTEN_ATTR, '1')
  } catch (e) {}
  const text = String(value == null ? '' : value)
  const doc = el.ownerDocument || document
  if (rich && rich.length) {
    while (el.firstChild) el.removeChild(el.firstChild)
    buildRichBlocks(doc, el, rich)
    return
  }
  if (text.indexOf('\n') < 0) {
    el.textContent = text
    return
  }
  while (el.firstChild) el.removeChild(el.firstChild)
  const paras = text.split(/\n{2,}/)
  for (let pi = 0; pi < paras.length; pi++) {
    const p = doc.createElement('p')
    const lines = paras[pi].split('\n')
    for (let li2 = 0; li2 < lines.length; li2++) {
      if (li2 > 0) p.appendChild(doc.createElement('br'))
      p.appendChild(doc.createTextNode(lines[li2]))
    }
    el.appendChild(p)
  }
}
