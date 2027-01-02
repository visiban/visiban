import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter, Routes, Route, useLocation } from 'react-router-dom'
import type { Group, User } from '../types'
import { ShellNavDataContext, EMPTY_SHELL_NAV_DATA, type ShellNavData } from '../contexts/ShellNavContext'
import { getPageActions } from '../utils/pageActions'
import { importBoard } from '../api/boards'
import { importGroup } from '../api/groups'
import GroupsPage from '../pages/GroupsPage'
import { ToastProvider } from '../contexts/ToastContext'
import DemoWriteBlockedToast from '../components/Board/DemoWriteBlockedToast'

// #3441: the Groups page opens Home's Import dialog, under Home's rule.
vi.mock('../components/Layout/Navbar', () => ({ default: () => <header /> }))
vi.mock('../hooks/useGroupSocket', () => ({ useGroupSocket: () => ({ connected: true, status: 'open', lastEventAt: null, reconnectAttempt: 0 }) }))
vi.mock('../api/groups', () => ({
  getGroup: vi.fn(), getGroupBoards: vi.fn().mockResolvedValue([]), starGroup: vi.fn(), unstarGroup: vi.fn(), importGroup: vi.fn(),
}))
vi.mock('../api/boards', () => ({ importBoard: vi.fn() }))
let phone = false
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone, useIsStackedRail: () => false }))
let demo = false
vi.mock('../contexts/InstanceFlagsContext', () => ({ useInstanceFlags: () => ({ demo_mode: demo }) }))
const file = new File(['x'], 'x.json')
type ModalProps = {
  onImport: (f: File, name?: string, options?: object) => Promise<void>
  onImportGroup: (f: File) => Promise<void>
  onCancel: () => void
  onSwitchToTrello: () => void
}
vi.mock('../components/Board/ImportBoardModal', () => ({
  default: (p: ModalProps) => (
    <div role="dialog" aria-modal="true" aria-label="Import">
      <button onClick={() => void p.onImport(file)}>board</button>
      <button onClick={() => void p.onImport(file, 'n', {})}>board with options</button>
      <button onClick={() => void p.onImportGroup(file)}>group</button>
      <button onClick={p.onSwitchToTrello}>trello</button>
      <button onClick={p.onCancel}>cancel</button>
    </div>
  ),
}))
vi.mock('../components/Board/TrelloImportModal', () => ({
  default: (p: { onCancel: () => void; onImported: (b: { id: number }) => void }) => (
    <div role="dialog" aria-label="Trello"><button onClick={() => p.onImported({ id: 9 })}>imported</button><button onClick={p.onCancel}>cancel</button></div>
  ),
}))

const g = (id: number, name: string, parent: number | null) => ({
  id, name, parent, member_count: 1, member_preview: [], board_count: 0, subgroup_count: parent === null ? 1 : 0,
  is_starred: false, navigation_only: false, can_place_boards: false, current_user_role: 'member',
}) as unknown as Group
const GROUPS = [g(1, 'Acme', null), g(2, 'Engineering', 1)]
const user = { id: 7, username: 'kelly', is_site_admin: false } as unknown as User

function Where() { const l = useLocation(); return <output data-testid="where">{l.pathname}</output> }
function renderPage(over: Partial<ShellNavData> = {}, entry = '/groups') {
  const value: ShellNavData = { ...EMPTY_SHELL_NAV_DATA, groups: GROUPS, addGroup: vi.fn(), addBoard: vi.fn(), ...over }
  render(
    <ToastProvider><MemoryRouter initialEntries={[entry]}>
      <ShellNavDataContext.Provider value={value}>
        <Where />
        <DemoWriteBlockedToast />
        <Routes><Route path="*" element={<GroupsPage user={user} onLogout={() => {}} onUserUpdated={() => {}} />} /></Routes>
      </ShellNavDataContext.Provider>
    </MemoryRouter></ToastProvider>,
  )
  return value
}
const importButton = () => screen.queryByRole('button', { name: /^Import/ })
const open = () => fireEvent.click(importButton()!)
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })) }) }

beforeEach(() => {
  vi.clearAllMocks()
  phone = false
  demo = false
  vi.mocked(importBoard).mockResolvedValue({ id: 4 } as never)
  vi.mocked(importGroup).mockResolvedValue({ group: { id: 3 }, boards: [], import_summary: {} } as never)
})

describe('Groups page Import (#3441)', () => {
  it.each([
    ['wide', false, {}],
    ['phone', true, {}],
    ['empty state', false, { groups: [] }],
    ['phone empty state', true, { groups: [] }],
    ['failed load', false, { groups: [], loadFailed: true }],
  ])('offers one Import (%s)', (_name, isPhone, over) => {
    phone = isPhone
    renderPage(over)
    expect(screen.getAllByRole('button', { name: 'Import' })).toHaveLength(1)
    open()
    expect(screen.getByRole('dialog', { name: 'Import' })).toBeInTheDocument()
  })

  it('offers none while loading, or below the top level on a phone', () => {
    renderPage({ groups: [], loading: true })
    expect(importButton()).toBeNull()
    phone = true
    renderPage({}, '/groups?in=1')
    expect(importButton()).toBeNull()
  })

  it('demo mode: disabled with the reason, as on Home, in the page and the palette', () => {
    demo = true
    renderPage()
    expect(importButton()).toHaveAttribute('aria-disabled', 'true')
    open()
    act(() => getPageActions()[0].run())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(getPageActions()[0].disabledReason).toBeTruthy()
  })

  it.each([
    ['wide', false, {}],
    ['empty state', false, { groups: [] }],
    ['phone drill-down', true, {}],
  ])('demo mode: activating the disabled Import shows the reason in the demo toast (%s) (#3660)', (_n, isPhone, over) => {
    demo = true
    phone = isPhone
    renderPage(over)
    open()
    expect(screen.getByTestId('demo-write-blocked-toast')).toHaveTextContent("boards can't be imported here")
    open()
    expect(screen.getAllByTestId('demo-write-blocked-toast')).toHaveLength(1)
    expect(screen.queryByRole('dialog', { name: 'Import' })).toBeNull()
  })

  it('outside demo mode Import opens the dialog and shows no toast (#3660)', () => {
    renderPage()
    open()
    expect(screen.getByRole('dialog', { name: 'Import' })).toBeInTheDocument()
    expect(screen.queryByTestId('demo-write-blocked-toast')).toBeNull()
  })

  it('the palette command opens the dialog and is then disabled', () => {
    renderPage()
    act(() => getPageActions()[0].run())
    expect(screen.getByRole('dialog', { name: 'Import' })).toBeInTheDocument()
    expect(getPageActions()[0].disabledReason).toBe('Close the open dialog first')
  })

  it.each(['board', 'board with options'])('imports a %s and opens it', async (name) => {
    const value = renderPage()
    open()
    await press(name)
    expect(value.addBoard).toHaveBeenCalledWith({ id: 4 })
    expect(screen.getByTestId('where')).toHaveTextContent('/boards/4')
  })

  it('hands skipped items to the board page', async () => {
    vi.mocked(importBoard).mockResolvedValue({ id: 4, import_summary: { skipped: { comments: 2 }, warnings: ['w'] } } as never)
    renderPage()
    open()
    await press('board')
    expect(screen.getByTestId('where')).toHaveTextContent('/boards/4')
  })

  it('imports a group and opens it', async () => {
    renderPage()
    open()
    await press('group')
    expect(screen.getByTestId('where')).toHaveTextContent('/groups/3')
  })

  it('switches to Trello, then opens the imported board; cancel closes', async () => {
    renderPage()
    open()
    await press('trello')
    await press('imported')
    expect(screen.getByTestId('where')).toHaveTextContent('/boards/9')
    open()
    await press('cancel')
    expect(screen.queryByRole('dialog')).toBeNull()
  })
})
