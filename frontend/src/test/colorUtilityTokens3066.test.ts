/// <reference types="node" />
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import tw from '../../tailwind.config.js?raw'
import { describe, expect, it } from 'vitest'

// #3066: `text-link` was used about 20 times but Tailwind has no `link` color, so it generated no
// CSS and links rendered in the body color. A utility whose color name is neither a key in
// tailwind.config.js `theme.extend.colors` nor a stock Tailwind name emits nothing, silently.
const themeKeys = new Set([...tw.matchAll(/^\s*"?([a-z][a-z0-9-]*)"?\s*:\s*"rgb\(/gm)].map((m) => m[1]))

// `color`, `height` and `input` only occur in comments and prose ('border-color', 'text-height'), never as classes.
// Names that are real Tailwind utilities in the text-/bg-/border- families but not theme colors.
const STOCK =
  /^(only|xs|sm|base|lg|[2-9]?xl|left|right|center|justify|start|end|wrap|nowrap|balance|pretty|ellipsis|clip|transparent|current|inherit|white|black|none|auto|fixed|local|scroll|cover|contain|repeat|no-repeat|repeat-x|repeat-y|repeat-round|repeat-space|clip-padding|clip-border|clip-content|bottom|top|left-top|left-bottom|right-top|right-bottom|gradient-to-[a-z]+|linear|clip-text|blend-[a-z-]+|origin-[a-z-]+|opacity-\d+|color|height|input|solid|dashed|dotted|double|hidden|collapse|separate|spacing|t|r|b|l|x|y|s|e|tl|tr|bl|br|\d+|(slate|gray|zinc|neutral|stone|red|orange|amber|yellow|lime|green|emerald|teal|cyan|sky|blue|indigo|violet|purple|fuchsia|pink|rose)-\d+)$/

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f)
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(f) ? [p] : []
  })
}

function unknownColorUtilities(source: string): string[] {
  const out: string[] = []
  // Skip a `[arbitrary]` value and any `/alpha` suffix; the name is what must exist.
  for (const m of source.matchAll(/(?<![\w/-])(?:[a-z-]+:)*(text|bg|border)-([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?![\w[-])/g)) {
    const name = m[2]
    if (themeKeys.has(name) || STOCK.test(name)) continue
    // `border-line`, `text-fg-muted` etc. are keys; `border-t-2` style compounds start with a stock name.
    const head = name.split('-')[0]
    if (/^(t|r|b|l|x|y|s|e|opacity|spacing)$/.test(head)) continue
    out.push(`${m[1]}-${name}`)
  }
  return out
}

describe('color utilities have a token behind them (#3066)', () => {
  it('reads theme keys from the tailwind config', () => {
    expect(themeKeys.has('info')).toBe(true)
    expect(themeKeys.has('fg-secondary')).toBe(true)
    expect(themeKeys.has('link')).toBe(false)
  })

  it('flags an unknown color name and passes known ones', () => {
    expect(unknownColorUtilities('<a className="text-link hover:text-link">')).toEqual(['text-link', 'text-link'])
    expect(unknownColorUtilities('<a className="text-info bg-surface/50 border-line text-sm border-t-2 bg-[#fff] text-red-500">')).toEqual([])
  })

  it('finds no unknown text-/bg-/border- color utility in src', () => {
    const bad = files('src').filter((f) => !f.startsWith('src/test')).flatMap((f) =>
      [...new Set(unknownColorUtilities(readFileSync(f, 'utf8')))].map((u) => `${f}: ${u}`),
    )
    expect(bad).toEqual([])
  })
})
