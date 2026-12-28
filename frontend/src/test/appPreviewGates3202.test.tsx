// App's two preview gates (#3202): no Fill in (canFillIn) and no "Move anyway" (eligibility read as a
// viewer) while BoardView reports a Preview as… a member, for an admin who has both outside a preview.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import type { EntryFillTarget } from '../components/Board/entryResolve'
import { useAuth } from '../hooks/useAuth'
import { useBoardContext } from '../contexts/BoardContext'
import { useInstanceFlagsState } from '../hooks/useInstanceFlagsState'
import { DEFAULT_INSTANCE_FLAGS } from '../contexts/InstanceFlagsContext'

vi.mock('../hooks/useAuth', () => ({ useAuth: vi.fn() }))
vi.mock('../hooks/useInstanceFlagsState', () => ({ useInstanceFlagsState: vi.fn() }))
// My view (#2705) loads in a provider of its own; without it the page waits for nothing.
vi.mock('../contexts/LaneViewContext', () => ({ LaneViewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../contexts/BoardContext', () => ({
  BoardProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBoardContext: vi.fn(),
  useOptionalBoardContext: vi.fn().mockReturnValue(null),
}))

const TARGET: EntryFillTarget = {
  cardId: 7, columnId: 3, swimlaneId: 4, position: 9999, columnName: 'Proposal',
  unmet: [{ requirement_uid: 'r1', operator: 'filled', operand: null, field_uid: 'f1', field_name: 'Amount', field_set_uid: null, field_set_name: null }],
}
vi.mock('../components/Board/BoardView', () => ({
  default: ({ onEntryFillIn, onPreviewingChange }: { onEntryFillIn?: (t: EntryFillTarget) => void; onPreviewingChange?: (on: boolean) => void }) => (
    <div data-testid="board-view">
      <button type="button" onClick={() => onPreviewingChange?.(true)}>Start preview</button>
      <button type="button" onClick={() => onPreviewingChange?.(false)}>End preview</button>
      {onEntryFillIn && <button type="button" onClick={() => onEntryFillIn(TARGET)}>inline fill in</button>}
    </div>
  ),
}))

const board = {
  id: 1, name: 'B', current_user_role: 'admin', columns: [], swimlanes: [], labels: [], memberships: [],
  cards: [{ id: 7, custom_field_values: [], created_by: { id: 1 } }],
  custom_field_definitions: [], custom_field_sets: [],
}

describe('App write gates while previewing as a member (#3202)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 1, username: 'u', email: 'u@example.test', must_change_password: false, must_change_username: false },
      loading: false, sessionUnavailable: false, logout: vi.fn(), updateUser: vi.fn(),
    } as never)
    vi.mocked(useInstanceFlagsState).mockReturnValue({ flags: DEFAULT_INSTANCE_FLAGS, loaded: true } as never)
    vi.mocked(useBoardContext).mockReturnValue({
      board, loading: false, error: null, unavailable: false, retryMoveCard: vi.fn(), clearMoveError: vi.fn(), forceMoveCard: vi.fn(),
      pendingMoveCardId: 7,
      moveError: { code: 'entry_requirements_unmet', detail: 'x', column_name: 'Won', mode: 'block', unmet: TARGET.unmet, also: [] },
      updateCard: vi.fn(), reload: vi.fn(),
    } as never)
  })

  it('Fill in (inline and on the toast) and Move anyway go away while previewing and return after', async () => {
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    await screen.findByTestId('board-view')
    const toast = screen.getByTestId('toast-region')
    await within(toast).findByRole('button', { name: 'Fill in and move' })
    expect(within(toast).getByRole('button', { name: /Move anyway/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'inline fill in' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Start preview' }))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'inline fill in' })).not.toBeInTheDocument())
    expect(within(toast).queryByRole('button', { name: 'Fill in and move' })).not.toBeInTheDocument()
    expect(within(toast).queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'End preview' }))
    expect(await screen.findByRole('button', { name: 'inline fill in' })).toBeInTheDocument()
    expect(await within(toast).findByRole('button', { name: /Move anyway/ })).toBeInTheDocument()
  })
})
