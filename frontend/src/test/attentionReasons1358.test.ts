import { describe, expect, it } from 'vitest'
import type { FlowAttentionItem } from '../types'
import { attentionCountText, attentionReasons, moreReasonsText, waitingExcludedText } from '../utils/attentionReasons'

const NOW = Date.parse('2026-12-27T12:00:00Z')
const item = (over: Partial<FlowAttentionItem>): FlowAttentionItem => ({
  card_uid: 'a', column_uid: 'c', swimlane_id: 1, age_days: null, unmoved_days: null, column_age_days: null, stale_threshold_days: null, reasons: ['blocked'], block_reason: null, ...over,
})
const blockedCard = (reason: string | null) => ({ blocked_at: '2026-12-24T10:00:00Z', blocked_reason: reason }) as never
const reasons = (over: Partial<FlowAttentionItem>, ctx = {}) => attentionReasons(item(over), { p85: 8.4, periodDays: 90, columnName: 'Review', now: NOW, ...ctx })

describe('attention reasons (#1358)', () => {
  it.each([
    ['a manual block, timed from the live card', {}, { card: blockedCard('waiting on legal') }, 'Blocked 3d: waiting on legal'],
    ['a block with null text', {}, { card: blockedCard(null) }, 'Blocked 3d'],
    ['a block with blank text', {}, { card: blockedCard('  ') }, 'Blocked 3d'],
    ['a relation-only block', {}, { card: { blocked_at: null, blocked_reason: null } }, 'Blocked'],
    ['a block whose card has left the board', { block_reason: 'waiting on legal' }, {}, 'Blocked: waiting on legal'],
  ])('words %s', (_name, over, ctx, text) => {
    expect(reasons(over, ctx)).toEqual([{ text, tone: 'danger' }])
  })

  it('leaves out the manual block of a waiting card, listed for another card\'s block (#1842)', () => {
    const waiting = { blocked_at: '2026-12-24T10:00:00Z', blocked_reason: 'waiting on legal', blocked_until: '2027-02-01' }
    expect(reasons({}, { card: waiting })).toEqual([{ text: 'Blocked', tone: 'danger' }])
    // Once the date has come the manual block counts again.
    expect(reasons({}, { card: { ...waiting, blocked_until: '2026-12-27' } })[0].text).toBe('Blocked 3d: waiting on legal')
  })

  it('never uses the API blocked_days as the length of this block: it adds up every block', () => {
    expect(reasons({ blocked_days: 41, age_days: 62 }, { card: blockedCard(null) })[0].text).toBe('Blocked 3d')
  })

  it('words a long-running card, with the figure behind it as detail', () => {
    expect(reasons({ reasons: ['past_p85'], age_days: 21 })).toEqual([{
      text: 'In progress 21 days, longer than most finished cards', tone: 'danger',
      detail: '85% of cards finished in the last 90 days took 8.4 days or less.',
    }])
    // 8.6 days against 8.4: whole days would read "8 days", below the figure beside it.
    expect(reasons({ reasons: ['past_p85'], age_days: 8.6 })[0].text).toBe('In progress 8.6 days, longer than most finished cards')
  })

  it('leaves the 85% sentence out when there is no p85', () => {
    expect(reasons({ reasons: ['past_p85'], age_days: 21 }, { p85: null })[0].detail).toBeUndefined()
  })

  it('words a stalled card against its own column, and without one', () => {
    expect(reasons({ reasons: ['stalled'], column_age_days: 14.2, stale_threshold_days: 14 })).toEqual([{ text: '14.2 days in Review, stale after 14 days', tone: 'warning' }])
    expect(reasons({ reasons: ['stalled'], column_age_days: 9, stale_threshold_days: 7 }, { columnName: undefined })[0].text).toBe('9 days in its column, stale after 7 days')
    expect(reasons({ reasons: ['stalled'], unmoved_days: 1 })[0].text).toBe('No movement for 1 day')
    expect(reasons({ reasons: ['stalled'] })[0].text).toBe('No movement')
  })

  it("keeps the server's order when there are several, and counts the rest", () => {
    const all = reasons({ reasons: ['blocked', 'past_p85', 'stalled'], age_days: 30, column_age_days: 9, stale_threshold_days: 7 })
    expect(all.map((r) => r.text.split(' ')[0])).toEqual(['Blocked', 'In', '9'])
    expect([1, 2, 3].map((n) => moreReasonsText(n))).toEqual([null, '+1 more reason', '+2 more reasons'])
  })

  it('counts cards and waiting cards in the singular and plural', () => {
    expect([0, 1, 7].map((n) => attentionCountText(n))).toEqual(['Nothing needs attention.', '1 card needs attention', '7 cards need attention'])
    expect(waitingExcludedText(1)).toBe('1 waiting card not shown. Waiting cards return to this list on their date.')
    expect(waitingExcludedText(3)).toMatch(/^3 waiting cards not shown\./)
  })
})
