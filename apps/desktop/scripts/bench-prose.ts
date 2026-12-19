/**
 * Statistical Prose Quality Benchmark CLI (`npm run bench:prose [optional file paths...]`).
 *
 * Scores built-in control samples (stiff template prose vs. natural college prose) plus any
 * real `.md` / `.txt` deliverables passed on the CLI (or local proof scripts) across all 6
 * objective computational-linguistics dimensions in <100 ms with 0 LLM spend.
 */
import { existsSync, readFileSync } from 'node:fs'
import { basename, join } from 'node:path'
import { homedir } from 'node:os'
import {
  analyzeProseMetrics,
  type ProseGenre,
  type ProseMetricsReport
} from '../electron/services/autofill/portal/writing/prose-metrics'
import { gradePptxBuffer } from '../electron/services/autofill/quality/quality-grader'

interface BenchSample {
  name: string
  genre: ProseGenre
  text: string
}

const CONTROL_STIFF_AI_PAPER = `
In today's rapidly evolving landscape, sustainable tourism serves as a vital catalyst for economic resilience. Furthermore, it is important to note that local communities play a crucial role in fostering environmental stewardship. Moreover, tourism operators must delve into multifaceted strategies to navigate emerging challenges. Consequently, businesses that prioritize sustainability ultimately pave the way for long-term prosperity. Additionally, policymakers play a pivotal role in establishing frameworks that underscore ecological preservation. Notably, rising labor costs present a significant challenge for hospitality enterprises across the region. Furthermore, shifting consumer preferences require organizations to adopt innovative approaches to remain competitive. Crucially, balancing economic growth with environmental protection remains a complex endeavor. In conclusion, sustainable tourism represents a testament to the enduring importance of strategic planning in today's modern world.
`

const CONTROL_NATURAL_COLLEGE_PAPER = `
Hawaii's tourism economy sits on an awkward fault line. On one hand, visitor spending supports roughly a fifth of state output; on the other, outside shocks hit arrivals hard and fast. Bonham et al. (2006) showed something counterintuitive after 9/11: while international visitors fell sharply, domestic travelers from the U.S. mainland actually grew enough to keep Hawaii's hotels busy. People skipped overseas flights and picked a destination that felt tropical without needing a passport.

Two decades later, the pressures look different. Total state employment has barely moved since mid-2024, and Indeed job postings sit well below their 2022 peak. At the same time, Hawaii's minimum wage climbs to $16 an hour on January 1 and $18 by 2028, directly affecting roughly 32,000 workers. For a small tour company on Oahu, that creates a squeeze on both ends. Payroll rises for check-in staff and guides, yet mainland families worried about a national downturn can easily skip a $95 boat trip and snorkel from the beach for free.

That does not mean small operators are helpless. Pratt and Blake (2009) noted that when U.S.-flagged cruise ships home-ported in Hawaii in 2004, local tax and crew spending stayed inside the state economy. Local tour operators can borrow the same logic on a smaller scale: cap group sizes at 10, offer discounted kamaaina rates on slow Tuesdays, and lean on cultural storytelling that generic Waikiki catamarans cannot copy.
`

const CONTROL_NATURAL_SCRIPT = `
Hi everyone. My business is Ko'olau Reef and Canoe Tours, a small outrigger canoe outfit based at He'eia Kea Small Boat Harbor on Windward Oahu.

Why Kaneohe Bay? Simple: it's sheltered, away from crowded Waikiki, and tied to a real cultural story. Our guides paddle small groups out to the sandbar, point out the traditional Hawaiian fishponds along the shore, and only allow reef-safe sunscreen at the snorkel stop.

Our main market is mainland U.S. families and couples. Bonham and colleagues found that after 9/11, mainland arrivals grew enough to offset international declines, so domestic visitors have been Hawaii's steadiest base. On slow weekdays, we also offer kamaaina rates for locals. In Week 6 terms, that's price discrimination across two groups with different elasticities.

Now look at the current economy. State hiring has cooled since mid-2024, and the minimum wage jumps to $16 on January 1 on its way to $18 by 2028. That lifts pay for our check-in helpers and pushes guide wages up too. Still, a slower job market means fewer people quitting, so keeping good guides actually gets easier.
`

function inferGenreFromFilename(filePath: string): ProseGenre {
  const lower = basename(filePath).toLowerCase()
  if (/script|presenter|teleprompter/.test(lower)) return 'script'
  if (/discussion|reply|post|reflection/.test(lower)) return 'discussion'
  if (/slide/.test(lower)) return 'slides'
  return 'paper'
}

function pad(s: string, width: number): string {
  return s.length >= width ? s.slice(0, width) : s + ' '.repeat(width - s.length)
}

function formatRow(name: string, r: ProseMetricsReport): string {
  const status = r.passing ? 'PASS' : 'FAIL'
  const fails = r.bands.filter((b) => b.status === 'fail').map((b) => b.id).join(',') || '—'
  return [
    pad(name, 34),
    pad(r.genre, 10),
    pad(String(r.wordCount), 6),
    pad(String(r.mtld), 7),
    pad(String(r.burstiness), 7),
    pad(`${r.openerEntropyBits}b`, 7),
    pad(`${r.discourseMarkerPer1k}/1k`, 9),
    pad(`G${r.fleschKincaidGrade}`, 7),
    pad(`${r.passiveVoicePct}%`, 7),
    pad(`${r.specificityPer100}`, 7),
    pad(`${r.overallScore}/100`, 8),
    pad(status, 5),
    fails
  ].join(' | ')
}

function main(): void {
  const samples: BenchSample[] = [
    { name: 'Control: Stiff AI Slop Essay', genre: 'paper', text: CONTROL_STIFF_AI_PAPER },
    { name: 'Control: Natural College Paper', genre: 'paper', text: CONTROL_NATURAL_COLLEGE_PAPER },
    { name: 'Control: Natural Spoken Script', genre: 'script', text: CONTROL_NATURAL_SCRIPT }
  ]

  const cliPaths = process.argv.slice(2).filter((p) => !p.startsWith('-'))
  const candidates =
    cliPaths.length > 0
      ? cliPaths
      : [
          join(
            homedir(),
            'Documents/AutoFill Deliverables/Human-Archetypes-Proof/2-Consulting-Brief/Koʻolau Reef & Canoe Tours - Speaker Script.md'
          ),
          join(
            homedir(),
            'Library/Application Support/Claude/scratch-workspaces/f5ffa3a3-9fb9-4ff8-8b56-c9a576cf3162/dfbce96e-53a7-4a25-8970-278de721430d/scratch-2026-12-15-30ffa0/Presenter_Script.md'
          )
        ]

  for (const p of candidates) {
    if (!existsSync(p)) continue
    try {
      const text = readFileSync(p, 'utf8')
      samples.push({
        name: `Real: ${basename(p).slice(0, 28)}`,
        genre: inferGenreFromFilename(p),
        text
      })
    } catch {
      /* skip unreadable */
    }
  }

  console.log('\nStatistical Prose Quality Benchmark (compromise + text-readability + MTLD)\n')
  const header = [
    pad('Sample', 34),
    pad('Genre', 10),
    pad('Words', 6),
    pad('MTLD', 7),
    pad('Burst', 7),
    pad('SynEnt', 7),
    pad('Signpost', 9),
    pad('Grade', 7),
    pad('Passv', 7),
    pad('Spec', 7),
    pad('Score', 8),
    pad('Stat', 5),
    'Failed Bands'
  ].join(' | ')
  console.log(header)
  console.log('-'.repeat(header.length))

  for (const s of samples) {
    const report = analyzeProseMetrics(s.text, s.genre)
    console.log(formatRow(s.name, report))
  }

  // Slide Visual Craft Scorecard (.pptx OOXML audit — 0 LLM tokens)
  const pptxArgs = cliPaths.filter((p) => p.toLowerCase().endsWith('.pptx'))
  const pptxCandidates =
    pptxArgs.length > 0
      ? pptxArgs
      : [
          join(
            homedir(),
            'Documents/AutoFill Deliverables/Human-Archetypes-Proof/1-Swiss-Editorial/Koʻolau Reef & Canoe Tours - Slides.pptx'
          ),
          join(
            homedir(),
            'Documents/AutoFill Deliverables/Human-Archetypes-Proof/2-Consulting-Brief/Koʻolau Reef & Canoe Tours - Slides.pptx'
          ),
          join(
            homedir(),
            'Documents/AutoFill Deliverables/Human-Archetypes-Proof/3-Whiteboard-Sketchnote/Koʻolau Reef & Canoe Tours - Slides.pptx'
          ),
          join(
            homedir(),
            'Library/Application Support/Claude/scratch-workspaces/f5ffa3a3-9fb9-4ff8-8b56-c9a576cf3162/dfbce96e-53a7-4a25-8970-278de721430d/scratch-2026-12-15-30ffa0/Malama_Kai_Final_Project.pptx'
          )
        ].filter((p) => existsSync(p))

  if (pptxCandidates.length > 0) {
    console.log('\nSlide Visual Craft Scorecard (OOXML audit — 0 LLM tokens)\n')
    const sHeader = [
      pad('Deck', 34),
      pad('Slides', 7),
      pad('Media%', 7),
      pad('Boxes', 7),
      pad('Layouts', 8),
      pad('Words/S', 8),
      pad('Colon%', 7),
      pad('Visual', 7),
      pad('AntiSlop', 9),
      pad('Composite', 9)
    ].join(' | ')
    console.log(sHeader)
    console.log('-'.repeat(sHeader.length))
    for (const p of pptxCandidates) {
      try {
        const score = gradePptxBuffer(readFileSync(p))
        const label = p.includes('Human-Archetypes-Proof')
          ? basename(join(p, '..')).slice(0, 34)
          : basename(p).slice(0, 34)
        console.log(
          [
            pad(label, 34),
            pad(String(score.slideCount), 7),
            pad(`${score.visualMediaDensityPct}%`, 7),
            pad(String(score.avgBorderedBoxesPerSlide), 7),
            pad(String(score.layoutSignatureCount), 8),
            pad(String(score.avgWordsPerContentSlide), 8),
            pad(`${score.colonHeadlinePct}%`, 7),
            pad(`${score.visualCraftScore}`, 7),
            pad(`${score.antiSlopScore}`, 9),
            pad(`${score.compositeScore}/100`, 9)
          ].join(' | ')
        )
      } catch {
        /* skip unreadable pptx */
      }
    }
  }
  console.log('')
}

main()

