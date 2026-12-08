/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import { BlockedIcon, CheckIcon, EntryModeGlyph, LimitMark, WarningIcon } from '../components/Common/StatusIcons'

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

  it('EntryModeGlyph draws SVG for warn and hard and passes the block padlock through', () => {
    const { container } = render(<><EntryModeGlyph mode="warn" /><EntryModeGlyph mode="hard" /><EntryModeGlyph mode="block" glyph="🔒" /></>)
    expect(container.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(container.querySelector('[data-status-icon="blocked"]')).not.toBeNull()
    expect(container.textContent).toBe('🔒')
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

describe('no status-glyph literals in UI chrome (#2932)', () => {
  it('has no ⛔ ⚠ ✓ in a non-test .tsx outside comments and the allowlist', () => {
    const offenders: string[] = []
    for (const file of walk('src')) {
      if (ALLOWLIST[file]) continue
      // Drop block comments (incl. multi-line JSX ones) and whole-line // comments, keeping line numbers.
      const src = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
      src.split('\n').forEach((line, i) => {
        if (line.trim().startsWith('//')) return
        if (/[⛔⚠✓]|\\u(26a0|26d4|2713)/i.test(line)) offenders.push(`${file}:${i + 1}`)
      })
    }
    expect(offenders).toEqual([])
  })
})
