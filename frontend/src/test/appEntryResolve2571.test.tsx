// App's wiring of "Fill in" (#2571): which move the dialog retries, the toast it takes down, and the portal.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { AxiosError, AxiosHeaders } from 'axios'
import App from '../App'
import type { EntryFillTarget } from '../components/Board/entryResolve'
import { useAuth } from '../hooks/useAuth'
import { useBoardContext } from '../contexts/BoardContext'
import { useInstanceFlagsState } from '../hooks/useInstanceFlagsState'
import { DEFAULT_INSTANCE_FLAGS } from '../contexts/InstanceFlagsContext'
import { updateCard } from '../api/cards'

vi.mock('../hooks/useAuth', () => ({ useAuth: vi.fn() }))
vi.mock('../hooks/useInstanceFlagsState', () => ({ useInstanceFlagsState: vi.fn() }))
// My view (#2705) loads in a provider of its own; without it the page waits for nothing.
vi.mock('../contexts/LaneViewContext', () => ({ LaneViewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../contexts/BoardContext', () => ({
  BoardProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  useBoardContext: vi.fn(),
  useOptionalBoardContext: vi.fn().mockReturnValue(null),
}))
vi.mock('../api/cards', async (importOriginal) => ({ ...(await importOriginal<object>()), updateCard: vi.fn() }))

const TARGET: EntryFillTarget = {
  cardId: 7, columnId: 3, swimlaneId: 4, position: 9999, columnName: 'Proposal',
  unmet: [{ requirement_uid: 'r1', operator: 'filled', operand: null, field_uid: 'f1', field_name: 'Amount', field_set_uid: null, field_set_name: null }],
}
// Stands in for the card sheet's Move popover and the peek's Move form.
vi.mock('../components/Board/BoardView', () => ({
  default: ({ onEntryFillIn }: { onEntryFillIn?: (t: EntryFillTarget) => void }) => (
    <div data-testid="board-view">
      <button type="button" onClick={() => onEntryFillIn?.(TARGET)}>inline fill in</button>
    </div>
  ),
}))

const board = {
  id: 1, name: 'B', current_user_role: 'member', columns: [], swimlanes: [], labels: [], memberships: [],
  cards: [{ id: 7, custom_field_values: [], created_by: { id: 1 } }, { id: 8, custom_field_values: [], created_by: { id: 1 } }],
  custom_field_definitions: [], custom_field_sets: [],
}

describe('App "Fill in" wiring (#2571)', () => {
  const retryMoveCard = vi.fn()
  const clearMoveError = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    retryMoveCard.mockResolvedValue({ ok: true })
    vi.mocked(updateCard).mockResolvedValue({ ...board.cards[0], version: 3 } as never)
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 1, username: 'u', email: 'u@example.test', must_change_password: false, must_change_username: false },
      loading: false, sessionUnavailable: false, logout: vi.fn(), updateUser: vi.fn(),
    } as never)
    vi.mocked(useInstanceFlagsState).mockReturnValue({ flags: DEFAULT_INSTANCE_FLAGS, loaded: true } as never)
    // The pending refusal is ANOTHER card's: the inline dialog must not replay it.
    vi.mocked(useBoardContext).mockReturnValue({
      board, loading: false, error: null, unavailable: false, retryMoveCard, clearMoveError, forceMoveCard: vi.fn(),
      pendingMoveCardId: 8,
      moveError: { code: 'entry_requirements_unmet', detail: 'x', column_name: 'Won', mode: 'block', unmet: TARGET.unmet, also: [] },
      updateCard: vi.fn(), reload: vi.fn(),
    } as never)
  })

  const open = async () => {
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    await screen.findByTestId('board-view')
    const toast = screen.getByTestId('toast-region')
    await within(toast).findByRole('button', { name: 'Fill in and move' })
    return toast
  }

  it("inline Fill in takes the toast down, portals the dialog and retries the surface's own target", async () => {
    const user = userEvent.setup()
    const saved = vi.fn()
    window.addEventListener('visiban:own-card-saved', saved, { once: true })
    const toast = await open()
    await user.click(screen.getByRole('button', { name: 'inline fill in' }))

    const dialog = await screen.findByRole('dialog', { name: 'Required to enter Proposal' })
    expect(within(toast).queryByRole('button', { name: 'Fill in and move' })).not.toBeInTheDocument()
    expect(screen.getByTestId('board-view').parentElement!.contains(dialog)).toBe(false)
    // A plain dismiss, not the toast's close: the refusal state is left alone.
    expect(clearMoveError).not.toHaveBeenCalled()

    await user.click(within(dialog).getByRole('button', { name: 'Save and move' }))
    await waitFor(() => expect(retryMoveCard).toHaveBeenCalledWith(TARGET))
    expect(updateCard).toHaveBeenCalledWith(1, 7, { custom_field_values: [] })
    // The board's lane order has to know the save is the viewer's own (#3508).
    expect((saved.mock.calls[0][0] as CustomEvent).detail).toEqual({ cardId: 7, version: 3 })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('offers the board people for a person requirement (#1392)', async () => {
    vi.mocked(useBoardContext).mockReturnValue({
      board: {
        ...board,
        members: [{ id: 2, role: 'member', joined_at: '', user: { id: 2, username: 'ana', display_name: 'Ana Li', avatar_url: null } }],
        custom_field_definitions: [{ id: 5, uid: 'f1', name: 'Amount', field_type: 'person', choices: [], position: 0, help_text: '' }],
      },
      loading: false, error: null, unavailable: false, retryMoveCard, clearMoveError, forceMoveCard: vi.fn(),
      moveError: null, updateCard: vi.fn(), reload: vi.fn(),
    } as never)
    const user = userEvent.setup()
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    await screen.findByTestId('board-view')
    await user.click(screen.getByRole('button', { name: 'inline fill in' }))
    const dialog = await screen.findByRole('dialog', { name: 'Required to enter Proposal' })
    await user.click(within(dialog).getByRole('button', { name: /Amount/ }))
    expect(await screen.findByRole('menuitemradio', { name: /Ana Li/ })).toBeInTheDocument()
  })

  it("the toast's Fill in and move retries the pending move", async () => {
    const user = userEvent.setup()
    const toast = await open()
    await user.click(within(toast).getByRole('button', { name: 'Fill in and move' }))
    const dialog = await screen.findByRole('dialog', { name: 'Required to enter Won' })
    await user.click(within(dialog).getByRole('button', { name: 'Save and move' }))
    await waitFor(() => expect(retryMoveCard).toHaveBeenCalledWith())
  })

  it('tells a member refused again who can clear it, judged on the card being moved (#3626)', async () => {
    const user = userEvent.setup()
    // Card 7 (the target) is assigned to someone else; card 8 (the pending move) is not assigned.
    const assigned = { ...board.cards[0], assignee: { id: 5, username: 'ann', display_name: 'Ann' }, assigned_by: 1 }
    vi.mocked(useBoardContext).mockReturnValue({
      board: { ...board, allow_assignee_override: true, cards: [assigned, board.cards[1]] },
      loading: false, error: null, unavailable: false, retryMoveCard, clearMoveError, forceMoveCard: vi.fn(),
      moveError: null, updateCard: vi.fn(), reload: vi.fn(),
    } as never)
    retryMoveCard.mockResolvedValue({
      ok: false,
      error: new AxiosError('x', 'ERR', undefined, undefined, {
        status: 409, statusText: '', headers: {}, config: { headers: new AxiosHeaders() },
        data: { code: 'entry_requirements_unmet', detail: 'x', column_name: 'Proposal', mode: 'block', unmet: TARGET.unmet, also: [] },
      }),
    })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    await screen.findByTestId('board-view')
    await user.click(screen.getByRole('button', { name: 'inline fill in' }))
    const dialog = await screen.findByRole('dialog', { name: 'Required to enter Proposal' })
    await user.click(within(dialog).getByRole('button', { name: 'Save and move' }))
    expect(await within(dialog).findByText("Ask Ann (the card's assignee) or a board admin to move it anyway.")).toBeInTheDocument()
  })

  it.each([
    ['the creator', 1, true],
    ['a colleague', 99, false],
  ])('the Warn toast offers Fill in to %s accordingly (#3089)', async (_who, userId, offered) => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: userId, username: 'x', email: 'x@example.test', must_change_password: false, must_change_username: false },
      loading: false, sessionUnavailable: false, logout: vi.fn(), updateUser: vi.fn(),
    } as never)
    vi.mocked(useBoardContext).mockReturnValue({
      board, loading: false, error: null, unavailable: false, retryMoveCard, clearMoveError, forceMoveCard: vi.fn(),
      moveError: null, entryWarning: { cardId: 7, columnName: 'Won', unmet: TARGET.unmet, seq: 1 }, clearEntryWarning: vi.fn(),
      updateCard: vi.fn(), reload: vi.fn(),
    } as never)
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    await screen.findByTestId('board-view')
    const toast = screen.getByTestId('toast-region')
    await waitFor(() => expect(toast).toHaveTextContent('Moved to Won'))
    expect(!!within(toast).queryByRole('button', { name: 'Fill in' })).toBe(offered)
  })

  it("offers no Fill in and move on a colleague's card (#3089)", async () => {
    vi.mocked(useAuth).mockReturnValue({
      user: { id: 99, username: 'x', email: 'x@example.test', must_change_password: false, must_change_username: false },
      loading: false, sessionUnavailable: false, logout: vi.fn(), updateUser: vi.fn(),
    } as never)
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    await screen.findByTestId('board-view')
    const toast = screen.getByTestId('toast-region')
    await waitFor(() => expect(toast).toHaveTextContent('Won'))
    expect(within(toast).queryByRole('button', { name: 'Fill in and move' })).not.toBeInTheDocument()
  })
})
