// #3614: leaving Settings from anywhere in the app asks before dropping unsaved work. The real shell
// (drawer, header, command palette, account menu) is covered by e2e/settings-leave-guard-3614.spec.ts.
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { BrowserRouter, Link, MemoryRouter, Route, Routes, useNavigate, useSearchParams } from 'react-router-dom'
import SettingsPage from '../pages/SettingsPage'
import { NavigationGuardProvider } from '../contexts/NavigationGuardProvider'
import { useNavigationGuard } from '../contexts/navigationGuard'
import type { User } from '../types'

const updateCurrentUser = vi.fn()
const createToken = vi.fn()
vi.mock('../api/auth', () => ({
  getTokenPolicy: () => Promise.resolve({ max_lifetime_days: null, default_lifetime_days: null, hard_max_lifetime_days: 365, max_tokens: 10 }),
  updateCurrentUser: (...a: unknown[]) => updateCurrentUser(...a),
  listTokens: () => Promise.resolve([]),
  createToken: (...a: unknown[]) => createToken(...a),
  getAuthProviders: () => Promise.resolve({ google: false, github: false, gitlab: false, oidc: false, oidc_name: null }),
  listConnectedAccounts: () => Promise.resolve([]),
}))
vi.mock('../context/ThemeContext', () => ({ useTheme: () => ({ preference: 'dark', setPreference: vi.fn() }) }))
vi.mock('../components/Layout/Navbar', () => ({
  default: function NavbarMock() {
    const navigate = useNavigate()
    return (
      <div>
        <Link to="/">Home link</Link>
        <Link to="/settings">Settings link</Link>
        <Link to="/settings?tab=about">About link</Link>
        <button type="button" onClick={() => { void navigate('/groups') }}>Go to groups</button>
      </div>
    )
  },
}))

const user = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane', last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false, has_usable_password: true,
} as User

function Home() { return <div>Home page<Link to="/settings">Open settings</Link></div> }

function renderApp(path = '/settings') {
  // A reload would start a fresh history; jsdom keeps one per file, so the entry is replaced and marked as the first.
  window.history.pushState(null, '', path)
  return render(
    <BrowserRouter>
      <NavigationGuardProvider>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/groups" element={<div>Groups page</div>} />
          <Route path="/settings" element={<SettingsPage user={user} onLogout={vi.fn()} onUserUpdated={vi.fn()} />} />
        </Routes>
      </NavigationGuardProvider>
    </BrowserRouter>,
  )
}

const edit = () => fireEvent.change(screen.getByLabelText('Last name'), { target: { value: 'Changed' } })
const prompt = () => screen.queryByRole('group', { name: 'Discard' })

beforeEach(() => { vi.clearAllMocks() })

describe('Settings leave guard for in-app navigation (#3614)', () => {
  it.each([['a link', 'link', 'Home link', 'Home page'], ['a navigate() call', 'button', 'Go to groups', 'Groups page']])(
    'asks when %s leaves with unsaved edits; Cancel stays, Discard goes', async (_n, role, name, page) => {
      renderApp()
      edit()
      const trigger = screen.getByRole(role, { name })
      trigger.focus()
      await userEvent.click(trigger)
      expect(prompt()).toHaveTextContent(/unsaved profile changes will be discarded/)
      expect(window.location.pathname).toBe('/settings')
      expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()

      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(prompt()).not.toBeInTheDocument()
      expect(screen.getByLabelText('Last name')).toHaveValue('Changed')
      expect(trigger).toHaveFocus()

      await userEvent.click(trigger)
      await userEvent.click(screen.getByTestId('leave-discard'))
      expect(await screen.findByText(page)).toBeInTheDocument()
    })

  it('asks before browser Back, puts the URL back, and Discard then goes back', async () => {
    renderApp('/')
    await userEvent.click(screen.getByRole('link', { name: 'Open settings' }))
    edit()
    act(() => { window.history.back() })
    await waitFor(() => expect(prompt()).toBeInTheDocument())
    await waitFor(() => expect(window.location.pathname).toBe('/settings'))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByLabelText('Last name')).toHaveValue('Changed')

    act(() => { window.history.back() })
    await waitFor(() => expect(prompt()).toBeInTheDocument())
    await waitFor(() => expect(window.location.pathname).toBe('/settings'))
    await userEvent.click(screen.getByTestId('leave-discard'))
    expect(await screen.findByText(/Home page/)).toBeInTheDocument()
    expect(window.location.pathname).toBe('/')
  })

  it('Escape goes back only after Discard', async () => {
    renderApp('/')
    await userEvent.click(screen.getByRole('link', { name: 'Open settings' }))
    edit()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(prompt()).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('leave-discard'))
    expect(await screen.findByText(/Home page/)).toBeInTheDocument()
  })

  it('Escape on the prompt cancels it, and a later Discard still goes where the link pointed', async () => {
    renderApp()
    edit()
    const link = screen.getByRole('link', { name: 'Home link' })
    await userEvent.click(link)
    await userEvent.keyboard('{Escape}')
    expect(prompt()).not.toBeInTheDocument()
    expect(link).toHaveFocus()
    expect(screen.getByLabelText('Last name')).toHaveValue('Changed')
    await userEvent.click(link)
    await userEvent.click(screen.getByTestId('leave-discard'))
    expect(await screen.findByText(/Home page/)).toBeInTheDocument()
  })

  it('asking again while the prompt is up brings focus back to it and uses the newest target', async () => {
    renderApp()
    edit()
    await userEvent.click(screen.getByRole('link', { name: 'Home link' }))
    await userEvent.click(screen.getByRole('button', { name: 'Go to groups' }))
    expect(screen.getAllByRole('group', { name: 'Discard' })).toHaveLength(1)
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus()
    await userEvent.click(screen.getByTestId('leave-discard'))
    expect(await screen.findByText('Groups page')).toBeInTheDocument()
  })

  it('asks before a link leaves a new access token on screen', async () => {
    createToken.mockResolvedValue({ id: 5, name: 'CI', prefix: 'vbn_abcd', token: 'vbn_new', scopes: ['read'], created_at: '2026-12-01T00:00:00Z', expires_at: null, last_used_at: null })
    renderApp('/settings?tab=access-tokens')
    await userEvent.type(await screen.findByTestId('token-name-input'), 'CI')
    await userEvent.click(screen.getByTestId('create-token-button'))
    await screen.findByTestId('new-token-reveal')
    // Another section of the same page drops the token too.
    await userEvent.click(screen.getByRole('link', { name: 'Settings link' }))
    expect(prompt()).toHaveTextContent("It won't be shown again")
    await userEvent.click(screen.getByRole('link', { name: 'Home link' }))
    expect(prompt()).toHaveTextContent("It won't be shown again")
    // Dismissing the token answers the question.
    await userEvent.click(screen.getByTestId('dismiss-token'))
    expect(prompt()).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('link', { name: 'Home link' }))
    expect(await screen.findByText(/Home page/)).toBeInTheDocument()
  })

  it('a link to the section on screen drops nothing, so it does not ask', async () => {
    renderApp()
    edit()
    await userEvent.click(screen.getByRole('link', { name: 'Settings link' }))
    expect(prompt()).not.toBeInTheDocument()
    expect(screen.getByLabelText('Last name')).toHaveValue('Changed')
    await userEvent.click(screen.getByRole('link', { name: 'About link' }))
    expect(prompt()).toBeInTheDocument()
  })

  it('does not ask with nothing unsaved, or after a save', async () => {
    updateCurrentUser.mockResolvedValue({ ...user, last_name: 'Changed' })
    renderApp()
    edit()
    await userEvent.click(screen.getByRole('button', { name: /^Save/ }))
    await waitFor(() => expect(updateCurrentUser).toHaveBeenCalled())
    await waitFor(() => expect(screen.queryByRole('button', { name: /^Save/ })).not.toBeInTheDocument())
    await userEvent.click(screen.getByRole('link', { name: 'Home link' }))
    expect(await screen.findByText(/Home page/)).toBeInTheDocument()
  })
})

describe('NavigationGuardProvider', () => {
  function Guarded({ onAsk }: { onAsk: (to: unknown) => void }) {
    const [, setParams] = useSearchParams()
    useNavigationGuard((to) => { onAsk(to); return true })
    return <button type="button" onClick={() => setParams({ a: '1' })}>Set params</button>
  }

  it('passes the target to the guard, and lets go when the guarded page unmounts', async () => {
    const onAsk = vi.fn()
    const page = (guarded: boolean) => (
      <MemoryRouter initialEntries={['/start']}>
        <NavigationGuardProvider>
          {guarded && <Guarded onAsk={onAsk} />}
          <Link to="/next?b=2">Next</Link>
          <Routes><Route path="/next" element={<div>Next page</div>} /><Route path="*" element={null} /></Routes>
        </NavigationGuardProvider>
      </MemoryRouter>
    )
    const { rerender } = render(page(true))
    await userEvent.click(screen.getByRole('button', { name: 'Set params' }))
    expect(onAsk).toHaveBeenLastCalledWith({ pathname: '/start', search: '?a=1' })
    await userEvent.click(screen.getByRole('link', { name: 'Next' }))
    expect(onAsk).toHaveBeenLastCalledWith({ pathname: '/next', search: '?b=2' })
    expect(screen.queryByText('Next page')).not.toBeInTheDocument()
    rerender(page(false))
    await userEvent.click(screen.getByRole('link', { name: 'Next' }))
    expect(await screen.findByText('Next page')).toBeInTheDocument()
  })

  it('a page outside the provider still renders and navigates', async () => {
    const onAsk = vi.fn()
    render(<MemoryRouter><Guarded onAsk={onAsk} /></MemoryRouter>)
    await userEvent.click(screen.getByRole('button', { name: 'Set params' }))
    expect(onAsk).not.toHaveBeenCalled()
  })
})
