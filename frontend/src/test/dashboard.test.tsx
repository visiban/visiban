import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import Dashboard from '../pages/Dashboard'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA } from '../contexts/ShellNavContext'
import type { User } from '../types'

const mockNavigate = vi.fn()

vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return {
    ...actual,
    useNavigate: () => mockNavigate,
  }
})

// Live Home counts (#3186) the attention-counts mock answers with: board id -> counts (0, 0 unset).
const liveCounts = vi.hoisted(() => new Map<number, { stale: number; blocked: number }>())
vi.mock('../api/boards', () => ({
  getBoardAttentionCounts: vi.fn(async (ids: number[]) => ({
    computed_at: '2026-12-16T10:42:00Z',
    results: ids.map((id) => ({ board: id, ...(liveCounts.get(id) ?? { stale: 0, blocked: 0 }) })),
  })),
  // #2208 — the Rules switch's blockers and the delete confirm's impact read.
  getChildrenSettingBlockers: vi.fn().mockResolvedValue({ child_cards: 0, parent_cards: 0, default_of: [] }),
  getDefaultChildBoardOptions: vi.fn().mockResolvedValue({ boards: [] }),
  starBoard: vi.fn().mockResolvedValue(undefined),
  unstarBoard: vi.fn().mockResolvedValue(undefined),
  getBoardDeleteImpact: vi.fn().mockResolvedValue({ child_cards: 0, parent_boards: [], hidden_parent_boards: false, parent_cards: 0 }),
  // The import modal fetches the sample list on open (#1452); empty = gallery unavailable.
  listSampleBoards: vi.fn().mockResolvedValue([]),
  getSampleBoardFile: vi.fn(),
  listAllBoards: vi.fn(),
  createBoard: vi.fn(),
  deleteBoard: vi.fn(),
  importBoard: vi.fn(),
  previewTrelloImport: vi.fn(),
  confirmTrelloImport: vi.fn(),
  moveBoardToGroup: vi.fn(),
  getBoard: vi.fn(),
  listBoardTemplates: vi.fn().mockResolvedValue([]),
}))

// Home's My cards (#3138) and My checks (#3497) load on their own; empty lists keep them out of these tests' way.
vi.mock('../api/cards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/cards')>()),
  listMyCards: vi.fn().mockResolvedValue({ count: 0, results: [] }),
  listMyChecks: vi.fn().mockResolvedValue({ count: 0, results: [] }),
}))

vi.mock('../api/groups', () => ({
  listAllGroups: vi.fn(),
  createGroup: vi.fn(),
}))

vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0),
  listNotifications: vi.fn().mockResolvedValue([]),
  markAllRead: vi.fn(),
  markRead: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  getVersion: vi.fn().mockResolvedValue('0.3.0'),
  // ImportBoardModal reads the server's import limit (#3166); the default is fine here.
  getSiteConfig: vi.fn().mockResolvedValue({}),
}))

import { listAllBoards, listSampleBoards, getSampleBoardFile, deleteBoard, createBoard, importBoard, previewTrelloImport, confirmTrelloImport, moveBoardToGroup, getBoard } from '../api/boards'
import { listAllGroups, createGroup } from '../api/groups'
import { getPageActions } from '../utils/pageActions'
import type { TrelloImportPreview } from '../types'
import { flagsWrapper } from './instanceFlagsWrapper'
import { findFilledAlert } from './findAlert'
import { ToastProvider } from '../contexts/ToastContext'
import DemoWriteBlockedToast from '../components/Board/DemoWriteBlockedToast'

const mockListBoards = listAllBoards as ReturnType<typeof vi.fn>
const mockListGroups = listAllGroups as ReturnType<typeof vi.fn>
const mockDeleteBoard = deleteBoard as ReturnType<typeof vi.fn>
const mockCreateBoard = createBoard as ReturnType<typeof vi.fn>
const mockImportBoard = importBoard as ReturnType<typeof vi.fn>
const mockPreviewTrelloImport = previewTrelloImport as ReturnType<typeof vi.fn>
const mockConfirmTrelloImport = confirmTrelloImport as ReturnType<typeof vi.fn>

// Minimal valid preview fixture — mirrors trelloImport.test.tsx's makePreview(),
// trimmed to what Dashboard's Trello-import flow needs to reach "Create board".
function trelloPreview(): TrelloImportPreview {
  return {
    source: 'trello',
    file_sha256: 'sha-1',
    board: { name: 'Product Roadmap', description: '' },
    counts: {
      lists: 1, lists_archived: 0, cards: 1, cards_archived: 0, labels: 0, checklists: 0,
      checklist_items: 0, comments: 0, attachments: 0, members: 0,
    },
    result: { columns: 1, swimlanes: 1, labels: 0, cards: 1, cards_archived: 0, checklist_items: 0, comments: 0 },
    mapping: {
      columns: [{ trello_id: 'a', name: 'To Do', position: 0, card_count: 1, archived: false }],
      labels: [],
      swimlanes: [],
      default_swimlane: 'Unassigned',
    },
    members: { total: 0, matched: 0, unmatched: [] },
    options: { swimlane_label_ids: [], default_swimlane_name: 'Unassigned', include_archived_lists: false, add_matched_members: false },
    warnings: [],
    unmappable: [],
  }
}

const fakeUser: User = {
  id: 1,
  username: 'jdoe',
  email: 'j@example.com',
  first_name: 'Jane',
  last_name: 'Doe',
  avatar_url: '',
  display_name: 'Jane Doe',
  is_site_admin: false,
  must_change_password: false, must_change_username: false,
}

function renderDashboard() {
  return render(
    <MemoryRouter>
      <Dashboard user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
    </MemoryRouter>
  )
}

async function startDelete(user: ReturnType<typeof userEvent.setup>, name: string) {
  await openRowMenu(user, name)
  await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
}

async function openRowMenu(user: ReturnType<typeof userEvent.setup>, name: string) {
  await screen.findByText(name)
  await user.click(screen.getByRole('button', { name: `More actions for ${name}` }))
}

describe('Dashboard', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListBoards.mockResolvedValue([])
    mockListGroups.mockResolvedValue([])
    mockNavigate.mockReset()
  })

  const sprint = { id: 1, name: 'Sprint Board', description: 'Current sprint', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '' }

  it('renders the Groups and All boards sections once something exists', async () => {
    mockListBoards.mockResolvedValue([sprint])
    renderDashboard()
    expect(await screen.findByRole('heading', { name: 'All boards' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Your groups' })).toBeInTheDocument()
    expect(screen.getByTestId('groups-empty')).toHaveTextContent('No groups yet')
  })

  it('a user in a group with no boards gets the normal page, not the first-run state', async () => {
    mockListGroups.mockResolvedValue([{ id: 1, name: 'G', slug: 'g', parent: null, parent_name: null, owner: fakeUser, member_count: 1, board_count: 0, navigation_only: false } as never])
    renderDashboard()
    expect(await screen.findByTestId('boards-empty')).toHaveTextContent('No boards yet. Use New board, or Import one.')
    expect(screen.queryByText(/^Welcome to Visiban/)).not.toBeInTheDocument()
    expect(screen.getByText('G')).toBeInTheDocument()
  })

  it.each([
    ['listAllGroups rejects, boards ok (empty)', false],
    ['listAllBoards rejects, groups ok (empty)', true],
  ])('partial failure (%s): error + Retry show and no empty state masquerades as no data', async (_label, boardsFail) => {
    if (boardsFail) {
      mockListBoards.mockRejectedValueOnce(new Error('x'))
      mockListGroups.mockResolvedValue([])
    } else {
      mockListBoards.mockResolvedValue([])
      mockListGroups.mockRejectedValueOnce(new Error('x'))
    }
    renderDashboard()
    expect(await screen.findByTestId('dashboard-load-error')).toHaveTextContent(/^Failed to load (boards|groups)\.$/)
    expect(screen.getByTestId('dashboard-load-error')).toHaveClass('text-danger-on-tint') // #3583
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument()
    expect(screen.queryByTestId('boards-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('groups-empty')).not.toBeInTheDocument()
    expect(screen.queryByText(/^Welcome to Visiban/)).not.toBeInTheDocument()
  })

  it('first run: an h2 welcome that leads with joining a team, then the personal options (#2474)', async () => {
    renderDashboard()
    expect(await screen.findByRole('heading', { level: 2, name: 'Welcome to Visiban, Jane' })).toBeInTheDocument()
    const headings = screen.getAllByRole('heading').map((h) => h.textContent)
    expect(headings.indexOf('Waiting to join a team?')).toBeLessThan(headings.indexOf('Or start a board of your own'))
    expect(screen.getByRole('button', { name: 'I have an invite link' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create a board' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Import a board/ })).toBeInTheDocument()
    expect(screen.queryByTestId('groups-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('boards-empty')).not.toBeInTheDocument()
  })

  it('shows an error with Retry, not the onboarding or empty states, when loads fail, and Retry recovers', async () => {
    mockListBoards.mockRejectedValueOnce(new Error('x'))
    mockListGroups.mockRejectedValueOnce(new Error('x'))
    renderDashboard()
    expect(await screen.findByTestId('dashboard-load-error')).toHaveTextContent(/^Failed to load (boards|groups)\.$/)
    expect(screen.queryByText(/^Welcome to Visiban/)).not.toBeInTheDocument()
    expect(screen.queryByTestId('groups-empty')).not.toBeInTheDocument()
    expect(screen.queryByTestId('boards-empty')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/^Welcome to Visiban/)).toBeInTheDocument()
    // The alert stays mounted (#1435/#1437); only its text is cleared.
    expect(screen.getByTestId('dashboard-load-error')).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
  })

  it('keeps focus on Retry while retrying, labels it Retrying…, and moves focus to Groups on recovery (#1772)', async () => {
    mockListBoards.mockRejectedValueOnce(new Error('x'))
    mockListGroups.mockResolvedValue([])
    renderDashboard()
    const alert = await findFilledAlert()
    expect(alert).toHaveTextContent('Failed to load boards.')
    expect(alert).not.toHaveTextContent('refreshing')
    const retry = screen.getByRole('button', { name: 'Retry' })
    expect(retry).toHaveAttribute('aria-describedby', 'dashboard-load-error')
    expect(document.getElementById('dashboard-load-error')).toBe(alert)

    let resolveBoards: (b: unknown[]) => void = () => undefined
    mockListBoards.mockImplementationOnce(() => new Promise((r) => { resolveBoards = r }))
    retry.focus()
    await userEvent.keyboard('{Enter}')
    // Same element, still focused, inert with a progress label; the alert text is cleared while the round is in flight.
    const retrying = screen.getByRole('button', { name: 'Retrying…' })
    expect(retrying).toBe(retry)
    expect(retrying).toHaveAttribute('aria-disabled', 'true')
    expect(document.activeElement).toBe(retrying)
    expect(alert).toBeEmptyDOMElement()
    // A second activation while in flight starts no new round.
    await userEvent.keyboard('{Enter}')
    expect(mockListBoards).toHaveBeenCalledTimes(2)

    resolveBoards([])
    expect(await screen.findByText(/^Welcome to Visiban/)).toBeInTheDocument()
    expect(alert).toBeEmptyDOMElement()
    // Nothing is listed, so focus lands on the first-run heading rather than <body>.
    expect(document.activeElement).toBe(screen.getByRole('heading', { name: /^Welcome to Visiban/ }))
  })

  it('announces a repeat failure: clears the alert text while retrying, then writes it again (#487)', async () => {
    mockListBoards.mockRejectedValueOnce(new Error('x'))
    mockListGroups.mockResolvedValue([])
    renderDashboard()
    const alert = await findFilledAlert()
    expect(alert).toHaveTextContent('Failed to load boards.')
    const retry = screen.getByRole('button', { name: 'Retry' })

    let rejectBoards: (e: Error) => void = () => undefined
    mockListBoards.mockImplementationOnce(() => new Promise((_r, rej) => { rejectBoards = rej }))
    retry.focus()
    await userEvent.keyboard('{Enter}')
    // In flight: the text is gone (so the next write is a real change a screen reader announces),
    // the same button stays mounted and focused, and the slot itself stays mounted.
    const retrying = screen.getByRole('button', { name: 'Retrying…' })
    expect(retrying).toBe(retry)
    expect(document.activeElement).toBe(retry)
    expect(screen.getByRole('alert')).toBe(alert)
    expect(alert).toBeEmptyDOMElement()

    rejectBoards(new Error('y'))
    await waitFor(() => expect(alert).toHaveTextContent('Failed to load boards.'))
    const again = screen.getByRole('button', { name: 'Retry' })
    expect(again).toBe(retry)
    expect(again).not.toHaveAttribute('aria-disabled')
    expect(document.activeElement).toBe(retry)
    expect(screen.queryByText(/^Welcome to Visiban/)).not.toBeInTheDocument()
  })

  it('ignores a late rejection from the first load round after the retry succeeded (#487)', async () => {
    // Round 1: boards rejects at once (Retry appears) while groups is still pending.
    let rejectGroups1: (e: Error) => void = () => undefined
    mockListBoards.mockRejectedValueOnce(new Error('x'))
    mockListGroups.mockImplementationOnce(() => new Promise((_r, rej) => { rejectGroups1 = rej }))
    renderDashboard()
    // Round 2 (Retry): both succeed.
    mockListBoards.mockResolvedValueOnce([])
    mockListGroups.mockResolvedValueOnce([])
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/^Welcome to Visiban/)).toBeInTheDocument()

    // Round 1's groups fetch now rejects late; it must not resurrect the error or the Retry button.
    rejectGroups1(new Error('late'))
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.getByTestId('dashboard-load-error')).toBeEmptyDOMElement()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(screen.getByText(/^Welcome to Visiban/)).toBeInTheDocument()
  })

  it('ignores a late success from the first load round after the retry round loaded newer data (#487)', async () => {
    let resolveGroups1: (g: unknown[]) => void = () => undefined
    mockListBoards.mockRejectedValueOnce(new Error('x'))
    mockListGroups.mockImplementationOnce(() => new Promise((r) => { resolveGroups1 = r }))
    renderDashboard()
    mockListBoards.mockResolvedValueOnce([])
    mockListGroups.mockResolvedValueOnce([])
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    expect(await screen.findByText(/^Welcome to Visiban/)).toBeInTheDocument()
    resolveGroups1([{ id: 9, name: 'Stale Group', description: '', owner: fakeUser, parent: null, parent_name: null, member_count: 1, board_count: 0, subgroup_count: 0, created_at: '' }])
    await new Promise((r) => setTimeout(r, 0))
    expect(screen.queryByText('Stale Group')).not.toBeInTheDocument()
  })

  it('renders boards when available', async () => {
    mockListBoards.mockResolvedValue([sprint])
    renderDashboard()
    expect(await screen.findByText('Sprint Board')).toBeInTheDocument()
    expect(screen.getByText('Current sprint')).toBeInTheDocument()
  })

  it('lists every board the user can open, grouped boards included', async () => {
    mockListBoards.mockResolvedValue([
      { ...sprint, id: 1, name: 'Personal Board' },
      { ...sprint, id: 2, name: 'Group Board', description: '', group: 5, group_name: 'Eng' },
    ])
    renderDashboard()
    expect(await screen.findByText('Personal Board')).toBeInTheDocument()
    expect(screen.getByText('Group Board')).toBeInTheDocument()
  })

  it('puts Import then New board in the header, and neither in the page heading (#3024)', async () => {
    mockListBoards.mockResolvedValue([sprint])
    renderDashboard()
    const importButton = await screen.findByRole('button', { name: 'Import' })
    const banner = within(screen.getByRole('banner'))
    expect(banner.getByRole('button', { name: 'Import' })).toBe(importButton)
    const newBoard = banner.getByRole('button', { name: 'New board' })
    expect(importButton.compareDocumentPosition(newBoard) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // One Import at every width; only New board gives way to the floating button on phones.
    expect(screen.getAllByRole('button', { name: 'Import' })).toHaveLength(1)
    expect(importButton.className).not.toContain('max-sm:hidden')
    expect(newBoard.className).toContain('max-sm:hidden')
    const main = within(screen.getByRole('main'))
    expect(main.queryByRole('button', { name: 'Import' })).not.toBeInTheDocument()
  })

  it('first run has no header Import: onboarding keeps its own actions (#3024)', async () => {
    renderDashboard()
    await screen.findByRole('button', { name: /^Import a board/ })
    expect(within(screen.getByRole('banner')).queryByRole('button', { name: /^Import/ })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: /invite link/i })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /^Create a board/ })).toBeInTheDocument()
  })

  it('offers New group beside the Groups heading, and in the empty state (#3024)', async () => {
    mockListBoards.mockResolvedValue([sprint])
    renderDashboard()
    expect(await screen.findByRole('button', { name: 'Create a group' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'New group' })).not.toBeInTheDocument()
  })

  it('puts New group in the page heading, once, where the side column stacks under the boards (#3024)', async () => {
    const original = window.matchMedia
    window.matchMedia = ((query: string) => ({
      matches: query === '(max-width: 1023px)', media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia
    try {
      mockListBoards.mockResolvedValue([sprint])
      const user = userEvent.setup()
      renderDashboard()
      const button = await screen.findByRole('button', { name: 'New group' })
      expect(screen.getByRole('region', { name: 'Your groups' })).not.toContainElement(button)
      expect(screen.getAllByRole('button', { name: 'New group' })).toHaveLength(1)
      await user.click(button)
      expect(screen.getByRole('heading', { name: 'New group' })).toBeInTheDocument()
    } finally {
      window.matchMedia = original
    }
  })

  it('moves focus to New group once the first group replaces the empty state (#3024)', async () => {
    mockListBoards.mockResolvedValue([sprint])
    vi.mocked(createGroup).mockResolvedValue({ id: 3, name: 'Ops', slug: 'ops', parent: null, parent_name: null, owner: fakeUser, member_count: 1, board_count: 0, navigation_only: false } as never)
    const user = userEvent.setup()
    renderDashboard()
    await user.click(await screen.findByRole('button', { name: 'Create a group' }))
    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Ops')
    await user.click(screen.getByRole('button', { name: 'Create group' }))
    await screen.findByText('Ops created')
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.getByRole('button', { name: 'New group' })).toHaveFocus())
  })

  it('publishes its create actions for the command palette and withdraws them on unmount (#3024)', async () => {
    mockListBoards.mockResolvedValue([sprint])
    const { unmount } = renderDashboard()
    await screen.findByRole('button', { name: 'Import' })
    expect(getPageActions().map((a) => [a.label, a.disabledReason])).toEqual([
      ['New board', undefined], ['Import board', undefined], ['New group', undefined],
    ])
    act(() => getPageActions()[2].run())
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    // With a dialog open every command says why it cannot run.
    expect(getPageActions().map((a) => a.disabledReason)).toEqual(Array(3).fill('Close the open dialog first'))
    // A second command never stacks a dialog on an open one.
    act(() => { getPageActions()[0].run(); getPageActions()[1].run() })
    expect(screen.getAllByRole('dialog')).toHaveLength(1)
    await userEvent.setup().keyboard('{Escape}')
    await waitFor(() => expect(getPageActions().map((a) => a.disabledReason)).toEqual([undefined, undefined, undefined]))
    unmount()
    expect(getPageActions()).toEqual([])
  })

  it('keeps the empty live regions out of the layout but mounted (#3024)', async () => {
    mockListBoards.mockResolvedValue([sprint])
    renderDashboard()
    await screen.findByText('Sprint Board')
    const loadError = screen.getByTestId('dashboard-load-error')
    expect(loadError).toHaveClass('sr-only')
    expect(loadError.parentElement).toHaveClass('sr-only')
    expect(screen.getByTestId('dashboard-action-error')).toHaveClass('sr-only')
  })

  it('gives the live regions their text classes when they fill (#3024)', async () => {
    mockListBoards.mockRejectedValue(new Error('down'))
    renderDashboard()
    const loadError = screen.getByTestId('dashboard-load-error')
    await waitFor(() => expect(loadError).toHaveTextContent('Failed to load boards.'))
    expect(loadError).not.toHaveClass('sr-only')
    expect(loadError.parentElement).not.toHaveClass('sr-only')
    // A failed load keeps New group beside the Groups heading, and Import in the header.
    expect(await screen.findByRole('button', { name: 'New group' })).toBeInTheDocument()
    expect(within(screen.getByRole('banner')).getByRole('button', { name: 'Import' })).toBeInTheDocument()
  })

  it('clamps a description to one line and keeps the full text available (#3024)', async () => {
    mockListBoards.mockResolvedValue([sprint])
    renderDashboard()
    const description = await screen.findByText('Current sprint')
    expect(description).toHaveAttribute('title', 'Current sprint')
    expect(description.className).toContain('[@media(pointer:fine)]:line-clamp-1')
    expect(description.className).toContain('group-focus-visible/name:line-clamp-none')
    expect(description.closest('button')?.className).toContain('group/name')
  })

  it('opens create board modal on new board click', async () => {
    const user = userEvent.setup()
    renderDashboard()
    await screen.findAllByRole('button', { name: 'New board' })
    await user.click(screen.getAllByRole('button', { name: 'New board' })[0])
    expect(screen.getByText('New Board')).toBeInTheDocument()
  })

  it('opens import modal on import click', async () => {
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByRole('button', { name: /^Import/ })
    await user.click(screen.getByRole('button', { name: /^Import/ }))
    expect(screen.getByText('Import Board')).toBeInTheDocument()
  })

  it('switches from the import modal to the Trello import wizard', async () => {
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByRole('button', { name: /^Import/ })
    await user.click(screen.getByRole('button', { name: /^Import/ }))
    await user.click(screen.getByRole('button', { name: 'Import a Trello export' }))
    expect(screen.queryByText('Import Board')).not.toBeInTheDocument()
    expect(screen.getByText('Import from Trello')).toBeInTheDocument()
    expect(screen.getByText('Step 1 of 2 · Choose file')).toBeInTheDocument()
  })

  it('opens create group modal on new group click', async () => {
    mockListBoards.mockResolvedValue([sprint])
    const user = userEvent.setup()
    renderDashboard()
    await user.click(await screen.findByRole('button', { name: 'Create a group' }))
    expect(screen.getByRole('heading', { name: 'New group' })).toBeInTheDocument()
  })

  it('hides delete from a non-owner and shows it to an all-content user (#2034)', async () => {
    mockListBoards.mockResolvedValue([{ ...sprint, name: 'Other Board', owner: { ...fakeUser, id: 99 } }])
    const user = userEvent.setup()
    const { unmount } = renderDashboard()
    await screen.findByText('Other Board')
    await user.click(screen.getByRole('button', { name: 'More actions for Other Board' }))
    expect(screen.getByRole('menuitem', { name: 'Move to group' })).toBeInTheDocument()
    expect(screen.queryByRole('menuitem', { name: 'Delete' })).not.toBeInTheDocument()
    unmount()
    render(
      <MemoryRouter>
        <Dashboard user={{ ...fakeUser, can_access_all_content: true }} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
      </MemoryRouter>
    )
    await screen.findByText('Other Board')
    await user.click(screen.getByRole('button', { name: 'More actions for Other Board' }))
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument()
  })

  it('shows the delete confirmation from the row menu', async () => {
    mockListBoards.mockResolvedValue([sprint])
    const user = userEvent.setup()
    renderDashboard()
    await openRowMenu(user, 'Sprint Board')
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }))
    expect(screen.getByText('Delete board?')).toBeInTheDocument()
  })

  it('opens Move to group from the row menu', async () => {
    mockListBoards.mockResolvedValue([sprint])
    const user = userEvent.setup()
    renderDashboard()
    await openRowMenu(user, 'Sprint Board')
    await user.click(screen.getByRole('menuitem', { name: 'Move to group' }))
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it.each([
    ['drops the row when the moved board is no longer found', 404, false],
    ['keeps the row when the moved board can still be read', null, true],
    ['keeps the row when the check fails for another reason', 500, true],
  ])('after a move to Personal, %s', async (_name, status, kept) => {
    const grouped = { ...sprint, name: 'Team Board', owner: { ...fakeUser, id: 99 }, group: 1, group_name: 'Engineering' }
    const moved = { ...grouped, group: null, group_name: null }
    mockListBoards.mockResolvedValue([grouped])
    mockListGroups.mockResolvedValue([
      { id: 1, name: 'Engineering', owner: fakeUser, parent: null, parent_name: null, member_count: 1, board_count: 1, subgroup_count: 0, created_at: '', navigation_only: false, can_place_boards: true },
    ])
    vi.mocked(moveBoardToGroup).mockResolvedValue(moved as never)
    if (status === null) vi.mocked(getBoard).mockResolvedValue(moved as never)
    else vi.mocked(getBoard).mockRejectedValue(Object.assign(new Error('x'), { isAxiosError: true, response: { status } }))
    const user = userEvent.setup()
    renderDashboard()
    await openRowMenu(user, 'Team Board')
    await user.click(screen.getByRole('menuitem', { name: 'Move to group' }))
    await user.click(await screen.findByRole('radio', { name: /Personal/ }))
    await user.click(screen.getByRole('button', { name: 'Move' }))
    await waitFor(() => expect(getBoard).toHaveBeenCalledWith(1))
    await waitFor(() => expect(screen.queryByRole('button', { name: 'More actions for Team Board' }) !== null).toBe(kept))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    if (!kept) await waitFor(() => expect(document.body).not.toHaveFocus())
  })

  it('renders groups when available', async () => {
    mockListGroups.mockResolvedValue([
      { id: 1, name: 'Engineering', owner: fakeUser, parent: null, parent_name: null, member_count: 3, board_count: 2, subgroup_count: 0, created_at: '', navigation_only: false },
    ])
    renderDashboard()
    expect(await screen.findByText('Engineering')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^Engineering/ })).toHaveAttribute('href', '/groups/1')
  })

  describe('join group modal — token extraction', () => {
    // The "Join a group with an invite link" button is rendered by OnboardingEmptyState,
    // which is only shown when both boards and groups lists are empty (the default mock state).

    it('navigates to /join/<token> when a full invite URL is pasted', async () => {
      const user = userEvent.setup({ delay: null })
      renderDashboard()

      // Wait for the empty-state to appear, then open the join modal
      await screen.findByRole('button', { name: 'I have an invite link' })
      await user.click(screen.getByRole('button', { name: 'I have an invite link' }))

      // The modal should now be open
      expect(screen.getByText('Join a group')).toBeInTheDocument()

      // Paste a full invite URL — the handler must strip everything before /join/.
      // Use paste (one state update) instead of type (one per char) — typing 31 chars
      // exceeds the 5000ms test timeout in CI.
      const input = screen.getByLabelText('Invite link or token')
      input.focus()
      await user.paste('https://example.com/join/abc123')

      await user.click(screen.getByRole('button', { name: 'Join' }))

      expect(mockNavigate).toHaveBeenCalledWith('/join/abc123')
    })

    it('navigates to /join/<token> when a bare token is pasted', async () => {
      const user = userEvent.setup({ delay: null })
      renderDashboard()

      await screen.findByRole('button', { name: 'I have an invite link' })
      await user.click(screen.getByRole('button', { name: 'I have an invite link' }))

      expect(screen.getByText('Join a group')).toBeInTheDocument()

      const input = screen.getByPlaceholderText(/https:.*\/join\/abc123 or abc123/i)
      input.focus()
      await user.paste('xyz789')

      await user.click(screen.getByRole('button', { name: 'Join' }))

      expect(mockNavigate).toHaveBeenCalledWith('/join/xyz789')
    })
  })
})

describe('Dashboard — hosted demo (#1179)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListBoards.mockResolvedValue([])
    mockListGroups.mockResolvedValue([])
  })

  it('+ New board and Import are aria-disabled with the fixed-lead reason', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter>
        <Dashboard user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
      </MemoryRouter>,
      { wrapper: flagsWrapper({ demo_mode: true }) }
    )
    const newBoard = await screen.findByRole('button', { name: /^New board\./ })
    expect(newBoard).toHaveAttribute('aria-disabled', 'true')
    expect(newBoard).toHaveAttribute('title', "This is a shared demo — boards can't be created here.")
    const importBtn = screen.getByRole('button', { name: /^Import a board\./ })
    expect(importBtn).toHaveAttribute('aria-disabled', 'true')
    expect(importBtn).toHaveAttribute('title', "This is a shared demo — boards can't be imported here.")
    await user.click(newBoard)
    await user.click(importBtn)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('Dashboard — a disabled demo control explains itself on activation (#3660)', () => {
  const renderDemo = (demo: boolean) => render(
    <MemoryRouter>
      <ToastProvider><DemoWriteBlockedToast /><Dashboard user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} /></ToastProvider>
    </MemoryRouter>,
    { wrapper: flagsWrapper({ demo_mode: demo }) }
  )
  beforeEach(() => {
    vi.clearAllMocks()
    mockListBoards.mockResolvedValue([])
    mockListGroups.mockResolvedValue([])
  })

  it('first-run Import and Create a board show the demo toast, no dialog; repeat taps leave one toast', async () => {
    const user = userEvent.setup()
    renderDemo(true)
    await user.click(await screen.findByRole('button', { name: /^Import a board/ }))
    expect(await screen.findByTestId('demo-write-blocked-toast')).toHaveTextContent("boards can't be imported here")
    await user.click(screen.getByRole('button', { name: /^Import a board/ }))
    expect(screen.getAllByTestId('demo-write-blocked-toast')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: /^Create a board/ }))
    expect(await screen.findByTestId('demo-write-blocked-toast')).toHaveTextContent("boards can't be created here")
    expect(screen.getAllByTestId('demo-write-blocked-toast')).toHaveLength(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('New board and New group show their reasons in the toast', async () => {
    mockListBoards.mockResolvedValue([{ id: 1, name: 'Alpha', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, is_starred: false, created_at: '', updated_at: '' } as never])
    mockListGroups.mockResolvedValue([{ id: 1, name: 'G', slug: 'g', parent: null, parent_name: null, owner: fakeUser, member_count: 1, board_count: 0, navigation_only: false } as never])
    const user = userEvent.setup()
    renderDemo(true)
    await user.click((await screen.findAllByRole('button', { name: /^New board\./ }))[0])
    expect(await screen.findByTestId('demo-write-blocked-toast')).toHaveTextContent("boards can't be created here")
    await user.click(screen.getByRole('button', { name: /^New group\./ }))
    expect(await screen.findByTestId('demo-write-blocked-toast')).toHaveTextContent("groups can't be created here")
    expect(screen.getAllByTestId('demo-write-blocked-toast')).toHaveLength(1)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('outside the demo Import opens the dialog and shows no toast', async () => {
    const user = userEvent.setup()
    renderDemo(false)
    await user.click(await screen.findByRole('button', { name: /^Import a board/ }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
    expect(screen.queryByTestId('demo-write-blocked-toast')).not.toBeInTheDocument()
  })
})

// #1289 — archived cards cascade with the board, so they must gate typed-name
// confirmation exactly like active cards, and the dialog must name them.
describe('Dashboard — delete confirmation and archived cards (#1289)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListGroups.mockResolvedValue([])
  })

  async function openDeleteDialog(card_count: number, archived_card_count: number, withSibling = false) {
    mockListBoards.mockResolvedValue([
      ...(withSibling ? [{ id: 2, name: 'Other Board', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '' }] : []),
      { id: 1, name: 'Sprint Board', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, card_count, archived_card_count, created_at: '', updated_at: '' },
    ])
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByText('Sprint Board')
    await startDelete(user, 'Sprint Board')
    return { user, dialog: screen.getByRole('dialog', { name: 'Delete board?' }) }
  }

  it('requires typed confirmation for a board holding only archived cards', async () => {
    const { user, dialog } = await openDeleteDialog(0, 500)
    expect(dialog).toHaveTextContent('This board has 500 archived cards. Type the board name to confirm deletion.')
    const deleteButton = screen.getByRole('button', { name: 'Delete' })
    expect(deleteButton).toBeDisabled()
    await user.type(screen.getByLabelText('Type "Sprint Board" to confirm deletion'), 'Sprint Board')
    expect(deleteButton).toBeEnabled()
  })

  it('names both active and archived cards when the board has both', async () => {
    const { dialog } = await openDeleteDialog(1, 3)
    expect(dialog).toHaveTextContent('This board has 1 card and 3 archived cards. Type the board name to confirm deletion.')
  })

  it('moves focus to the All boards section after a confirmed delete, not <body> (#2204)', async () => {
    mockDeleteBoard.mockResolvedValue(undefined)
    const { user } = await openDeleteDialog(0, 0, true)
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(document.activeElement).toBe(screen.getByRole('region', { name: 'All boards' }))
  })

  it('mentions archived cards and allows single-click delete for an empty board', async () => {
    const { dialog } = await openDeleteDialog(0, 0)
    expect(dialog).toHaveTextContent('all its data, including archived cards, will be permanently deleted')
    expect(screen.queryByPlaceholderText('Type "Sprint Board" to confirm')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Delete' })).toBeEnabled()
  })
})

// #1374 — floating promises: initial load and delete failures must surface an
// error instead of failing silently, and a failed delete must not leave a
// board permanently missing from the list.
describe('Dashboard — rejection paths (#1374)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('shows an error when the initial board load fails', async () => {
    mockListBoards.mockRejectedValue(new Error('network error'))
    mockListGroups.mockResolvedValue([])
    renderDashboard()
    expect(await screen.findByTestId('dashboard-load-error')).toHaveTextContent(
      'Failed to load boards.'
    )
  })

  it('shows an error when the initial group load fails', async () => {
    mockListBoards.mockResolvedValue([])
    mockListGroups.mockRejectedValue(new Error('network error'))
    renderDashboard()
    expect(await screen.findByTestId('dashboard-load-error')).toHaveTextContent(
      'Failed to load groups.'
    )
  })

  it('reconciles with the server and shows an error when deleting a board fails', async () => {
    const board = { id: 1, name: 'Sprint Board', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '' }
    mockListBoards.mockResolvedValueOnce([board])
    mockListGroups.mockResolvedValue([])
    mockDeleteBoard.mockRejectedValue(new Error('server error'))
    // Refetch after the failed delete finds the board is still there.
    mockListBoards.mockResolvedValueOnce([board])

    const user = userEvent.setup()
    renderDashboard()
    await screen.findByText('Sprint Board')
    await startDelete(user, 'Sprint Board')
    await user.click(screen.getByRole('button', { name: 'Delete' }))

    // Board reappears after the reconciling refetch, and the error is shown.
    expect(await screen.findByText('Sprint Board')).toBeInTheDocument()
    expect(await screen.findByTestId('dashboard-action-error')).toHaveTextContent(
      'Failed to delete the board. Please try again.'
    )
    expect(screen.getByTestId('dashboard-action-error')).toHaveClass('text-danger-on-tint') // #3583
  })

  it('re-inserts the failed board when both the delete and the reconciling refetch fail', async () => {
    const board = { id: 1, name: 'Sprint Board', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '' }
    mockListBoards.mockResolvedValueOnce([board])
    mockListGroups.mockResolvedValue([])
    mockDeleteBoard.mockRejectedValue(new Error('server error'))
    // The reconciling refetch also fails.
    mockListBoards.mockRejectedValueOnce(new Error('network error'))

    const user = userEvent.setup()
    renderDashboard()
    await screen.findByText('Sprint Board')
    await startDelete(user, 'Sprint Board')
    await user.click(screen.getByRole('button', { name: 'Delete' }))

    // The board is re-inserted by id rather than left missing.
    expect(await screen.findByText('Sprint Board')).toBeInTheDocument()
    expect(await screen.findByTestId('dashboard-action-error')).toHaveTextContent(
      'Failed to delete the board. Please try again.'
    )
  })

  // #1385 — the double-failure rollback must reconcile by board id, not restore
  // a whole-list snapshot that would clobber a concurrent successful mutation.
  it('keeps a concurrent successful delete of another board when the double-failure rollback runs (#1385)', async () => {
    const mk = (id: number, name: string) => ({ id, name, description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '' })
    mockListBoards.mockResolvedValueOnce([mk(1, 'Board Alpha'), mk(2, 'Board Beta')])
    mockListGroups.mockResolvedValue([])
    let rejectA: (e: Error) => void = () => undefined
    mockDeleteBoard.mockImplementation((id: number) =>
      id === 1 ? new Promise((_, reject) => { rejectA = reject }) : Promise.resolve()
    )
    // The reconciling refetch for the failed delete also fails.
    mockListBoards.mockRejectedValueOnce(new Error('network error'))

    const user = userEvent.setup()
    renderDashboard()
    await screen.findByText('Board Alpha')

    // Start deleting A (stays in flight), then delete B successfully.
    await startDelete(user, 'Board Alpha')
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await startDelete(user, 'Board Beta')
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Board Beta')).not.toBeInTheDocument())

    rejectA(new Error('server error'))

    expect(await screen.findByTestId('dashboard-action-error')).toHaveTextContent(
      'Failed to delete the board. Please try again.'
    )
    expect(screen.getByText('Board Alpha')).toBeInTheDocument()
    expect(screen.queryByText('Board Beta')).not.toBeInTheDocument()
  })

  // #1385 — if the failed board is already back in the list when the rollback
  // runs (a duplicate/partial reconcile), the re-insert must be a no-op.
  it('does not duplicate the failed board when it is already back in the list at rollback (#1385)', async () => {
    const mk = (id: number, name: string) => ({ id, name, description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '' })
    mockListBoards.mockResolvedValueOnce([mk(1, 'Board Alpha')])
    mockListGroups.mockResolvedValue([])
    let rejectA: (e: Error) => void = () => undefined
    mockDeleteBoard.mockImplementation(() => new Promise((_, reject) => { rejectA = reject }))
    // The reconciling refetch fails, so only the id-based re-insert runs.
    mockListBoards.mockRejectedValueOnce(new Error('network error'))
    // A create resolves with the same id while the delete is in flight,
    // putting the board back in the list before the rollback runs.
    mockCreateBoard.mockResolvedValue(mk(1, 'Board Alpha'))

    const user = userEvent.setup()
    renderDashboard()
    await screen.findByText('Board Alpha')
    await startDelete(user, 'Board Alpha')
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(screen.queryByText('Board Alpha')).not.toBeInTheDocument())

    await user.click(screen.getAllByRole('button', { name: 'New board' })[0])
    await user.type(screen.getByPlaceholderText(/e.g. Q3 Pipeline/), 'Board Alpha')
    await user.click(screen.getByRole('button', { name: 'Create Board' }))
    await screen.findByText('Board Alpha')

    rejectA(new Error('server error'))
    expect(await screen.findByTestId('dashboard-action-error')).toHaveTextContent(
      'Failed to delete the board. Please try again.'
    )
    expect(screen.getAllByText('Board Alpha')).toHaveLength(1)
  })
})

// #1374 — navigate(...) after create/import/Trello-import was wrapped in void
// to silence the floating-promise lint rule. These exercise the actual
// navigation target so a wrong path still fails loudly.
describe('Dashboard — navigates to the new board after create/import (#1374)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListBoards.mockResolvedValue([])
    mockListGroups.mockResolvedValue([])
    mockNavigate.mockReset()
  })

  it('navigates to the new board after a successful create', async () => {
    const user = userEvent.setup()
    mockCreateBoard.mockResolvedValue({
      id: 42, name: 'New Board', description: '', owner: fakeUser,
      group: null, group_name: null, member_count: 1, created_at: '', updated_at: '',
    })
    renderDashboard()
    await screen.findAllByRole('button', { name: 'New board' })
    await user.click(screen.getAllByRole('button', { name: 'New board' })[0])
    await user.type(screen.getByPlaceholderText(/e.g. Q3 Pipeline/), 'New Board')
    await user.click(screen.getByRole('button', { name: 'Create Board' }))
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/boards/42'))
  })

  it('navigates to the new board after a successful import', async () => {
    const user = userEvent.setup()
    mockImportBoard.mockResolvedValue({
      id: 55, name: 'Imported Board', description: '', owner: fakeUser,
      group: null, group_name: null, member_count: 1, created_at: '', updated_at: '',
    })
    renderDashboard()
    await screen.findByRole('button', { name: /^Import/ })
    await user.click(screen.getByRole('button', { name: /^Import/ }))
    const dialog = await screen.findByRole('dialog')
    const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(fileInput, new File(['{}'], 'board.json', { type: 'application/json' }))
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/boards/55'))
  })

  // #1526: a CSV import that only raised warnings (nothing skipped) must still
  // hand its summary to the board page; hasImportSkips guards this seam.
  it('forwards a warnings-only import summary to the board', async () => {
    const user = userEvent.setup()
    const importSummary = {
      options_applied: { labels: true, cards: true, comments: true, checklist: true, history: true },
      skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0 },
      warnings: ["Skipped column 'X': the field name is empty."],
    }
    mockImportBoard.mockResolvedValue({
      id: 58, name: 'Imported Board', description: '', owner: fakeUser,
      group: null, group_name: null, member_count: 1, created_at: '', updated_at: '',
      import_summary: importSummary,
    })
    renderDashboard()
    await screen.findByRole('button', { name: /^Import/ })
    await user.click(screen.getByRole('button', { name: /^Import/ }))
    const dialog = await screen.findByRole('dialog')
    const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(fileInput, new File(['{}'], 'board.json', { type: 'application/json' }))
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/boards/58', { state: { importSummary } }),
    )
  })

  // #2198: a sample's demo1-demo5 assignees never match, so a sample import must
  // not hand the board an unmatched-assignee notice; a user's file still does.
  it.each([
    ['a sample', true, 0],
    ['a user file', false, 96],
  ])('%s import forwards the unmatched-assignee count as %s (#2198)', async (_label, viaSample, expected) => {
    const user = userEvent.setup()
    const importSummary = {
      options_applied: { labels: true, cards: true, comments: true, checklist: true, history: true },
      skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0, assignees: 96 },
    }
    mockImportBoard.mockResolvedValue({
      id: 59, name: 'Imported Board', description: '', owner: fakeUser,
      group: null, group_name: null, member_count: 1, created_at: '', updated_at: '',
      import_summary: importSummary,
    })
    if (viaSample) {
      ;(listSampleBoards as ReturnType<typeof vi.fn>).mockResolvedValueOnce([{
        id: 'simple_kanban', title: 'Team Board', description: 'd', swimlane_theme: 'team',
        card_count: 10, includes: [], order: 1, schema_version: 2, date_anchor: '2026-03-15', child_sample_id: null, recipe: null,
      }])
      ;(getSampleBoardFile as ReturnType<typeof vi.fn>).mockResolvedValueOnce(new Blob(['{}'], { type: 'application/json' }))
    }
    renderDashboard()
    await screen.findByRole('button', { name: /^Import/ })
    await user.click(screen.getByRole('button', { name: /^Import/ }))
    const dialog = await screen.findByRole('dialog')
    if (viaSample) {
      await user.click(await within(dialog).findByRole('button', { name: /^Use this sample: / }))
      await within(dialog).findByText(/From sample:/)
    } else {
      const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement
      await user.upload(fileInput, new File(['{}'], 'board.json', { type: 'application/json' }))
    }
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(mockNavigate).toHaveBeenCalled())
    const [, state] = mockNavigate.mock.calls[mockNavigate.mock.calls.length - 1] as [string, { state?: { importSummary: typeof importSummary } }?]
    if (expected === 0) expect(state).toBeUndefined()
    else expect(state?.state?.importSummary.skipped.assignees).toBe(expected)
  })

  // #119: unchecking an Include option sends it, and a non-empty skip
  // summary is handed to the board page in the navigation state.
  it('sends import options and forwards the skip summary to the board', async () => {
    const user = userEvent.setup()
    const importSummary = {
      options_applied: { labels: true, cards: false, comments: false, checklist: false, history: false },
      skipped: { cards: 2, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0 },
    }
    mockImportBoard.mockResolvedValue({
      id: 57, name: 'Imported Board', description: '', owner: fakeUser,
      group: null, group_name: null, member_count: 1, created_at: '', updated_at: '',
      import_summary: importSummary,
    })
    renderDashboard()
    await screen.findByRole('button', { name: /^Import/ })
    await user.click(screen.getByRole('button', { name: /^Import/ }))
    const dialog = await screen.findByRole('dialog')
    const fileInput = dialog.querySelector('input[type="file"]') as HTMLInputElement
    const file = new File(['{}'], 'board.json', { type: 'application/json' })
    await user.upload(fileInput, file)
    await user.click(within(dialog).getByRole('checkbox', { name: 'Cards' }))
    await user.click(within(dialog).getByRole('button', { name: 'Import' }))
    await waitFor(() =>
      expect(mockNavigate).toHaveBeenCalledWith('/boards/57', { state: { importSummary } }),
    )
    expect(mockImportBoard).toHaveBeenCalledWith(file, undefined, undefined, {
      labels: true, cards: false, comments: false, checklist: false, history: false,
    })
  })

  it('navigates to the new board after a successful Trello import', async () => {
    const user = userEvent.setup()
    mockPreviewTrelloImport.mockResolvedValue(trelloPreview())
    mockConfirmTrelloImport.mockResolvedValue({ board: { id: 77, name: 'Product Roadmap' }, summary: {} })
    renderDashboard()
    await screen.findByRole('button', { name: /^Import/ })
    await user.click(screen.getByRole('button', { name: /^Import/ }))
    await user.click(screen.getByRole('button', { name: 'Import a Trello export' }))
    await screen.findByText('Import from Trello')

    const fileInput = document.getElementById('trello-file') as HTMLInputElement
    await user.upload(fileInput, new File(['{"lists":[],"cards":[]}'], 'board.json', { type: 'application/json' }))
    await user.click(screen.getByRole('button', { name: 'Continue' }))
    await screen.findByText('Step 2 of 2 · Review and configure')

    await user.click(screen.getByRole('button', { name: 'Create board' }))
    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith('/boards/77'))
  })
})


describe('Dashboard — hosted demo, group and star controls (#2474 AC8)', () => {
  const starBoardFixture = { id: 1, name: 'Alpha', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, is_starred: false, created_at: '', updated_at: '' }
  beforeEach(() => {
    vi.clearAllMocks()
    mockListBoards.mockResolvedValue([starBoardFixture])
    mockListGroups.mockResolvedValue([{ id: 1, name: 'G', slug: 'g', parent: null, parent_name: null, owner: fakeUser, member_count: 1, board_count: 0, navigation_only: false } as never])
  })

  it('in demo mode the empty Groups state button and the published commands carry the reason (#3024)', async () => {
    mockListGroups.mockResolvedValue([])
    const user = userEvent.setup()
    render(
      <MemoryRouter><Dashboard user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} /></MemoryRouter>,
      { wrapper: flagsWrapper({ demo_mode: true }) }
    )
    const create = await screen.findByRole('button', { name: "Create a group. This is a shared demo — groups can't be created here." })
    expect(create).toHaveAttribute('aria-disabled', 'true')
    await user.click(create)
    expect(getPageActions().map((a) => a.disabledReason)).toEqual([
      "This is a shared demo — boards can't be created here.",
      "This is a shared demo — boards can't be imported here.",
      "This is a shared demo — groups can't be created here.",
    ])
    act(() => getPageActions().forEach((a) => a.run()))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('in demo mode New group and the Home star are aria-disabled with their reasons and do nothing', async () => {
    const user = userEvent.setup()
    render(
      <MemoryRouter><Dashboard user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} /></MemoryRouter>,
      { wrapper: flagsWrapper({ demo_mode: true }) }
    )
    const newGroup = await screen.findByRole('button', { name: /^New group\./ })
    expect(newGroup).toHaveAttribute('aria-disabled', 'true')
    expect(newGroup).toHaveAttribute('title', "This is a shared demo — groups can't be created here.")
    const star = screen.getByRole('button', { name: /^Star Alpha\./ })
    expect(star).toHaveAttribute('aria-disabled', 'true')
    expect(star).toHaveAttribute('title', "This is a shared demo — boards can't be starred here.")
    await user.click(newGroup)
    await user.click(star)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    const { starBoard } = await import('../api/boards')
    expect(starBoard).not.toHaveBeenCalled()
  })

  it('outside demo mode New group opens its modal and the star toggles', async () => {
    const user = userEvent.setup()
    renderDashboard()
    const star = await screen.findByRole('button', { name: 'Star Alpha' })
    expect(star).not.toHaveAttribute('aria-disabled')
    await user.click(star)
    const { starBoard } = await import('../api/boards')
    expect(starBoard).toHaveBeenCalledWith(1)
    await user.click(screen.getByRole('button', { name: 'New group' }))
    expect(await screen.findByRole('dialog')).toBeInTheDocument()
  })
})

describe('Dashboard — tells the shell about board changes (#2473)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListGroups.mockResolvedValue([])
  })

  function renderWithShell(shell: Partial<typeof EMPTY_SHELL_NAV_DATA>) {
    return render(
      <ShellNavDataContext.Provider value={{ ...EMPTY_SHELL_NAV_DATA, ...shell }}>
        <MemoryRouter><Dashboard user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} /></MemoryRouter>
      </ShellNavDataContext.Provider>
    )
  }

  it('adds a created board to the shell nav data', async () => {
    const user = userEvent.setup()
    const addBoard = vi.fn()
    mockListBoards.mockResolvedValue([])
    const created = { id: 42, name: 'New Board', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '' }
    mockCreateBoard.mockResolvedValue(created)
    renderWithShell({ addBoard })
    await screen.findAllByRole('button', { name: 'New board' })
    await user.click(screen.getAllByRole('button', { name: 'New board' })[0])
    await user.type(screen.getByPlaceholderText(/e.g. Q3 Pipeline/), 'New Board')
    await user.click(screen.getByRole('button', { name: 'Create Board' }))
    await waitFor(() => expect(addBoard).toHaveBeenCalledWith(created))
  })

  // #970: on for a first board, off once the person has one.
  it.each([[0, true], [1, false]])('with %i boards, Add three example cards starts checked: %s', async (count, checked) => {
    const user = userEvent.setup()
    const row = { id: 1, name: 'Sprint Board', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, card_count: 2, archived_card_count: 0, created_at: '', updated_at: '' }
    mockListBoards.mockResolvedValue(count ? [row] : [])
    mockCreateBoard.mockResolvedValue({ ...row, id: 42 })
    renderWithShell({ addBoard: vi.fn() })
    if (count) await screen.findAllByText('Sprint Board')
    else await screen.findByRole('button', { name: 'Create a board' })
    await user.click(screen.getAllByRole('button', { name: 'New board' })[0])
    expect((screen.getByRole('checkbox', { name: 'Add three example cards' }) as HTMLInputElement).checked).toBe(checked)
  })

  it('removes a deleted board from the shell nav data', async () => {
    const user = userEvent.setup()
    const removeBoard = vi.fn()
    mockListBoards.mockResolvedValue([{ id: 1, name: 'Sprint Board', description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, card_count: 2, archived_card_count: 0, created_at: '', updated_at: '' }])
    mockDeleteBoard.mockResolvedValue(undefined)
    renderWithShell({ removeBoard })
    await startDelete(user, 'Sprint Board')
    await user.type(screen.getByPlaceholderText('Type "Sprint Board" to confirm'), 'Sprint Board')
    await user.click(screen.getByRole('button', { name: 'Delete' }))
    await waitFor(() => expect(removeBoard).toHaveBeenCalledWith(1))
  })
})

describe('Dashboard — phones and tablets (#3040)', () => {
  const originalMatchMedia = window.matchMedia
  const viewport = (width: number) => {
    window.matchMedia = ((query: string) => ({
      matches: width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? -1),
      media: query, addEventListener: () => {}, removeEventListener: () => {},
    })) as unknown as typeof window.matchMedia
  }
  const board = (id: number, extra: Record<string, unknown> = {}) => ({
    id, name: `Board ${id}`, description: '', owner: fakeUser, group: null, group_name: null, member_count: 1, created_at: '', updated_at: '', ...extra,
  })
  const flagged = (id: number) => { liveCounts.set(id, { stale: id, blocked: 1 }); return board(id) }
  const group = { id: 1, name: 'G', slug: 'g', parent: null, parent_name: null, owner: fakeUser, member_count: 1, board_count: 0, navigation_only: false } as never

  beforeEach(() => {
    vi.clearAllMocks()
    liveCounts.clear()
    mockListGroups.mockResolvedValue([group])
    window.matchMedia = originalMatchMedia
  })
  afterEach(() => { window.matchMedia = originalMatchMedia })

  const precedes = (a: HTMLElement, b: HTMLElement) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING)
  const attentionRows = () => within(screen.getByRole('region', { name: 'Needs attention' })).getAllByRole('listitem')

  it.each([
    ['stacked', 768, true],
    ['two columns', 1280, false],
  ])('places Needs attention for the %s layout', async (_label, width, aboveBoards) => {
    viewport(width)
    mockListBoards.mockResolvedValue([flagged(1)])
    renderDashboard()
    const attention = await screen.findByRole('region', { name: 'Needs attention' })
    const boards = screen.getByRole('region', { name: 'All boards' })
    const groups = screen.getByRole('region', { name: 'Your groups' })
    expect(precedes(attention, boards)).toBe(aboveBoards)
    expect(precedes(boards, groups)).toBe(true)
    expect(screen.getAllByRole('region', { name: 'Needs attention' })).toHaveLength(1)
  })

  it.each([
    ['stacked', 768, 4, 3, true],
    ['two columns', 1280, 4, 4, false],
    ['two columns', 1280, 6, 5, true],
  ])('caps the %s list of Needs attention (%i px, %i items)', async (_label, width, total, shown, toggled) => {
    viewport(width)
    mockListBoards.mockResolvedValue(Array.from({ length: total }, (_, i) => flagged(i + 1)))
    const user = userEvent.setup()
    renderDashboard()
    await screen.findByRole('region', { name: 'Needs attention' })
    expect(attentionRows()).toHaveLength(shown)
    const toggle = screen.queryByRole('button', { name: `Show all ${total}` })
    expect(toggle !== null).toBe(toggled)
    if (toggle) {
      await user.click(toggle)
      expect(attentionRows()).toHaveLength(total)
    }
  })

  it.each([
    ['the same row', /Board 5/, /Board 5/],
    ['the toggle when the shorter cap drops the row', /Board 2/, /^Show all 5$/],
  ])('keeps focus when the section changes column: %s', async (_label, from, to) => {
    let width = 1280
    const listeners = new Set<() => void>()
    window.matchMedia = ((query: string) => ({
      get matches() { return width <= Number(/max-width: (\d+)px/.exec(query)?.[1] ?? -1) },
      media: query, addEventListener: (_: string, l: () => void) => listeners.add(l), removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    })) as unknown as typeof window.matchMedia
    mockListBoards.mockResolvedValue([1, 2, 3, 4, 5].map((id) => flagged(id)))
    renderDashboard()
    const section = () => within(screen.getByRole('region', { name: 'Needs attention' }))
    await screen.findByRole('region', { name: 'Needs attention' })
    act(() => section().getByRole('button', { name: from }).focus())
    act(() => { width = 768; listeners.forEach((l) => l()) })
    expect(section().getByRole('button', { name: to })).toHaveFocus()
  })

  it('shows the signals once on a phone row, between the name and the group', async () => {
    viewport(390)
    liveCounts.set(1, { stale: 5, blocked: 3 })
    mockListBoards.mockResolvedValue([board(1, { group_name: 'Ops' })])
    renderDashboard()
    const row = within(await screen.findByRole('region', { name: 'All boards' })).getByRole('listitem')
    const stale = await within(row).findAllByText('5 stale')
    expect(stale).toHaveLength(1)
    expect(stale[0]).toHaveClass('whitespace-nowrap')
    expect(stale[0].closest('button')?.textContent).toMatch(/Board 1.*5 stale.*3 blocked.*Ops/)
  })

  it('keeps the signals in their own column from sm up', async () => {
    viewport(768)
    mockListBoards.mockResolvedValue([flagged(1)])
    renderDashboard()
    const row = within(await screen.findByRole('region', { name: 'All boards' })).getByRole('listitem')
    expect(await within(row).findAllByText('1 stale')).toHaveLength(1)
    expect(within(row).getByText('1 stale').closest('button')).toBeNull()
  })

  it('has no "no data" note: every row has live counts, auto health or not (#3186)', async () => {
    mockListBoards.mockResolvedValue([flagged(1), board(2)])
    renderDashboard()
    const rows = within(await screen.findByRole('region', { name: 'All boards' }))
    // Board 2 has no auto health and nothing stale: a real 0, never "no data".
    expect(await rows.findByText('1 stale')).toBeInTheDocument()
    expect(rows.getByText('0 stale')).toBeInTheDocument()
    expect(screen.queryByText(/no data|means auto health is off/)).not.toBeInTheDocument()
  })

  it('gives the row controls a 44px hit area on touch screens', async () => {
    mockListBoards.mockResolvedValue([board(1)])
    renderDashboard()
    for (const name of ['Star Board 1', 'More actions for Board 1']) {
      expect(await screen.findByRole('button', { name })).toHaveClass('[@media(pointer:coarse)]:min-h-11', '[@media(pointer:coarse)]:min-w-11')
    }
  })
})
