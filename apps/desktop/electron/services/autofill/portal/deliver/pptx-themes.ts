/**
 * 10 Publication-Grade Executive Deck Themes (`portal/deliver/pptx-themes.ts`).
 *
 * Calibrated for Keynote, PowerPoint, and Google Slides craft:
 *  - Every single theme pairs a luminous canvas (`bg`), a rich deep anchor surface (`darkPanelBg`),
 *    a soft harmonious tinted card (`cardBg`), a bold primary (`accent`) + complementary (`secondary`)
 *    for solid white-on-color icon medallions, and a luminous `highlight` for big stats on dark panels.
 *  - Zero harsh neon clashes, zero dull concrete-gray bars, zero heavy bordered boxes.
 *  - Varies cleanly across 4 executive cover geometries, 3 refined card elevations, serif vs.
 *    modern geometric display fonts, and dark-panel placement (`left` vs. `right`) so classmates
 *    always receive genuinely distinct, equally high-craft decks.
 */

export type DeckThemeId =
  | 'coastal-ocean'
  | 'econ-brief'
  | 'sage-policy'
  | 'editorial-humanities'
  | 'midnight-slate'
  | 'seminar-warm'
  | 'swiss-grid'
  | 'minimal-case'
  | 'stem-lab'
  | 'dark-keynote'

export type CoverStyle = 'emblem-dark' | 'asymmetric-band' | 'editorial-serif' | 'split-dark-hero'
export type SurfaceStyle = 'tonal-cards' | 'elevated-white' | 'soft-tinted'

export interface DeckTheme {
  id: DeckThemeId
  name: string
  /** Slide canvas background (6-char hex without #). */
  bg: string
  /** Cover slide deep background. */
  coverBg: string
  coverText: string
  coverMuted: string
  /** Rich dark anchor card surface (for chart insights, hero KPI panels, timeline synthesis bars). */
  darkPanelBg: string
  darkPanelText: string
  darkPanelMuted: string
  /** Luminous highlight color on dark surfaces (gold, amber, coral, seafoam). */
  highlight: string
  /** Primary body ink on light canvas. */
  text: string
  /** Deep display headline ink on light canvas. */
  headingText: string
  /** Secondary muted ink. */
  muted: string
  /** Primary brand accent (eyebrows, primary medallions, active comparison card, primary bars). */
  accent: string
  /** Harmonious secondary accent (secondary medallions, comparison contrast, secondary bars). */
  secondary: string
  /** Whisper-soft tinted fill for highlight banners and soft tags. */
  accentSoft: string
  /** Soft harmonious tinted card surface (never dull gray). */
  cardBg: string
  /** Clean hairline divider color. */
  cardBorder: string
  /** Display font for headlines and big numbers. */
  headingFont: string
  /** Body font for crisp readable text. */
  bodyFont: string
  darkSlideMode: boolean
  coverStyle: CoverStyle
  surfaceStyle: SurfaceStyle
  /** Controls whether asymmetric dark panels sit on the right or left for cross-student variety. */
  darkSide: 'right' | 'left'
}

export const DECK_THEMES: Record<DeckThemeId, DeckTheme> = {
  'coastal-ocean': {
    id: 'coastal-ocean',
    name: 'Coastal Ocean & Coral',
    bg: 'FFFFFF',
    coverBg: '0D3B46',
    coverText: 'FFFFFF',
    coverMuted: 'B8D8DE',
    darkPanelBg: '0D3B46',
    darkPanelText: 'FFFFFF',
    darkPanelMuted: 'B8D8DE',
    highlight: 'F2B84B',
    text: '16323A',
    headingText: '0C343D',
    muted: '54737B',
    accent: 'E85D4A',
    secondary: '0E7C86',
    accentSoft: 'FCEBE8',
    cardBg: 'EAF4F4',
    cardBorder: 'D0E5E6',
    headingFont: 'Georgia',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'emblem-dark',
    surfaceStyle: 'tonal-cards',
    darkSide: 'right'
  },
  'econ-brief': {
    id: 'econ-brief',
    name: 'Financial & Policy Brief',
    bg: 'FCFBF8',
    coverBg: '102A43',
    coverText: 'FFFFFF',
    coverMuted: 'BCCCDC',
    darkPanelBg: '102A43',
    darkPanelText: 'FFFFFF',
    darkPanelMuted: 'BCCCDC',
    highlight: 'F0B429',
    text: '1F2933',
    headingText: '102A43',
    muted: '52606D',
    accent: '0F766E',
    secondary: 'D97706',
    accentSoft: 'E6F4F1',
    cardBg: 'EFF4F8',
    cardBorder: 'D9E2EC',
    headingFont: 'Georgia',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'split-dark-hero',
    surfaceStyle: 'elevated-white',
    darkSide: 'left'
  },
  'sage-policy': {
    id: 'sage-policy',
    name: 'Botanical Sage & Amber',
    bg: 'FAFAF7',
    coverBg: '1B3A2F',
    coverText: 'F7FAF8',
    coverMuted: 'B7D3C6',
    darkPanelBg: '1B3A2F',
    darkPanelText: 'F7FAF8',
    darkPanelMuted: 'B7D3C6',
    highlight: 'E9B44C',
    text: '1F2D27',
    headingText: '163026',
    muted: '526B60',
    accent: '2E7D5B',
    secondary: 'C87D32',
    accentSoft: 'E8F3ED',
    cardBg: 'EDF4EF',
    cardBorder: 'D5E4DA',
    headingFont: 'Palatino',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'emblem-dark',
    surfaceStyle: 'tonal-cards',
    darkSide: 'right'
  },
  'editorial-humanities': {
    id: 'editorial-humanities',
    name: 'Editorial Burgundy & Gold',
    bg: 'FBF9F5',
    coverBg: '2B1820',
    coverText: 'FBF7F2',
    coverMuted: 'DFC7CF',
    darkPanelBg: '2B1820',
    darkPanelText: 'FBF7F2',
    darkPanelMuted: 'DFC7CF',
    highlight: 'E6B35A',
    text: '2A2124',
    headingText: '2B1820',
    muted: '6B585F',
    accent: '9E2A3B',
    secondary: 'B57B2E',
    accentSoft: 'F7E9EB',
    cardBg: 'F4EFEA',
    cardBorder: 'E5DAD0',
    headingFont: 'Georgia',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'editorial-serif',
    surfaceStyle: 'soft-tinted',
    darkSide: 'left'
  },
  'midnight-slate': {
    id: 'midnight-slate',
    name: 'Executive Navy & Copper',
    bg: 'FFFFFF',
    coverBg: '16213E',
    coverText: 'FFFFFF',
    coverMuted: 'BAC8E0',
    darkPanelBg: '16213E',
    darkPanelText: 'FFFFFF',
    darkPanelMuted: 'BAC8E0',
    highlight: 'F4A261',
    text: '1E293B',
    headingText: '16213E',
    muted: '5B6B82',
    accent: 'C8623B',
    secondary: '2B59C3',
    accentSoft: 'FBEDE7',
    cardBg: 'EEF2F8',
    cardBorder: 'D6E0EE',
    headingFont: 'Avenir Next',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'asymmetric-band',
    surfaceStyle: 'elevated-white',
    darkSide: 'right'
  },
  'seminar-warm': {
    id: 'seminar-warm',
    name: 'Terracotta & Espresso',
    bg: 'FBF8F4',
    coverBg: '2C221E',
    coverText: 'FBF7F2',
    coverMuted: 'D8C7BE',
    darkPanelBg: '2C221E',
    darkPanelText: 'FBF7F2',
    darkPanelMuted: 'D8C7BE',
    highlight: 'EAB354',
    text: '29211E',
    headingText: '2C221E',
    muted: '6E5C54',
    accent: 'C25434',
    secondary: '3D7A6E',
    accentSoft: 'F9EBE6',
    cardBg: 'F3ECE4',
    cardBorder: 'E3D6C8',
    headingFont: 'Georgia',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'emblem-dark',
    surfaceStyle: 'tonal-cards',
    darkSide: 'left'
  },
  'swiss-grid': {
    id: 'swiss-grid',
    name: 'Nordic Cobalt & Ochre',
    bg: 'FFFFFF',
    coverBg: '172554',
    coverText: 'FFFFFF',
    coverMuted: 'BFD2F5',
    darkPanelBg: '172554',
    darkPanelText: 'FFFFFF',
    darkPanelMuted: 'BFD2F5',
    highlight: 'F5B731',
    text: '1E293B',
    headingText: '0F1D42',
    muted: '55657E',
    accent: '2563EB',
    secondary: 'D97706',
    accentSoft: 'EBF2FE',
    cardBg: 'EFF4FB',
    cardBorder: 'D7E3F4',
    headingFont: 'Helvetica Neue',
    bodyFont: 'Helvetica Neue',
    darkSlideMode: false,
    coverStyle: 'split-dark-hero',
    surfaceStyle: 'elevated-white',
    darkSide: 'right'
  },
  'minimal-case': {
    id: 'minimal-case',
    name: 'Architectural Slate & Teal',
    bg: 'FFFFFF',
    coverBg: '1C2833',
    coverText: 'FFFFFF',
    coverMuted: 'BFCAD4',
    darkPanelBg: '1C2833',
    darkPanelText: 'FFFFFF',
    darkPanelMuted: 'BFCAD4',
    highlight: 'F4B942',
    text: '1F2933',
    headingText: '17202A',
    muted: '566573',
    accent: '138D75',
    secondary: 'D35400',
    accentSoft: 'E8F6F3',
    cardBg: 'EEF4F4',
    cardBorder: 'D5E3E3',
    headingFont: 'Palatino',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'asymmetric-band',
    surfaceStyle: 'soft-tinted',
    darkSide: 'right'
  },
  'stem-lab': {
    id: 'stem-lab',
    name: 'Applied Sciences & Cyan',
    bg: 'FFFFFF',
    coverBg: '0F2942',
    coverText: 'FFFFFF',
    coverMuted: 'B6D4EA',
    darkPanelBg: '0F2942',
    darkPanelText: 'FFFFFF',
    darkPanelMuted: 'B6D4EA',
    highlight: '38BDF8',
    text: '13293D',
    headingText: '0B2034',
    muted: '4E6B84',
    accent: '0284C7',
    secondary: '0D9488',
    accentSoft: 'E8F5FD',
    cardBg: 'EDF5FA',
    cardBorder: 'D1E4F0',
    headingFont: 'Avenir Next',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'emblem-dark',
    surfaceStyle: 'tonal-cards',
    darkSide: 'left'
  },
  'dark-keynote': {
    id: 'dark-keynote',
    name: 'Plum Slate & Warm Coral',
    bg: 'FAF9FC',
    coverBg: '231936',
    coverText: 'FFFFFF',
    coverMuted: 'CFC6E3',
    darkPanelBg: '231936',
    darkPanelText: 'FFFFFF',
    darkPanelMuted: 'CFC6E3',
    highlight: 'F4B942',
    text: '241E30',
    headingText: '231936',
    muted: '635978',
    accent: 'D95D48',
    secondary: '5B4B9E',
    accentSoft: 'FCECE9',
    cardBg: 'F1EEF7',
    cardBorder: 'DFD9EC',
    headingFont: 'Georgia',
    bodyFont: 'Avenir Next',
    darkSlideMode: false,
    coverStyle: 'editorial-serif',
    surfaceStyle: 'elevated-white',
    darkSide: 'right'
  }
}

export const ALL_THEME_IDS: readonly DeckThemeId[] = [
  'coastal-ocean',
  'econ-brief',
  'sage-policy',
  'editorial-humanities',
  'midnight-slate',
  'seminar-warm',
  'swiss-grid',
  'minimal-case',
  'stem-lab',
  'dark-keynote'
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
 * Deterministically picks a rich executive academic theme from the course/title (or honors an
 * explicit themeId override). Avoids assigning the exact same theme to unrelated courses.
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
