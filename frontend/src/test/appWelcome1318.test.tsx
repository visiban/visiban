/** App wiring of the Welcome step (#1318): routing, the toast's gate, and what survives the redirects. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, useLocation } from 'react-router-dom'

vi.mock('../hooks/useInstanceFlagsState', async () => {
  const { DEFAULT_INSTANCE_FLAGS } = await import('../contexts/InstanceFlagsContext')
  return { useInstanceFlagsState: () => ({ flags: DEFAULT_INSTANCE_FLAGS, loaded: true }) }
})
vi.mock('../hooks/useLoadShellNavData', () => ({
  useLoadShellNavData: () => ({ loading: false, groups: [], boards: [], starredBoards: [], recentBoards: [] }),
}))
vi.mock('../api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/auth')>()),
  getCurrentUser: vi.fn(),
  getPendingSocialSignup: vi.fn(),
  submitSocialSignup: vi.fn(),
}))
vi.mock('../api/groups', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/groups')>()),
  joinGroup: vi.fn(),
}))
vi.mock('../components/Auth/LoginPage', () => ({
  default: ({ onLogin }: { onLogin: (u: User) => void }) => (
    <div data-testid="login-page">
      <button onClick={() => onLogin(USER)}>sign in</button>
    </div>
  ),
}))
vi.mock('../components/Auth/ForceChangePasswordModal', () => ({
  default: ({ user, onChanged }: { user: object; onChanged: (u: object) => void }) => (
    <button onClick={() => onChanged({ ...user, must_change_password: false })}>password changed</button>
  ),
}))
vi.mock('../components/Common/GlobalCommandPalette', () => ({ default: () => null }))
vi.mock('../context/ThemeServerSync', () => ({ ThemeServerSync: () => null }))
vi.mock('../components/Layout/NavDrawer', () => ({ default: () => null }))
vi.mock('../components/Layout/ShortcutsHelpHost', () => ({ default: () => null }))
vi.mock('../pages/Dashboard', () => ({ default: () => <div data-testid="dashboard" /> }))
vi.mock('../pages/GroupDetail', () => ({ default: () => <div data-testid="group-detail" /> }))
vi.mock('../pages/GroupsPage', () => ({ default: () => <div data-testid="groups-page" /> }))

import App from '../App'
import { getCurrentUser, getPendingSocialSignup, submitSocialSignup } from '../api/auth'
import { joinGroup } from '../api/groups'
import type { User } from '../types'

const currentUser = vi.mocked(getCurrentUser)
const USER = {
  id: 1, username: 'maya', email: 'm@example.com', first_name: 'Maya', last_name: '', avatar_url: '', display_name: '',
  is_site_admin: false, must_change_password: false, must_change_username: false,
} as User

/** The real interceptor announces every 401, the bootstrap read's included. */
const anonymous = () => {
  window.dispatchEvent(new Event('auth:sessionExpired'))
  return Promise.reject({ response: { status: 401 } })
}
function Where() {
  const { pathname, search } = useLocation()
  return <div data-testid="where">{pathname}{search}</div>
}
/** useAuth reads window.location, the routes read the MemoryRouter: set both, as a page load would. */
function open(path: string) {
  window.history.replaceState(null, '', path)
  return render(<MemoryRouter initialEntries={[path]}><App /><Where /></MemoryRouter>)
}
async function submitWelcome() {
  await userEvent.setup().click(await screen.findByRole('button', { name: 'Create account' }))
}

beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  vi.mocked(getPendingSocialSignup).mockResolvedValue({
    signup_id: 's', provider: 'gitlab', name: 'Maya', username: 'maya', email: 'm@example.com', email_verification: 'none',
  })
  vi.mocked(submitSocialSignup).mockResolvedValue({ status: 'signed_in' })
  currentUser.mockImplementationOnce(anonymous).mockResolvedValue(USER)
})

describe('App: /welcome (#1318)', () => {
  it('signs in, shows the toast and goes home', async () => {
    open('/welcome')
    await submitWelcome()
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument()
    expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/)
    expect(screen.getByTestId('signup-welcome')).toHaveTextContent('Welcome, Maya')
    expect(document.title).toContain('Home')
  })

  it('goes to the link opened before signing up', async () => {
    sessionStorage.setItem('returnTo', '/groups?q=a')
    open('/welcome')
    await submitWelcome()
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/groups?q=a'))
    expect(sessionStorage.getItem('returnTo')).toBeNull()
  })

  it('redeems a shareable invite that brought the person here', async () => {
    sessionStorage.setItem('pendingJoinToken', 'vbng_tok')
    vi.mocked(joinGroup).mockResolvedValue({ id: 7, name: 'G' } as never)
    open('/welcome')
    await submitWelcome()
    await waitFor(() => expect(joinGroup).toHaveBeenCalledWith('vbng_tok'))
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/groups/7'))
  })

  it('sends a signed-in visitor home without reading a sign-up', async () => {
    currentUser.mockReset().mockResolvedValue(USER)
    open('/welcome')
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument()
    expect(getPendingSocialSignup).not.toHaveBeenCalled()
    expect(screen.queryByTestId('signup-welcome')).not.toBeInTheDocument()
  })
})

describe('App: the silent sign-up return (#1318)', () => {
  beforeEach(() => { currentUser.mockReset().mockResolvedValue(USER) })

  it('shows the toast and cleans the URL', async () => {
    open('/?signed_up=1')
    expect(await screen.findByTestId('signup-welcome')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent(/^\/$/))
  })

  it('survives the redirect to a remembered link', async () => {
    sessionStorage.setItem('returnTo', '/groups?q=a')
    open('/?signed_up=1')
    expect(await screen.findByTestId('signup-welcome')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByTestId('where')).toHaveTextContent('/groups?q=a'))
  })

  it('waits for a forced change', async () => {
    currentUser.mockReset().mockResolvedValue({ ...USER, must_change_password: true })
    open('/?signed_up=1')
    const changed = await screen.findByRole('button', { name: 'password changed' })
    // A toast raised too early renders a tick after the button: let effects and timers run first.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)))
    expect(screen.queryByTestId('signup-welcome')).not.toBeInTheDocument()
    await userEvent.setup().click(changed)
    expect(await screen.findByTestId('signup-welcome')).toBeInTheDocument()
  })

  it('raises nothing without the parameter, or when nobody is signed in', async () => {
    const { unmount } = open('/')
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument()
    expect(screen.queryByTestId('signup-welcome')).not.toBeInTheDocument()
    unmount()
    currentUser.mockReset().mockImplementation(anonymous)
    open('/?signed_up=1')
    expect(await screen.findByTestId('login-page')).toBeInTheDocument()
    expect(screen.queryByTestId('signup-welcome')).not.toBeInTheDocument()
    // Whoever signs in next on this page is not the sign-up that returned.
    await userEvent.setup().click(screen.getByRole('button', { name: 'sign in' }))
    expect(await screen.findByTestId('dashboard')).toBeInTheDocument()
    expect(screen.queryByTestId('signup-welcome')).not.toBeInTheDocument()
  })
})
