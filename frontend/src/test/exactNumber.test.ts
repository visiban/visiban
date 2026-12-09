import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import {
  divideExact, formatGroupedExact, fractionDigitsExact, parseExact, sumExact, toFixedExact, toPlainExact, type Exact,
} from '../utils/exactNumber'
import { formatNumberValue } from '../utils/customFieldValue'

// #3016 — the same vectors the server test reads (backend/boards/tests/fixtures).
const vectors = JSON.parse(
  readFileSync(resolve(__dirname, '../../../backend/boards/tests/fixtures/decimal_math_vectors.json'), 'utf8'),
) as {
  sum: { values: string[]; expected: string }[]
  round: { value: string; places: number; expected: string }[]
  average: { values: string[]; expected: string }[]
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

  it.each(vectors.average)('averages $values', ({ values, expected }) => {
    const sum = sumExact(parseAll(values)) as Exact
    const avg = divideExact(sum, values.length, Math.min(sum.scale + 2, 10))
    expect(toPlainExact(avg)).toBe(expected)
  })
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
