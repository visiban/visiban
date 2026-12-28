/// <reference types="node" />
import { readdirSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

// #3567: `rgb(var(--border))` names no token, so the whole `color-mix` was invalid and the border
// fell back to the text color. Every token a source file wraps in `rgb(var(…))` must exist.
const declared = new Set(readFileSync('src/index.css', 'utf8').match(/--[a-z0-9-]+(?=\s*:)/g))
const sources = (readdirSync('src', { recursive: true }) as string[]).filter(
  (f) => /\.(tsx?|css)$/.test(f) && !f.startsWith('test'),
)

describe('rgb(var(--token)) references (#3567)', () => {
  it('reads the source tree', () => {
    expect(sources).toContain('components/Board/SwimlaneRow.tsx')
  })

  it('all name a token declared in index.css', () => {
    const unknown = sources.flatMap((f) =>
      [...readFileSync(`src/${f}`, 'utf8').matchAll(/rgb\(var\((--[a-z0-9-]+)\)/g)]
        .filter((m) => !declared.has(m[1]))
        .map((m) => `${f}: ${m[1]}`),
    )
    expect(unknown).toEqual([])
  })
})
