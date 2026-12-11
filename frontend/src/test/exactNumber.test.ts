import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  compareExact, formatGroupedExact, fractionDigitsExact, negateExact, parseBoundedExact, parseExact, parseFiniteExact,
  sumExact, toFixedExact, toPlainExact, type Exact,
} from '../utils/exactNumber'
import { formatNumberValue } from '../utils/customFieldValue'
import { formatComputedValue, previewComputedValue } from '../utils/computedValues'
import { laneRollup } from '../utils/laneRollup'
import { formatNumberCompact } from '../utils/customFieldValue'

// #3016 — the same vectors the server test reads (backend/boards/tests/fixtures).
const vectors = JSON.parse(
  readFileSync(resolve(__dirname, '../../../backend/boards/tests/fixtures/decimal_math_vectors.json'), 'utf8'),
) as {
  sum: { values: string[]; expected: string }[]
  round: { value: string; places: number; expected: string }[]
  average: { values: string[]; json: number; display: { unset: string; '0': string } }[]
}

const parse = (v: string): Exact => parseExact(v) as Exact
const parseAll = (values: string[]): Exact[] => values.map((v) => parse(v))

describe('exactNumber golden vectors (#3016)', () => {
  it.each(vectors.sum)('sums $values', ({ values, expected }) => {
    expect(toPlainExact(sumExact(parseAll(values)) as Exact)).toBe(expected)
  })

  it.each(vectors.round)('rounds $value to $places', ({ value, places, expected }) => {
    expect(toFixedExact(parse(value), places)).toBe(expected)
  })

  it.each(vectors.round.filter((c) => !c.value.startsWith('+') && !c.value.includes('e')))(
    'formatNumberValue agrees for $value',
    ({ value, places, expected }) => {
      const grouped = expected.replace(/^(-?)(\d+)/, (_m, s, d) => s + d.replace(/\B(?=(\d{3})+(?!\d))/g, ','))
      expect(formatNumberValue(value, { prefix: '', suffix: '', decimals: places })).toBe(grouped)
    },
  )

})

describe('exactNumber helpers', () => {
  it('rejects what is not a plain decimal', () => {
    for (const bad of ['', 'abc', '0x10', 'Infinity', '1e999', '--1', '1.2.3']) expect(parseExact(bad)).toBeNull()
  })

  it('parses signs, exponents and bare fractions', () => {
    expect(toPlainExact(parse('+5'))).toBe('5')
    expect(toPlainExact(parse('1e3'))).toBe('1000')
    expect(toPlainExact(parse('1.5e-3'))).toBe('0.0015')
    expect(toPlainExact(parse('.5'))).toBe('0.5')
    expect(toPlainExact(parse('5.'))).toBe('5')
    expect(toPlainExact(parse('-0'))).toBe('0')
  })

  it('sums nothing as null', () => {
    expect(sumExact([])).toBeNull()
  })

  it('formatGroupedExact groups, rounds, and leaves text alone', () => {
    expect(formatGroupedExact('1234567.891', 6)).toBe('1,234,567.891')
    expect(formatGroupedExact('-1234.5', 6)).toBe('-1,234.5')
    expect(formatGroupedExact('1.0000005', 6)).toBe('1.000001')
    expect(formatGroupedExact('abc', 6)).toBe('abc')
  })

  it('fractionDigitsExact counts the places left after rounding', () => {
    expect(fractionDigitsExact('1.005', 2)).toBe(2)
    expect(fractionDigitsExact('1.001', 2)).toBe(0)
    expect(fractionDigitsExact('1e-7', 2)).toBe(0)
    expect(fractionDigitsExact('nope', 2)).toBe(0)
  })

  it('formatNumberValue keeps digits beyond 2^53 and shows no negative zero', () => {
    expect(formatNumberValue('9007199254740993', { decimals: 0 })).toBe('9,007,199,254,740,993')
    expect(formatNumberValue('-0.004', { prefix: '$', decimals: 2 })).toBe('$0.00')
    expect(formatNumberValue('1.005', { decimals: 2 })).toBe('1.01')
    expect(formatNumberValue('0x10', { decimals: 2 })).toBe('0x10')
  })
})

describe('averages: one rounding step (#3016)', () => {
  const field = { id: 5, field_type: 'number' } as never
  const cardsFor = (values: string[]) =>
    values.map((value, i) => ({
      id: i + 1, swimlane: 1, column: 1, archived_at: null, labels: [],
      custom_field_values: [{ field_definition: 5, value }],
    })) as never[]
  const def = { aggregate: 'average', field: 5, card_scope: 'all', scope_label: null, scope_column_ids: [] } as never

  it.each(vectors.average)('previews and formats $values like the server value', ({ values, json, display }) => {
    const lane = previewComputedValue(def, 1, cardsFor(values), [], [field])
    for (const [key, decimals] of [['unset', null], ['0', 0]] as const) {
      const fmt = { number_prefix: '', number_suffix: '', number_decimals: decimals }
      expect(formatComputedValue(lane.value, 'average', fmt)).toBe(display[key])
      // The server's JSON value goes through the same single rounding step.
      expect(formatComputedValue(json, 'average', fmt)).toBe(display[key])
    }
  })

  it('does not round twice: 50 over 11 cards at 0 decimals is 4.5, not 4.6', () => {
    const lane = previewComputedValue(def, 1, cardsFor(['50', ...Array(10).fill('0')]), [], [field])
    expect(formatComputedValue(lane.value, 'average', { number_prefix: '', number_suffix: '', number_decimals: 0 })).toBe('4.5')
  })
})

describe('strict parsing and bounds across consumers (#3016)', () => {
  it('parseFiniteExact skips only what is beyond the double range; no server bound', () => {
    expect(parseFiniteExact('1e400')).toBeNull()
    expect(parseFiniteExact('-1e309')).toBeNull()
    expect(parseFiniteExact('1' + '0'.repeat(309))).toBeNull()
    expect(toPlainExact(parseFiniteExact('9.99e308')!)).toBe('999' + '0'.repeat(306))
    expect(toPlainExact(parseFiniteExact('9007199254740993')!)).toBe('9007199254740993')
    expect(toPlainExact(parseFiniteExact('2e15')!)).toBe('2000000000000000')
    expect(parseFiniteExact('1e-400')).toEqual({ units: 1n, scale: 400 })
    expect(parseFiniteExact('0x10')).toBeNull()
    expect(parseFiniteExact('0')).toEqual({ units: 0n, scale: 0 })
  })

  it('parseBoundedExact keeps the server bounds (computed-value preview only)', () => {
    expect(parseBoundedExact('1e15')).toBeNull()
    expect(parseBoundedExact('1e-31')).toBeNull()
    expect(toPlainExact(parseBoundedExact('999999999999999')!)).toBe('999999999999999')
    expect(parseBoundedExact('0')).toEqual({ units: 0n, scale: 0 })
  })

  it('compareExact orders exactly across scales and past 2^53; negateExact flips the sign', () => {
    expect(compareExact(parse('9007199254740993'), parse('9007199254740992'))).toBe(1)
    expect(compareExact(parse('1.50'), parse('1.5'))).toBe(0)
    expect(compareExact(parse('-2'), parse('0.1'))).toBe(-1)
    expect(toPlainExact(negateExact(parse('2.5')))).toBe('-2.5')
  })

  it('the roll-up sums values past 10^15 and 2^53 and skips only 1e400 (no server bound)', () => {
    const f = { id: 7, field_type: 'number', name: 'A', number_prefix: '', number_suffix: '', number_decimals: null } as never
    const card = (value: string) => ({ id: 1, swimlane: 1, column: 1, archived_at: null, custom_field_values: [{ field_definition: 7, value }] }) as never
    const r = laneRollup(1, f, [], [card('1e400'), card('1e15'), card('1e-31'), card('5')])!
    // 1e-31 still counts, as main counted it (as 0); the total shows at most 10 places as before.
    expect(r).toMatchObject({ text: '1000000000000005', count: 3 })
  })

  it('compact form parses strictly: 0x1000 is not abbreviated', () => {
    expect(formatNumberCompact('0x1000', { prefix: '$', decimals: 0 })).toBe('0x1000')
    expect(formatNumberCompact('4096', { prefix: '$', decimals: 0 })).toBe('$4.1k')
  })
})
