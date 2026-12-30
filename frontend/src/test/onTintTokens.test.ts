/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs'
import tw from '../../tailwind.config.js?raw'
import { describe, expect, it } from 'vitest'
import { INVITE_STATUS_STYLES } from '../constants/invites'
import { AGING_STAGE_CLASSES, staleBadgeToneClass, urgencyBadgeToneClass } from '../utils/agingTint'
import { CHOICE_COLORS } from '../constants/choiceColors'
import { HEALTH_STATUS_STYLES, HEALTH_STATUS_TEXT } from '../constants/healthStatus'
import { COLUMN_TINT_FILL, DIMMED_CHIP_SURFACES } from '../utils/colorContrast'
import { trackToneClass } from '../utils/dimensionChips'

// #1550: every on-tint text token must be declared in both theme blocks of index.css and exposed
// to Tailwind. Read from disk: Vitest stubs CSS imports (`?raw` on a .css file comes back empty).
const css = readFileSync('src/index.css', 'utf8')
const darkBlock = css.slice(css.indexOf(':root,'), css.indexOf('[data-theme="light"] {'))
const lightBlock = css.slice(css.indexOf('[data-theme="light"] {'))
const tokens = ['danger', 'warning', 'success', 'info', 'muted', 'urgent']

describe('on-tint text tokens', () => {
  it.each(tokens)('%s-on-tint is declared in both the dark and light theme blocks', (t) => {
    expect(darkBlock).toContain(`--${t}-on-tint:`)
    expect(lightBlock).toContain(`--${t}-on-tint:`)
    if (t === 'urgent') {
      expect(darkBlock).toContain('--urgent:')
      expect(lightBlock).toContain('--urgent:')
    }
  })

  it.each(tokens)('%s-on-tint is exposed in the tailwind config', (t) => {
    expect(tw).toContain(`"${t}-on-tint": "rgb(var(--${t}-on-tint) / <alpha-value>)"`)
  })
})

describe('INVITE_STATUS_STYLES', () => {
  it('uses on-tint text and never a high-alpha same-hue fill', () => {
    expect(INVITE_STATUS_STYLES.pending).toBe('bg-success/20 text-success-on-tint')
    expect(INVITE_STATUS_STYLES.expired).toBe('bg-danger/20 text-danger-on-tint')
    expect(INVITE_STATUS_STYLES.revoked).toContain('line-through')
    expect(INVITE_STATUS_STYLES.used).not.toContain('line-through')
    for (const cls of Object.values(INVITE_STATUS_STYLES)) expect(cls).not.toMatch(/\/(40|50|60)/)
  })
})

// #1594: pin the contrast claimed in index.css / CLAUDE.md for the urgent pair on its /20 fill.
const rgbOf = (block: string, name: string): number[] => {
  const line = block.split('\n').find((l) => l.trim().startsWith(`--${name}:`))
  if (!line) throw new Error(`--${name} missing`)
  return line.slice(line.indexOf(':') + 1).split(';')[0].trim().split(/\s+/).map(Number)
}
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => {
    const x = v / 255
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: number[], b: number[]) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

describe('urgent-on-tint contrast (#1594)', () => {
  it.each([
    ['dark', darkBlock, 9.4],
    ['light', lightBlock, 6.7],
  ])('%s theme: text holds >= 4.5:1 on the /20 fill over surface and sunken', (_n, block, pinned) => {
    const fill = rgbOf(block, 'urgent')
    const text = rgbOf(block, 'urgent-on-tint')
    for (const surf of ['surface', 'surface-sunken']) {
      const bg = rgbOf(block, surf)
      const tint = fill.map((v, i) => 0.2 * v + 0.8 * bg[i])
      const r = ratio(text, tint)
      expect(r).toBeGreaterThanOrEqual(4.5)
      expect(r).toBeGreaterThanOrEqual(pinned)
    }
  })
})

// #2046: CLAUDE.md § System signals puts `text-warning-on-tint` / `text-danger-on-tint` on untinted
// card surfaces, because plain `warning` (orange-600) was 3.56:1 on white before #2029. Pin the claimed ratios.
describe('system-signal on-tint text on untinted surfaces (#2046)', () => {
  it.each([
    ['dark', 'warning-on-tint', darkBlock, 8.6],
    ['dark', 'danger-on-tint', darkBlock, 7.7],
    ['light', 'warning-on-tint', lightBlock, 6.9],
    ['light', 'danger-on-tint', lightBlock, 7.9],
  ])('%s theme: %s holds the documented ratio on surface and surface-sunken', (_theme, name, block, pinned) => {
    const text = rgbOf(block, name)
    for (const surf of ['surface', 'surface-sunken']) {
      const r = ratio(text, rgbOf(block, surf))
      expect(r).toBeGreaterThanOrEqual(4.5)
      expect(r).toBeGreaterThanOrEqual(pinned)
    }
  })
})

// #2060: toast titles use success-on-tint / info-on-tint on bg-surface and on the info shell
// (bg-primary/15 over bg-surface). Pin the ratios recorded in frontend/CLAUDE.md § Color tokens.
describe('toast on-tint text (#2060)', () => {
  it.each([
    ['dark', 'success-on-tint', darkBlock, 10.4, 9.1],
    ['dark', 'info-on-tint', darkBlock, 8.1, 7.0],
    ['light', 'success-on-tint', lightBlock, 7.1, 5.7],
    ['light', 'info-on-tint', lightBlock, 8.7, 7.0],
  ])('%s theme: %s holds AA on surface and on the primary/15 shell', (_theme, name, block, onSurface, onShell) => {
    const text = rgbOf(block, name)
    const surface = rgbOf(block, 'surface')
    const shell = rgbOf(block, 'primary').map((v, i) => 0.15 * v + 0.85 * surface[i])
    expect(ratio(text, surface)).toBeGreaterThanOrEqual(onSurface)
    expect(ratio(text, shell)).toBeGreaterThanOrEqual(onShell)
    expect(Math.min(ratio(text, surface), ratio(text, shell))).toBeGreaterThanOrEqual(4.5)
  })
})

// Hue, alpha and opacity are parsed from the real stage classes, so changing a
// stage's fill or opacity re-runs these checks against the new values.
const parse = (stage: keyof typeof AGING_STAGE_CLASSES) => {
  const { overlayClass, bodyOpacityClass } = AGING_STAGE_CLASSES[stage]
  const fill = /\bbg-([a-z-]+)\/(\d+)\b/.exec(overlayClass ?? '')
  const op = /^opacity-(\d+)$/.exec(bodyOpacityClass)
  if (!fill || !op) throw new Error(`unparseable classes for ${stage}`)
  return { hue: fill[1], alpha: Number(fill[2]) / 100, opacity: Number(op[1]) / 100 }
}
const blend = (top: number[], bottom: number[], a: number) => top.map((v, i) => a * v + (1 - a) * bottom[i])

// #1841: pin the card aging ramp contrast recorded in frontend/CLAUDE.md § Card aging ramp.
// The overlay is `bg-<hue>/<alpha>` over the card's bg-surface; the card body (title and
// urgency badge) renders at the stage's opacity, so its effective color is the text blended
// toward that composite. Each stage lists the text tokens that may sit on it.
describe('card aging ramp contrast (#1841)', () => {
  type Stage = [name: string, hue: string, alpha: number, opacity: number, texts: string[]]
  const withTexts = (stage: 'warning' | 'stale' | 'stale2x' | 'stale3x', texts: string[]): Stage => {
    const { hue, alpha, opacity } = parse(stage)
    return [stage, hue, alpha, opacity, texts]
  }
  const stages: Stage[] = [
    withTexts('warning', ['fg', 'warning-on-tint', 'danger-on-tint', 'info-on-tint']),
    withTexts('stale', ['fg', 'warning-on-tint', 'danger-on-tint', 'info-on-tint']),
    withTexts('stale2x', ['fg', 'danger-on-tint', 'info-on-tint']),
    withTexts('stale3x', ['fg', 'danger-on-tint', 'info-on-tint']),
  ]

  it.each(stages)('%s: card title and badge text hold >= 4.5:1 in both themes', (_n, hue, alpha, opacity, texts) => {
    for (const block of [darkBlock, lightBlock]) {
      const tint = blend(rgbOf(block, hue), rgbOf(block, 'surface'), alpha)
      for (const t of texts) {
        expect(ratio(blend(rgbOf(block, t), tint, opacity), tint)).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('amber warning-on-tint is sub-AA on the red stages, which is why due-soon moves to danger-on-tint there', () => {
    const { hue, alpha, opacity } = parse('stale3x')
    const tint = blend(rgbOf(lightBlock, hue), rgbOf(lightBlock, 'surface'), alpha)
    expect(ratio(blend(rgbOf(lightBlock, 'warning-on-tint'), tint, opacity), tint)).toBeLessThan(4.5)
  })

  // #2911: the 3x inset ring is gone (a red outline means overdue only), so its ring-vs-fill pin is retired. The
  // stage's non-color cues are now the AgingCue meter and the `· Stale Nd` callout on the lead line, whose tone is
  // `staleBadgeToneClass` (danger-on-tint from 2x). Pin that tone on both red stages, inside the card body's opacity.
  it('no stage draws a ring', () => {
    for (const stage of ['warning', 'stale', 'stale2x', 'stale3x'] as const) {
      expect(AGING_STAGE_CLASSES[stage].overlayClass).not.toMatch(/\bring-/)
    }
  })

  it.each([
    ['stale2x', 4.97, 5.06],
    ['stale3x', 5.08, 4.55],
  ] as const)('%s: the stale callout tone holds >= 4.5:1 in both themes', (stage, darkPin, lightPin) => {
    expect(staleBadgeToneClass(stage)).toBe('text-danger-on-tint')
    const { hue, alpha, opacity } = parse(stage)
    const at = (block: typeof darkBlock) => {
      const tint = blend(rgbOf(block, hue), rgbOf(block, 'surface'), alpha)
      return ratio(blend(rgbOf(block, 'danger-on-tint'), tint, opacity), tint)
    }
    expect(at(darkBlock)).toBeCloseTo(darkPin, 2)
    expect(at(lightBlock)).toBeCloseTo(lightPin, 2)
  })

  // #1863: the warning stage's AgingCue is a hollow bar in text-warning-on-tint inside the
  // opacity-90 card body. A non-text graphic needs 3:1; pin the recorded 6.25 / 5.53.
  it.each([
    ['dark', darkBlock, 6.25],
    ['light', lightBlock, 5.53],
  ])('%s theme: the warning-stage hollow-bar cue holds >= 3:1 on its tint', (_n, block, pinned) => {
    const { hue, alpha, opacity } = parse('warning')
    const tint = blend(rgbOf(block, hue), rgbOf(block, 'surface'), alpha)
    const r = ratio(blend(rgbOf(block, 'warning-on-tint'), tint, opacity), tint)
    expect(r).toBeGreaterThanOrEqual(3)
    expect(r).toBeCloseTo(pinned, 2)
  })

  it('stale-severe is declared in both themes and exposed to tailwind', () => {
    expect(darkBlock).toContain('--stale-severe:')
    expect(lightBlock).toContain('--stale-severe:')
    expect(tw).toContain('"stale-severe": "rgb(var(--stale-severe) / <alpha-value>)"')
  })

  // #2029: the stale (1-2x) fill has its own token pinned to the pre-#2029 orange, so retuning the
  // light --warning text token to orange-700 cannot darken the tint. With bg-warning/15 the light
  // stale badge (warning-on-tint text at opacity .85) fell to 4.44:1; the card title holds 9.71.
  it('stale-tint is declared in both themes, exposed to tailwind, and is the stale overlay hue', () => {
    expect(rgbOf(darkBlock, 'stale-tint')).toEqual([251, 146, 60])
    expect(rgbOf(lightBlock, 'stale-tint')).toEqual([234, 88, 12])
    expect(tw).toContain('"stale-tint": "rgb(var(--stale-tint) / <alpha-value>)"')
    expect(parse('stale').hue).toBe('stale-tint')
    const tint = blend(rgbOf(lightBlock, 'warning'), rgbOf(lightBlock, 'surface'), 0.15)
    expect(ratio(blend(rgbOf(lightBlock, 'warning-on-tint'), tint, 0.85), tint)).toBeLessThan(4.5)
  })
})

// #2102: label chips on dimmed surfaces get a dim-aware fg from colorChipStyle(color, dim). The
// backdrops it compensates for are hardcoded hex in colorContrast.ts; recompute them from the
// real stage classes and tokens so a stage or token change fails here, not silently on screen.
describe('dimmed chip surfaces mirror the stage classes and tokens (#2102)', () => {
  const hex = (c: number[]) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0').toUpperCase()).join('')
  it.each(['warning', 'stale', 'stale2x', 'stale3x'] as const)('%s: opacity and per-theme backdrop match', (stage) => {
    const { hue, alpha, opacity } = parse(stage)
    const s = DIMMED_CHIP_SURFACES[stage]
    expect(s.opacity).toBe(opacity)
    expect(s.light).toBe(hex(blend(rgbOf(lightBlock, hue), rgbOf(lightBlock, 'surface'), alpha)))
    expect(s.dark).toBe(hex(blend(rgbOf(darkBlock, hue), rgbOf(darkBlock, 'surface'), alpha)))
  })

  // #2238: the closed Lens card no longer dims (it was opacity-70 over the lane bg-canvas), so its
  // label chips are opaque and need no dim entry. Its text is guarded by the #1862 describe below.
  it('the closed Lens card has no whole-card opacity and no chip dim', () => {
    const lens = readFileSync('src/components/Board/Lens/LensIssueCard.tsx', 'utf8')
    expect(lens).not.toMatch(/\bopacity-\d/)
    expect(lens).toContain('colorChipStyle(`#${label.color}`)')
    expect(Object.keys(DIMMED_CHIP_SURFACES)).toEqual(['warning', 'stale', 'stale2x', 'stale3x'])
  })

  // #2906: the card face's label is a neutral chip with the admin color as a dot, so there is no tinted
  // fill left on the face to dim; the dot never carries text.
  it('the card face label chip is neutral with a color dot, not a tinted fill', () => {
    const src = readFileSync('src/components/Card/CardItem.tsx', 'utf8')
    expect(src).not.toContain('colorChipStyle(label.color')
    expect(src).toContain('data-testid="card-label-dot"')
  })

  it('an arbitrary text size is not read as a color', () => {
    expect(NOT_COLOR.has('[11px]')).toBe(true)
    expect(NOT_COLOR.has('[#ff0000]')).toBe(false)
  })
})

// #2169: the warning-action button is `bg-warning-bg hover:bg-warning-bg-hover text-on-warning`.
// --warning-bg is amber-700 in both themes (amber-600 gave white 3.19:1, and text-fg 2.58:1 dark).
describe('warning-action button (#2169)', () => {
  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: text-on-warning holds >= 4.5:1 at rest and on hover', (_n, block) => {
    const fg = rgbOf(block, 'on-warning')
    expect(ratio(fg, rgbOf(block, 'warning-bg'))).toBeCloseTo(5.02, 2)
    expect(ratio(fg, rgbOf(block, 'warning-bg-hover'))).toBeCloseTo(7.09, 2)
  })

  it('text-fg is not AA on warning-bg in dark mode, which is why every warning fill uses text-on-warning', () => {
    expect(ratio(rgbOf(darkBlock, 'fg'), rgbOf(darkBlock, 'warning-bg'))).toBeLessThan(4.5)
    // #2479: LoginPage and JoinPage draw the GitLab button from ProviderIcons' PROVIDER_META and
    // the Warning variant from the shared buttonClasses, so those two hold the fills now.
    const files = ['components/Card/CardDetail.tsx', 'components/Page/buttonClasses.ts', 'components/Common/ProviderIcons.tsx']
    let seen = 0
    for (const f of files) {
      const src = readFileSync(`src/${f}`, 'utf8')
      for (const [cls] of src.matchAll(/"[^"]*\bbg-warning-bg\b[^"]*"/g)) {
        const colors = [...cls.matchAll(TEXT_UTILITY)].map((m) => m[1]).filter((t) => !NOT_COLOR.has(t))
        expect(colors, `${f}: ${cls}`).toEqual(['on-warning'])
        seen++
      }
    }
    expect(seen).toBe(3)
  })
})


// CardItem plus every component it mounts inside the metadata row (nested ones included:
// MultiSelectChips mounts ChoiceValue). The #1844 import guard below keeps this list complete.
const CARD_FACE_FILES = ['CardItem', 'CustomFieldLink', 'MultiSelectChips', 'ChoiceValue', 'ExternalRefGlyph', 'AgingCue', 'UrgencyGlyph', 'ThresholdMark', 'TrackChips', 'LockGlyph', 'CardChildrenRollup', 'CardCompactRow', 'CardParentPath']
// `text-<x>` utilities that are not a color: size, alignment, wrap and overflow.
const NOT_COLOR_NAMES = new Set([
  'xs', 'sm', 'base', 'lg', 'xl', '2xl', '3xl', '4xl', '5xl',
  'left', 'center', 'right', 'justify', 'start', 'end',
  'ellipsis', 'clip', 'wrap', 'nowrap', 'balance', 'pretty',
])
// An arbitrary length is a size, not a color: the card face's 11 px context line is `text-[11px]` (#2906).
const ARBITRARY_SIZE = /^\[\d+(\.\d+)?(px|rem|em)\]$/
const NOT_COLOR = { has: (t: string) => NOT_COLOR_NAMES.has(t) || ARBITRARY_SIZE.test(t) }
const TEXT_UTILITY = /\btext-(\[[^\]]*\]|[a-z0-9][a-z0-9-]*)(\/\d+)?/g

// #1844: metadata text on a tinted card face. CardItem puts AGING_STAGE_CLASSES[stage].metaClass
// (`card-aging-meta`) on the metadata row; index.css rescopes the row's text tokens to on-tint values
// there. Everything below is derived from the real CSS and stage classes, and the ratios are the ones
// recorded in frontend/CLAUDE.md § Card aging ramp.
describe('card metadata on an aging tint (#1844)', () => {
  const scopeStart = css.indexOf('.card-aging-meta {')
  const scope = css.slice(scopeStart, css.indexOf('}', scopeStart))
  const remap: Record<string, string> = Object.fromEntries(
    [...scope.matchAll(/--([a-z-]+):\s*var\(--([a-z-]+)\);/g)].map((m) => [m[1], m[2]]),
  )
  const resolve = (block: string, token: string) => rgbOf(block, remap[token] ?? token)
  // Every plain text token the metadata row renders, in CardItem and in the child components it
  // mounts there (CustomFieldLink, MultiSelectChips). The source scan below keeps this list honest.
  const META = ['fg-secondary', 'fg-tertiary', 'fg-muted', 'fg-faint', 'info', 'danger', 'success']
  const TINTED = ['warning', 'stale', 'stale2x', 'stale3x'] as const
  // Sibling components CardItem imports that never render inside the row: they are portaled.
  // Plain .ts modules CardItem imports values from: no markup, so no text color to scan (#1104).
  const NO_MARKUP = ['cardFaceClock', 'cardParent', 'childrenRollup', 'rollupLoading', 'HoverEscape', 'rowDrop'] // cardParent.ts: the hidden-parent copy and the re-read event name; HoverEscape renders null (#3155); rowDrop.ts: the Compact row's drop planner (#3317)
  const PORTALED = ['CardPeekPopover', 'CustomFieldQuickEditPopover', 'CardContextMenu'] // CardContextMenu: type-only import in CardItem; the menu itself is portaled (#2059)
  const themes = [
    ['dark', darkBlock],
    ['light', lightBlock],
  ] as const
  // Pinned floor per stage: the lowest ratio among META after the rescope.
  const floors: Record<(typeof TINTED)[number], [dark: number, light: number]> = {
    warning: [5.59, 6.41],
    stale: [4.78, 5.27],
    stale2x: [4.97, 5.06],
    stale3x: [5.08, 4.55],
  }
  const metaRatio = (block: string, stage: (typeof TINTED)[number], color: number[]) => {
    const { hue, alpha, opacity } = parse(stage)
    const tint = blend(rgbOf(block, hue), rgbOf(block, 'surface'), alpha)
    return ratio(blend(color, tint, opacity), tint)
  }

  it('rescopes exactly the metadata text tokens that fall below 4.5:1 on a tint', () => {
    expect(scopeStart).toBeGreaterThan(-1)
    expect(remap).toEqual({
      'fg-tertiary': 'muted-on-tint',
      'fg-muted': 'muted-on-tint',
      'fg-faint': 'muted-on-tint',
      info: 'info-on-tint',
      danger: 'danger-on-tint',
      success: 'success-on-aging-tint',
    })
  })

  it('success-on-aging-tint is declared in both theme blocks and kept out of tailwind', () => {
    expect(darkBlock).toContain('--success-on-aging-tint:')
    expect(lightBlock).toContain('--success-on-aging-tint:')
    expect(tw).not.toContain('success-on-aging-tint')
  })

  // fg-secondary is not rescoped; frontend/CLAUDE.md says it currently renders the same tone as
  // muted-on-tint. If either token moves, this fails and the doc sentence must be revisited.
  it('fg-secondary currently equals muted-on-tint in both themes', () => {
    for (const [, block] of themes) expect(rgbOf(block, 'fg-secondary')).toEqual(rgbOf(block, 'muted-on-tint'))
  })

  it.each(TINTED.flatMap((st) => themes.map(([n, b], i) => [st, n, b, i] as const)))(
    '%s, %s theme: every metadata text token holds >= 4.5:1',
    (stage, _n, block, i) => {
      const worst = Math.min(...META.map((t) => metaRatio(block, stage, resolve(block, t))))
      expect(worst).toBeGreaterThanOrEqual(4.5)
      expect(worst).toBeGreaterThanOrEqual(floors[stage][i] - 0.005)
    },
  )

  it('without the rescope every remapped token is sub-AA on at least one stage, in each theme it fails', () => {
    for (const t of Object.keys(remap)) {
      const worst = Math.min(...themes.flatMap(([, b]) => TINTED.map((st) => metaRatio(b, st, rgbOf(b, t)))))
      expect(worst, t).toBeLessThan(4.5)
    }
    // The ratios the issue reported for fg-tertiary at the 3x stage.
    expect(metaRatio(darkBlock, 'stale3x', rgbOf(darkBlock, 'fg-tertiary'))).toBeCloseTo(3.85, 2)
    expect(metaRatio(lightBlock, 'stale3x', rgbOf(lightBlock, 'fg-tertiary'))).toBeCloseTo(3.88, 2)
  })

  // Still true of the token (#1862 changed the card face, not the token): this is why the row's
  // untinted text moved to fg-tertiary rather than the tint being retuned.
  // #2030 retuned dark fg-muted (3.07 -> 4.69 on an untinted card), but plain fg-muted is still sub-AA
  // on every tint (the test above), so the rescope stays.
  it('fg-muted clears AA on an untinted dark card since #2030, and only the rescope clears it on a tint', () => {
    expect(ratio(rgbOf(darkBlock, 'fg-muted'), rgbOf(darkBlock, 'surface'))).toBeCloseTo(4.69, 2)
    for (const st of TINTED) expect(metaRatio(darkBlock, st, rgbOf(darkBlock, 'fg-muted')), st).toBeLessThan(4.5)
  })

  it('choice badges and multi-select chips keep >= 4.5:1 under the stage opacity', () => {
    const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
    for (const stage of TINTED) {
      const { hue, alpha, opacity } = parse(stage)
      for (const [n, block] of themes) {
        const tint = blend(rgbOf(block, hue), rgbOf(block, 'surface'), alpha)
        const onTint = (fg: number[], bg: number[]) => ratio(blend(fg, tint, opacity), blend(bg, tint, opacity))
        for (const [key, spec] of Object.entries(CHOICE_COLORS)) {
          const pair = spec[n]
          expect(onTint(hex(pair.fg), hex(pair.bg)), `${stage} ${n} ${key}`).toBeGreaterThanOrEqual(4.5)
        }
        // MultiSelectChips: bg-surface-hover text-fg-secondary (fg-secondary is not rescoped).
        expect(onTint(resolve(block, 'fg-secondary'), rgbOf(block, 'surface-hover'))).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('every sibling component CardItem and the row components import is scanned or portaled', () => {
    for (const f of CARD_FACE_FILES) {
      const src = readFileSync(`src/components/Card/${f}.tsx`, 'utf8')
      for (const m of src.matchAll(/from "\.\/([A-Za-z]+)"/g)) {
        expect(CARD_FACE_FILES.includes(m[1]) || PORTALED.includes(m[1]) || NO_MARKUP.includes(m[1]), `${f}.tsx imports ./${m[1]}`).toBe(true)
      }
    }
  })

  // A new metadata element in a color outside META (for example plain `text-warning` or
  // `text-primary-soft`) would not be rescoped, so it fails here until it is either rescoped or listed
  // with a reason. Every `text-<x>` utility is checked except size, alignment, wrap and overflow ones,
  // and an opacity modifier (`text-fg-muted/60`) on any text color is rejected: the pinned ratios
  // assume full-opacity text.
  it('every text color on the card face is covered by the rescope or listed with a reason', () => {
    const allowed = new Set([
      ...META,
      'fg', // card title and the aging tooltip (bg-sunken); pinned in the #1841 ramp test above
      'on-primary', // selection checkbox tick on its solid bg-primary-emphasis fill, outside the metadata row
    ])
    for (const f of CARD_FACE_FILES) {
      const src = readFileSync(`src/components/Card/${f}.tsx`, 'utf8')
      for (const m of src.matchAll(TEXT_UTILITY)) {
        const [whole, name, alpha] = m
        if (NOT_COLOR.has(name)) continue
        expect(alpha, `${f}.tsx uses ${whole}: no opacity modifier on card-face text`).toBeUndefined()
        if (name.endsWith('-on-tint')) continue // explicit on-tint token, as the urgency badge uses
        expect(allowed.has(name), `${f}.tsx uses ${whole}`).toBe(true)
      }
    }
  })

  // The rescope rebinds the token, not just its text utility, so a fill, border, ring or decoration
  // in a rebound token inside the row would also shift. Each such use must be listed here with a reason.
  it('every non-text utility on a rebound token is listed with a reason', () => {
    const intended = new Set([
      'border-fg-tertiary', // dotted quick-edit underline under a chip value: follows the rescoped text tone
      'outline-info', // arrival cue dashed outline on the card root (#2892), outside the metadata row; a non-text mark
      'ring-info', // transient context-menu target outline on the card root (#2059), outside the metadata row
      'bg-info', // context-target bg-info/10 fill on the card root (CardItem), outside the metadata row (and dropped under a tint)
      'border-info', // CardChildrenRollup Doing segment outline (#2210): a >=3:1 non-text mark (5.75 dark / 5.17 light on the card), drawn in the footer, not the metadata row
      'border-danger', // CardChildrenRollup blocked segment outline (#2210): 4.83:1 light / 5.29 dark non-text mark
      'bg-success', // TrackChips done chip bg-success/20 (#2278): its text is the explicit text-success-on-tint token, an explicit on-tint token (not rescoped)
    ])
    // Literal regex (no RegExp constructor); the token list must match the rescope exactly.
    const rebound = ['fg-tertiary', 'fg-muted', 'fg-faint', 'info', 'danger', 'success']
    expect([...rebound].sort()).toEqual(Object.keys(remap).sort())
    const re = /\b(?:bg|border|ring|outline|fill|stroke|decoration|divide|shadow|from|via|to|accent|caret|placeholder)-(?:fg-tertiary|fg-muted|fg-faint|info|danger|success)(?![a-z-])/g
    for (const f of CARD_FACE_FILES) {
      const src = readFileSync(`src/components/Card/${f}.tsx`, 'utf8')
      for (const [cls] of src.matchAll(re)) expect(intended.has(cls), `${f}.tsx uses ${cls}`).toBe(true)
    }
  })
})

// #1862: the same card face with no tint, where every text element sits directly on bg-surface.
// fg-muted (3.07:1 dark before #2030) and the dense empty-field ghost's fg-faint (1.93 dark / 2.56 light) were
// below 4.5:1 there, so those elements moved to fg-tertiary, and so did the sibling surfaces that
// carry the same metadata or the same custom-field names:
// - CustomFieldValueDisplay: its chip and row-chip variants are the same chip on the swimlane band. AdminOnlyFieldGlyph: the row chip mounts it.
// - CardPeekPopover: at comfortable density it carries the metadata moved off the face.
// - SwimlaneFieldEditRow: the swimlane field names outside the band.
// - ArchivedCardsPanel: archived cards are bg-sunken rows inside a bg-surface panel.
// Each file lists every background its text sits on; the check takes the worst. The values are the
// ones recorded in frontend/CLAUDE.md § Card aging ramp.
// - LensIssueCard (#2238): open cards are bg-surface, closed cards bg-sunken, and hover is a border
//   step (hover:border-line-emphasis), never a fill, because on bg-surface-hover even fg-tertiary is
//   4.04:1 dark. Its text therefore only ever sits on those two backgrounds.
describe('untinted card face text (#1862)', () => {
  const FILES: Record<string, string[]> = {
    ...Object.fromEntries(CARD_FACE_FILES.map((f) => [`Card/${f}`, ['surface']])),
    'Card/CustomFieldValueDisplay': ['surface'],
    'Common/AdminOnlyFieldGlyph': ['surface'],
    'Card/CardPeekPopover': ['surface'],
    'Board/SwimlaneFieldEditRow': ['surface'],
    'Board/ArchivedCardsPanel': ['surface', 'surface-sunken'],
    'Board/Lens/LensIssueCard': ['surface', 'surface-sunken'],
  }
  // A token that may sit below 4.5:1 on its file's backgrounds, with its reason.
  const EXEMPT: Record<string, string> = {
    'on-primary': 'selection checkbox tick on its solid bg-primary-emphasis fill, not on bg-surface',
  }
  // Exact non-text elements cut out of a file before it is scanned, each with its reason. Only the
  // matched element is exempt; every other class in the file is still checked.
  const NON_TEXT: Record<string, [element: string, reason: string]> = {
    'Board/ArchivedCardsPanel': ['<span className="text-fg-faint text-2xl">📦</span>', 'empty-state emoji, which paints its own colors'],
  }
  const read = (f: string) => readFileSync(`src/components/${f}.tsx`, 'utf8')
  const used = new Map<string, Set<string>>(Object.keys(FILES).map((f) => [f, new Set<string>()]))
  for (const f of Object.keys(FILES)) {
    const src = NON_TEXT[f] ? read(f).replace(NON_TEXT[f][0], '') : read(f)
    for (const [, name] of src.matchAll(TEXT_UTILITY)) if (!NOT_COLOR.has(name)) used.get(f)!.add(name)
  }
  // Tones CardItem gets from utils, not class literals: the untinted urgency badge, and the stale
  // badge tone (which only renders on a tint, but is checked on bare surface too).
  const strip = (cls: string) => cls.replace(/^text-/, '')
  for (const tone of ['danger', 'warning', 'info'] as const) used.get('Card/CardItem')!.add(strip(urgencyBadgeToneClass(tone, 'none')))
  used.get('Card/CardItem')!.add(strip(staleBadgeToneClass('none')))
  const allUsed = new Set([...used.values()].flatMap((s) => [...s]))
  const onBg = (block: string, t: string, bg = 'surface') => ratio(rgbOf(block, t), rgbOf(block, bg))

  it('each non-text exemption matches exactly one element, and is the only fg-faint in its file', () => {
    for (const [f, [element]] of Object.entries(NON_TEXT)) {
      const src = read(f)
      expect(src.split(element).length - 1, `${f}: ${element}`).toBe(1)
      expect(src.match(/\btext-fg-faint\b/g), `${f}: fg-faint outside ${element}`).toHaveLength(1)
    }
  })

  it('never uses fg-muted or fg-faint for text', () => {
    for (const [f, tokens] of used) {
      expect(tokens.has('fg-muted'), `${f} uses text-fg-muted`).toBe(false)
      expect(tokens.has('fg-faint'), `${f} uses text-fg-faint`).toBe(false)
    }
    // fg-faint is unchanged and decorative-only. #2030 retuned dark fg-muted from 3.07 / 3.75 to the
    // values below, but the card face keeps fg-tertiary as its floor (one tone with the tinted rendering).
    expect(onBg(darkBlock, 'fg-muted')).toBeCloseTo(4.69, 2)
    expect(onBg(darkBlock, 'fg-muted', 'surface-sunken')).toBeCloseTo(5.72, 2)
    expect(onBg(darkBlock, 'fg-faint')).toBeCloseTo(1.93, 2)
    expect(onBg(lightBlock, 'fg-faint')).toBeCloseTo(2.56, 2)
  })

  it('feeds both util tones to the guard', () => {
    expect(staleBadgeToneClass('none')).toBe('text-warning-on-tint')
    expect(onBg(darkBlock, 'warning-on-tint')).toBeCloseTo(8.67, 2)
    expect(onBg(lightBlock, 'warning-on-tint')).toBeCloseTo(7.31, 2)
    expect(used.get('Card/CardItem')!.has('warning-on-tint')).toBe(true)
  })

  // Worst: light danger on bg-sunken (ArchivedCardsPanel) 4.62; dark danger on bg-surface 5.29.
  it.each([
    ['dark', darkBlock, 5.29],
    ['light', lightBlock, 4.62],
  ])('%s theme: every other text token used holds >= 4.5:1 on each of its backgrounds', (_n, block, floor) => {
    const ratios: number[] = []
    for (const [f, tokens] of used) {
      for (const t of tokens) {
        if (t in EXEMPT) continue
        for (const bg of FILES[f]) {
          const r = onBg(block, t, bg)
          expect(r, `${f}: ${t} on ${bg}`).toBeGreaterThanOrEqual(4.5)
          ratios.push(r)
        }
      }
    }
    expect(allUsed).toContain('fg-tertiary')
    expect(Math.min(...ratios)).toBeCloseTo(floor, 2)
  })

  it('fg-tertiary, the tone the muted and ghost text moved to, is 5.71 / 7.58 on surface and 6.96 / 7.24 on sunken', () => {
    expect(onBg(darkBlock, 'fg-tertiary')).toBeCloseTo(5.71, 2)
    expect(onBg(lightBlock, 'fg-tertiary')).toBeCloseTo(7.58, 2)
    expect(onBg(darkBlock, 'fg-tertiary', 'surface-sunken')).toBeCloseTo(6.96, 2)
    expect(onBg(lightBlock, 'fg-tertiary', 'surface-sunken')).toBeCloseTo(7.24, 2)
  })

  // #2029: light --success moved from green-600 (3.30:1 on white) to green-700, so the
  // checklist-complete count needs no exemption; the floor test above now checks it too.
  it('success, the checklist-complete count, clears AA untinted in both themes (#2029)', () => {
    expect(allUsed.has('success')).toBe(true)
    expect(onBg(lightBlock, 'success')).toBeCloseTo(5.02, 2)
    expect(onBg(lightBlock, 'success', 'surface-sunken')).toBeCloseTo(4.79, 2)
    expect(onBg(darkBlock, 'success')).toBeGreaterThanOrEqual(4.5)
  })

  // #871: the untinted due-soon badge and the due pill moved off plain `warning` (orange-600, 3.56:1
  // on white in light mode, #2029) onto `warning-on-tint`, so the exemption is gone. No card-face file
  // may use plain `text-warning` again, and the replacement holds 8.67:1 dark / 7.31:1 light on surface
  //, with the surface and surface-sunken floors pinned by the #2046 describe above.
  it('plain warning is no longer used on the card face, and its on-tint replacement clears AA', () => {
    expect(allUsed.has('warning')).toBe(false)
    expect(urgencyBadgeToneClass('warning', 'none')).toBe('text-warning-on-tint')
    // Plain light warning was orange-600, 3.56:1, which is why the swap was needed; #2029 made it
    // orange-700 (5.18:1), but the card face keeps the on-tint token, which holds more.
    expect(onBg(lightBlock, 'warning')).toBeCloseTo(5.18, 2)
    expect(onBg(darkBlock, 'warning-on-tint')).toBeGreaterThanOrEqual(8.6)
    expect(onBg(lightBlock, 'warning-on-tint')).toBeGreaterThanOrEqual(7.3)
  })
})

// #1857: leftovers missed by the #1550 / #1237 / #831 sweeps. Source-level guards so they stay fixed.
describe('design-system leftovers (#1857)', () => {
  const read = (p: string) => readFileSync(p, 'utf8')

  it('RoleInfoTooltip trigger respects the 12px typography floor', () => {
    const src = read('src/components/Common/RoleInfoTooltip.tsx')
    expect(src).not.toMatch(/text-\[(\d|1[01])px\]/)
    expect(src).toContain('text-xs')
  })

  it('ActivityTabPanel has no raw hex colors and its tokens are declared in both themes', () => {
    expect(read('src/components/Card/ActivityTabPanel.tsx')).not.toMatch(/["'`]#[0-9a-fA-F]{3,8}["'`]/)
    for (const t of ['activity-date', 'activity-assign']) {
      expect(darkBlock).toContain(`--${t}:`)
      expect(lightBlock).toContain(`--${t}:`)
      expect(tw).toContain(`"${t}": "rgb(var(--${t}) / <alpha-value>)"`)
    }
  })
})

// #1133: health pills are `bg-<hue>/20` with on-tint text (HEALTH_STATUS_STYLES), on every
// surface they sit on (the board's Row 1 and the group header on canvas/sunken, list rows and
// the group tree on surface). Pin the four pairings at the #1550 floor of 5.26:1, both themes.
describe('health status pairings (#1133)', () => {
  const pair = (cls: string) => {
    const fill = /\bbg-([a-z-]+)\/20\b/.exec(cls)
    const text = /\btext-([a-z-]+-on-tint)\b/.exec(cls)
    if (!fill || !text) throw new Error(`unparseable health classes: ${cls}`)
    return { fill: fill[1], text: text[1] }
  }

  it('every state uses a /20 tint, a /60 border and on-tint text, with a hollow neutral for No status', () => {
    for (const cls of Object.values(HEALTH_STATUS_STYLES)) {
      expect(cls).toMatch(/\bbg-[a-z-]+\/20\b/)
      expect(cls).toMatch(/\bborder-[a-z-]+\/60\b/)
      expect(cls).toMatch(/\btext-[a-z-]+-on-tint\b/)
    }
    expect(pair(HEALTH_STATUS_STYLES.none)).toEqual({ fill: 'fg-muted', text: 'muted-on-tint' })
    for (const v of ['on_track', 'at_risk', 'off_track'] as const) {
      expect(HEALTH_STATUS_TEXT[v]).toBe(`text-${pair(HEALTH_STATUS_STYLES[v]).text}`)
    }
  })

  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  // #2029 darkened light --warning / --success (the /20 fills) to the -700 step, so the light floor
  // moved from 5.26 to 5.00 (success on canvas); still AA.
  ])('%s theme: every pairing holds >= 5.00:1 on canvas, sunken and surface', (_n, block) => {
    for (const [state, cls] of Object.entries(HEALTH_STATUS_STYLES)) {
      const { fill, text } = pair(cls)
      for (const surf of ['canvas', 'surface-sunken', 'surface']) {
        const tint = blend(rgbOf(block, fill), rgbOf(block, surf), 0.2)
        expect(ratio(rgbOf(block, text), tint), `${state} on ${surf}`).toBeGreaterThanOrEqual(5.0)
      }
    }
  })
})

// #2252: the swimlane focus banner (BoardView) is a `bg-primary/<alpha>` tint. Its text, including the
// secondary `text-fg-tertiary` status cue ("· doesn't match lane filters", #2251), sits on that tint.
// The tint's backdrop is the board page, so the check takes the worst of canvas, sunken and surface.
// Every text color in the banner is parsed from the source, so a new tone or a changed alpha re-runs.
describe('focus banner text on its primary tint (#2252)', () => {
  const src = readFileSync('src/components/Board/BoardView.tsx', 'utf8')
  const start = src.indexOf('{/* Focus mode banner')
  const banner = src.slice(start, src.indexOf('Exit focus', start))
  const alpha = Number(/\bbg-primary\/(\d+)\b/.exec(banner)?.[1]) / 100
  // Rest-state text colors only; `hover:text-*` sits on the button's own opaque hover fill (checked below).
  const tones = new Set(
    [...banner.matchAll(/(?<![a-z:-])text-([a-z][a-z-]*)\b/g)].map((m) => m[1]).filter((t) => !NOT_COLOR.has(t)),
  )

  it('parses the banner: a /15 primary tint carrying info-on-tint, the fg-tertiary cue and the fg-secondary button', () => {
    expect(start).toBeGreaterThan(-1)
    expect(alpha).toBe(0.15)
    expect([...tones].sort()).toEqual(['fg-secondary', 'fg-tertiary', 'info-on-tint'])
    expect(banner).toMatch(/role="status" className="text-xs text-fg-tertiary /)
  })

  // Worst: dark fg-tertiary over a surface backdrop, 4.99. No tint-scoped token is needed.
  it.each([
    ['dark', darkBlock, 4.99],
    ['light', lightBlock, 5.65],
  ])('%s theme: every banner text tone holds >= 4.5:1 on the tint over canvas, sunken and surface', (_n, block, floor) => {
    const ratios: number[] = []
    for (const t of tones) {
      for (const base of ['canvas', 'surface-sunken', 'surface']) {
        const r = ratio(rgbOf(block, t), blend(rgbOf(block, 'primary'), rgbOf(block, base), alpha))
        expect(r, `${t} over ${base}`).toBeGreaterThanOrEqual(4.5)
        ratios.push(r)
      }
    }
    expect(Math.min(...ratios)).toBeCloseTo(floor, 2)
    // The Exit focus hover state: hover:text-fg on its own opaque hover:bg-surface-hover fill.
    expect(banner).toContain('hover:text-fg hover:bg-surface-hover')
    expect(ratio(rgbOf(block, 'fg'), rgbOf(block, 'surface-hover'))).toBeGreaterThanOrEqual(4.5)
  })
})

// #2238: the closed Lens card was opacity-70 over the lane's bg-canvas, which blended its text toward
// the canvas: the Closed pill (fg-muted on bg-surface-hover) and the #number (fg-muted on bg-surface).
// It now recedes on bg-sunken with a bordered fg-tertiary pill and a fg-secondary title, at full opacity.
describe('closed Lens card text (#2238)', () => {
  const lens = readFileSync('src/components/Board/Lens/LensIssueCard.tsx', 'utf8')
  const dimmed = (b: string, fg: string, bg: string) =>
    ratio(blend(rgbOf(b, fg), rgbOf(b, 'canvas'), 0.7), blend(rgbOf(b, bg), rgbOf(b, 'canvas'), 0.7))

  it('the old opacity-70 put the pill and #number below AA in both themes', () => {
    // Measured with the pre-#2030 fg-muted (slate-500 in both themes), which is what shipped with the dim.
    const [oldDark, oldLight] = [darkBlock, lightBlock].map((b) => b.replace(/--fg-muted: [\d ]+;/, '--fg-muted: 100 116 139;'))
    expect(dimmed(oldDark, 'fg-muted', 'surface-hover')).toBeCloseTo(1.72, 2)
    expect(dimmed(oldLight, 'fg-muted', 'surface-hover')).toBeCloseTo(2.58, 2)
    expect(dimmed(oldDark, 'fg-muted', 'surface')).toBeCloseTo(2.13, 2)
    expect(dimmed(oldLight, 'fg-muted', 'surface')).toBeCloseTo(2.75, 2)
  })

  it('closed state is a bg-sunken face, a bordered fg-tertiary pill and a fg-secondary title', () => {
    expect(lens).toContain('${closed ? "bg-sunken" : "bg-surface"}')
    expect(lens).toContain('"border-line text-fg-tertiary"')
    expect(lens).toContain('${closed ? "text-fg-secondary" : "text-fg"}')
  })

  it.each([
    ['dark', darkBlock, 6.96, 5.71, 12.02],
    ['light', lightBlock, 7.24, 7.58, 9.9],
  ])('%s theme: pill on sunken, #number on surface and closed title on sunken hold the pinned ratios', (_n, b, pill, num, title) => {
    expect(ratio(rgbOf(b, 'fg-tertiary'), rgbOf(b, 'surface-sunken'))).toBeCloseTo(pill, 2)
    expect(ratio(rgbOf(b, 'fg-tertiary'), rgbOf(b, 'surface'))).toBeCloseTo(num, 2)
    expect(ratio(rgbOf(b, 'fg-secondary'), rgbOf(b, 'surface-sunken'))).toBeCloseTo(title, 2)
  })
})

// #2030: fg-muted is AA text on every resting surface in both themes; fg-faint is decorative-only.
// Dark fg-muted was slate-500 (3.07 surface / 3.75 sunken / 4.24 canvas) and light slate-500 was 4.34
// on canvas and surface-hover. Both were retuned rather than promoting ~500 uses one by one.
describe('fg-muted retune and fg-faint scope (#2030)', () => {
  const themes = [
    ['dark', darkBlock],
    ['light', lightBlock],
  ] as const
  const on = (b: string, t: string, bg: string) => ratio(rgbOf(b, t), rgbOf(b, bg))
  const RESTING = ['canvas', 'surface-sunken', 'surface', 'surface-raised']

  it('pins the retuned fg-muted values', () => {
    expect(rgbOf(darkBlock, 'fg-muted')).toEqual([132, 147, 169])
    expect(rgbOf(lightBlock, 'fg-muted')).toEqual([92, 108, 131])
  })

  it.each([
    ['dark', darkBlock, { canvas: 6.46, 'surface-sunken': 5.72, surface: 4.69, 'surface-raised': 4.69 }],
    ['light', lightBlock, { canvas: 4.88, 'surface-sunken': 5.11, surface: 5.35, 'surface-raised': 5.35 }],
  ])('%s theme: fg-muted holds >= 4.5:1 on every resting surface', (_n, b, pinned) => {
    for (const bg of RESTING) {
      expect(on(b, 'fg-muted', bg), bg).toBeGreaterThanOrEqual(4.5)
      expect(on(b, 'fg-muted', bg), bg).toBeCloseTo(pinned[bg as keyof typeof pinned], 2)
    }
  })

  // On the hover and pressed fills dark fg-muted (3.32 / 2.43) and even fg-tertiary (4.04 / 2.96) are
  // below AA, which is why text on a static bg-surface-hover / bg-surface-active fill is fg-secondary.
  it('hover and pressed fills: fg-muted and fg-tertiary are sub-AA in dark, fg-secondary holds in both themes', () => {
    expect(on(darkBlock, 'fg-muted', 'surface-hover')).toBeCloseTo(3.32, 2)
    expect(on(darkBlock, 'fg-muted', 'surface-active')).toBeCloseTo(2.43, 2)
    expect(on(darkBlock, 'fg-tertiary', 'surface-hover')).toBeCloseTo(4.04, 2)
    expect(on(lightBlock, 'fg-muted', 'surface-hover')).toBeCloseTo(4.88, 2)
    expect(on(lightBlock, 'fg-muted', 'surface-active')).toBeLessThan(4.5)
    // fg-secondary on surface-hover: the Pinned chips, the date placeholders and the #2083 Superuser chip.
    expect(on(darkBlock, 'fg-secondary', 'surface-hover')).toBeCloseTo(6.97, 2)
    expect(on(lightBlock, 'fg-secondary', 'surface-hover')).toBeCloseTo(9.45, 2)
    for (const [, b] of themes) expect(on(b, 'fg-secondary', 'surface-active')).toBeGreaterThanOrEqual(4.5)
  })

  it.each(themes)('%s theme: the text hierarchy stays ordered and each step stays visible', (_n, b) => {
    const order = ['fg', 'fg-secondary', 'fg-tertiary', 'fg-muted', 'fg-faint'].map((t) => lum(rgbOf(b, t)))
    const descending = b === darkBlock
    for (let i = 1; i < order.length; i++) expect(descending ? order[i] < order[i - 1] : order[i] > order[i - 1]).toBe(true)
    // muted/tertiary is the compressed step: 1.22 dark, 1.42 light.
    expect(ratio(rgbOf(b, 'fg-tertiary'), rgbOf(b, 'fg-muted'))).toBeGreaterThanOrEqual(1.2)
    expect(ratio(rgbOf(b, 'fg-muted'), rgbOf(b, 'fg-faint'))).toBeGreaterThanOrEqual(1.8)
  })

  // Avatar `?` fallback: white on the brighter dark fg-muted would be 3.12, so the glyph is knocked out
  // in the surface color: 4.69 dark / 5.35 light.
  it('Avatar fallback glyph holds AA on its bg-fg-muted disc in both themes', () => {
    expect(readFileSync('src/components/Common/Avatar.tsx', 'utf8')).toContain('bg-fg-muted text-surface')
    expect(ratio(rgbOf(darkBlock, 'on-primary'), rgbOf(darkBlock, 'fg-muted'))).toBeLessThan(4.5)
    expect(on(darkBlock, 'surface', 'fg-muted')).toBeCloseTo(4.69, 2)
    expect(on(lightBlock, 'surface', 'fg-muted')).toBeCloseTo(5.35, 2)
  })

  // Every source file, for the class-literal guards below.
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? (e.name === 'test' ? [] : walk(`${dir}/${e.name}`)) : /\.tsx?$/.test(e.name) ? [`${dir}/${e.name}`] : [],
    )
  const sources = walk('src').map((f) => [f, readFileSync(f, 'utf8')] as const)
  const literals = (src: string) => [...src.matchAll(/["'`]([^"'`\n]*)["'`]/g)].map((m) => m[1])

  // A fg-muted tint fill (bg-fg-muted/N) brightens with the retune, so fg-tertiary text on it fell to
  // 4.20:1 dark over surface; every such pill now carries muted-on-tint. Checked over each resting surface.
  it('every bg-fg-muted/N pill carries text that holds AA on the fill in both themes', () => {
    let seen = 0
    for (const [f, src] of sources) {
      for (const lit of literals(src)) {
        const fill = /(?<![:\w-])bg-fg-muted\/(\d+)\b/.exec(lit)
        if (!fill) continue
        const texts = [...lit.matchAll(/(?<![:\w-])text-([a-z][a-z-]*)\b/g)].map((m) => m[1]).filter((t) => !NOT_COLOR.has(t))
        expect(texts, `${f}: ${lit}`).toEqual(['muted-on-tint'])
        for (const [, b] of themes) {
          for (const bg of ['canvas', 'surface-sunken', 'surface']) {
            const tint = blend(rgbOf(b, 'fg-muted'), rgbOf(b, bg), Number(fill[1]) / 100)
            expect(ratio(rgbOf(b, 'muted-on-tint'), tint), `${f} over ${bg}`).toBeGreaterThanOrEqual(5.0)
          }
        }
        seen++
      }
    }
    expect(seen).toBeGreaterThanOrEqual(4)
    // The pairing it replaced.
    expect(ratio(rgbOf(darkBlock, 'fg-tertiary'), blend(rgbOf(darkBlock, 'fg-muted'), rgbOf(darkBlock, 'surface'), 0.2))).toBeCloseTo(4.2, 2)
  })

  // A class literal that paints a resting hover/pressed fill must not put fg-muted, fg-faint or
  // fg-tertiary text on it (sub-AA in dark). `hover:bg-surface-hover` is a state, not a resting fill.
  it('no class literal puts fg-tertiary, fg-muted or fg-faint text on a resting surface-hover or surface-active fill', () => {
    const bad: string[] = []
    for (const [f, src] of sources) {
      for (const lit of literals(src)) {
        if (!/(?<![:\w/-])bg-surface-(hover|active)(?![\w/-])/.test(lit)) continue
        if (/(?<![:\w-])text-fg-(tertiary|muted|faint)\b/.test(lit)) bad.push(`${f}: ${lit}`)
      }
    }
    expect(bad).toEqual([])
  })

  // fg-faint (1.93 dark / 2.56 light on surface) is decorative-only: separators, icons, emoji, hover-reveal
  // and disabled controls. A line using it must show one of those markers, or be listed with its reason.
  it('fg-faint is used only for decorative, hover-reveal or disabled elements', () => {
    const DECORATIVE = /aria-hidden|<svg|opacity-0|opacity-40|cursor-not-allowed|^\s*(\/\/|\*|\{\/\*)/
    const LISTED: Record<string, string> = {
      'src/components/Card/CardRelationsSection.tsx:className={`w-3.5 h-3.5 text-fg-faint group-hover/rel:text-fg-tertiary': 'disclosure chevron <svg>, attribute on its own line',
      'src/components/Board/ArchivedCardsPanel.tsx:<span className="text-fg-faint text-2xl">📦</span>': 'empty-state emoji, which paints its own colors',
      'src/components/Board/Lens/LensSwimlaneRow.tsx:className="col-span-full flex items-center justify-center py-2 text-xs text-fg-faint select-none"': 'aria-hidden empty-lane dash (next line); the count lives in the column header',
    }
    const bad: string[] = []
    const listedSeen = new Set<string>()
    for (const [f, src] of sources) {
      for (const line of src.split('\n')) {
        if (!/(?<![:\w-])text-fg-faint\b/.test(line) || DECORATIVE.test(line)) continue
        const key = Object.keys(LISTED).find((k) => k.startsWith(`${f}:`) && line.includes(k.slice(f.length + 1)))
        if (key) listedSeen.add(key)
        else bad.push(`${f}: ${line.trim()}`)
      }
    }
    expect(bad).toEqual([])
    expect([...listedSeen].sort()).toEqual(Object.keys(LISTED).sort())
  })
})

// #2030: a parent fill with child text. The resting-fill scan above reads one class literal at a time, so
// it cannot see a track (`bg-surface-hover`) whose children set their own text tone. Limit: a general
// parent/child scan would need JSX parsing; these pins cover the two known tracks (the ViewToggle and the
// RichTextEditor toolbar) by reading the tone each child class string uses.
describe('child text tones on a resting bg-surface-hover track (#2030)', () => {
  const view = readFileSync('src/components/Board/BoardView.tsx', 'utf8')
  const editor = readFileSync('src/components/Card/RichTextEditor.tsx', 'utf8')

  it('ViewToggle: every tab rests at fg-secondary on the toolbar surface, with no bg-surface-hover track (#2269)', () => {
    const toggle = view.slice(view.indexOf('const btn = '), view.indexOf('{btn("Analytics"'))
    expect(toggle).not.toContain('bg-surface-hover rounded p-0.5')
    expect(toggle).toContain('border-b-2')
    const rest = [...toggle.matchAll(/: muted\s*\? "([^"]*)"\s*: "([^"]*)"|: "(text-fg-[a-z]+ [^"]*)"/g)]
    expect(rest.length).toBeGreaterThanOrEqual(1)
    expect(toggle).not.toMatch(/"text-fg-(tertiary|muted|faint)[ "]/)
    expect(toggle).not.toMatch(/"text-fg-(tertiary|muted|faint) italic/)
    // One shared btn() renders every tab since #2648 (the Analytics tab no longer has a copy of its own): muted + resting.
    expect(toggle.match(/"text-fg-secondary[ "]/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
  })

  it('RichTextEditor: toolbar glyph buttons rest at fg-secondary on the bg-surface-hover toolbar', () => {
    expect(editor).toContain('bg-surface-hover rounded-t-lg border border-line-strong border-b-0')
    expect(editor).not.toMatch(/: "text-fg-(tertiary|muted|faint) hover:bg-surface-hover/)
    expect(editor.match(/: "text-fg-secondary hover:bg-surface-hover hover:text-fg"/g)?.length).toBe(2)
  })

  it('hover-row and selected-fill children rest at fg-secondary or brighten on hover (#2030 round 2)', () => {
    const card = readFileSync('src/components/Card/CardDetail.tsx', 'utf8')
    const links = readFileSync('src/components/Card/LinksAndFiles.tsx', 'utf8')
    expect(links).toContain('hover:bg-surface-hover focus-within:bg-surface-hover')
    expect(links).toContain('text-fg-muted group-hover:text-fg-secondary group-focus-within:text-fg-secondary break-words">{meta}')
    expect(card).toContain('line-through text-fg-muted group-hover:text-fg-secondary')
    const rel = readFileSync('src/components/Card/CardRelationsSection.tsx', 'utf8')
    expect(rel.match(/text-fg-muted group-hover:text-fg-secondary/g)?.length).toBe(3)
    const settings = readFileSync('src/components/Board/BoardSettingsModal.tsx', 'utf8')
    expect(settings).toContain('text-fg-muted group-hover:text-fg-secondary break-all">{u.email}')
    expect(settings).toContain('className="group w-full text-left px-3 py-2.5 hover:bg-surface-hover')
    const mention = readFileSync('src/components/Card/MentionTextarea.tsx', 'utf8')
    expect(mention).toContain('i === selectedIndex ? "text-fg-secondary" : "text-fg-tertiary"')
    expect(mention).toContain('group-hover:text-fg-secondary')
    expect(mention).toContain('py-2 text-sm group flex flex-col')
    // The checklist row is the group (CardDetail); its due text must brighten on hover.
    const ctl = readFileSync('src/components/Card/ChecklistItemControls.tsx', 'utf8')
    expect(ctl).toContain('NEUTRAL_TONE = "text-fg-tertiary group-hover:text-fg-secondary')
    expect(ctl).toContain('"text-danger" : "text-fg-tertiary group-hover:text-fg-secondary"')
  })

  it.each([
    ['dark', darkBlock, 6.97, 4.04],
    ["light", lightBlock, 9.45, 6.92],
  ])('%s theme: fg-secondary clears AA on the track where fg-tertiary does not', (_n, block, secondary, tertiary) => {
    expect(ratio(rgbOf(block, 'fg-secondary'), rgbOf(block, 'surface-hover'))).toBeCloseTo(secondary, 2)
    expect(ratio(rgbOf(block, 'fg-tertiary'), rgbOf(block, 'surface-hover'))).toBeCloseTo(tertiary, 2)
  })
})

// #2030: revoked, used and expired invite rows used to dim with whole-row opacity-60/75/70, which blends
// every tone toward the backdrop (the "never whole-card opacity" rule, #2238). They now keep the bg-sunken face
// with undimmed tones; the status pill, not the dim, carries the state.
describe('InviteLinkPanel dimmed rows (#2030)', () => {
  const panel = readFileSync('src/components/Group/InviteLinkPanel.tsx', 'utf8')

  it('uses no opacity class on a row', () => {
    expect(panel).not.toMatch(/opacity-(60|70|75)/)
    // The board-scope row (the group scope now renders ListRow + StatusPill, #2478) keeps the bg-sunken face for
    // every status: revoked and used on border-line, expired on border-danger/40, so the pill carries the state.
    expect(panel).toContain('linkStatus === "revoked" ? "border-line bg-sunken"')
    expect(panel).toContain('linkStatus === "used" ? "border-line bg-sunken"')
    expect(panel).toContain('linkStatus === "expired" ? "border-danger/40 bg-sunken"')
  })

  it.each([
    ["dark", darkBlock, 5.72, 4.5],
    ["light", lightBlock, 5.11, 4.5],
  ])('%s theme: fg-muted metadata holds AA on the bg-sunken row face', (_n, block, pinned, min) => {
    const r = ratio(rgbOf(block, 'fg-muted'), rgbOf(block, "surface-sunken"))
    expect(r).toBeCloseTo(pinned, 2)
    expect(r).toBeGreaterThanOrEqual(min)
    expect(ratio(rgbOf(block, 'fg-tertiary'), rgbOf(block, "surface-sunken"))).toBeGreaterThanOrEqual(min)
    expect(ratio(rgbOf(block, 'danger'), rgbOf(block, "surface-sunken"))).toBeGreaterThanOrEqual(min)
  })
})

// #2264: the Analytics chart colors (chartScale.ts) against the panel face (`bg-surface`). Marks and strokes are
// graphical objects (WCAG 1.4.11, 3:1). `neutralTint` (the Done band's fill, built on `border-strong`) is NOT held
// to it: 2.56:1 light, 1.93:1 dark before any alpha. The band is also stroked `fg-tertiary` (the neutral color) and
// directly labeled at its right edge, so the fill is decoration and the stroke and label carry the band.
describe('Analytics chart colors on the panel surface (#2264)', () => {
  const marks: [string, number, number][] = [
    // token, dark ratio, light ratio
    ['primary-emphasis', 3.98, 3.68],
    ['warning', 6.46, 5.18],
    ['danger', 5.29, 4.83],
    ['fg-tertiary', 5.71, 7.58],
  ]
  it.each(marks)('%s holds 3:1 for strokes and marks in both themes (pinned)', (token, dark, light) => {
    const d = ratio(rgbOf(darkBlock, token), rgbOf(darkBlock, 'surface'))
    const l = ratio(rgbOf(lightBlock, token), rgbOf(lightBlock, 'surface'))
    expect(d).toBeCloseTo(dark, 2)
    expect(l).toBeCloseTo(light, 2)
    expect(d).toBeGreaterThanOrEqual(3)
    expect(l).toBeGreaterThanOrEqual(3)
  })

  it('the neutralTint base is below 3:1, which is why the Done band is stroked and labeled (recorded exception)', () => {
    expect(ratio(rgbOf(darkBlock, 'border-strong'), rgbOf(darkBlock, 'surface'))).toBeCloseTo(1.93, 2)
    expect(ratio(rgbOf(lightBlock, 'border-strong'), rgbOf(lightBlock, 'surface'))).toBeCloseTo(2.56, 2)
  })
})

// #2342: the failed offline banner (and the failed ConnectionStatus chip) put `text-danger-on-tint` on
// `bg-danger-bg/30` over each page surface. Pin the ratios recorded in frontend/CLAUDE.md § Connection
// status indicator. Tightest is light canvas; do not darken the fill or lighten the text.
describe('failed offline banner: danger-on-tint on bg-danger-bg/30 (#2342)', () => {
  it.each([
    ['dark', darkBlock, { canvas: 8.32, 'surface-sunken': 7.35, surface: 6.28 }],
    ['light', lightBlock, { canvas: 4.75, 'surface-sunken': 4.94, surface: 5.13 }],
  ])('%s theme holds the documented ratio on every surface', (_theme, block, pinned) => {
    const text = rgbOf(block, 'danger-on-tint')
    const fill = rgbOf(block, 'danger-bg')
    for (const [surf, floor] of Object.entries(pinned)) {
      const base = rgbOf(block, surf)
      const blended = fill.map((v, i) => 0.3 * v + 0.7 * base[i])
      const r = ratio(text, blended)
      expect(r).toBeGreaterThanOrEqual(4.5)
      expect(r).toBeGreaterThanOrEqual(floor - 0.005)
    }
  })
})

// #2278: contrast of the sub-column / track-chip pairs (frontend/CLAUDE.md § Gated stages and tracks).
// Chips sit on the card face (`surface`); the empty marker sits on `surface` or `surface-sunken`.
describe('sub-column and track chip contrast (#2278)', () => {
  // #2381: the shared --border-strong stays 1.93:1 dark / 2.56:1 light (it carries the chart exception and 80+ other
  // uses), so the boundaries that are the only separator use --border-boundary instead.
  it.each([['dark', darkBlock, 3.64], ['light', lightBlock, 4.76]] as const)('%s theme: boundary border is a 3:1 non-text boundary on surface', (_t, block, pinned) => {
    const r = ratio(rgbOf(block, 'border-boundary'), rgbOf(block, 'surface'))
    expect(r).toBeGreaterThanOrEqual(3)
    expect(r).toBeCloseTo(pinned, 2)
  })

  it.each([['dark', darkBlock], ['light', lightBlock]])('%s theme: boundary border also holds 3:1 on surface-sunken (empty progress segment) and canvas (share page dividers)', (_t, block) => {
    for (const bg of ['surface-sunken', 'canvas']) expect(ratio(rgbOf(block, 'border-boundary'), rgbOf(block, bg))).toBeGreaterThanOrEqual(3)
  })

  it('the sub-column and track uses carry line-boundary, not line-strong', () => {
    for (const f of ['components/Card/TrackChips', 'components/Board/BoardCell', 'components/Board/SwimlaneRow', 'components/Board/PhoneBoard', 'pages/ShareBoardPage']) {
      const src = readFileSync(`src/${f}.tsx`, 'utf8')
      expect(src, f).toContain('border-line-boundary')
      expect(src, f).not.toMatch(/border-(l|dashed) border-line-strong/)
    }
    expect(readFileSync('src/components/Card/TrackChips.tsx', 'utf8')).not.toContain('line-strong')
  })

  it.each([['dark', darkBlock], ['light', lightBlock]])('%s theme: not-applicable chip text holds 4.5:1 on its surface-hover fill', (_t, block) => {
    expect(ratio(rgbOf(block, 'fg-secondary'), rgbOf(block, 'surface-hover'))).toBeGreaterThanOrEqual(4.5)
  })

  it.each([['dark', darkBlock, 1.3], ['light', lightBlock, 1.05]] as const)('%s theme: not-applicable chip fill reads against the card face', (_t, block, floor) => {
    // The chip is identified by icon and words as well, so the fill is not the sole carrier. The floors (1.3 dark, 1.05
    // light) only guard against the fill collapsing into the card face; they are not a design target. Today's ratios are
    // 1.413 dark and 1.0955 light, so an unrelated small tweak to surface or surface-hover must not turn this red.
    expect(ratio(rgbOf(block, 'surface-hover'), rgbOf(block, 'surface'))).toBeGreaterThanOrEqual(floor)
  })

  it.each([['dark', darkBlock], ['light', lightBlock]])('%s theme: the empty sub-column marker (fg-muted) holds 4.5:1 on surface and surface-sunken', (_t, block) => {
    for (const bg of ['surface', 'surface-sunken']) expect(ratio(rgbOf(block, 'fg-muted'), rgbOf(block, bg))).toBeGreaterThanOrEqual(4.5)
  })
})

// #2692: the Filter panel's active-chip pairing, `text-info-on-tint` on the `bg-primary-emphasis/10`
// tint over `bg-surface`. Pinned in both themes at WCAG AA for normal text.
describe('Filter panel active chip contrast (#2692)', () => {
  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: info-on-tint holds >= 4.5:1 on the primary tint over surface', (_n, block) => {
    const fill = rgbOf(block, 'primary-emphasis')
    const text = rgbOf(block, 'info-on-tint')
    const bg = rgbOf(block, 'surface')
    const tint = fill.map((v, i) => 0.1 * v + 0.9 * bg[i])
    expect(ratio(text, tint)).toBeGreaterThanOrEqual(4.5)
  })
})

// #2931: the commitment point's edge bar is `bg-primary` in the board's separator gap, which
// shows `bg-sunken` (the board scroll area and header row are both `bg-sunken`; the separator's
// own fill is `bg-sunken/70` over it). Its glyph sits on the column header card, whose fill is
// the column color at COLUMN_TINT_FILL over `bg-sunken` (`columnTintStyle`): `text-primary` in
// light, `dark:text-primary-emphasis` in dark, because blue-600 drops to ~2.96:1 there on green,
// amber and cyan columns. Both are non-text marks: WCAG 1.4.11 asks >= 3:1. Values read from
// index.css, so a token change re-measures here.
describe('commitment point bar and glyph contrast (#2931)', () => {
  const hex = (h: string) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16))
  const mixOver = (c: number[], bg: number[], a: number) => c.map((v, i) => a * v + (1 - a) * bg[i])

  it.each([
    ['dark', darkBlock, 3.45],
    ['light', lightBlock, 4.93],
  ])('%s theme: the bar (--primary) holds >= 3:1 on the board gap (bg-sunken)', (_n, block, pinned) => {
    const r = ratio(rgbOf(block, 'primary'), rgbOf(block, 'surface-sunken'))
    expect(r).toBeGreaterThanOrEqual(3)
    expect(r).toBeGreaterThanOrEqual(pinned)
  })

  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: the bar holds >= 3:1 on the hovered separator wash (bg-info/5 over bg-sunken)', (_n, block) => {
    const sunken = rgbOf(block, 'surface-sunken')
    expect(ratio(rgbOf(block, 'primary'), mixOver(rgbOf(block, 'info'), sunken, 0.05))).toBeGreaterThanOrEqual(3)
  })

  // The canvas's green, amber and cyan columns are the dark-theme worst cases for blue-600.
  const COLUMN_HEXES = [['green', '#10B981'], ['amber', '#F59E0B'], ['cyan', '#06B6D4']] as const

  it.each(COLUMN_HEXES)('dark theme: the glyph (--primary-emphasis) holds >= 4:1 on a %s header tint', (_n, h) => {
    const tint = mixOver(hex(h), rgbOf(darkBlock, 'surface-sunken'), COLUMN_TINT_FILL)
    const r = ratio(rgbOf(darkBlock, 'primary-emphasis'), tint)
    expect(r).toBeGreaterThanOrEqual(4.1)
    // Why the dark glyph is not --primary: blue-600 fails 3:1 on the same tint.
    expect(ratio(rgbOf(darkBlock, 'primary'), tint)).toBeLessThan(3)
  })

  it.each(COLUMN_HEXES)('light theme: the glyph (--primary) holds >= 4.5:1 on a %s header tint', (_n, h) => {
    const tint = mixOver(hex(h), rgbOf(lightBlock, 'surface-sunken'), COLUMN_TINT_FILL)
    expect(ratio(rgbOf(lightBlock, 'primary'), tint)).toBeGreaterThanOrEqual(4.5)
  })

  it('both themes: the glyph holds >= 3:1 on a header tint of any column color (RGB cube sweep)', () => {
    const steps = [0, 51, 102, 153, 204, 255]
    for (const r of steps) for (const g of steps) for (const b of steps) {
      const dark = mixOver([r, g, b], rgbOf(darkBlock, 'surface-sunken'), COLUMN_TINT_FILL)
      const light = mixOver([r, g, b], rgbOf(lightBlock, 'surface-sunken'), COLUMN_TINT_FILL)
      expect(ratio(rgbOf(darkBlock, 'primary-emphasis'), dark)).toBeGreaterThanOrEqual(3)
      expect(ratio(rgbOf(lightBlock, 'primary'), light)).toBeGreaterThanOrEqual(3)
    }
  })
})

// #3569: in light, surface-hover IS the canvas color, so a skeleton block filled with it vanished.
describe('loading skeleton blocks (#3569)', () => {
  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: surface-active is visible on canvas, sunken and surface', (_n, block) => {
    for (const ground of ['canvas', 'surface-sunken', 'surface']) {
      expect(ratio(rgbOf(block, 'surface-active'), rgbOf(block, ground)), ground).toBeGreaterThan(1.1)
    }
  })

  it('no pulsing block is filled with surface-hover, or with a borderless surface', () => {
    const offenders = (readdirSync('src', { recursive: true }) as string[])
      .filter((f) => /\.tsx?$/.test(f) && !f.startsWith('test'))
      .flatMap((f) =>
        readFileSync(`src/${f}`, 'utf8')
          .split('\n')
          .filter((l) => l.includes('animate-pulse') && (/(^|[\s"`])bg-surface-hover\b/.test(l) || (/(^|[\s"`])bg-surface(?![-/\w])/.test(l) && !/[\s"`]border[\s"`-]/.test(l))))
          .map(() => f),
      )
    expect(offenders).toEqual([])
  })

  // These skeletons put `animate-pulse` on a wrapper, so the line scan above cannot see their blocks.
  it.each(['Board/DimensionMatrixView', 'Card/CardChildrenTab', 'Card/ChildBoardPreview'])(
    '%s has no self-closing block filled with surface-hover',
    (f) => {
      const src = readFileSync(`src/components/${f}.tsx`, 'utf8')
      expect(src.match(/<(div|span)\b[^<>]*\brounded bg-surface-hover"\s*\/>/g)).toBeNull()
    },
  )
})

// #3570: card surface, then the stage overlay, then the card body at the stage opacity on top.
describe('done check chip on an aging-tinted card (#3570)', () => {
  const over = (top: number[], bottom: number[], a: number) => top.map((v, i) => a * v + (1 - a) * bottom[i])
  const stages = ['warning', 'stale', 'stale2x', 'stale3x'] as const

  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: chip text on its opaque fill is at least 4.5:1 on every stage', (_n, block) => {
    for (const stage of stages) {
      const { overlayClass, bodyOpacityClass } = AGING_STAGE_CLASSES[stage]
      const [, token, alpha] = overlayClass!.match(/ bg-([a-z-]+)\/(\d+)$/)!
      const surface = rgbOf(block, 'surface')
      const tinted = over(rgbOf(block, token), surface, Number(alpha) / 100)
      const opacity = Number(bodyOpacityClass.replace('opacity-', '')) / 100
      const text = over(rgbOf(block, 'success-on-tint'), tinted, opacity)
      expect(ratio(text, over(surface, tinted, opacity)), stage).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('the chip goes opaque inside the dimmed card body', () => {
    expect(trackToneClass('done')).toContain('[.card-aging-body_&]:bg-surface')
    expect(readFileSync('src/components/Card/CardItem.tsx', 'utf8')).toContain('card-aging-body ${bodyOpacityClass}')
  })
})

// #3571: a focus ring needs 3:1 (WCAG 1.4.11); amber-500 is 2.15:1 on white.
describe('warning focus ring (#3571)', () => {
  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: --warning holds 3:1 on surface, sunken and canvas', (_n, block) => {
    for (const ground of ['surface', 'surface-sunken', 'canvas']) {
      expect(ratio(rgbOf(block, 'warning'), rgbOf(block, ground)), ground).toBeGreaterThanOrEqual(3)
    }
  })

  it('no source file uses the amber-500 token as a focus ring', () => {
    const offenders = (readdirSync('src', { recursive: true }) as string[]).filter(
      (f) => /\.tsx?$/.test(f) && !f.startsWith('test') && /focus(-visible|-within)?:ring-warning-emphasis/.test(readFileSync(`src/${f}`, 'utf8')),
    )
    expect(offenders).toEqual([])
  })
})

// #3572: white initials on the identity palette, untinted and on every aging stage.
describe('teal and cyan avatar initials (#3572)', () => {
  const WHITE = [255, 255, 255]
  const fill = (name: string) =>
    tw.split(`"palette-${name}": "rgb(`)[1].split('/')[0].trim().split(' ').map(Number)
  const over = (top: number[], bottom: number[], a: number) => top.map((v, i) => a * v + (1 - a) * bottom[i])

  it.each(['teal', 'cyan'])('%s: white is at least 4.5:1 untinted', (name) => {
    expect(ratio(WHITE, fill(name))).toBeGreaterThanOrEqual(4.5)
  })

  it.each([
    ['dark', darkBlock, 4.5],
    // Light stays just under AA on the deepest stages: the stage opacity dims the whole body.
    ['light', lightBlock, 4.1],
  ])('%s theme: worst ratio on an aging-tinted card', (_n, block, floor) => {
    let worst = 21
    for (const name of ['teal', 'cyan']) {
      for (const stage of ['warning', 'stale', 'stale2x', 'stale3x'] as const) {
        const { overlayClass, bodyOpacityClass } = AGING_STAGE_CLASSES[stage]
        const [, token, alpha] = overlayClass!.match(/ bg-([a-z-]+)\/(\d+)$/)!
        const tinted = over(rgbOf(block, token), rgbOf(block, 'surface'), Number(alpha) / 100)
        const opacity = Number(bodyOpacityClass.replace('opacity-', '')) / 100
        const r = ratio(over(WHITE, tinted, opacity), over(fill(name), tinted, opacity))
        worst = Math.min(worst, r)
      }
    }
    expect(worst).toBeGreaterThanOrEqual(floor)
  })
})

// #3586: the description line of a selected option card. fg-muted is under AA there in dark.
describe('option card description on the selected fill (#3586)', () => {
  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: fg-tertiary holds 4.5:1 on primary-emphasis/10 over a raised surface', (_n, block) => {
    const tint = rgbOf(block, 'primary-emphasis')
    const fill = rgbOf(block, 'surface-raised').map((v, i) => 0.1 * tint[i] + 0.9 * v)
    expect(ratio(rgbOf(block, 'fg-tertiary'), fill)).toBeGreaterThanOrEqual(4.5)
  })
})

// #3576: the search-match / selected card ring against every surface it can sit beside.
describe('card ring contrast (#3576)', () => {
  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: --card-ring holds 3:1', (_n, block) => {
    for (const surf of ['canvas', 'surface', 'surface-sunken']) {
      expect(ratio(rgbOf(block, 'card-ring'), rgbOf(block, surf))).toBeGreaterThanOrEqual(3)
    }
    expect(tw).toContain('"card-ring": "rgb(var(--card-ring) / <alpha-value>)"')
  })
})

// #3337: card depth is a theme token. Dark keeps its original values; light has no solid rim.
describe('card shadow tokens (#3337)', () => {
  const value = (block: string, name: string) => block.split(`--${name}:`)[1].split(';')[0].trim()

  it('keeps the dark values', () => {
    expect(value(darkBlock, 'card-shadow')).toBe('0 2px 0 rgba(0,0,0,0.45), 0 1px 6px rgba(0,0,0,0.25)')
    expect(value(darkBlock, 'card-shadow-hover')).toBe('0 4px 0 rgba(0,0,0,0.5), 0 6px 16px rgba(0,0,0,0.35)')
  })

  it.each(['card-shadow', 'card-shadow-hover'])('light %s is blurred and at most 0.2 alpha', (name) => {
    for (const layer of value(lightBlock, name).split(/,(?=\s*0 )/)) {
      const [, , blur] = layer.trim().split(/\s+/)
      expect(parseFloat(blur)).toBeGreaterThan(0)
      expect(Number(layer.match(/([\d.]+)\)\s*$/)![1])).toBeLessThanOrEqual(0.2)
    }
  })
})

// #3535: every switch draws the same light knob, 3:1 on the on and off tracks in both themes.
describe('switch thumb contrast (#3535)', () => {
  it.each([
    ['dark', darkBlock],
    ['light', lightBlock],
  ])('%s theme: the thumb holds 3:1 on both tracks', (_n, block) => {
    const thumb = rgbOf(block, 'switch-thumb')
    expect(lum(thumb)).toBeGreaterThan(0.7)
    for (const track of ['primary', 'switch-track-off']) {
      expect(ratio(thumb, rgbOf(block, track))).toBeGreaterThanOrEqual(3)
    }
  })

  it.each([
    'src/components/Common/Toggle.tsx',
    'src/components/Page/parts.tsx',
    'src/components/Board/ChildCardsSettings.tsx',
    'src/components/Board/HideFilterBarButton.tsx',
  ])('%s uses the switch tokens', (file) => {
    const src = readFileSync(file, 'utf8')
    expect(src).toContain('bg-switch-thumb')
    expect(src).toContain('bg-switch-track-off')
    expect(src).not.toMatch(/bg-fg shadow/)
  })
})

// Small `text-info` is under 4.5:1 on a primary or info tint in light. Text there uses
// `text-info-on-tint`. One line at a time: a tint on a parent element is not seen.
describe('text on a primary or info tint', () => {
  // Icon only, so the 3:1 floor applies.
  const ICON_ONLY = ['components/Card/FieldSetBlocks.tsx']
  const tint = /(?<![:\w-])bg-(primary|primary-emphasis|info)\/\d+/
  const text = /(?<![:\w-])text-info(?![-/\w])/

  it('never pairs the tint with plain text-info', () => {
    const offenders = (readdirSync('src', { recursive: true }) as string[])
      .filter((f) => f.endsWith('.tsx') && !f.startsWith('test/') && !ICON_ONLY.includes(f))
      .flatMap((f) => readFileSync(`src/${f}`, 'utf8').split('\n')
        .flatMap((line, i) => (tint.test(line) && text.test(line) ? [`${f}:${i + 1}`] : [])))
    expect(offenders).toEqual([])
  })
})
