import { afterEach, describe, expect, it, vi } from 'vitest'
import { classifyCardUrgency } from '../utils/cardUrgency'
import { buildAttention, leadLineText, staleCallout } from '../utils/cardAttention'
import { buildCardStatusLine } from '../utils/cardStatusLine'
import { formatDueDate } from '../utils/date'
import { setInstanceTimezone } from '../utils/instanceTimezone'

/**
 * #2393: CardItem dropped the overdue / due-soon / stale branches of its urgency
 * badge and the due pill's urgency glyph and tone. That is only safe while the
 * classifiers that decide them cannot disagree. These properties pin it over a
 * grid of due dates, clock instants around midnight and time zones at both ends
 * of the UTC offset range.
 */

const ZONES = ['Pacific/Kiritimati', 'Asia/Tokyo', 'UTC', 'America/New_York', 'Pacific/Pago_Pago']
// Instants just before and after midnight UTC, and mid-day.
const NOWS = ['2026-03-10T00:00:01Z', '2026-03-10T11:59:59Z', '2026-03-10T23:59:59Z', '2026-03-11T13:00:00Z']
const DAY = 86_400_000

function dueDates(now: number): string[] {
  const out: string[] = []
  for (let d = -4; d <= 6; d++) out.push(new Date(now + d * DAY).toISOString().slice(0, 10))
  return out
}

afterEach(() => {
  setInstanceTimezone('UTC')
  vi.useRealTimers()
})

describe('the status line and the badge agree (#2393)', () => {
  it('a badge kind is always the status-line kind (the recent kind is gone, #2906)', () => {
    let checked = 0
    for (const tz of ZONES) {
      setInstanceTimezone(tz)
      for (const iso of NOWS) {
        const now = Date.parse(iso)
        for (const due_date of [null, ...dueDates(now)]) {
          for (const is_stale of [false, true]) {
            for (const closed of [false, true]) {
              for (const last_moved_at of [null, new Date(now - 3_600_000).toISOString()]) {
                const badge = classifyCardUrgency({ due_date, closed, is_stale, last_moved_at }, now)
                const status = classifyCardUrgency({ due_date, closed, is_stale, last_moved_at: null }, now)
                expect(status?.kind ?? null).toBe(badge?.kind ?? null)
                if (badge) checked++
              }
            }
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(100)
  })
})

describe('the combined lead line agrees with the classifier (#2911)', () => {
  // The face's lead and its `· Stale Nd` callout are built from the same classification as the badge, so a card is
  // never "Due soon · Stale" on the face while the classifier calls it overdue, and the callout never shows on a card
  // the server does not call stale, below 2x, or when stale itself leads.
  const STAGES = [['stale', 10], ['stale2x', 16], ['stale3x', 43]] as const
  it('lead kind matches classifyCardUrgency, and the callout is appended exactly for overdue or due-soon at 2x+', () => {
    let combined = 0
    for (const tz of ZONES) {
      setInstanceTimezone(tz)
      for (const iso of NOWS) {
        const now = Date.parse(iso)
        for (const due_date of [null, ...dueDates(now)]) {
          for (const is_stale of [false, true]) {
            for (const [stage, idleDays] of STAGES) {
              const u = classifyCardUrgency({ due_date, closed: false, is_stale, last_moved_at: null }, now)
              const status = u && (u.kind === 'overdue' || u.kind === 'due-soon' || u.kind === 'stale')
                ? buildCardStatusLine({ kind: u.kind, dueDate: due_date, dueLabel: due_date ? `Due ${due_date}` : null, idleDays })
                : null
              const { lead } = buildAttention({
                blocked: false, blockedAt: null, blockedReason: null, status, planned: null,
                entryUnmet: 0, entryText: '', entryShortText: '', now,
              })
              expect(lead?.kind ?? null).toBe(u?.kind ?? null)
              const c = staleCallout(lead, { stage, idleDays }, is_stale)
              const expected = is_stale && stage !== 'stale' && (u?.kind === 'overdue' || u?.kind === 'due-soon')
              expect(c !== null).toBe(expected)
              if (lead && c) {
                expect(leadLineText(lead, c)).toBe(`${lead.text} · Stale ${idleDays}d`)
                expect(c.shortText).toBe(`${idleDays}d`)
                expect(c.srPrefix).toBe('Stale ')
                combined++
              } else if (lead) {
                expect(leadLineText(lead, c)).toBe(lead.text)
              }
            }
          }
        }
      }
    }
    expect(combined).toBeGreaterThan(100)
  })

  it('a blocked lead takes the callout too; planned, needed-now and entry leads never do', () => {
    const base = { blockedAt: null, blockedReason: null, status: null, entryUnmet: 0, entryText: '', entryShortText: '' }
    const blocked = buildAttention({ ...base, blocked: true, planned: null }).lead
    expect(staleCallout(blocked, { stage: 'stale3x', idleDays: 40 }, true)?.text).toBe('Stale 40d')
    const needed = buildAttention({ ...base, blocked: false, planned: { kind: 'needed-now', tone: 'warning', text: 'Needed now', shortText: 'Needed now' } }).lead
    expect(staleCallout(needed, { stage: 'stale3x', idleDays: 40 }, true)).toBeNull()
    const entry = buildAttention({ ...base, blocked: false, planned: null, entryUnmet: 1, entryText: '1 entry requirement', entryShortText: '1 req' }).lead
    expect(staleCallout(entry, { stage: 'stale3x', idleDays: 40 }, true)).toBeNull()
    expect(staleCallout(null, { stage: 'stale3x', idleDays: 40 }, true)).toBeNull()
  })
})

describe('the due pill needs no urgency tone (#2393)', () => {
  it('a date formatDueDate calls past is overdue or due soon under the instance-zone rule', () => {
    let checked = 0
    for (const instanceTz of ZONES) {
      setInstanceTimezone(instanceTz)
      for (const userTz of ZONES) {
        for (const iso of NOWS) {
          const now = Date.parse(iso)
          vi.useFakeTimers({ now })
          for (const due_date of dueDates(now)) {
            if (!formatDueDate(due_date, userTz).overdue) continue
            const kind = classifyCardUrgency({ due_date, is_stale: false, last_moved_at: null }, now)?.kind
            expect(['overdue', 'due-soon']).toContain(kind)
            checked++
          }
          vi.useRealTimers()
        }
      }
    }
    expect(checked).toBeGreaterThan(100)
  })
})
