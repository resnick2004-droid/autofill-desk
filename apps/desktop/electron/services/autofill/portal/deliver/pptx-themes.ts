/**
 * Domain-specific & Per-Student Presentation Design Systems (`portal/deliver/pptx-themes.ts`).
 *
 * Ten genuinely distinct visual identities (varying color palettes, typography, cover geometry,
 * and surface style) so two students in the same course — or consecutive assignments — never
 * receive cloned visual templates.
 */

export type DeckThemeId =
  | 'editorial-humanities'
  | 'stem-lab'
  | 'econ-brief'
  | 'dark-keynote'
  | 'minimal-case'
  | 'seminar-warm'
  | 'coastal-ocean'
  | 'swiss-grid'
  | 'midnight-slate'
  | 'sage-policy'

export type DeckCoverStyle = 'split-accent' | 'editorial-band' | 'full-typographic' | 'dark-split'
export type DeckSurfaceStyle = 'tonal-cards' | 'hairline-open' | 'accent-rail'

export interface DeckTheme {
  id: DeckThemeId
  name: string
  /** All hex colors are 6-char uppercase without '#' (PptxGenJS convention). */
  coverBg: string
  coverText: string
  coverMuted: string
  slideBg: string
  cardBg: string
  cardBorder: string
  text: string
  muted: string
  accent: string
  accentSoft: string
  secondary: string
  chartPalette: string[]
  headingFont: string
  bodyFont: string
  darkSlideMode: boolean
  /** Structural cover layout variant so students don't share one identical cover geometry. */
  coverStyle: DeckCoverStyle
  /** Content surface style variant (tonal cards, clean hairlines, or accent-rail strips). */
  surfaceStyle: DeckSurfaceStyle
}

export const DECK_THEMES: Record<DeckThemeId, DeckTheme> = {
  'editorial-humanities': {
    id: 'editorial-humanities',
    name: 'Editorial Humanities',
    coverBg: '1F2421',
    coverText: 'F7F4EE',
    coverMuted: 'C4C8C1',
    slideBg: 'FAF8F5',
    cardBg: 'F1ECE4',
    cardBorder: 'DDD5C7',
    text: '1F2421',
    muted: '5D635E',
    accent: '9A3412',
    accentSoft: 'F6E7E0',
    secondary: '2E5B4F',
    chartPalette: ['9A3412', '2E5B4F', 'B47B2B', '475569', '7C3AED'],
    headingFont: 'Georgia',
    bodyFont: 'Calibri',
    darkSlideMode: false,
    coverStyle: 'full-typographic',
    surfaceStyle: 'hairline-open'
  },
  'stem-lab': {
    id: 'stem-lab',
    name: 'Clean STEM Lab',
    coverBg: '0B1F3A',
    coverText: 'F8FAFC',
    coverMuted: '94B4D8',
    slideBg: 'FFFFFF',
    cardBg: 'F1F5F9',
    cardBorder: 'CBD5E1',
    text: '0F172A',
    muted: '475569',
    accent: '0284C7',
    accentSoft: 'E0F2FE',
    secondary: '0D9488',
    chartPalette: ['0284C7', '0D9488', '6366F1', 'F59E0B', 'EF4444'],
    headingFont: 'Helvetica Neue',
    bodyFont: 'Helvetica Neue',
    darkSlideMode: false,
    coverStyle: 'split-accent',
    surfaceStyle: 'tonal-cards'
  },
  'econ-brief': {
    id: 'econ-brief',
    name: 'Financial & Policy Brief',
    coverBg: '112A24',
    coverText: 'F4F7F5',
    coverMuted: '9BC0B6',
    slideBg: 'F8FAF9',
    cardBg: 'EDF3F0',
    cardBorder: 'CFE0D9',
    text: '142620',
    muted: '4B635B',
    accent: '0F766E',
    accentSoft: 'CCFBF1',
    secondary: 'B45309',
    chartPalette: ['0F766E', 'B45309', '1D4ED8', '4D7C0F', '9333EA'],
    headingFont: 'Calibri',
    bodyFont: 'Calibri',
    darkSlideMode: false,
    coverStyle: 'editorial-band',
    surfaceStyle: 'tonal-cards'
  },
  'dark-keynote': {
    id: 'dark-keynote',
    name: 'Dark Keynote',
    coverBg: '0D1117',
    coverText: 'F0F6FC',
    coverMuted: '8B949E',
    slideBg: '121720',
    cardBg: '1B2230',
    cardBorder: '2B3548',
    text: 'E6EDF3',
    muted: '9BA6B2',
    accent: '60A5FA',
    accentSoft: '1E3A5F',
    secondary: '34D399',
    chartPalette: ['60A5FA', '34D399', 'FBBF24', 'F472B6', 'A78BFA'],
    headingFont: 'Helvetica Neue',
    bodyFont: 'Helvetica Neue',
    darkSlideMode: true,
    coverStyle: 'dark-split',
    surfaceStyle: 'accent-rail'
  },
  'minimal-case': {
    id: 'minimal-case',
    name: 'Minimalist Case Study',
    coverBg: '18181B',
    coverText: 'FAFAFA',
    coverMuted: 'A1A1AA',
    slideBg: 'FFFFFF',
    cardBg: 'F4F4F5',
    cardBorder: 'E4E4E7',
    text: '18181B',
    muted: '52525B',
    accent: '4F46E5',
    accentSoft: 'EEF2FF',
    secondary: 'E11D48',
    chartPalette: ['4F46E5', 'E11D48', '0891B2', 'D97706', '16A34A'],
    headingFont: 'Calibri',
    bodyFont: 'Calibri',
    darkSlideMode: false,
    coverStyle: 'split-accent',
    surfaceStyle: 'accent-rail'
  },
  'seminar-warm': {
    id: 'seminar-warm',
    name: 'Seminar & Social Science',
    coverBg: '2D1E2F',
    coverText: 'FDFBF7',
    coverMuted: 'CBB9CD',
    slideBg: 'FCFBF8',
    cardBg: 'F3EEF4',
    cardBorder: 'DFD3E2',
    text: '261C28',
    muted: '635566',
    accent: '7E22CE',
    accentSoft: 'F3E8FF',
    secondary: 'C2410C',
    chartPalette: ['7E22CE', 'C2410C', '0369A1', '15803D', 'B45309'],
    headingFont: 'Georgia',
    bodyFont: 'Calibri',
    darkSlideMode: false,
    coverStyle: 'editorial-band',
    surfaceStyle: 'tonal-cards'
  },
  'coastal-ocean': {
    id: 'coastal-ocean',
    name: 'Coastal Editorial',
    coverBg: '0D3B4C',
    coverText: 'F7FBFC',
    coverMuted: '9CC6D4',
    slideBg: 'F6FAFB',
    cardBg: 'EAF3F6',
    cardBorder: 'CBE1E8',
    text: '0F2933',
    muted: '486873',
    accent: '0E7490',
    accentSoft: 'CFFAFE',
    secondary: 'D97706',
    chartPalette: ['0E7490', 'D97706', '059669', '2563EB', 'DC2626'],
    headingFont: 'Avenir Next',
    bodyFont: 'Calibri',
    darkSlideMode: false,
    coverStyle: 'editorial-band',
    surfaceStyle: 'tonal-cards'
  },
  'swiss-grid': {
    id: 'swiss-grid',
    name: 'Swiss Editorial Grid',
    coverBg: '171717',
    coverText: 'FAFAFA',
    coverMuted: 'A3A3A3',
    slideBg: 'FAFAFA',
    cardBg: 'F0F0EE',
    cardBorder: 'D4D4D0',
    text: '171717',
    muted: '525252',
    accent: 'DC2626',
    accentSoft: 'FEE2E2',
    secondary: '1D4ED8',
    chartPalette: ['DC2626', '1D4ED8', '0F766E', 'CA8A04', '525252'],
    headingFont: 'Helvetica Neue',
    bodyFont: 'Helvetica Neue',
    darkSlideMode: false,
    coverStyle: 'full-typographic',
    surfaceStyle: 'hairline-open'
  },
  'midnight-slate': {
    id: 'midnight-slate',
    name: 'Midnight Slate',
    coverBg: '0F172A',
    coverText: 'F8FAFC',
    coverMuted: '94A3B8',
    slideBg: '131C31',
    cardBg: '1E293B',
    cardBorder: '334155',
    text: 'F1F5F9',
    muted: '94A3B8',
    accent: 'F59E0B',
    accentSoft: '3B2F14',
    secondary: '38BDF8',
    chartPalette: ['F59E0B', '38BDF8', '34D399', 'F472B6', 'A78BFA'],
    headingFont: 'Avenir Next',
    bodyFont: 'Helvetica Neue',
    darkSlideMode: true,
    coverStyle: 'dark-split',
    surfaceStyle: 'tonal-cards'
  },
  'sage-policy': {
    id: 'sage-policy',
    name: 'Sage Policy Review',
    coverBg: '1E3329',
    coverText: 'F5F8F6',
    coverMuted: 'A8C4B6',
    slideBg: 'F7F9F7',
    cardBg: 'EBF1EC',
    cardBorder: 'CEDCD2',
    text: '1B2A22',
    muted: '4E6357',
    accent: '2F6F4E',
    accentSoft: 'DCF2E4',
    secondary: 'B45309',
    chartPalette: ['2F6F4E', 'B45309', '0369A1', '7C3AED', 'BE123C'],
    headingFont: 'Georgia',
    bodyFont: 'Calibri',
    darkSlideMode: false,
    coverStyle: 'split-accent',
    surfaceStyle: 'accent-rail'
  }
}

export const ALL_THEME_IDS: readonly DeckThemeId[] = [
  'editorial-humanities',
  'stem-lab',
  'econ-brief',
  'dark-keynote',
  'minimal-case',
  'seminar-warm',
  'coastal-ocean',
  'swiss-grid',
  'midnight-slate',
  'sage-policy'
]

function stableHash(s: string): number {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Deterministically picks a rich academic theme from the course/title (or honors an explicit
 * themeId override). Avoids assigning the exact same theme to unrelated courses.
 */
export function selectDeckTheme(
  course: string,
  title: string,
  override?: DeckThemeId
): DeckTheme {
  if (override && DECK_THEMES[override]) return DECK_THEMES[override]
  const hay = `${course} ${title}`.toLowerCase()
  const hash = stableHash(hay || 'default')
  if (/\b(econ|fin|acct|bus|mkt|mgmt|policy|macro|micro|trade|gdp|market|finance|tourism)\b/.test(hay)) {
    const pool: DeckThemeId[] = ['coastal-ocean', 'econ-brief', 'sage-policy', 'swiss-grid', 'midnight-slate']
    return DECK_THEMES[pool[hash % pool.length]]
  }
  if (/\b(cs|comp|phys|chem|bio|math|stat|engr|data|algorithm|lab|climate|medicine|health)\b/.test(hay)) {
    const pool: DeckThemeId[] = ['stem-lab', 'dark-keynote', 'midnight-slate', 'swiss-grid', 'coastal-ocean']
    return DECK_THEMES[pool[hash % pool.length]]
  }
  if (/\b(hist|engl|lit|phil|art|rel|classics|hum|ethics|film|music)\b/.test(hay)) {
    const pool: DeckThemeId[] = ['editorial-humanities', 'seminar-warm', 'sage-policy', 'swiss-grid']
    return DECK_THEMES[pool[hash % pool.length]]
  }
  if (/\b(soc|psyc|anth|wgss|pols|comm|edu|law|crim|urban|sust)\b/.test(hay)) {
    const pool: DeckThemeId[] = ['seminar-warm', 'coastal-ocean', 'sage-policy', 'editorial-humanities', 'minimal-case']
    return DECK_THEMES[pool[hash % pool.length]]
  }
  return DECK_THEMES[ALL_THEME_IDS[hash % ALL_THEME_IDS.length]]
}
