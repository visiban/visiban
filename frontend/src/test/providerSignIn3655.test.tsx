/** #3655: the provider buttons start a sign-in through the API, on the login and invite pages. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import LoginPage from '../components/Auth/LoginPage'
import JoinPage from '../pages/JoinPage'

vi.mock('../api/auth', () => ({
  login: vi.fn(),
  register: vi.fn(),
  logout: vi.fn(),
  getCurrentUser: vi.fn(),
  getAuthProviders: vi.fn(),
  getSiteConfig: vi.fn(),
  startProviderSignIn: vi.fn(),
}))
vi.mock('../api/groups', () => ({ resolveJoinToken: vi.fn(), joinGroup: vi.fn() }))
vi.mock('../api/boards', () => ({ resolveBoardJoinToken: vi.fn(), joinBoard: vi.fn() }))

import { getAuthProviders, getSiteConfig, login, startProviderSignIn } from '../api/auth'
import { resolveJoinToken } from '../api/groups'

const mockStart = vi.mocked(startProviderSignIn)
const mockLogin = vi.mocked(login)
const URL_OK = { authorization_url: 'https://github.com/login/oauth/authorize?state=s' }

/** A start whose answer the test sends later. */
function deferredStart() {
  let resolve!: (v: { authorization_url: string }) => void
  let reject!: (e: unknown) => void
  mockStart.mockReturnValueOnce(new Promise((res, rej) => { resolve = res; reject = rej }))
  return { resolve: () => act(async () => resolve(URL_OK)), reject: (e: unknown) => act(async () => reject(e)) }
}

function renderLogin(url = '/', state: Record<string, unknown> = {}) {
  const [pathname, search] = url.split('?')
  return render(
    <MemoryRouter initialEntries={[{ pathname, search: search ? `?${search}` : '', state }]}>
      <Routes>
        <Route path="/" element={<LoginPage onLogin={vi.fn()} />} />
        <Route path="/forgot-password" element={<div>forgot page</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

function renderJoin(token = 'vbng_emailed') {
  return render(
    <MemoryRouter initialEntries={[`/join/${token}`]}>
      <Routes>
        <Route path="/join/:token" element={<JoinPage user={null} onLogin={vi.fn()} />} />
        <Route path="/" element={<div>login page</div>} />
      </Routes>
    </MemoryRouter>,
  )
}

const http = (status: number, data: unknown = {}) => ({ response: { status, data } })
const button = (name: string) => screen.getByRole('button', { name })
const restoreFromCache = (persisted: boolean) =>
  act(() => { window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted })) })

const originalLocation = window.location
let assign: ReturnType<typeof vi.fn>

beforeEach(() => {
  vi.clearAllMocks()
  mockStart.mockReset()
  sessionStorage.clear()
  assign = vi.fn()
  // jsdom does not implement navigation; capture it instead.
  Object.defineProperty(window, 'location', { configurable: true, value: { ...originalLocation, assign } })
  vi.mocked(getAuthProviders).mockResolvedValue({ google: true, github: true, gitlab: false, oidc: true, oidc_name: 'Okta' })
  vi.mocked(getSiteConfig).mockResolvedValue({ registration_open: true, registration_mode: 'open' } as never)
  vi.mocked(resolveJoinToken).mockResolvedValue({ group_id: 1, group_name: 'Engineering' } as never)
})

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  sessionStorage.clear()
})

describe.each([
  ['login page', () => renderLogin()],
  ['invite page', () => renderJoin()],
])('provider buttons on the %s', (_name, renderPage) => {
  it('open the provider the API answers, and stay pending until the page unloads', async () => {
    const start = deferredStart()
    const user = userEvent.setup()
    renderPage()
    const github = await screen.findByRole('button', { name: 'Continue with GitHub' })
    expect(github.className).toContain('hover:bg-')
    await user.click(github)

    const pressed = button('Opening GitHub…')
    expect(pressed).toHaveFocus()
    expect(pressed).toHaveAttribute('aria-disabled', 'true')
    expect(pressed).not.toBeDisabled()
    expect(pressed).toHaveClass('cursor-progress')
    expect(pressed).not.toHaveClass('opacity-40')
    expect(pressed.querySelector('svg')).not.toBeNull()
    for (const other of ['Continue with Okta', 'Continue with Google']) {
      expect(button(other)).toHaveAttribute('aria-disabled', 'true')
      expect(button(other)).not.toBeDisabled()
      expect(button(other)).toHaveClass('opacity-40', 'cursor-not-allowed')
    }
    for (const any of ['Opening GitHub…', 'Continue with Okta', 'Continue with Google']) {
      expect(button(any).className).not.toContain('hover:bg-')
    }
    expect(screen.getAllByRole('status').map((s) => s.textContent)).toContain('Opening GitHub…')

    await start.resolve()
    expect(assign).toHaveBeenCalledExactlyOnceWith(URL_OK.authorization_url)
    expect(button('Opening GitHub…')).toBeInTheDocument()
  })

  it('send one request for a double click or a second provider', async () => {
    deferredStart()
    const user = userEvent.setup()
    renderPage()
    await user.dblClick(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    await user.click(button('Continue with Google'))
    expect(mockStart).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['404', http(404), "Sign-in with Okta isn't available on this site right now. Choose another way to sign in, or ask an admin."],
    ['502', http(502), "Couldn't reach Okta. Try again in a few minutes, or choose another way to sign in."],
    ['429', http(429), 'Too many sign-in attempts. Wait a minute, then try again.'],
    ['403 from the CSRF check', http(403, { detail: 'CSRF Failed: CSRF token missing.' }), "Your browser's request couldn't be verified. Reload this page and try again. If it keeps happening, allow cookies for this site."],
    ['403 on a demo', http(403, { code: 'demo_read_only', detail: 'This is a shared demo.' }), 'This is a shared demo.'],
    ['network failure', new AxiosError('Network Error', 'ERR_NETWORK'), "Couldn't reach Visiban. Check your connection and try again."],
    ['timeout', new AxiosError('timeout of 20000ms exceeded', 'ECONNABORTED'), "Couldn't reach Visiban. Check your connection and try again."],
    ['500', http(500), "Couldn't start sign-in with Okta. Please try again."],
  ])('explain a failed start: %s', async (_case, failure, message) => {
    mockStart.mockRejectedValueOnce(failure)
    const user = userEvent.setup()
    renderPage()
    const okta = await screen.findByRole('button', { name: 'Continue with Okta' })
    await user.click(okta)
    const alert = await screen.findByTestId('auth-error')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert).toHaveTextContent(message)
    expect(alert).not.toHaveTextContent('CSRF')
    // Re-armed, with focus where the person left it.
    expect(button('Continue with Okta')).toBe(okta)
    expect(okta).toHaveFocus()
    expect(okta).not.toHaveAttribute('aria-disabled')
    expect(assign).not.toHaveBeenCalled()
  })

  it('refuse to open an address that is not http(s)', async () => {
    mockStart.mockResolvedValueOnce({ authorization_url: 'javascript:alert(1)' })
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    expect(await screen.findByTestId('auth-error')).toHaveTextContent("Couldn't start sign-in with GitHub. Please try again.")
    expect(assign).not.toHaveBeenCalled()
  })

  it('clear the last failure on the next press', async () => {
    mockStart.mockRejectedValueOnce(http(502))
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    await screen.findByTestId('auth-error')
    deferredStart()
    await user.click(button('Continue with GitHub'))
    expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument()
  })

  it('are ready again when Back restores the page from the browser cache', async () => {
    const start = deferredStart()
    const user = userEvent.setup()
    renderPage()
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    await start.resolve()
    restoreFromCache(false)
    expect(button('Opening GitHub…')).toBeInTheDocument()
    restoreFromCache(true)
    expect(button('Continue with GitHub')).not.toHaveAttribute('aria-disabled')
    mockStart.mockResolvedValueOnce(URL_OK)
    await user.click(button('Continue with GitHub'))
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(2))
  })
})

describe('login page', () => {
  it.each([
    ['answer', (s: ReturnType<typeof deferredStart>) => s.resolve()],
    ['failure', (s: ReturnType<typeof deferredStart>) => s.reject(http(502))],
  ])('a password sign-in cancels the start: a late %s changes nothing', async (_case, finish) => {
    const start = deferredStart()
    mockLogin.mockRejectedValueOnce(http(400, { non_field_errors: ['Wrong password.'] }))
    const user = userEvent.setup()
    renderLogin()
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    await user.type(screen.getByLabelText('Username or email'), 'maya')
    await user.type(screen.getByLabelText('Password'), 'secret-password')
    await user.click(button('Sign in'))
    expect(button('Continue with GitHub')).not.toHaveAttribute('aria-disabled')
    await finish(start)
    expect(assign).not.toHaveBeenCalled()
    expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument()
    expect(await screen.findByText('Wrong password.')).toBeInTheDocument()
  })

  it('switching to Create account cancels the start', async () => {
    const start = deferredStart()
    const user = userEvent.setup()
    renderLogin()
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    await user.click(button('Create account'))
    await start.resolve()
    expect(assign).not.toHaveBeenCalled()
    expect(button('Continue with GitHub')).not.toHaveAttribute('aria-disabled')
  })

  it('leaving the page cancels the start', async () => {
    const start = deferredStart()
    const user = userEvent.setup()
    renderLogin()
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    await user.click(button('Forgot password?'))
    await start.resolve()
    expect(assign).not.toHaveBeenCalled()
  })

  it('exploring the demo cancels the start', async () => {
    vi.mocked(getSiteConfig).mockResolvedValue({
      registration_open: true, demo_mode: true, demo_login: { username: 'demo', password: 'demo-pw' },
    } as never)
    mockLogin.mockRejectedValueOnce(http(500))
    const start = deferredStart()
    const user = userEvent.setup()
    renderLogin()
    const explore = await screen.findByRole('button', { name: 'Explore the demo' })
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    await user.click(explore)
    await start.resolve()
    expect(assign).not.toHaveBeenCalled()
  })

  it('a press clears the message a callback left', async () => {
    deferredStart()
    const user = userEvent.setup()
    renderLogin('/?auth_error=oauth_failed')
    expect(await screen.findByTestId('auth-error')).toBeInTheDocument()
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument()
  })

  it('the single button of "You already have an account" starts the same way, invite included', async () => {
    sessionStorage.setItem('invite_token', 'vbnl_abc')
    mockStart.mockRejectedValueOnce(http(502)).mockResolvedValueOnce(URL_OK)
    const user = userEvent.setup()
    renderLogin('/?auth_error=account_exists_provider&provider=google&via=github')
    await user.click(await screen.findByRole('button', { name: 'Continue with GitHub' }))
    expect(await screen.findByTestId('auth-error')).toHaveTextContent("Couldn't reach GitHub.")
    await user.click(button('Continue with GitHub'))
    await waitFor(() => expect(assign).toHaveBeenCalledWith(URL_OK.authorization_url))
    expect(mockStart).toHaveBeenLastCalledWith('github', 'vbnl_abc')
    expect(screen.queryByRole('button', { name: 'Continue with Google' })).not.toBeInTheDocument()
  })
})

describe('trying again after the provider is canceled or fails', () => {
  const press = async () => {
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }))
  }

  it('sends the invite from the invite link again, from Sign in', async () => {
    mockStart.mockResolvedValue(URL_OK)
    const invitePage = renderJoin('vbng_emailed')
    await press()
    invitePage.unmount()
    renderLogin('/?auth_error=oauth_failed')
    await press()
    expect(screen.getByLabelText('Username or email')).toBeInTheDocument()
    expect(mockStart.mock.calls).toEqual([['google', 'vbng_emailed'], ['google', 'vbng_emailed']])
  })

  it('sends none when the tab holds no invite', async () => {
    deferredStart()
    renderLogin('/?auth_error=oauth_failed')
    await press()
    expect(mockStart).toHaveBeenCalledExactlyOnceWith('google', undefined)
  })

  it('sends none after the invite was refused', async () => {
    sessionStorage.setItem('invite_token', 'vbnl_abc')
    deferredStart()
    renderLogin('/?auth_error=invite_used')
    await screen.findByTestId('auth-error')
    await press()
    expect(mockStart).toHaveBeenCalledExactlyOnceWith('google', undefined)
    expect(sessionStorage.getItem('invite_token')).toBeNull()
  })
})

describe('invite page', () => {
  it('remembers the invite for the way back before the start is answered', async () => {
    deferredStart()
    const user = userEvent.setup()
    renderJoin('vbng_emailed')
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }))
    expect(sessionStorage.getItem('pendingJoinToken')).toBe('vbng_emailed')
    expect(sessionStorage.getItem('returnTo')).toBe('/join/vbng_emailed')
    expect(mockStart).toHaveBeenCalledExactlyOnceWith('google', 'vbng_emailed')
  })

  it('leaving for the registration form cancels the start', async () => {
    const start = deferredStart()
    const user = userEvent.setup()
    renderJoin()
    await user.click(await screen.findByRole('button', { name: 'Continue with Google' }))
    await user.click(button('Create account and join'))
    expect(await screen.findByText('login page')).toBeInTheDocument()
    await start.resolve()
    expect(assign).not.toHaveBeenCalled()
  })
})
