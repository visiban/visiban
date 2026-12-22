import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import CardPeekPopover from '../components/Card/CardPeekPopover'
import CardStaleStatus from '../components/Card/CardStaleStatus'
import StaleWhyDialog from '../components/Card/StaleWhyDialog'
import CardChildrenRollup from '../components/Card/CardChildrenRollup'
import { progressSummary } from '../components/Card/cardSectionSummary'
import { movementLine, rollupSentence } from '../components/Card/childrenRollup'
import { agingTint } from '../utils/agingTint'
import { blockedIndicatorLabel } from '../utils/blockedState'
import { buildAttention, leadLineText, secondaryLabel, staleCallout, type AttentionInput } from '../utils/cardAttention'
import { buildCardStatusLine } from '../utils/cardStatusLine'
import { cardActionEntries } from '../utils/cardActions'
import { activityLabel } from '../utils/cardTimelineLabels'
import { childCardName, laneBandName, laneBlockedLabel, laneIdleLabel } from '../utils/childrenMode'
import { countStaleNow } from '../utils/stalenessSettings'
import type { Card, CardChildrenRollupVisible, ChildrenViewChild, ChildrenViewLane, Column } from '../types'

// #1842: a card waiting until a date is still blocked, but no surface calls it stale or idle.
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

const NOW = Date.parse('2026-10-22T12:00:00Z')
const DAY = 86_400_000
const ago = (d: number) => new Date(NOW - d * DAY).toISOString()
const USER = { id: 1, username: 'u', display_name: 'U', avatar_url: '' }
const column = { id: 10, name: 'Review', is_done: false, effective_staleness_threshold_days: 7, staleness_source: 'column' } as Column

/** Idle 41 days against a 7 day limit, blocked 5 days, waiting until Nov 3; is_stale is an older copy's answer. */
const card = (o: Partial<Card> = {}): Card => ({
  id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Vendor contract', description: '', priority: 'low',
  assignee: null, labels: [], due_date: null, weight: 1, position: 0, created_by: USER, created_at: ago(90),
  updated_at: ago(41), last_moved_at: ago(41), column_entered_at: ago(41), attachment_count: 0, checklist_total: 0, checklist_done: 0,
  is_stale: true, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: true, blocked_at: ago(5),
  blocked_reason: 'Legal review', blocked_until: '2026-11-03', archived_at: null, version: 1, ...o,
})
const PAST = { blocked_until: '2026-10-22' }

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW) })
afterEach(() => vi.useRealTimers())

const input = (o: Partial<AttentionInput> = {}): AttentionInput => ({
  blocked: true, blockedAt: ago(5), blockedReason: 'Legal review', waitingUntil: '2026-11-03', idleDays: 41,
  status: null, planned: null, entryUnmet: 0, entryText: '', entryShortText: '', now: NOW, ...o,
})

describe('the attention ladder', () => {
  it('leads with a neutral Waiting in place of Blocked', () => {
    const { lead, secondary } = buildAttention(input())
    expect(lead).toMatchObject({ kind: 'waiting', glyph: 'blocked', tone: 'secondary', text: 'Waiting until Nov 3 · 41d idle', shortText: 'Waiting · Nov 3', srPrefix: 'Waiting until' })
    expect(secondary).toEqual([])
  })

  it('leaves out 0 idle days and names a year that is not the current one', () => {
    expect(buildAttention(input({ idleDays: 0 })).lead?.text).toBe('Waiting until Nov 3')
    expect(buildAttention(input({ idleDays: 0, waitingUntil: '2027-01-05' })).lead?.text).toBe('Waiting until Jan 5, 2027')
  })

  it('never hides overdue', () => {
    const status = buildCardStatusLine({ kind: 'overdue', dueDate: '2026-10-01', dueLabel: null, idleDays: 0 })
    expect(buildAttention(input({ status })).secondary.map((s) => s.kind)).toEqual(['overdue'])
  })

  it('keeps Blocked in the lead when a relation blocks the card too', () => {
    const { lead, secondary } = buildAttention(input({ relationBlocked: true }))
    expect(lead).toMatchObject({ kind: 'blocked', tone: 'danger', text: 'Blocked' })
    expect(secondary.map((s) => secondaryLabel(s))).toEqual(['Also waiting'])
  })

  it('takes no stale callout', () => {
    const { lead } = buildAttention(input())
    expect(staleCallout(lead, { stage: 'stale3x', idleDays: 41 }, true)).toBeNull()
    expect(leadLineText(lead!, null)).toBe('Waiting until Nov 3 · 41d idle')
  })
})

describe('the card face', () => {
  const draw = (o: Partial<Card> = {}, props: Record<string, unknown> = {}) =>
    render(<CardItem card={card(o)} density="comfortable" staleness_threshold_days={7} stale_warning_pct={50} staleColumn={column} {...props} />)

  it('says Waiting until in neutral text, with the reason in its name, and no stale cue', () => {
    draw()
    const lead = screen.getByTestId('card-blocked-indicator')
    expect(lead).toHaveTextContent('Waiting until Nov 3 · 41d idle')
    expect(lead).toHaveAccessibleName('Waiting until Nov 3: Legal review')
    expect(lead).toHaveAttribute('title', 'Waiting until Nov 3: Legal review')
    expect(lead).toHaveClass('text-fg-secondary')
    expect(lead).not.toHaveClass('text-danger')
    expect(screen.queryByTestId('card-stale-callout')).toBeNull()
    expect(screen.queryByTestId('card-secondary-stale')).toBeNull()
    expect(document.querySelector('[class*="bg-stale"], [class*="bg-danger/15"]')).toBeNull()
  })

  it('uses the short words at Dense and in the Compact layout', () => {
    const { unmount } = draw({}, { density: 'dense' })
    expect(screen.getByTestId('card-blocked-indicator')).toHaveTextContent('Waiting · Nov 3')
    unmount()
    draw({}, { compact: true })
    expect(screen.getByTestId('card-compact-signal-word')).toHaveTextContent('Waiting · Nov 3')
    expect(screen.getByTestId('card-compact-signal-word')).toHaveClass('text-fg-secondary')
  })

  it('is a plain Blocked card again on the date, stale callout included', () => {
    draw(PAST)
    expect(screen.getByTestId('card-blocked-indicator')).toHaveTextContent('Blocked · Legal review')
    expect(screen.getByTestId('card-blocked-indicator')).toHaveClass('text-danger')
    expect(screen.getByTestId('card-stale-callout')).toHaveTextContent('Stale 41d')
  })

  it('re-renders when only the date changes', () => {
    const { rerender } = draw()
    rerender(<CardItem card={card({ blocked_until: '2026-11-10' })} density="comfortable" staleness_threshold_days={7} stale_warning_pct={50} staleColumn={column} />)
    expect(screen.getByTestId('card-blocked-indicator')).toHaveTextContent('Waiting until Nov 10')
  })

  it('names both sources when a relation blocks it too', () => {
    expect(blockedIndicatorLabel(card({ blocker_count: 2 }), NOW)).toBe('Blocked by 2 cards. Also waiting until Nov 3: Legal review')
    expect(blockedIndicatorLabel(card({ blocked_reason: '' }), NOW)).toBe('Waiting until Nov 3')
  })

  it('the hover summary has a Waiting on row only while waiting', () => {
    const rect = new DOMRect(0, 0, 200, 80)
    const { rerender } = render(<CardPeekPopover card={card()} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} waitingOn="Legal review" />)
    expect(screen.getByTestId('card-peek-waiting-on')).toHaveTextContent('Waiting on Legal review')
    rerender(<CardPeekPopover card={card()} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} />)
    expect(screen.queryByTestId('card-peek-waiting-on')).toBeNull()
  })
})

describe('staleness helpers', () => {
  it('a paused tint has no stage or ratio but keeps the idle days', () => {
    expect(agingTint(ago(41), 7, 50, NOW, true)).toMatchObject({ stage: 'none', ratio: 0, idleDays: 41, overlayClass: null })
    expect(agingTint(ago(41), 7, 50, NOW).stage).toBe('stale3x')
  })

  it('leaves waiting cards out of the settings count, the menu entry and the section summary', () => {
    expect(countStaleNow([card(), card({ id: 2, ...PAST })], 10, 7, NOW)).toBe(1)
    const ctx = { role: 'member' as const, currentUserId: 1, isModerator: false, demoMode: false, maintenanceBlocked: false, columns: [column], stalenessDays: 7 }
    const offered = (c: Card) => cardActionEntries([c], ctx).some((e) => e.id === 'why-stale')
    expect(offered(card())).toBe(false)
    expect(offered(card(PAST))).toBe(true)
    expect(progressSummary(card(), [column], NOW)).toBe('41 days in Review')
    expect(progressSummary(card(PAST), [column], NOW)).toBe('Stale · 41 days in Review')
  })

  const PAUSED = 'Stale alerts are paused until Nov 3 because this card is waiting. It has been idle 41 days in Review.'
  it.each([true, false])('the Status row and the dialog say alerts are paused (admin: %s)', (admin) => {
    render(<CardStaleStatus card={card()} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns={admin} />)
    expect(screen.getByTestId('card-stale-status')).toHaveTextContent(PAUSED)
    render(<StaleWhyDialog card={card()} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns={admin} onClose={() => {}} onChange={() => {}} />)
    expect(screen.getByTestId('stale-why-dialog')).toHaveTextContent(PAUSED)
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull()
    expect(screen.queryByRole('button', { name: 'Why is this stale?' })).toBeNull()
  })

  it('the dialog offers admins Change again once the date has come', () => {
    render(<StaleWhyDialog card={card(PAST)} column={column} boardStalenessDays={7} userDateFormat="MM/DD/YYYY" canConfigureColumns onClose={() => {}} onChange={() => {}} />)
    expect(screen.getByRole('button', { name: 'Change' })).toBeInTheDocument()
  })
})

const timelineLabel = (from_value: string, to_value: string, item_text: string) =>
  activityLabel('block_until_changed', { event_type: 'block_until_changed', from_value, to_value, item_text })

describe('timeline labels', () => {
  it.each([
    ['', '2026-11-03', 'Waiting until: (none) → 11/03/2026: Vendor said so'],
    ['2026-11-03', '2026-11-10', 'Waiting until: 11/03/2026 → 11/10/2026: Vendor said so'],
    ['2026-11-03', '', 'Waiting until: 11/03/2026 → (none): Vendor said so'],
  ])('%s to %s', (from, to, text) => {
    expect(timelineLabel(from, to, 'Vendor said so')).toBe(text)
  })
  it('has no trailing colon without a reason', () => {
    expect(timelineLabel('2026-11-03', '', '')).toBe('Waiting until: 11/03/2026 → (none)')
  })
})

describe('child rollups', () => {
  const r = (o: Partial<CardChildrenRollupVisible> = {}): CardChildrenRollupVisible => ({ visible: true, total: 6, done: 1, doing: 1, todo: 1, blocked: 3, waiting: 1, last_moved_at: ago(9), ...o })
  const lane = (o: Partial<ChildrenViewLane> = {}): ChildrenViewLane => ({
    id: 3, name: 'Acme', position: 0, parents: 1, child_boards: 1, total: 6, in_progress: 5, done: 1, doing: 1, todo: 1, blocked: 3,
    waiting: 1, hidden: 0, folded: 0, planned_only: 0, planned: 0, last_moved_at: ago(9), ...o,
  })

  it('says how many of the blocked children wait, only when some do', () => {
    expect(rollupSentence(r(), null)).toBe('Children: 1 of 6 done, 1 doing, 3 blocked (1 waiting), 1 to do')
    expect(rollupSentence(r({ waiting: 0 }), null)).toBe('Children: 1 of 6 done, 1 doing, 3 blocked, 1 to do')
    expect(rollupSentence(r({ waiting: undefined }), null)).not.toContain('waiting')
    render(<CardChildrenRollup rollup={r()} density="comfortable" stalenessDays={7} now={NOW} />)
    expect(screen.getByTestId('rollup-blocked')).toHaveTextContent('3 blocked (1 waiting)')
  })

  it('is idle for other open work, and never when all that is left waits', () => {
    expect(movementLine(r(), 7, NOW)).toMatchObject({ text: 'Work idle 9d', idle: true })
    expect(movementLine(r({ total: 2, done: 1, doing: 0, todo: 0, blocked: 1 }), 7, NOW)).toMatchObject({ text: 'Open work is waiting', idle: false })
  })

  it('Children mode follows the same rule on lanes and child cards', () => {
    expect(laneBlockedLabel(lane())).toBe('3 blocked (1 waiting)')
    expect(laneBlockedLabel(lane({ blocked: 5 }))).toBe('All blocked (1 waiting)')
    expect(laneBandName(lane())).toContain('3 blocked (1 waiting), 1 to do')
    expect(laneIdleLabel(lane(), 7, NOW)).toBe('Work idle 9d')
    expect(laneIdleLabel(lane({ total: 2, done: 1, doing: 0, todo: 0, blocked: 1 }), 7, NOW)).toBeNull()
    const child = { id: 5, title: 'Data export', assignee: null, blocked: true, blocked_at: ago(4), blocked_reason: 'IdP access', blocked_until: '2026-11-03', planned: false } as ChildrenViewChild
    expect(childCardName(child, 'Doing', NOW)).toBe('Data export, Doing, 4d, blocked: IdP access, waiting until Nov 3')
    expect(childCardName({ ...child, ...PAST }, 'Doing', NOW)).toBe('Data export, Doing, 4d, blocked: IdP access')
  })
})
