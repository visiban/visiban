import { afterEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { isWaiting, waitEnded, waitingDaysLeft, waitingRange, waitingToday } from '../utils/cardWaiting'
import { setInstanceTimezone } from '../utils/instanceTimezone'

// #1842: the backend runs the same fixture through is_waiting and waiting_q
// (backend/boards/tests/test_waiting_until_1842.py), so the face and the server cannot disagree.
interface WaitingCase { name: string; now: string; tz: string; blocked: boolean; blocked_until: string | null; waiting: boolean }

const { cases } = JSON.parse(
  readFileSync(resolve(__dirname, '../../../backend/boards/tests/fixtures/waiting_rule_cases.json'), 'utf8'),
) as { cases: WaitingCase[] }

afterEach(() => setInstanceTimezone('UTC'))

describe('the shared waiting rule (#1842)', () => {
  it.each(cases.map((c) => [c.name, c] as const))('%s', (_name, c) => {
    setInstanceTimezone(c.tz)
    const card = { blocked_at: c.blocked ? '2026-01-01T00:00:00Z' : null, blocked_until: c.blocked_until }
    const today = waitingToday(Date.parse(c.now))
    expect(isWaiting(card, today)).toBe(c.waiting)
    // A dated block is either waiting or past its date, never both.
    expect(waitEnded(card, today)).toBe(c.blocked && !!c.blocked_until && !c.waiting)
  })

  it('covers a zone other than UTC', () => {
    expect(cases.some((c) => c.tz !== 'UTC')).toBe(true)
  })

  it('a payload without the fields is not waiting', () => {
    expect(isWaiting({}, '2026-03-09')).toBe(false)
    expect(isWaiting({ blocked_until: '2026-03-10' }, '2026-03-09')).toBe(false)
  })

  it('offers tomorrow to 90 days ahead, across a month and a daylight-saving change', () => {
    expect(waitingRange('2026-02-28')).toEqual({ min: '2026-03-01', max: '2026-05-29' })
    expect(waitingDaysLeft('2026-03-10', '2026-03-07')).toBe('3 days left')
    expect(waitingDaysLeft('2026-03-10', '2026-03-09')).toBe('1 day left')
  })
})
