import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { BOARD_TRACK_FLOOR } from '../components/Board/boardGrid'

// #3328: the compact-touch container query is a literal in three places in CardItem.tsx. They must agree, and the
// narrowest card a column can produce (track floor minus the 12 px well) must stay within the query so it is covered.
const SRC = readFileSync(resolve(__dirname, '../components/Card/CardItem.tsx'), 'utf8')

describe('Compact touch threshold (#3328)', () => {
  it('uses one container-query width in every place', () => {
    const widths = [...SRC.matchAll(/\[@container_card_\(max-width:(\d+)px\)\]/g)].map((m) => m[1])
    expect(widths).toHaveLength(3)
    expect(new Set(widths)).toEqual(new Set(['165']))
  })

  it('covers the narrowest card an ordinary column produces', () => {
    expect(BOARD_TRACK_FLOOR - 12).toBeLessThanOrEqual(165)
  })
})
