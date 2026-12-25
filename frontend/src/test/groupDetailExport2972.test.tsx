import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom'
import GroupDetail from '../pages/GroupDetail'
import ImportSkippedToast from '../components/Board/ImportSkippedToast'
import { ToastProvider } from '../contexts/ToastContext'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA } from '../contexts/ShellNavContext'
import { formatImportSkipped, groupImportLead, type ImportNoticeSummary } from '../utils/importSummary'
import type { Group, GroupMembership, ImportGroupResponse, User } from '../types'

// #2972: the group page's export entry point, and the notice after an import
// lands on a group in the page instance that was already open.
vi.mock('../components/Board/ImportBoardModal', () => ({
  default: ({ onImportGroup }: { onImportGroup: (f: File, n?: string) => Promise<void> }) => (
    <button onClick={() => void onImportGroup(new File(['{}'], 'g.json'), 'Mine')}>Run group import</button>
  ),
}))
vi.mock('../components/Board/TrelloImportModal', () => ({ default: () => null }))
vi.mock('../hooks/useGroupSocket', () => ({
  useGroupSocket: () => ({ connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }),
}))
vi.mock('../api/groups', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>()
  const mocked = Object.fromEntries(Object.keys(actual).map((k) => [k, vi.fn()]))
  return { ...mocked, listInviteLinks: vi.fn().mockResolvedValue([]) }
})
vi.mock('../api/boards', () => ({ importBoard: vi.fn(), deleteBoard: vi.fn() }))
vi.mock('../api/notifications', () => ({
  getUnreadCount: vi.fn().mockResolvedValue(0), listNotifications: vi.fn().mockResolvedValue([]), markAllRead: vi.fn(), markRead: vi.fn(),
}))
vi.mock('../api/auth', () => ({ getVersion: vi.fn().mockResolvedValue('1.3.0'), getSiteConfig: vi.fn().mockResolvedValue({}) }))
import * as api from '../api/groups'

const person = (id: number, name: string): User => ({
  id, username: name.toLowerCase(), email: `${name}@example.com`, first_name: name, last_name: '', avatar_url: '',
  display_name: name, is_site_admin: false, must_change_password: false, must_change_username: false,
})
const admin = person(1, 'Ada')
const viewer = person(3, 'Vic')
const mkGroup = (over: Partial<Group>) => ({
  id: 1, name: 'Engineering', description: '', owner: admin, parent: null, parent_name: null, health_status: null,
  effective_health_status: null, health_status_source: null, health_review_days: null, health_review_due_at: null,
  member_count: 2, board_count: 0, subgroup_count: 0, created_at: '', default_board_member_role: 'member',
  allowed_priorities: [], shared_labels: [], is_starred: false, navigation_only: false, can_place_boards: false, ...over,
}) as unknown as Group
const members = [[admin, 'admin'], [viewer, 'viewer']].map(([user, role], i) => ({ id: i + 1, user, role, joined_at: '' })) as unknown as GroupMembership[]

const shell = { ...EMPTY_SHELL_NAV_DATA, addBoard: vi.fn(), addGroup: vi.fn(), reloadNav: vi.fn() }
const skipped = { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0 }

function Probe() {
  const location = useLocation()
  const navigate = useNavigate()
  return (
    <>
      <span data-testid="probe">{`${location.pathname}|${JSON.stringify(location.state)}`}</span>
      <button onClick={() => void navigate('/groups/1')}>Go to 1</button>
      <button onClick={() => void navigate('/groups/31')}>Go to 31</button>
    </>
  )
}

function renderPage(user: User, group: Partial<Group> = {}) {
  vi.mocked(api.getGroup).mockImplementation((id) => Promise.resolve(id === 31 ? mkGroup({ id: 31, name: 'Imported: Delivery' }) : mkGroup(group)))
  return render(
    <ShellNavDataContext.Provider value={shell}>
      <MemoryRouter initialEntries={['/groups/1']}>
        <ToastProvider>
          <Probe />
          <Routes>
            <Route path="/groups/:id" element={<GroupDetail user={user} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
          </Routes>
        </ToastProvider>
      </MemoryRouter>
    </ShellNavDataContext.Provider>,
  )
}
const h2 = (name: string) => screen.findByRole('heading', { level: 2, name })

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(api.getGroupMembers).mockResolvedValue(members)
  vi.mocked(api.getSubgroups).mockResolvedValue([])
  vi.mocked(api.getGroupBoards).mockResolvedValue([])
  vi.mocked(api.getGroupExportEstimate).mockResolvedValue({ max_boards: 20, boards: [], links_left_out: 0 })
})
afterEach(() => { vi.unstubAllGlobals() })

describe('Export group in the group header (#2972)', () => {
  it('is there for a viewer on a wide screen, and returns focus to the menu button', async () => {
    renderPage(viewer)
    await h2('Engineering')
    const trigger = screen.getByRole('button', { name: 'Group actions' })
    fireEvent.click(trigger)
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['Export group'])
    expect(items[0].querySelector('svg')).not.toBeNull()
    fireEvent.click(items[0])
    const dialog = await screen.findByRole('dialog', { name: 'Export group' })
    expect(api.getGroupExportEstimate).toHaveBeenCalledWith(1, expect.anything())
    fireEvent.click(await within(dialog).findByText('Close'))
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('is absent on a navigation-only group, and so is the menu', async () => {
    renderPage(viewer, { navigation_only: true })
    await h2('Engineering')
    expect(screen.queryByRole('button', { name: 'Group actions' })).not.toBeInTheDocument()
  })

  it('comes last in the one phone menu, without an icon', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 639px)', media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }))
    renderPage(admin, { can_place_boards: true })
    await h2('Engineering')
    fireEvent.click(screen.getByRole('button', { name: 'Group actions' }))
    const items = await screen.findAllByRole('menuitem')
    expect(items.map((i) => i.textContent)).toEqual(['New board', 'Import', 'Invite', 'Group settings', 'Cards needing reassignment', 'Export group'])
    expect(items.some((i) => i.querySelector('svg'))).toBe(false)
  })
})

describe('After a group import (#2972)', () => {
  const response = {
    group: mkGroup({ id: 31, name: 'Imported: Delivery' }),
    boards: [{ id: 88, name: 'A' }, { id: 89, name: 'B' }],
    import_summary: {
      skipped: { ...skipped, parent_links: 2, default_child_boards: 0 }, links_imported: 5, warnings: [],
      notices: ['Members were not imported.'], files: { imported: 0, skipped: 0, unsupported: 0, bytes: 0, references_skipped: 0 },
    },
  } satisfies ImportGroupResponse

  it('opens the new group in the same page, with the notice, focus on its name and no state left behind', async () => {
    vi.mocked(api.importGroup).mockResolvedValue(response)
    renderPage(admin, { can_place_boards: true })
    await h2('Engineering')
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    fireEvent.click(screen.getByText('Run group import'))
    const heading = await h2('Imported: Delivery')
    expect(api.importGroup).toHaveBeenCalledWith(expect.any(File), 'Mine')
    expect(shell.addGroup).toHaveBeenCalledWith(response.group)
    expect(shell.addBoard).not.toHaveBeenCalled()
    expect(shell.reloadNav).toHaveBeenCalledTimes(1)
    const notice = await screen.findByTestId('import-notice')
    expect(notice).toHaveTextContent("Group imported with 2 boards and 5 parent/child links. 2 parent/child links couldn't be restored.")
    expect(notice).toHaveTextContent('Members were not imported.')
    expect(heading).toHaveFocus()
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('/groups/31|null'))
    expect(screen.queryByText('Run group import')).not.toBeInTheDocument()

    // It belongs to that group: gone on another one, and not back on return.
    fireEvent.click(screen.getByText('Go to 1'))
    await h2('Engineering')
    expect(screen.queryByTestId('import-notice')).not.toBeInTheDocument()
    fireEvent.click(screen.getByText('Go to 31'))
    await h2('Imported: Delivery')
    expect(screen.queryByTestId('import-notice')).not.toBeInTheDocument()
  })

  it('stays until dismissed', async () => {
    vi.mocked(api.importGroup).mockResolvedValue(response)
    renderPage(admin, { can_place_boards: true })
    await h2('Engineering')
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    fireEvent.click(screen.getByText('Run group import'))
    const notice = await screen.findByTestId('import-notice')
    fireEvent.click(within(notice).getByRole('button', { name: /dismiss|close/i }))
    await waitFor(() => expect(screen.queryByTestId('import-notice')).not.toBeInTheDocument())
  })
})

describe('Import notice for a group (#2972)', () => {
  const summary = (over: Partial<ImportNoticeSummary['skipped']>): ImportNoticeSummary => ({ skipped: { ...skipped, ...over } })

  it.each([
    [2, 5, 'Group imported with 2 boards and 5 parent/child links.'],
    [2, 1, 'Group imported with 2 boards and 1 parent/child link.'],
    [2, 0, 'Group imported with 2 boards.'],
    [1, 0, 'Group imported with 1 board.'],
  ])('opens with what came in (%i, %i)', (boards, links, lead) => {
    expect(groupImportLead(boards, links)).toBe(lead)
  })

  it('gives dropped links and default child boards their own sentences', () => {
    expect(formatImportSkipped(summary({ parent_links: 2, default_child_boards: 1, cards: 3 }), 'Group imported with 2 boards.'))
      .toBe("Group imported with 2 boards. 2 parent/child links couldn't be restored. 1 child card destination couldn't be restored. Skipped: 3 cards.")
    expect(formatImportSkipped(summary({ parent_links: 1, default_child_boards: 2 })))
      .toBe("Board imported. 1 parent/child link couldn't be restored. 2 child card destinations couldn't be restored.")
    expect(formatImportSkipped(summary({ parent_links: 0, default_child_boards: 0 }), 'x')).toBeNull()
  })

  it('leads the warnings and never times out a dropped link', () => {
    vi.useFakeTimers()
    try {
      const { rerender } = render(<ToastProvider><ImportSkippedToast lead="Group imported with 2 boards." summary={{ skipped, warnings: ['A: one.'] }} onDismiss={vi.fn()} /></ToastProvider>)
      expect(screen.getByTestId('import-notice')).toHaveTextContent('Group imported with 2 boards. Import warnings:')
      rerender(<ToastProvider><ImportSkippedToast summary={summary({ parent_links: 1 })} onDismiss={vi.fn()} /></ToastProvider>)
      act(() => { vi.advanceTimersByTime(60_000) })
      expect(screen.getByTestId('import-notice')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })
})
