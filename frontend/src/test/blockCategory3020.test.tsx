import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { useState } from 'react'

vi.mock('../api/cards', () => ({
  blockCard: vi.fn(),
  unblockCard: vi.fn(),
  getCardBlocks: vi.fn(),
  setBlockCategory: vi.fn(),
}))

import CardBlockSection, { type BlockFormMode } from '../components/Card/CardBlockSection'
import AnalyticsFilterBar from '../components/Board/flowMetrics/AnalyticsFilterBar'
import { parseAnalyticsFilters, writeAnalyticsFilters } from '../components/Board/flowMetrics/analyticsUrlState'
import { ToastProvider } from '../contexts/ToastContext'
import { blockCard, getCardBlocks, setBlockCategory } from '../api/cards'
import { activityLabel, blockCategoryName } from '../utils/cardTimelineLabels'
import type { Card, CardBlock } from '../types'
import type { FlowFilters } from '../api/flowMetrics'

const mockBlock = vi.mocked(blockCard)
const mockBlocks = vi.mocked(getCardBlocks)
const mockSetCategory = vi.mocked(setBlockCategory)

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Deal', description: '', priority: 'medium',
    assignee: null, labels: [], due_date: null, weight: 1, position: 0, created_by: null,
    created_at: '2026-09-01T00:00:00Z', updated_at: '2026-09-01T00:00:00Z', last_moved_at: null,
    attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 3,
    custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  } as Card
}

function makeBlock(overrides: Partial<CardBlock> = {}): CardBlock {
  return {
    id: 1, blocked_at: '2026-10-01T00:00:00Z', blocked_by: null, reason: 'Acquisition', unblocked_at: null,
    unblocked_by: null, resolution: '', column_name: 'Doing', column_uid: 'col1', duration_seconds: 0,
    imported_from_username: null, category: null, ...overrides,
  }
}

const blocked = makeCard({ is_blocked: true, blocked_at: '2026-10-01T00:00:00Z', blocked_reason: 'Acquisition', version: 4 })

function Harness({ card, canBlock = true, initialMode = null }: { card: Card; canBlock?: boolean; initialMode?: BlockFormMode }) {
  const [mode, setMode] = useState<BlockFormMode>(initialMode)
  const [current, setCurrent] = useState(card)
  return (
    <ToastProvider>
      <CardBlockSection
        boardId={1} card={current} canBlock={canBlock} formMode={mode} onFormModeChange={setMode}
        unblockTriggerRef={() => {}} onCardUpdated={setCurrent}
      />
    </ToastProvider>
  )
}

describe('block category in the card detail (#3020)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockBlocks.mockResolvedValue([])
  })

  it('blocks with a chosen category, and with null when none is chosen', async () => {
    mockBlock.mockResolvedValue(blocked)
    render(<Harness card={makeCard()} initialMode="block" />)
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Acquisition' } })
    fireEvent.click(screen.getByRole('button', { name: /Category/ }))
    fireEvent.click(await screen.findByText('External'))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Block card' })) })
    expect(mockBlock).toHaveBeenCalledWith(1, 7, 'Acquisition', 'external', null)
  })

  it('changes the open block category from the banner', async () => {
    mockBlocks.mockResolvedValue([makeBlock()])
    mockSetCategory.mockResolvedValue({ ...blocked, version: 5 })
    render(<Harness card={blocked} />)
    const trigger = await screen.findByRole('button', { name: /Block category/ })
    expect(trigger).toHaveTextContent('Uncategorized')
    fireEvent.click(trigger)
    await act(async () => { fireEvent.click(await screen.findByText('External')) })
    expect(mockSetCategory).toHaveBeenCalledWith(1, 7, 'external')
    await waitFor(() => expect(screen.getByTestId('card-block-status')).toHaveTextContent('Block category: External'))
  })

  it('keeps the new category on screen when the reload after the change fails', async () => {
    mockBlocks.mockResolvedValueOnce([makeBlock({ category: 'internal' })]).mockRejectedValue(new Error('offline'))
    mockSetCategory.mockResolvedValue({ ...blocked, version: 5 })
    render(<Harness card={blocked} />)
    fireEvent.click(await screen.findByRole('button', { name: /Block category/ }))
    await act(async () => { fireEvent.click(await screen.findByText('External')) })
    await waitFor(() => expect(mockBlocks).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: /Block category/ })).toHaveTextContent('External')
  })

  it('clears the category with Uncategorized', async () => {
    mockBlocks.mockResolvedValue([makeBlock({ category: 'external' })])
    mockSetCategory.mockResolvedValue({ ...blocked, version: 5 })
    render(<Harness card={blocked} />)
    fireEvent.click(await screen.findByRole('button', { name: /Block category/ }))
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: 'Uncategorized' })) })
    expect(mockSetCategory).toHaveBeenCalledWith(1, 7, null)
  })

  it('can go back to Uncategorized in the block form', async () => {
    mockBlock.mockResolvedValue(blocked)
    render(<Harness card={makeCard()} initialMode="block" />)
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Acquisition' } })
    fireEvent.click(screen.getByRole('button', { name: /Category/ }))
    fireEvent.click(await screen.findByText('External'))
    fireEvent.click(screen.getByRole('button', { name: /Category/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Uncategorized' }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Block card' })) })
    expect(mockBlock).toHaveBeenCalledWith(1, 7, 'Acquisition', null, null)
  })

  it('keeps the category when the checked option is clicked again in the banner', async () => {
    mockBlocks.mockResolvedValue([makeBlock({ category: 'external' })])
    render(<Harness card={blocked} />)
    fireEvent.click(await screen.findByRole('button', { name: /Block category/ }))
    await act(async () => { fireEvent.click(await screen.findByRole('menuitem', { name: /^External/ })) })
    expect(mockSetCategory).not.toHaveBeenCalled()
  })

  it('keeps the chosen category in the block form when it is clicked again', async () => {
    mockBlock.mockResolvedValue(blocked)
    render(<Harness card={makeCard()} initialMode="block" />)
    fireEvent.change(screen.getByLabelText(/Reason/), { target: { value: 'Acquisition' } })
    fireEvent.click(screen.getByRole('button', { name: /Category/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^External/ }))
    fireEvent.click(screen.getByRole('button', { name: /Category/ }))
    fireEvent.click(await screen.findByRole('menuitem', { name: /^External/ }))
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Block card' })) })
    expect(mockBlock).toHaveBeenCalledWith(1, 7, 'Acquisition', 'external', null)
  })

  it('shows a failed change as a toast and keeps the category', async () => {
    mockBlocks.mockResolvedValue([makeBlock({ category: 'internal' })])
    mockSetCategory.mockRejectedValue({ response: { data: { code: 'card_not_blocked' } } })
    render(<Harness card={blocked} />)
    fireEvent.click(await screen.findByRole('button', { name: /Block category/ }))
    await act(async () => { fireEvent.click(await screen.findByText('External')) })
    expect(await screen.findByText('This card is no longer blocked.')).toBeInTheDocument()
  })

  it('a reader without the block permission sees the category as text, never a control', async () => {
    mockBlocks.mockResolvedValue([makeBlock({ category: 'external' })])
    render(<Harness card={blocked} canBlock={false} />)
    expect(await screen.findByTestId('card-blocked-category')).toHaveTextContent('Category: External')
    expect(screen.queryByRole('button', { name: /Block category/ })).not.toBeInTheDocument()
  })

  it('names every stored value in the history, uncategorized included', () => {
    expect(activityLabel('block_category_changed', { from_value: '', to_value: 'external' })).toBe('Block category: Uncategorized → External')
    expect(activityLabel('block_category_changed', { from_value: 'external', to_value: 'internal' })).toBe('Block category: External → Internal')
    expect(blockCategoryName(null)).toBe('Uncategorized')
  })
})

describe('Exclude external blocks on the Analytics filter bar (#3020)', () => {
  const FILTERS: FlowFilters = { days: 90, swimlaneId: null, labelId: null }

  it('is off by default and turning it on reports the filter', () => {
    const onChange = vi.fn()
    render(<AnalyticsFilterBar filters={FILTERS} onFiltersChange={onChange} swimlanes={[]} labels={[]} />)
    const box = screen.getByRole('checkbox', { name: 'Exclude external blocks' })
    expect(box).not.toBeChecked()
    fireEvent.click(box)
    expect(onChange).toHaveBeenCalledWith({ ...FILTERS, excludeExternalBlocks: true })
  })

  it('round-trips through the URL and is never written when off', () => {
    const params = new URLSearchParams()
    writeAnalyticsFilters(params, { ...FILTERS, excludeExternalBlocks: true })
    expect(params.get('a_ext')).toBe('1')
    expect(parseAnalyticsFilters(params).excludeExternalBlocks).toBe(true)
    writeAnalyticsFilters(params, FILTERS)
    expect(params.has('a_ext')).toBe(false)
    expect(parseAnalyticsFilters(params)).toEqual(FILTERS)
    expect(parseAnalyticsFilters(new URLSearchParams('a_ext=yes')).excludeExternalBlocks).toBeUndefined()
  })
})
