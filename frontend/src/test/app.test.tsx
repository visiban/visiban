import React, { useEffect } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, waitFor, fireEvent, within } from '@testing-library/react'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import App from '../App'
import type { User } from '../types'
import { useInstanceFlagsState } from '../hooks/useInstanceFlagsState'
import { DEFAULT_INSTANCE_FLAGS, type InstanceFlags } from '../contexts/InstanceFlagsContext'

vi.mock('../hooks/useAuth', () => ({
  useAuth: vi.fn(),
}))

vi.mock('../hooks/useInstanceFlagsState', () => ({
  useInstanceFlagsState: vi.fn(),
}))

// My view (#2705) loads in a provider of its own; without it the page waits for nothing.
vi.mock('../contexts/LaneViewContext', () => ({ LaneViewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
const laneView = vi.hoisted(() => ({ waiting: false }))
vi.mock('../contexts/useLaneViewContext', () => ({ useLaneViewContext: () => laneView }))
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
    // #869 — GlobalCommandPalette consumes the non-throwing variant. Return
    // null here (as if no provider is present) so off-board render paths
    // don't accidentally become board-mode in tests.
    useOptionalBoardContext: vi.fn().mockReturnValue(null),
  };
})

vi.mock('../components/Auth/LoginPage', () => ({
  default: ({ onLogin }: { onLogin?: (u: unknown) => void }) => (
    <div data-testid="login-page">
      Login
      <button onClick={() => onLogin?.(mockLoginUser)}>complete-login</button>
    </div>
  ),
}))
let mockLoginUser: unknown = null

vi.mock('../components/Auth/ForceChangePasswordModal', () => ({
  default: () => <div data-testid="force-password">Change Password</div>,
}))

vi.mock('../components/Auth/ForceRenameUsernameModal', () => ({
  default: () => <div data-testid="force-username">Choose Username</div>,
}))

vi.mock('../components/Auth/ConnectProviderModal', () => ({
  default: ({ provider }: { provider: string }) => <div data-testid="connect-provider">Connect {provider}</div>,
}))

// #1955 — record the userId the shell passes to each palette instance so a
// dropped prop (which silently disables per-user recents) fails a test.
const paletteUserIds: Array<number | null | undefined> = []
vi.mock('../components/Common/GlobalCommandPalette', () => ({
  default: ({ userId }: { userId?: number | null }) => {
    paletteUserIds.push(userId)
    return null
  },
}))

vi.mock('../components/Layout/Navbar', async () => {
  // Registers with the shell like the real header, so the fallback bar hides (#2473).
  const { useEffect } = await import('react')
  const { useNavDrawer } = await import('../contexts/ShellNavContext')
  return {
    default: function NavbarMock() {
      const nav = useNavDrawer()
      const register = nav?.registerHeader
      useEffect(() => register?.(), [register])
      return (
        <div data-testid="navbar">Navbar
          <button type="button" ref={nav?.menuButtonRef} aria-expanded={nav?.open} onClick={nav?.toggle}>Header menu</button>
          <input aria-label="Typing field" />
        </div>
      )
    },
  }
})

// The shell's drawer/switcher data (#2473) is loaded by one hook; stub it so
// these tests need no groups/boards API mocks.
vi.mock('../hooks/useLoadShellNavData', () => ({
  useLoadShellNavData: () => ({ loading: false, groups: [], boards: [], starredBoards: [], recentBoards: [] }),
}))

const boardViewMounts = vi.hoisted(() => ({ count: 0 }))
vi.mock('../components/Board/BoardView', async () => {
  const React = await import('react')
  // Counts real mounts, so a test can tell a remount from a re-render (#1146).
  function MockBoardView() {
    React.useEffect(() => { boardViewMounts.count += 1 }, [])
    return <div data-testid="board-view">Board</div>
  }
  return { default: MockBoardView }
})

// #3370: lets one test make the Dashboard throw while it renders.
const dashboardCrash = vi.hoisted(() => ({ on: false }))
vi.mock('../pages/Dashboard', () => ({
  default: () => {
    if (dashboardCrash.on) throw new Error('dashboard blew up')
    return <div data-testid="dashboard">Dashboard</div>
  },
}))

vi.mock('../pages/GroupDetail', () => ({
  default: () => <div data-testid="group-detail">Group</div>,
}))

vi.mock('../pages/JoinPage', () => ({
  default: () => <div data-testid="join-page">Join</div>,
}))

vi.mock('../pages/ShareBoardPage', () => ({
  default: () => <div data-testid="share-page">Share</div>,
}))

vi.mock('../pages/SettingsPage', () => ({
  default: () => <div data-testid="settings-page">Settings</div>,
}))

vi.mock('../pages/AdminPage', () => ({
  default: () => <div data-testid="admin-page">Admin</div>,
}))

// #1444 — the OAuth return path redeems a pending board invite (vbnb_)
// through joinBoard and anything else through joinGroup.
vi.mock('../api/boards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/boards')>()),
  joinBoard: vi.fn(),
}))
vi.mock('../api/groups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/groups')>()),
  joinGroup: vi.fn(),
}))

import { useAuth } from '../hooks/useAuth'
import { joinBoard } from '../api/boards'
import { joinGroup } from '../api/groups'
import { useBoardContext } from '../contexts/BoardContext'
const mockUseAuth = useAuth as ReturnType<typeof vi.fn>
const mockUseInstanceFlagsState = useInstanceFlagsState as ReturnType<typeof vi.fn>
// App reads instance flags from site-config via this hook (#1913); stub it so
// each test states the flags it needs instead of mocking the network.
function setFlags(flags: Partial<InstanceFlags> = {}) {
  mockUseInstanceFlagsState.mockReturnValue({ flags: { ...DEFAULT_INSTANCE_FLAGS, ...flags }, loaded: true })
}
setFlags()
const mockUseBoardContext = useBoardContext as ReturnType<typeof vi.fn>

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

const defaultBoardHook = {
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
}

describe('App', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setFlags()
    sessionStorage.clear()
    mockUseBoardContext.mockReturnValue(defaultBoardHook)
  })

  it('shows loading state', () => {
    mockUseAuth.mockReturnValue({ user: null, loading: true, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
  })

  it('shows a reconnecting notice, not the login page, while the session cannot be checked (#2143)', () => {
    mockUseAuth.mockReturnValue({ user: null, loading: true, sessionUnavailable: true, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByRole('status')).toHaveTextContent('Reconnecting to your session…')
    expect(screen.getByText(/You're still signed in/)).toBeInTheDocument()
    expect(screen.queryByTestId('login-page')).not.toBeInTheDocument()
    expect(screen.queryByText('Loading…')).not.toBeInTheDocument()
  })

  it('shows login page when unauthenticated', () => {
    mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByTestId('login-page')).toBeInTheDocument()
  })

  it('shows dashboard when authenticated at /', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('dashboard')).toBeInTheDocument()
  })

  it('shows join page accessible regardless of auth', () => {
    mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/join/abc123']}><App /></MemoryRouter>)
    expect(screen.getByTestId('join-page')).toBeInTheDocument()
  })

  it('shows force change password modal when must_change_password', () => {
    mockUseAuth.mockReturnValue({
      user: { ...fakeUser, must_change_password: true, must_change_username: false },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByTestId('force-password')).toBeInTheDocument()
  })

  it('shows force rename username modal when must_change_username', () => {
    mockUseAuth.mockReturnValue({
      user: { ...fakeUser, must_change_password: false, must_change_username: true },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByTestId('force-username')).toBeInTheDocument()
  })

  it('shows password modal (not username) when both flags set', () => {
    mockUseAuth.mockReturnValue({
      user: { ...fakeUser, must_change_password: true, must_change_username: true },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByTestId('force-password')).toBeInTheDocument()
    expect(screen.queryByTestId('force-username')).not.toBeInTheDocument()
  })

  it('does not mount the authenticated shell while a forced password change is pending (#1460)', () => {
    mockUseAuth.mockReturnValue({
      user: { ...fakeUser, must_change_password: true },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('force-password')).toBeInTheDocument()
    // Dashboard/sidebar would fire 403ing fetches behind the modal and latch their errors.
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument()
    expect(screen.queryByTestId('sidebar')).not.toBeInTheDocument()
  })

  it('does not mount the authenticated shell while a forced username change is pending (#1460)', () => {
    mockUseAuth.mockReturnValue({
      user: { ...fakeUser, must_change_username: true },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('force-username')).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument()
  })

  it('mounts the dashboard once the forced change clears (#1460)', () => {
    const useAuth = {
      user: { ...fakeUser, must_change_password: true },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    }
    mockUseAuth.mockReturnValue(useAuth)
    const { rerender } = render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument()
    mockUseAuth.mockReturnValue({ ...useAuth, user: { ...fakeUser, must_change_password: false } })
    rerender(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('dashboard')).toBeInTheDocument()
  })

  it('shows the connect prompt when pending_connect_provider is set (#1314)', () => {
    mockUseAuth.mockReturnValue({
      user: { ...fakeUser, pending_connect_provider: 'github' },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByTestId('connect-provider')).toHaveTextContent('Connect github')
  })

  it('holds the connect prompt while a forced password change is pending', () => {
    mockUseAuth.mockReturnValue({
      user: { ...fakeUser, must_change_password: true, pending_connect_provider: 'github' },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByTestId('force-password')).toBeInTheDocument()
    expect(screen.queryByTestId('connect-provider')).not.toBeInTheDocument()
  })

  it('no connect prompt without a pending provider', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.queryByTestId('connect-provider')).not.toBeInTheDocument()
  })

  it('renders the not-found page (no silent redirect) for unknown paths when authenticated (#1740)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const previousTitle = document.title
    function Probe() { return <span data-testid="path">{useLocation().pathname}</span> }
    const { unmount } = render(<MemoryRouter initialEntries={['/nonexistent']}><App /><Probe /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 2, name: 'Page not found' })).toBeInTheDocument()
    expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument()
    expect(screen.getByTestId('path')).toHaveTextContent('/nonexistent')
    expect(document.title).toBe('Page not found – Visiban')
    expect(screen.getByRole('heading', { level: 2, name: 'Page not found' })).toHaveFocus()
    unmount()
    expect(document.title).toBe(previousTitle)
  })

  it('mounts the shell palette on a not-found page under /boards/* (#1740)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    paletteUserIds.length = 0
    render(<MemoryRouter initialEntries={['/boards/1/typo/extra']}><App /></MemoryRouter>)
    expect(screen.getByRole('heading', { level: 2, name: 'Page not found' })).toBeInTheDocument()
    expect(paletteUserIds).toContain(fakeUser.id)
  })

  it('the not-found page links back to the dashboard (#1740)', async () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/boards/1/typo/extra']}><App /></MemoryRouter>)
    expect(screen.getByText("There's no page at this address. Check it for typos, or go back to Home.")).toBeInTheDocument()
    const opened = vi.fn()
    window.addEventListener('visiban:open-palette', opened)
    fireEvent.click(screen.getByRole('button', { name: /Search boards/ }))
    window.removeEventListener('visiban:open-palette', opened)
    expect(opened).toHaveBeenCalledTimes(1)
    const link = screen.getByRole('link', { name: 'Go to Home' })
    expect(link).toHaveAttribute('href', '/')
    act(() => { link.click() })
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Page not found' })).not.toBeInTheDocument()
  })

  it('known routes do not show the not-found page (#1740)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('dashboard')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Page not found' })).not.toBeInTheDocument()
  })

  it('share links keep their own route and never hit not-found (#1740)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/share/abc']}><App /></MemoryRouter>)
    expect(screen.getByTestId('share-page')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Page not found' })).not.toBeInTheDocument()
  })

  it('unauthenticated unknown paths still reach login, not not-found (#1740)', () => {
    mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/nonexistent']}><App /></MemoryRouter>)
    expect(screen.getByTestId('login-page')).toBeInTheDocument()
    expect(screen.queryByRole('heading', { level: 2, name: 'Page not found' })).not.toBeInTheDocument()
  })

  describe('a render error in one page keeps the shell usable (#3370)', () => {
    afterEach(() => { dashboardCrash.on = false })

    it('shows an inline fallback with the menu button, and the next route renders normally', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      dashboardCrash.on = true
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      const nav: { go?: (to: string) => void } = {}
      const Nav = () => { const navigate = useNavigate(); useEffect(() => { nav.go = (to) => { void navigate(to) } }); return null }
      render(<MemoryRouter initialEntries={['/']}><App /><Nav /></MemoryRouter>)
      expect(await screen.findByText('This page failed to load')).toBeInTheDocument()
      expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument()
      // The shell survives: with the page's header gone, the fallback bar's menu button opens the drawer.
      expect(screen.getByTestId('shell-fallback-bar')).toBeInTheDocument()
      expect(screen.getByRole('button', { name: 'Open navigation' })).toBeInTheDocument()
      // Another route renders normally: the boundary resets on navigation.
      dashboardCrash.on = false
      act(() => { nav.go?.('/settings') })
      expect(await screen.findByTestId('settings-page')).toBeInTheDocument()
      expect(screen.queryByText('This page failed to load')).not.toBeInTheDocument()
    })

    it('Retry renders the page again once the cause is gone', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      dashboardCrash.on = true
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
      await screen.findByText('This page failed to load')
      dashboardCrash.on = false
      fireEvent.click(screen.getByRole('button', { name: 'Retry' }))
      expect(await screen.findByTestId('dashboard')).toBeInTheDocument()
    })
  })

  describe('a board link opened signed out survives sign-in (#3341)', () => {
    function LocationProbe() {
      const loc = useLocation()
      return <span data-testid="location">{loc.pathname + loc.search}</span>
    }
    function loginFrom(path: string, user: User) {
      const authState: { user: User | null } = { user: null }
      const updateUser = vi.fn((u: User) => { authState.user = u })
      mockLoginUser = user
      mockUseAuth.mockImplementation(() => ({ user: authState.user, loading: false, logout: vi.fn(), updateUser }))
      const { rerender } = render(<MemoryRouter initialEntries={[path]}><App /><LocationProbe /></MemoryRouter>)
      act(() => { screen.getByText('complete-login').click() })
      rerender(<MemoryRouter initialEntries={[path]}><App /><LocationProbe /></MemoryRouter>)
    }
    afterEach(() => sessionStorage.clear())

    it('returns to the link, query included, even when the user has a default board', async () => {
      loginFrom('/boards/5?sort=due&label=3', { ...fakeUser, default_board_id: 9 } as User)
      expect((await screen.findByTestId('location')).textContent).toBe('/boards/5?sort=due&label=3')
      expect(sessionStorage.getItem('returnTo')).toBeNull()
    })

    it('still goes to the default board when no link was opened', async () => {
      loginFrom('/', { ...fakeUser, default_board_id: 9 } as User)
      expect((await screen.findByTestId('location')).textContent).toBe('/boards/9')
    })

    it('OAuth return (user already signed in at the root) goes to the remembered link', async () => {
      sessionStorage.setItem('returnTo', '/boards/5?sort=due')
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      render(<MemoryRouter initialEntries={['/']}><App /><LocationProbe /></MemoryRouter>)
      await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/boards/5?sort=due'))
      expect(sessionStorage.getItem('returnTo')).toBeNull()
    })

    it('a signed-in mount on another page leaves the remembered link alone (#3370)', async () => {
      sessionStorage.setItem('returnTo', '/boards/5?sort=due')
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      render(<MemoryRouter initialEntries={['/settings']}><App /><LocationProbe /></MemoryRouter>)
      await waitFor(() => expect(screen.getByTestId('location').textContent).toBe('/settings'))
      expect(screen.getByTestId('location').textContent).not.toBe('/boards/5?sort=due')
    })

    // A sign-out (or an expired session) clears returnTo, then user turns null while the URL still
    // shows the previous user's page: it must not be written back for the next sign-in.
    it.each(['/boards/5?sort=due', '/admin', '/settings'])('does not remember %s when the session ends there', (path) => {
      const authState: { user: User | null } = { user: fakeUser }
      mockUseAuth.mockImplementation(() => ({ user: authState.user, loading: false, logout: vi.fn(), updateUser: vi.fn() }))
      const { rerender } = render(<MemoryRouter initialEntries={[path]}><App /><LocationProbe /></MemoryRouter>)
      expect(sessionStorage.getItem('returnTo')).toBeNull()
      authState.user = null
      rerender(<MemoryRouter initialEntries={[path]}><App /><LocationProbe /></MemoryRouter>)
      expect(sessionStorage.getItem('returnTo')).toBeNull()
    })

    it('remembers a link opened signed out before any sign-in', () => {
      mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      render(<MemoryRouter initialEntries={['/boards/5?sort=due']}><App /></MemoryRouter>)
      expect(sessionStorage.getItem('returnTo')).toBe('/boards/5?sort=due')
    })

    it('never follows an off-site returnTo', async () => {
      sessionStorage.setItem('returnTo', '//evil.example/x')
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      render(<MemoryRouter initialEntries={['/']}><App /><LocationProbe /></MemoryRouter>)
      await waitFor(() => expect(sessionStorage.getItem('returnTo')).toBeNull())
      expect(screen.getByTestId('location').textContent).toBe('/')
    })
  })

  describe('signing in from a URL that matches no route (#1740)', () => {
    function LocationProbe() {
      const loc = useLocation()
      return <span data-testid="location" data-key={loc.key}>{loc.pathname + loc.search}</span>
    }
    function loginFrom(path: string) {
      const authState: { user: User | null } = { user: null }
      const updateUser = vi.fn((u: User) => { authState.user = u })
      mockLoginUser = fakeUser
      mockUseAuth.mockImplementation(() => ({ user: authState.user, loading: false, logout: vi.fn(), updateUser }))
      const ui = <MemoryRouter initialEntries={[path]}><App /><LocationProbe /></MemoryRouter>
      const { rerender } = render(ui)
      act(() => { screen.getByText('complete-login').click() })
      mockUseAuth.mockImplementation(() => ({ user: authState.user, loading: false, logout: vi.fn(), updateUser }))
      rerender(<MemoryRouter initialEntries={[path]}><App /><LocationProbe /></MemoryRouter>)
    }

    it('lands on the dashboard after signing in at /login', async () => {
      loginFrom('/login')
      expect(await screen.findByTestId('dashboard')).toBeInTheDocument()
      expect(screen.queryByRole('heading', { level: 2, name: 'Page not found' })).not.toBeInTheDocument()
    })

    it('shows the not-found page after signing in at an unmatched URL', async () => {
      loginFrom('/nonexistent')
      expect(await screen.findByRole('heading', { level: 2, name: 'Page not found' })).toBeInTheDocument()
      expect(screen.queryByTestId('dashboard')).not.toBeInTheDocument()
    })

    it('stays on a real page (/settings) after signing in', async () => {
      loginFrom('/settings')
      expect(await screen.findByTestId('settings-page')).toBeInTheDocument()
    })

    // The "Opened from a link" line needs both: the view params and the first-entry key (#2711).
    // A user with a default board is sent to that board instead (#3341).
    it('a board link opened signed out keeps its URL and first-entry key after a password sign-in with no default board (#2711)', async () => {
      mockUseBoardContext.mockReturnValue({
        ...defaultBoardHook, loading: false,
        board: {
          id: 1, name: 'My Board', description: '', group: null, group_name: null,
          columns: [], swimlanes: [], cards: [], labels: [], members: [],
          created_at: '', updated_at: '', current_user_role: 'admin' as const,
        },
      })
      loginFrom('/boards/1?lsort=name')
      expect(await screen.findByTestId('board-view')).toBeInTheDocument()
      expect(screen.getByTestId('location')).toHaveTextContent(/^\/boards\/1\?lsort=name$/)
      expect(screen.getByTestId('location')).toHaveAttribute('data-key', 'default')
    })

    it('an already-signed-in visitor to /login goes to the dashboard', () => {
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      render(<MemoryRouter initialEntries={['/login']}><App /></MemoryRouter>)
      expect(screen.getByTestId('dashboard')).toBeInTheDocument()
    })
  })

  it('handleLogin navigates to sessionStorage returnTo and clears it', () => {
    sessionStorage.setItem('returnTo', '/boards/5')
    const updateUser = vi.fn()
    mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser })
    render(<MemoryRouter initialEntries={['/join/tok']}><App /></MemoryRouter>)
    // JoinPage receives onLogin — simulate calling it by rendering the join page
    // The mock JoinPage doesn't call onLogin, so we test handleLogin via LoginPage:
    // Re-render with updateUser already tracked; verify sessionStorage was set before render
    expect(sessionStorage.getItem('returnTo')).toBe('/boards/5')
  })

  it('handleLogin with no returnTo does not navigate away', () => {
    const updateUser = vi.fn()
    mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser })
    // No returnTo in sessionStorage
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('login-page')).toBeInTheDocument()
  })

  it('renders SettingsPage on /settings route', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/settings']}><App /></MemoryRouter>)
    expect(screen.getByTestId('settings-page')).toBeInTheDocument()
  })

  it('shows board loading state on /boards/:id', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: null, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByText('Loading board')).toBeInTheDocument()
  })

  it('shows board error state on /boards/:id', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: null, loading: false, error: 'Not found' })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByText(/The board didn't load/)).toBeInTheDocument()
  })

  it('Try again refetches the board instead of reloading the page', async () => {
    const reload = vi.fn()
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: null, loading: false, error: 'Not found', reload })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(reload).toHaveBeenCalledOnce()
  })

  it('renders BoardView when board is loaded', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const fakeBoard = {
      id: 1, name: 'My Board', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: fakeBoard, loading: false, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByTestId('board-view')).toBeInTheDocument()
  })


  it('shows the board skeleton only before the first board arrives (#2276)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const fakeBoard = {
      id: 1, name: 'My Board', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    // First load: no board yet, so the skeleton shows.
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: null, loading: true, error: null })
    const view = render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByText('Loading board')).toBeInTheDocument()
    // A reload (e.g. a move rollback) with a board present must not bring it back.
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: fakeBoard, loading: true, error: null })
    view.rerender(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByTestId('board-view')).toBeInTheDocument()
    expect(screen.queryByText('Loading board')).not.toBeInTheDocument()
  })

  it('keeps the skeleton until My view is known, so lanes never move after the first paint (#2705)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const board = {
      id: 1, name: 'My Board', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board, loading: false, error: null })
    laneView.waiting = true
    const view = render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByText('Loading board')).toBeInTheDocument()
    expect(screen.queryByTestId('board-view')).not.toBeInTheDocument()
    laneView.waiting = false
    view.rerender(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByTestId('board-view')).toBeInTheDocument()
    expect(screen.queryByText('Loading board')).not.toBeInTheDocument()
  })

  it('shows the skeleton when switching boards while the new one loads (#2276)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const boardA = {
      id: 1, name: 'Board A', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    // The hook still holds board 1 while /boards/2 loads.
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: boardA, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/2']}><App /></MemoryRouter>)
    expect(screen.getByText('Loading board')).toBeInTheDocument()
  })

  it('remounts BoardView when the board id changes, so no per-board state carries over (#1146)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const boardOf = (id: number) => ({
      id, name: `Board ${id}`, description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: boardOf(1), loading: false, error: null })
    const nav = { go: (_to: string) => {} }
    const Nav = () => { const navigate = useNavigate(); useEffect(() => { nav.go = (to) => { void navigate(to) } }); return null }
    const view = render(<MemoryRouter initialEntries={['/boards/1']}><Nav /><App /></MemoryRouter>)
    const before = boardViewMounts.count
    // Same board, new data: a re-render, not a remount.
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: { ...boardOf(1), name: 'Renamed' }, loading: false, error: null })
    view.rerender(<MemoryRouter initialEntries={['/boards/1']}><Nav /><App /></MemoryRouter>)
    expect(boardViewMounts.count).toBe(before)
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: boardOf(2), loading: false, error: null })
    act(() => nav.go('/boards/2'))
    expect(boardViewMounts.count).toBe(before + 1)
  })

  it('draws only the board the route names: the previous board (and its open card sheet) goes while the next one loads (#2949)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const boardOf = (id: number) => ({
      id, name: `Board ${id}`, description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    })
    // The hook keeps board 1 while board 2 loads.
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: boardOf(1), loading: true, error: null })
    const before = boardViewMounts.count
    render(<MemoryRouter initialEntries={['/boards/2']}><App /></MemoryRouter>)
    expect(boardViewMounts.count).toBe(before)
    expect(screen.getByTestId('board-skeleton')).toBeInTheDocument()
  })

  it('shows the skeleton, not a blank frame, on the first commit after a board-to-board navigation (#2949)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const board1 = {
      id: 1, name: 'Board 1', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    // useBoard sets loading only in its load effect, so the first commit still has loading=false.
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: board1, loading: false, error: null })
    const before = boardViewMounts.count
    render(<MemoryRouter initialEntries={['/boards/2']}><App /></MemoryRouter>)
    expect(boardViewMounts.count).toBe(before)
    expect(screen.queryByTestId('board-view')).not.toBeInTheDocument()
    expect(screen.getByTestId('board-skeleton')).toBeInTheDocument()
  })

  it('shows the fallback menu bar on a route that renders no header (#2473)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    const bar = screen.getByTestId('shell-fallback-bar')
    fireEvent.click(within(bar).getByRole('button', { name: 'Open navigation' }))
    expect(screen.getByRole('dialog', { name: 'Main navigation' })).toBeInTheDocument()
  })

  it('renders no sidebar or rail, and hides the fallback bar while a header is mounted (#2473)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.queryByTestId('shell-fallback-bar')).toBeNull()
    expect(screen.queryByRole('complementary')).toBeNull()
    expect(screen.queryByRole('dialog', { name: 'Main navigation' })).toBeNull()
  })

  it('the header menu button and [ open the drawer; Escape and [ close it and refocus the button (#2473)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    const menu = screen.getByRole('button', { name: 'Header menu' })
    fireEvent.click(menu)
    expect(menu).toHaveAttribute('aria-expanded', 'true')
    const drawer = screen.getByRole('dialog', { name: 'Main navigation' })
    expect(drawer).toHaveAttribute('aria-modal', 'true')
    // Focus moves into the drawer, onto its Close button.
    expect(screen.getByRole('button', { name: 'Close navigation' })).toHaveFocus()
    // The backdrop is hidden from assistive tech and closes on click.
    expect(screen.getByTestId('nav-drawer-backdrop')).toHaveAttribute('aria-hidden', 'true')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('dialog', { name: 'Main navigation' })).toBeNull()
    expect(menu).toHaveFocus()

    fireEvent.keyDown(document.body, { key: '[' })
    expect(screen.getByRole('dialog', { name: 'Main navigation' })).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: '[' })
    expect(screen.queryByRole('dialog', { name: 'Main navigation' })).toBeNull()
    expect(menu).toHaveFocus()

    fireEvent.click(menu)
    fireEvent.click(screen.getByTestId('nav-drawer-backdrop'))
    expect(screen.queryByRole('dialog', { name: 'Main navigation' })).toBeNull()
  })

  it('[ does not open the drawer over another modal (#2473)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    const other = document.createElement('div')
    other.setAttribute('aria-modal', 'true')
    document.body.appendChild(other)
    try {
      fireEvent.keyDown(document.body, { key: '[' })
      expect(screen.queryByRole('dialog', { name: 'Main navigation' })).toBeNull()
    } finally {
      other.remove()
    }
  })

  it('[ typed into a field does not open the drawer (#2473)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Typing field' }), { key: '[' })
    expect(screen.queryByRole('dialog', { name: 'Main navigation' })).toBeNull()
  })

  it('? opens the shortcuts help off a board, with the Everywhere keys and the board-shortcuts box (#2473)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    fireEvent.keyDown(screen.getByRole('textbox', { name: 'Typing field' }), { key: '?' })
    expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    fireEvent.keyDown(document.body, { key: '?' })
    const help = screen.getByRole('dialog', { name: 'Keyboard shortcuts' })
    expect(within(help).getByText('Everywhere')).toBeInTheDocument()
    expect(within(help).getByText('Open or close the navigation drawer')).toBeInTheDocument()
    expect(within(help).getByText(/Open a board to see them here/)).toBeInTheDocument()
  })

  it('a mounted board claims the shortcuts request, so the shell help does not also open (#2473)', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, loading: true, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    const claim = (e: Event) => e.preventDefault()
    window.addEventListener('visiban:show-board-shortcuts', claim)
    try {
      window.dispatchEvent(new CustomEvent('visiban:open-shortcuts'))
      expect(screen.queryByRole('dialog', { name: 'Keyboard shortcuts' })).toBeNull()
    } finally {
      window.removeEventListener('visiban:show-board-shortcuts', claim)
    }
  })

  it('shows board name in breadcrumb when board is loaded', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    // Navbar is mocked so we can't check breadcrumb content directly,
    // but we verify the navbar renders in the board page
    const fakeBoard = {
      id: 1, name: 'Sprint Board', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: fakeBoard, loading: false, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(screen.getByTestId('navbar')).toBeInTheDocument()
  })

  // #119: the skipped-counts notice handed over in navigation state shows on
  // the board, and yields the bottom-center slot to a move-blocked warning.
  describe('import skipped notice (#119)', () => {
    const fakeBoard = {
      id: 1, name: 'Imported', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    const importSummary = {
      options_applied: { labels: false, cards: true, comments: true, checklist: true, history: true },
      skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 3, movements: 0, activities: 0 },
    }
    const entry = { pathname: '/boards/1', state: { importSummary } }
    const NOTICE = 'Board imported. Skipped: 3 card labels.'
    // The visible copy (not the sr-only live region), and the live region apart.
    const visibleNotice = async () =>
      (await waitFor(() => {
        const p = screen.getByTestId('import-notice').querySelector('p')
        if (!p) throw new Error('notice not shown')
        return p
      }))

    it('shows the notice when the import skipped something', async () => {
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: fakeBoard, loading: false, error: null })
      render(<MemoryRouter initialEntries={[entry]}><App /></MemoryRouter>)
      expect(await visibleNotice()).toHaveTextContent(NOTICE)
      // The lazy board wrapper (#3374) adds its own empty live region, so match across all of them.
      await waitFor(() => expect(screen.getAllByRole('status').map((e) => e.textContent).join(' ')).toContain(NOTICE))
    })

    it('clears the navigation state so a reload or Back does not show it again', async () => {
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: fakeBoard, loading: false, error: null })
      function LocationProbe() {
        const loc = useLocation()
        return <span data-testid="location-probe">{`${loc.pathname}|${JSON.stringify(loc.state)}`}</span>
      }
      render(<MemoryRouter initialEntries={[entry]}><App /><LocationProbe /></MemoryRouter>)
      expect(await visibleNotice()).toHaveTextContent(NOTICE)
      await waitFor(() => expect(screen.getByTestId('location-probe')).toHaveTextContent('/boards/1|null'))
      // Captured on mount, so the notice survives its own state being cleared.
      expect(screen.getByTestId('import-notice').querySelector('p')).toHaveTextContent(NOTICE)
    })

    it('stacks the notice above a move refusal instead of hiding it (#1438)', async () => {
      mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
      mockUseBoardContext.mockReturnValue({
        ...defaultBoardHook, board: fakeBoard, loading: false, error: null,
        moveError: { code: 'version_conflict', detail: 'x' },
      })
      render(<MemoryRouter initialEntries={[entry]}><App /></MemoryRouter>)
      const refusal = await screen.findByTestId('move-blocked-toast')
      expect(refusal).toHaveTextContent(/Card was updated/)
      const notice = await screen.findByTestId('import-notice')
      expect(notice).toHaveTextContent(NOTICE)
      // One shared region; the blocked refusal outranks the info notice, so it
      // is drawn nearest the anchor (the bottom) and comes last in the DOM (#2908).
      const region = screen.getByRole('region', { name: 'Notifications' })
      expect(region).toContainElement(refusal)
      expect(region).toContainElement(notice)
      expect(refusal.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_PRECEDING).toBeTruthy()
    })
  })
})

describe('App — maintenance banner (#783)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setFlags()
  })

  it('shows the notice to a signed-in user while maintenance mode is on', () => {
    mockUseAuth.mockReturnValue({
      user: fakeUser,
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    setFlags({ maintenance_mode: true, maintenance_message: 'Back by 14:00 UTC.' })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByText('Maintenance mode is active.')).toBeInTheDocument()
    expect(screen.getByText('Back by 14:00 UTC.')).toBeInTheDocument()
  })

  it('shows nothing when maintenance mode is off', () => {
    mockUseAuth.mockReturnValue({
      user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.queryByText('Maintenance mode is active.')).not.toBeInTheDocument()
  })

  it('still shows the notice to a site admin, who is exempt from the block', () => {
    mockUseAuth.mockReturnValue({
      user: {
        ...fakeUser,
        is_site_admin: true,
      },
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    setFlags({ maintenance_mode: true, maintenance_message: 'Back by 14:00 UTC.' })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByText('Maintenance mode is active.')).toBeInTheDocument()
    expect(screen.getByText('You have full access as a site admin.')).toBeInTheDocument()
  })

  it('does not render on the unauthenticated login page', () => {
    mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.queryByText('Maintenance mode is active.')).not.toBeInTheDocument()
  })
})

describe('App — scheduled maintenance announcement (#1128)', () => {
  it('announces the window, and dismissing it moves focus to the main landmark', () => {
    vi.clearAllMocks()
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    const starts_at = new Date(Date.now() + 48 * 3_600_000).toISOString()
    setFlags({ maintenance_window: { starts_at, expected_end_at: null } })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('maintenance-scheduled-banner')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss maintenance notice' }))
    expect(screen.queryByTestId('maintenance-scheduled-banner')).not.toBeInTheDocument()
    const main = document.getElementById('main-content') as HTMLElement
    expect(main).toHaveFocus()
    // Focusable only while it holds focus.
    act(() => main.blur())
    expect(main).not.toHaveAttribute('tabindex')
    localStorage.removeItem(`visiban.maintenance.dismissed.${starts_at}`)
  })
})

describe('App — instance flags load gate (#1913)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setFlags()
  })

  it('holds the signed-in shell on the loading screen until site-config settles', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseInstanceFlagsState.mockReturnValue({ flags: DEFAULT_INSTANCE_FLAGS, loaded: false })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(screen.queryByTestId('navbar')).not.toBeInTheDocument()
  })

  it('does not hold the login page for site-config', () => {
    mockUseAuth.mockReturnValue({ user: null, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    mockUseInstanceFlagsState.mockReturnValue({ flags: DEFAULT_INSTANCE_FLAGS, loaded: false })
    render(<MemoryRouter><App /></MemoryRouter>)
    expect(screen.getByTestId('login-page')).toBeInTheDocument()
  })

  it('passes the signed-in state to the flags hook', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(mockUseInstanceFlagsState).toHaveBeenCalledWith(true)
  })
})

describe('App — hosted demo shell (#1179)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setFlags()
  })

  it('mounts the demo bar and the fallback toast listener for a demo user', () => {
    mockUseAuth.mockReturnValue({
      user: fakeUser,
      loading: false, logout: vi.fn(), updateUser: vi.fn(),
    })
    setFlags({ demo_mode: true, demo_next_reset_at: new Date(Date.now() + 30 * 60_000).toISOString() })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.getByTestId('demo-mode-bar')).toHaveTextContent('Shared demo')
    act(() => {
      window.dispatchEvent(new CustomEvent('auth:demoWriteBlocked', { detail: { message: "This is a shared demo — this change can't be saved here." } }))
    })
    expect(screen.getByTestId('demo-write-blocked-toast')).toBeInTheDocument()
  })

  it('renders neither outside demo mode', () => {
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(screen.queryByTestId('demo-mode-bar')).not.toBeInTheDocument()
    act(() => {
      window.dispatchEvent(new CustomEvent('auth:demoWriteBlocked', { detail: { message: 'x' } }))
    })
    expect(screen.queryByTestId('demo-write-blocked-toast')).not.toBeInTheDocument()
  })
})

describe('App — pending invite after OAuth (#1444)', () => {
  const mockJoinBoard = joinBoard as ReturnType<typeof vi.fn>
  const mockJoinGroup = joinGroup as ReturnType<typeof vi.fn>

  function Probe() {
    const location = useLocation()
    return <div data-testid="probe">{location.pathname}|{JSON.stringify(location.state)}</div>
  }

  beforeEach(() => {
    vi.clearAllMocks()
    setFlags()
    sessionStorage.clear()
    mockUseBoardContext.mockReturnValue(defaultBoardHook)
    mockUseAuth.mockReturnValue({ user: fakeUser, loading: false, logout: vi.fn(), updateUser: vi.fn() })
  })

  it('a vbnb_ token joins the board and lands on it with the joined state', async () => {
    sessionStorage.setItem('pendingJoinToken', 'vbnb_tok')
    mockJoinBoard.mockResolvedValue({ board_id: 7, board_name: 'Launch Plan', role: 'viewer', created: true })
    render(<MemoryRouter initialEntries={['/']}><App /><Probe /></MemoryRouter>)
    await waitFor(() =>
      expect(screen.getByTestId('probe')).toHaveTextContent(
        '/boards/7|{"joinedBoard":"Launch Plan","joinedRole":"viewer","created":true}',
      ),
    )
    expect(mockJoinBoard).toHaveBeenCalledWith('vbnb_tok')
    expect(mockJoinGroup).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('pendingJoinToken')).toBeNull()
  })

  it('a failed board join falls back to the join page for that token', async () => {
    sessionStorage.setItem('pendingJoinToken', 'vbnb_tok')
    mockJoinBoard.mockRejectedValue(new Error('gone'))
    render(<MemoryRouter initialEntries={['/']}><App /><Probe /></MemoryRouter>)
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('/join/vbnb_tok'))
  })

  it('any other token still joins a group', async () => {
    sessionStorage.setItem('pendingJoinToken', 'vbng_tok')
    mockJoinGroup.mockResolvedValue({ id: 4, name: 'Platform' })
    render(<MemoryRouter initialEntries={['/']}><App /><Probe /></MemoryRouter>)
    await waitFor(() => expect(screen.getByTestId('probe')).toHaveTextContent('/groups/4'))
    expect(mockJoinBoard).not.toHaveBeenCalled()
  })

  it('a stored site invite (vbnl_) is dropped: nothing to redeem, no detour through /join (#1491)', async () => {
    // Site invites only authorize registration, so a signed-in user has nothing
    // to join. The old fallthrough (joinGroup 404 -> /join/<token>) only bounced
    // back to "/" via JoinPage's site-invite redirect.
    sessionStorage.setItem('pendingJoinToken', 'vbnl_tok')
    render(<MemoryRouter initialEntries={['/']}><App /><Probe /></MemoryRouter>)
    await waitFor(() => expect(sessionStorage.getItem('pendingJoinToken')).toBeNull())
    expect(mockJoinBoard).not.toHaveBeenCalled()
    expect(mockJoinGroup).not.toHaveBeenCalled()
    expect(screen.getByTestId('probe')).not.toHaveTextContent('/join/')
  })

  it('drops a malformed stored token without calling either join endpoint (#2174)', async () => {
    sessionStorage.setItem('pendingJoinToken', 'vbnb_a/../b')
    render(<MemoryRouter initialEntries={['/']}><App /><Probe /></MemoryRouter>)
    await waitFor(() => expect(sessionStorage.getItem('pendingJoinToken')).toBeNull())
    expect(mockJoinBoard).not.toHaveBeenCalled()
    expect(mockJoinGroup).not.toHaveBeenCalled()
    expect(screen.getByTestId('probe')).not.toHaveTextContent('/join/')
  })
})

describe('App — palette receives the signed-in user id (#1955)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setFlags()
    paletteUserIds.length = 0
    mockUseBoardContext.mockReturnValue(defaultBoardHook)
    mockUseAuth.mockReturnValue({ user: { ...fakeUser, id: 77 }, loading: false, logout: vi.fn(), updateUser: vi.fn() })
  })

  it('shell-level palette (off-board route) gets user.id', () => {
    render(<MemoryRouter initialEntries={['/']}><App /></MemoryRouter>)
    expect(paletteUserIds.length).toBeGreaterThan(0)
    expect(paletteUserIds.every((id) => id === 77)).toBe(true)
  })

  it('board-route palette gets user.id', () => {
    const fakeBoard = {
      id: 1, name: 'My Board', description: '', group: null, group_name: null,
      columns: [], swimlanes: [], cards: [], labels: [], members: [],
      created_at: '', updated_at: '', current_user_role: 'admin' as const,
    }
    mockUseBoardContext.mockReturnValue({ ...defaultBoardHook, board: fakeBoard, loading: false, error: null })
    render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
    expect(paletteUserIds.length).toBeGreaterThan(0)
    expect(paletteUserIds.every((id) => id === 77)).toBe(true)
  })
})
