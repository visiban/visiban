import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import CardBlockSection, { type BlockFormMode } from '../components/Card/CardBlockSection'
import { useConfirmFocusReturn } from '../hooks/useConfirmFocusReturn'
import { useEscapeStack } from '../hooks/useEscapeStack'
import { ToastProvider } from '../contexts/ToastContext'
import type { Card } from '../types'

// #1842: the "Waiting until" date in the block form, the Change date form and the banner.
vi.mock('../api/cards', () => ({ blockCard: vi.fn(), setBlockUntil: vi.fn(), unblockCard: vi.fn(), getCardBlocks: vi.fn(), setBlockCategory: vi.fn() }))
import { blockCard, getCardBlocks, setBlockUntil } from '../api/cards'

const mockBlock = vi.mocked(blockCard)
const mockUntil = vi.mocked(setBlockUntil)
const USER = { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' }
const free: Card = {
  id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Payment flow', description: '', priority: 'medium', assignee: null,
  labels: [], due_date: null, weight: 1, position: 0, created_by: USER, created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z',
  last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 3,
  custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '', blocked_until: null,
}
const waiting: Card = { ...free, version: 4, is_blocked: true, blocked_at: '2026-10-17T12:00:00Z', blocked_reason: 'Legal review', blocked_until: '2026-11-03' }
const ended: Card = { ...waiting, blocked_until: '2026-10-22' }
const undated: Card = { ...waiting, blocked_until: null }

/** Like CardDetail: owns formMode and returns focus to the trigger that opened the form. */
function Harness({ card, canBlock = true, onPanelEscape = vi.fn() }: { card: Card; canBlock?: boolean; onPanelEscape?: () => void }) {
  const [mode, setMode] = useState<BlockFormMode>(null)
  const [current, setCurrent] = useState(card)
  const triggerRef = useConfirmFocusReturn(mode)
  useEscapeStack(() => { onPanelEscape() }, 30)
  return (
    <ToastProvider>
      <button type="button" onClick={() => setMode('block')}>Block…</button>
      <CardBlockSection
        boardId={1} card={current} canBlock={canBlock} formMode={mode} onFormModeChange={setMode}
        unblockTriggerRef={triggerRef('unblock')} changeDateTriggerRef={triggerRef('change-date')} onCardUpdated={setCurrent}
      />
    </ToastProvider>
  )
}

const draw = (props: Parameters<typeof Harness>[0]) => render(<Harness {...props} />)
const click = (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })) })
const date = () => screen.getByLabelText('Waiting until (optional)') as HTMLInputElement
const setDate = (value: string) => fireEvent.change(date(), { target: { value } })
const setReason = (value: string) => fireEvent.change(screen.getByLabelText(/^Reason/), { target: { value } })
const RANGE_ERROR = 'Pick a date from tomorrow to 01/20/2027.'

beforeEach(() => {
  vi.clearAllMocks()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date('2026-10-22T12:00:00Z'))
  vi.mocked(getCardBlocks).mockResolvedValue([])
})
afterEach(() => vi.useRealTimers())

describe('the block form', () => {
  it('offers tomorrow to 90 days ahead and says what the date does', async () => {
    draw({ card: free })
    await click('Block…')
    expect(date()).toHaveAttribute('type', 'date')
    expect(date()).toHaveAttribute('min', '2026-10-23')
    expect(date()).toHaveAttribute('max', '2027-01-20')
    expect(date()).toHaveAccessibleDescription('Alerts resume on this date. The card stays blocked.')
    expect(screen.queryByRole('button', { name: 'Clear waiting date' })).toBeNull()
  })

  it('sends the date and shows the neutral banner', async () => {
    mockBlock.mockResolvedValue(waiting)
    draw({ card: free })
    await click('Block…')
    setReason('Legal review')
    setDate('2026-11-03')
    expect(screen.getByTestId('waiting-until-field')).toHaveTextContent('11/03/2026')
    await click('Block card')
    expect(mockBlock).toHaveBeenCalledWith(1, 7, 'Legal review', null, '2026-11-03')
    const banner = screen.getByTestId('card-blocked-banner')
    expect(banner).toHaveFocus()
    expect(banner).toHaveTextContent('Blocked for 5d')
    expect(banner).toHaveTextContent('Waiting until Nov 3 · 12 days left')
    expect(banner).toHaveClass('bg-surface-hover', 'border-line-strong', 'text-fg')
    expect(banner).not.toHaveClass('text-danger-on-tint')
  })

  it('clearing the date keeps focus in the form and sends none', async () => {
    mockBlock.mockResolvedValue(undated)
    draw({ card: free })
    await click('Block…')
    setReason('Vendor')
    setDate('2026-11-03')
    await click('Clear waiting date')
    expect(date()).toHaveFocus()
    expect(date()).toHaveValue('')
    await click('Block card')
    expect(mockBlock).toHaveBeenCalledWith(1, 7, 'Vendor', null, null)
  })

  it.each(['2026-10-22', '2027-01-21'])('refuses %s before calling the API', async (value) => {
    draw({ card: free })
    await click('Block…')
    setReason('Vendor')
    setDate(value)
    await click('Block card')
    expect(screen.getByText(RANGE_ERROR)).toHaveClass('text-danger')
    expect(date()).toHaveAttribute('aria-invalid', 'true')
    expect(date()).toHaveFocus()
    expect(mockBlock).not.toHaveBeenCalled()
    setDate('2026-11-03')
    expect(screen.queryByText(RANGE_ERROR)).toBeNull()
  })

  it("puts the server's refusal of the date on the date field", async () => {
    mockBlock.mockRejectedValue({ response: { status: 400, data: { until: ['x'] } } })
    draw({ card: free })
    await click('Block…')
    setReason('Vendor')
    setDate('2026-10-23')
    await click('Block card')
    expect(date()).toHaveAccessibleDescription(RANGE_ERROR)
    expect(date()).toHaveFocus()
    expect(screen.getByLabelText(/^Reason/)).toHaveAttribute('aria-invalid', 'false')
  })
})

describe('Change date', () => {
  it('starts in Reason with the date filled in, then saves and returns to the banner', async () => {
    mockUntil.mockResolvedValue({ ...waiting, version: 5, blocked_until: '2026-11-10' })
    draw({ card: waiting })
    await click('Change date')
    expect(screen.getByRole('heading', { name: 'Change waiting date' })).toBeInTheDocument()
    expect(screen.getByLabelText(/^Reason/)).toHaveFocus()
    expect(date()).toHaveValue('2026-11-03')
    setDate('2026-11-10')
    await click('Save date')
    expect(screen.getByText('Enter a reason for changing the date.')).toHaveClass('text-danger')
    expect(mockUntil).not.toHaveBeenCalled()
    setReason(' Vendor moved it ')
    await click('Save date')
    expect(mockUntil).toHaveBeenCalledWith(1, 7, '2026-11-10', 'Vendor moved it')
    expect(screen.queryByTestId('card-change-date-form')).toBeNull()
    expect(screen.getByTestId('card-blocked-banner')).toHaveFocus()
    expect(screen.getByTestId('card-block-status')).toHaveTextContent('Waiting until Nov 10 for "Payment flow"')
  })

  it('clearing the date keeps the block', async () => {
    mockUntil.mockResolvedValue({ ...undated, version: 5 })
    draw({ card: waiting })
    await click('Change date')
    await click('Clear waiting date')
    setReason('No date any more')
    await click('Save date')
    expect(mockUntil).toHaveBeenCalledWith(1, 7, null, 'No date any more')
    expect(screen.getByTestId('card-block-status')).toHaveTextContent('Waiting date cleared for "Payment flow"')
    expect(screen.getByTestId('card-blocked-banner')).toHaveClass('text-danger-on-tint')
    expect(screen.queryByTestId('card-blocked-until')).toBeNull()
  })

  it('keeps the form and what was typed when saving fails', async () => {
    mockUntil.mockRejectedValue(new Error('offline'))
    draw({ card: waiting })
    await click('Change date')
    setReason('Later')
    await click('Save date')
    expect(screen.getByText('Could not save the waiting date. Try again.')).toHaveClass('text-danger')
    expect(screen.getByLabelText(/^Reason/)).toHaveValue('Later')
  })

  it('Escape closes the form before the panel and returns focus to the trigger', async () => {
    const onPanelEscape = vi.fn()
    draw({ card: waiting, onPanelEscape })
    await click('Change date')
    act(() => { fireEvent.keyDown(document, { key: 'Escape' }) })
    expect(screen.queryByTestId('card-change-date-form')).toBeNull()
    expect(onPanelEscape).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Change date' })).toHaveFocus()
  })
})

describe('Change date edge cases (#1842)', () => {
  it.each([['undated', undated, 'Add date'], ['ended', ended, 'Set new date']] as const)('refuses an empty date on %s and focuses the date', async (_n, card, trigger) => {
    draw({ card })
    await click(trigger)
    setReason('Because')
    await click('Save date')
    expect(screen.getByText('Enter a date to save.')).toHaveClass('text-danger')
    expect(date()).toHaveFocus()
    expect(mockUntil).not.toHaveBeenCalled()
    expect(screen.getByTestId('card-block-status')).toHaveTextContent('')
  })

  it('Cancel returns focus to the Change date trigger', async () => {
    draw({ card: waiting })
    await click('Change date')
    await click('Cancel')
    expect(screen.getByRole('button', { name: 'Change date' })).toHaveFocus()
  })
})

describe('the banner', () => {
  it('is the danger banner again once the date has come, and offers a new date', async () => {
    draw({ card: ended })
    const banner = screen.getByTestId('card-blocked-banner')
    expect(banner).toHaveClass('text-danger-on-tint')
    expect(banner).toHaveTextContent('Wait ended Oct 22')
    await click('Set new date')
    // The old date is out of range, so the field starts empty.
    expect(date()).toHaveValue('')
  })

  it('lets a block without a date get one', async () => {
    draw({ card: undated })
    await click('Add date')
    expect(screen.getByTestId('card-change-date-form')).toBeInTheDocument()
  })

  it('has no actions for a reader', async () => {
    await act(async () => { draw({ card: waiting, canBlock: false }) })
    expect(screen.getByTestId('card-blocked-banner')).toHaveTextContent('Waiting until Nov 3')
    expect(screen.queryByRole('button', { name: /date|Unblock/ })).toBeNull()
  })
})
