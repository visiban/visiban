import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import App from '../App'
import type { User } from '../types'
import { useInstanceFlagsState } from '../hooks/useInstanceFlagsState'
import { DEFAULT_INSTANCE_FLAGS, type InstanceFlags } from '../contexts/InstanceFlagsContext'

// #1133 — the board health control rides in Row 1's breadcrumb suffix after
// the star, so this file reuses boardPageStarButton.test.tsx's harness: a
// Navbar stand-in that renders only `breadcrumb[].suffix`.

vi.mock('../hooks/useAuth', () => ({
  useAuth: vi.fn(),
}))

vi.mock('../hooks/useInstanceFlagsState', () => ({
  useInstanceFlagsState: vi.fn(),
}))

// My view (#2705) loads in a provider of its own; without it the page waits for nothing.
vi.mock('../contexts/LaneViewContext', () => ({ LaneViewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../contexts/BoardContext', () => {
  const stubContext = {
    board: null, loading: true, error: null,
    moveCard: vi.fn(), forceMoveCard: vi.fn(), forceMoveCardTo: vi.fn(), moveError: null, clearMoveError: vi.fn(),
    addCard: vi.fn(), removeCard: vi.fn(),
    addColumn: vi.fn(), removeColumn: vi.fn(), addSwimlane: vi.fn(),
    updateCard: vi.fn(), updateColumn: vi.fn(), addLabel: vi.fn(),
    updateLabel: vi.fn(), removeLabel: vi.fn(),
    addMember: vi.fn(), updateMember: vi.fn(), removeMember: vi.fn(),
    applyColumnOrder: vi.fn(), applySwimlaneOrder: vi.fn(),
    reorderColumns: vi.fn(), reorderSwimlanes: vi.fn(),
    updateSwimlane: vi.fn(), removeSwimlane: vi.fn(),
    updateBoardSettings: vi.fn(), reload: vi.fn(),
  };
  return {
    BoardProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
    useBoardContext: vi.fn().mockReturnValue(stubContext),
    useOptionalBoardContext: vi.fn().mockReturnValue(null),
  };
})

vi.mock('../components/Auth/LoginPage', () => ({
  default: () => <div data-testid="login-page">Login</div>,
}))
vi.mock('../components/Auth/ForceChangePasswordModal', () => ({
  default: () => <div data-testid="force-password">Change Password</div>,
}))
vi.mock('../components/Auth/ForceRenameUsernameModal', () => ({
  default: () => <div data-testid="force-username">Choose Username</div>,
}))

// Minimal stand-in: renders only the breadcrumb suffix (the star button) so
// this file can assert on it, matching Navbar's real prop shape.
vi.mock('../components/Layout/Navbar', () => ({
  // The crumb's `render` (switcher or inline rename editor) sits outside the navbar test id so
  // the button-order assertions below only see the suffix controls.
  default: ({ breadcrumb }: { breadcrumb?: { suffix?: React.ReactNode; render?: React.ReactNode }[] }) => (
    <>
      <div data-testid="navbar">{breadcrumb?.map((b, i) => <React.Fragment key={i}>{b.suffix}</React.Fragment>)}</div>
      <div data-testid="navbar-crumb">{breadcrumb?.map((b, i) => <React.Fragment key={i}>{b.render}</React.Fragment>)}</div>
    </>
  ),
}))

// The shell's drawer/switcher data (#2473) is loaded by one hook; stub it so
// these tests need no groups/boards API mocks.
vi.mock('../hooks/useLoadShellNavData', () => ({
  useLoadShellNavData: () => ({ loading: false, groups: [], boards: [], starredBoards: [], recentBoards: [] }),
}))
vi.mock('../components/Board/BoardView', () => ({
  // Board actions ⋮ → Rename board is the one rename path (#3122); the stub stands in for that menu item.
  // #3202: the real view reports its Preview as… state through onPreviewingChange; two buttons stand in for it.
  default: ({ onRenameBoard, onPreviewingChange }: { onRenameBoard?: () => void; onPreviewingChange?: (on: boolean) => void }) => (
    <div data-testid="board-view">
      Board<button type="button" onClick={onRenameBoard}>Rename board</button>
      <button type="button" onClick={() => onPreviewingChange?.(true)}>Start preview</button>
      <button type="button" onClick={() => onPreviewingChange?.(false)}>End preview</button>
    </div>
  ),
}))
vi.mock('../pages/Dashboard', () => ({
  default: () => <div data-testid="dashboard">Dashboard</div>,
}))
vi.mock('../pages/GroupDetail', () => ({
  default: () => <div data-testid="group-detail">Group</div>,
}))
vi.mock('../pages/JoinPage', () => ({
  default: () => <div data-testid="join-page">Join</div>,
}))
vi.mock('../pages/SettingsPage', () => ({
  default: () => <div data-testid="settings-page">Settings</div>,
}))
vi.mock('../pages/AdminPage', () => ({
  default: () => <div data-testid="admin-page">Admin</div>,
}))

vi.mock('../api/boards', () => ({
  starBoard: vi.fn().mockResolvedValue({}),
  unstarBoard: vi.fn().mockResolvedValue({}),
  patchBoard: vi.fn(),
  setBoardHealthStatus: vi.fn(),
  getBoardHealthHistory: vi.fn(),
}))
vi.mock('../api/groups', () => ({
  joinGroup: vi.fn(),
}))

import { useAuth } from '../hooks/useAuth'
import { useBoardContext } from '../contexts/BoardContext'
import { getBoardHealthHistory, setBoardHealthStatus, starBoard } from '../api/boards'

const mockUseAuth = useAuth as ReturnType<typeof vi.fn>
const mockUseBoardContext = useBoardContext as ReturnType<typeof vi.fn>
const mockSetBoardHealthStatus = setBoardHealthStatus as ReturnType<typeof vi.fn>
const mockGetBoardHealthHistory = getBoardHealthHistory as ReturnType<typeof vi.fn>

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

const fakeBoard = {
  id: 1, name: 'Sprint Board', description: '', group: null, group_name: null,
  columns: [], swimlanes: [], cards: [], labels: [], members: [],
  created_at: '', updated_at: '', current_user_role: 'admin' as const,
  is_starred: false,
  health_status: null, effective_health_status: null, health_status_source: null,
}

const mockUseInstanceFlagsState = useInstanceFlagsState as ReturnType<typeof vi.fn>

const mergeBoardState = vi.fn()

function contextFor(board: object) {
  return {
    board, loading: false, error: null,
    moveCard: vi.fn(), forceMoveCard: vi.fn(), forceMoveCardTo: vi.fn(), moveError: null, clearMoveError: vi.fn(),
    updateBoardSettings: vi.fn(), mergeBoardState,
  }
}

function renderBoardPage(board: object = fakeBoard, flags: Partial<InstanceFlags> = {}) {
  mockUseInstanceFlagsState.mockReturnValue({ flags: { ...DEFAULT_INSTANCE_FLAGS, ...flags }, loaded: true })
  mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
  mockUseBoardContext.mockReturnValue(contextFor(board))
  return render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
}

describe('BoardPage rename focus return (#2473)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    ['saved with Enter', '{Enter}'],
    ['canceled with Escape', '{Escape}'],
  ])('focus goes to the board name (the switcher trigger) after a rename is %s', async (_label, key) => {
    const user = userEvent.setup()
    renderBoardPage()
    await user.click(within(await screen.findByTestId('board-view')).getByRole('button', { name: 'Rename board' }))
    const input = await screen.findByRole('textbox', { name: 'Board name' })
    expect(input).toHaveFocus()
    await user.type(input, ' renamed')
    await user.keyboard(key)
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Board name' })).toBeNull())
    await waitFor(() => expect(within(screen.getByTestId('navbar-crumb')).getByRole('button', { name: /, switch board$/ })).toHaveFocus())
  })

  it('toasts when the server refuses the rename instead of snapping the name back silently (#3365)', async () => {
    const user = userEvent.setup()
    const updateBoardSettings = vi.fn().mockResolvedValue(new Error('refused'))
    mockUseInstanceFlagsState.mockReturnValue({ flags: { ...DEFAULT_INSTANCE_FLAGS }, loaded: true })
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...contextFor(fakeBoard), updateBoardSettings })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    await user.click(within(screen.getByTestId('board-view')).getByRole('button', { name: 'Rename board' }))
    const input = await screen.findByRole('textbox', { name: 'Board name' })
    await user.type(input, ' renamed{Enter}')
    await waitFor(() => expect(updateBoardSettings).toHaveBeenCalledWith({ name: 'Sprint Board renamed' }))
    expect(await screen.findByText('Board not renamed')).toBeInTheDocument()
  })

  it('a blur-commit leaves focus on the control the user moved to, not the board name', async () => {
    const user = userEvent.setup()
    renderBoardPage()
    const navbar = within(screen.getByTestId('navbar'))
    await user.click(within(screen.getByTestId('board-view')).getByRole('button', { name: 'Rename board' }))
    const input = await screen.findByRole('textbox', { name: 'Board name' })
    await user.type(input, ' renamed')
    const star = navbar.getByRole('button', { name: 'Star board' })
    await user.click(star)
    await waitFor(() => expect(screen.queryByRole('textbox', { name: 'Board name' })).toBeNull())
    expect(star).toHaveFocus()
    expect(within(screen.getByTestId('navbar-crumb')).getByRole('button', { name: /, switch board$/ })).not.toHaveFocus()
  })
})

describe('BoardPage header while BoardView previews as a member (#3202)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('health status, the star and rename save nothing during a preview, and come back when it ends', async () => {
    const user = userEvent.setup()
    mockSetBoardHealthStatus.mockResolvedValue({ ...fakeBoard, health_status: 'off_track', effective_health_status: 'off_track' })
    // A reader's popover opens straight on the history.
    mockGetBoardHealthHistory.mockResolvedValue({ results: [], has_more: false })
    renderBoardPage({ ...fakeBoard, health_status: 'at_risk', effective_health_status: 'at_risk' })
    const view = within(screen.getByTestId('board-view'))
    const navbar = within(screen.getByTestId('navbar'))
    await user.click(view.getByRole('button', { name: 'Start preview' }))

    // Health status: the read-only popover a viewer gets, with nothing to pick and nothing to save.
    await user.click(navbar.getByRole('button', { name: /^Health status/ }))
    const readOnly = await screen.findByRole('dialog', { name: 'Health status for Sprint Board' })
    expect(within(readOnly).queryByRole('radio')).toBeNull()
    expect(within(readOnly).queryByRole('button', { name: 'Save' })).toBeNull()
    expect(within(readOnly).queryByRole('button', { name: 'Confirm status' })).toBeNull()
    await user.keyboard('{Escape}')

    // The star is the admin's own server row: refused, with the reason in its name.
    const star = navbar.getByRole('button', { name: 'Star board. Nothing on this board is saved while you preview it.' })
    expect(star).toHaveAttribute('aria-disabled', 'true')
    await user.click(star)
    expect(starBoard).not.toHaveBeenCalled()

    // Rename: the inline editor does not open even if something asks for it.
    await user.click(view.getByRole('button', { name: 'Rename board' }))
    expect(screen.queryByRole('textbox', { name: 'Board name' })).toBeNull()
    expect(mockSetBoardHealthStatus).not.toHaveBeenCalled()

    // Exit preview: the same controls write again.
    await user.click(view.getByRole('button', { name: 'End preview' }))
    await user.click(navbar.getByRole('button', { name: 'Star board' }))
    await waitFor(() => expect(starBoard).toHaveBeenCalledWith(1))
    await user.click(navbar.getByRole('button', { name: /^Health status/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for Sprint Board' })
    await user.click(within(dialog).getByRole('radio', { name: /Off track/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockSetBoardHealthStatus).toHaveBeenCalledWith(1, { status: 'off_track', note: null }))
  })
})

describe('BoardPage Row 1 health status (#1133)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('an admin gets the trigger after the star, collapsed to its shape below md', () => {
    renderBoardPage()
    const navbar = screen.getByTestId('navbar')
    // No pencil beside the name (#3122): Rename board lives in Board actions ⋮, so the star comes first.
    expect(within(navbar).queryByRole('button', { name: 'Rename board' })).toBeNull()
    const buttons = within(navbar).getAllByRole('button')
    expect(buttons[0]).toHaveAccessibleName('Star board')
    expect(buttons[1]).toHaveAccessibleName('Health status: No status')
    expect(within(buttons[1]).getByText('No status')).toHaveClass('sr-only', 'md:not-sr-only')
    expect(buttons[1]).toHaveClass('ml-2')
  })

  it('a non-admin with no status sees the read-only No status pill (#2450), and a history trigger when one is inherited (#2242)', async () => {
    const viewer = { ...fakeBoard, current_user_role: 'viewer' as const }
    const { unmount } = renderBoardPage(viewer)
    expect(screen.getByText('No status')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Set health status/ })).not.toBeInTheDocument()
    unmount()
    renderBoardPage({
      ...viewer, group: 4, group_name: 'Platform',
      effective_health_status: 'at_risk', health_status_source: { id: 4, name: 'Platform' },
    })
    // Non-admins open a read-only popover with the history (amends health-pill rule 4).
    const trigger = screen.getByRole('button', { name: /^Health status/ })
    expect(trigger).not.toHaveAttribute('title')
    await userEvent.setup().hover(trigger)
    // #3113: the word is visible at this width, so hover shows the full sentence.
    expect((await screen.findByRole('tooltip')).textContent).toBe('Health status: At risk (inherited from Platform). Click for history.')
    expect(trigger).toHaveAccessibleDescription(/Health status: At risk \(inherited from Platform\)\. Click for history\./)
  })

  it('saves with the health-status action and merges the six fields from the response (#2242)', async () => {
    const user = userEvent.setup()
    const setter = { id: 3, username: 'priya', display_name: 'Priya', avatar_url: '' }
    mockSetBoardHealthStatus.mockResolvedValue({
      ...fakeBoard, health_status: 'off_track', effective_health_status: 'off_track', health_status_source: null,
      health_status_changed_at: '2026-11-14T10:00:00Z', health_status_changed_by: setter, health_status_note: 'late',
    })
    renderBoardPage({ ...fakeBoard, group: 4, group_name: 'Platform' })
    await user.click(screen.getByRole('button', { name: /^Health status/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for Sprint Board' })
    expect(within(dialog).getByText('No status set here or in a group above.')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: /Off track/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(mockSetBoardHealthStatus).toHaveBeenCalledWith(1, { status: 'off_track', note: null }))
    expect(mergeBoardState).toHaveBeenCalledWith({
      health_status: 'off_track', effective_health_status: 'off_track', health_status_source: null,
      health_status_changed_at: '2026-11-14T10:00:00Z', health_status_changed_by: setter, health_status_note: 'late',
    })
  })

  it('Confirm status clears the review cue from the response, with no socket event (#2244)', async () => {
    const user = userEvent.setup()
    const DAY = 24 * 60 * 60 * 1000
    const stale = {
      ...fakeBoard, health_status: 'at_risk', effective_health_status: 'at_risk',
      health_status_changed_at: new Date(Date.now() - 18 * DAY).toISOString(),
      health_review_days: 7, health_review_due_at: new Date(Date.now() - 11 * DAY).toISOString(),
    }
    const fresh = {
      ...stale, health_status_changed_at: new Date().toISOString(),
      health_review_due_at: new Date(Date.now() + 7 * DAY).toISOString(),
    }
    mockSetBoardHealthStatus.mockResolvedValue(fresh)
    // Stand in for the real context: merging a patch re-renders with it.
    let current: object = stale
    const { rerender } = renderBoardPage(stale)
    mergeBoardState.mockImplementation((patch: object) => {
      current = { ...current, ...patch }
      mockUseBoardContext.mockReturnValue(contextFor(current))
      rerender(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    })
    expect(document.querySelector('[data-health-review-cue]')).not.toBeNull()
    await user.click(screen.getByRole('button', { name: /^Health status/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for Sprint Board' })
    await user.click(within(dialog).getByRole('button', { name: 'Confirm status' }))
    await waitFor(() => expect(mockSetBoardHealthStatus).toHaveBeenCalledWith(1, { status: 'at_risk', note: null }))
    await waitFor(() => expect(document.querySelector('[data-health-review-cue]')).toBeNull())
  })

  it('opens the history from the board pill (#2242)', async () => {
    const user = userEvent.setup()
    mockGetBoardHealthHistory.mockResolvedValue({ results: [], has_more: false })
    renderBoardPage()
    await user.click(screen.getByRole('button', { name: /^Health status/ }))
    const dialog = await screen.findByRole('dialog', { name: 'Health status for Sprint Board' })
    await user.click(within(dialog).getByRole('button', { name: 'History' }))
    expect(await within(dialog).findByText(/No changes recorded yet/)).toBeInTheDocument()
    expect(mockGetBoardHealthHistory).toHaveBeenCalledWith(1)
  })

  it('at 600-639px the board header pill opens a popover and the star keeps its board-scope classes (#3253)', async () => {
    // Only the app-scope phone query matches: the board header must follow the 600px board scope, so
    // App.tsx's `phoneScope="board"` on the pill and the star's `max-[599px]:` classes are what is pinned here.
    const realMatchMedia = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 639px)', media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      const user = userEvent.setup()
      mockGetBoardHealthHistory.mockResolvedValue({ results: [], has_more: false })
      renderBoardPage()
      const star = screen.getByRole('button', { name: 'Star board' })
      expect(star.className).toContain('max-[599px]:')
      expect(star.className).not.toContain('max-sm:')
      await user.click(screen.getByRole('button', { name: /^Health status/ }))
      const dialog = await screen.findByRole('dialog', { name: 'Health status for Sprint Board' })
      expect(dialog.closest('[data-variant]')).toHaveAttribute('data-variant', 'popover')
      expect(document.querySelector('[data-variant="sheet"]')).toBeNull()
    } finally {
      window.matchMedia = realMatchMedia
    }
  })

  it('a merged board.updated changes the Row 1 pill', () => {
    const { rerender } = renderBoardPage()
    expect(screen.getByRole('button', { name: /^Health status/ })).toHaveAttribute('data-health-status', 'none')
    // BoardView merges board.updated into the context board (mergeBoardState).
    mockUseBoardContext.mockReturnValue(contextFor({
      ...fakeBoard, effective_health_status: 'off_track', health_status: 'off_track',
    }))
    rerender(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByRole('button', { name: /^Health status/ })).toHaveAttribute('data-health-status', 'off_track')
  })
})
