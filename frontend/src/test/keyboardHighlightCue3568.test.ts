/// <reference types="node" />
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// #3568: in a listbox driven by aria-activedescendant, focus stays in the input or trigger, so the
// highlighted row is the only focus indicator. A surface-hover fill alone is about 1.06:1 in light.
const ROW = /bg-surface-hover(\/60)?( text-fg)? ring-1 ring-inset ring-primary-emphasis/g
const css = readFileSync('src/index.css', 'utf8')
const blocks = {
  dark: css.slice(css.indexOf(':root,'), css.indexOf('[data-theme="light"] {')),
  light: css.slice(css.indexOf('[data-theme="light"] {')),
}
const rgbOf = (block: string, name: string) =>
  block.split('\n').find((l) => l.trim().startsWith(`--${name}:`))!.split(':')[1].split(';')[0].trim().split(/\s+/).map(Number)
const lum = (c: number[]) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4))
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const ratio = (a: number[], b: number[]) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05)

describe('keyboard highlight cue (#3568)', () => {
  it.each([
    ['Common/CommandPalette', 2],
    ['Common/SelectDropdown', 1],
    ['Common/MultiSelectDropdown', 0],
    ['Layout/BoardSwitcher', 1],
    ['Board/LaneJumpPicker', 1],
    ['Board/BoardSettingsModal', 1],
    ['Card/MentionTextarea', 1],
    ['Card/MentionList', 1],
    ['Card/RelationCardPicker', 1],
  ])('%s draws a ring on the highlighted row, not a fill alone', (file, rows) => {
    const src = readFileSync(`src/components/${file}.tsx`, 'utf8')
    // MultiSelectDropdown already drew a heavier ring-2 cue.
    if (rows === 0) return expect(src).toContain('ring-2 ring-inset ring-primary-emphasis')
    expect(src.match(ROW)).toHaveLength(rows)
  })

  it('Board/FilterPanel rings every result kind aria-activedescendant can name', () => {
    const src = readFileSync('src/components/Board/FilterPanel.tsx', 'utf8')
    expect(src).toContain('? "ring-1 ring-inset ring-primary-emphasis" : ""')
    // Value, field, lane field and Text search rows; "adv" and recent rows are never named (they need an empty query).
    expect(src.match(/\$\{cue\(/g)).toHaveLength(4)
  })

  it.each(Object.entries(blocks))('%s theme: the ring holds 3:1 against the panel around the row', (_n, block) => {
    expect(ratio(rgbOf(block, 'primary-emphasis'), rgbOf(block, 'surface'))).toBeGreaterThanOrEqual(3)
  })
})
