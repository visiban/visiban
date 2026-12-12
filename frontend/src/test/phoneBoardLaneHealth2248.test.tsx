import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import PhoneBoard from '../components/Board/PhoneBoard'
import type { Column, Swimlane } from '../types'
import { getSwimlaneHealthHistory, patchSwimlane, setSwimlaneHealthStatus } from '../api/boards'

vi.mock('../api/cards', () => ({ createCard: vi.fn() }))
vi.mock('../api/boards', () => ({
  patchSwimlane: vi.fn(),
  setSwimlaneHealthStatus: vi.fn(),
  getSwimlaneHealthHistory: vi.fn(),
  getSwimlaneDefaultTeamAccess: vi.fn().mockResolvedValue({ members: [] }),
}))
// A stub that drives the three callbacks the phone lane wires (#2248); the real control has its own suite.
vi.mock('../components/Common/HealthStatusControl', () => ({
  default: (p: {
    mode?: string
    onSave: (v: string | null, note?: string | null) => Promise<unknown>
    onConfirm?: (v: string, note: string | null) => Promise<void>
    fetchHistory?: () => Promise<unknown>
  }) => (
    <span data-mode={p.mode}>
      <button onClick={() => { void p.onSave('at_risk', 'blocked on legal') }}>save-with-note</button>
      <button onClick={() => { void p.onConfirm?.('on_track', 'still fine') }}>confirm</button>
      <button onClick={() => { void p.fetchHistory?.() }}>history</button>
    </span>
  ),
}))

const column = { id: 1, name: 'Prospect', position: 1, color: '#6B7280', wip_limit: null, weight_limit: null, is_done: false, allow_card_creation: true, policy: null } as unknown as Column
const north = { id: 1, name: 'North', color: '#3B82F6', position: 1 } as unknown as Swimlane

function setup() {
  const onSwimlaneUpdated = vi.fn()
  render(
    <PhoneBoard
      columns={[column]} swimlanes={[north]} cards={[]} boardId={7} canEdit isAdmin
      filteredCardIds={null} collapsedSwimlaneIds={new Set()} onToggleSwimlane={() => {}}
      selectedCardIds={new Set()} onToggleCardSelection={() => {}} onCardClick={() => {}}
      onSwimlaneUpdated={onSwimlaneUpdated}
    />,
  )
  return { onSwimlaneUpdated }
}

describe('PhoneBoard lane health, detailed mode (#2248)', () => {
  it('uses detailed mode and posts the confirm action when a note is passed', async () => {
    const user = userEvent.setup()
    const updated = { ...north, health_status: 'at_risk', effective_health_status: 'at_risk' } as unknown as Swimlane
    vi.mocked(setSwimlaneHealthStatus).mockResolvedValue(updated)
    const { onSwimlaneUpdated } = setup()
    expect(screen.getByText('save-with-note').parentElement).toHaveAttribute('data-mode', 'detailed')
    await user.click(screen.getByText('save-with-note'))
    expect(setSwimlaneHealthStatus).toHaveBeenCalledWith(7, 1, { status: 'at_risk', note: 'blocked on legal' })
    expect(patchSwimlane).not.toHaveBeenCalled()
    expect(onSwimlaneUpdated).toHaveBeenCalledWith(updated)
  })

  it('Confirm calls the confirm action and publishes the updated lane', async () => {
    const user = userEvent.setup()
    const updated = { ...north, health_status: 'on_track' } as unknown as Swimlane
    vi.mocked(setSwimlaneHealthStatus).mockResolvedValue(updated)
    const { onSwimlaneUpdated } = setup()
    await user.click(screen.getByText('confirm'))
    expect(setSwimlaneHealthStatus).toHaveBeenCalledWith(7, 1, { status: 'on_track', note: 'still fine' })
    expect(onSwimlaneUpdated).toHaveBeenCalledWith(updated)
  })

  it('History fetches this lane\'s history', async () => {
    const user = userEvent.setup()
    vi.mocked(getSwimlaneHealthHistory).mockResolvedValue({ results: [], has_more: false } as never)
    setup()
    await user.click(screen.getByText('history'))
    expect(getSwimlaneHealthHistory).toHaveBeenCalledWith(7, 1)
  })
})
