/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { GripIcon } from '../components/Layout/shellIcons'
import { BlockedFilledIcon, BlockedIcon, CheckIcon, EntryModeGlyph, InfoIcon, LimitMark, LockIcon, WarningIcon } from '../components/Common/StatusIcons'

// #2932: the status marks are SVG components, never ⛔ / ⚠ / ✓ text glyphs (font and OS dependent).

describe('StatusIcons', () => {
  it('is decorative by default and sized 16 or 12', () => {
    const { container } = render(<><BlockedIcon /><WarningIcon size={12} /><CheckIcon /></>)
    const svgs = container.querySelectorAll('svg')
    expect(svgs).toHaveLength(3)
    svgs.forEach((s) => expect(s).toHaveAttribute('aria-hidden', 'true'))
    expect(svgs[0]).toHaveClass('w-4', 'h-4')
    expect(svgs[1]).toHaveClass('w-3', 'h-3')
  })

  it('a labeled icon is a named image and drops aria-hidden', () => {
    render(<WarningIcon label="Warning" />)
    expect(screen.getByRole('img', { name: 'Warning' })).not.toHaveAttribute('aria-hidden')
  })

  it('LimitMark draws the barred circle for hard and the triangle otherwise', () => {
    const { container, rerender } = render(<LimitMark hard />)
    expect(container.querySelector('[data-status-icon="blocked"]')).not.toBeNull()
    rerender(<LimitMark hard={false} />)
    expect(container.querySelector('[data-status-icon="warning"]')).not.toBeNull()
  })

  it('EntryModeGlyph draws SVG for warn, block and hard and nothing for off', () => {
    const { container } = render(<><EntryModeGlyph mode="warn" /><EntryModeGlyph mode="hard" /><EntryModeGlyph mode="block" /><EntryModeGlyph mode="off" /></>)
    expect(container.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(container.querySelector('[data-status-icon="blocked"]')).not.toBeNull()
    expect(container.querySelector('[data-status-icon="lock"]')).not.toBeNull()
    expect(container.querySelectorAll('svg')).toHaveLength(3)
    expect(container.textContent).toBe('')
  })

  it('LockIcon and InfoIcon (#2998) are decorative, sized 16 or 12, and nameable', () => {
    const { container } = render(<><LockIcon /><InfoIcon size={12} /></>)
    const svgs = container.querySelectorAll('svg')
    svgs.forEach((s) => expect(s).toHaveAttribute('aria-hidden', 'true'))
    expect(svgs[0]).toHaveAttribute('data-status-icon', 'lock')
    expect(svgs[0]).toHaveClass('w-4', 'h-4')
    expect(svgs[1]).toHaveAttribute('data-status-icon', 'info')
    expect(svgs[1]).toHaveClass('w-3', 'h-3')
    render(<LockIcon label="Locked" />)
    expect(screen.getByRole('img', { name: 'Locked' })).toBeInTheDocument()
  })
})

// Files that quote a character on purpose (not a status mark drawn in the chrome).
const ALLOWLIST: Record<string, string> = {
  'src/components/Common/StatusIcons.tsx': 'documents the characters it replaces',
}

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = join(dir, name)
    if (statSync(p).isDirectory()) { if (name !== 'test') walk(p, out) } else if (/\.tsx?$/.test(name)) out.push(p)
  }
  return out
}

// U+26A0 (9888), U+26D4 (9940), U+2713 (10003), plus the literal ℹ, ⓘ and 🔒 (#2998), written as the character itself or as a JS escape
// (`\u26A0`, `\u{26D4}`), an HTML entity (`&#x26A0;`, `&#9940;`, `&check;`) or a `fromCharCode`/`fromCodePoint` call.
const BASE_GLYPH_RE =
  /[⛔⚠✓ℹⓘ]|🔒|\\u\{?0*(?:26a0|26d4|2713|2139|24d8|1f512)\}?|&#x0*(?:26a0|26d4|2713|2139|24d8|1f512);?|&#0*(?:9888|9940|10003|8505|9432|128274);?|&check(?:mark)?;|from(?:Char|Code)(?:Code|Point)\(\s*(?:0x0*(?:26a0|26d4|2713|2139|24d8|1f512)|9888|9940|10003|8505|9432|128274)\b/i

// #2999: the edit pencil, drag grip and carets are icons too (`PencilIcon`, `GripIcon`, `ChevronDownIcon`). Scanned in .ts and .tsx; the one
// accepted exception is prose naming a button's label ("Board ▾" inside a tooltip string), listed per file below.
const TS_PROSE_EXCEPTIONS: Record<string, string> = {
  'src/components/Board/onboardingTourSteps.ts': '"Board ▾" is prose inside a tooltip string, not chrome',
}
const TSX_GLYPH_RE = /[✎⠿▾▸▴▶]|\\u\{?0*(?:270e|283f|25be|25b8|25b4|25b6)\}?|&#x0*(?:270e|283f|25be|25b8|25b4|25b6);?|&#0*(?:9998|10303|9662|9656|9652|9654);?/i
const GLYPH_RE = { test: (line: string) => BASE_GLYPH_RE.test(line) || TSX_GLYPH_RE.test(line) }

describe('GripIcon (#2999)', () => {
  it('is a decorative 16px svg', () => {
    const { container } = render(<GripIcon />)
    const svg = container.querySelector('svg')
    expect(svg).toHaveAttribute('aria-hidden', 'true')
    expect(svg).toHaveClass('w-4', 'h-4')
  })
})

describe('the glyph matcher', () => {
  it.each([
    '⛔', '⚠', '✓', 'ℹ', '🔒', '"\\u26A0"', '"\\u{26D4}"', '"\\u2713"', '&#x26A0;', '&#X2713;', '&#9888;', '&#10003;', '&#9940;',
    '&check;', 'String.fromCharCode(0x2713)', 'String.fromCodePoint(0x26D4)', 'String.fromCharCode(9888)',
    '"\\u2139"', '"\\u{1F512}"', '&#x2139;', '&#8505;', '&#x1F512;', '&#128274;', 'String.fromCharCode(0x2139)', 'String.fromCodePoint(0x1F512)', 'String.fromCodePoint(128274)', 'String.fromCharCode(8505)',
    '✎', '⠿', '▾', '▸', '▴', '▶', '"\\u270E"', '&#x283F;', '&#9662;', 'ⓘ', '"\\u24D8"', '&#x24D8;', '&#9432;', 'String.fromCharCode(0x24D8)',
  ])('catches %s', (sample) => {
    expect(GLYPH_RE.test(sample)).toBe(true)
  })

  it('leaves ordinary text and other code points alone', () => {
    for (const ok of ['📅', '🔓', 'Checklist 3/7', '&#x41;', '&amp;', '\\u0041', 'String.fromCharCode(65)', '&#99999;', '\\u2138', '&#8504;', '&#x1F513;', 'String.fromCodePoint(128275)', '&#9431;', '&#x24d7;']) expect(GLYPH_RE.test(ok)).toBe(false)
  })
})

describe('no status-glyph literals in UI chrome (#2932)', () => {
  it('has no ⛔ ⚠ ✓ ℹ ⓘ 🔒 ✎ ⠿ ▾ ▸ ▴ ▶ (#2999) in a non-test .ts/.tsx outside comments and the allowlist', () => {
    const offenders: string[] = []
    for (const file of walk('src')) {
      if (ALLOWLIST[file] || TS_PROSE_EXCEPTIONS[file]) continue
      // Drop block comments (incl. multi-line JSX ones) and whole-line // comments, keeping line numbers.
      const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      src.split('\n').forEach((line, i) => {
        if (line.trim().startsWith('//')) return
        if (GLYPH_RE.test(line)) offenders.push(`${file}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})

// #2997: the bespoke filled warning triangle (and the Peek's local WarningIcon copies) were folded onto StatusIcons.
describe('no bespoke warning triangle outside StatusIcons (#2997)', () => {
  it('draws the warning mark only through WarningIcon, with one definition of it', () => {
    const offenders: string[] = []
    for (const file of walk('src')) {
      if (file === 'src/components/Common/StatusIcons.tsx') continue
      const src = readFileSync(file, 'utf8')
      if (/M8 1\.5\s?(?:l7 12\.5H1|15 14\.5H1)/.test(src)) offenders.push(`${file}: bespoke triangle path`)
      if (/(?:function|const) WarningIcon\b/.test(src)) offenders.push(`${file}: local WarningIcon`)
    }
    expect(offenders).toEqual([])
  })

  it('the shared icons expose data-status-icon', () => {
    const { container } = render(<><WarningIcon size={12} /><BlockedIcon size={12} /><BlockedFilledIcon size={12} /></>)
    expect(container.querySelectorAll('svg[data-status-icon]')).toHaveLength(3)
    expect(container.querySelector('[data-status-icon="blocked-filled"] path')).toHaveAttribute('fill-rule', 'evenodd')
  })
})

// #3021: the card-blocked filled circle (card face, detail banner, filter), the matrix padlock, the webhook info mark and the
// settings "ⓘ" were folded onto StatusIcons; a new hand-drawn copy of the filled-circle path or a local LockIcon fails here.
describe('no bespoke blocked circle or lock outside StatusIcons (#3021)', () => {
  it('draws them only through the shared components', () => {
    const offenders: string[] = []
    for (const file of walk('src')) {
      if (file === 'src/components/Common/StatusIcons.tsx') continue
      const src = readFileSync(file, 'utf8')
      if (src.includes('M10 18a8 8 0 100-16 8 8 0 000 16zM7 9a1 1 0 000 2h6a1 1 0 100-2H7z')) offenders.push(`${file}: bespoke filled blocked circle`)
      if (/(?:function|const) LockIcon\b/.test(src)) offenders.push(`${file}: local LockIcon`)
    }
    expect(offenders).toEqual([])
  })
})
