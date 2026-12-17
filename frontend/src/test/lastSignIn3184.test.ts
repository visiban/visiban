import { describe, it, expect } from 'vitest'
import { formatLastSignIn } from '../utils/lastSignIn'

// "Last sign-in" wording on the admin Users list (#3184).
const NOW = new Date('2026-12-16T12:00:00Z').getTime()
const ago = (ms: number) => new Date(NOW - ms).toISOString()
const MIN = 60_000
const HOUR = 60 * MIN
const DAY = 24 * HOUR

describe('formatLastSignIn', () => {
  it('null is "never" with no absolute time', () => {
    expect(formatLastSignIn(null, NOW)).toEqual({ relative: 'never', absolute: null })
  })

  it('an unparseable value reads as never rather than "Invalid Date"', () => {
    expect(formatLastSignIn('not a date', NOW)).toEqual({ relative: 'never', absolute: null })
  })

  it.each([
    [30 * 1000, 'just now'],
    [5 * MIN, '5 minutes ago'],
    [1 * MIN, '1 minute ago'],
    [3 * HOUR, '3 hours ago'],
    [1 * DAY, 'yesterday'],
    [3 * DAY, '3 days ago'],
    [30 * DAY, '30 days ago'],
  ])('%d ms ago reads "%s"', (ms, text) => {
    expect(formatLastSignIn(ago(ms), NOW).relative).toBe(text)
  })

  it('a clock ahead of ours reads as just now, never as the future', () => {
    expect(formatLastSignIn(new Date(NOW + 2 * MIN).toISOString(), NOW).relative).toBe('just now')
  })

  it('past 30 days it names the date, with the year only when it differs', () => {
    expect(formatLastSignIn('2026-03-04T10:00:00Z', NOW).relative).toBe('on Mar 4')
    expect(formatLastSignIn('2025-03-04T10:00:00Z', NOW).relative).toBe('on Mar 4, 2025')
  })

  it('carries an absolute local time for the tooltip and screen readers', () => {
    expect(formatLastSignIn(ago(3 * DAY), NOW).absolute).toMatch(/2026/)
  })
})
