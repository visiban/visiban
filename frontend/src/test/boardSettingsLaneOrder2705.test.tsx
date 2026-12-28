import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardSettingsLaneOrderSection from '../components/Board/BoardSettingsLaneOrderSection'
import { getLaneOrderSummary } from '../api/boards'
import type { LaneOrderSummary } from '../types'
import { findAlert } from './findAlert'

// #2705 — Board settings, Display: who last changed the board order, and a count of members with their own.

vi.mock('../api/boards', () => ({ getLaneOrderSummary: vi.fn() }))
const get = vi.mocked(getLaneOrderSummary)
const summary = (over: Partial<LaneOrderSummary> = {}): LaneOrderSummary => ({ last_changed_by: 'Dana Okafor', last_changed_at: '2026-11-24T12:00:00Z', member_count: 14, own_order_count: 3, ...over })
const NOTE = 'Everyone else sees the board order. A personal order never changes the board for anyone else, and each person can reset their own.'

beforeEach(() => { get.mockReset() })

describe('Board settings: Lane order (#2705)', () => {
  it('says who changed the board order and how many members use their own, and offers no control', async () => {
    get.mockResolvedValue(summary())
    render(<BoardSettingsLaneOrderSection boardId={5} />)
    expect(await screen.findByText('Last changed by Dana Okafor, Nov 24, 2026')).toBeInTheDocument()
    expect(screen.getByText('3 of 14 members use their own lane order')).toBeInTheDocument()
    expect(screen.getByText(NOTE)).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    expect(get).toHaveBeenCalledWith(5)
  })

  it('leaves out who when it is not known, and counts one member in the singular', async () => {
    get.mockResolvedValue(summary({ last_changed_by: null, last_changed_at: '2026-11-24T12:00:00Z', member_count: 1, own_order_count: 0 }))
    render(<BoardSettingsLaneOrderSection boardId={5} />)
    expect(await screen.findByText('0 of 1 member uses their own lane order')).toBeInTheDocument()
    expect(screen.queryByText(/Last changed by/)).not.toBeInTheDocument()
  })

  it('says a failed or malformed answer failed, never "0 members", and tries again', async () => {
    get.mockRejectedValueOnce(new Error('500')).mockResolvedValueOnce({} as LaneOrderSummary).mockResolvedValueOnce(summary())
    render(<BoardSettingsLaneOrderSection boardId={5} />)
    // The slot is on the page before the failure, so filling it is announced (#3453).
    const slot = screen.getByRole('alert')
    expect(slot).toBeEmptyDOMElement()
    expect(await findAlert('Failed to load lane order. Please try again.')).toBe(slot)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2))
    expect(await findAlert('Failed to load lane order. Please try again.')).toBe(slot)
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('3 of 14 members use their own lane order')).toBeInTheDocument()
    expect(slot).toBeEmptyDOMElement()
  })
})
