import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'

vi.mock('../api/auth', () => ({
  getPendingSocialSignup: vi.fn(),
  submitSocialSignup: vi.fn(),
  dropPendingSocialSignup: vi.fn(),
  getCurrentUser: vi.fn(),
  getAuthProviders: vi.fn(),
  resendRegistrationEmail: vi.fn(),
}))

import { dropPendingSocialSignup, getAuthProviders, getCurrentUser, getPendingSocialSignup, resendRegistrationEmail, submitSocialSignup } from '../api/auth'
import WelcomePage from '../pages/WelcomePage'
import { ToastProvider } from '../contexts/ToastContext'
import type { PendingSocialSignup, User } from '../types'

const get = vi.mocked(getPendingSocialSignup)
const submit = vi.mocked(submitSocialSignup)
const drop = vi.mocked(dropPendingSocialSignup)
const currentUser = vi.mocked(getCurrentUser)
const providers = vi.mocked(getAuthProviders)
const resend = vi.mocked(resendRegistrationEmail)

const PENDING: PendingSocialSignup = {
  signup_id: 'sig-a', provider: 'gitlab', name: 'Maya Reyes', username: 'maya',
  email: 'maya@example.com', email_verification: 'optional',
}
const USER = { id: 4, username: 'maya', display_name: 'Maya Reyes', first_name: '' } as User
const httpError = (status: number, data: unknown = {}) => ({ response: { status, data } })
const EMAIL_IN_USE = { email: ['User is already registered with this e-mail address.'] }

function Where() {
  const { pathname, search } = useLocation()
  return <div data-testid="where">{pathname}{search}</div>
}

function renderPage(onLogin = vi.fn()) {
  render(
    <MemoryRouter initialEntries={['/welcome']}>
      <ToastProvider>
        <Routes>
          <Route path="/welcome" element={<WelcomePage onLogin={onLogin} />} />
          <Route path="/" element={<Where />} />
        </Routes>
      </ToastProvider>
    </MemoryRouter>,
  )
  return onLogin
}

async function renderForm(over: Partial<PendingSocialSignup> = {}) {
  get.mockResolvedValue({ ...PENDING, ...over })
  const onLogin = renderPage()
  await screen.findByRole('button', { name: 'Create account' })
  return { onLogin, user: userEvent.setup() }
}

const createAccount = () => screen.getByRole('button', { name: /Creat(e|ing) account/ })

beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  drop.mockResolvedValue(undefined)
  providers.mockResolvedValue({ google: false, github: false, gitlab: true, oidc: true, oidc_name: 'Acme Login' })
  currentUser.mockRejectedValue(httpError(401))
})

describe('WelcomePage form (#1318)', () => {
  it('has a heading while the sign-up loads', () => {
    get.mockReturnValue(new Promise(() => {}))
    renderPage()
    expect(screen.getByText('Loading your sign-up…').closest('[role="status"]')).not.toBeNull()
    expect(screen.getByRole('heading', { level: 1, name: 'Finish creating your account' })).toBeInTheDocument()
  })

  it('prefills the form and focuses the heading', async () => {
    await renderForm()
    expect(screen.getByLabelText('Name')).toHaveValue('Maya Reyes')
    expect(screen.getByLabelText('Username')).toHaveValue('maya')
    expect(screen.getByLabelText('Email address')).toHaveValue('maya@example.com')
    expect(screen.getByText("You're signing up with GitLab.")).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('heading', { level: 1, name: 'Finish creating your account' })).toHaveFocus())
    expect(screen.getByLabelText('Name')).toHaveAttribute('autocomplete', 'name')
    expect(screen.getByLabelText('Username')).toHaveAttribute('autocomplete', 'username')
    expect(screen.getByLabelText('Email address')).toHaveAttribute('autocomplete', 'email')
  })

  it.each([
    ['none', 'maya@example.com', "GitLab didn't confirm this address."],
    ['optional', 'maya@example.com', "GitLab didn't confirm this address. We'll send a link to confirm it."],
    ['mandatory', 'maya@example.com', "GitLab didn't confirm this address. You'll need to confirm it before you can sign in."],
    ['none', '', "GitLab didn't share an email address."],
    ['optional', '', "GitLab didn't share an email address. We'll send a link to confirm it."],
  ] as const)('email hint: %s, "%s"', async (email_verification, email, hint) => {
    await renderForm({ email_verification, email })
    expect(screen.getByLabelText('Email address')).toHaveAccessibleDescription(hint)
  })

  it("names an OIDC provider with the instance's own name", async () => {
    await renderForm({ provider: 'oidc' })
    expect(await screen.findByText("You're signing up with Acme Login.")).toBeInTheDocument()
  })

  it('falls back to SSO when the provider list does not load', async () => {
    providers.mockRejectedValue(new Error('network'))
    await renderForm({ provider: 'oidc' })
    expect(screen.getByText("You're signing up with SSO.")).toBeInTheDocument()
  })
})

describe('WelcomePage submit (#1318)', () => {
  it('sends the edited values, raises the welcome toast and hands the user up', async () => {
    const { onLogin, user } = await renderForm()
    submit.mockResolvedValue({ status: 'signed_in' })
    currentUser.mockResolvedValue(USER)
    await user.clear(screen.getByLabelText('Username'))
    await user.type(screen.getByLabelText('Username'), 'maya.r')
    await user.click(createAccount())
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(USER))
    expect(submit).toHaveBeenCalledWith({ signup_id: 'sig-a', name: 'Maya Reyes', username: 'maya.r', email: 'maya@example.com' })
    const toast = screen.getByTestId('signup-welcome')
    expect(toast).toHaveTextContent('Welcome, Maya Reyes')
    expect(toast).toHaveTextContent('Your username is @maya. You can change it in Settings.')
  })

  it('ignores a second press while one is running, and keeps focus on the button', async () => {
    const { user } = await renderForm()
    submit.mockReturnValue(new Promise(() => {}))
    await user.click(createAccount())
    await user.click(createAccount())
    await user.click(screen.getByRole('button', { name: 'Sign in instead' }))
    expect(submit).toHaveBeenCalledTimes(1)
    expect(drop).not.toHaveBeenCalled()
    expect(createAccount()).toHaveTextContent('Creating account…')
    expect(createAccount()).toHaveAttribute('aria-disabled', 'true')
    expect(createAccount()).toBeEnabled()
    expect(screen.getByRole('button', { name: 'Sign in instead' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('asks for the confirmation email when nobody is signed in yet', async () => {
    const { onLogin, user } = await renderForm({ email_verification: 'mandatory' })
    sessionStorage.setItem('invite_token', 'spent')
    submit.mockResolvedValue({ status: 'verify_email' })
    await user.click(createAccount())
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Check your email' })).toHaveFocus())
    expect(screen.getByText(
      "If maya@example.com can be used for a new account, we've sent a link to it. Open the link, then sign in with GitLab.",
    )).toBeInTheDocument()
    expect(onLogin).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('invite_token')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Back to sign in' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/')
  })

  it('"Check your email" can send a new link to the address entered, after a wait (#3647)', async () => {
    const { user } = await renderForm({ email_verification: 'mandatory' })
    submit.mockResolvedValue({ status: 'verify_email' })
    await user.click(createAccount())
    await screen.findByRole('heading', { name: 'Check your email' })
    const again = screen.getByRole('button', { name: 'Send a new link' })
    expect(again).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument()
    await user.click(again)
    expect(resend).not.toHaveBeenCalled()
  })

  it('shows a field error, focuses that field and keeps what was typed', async () => {
    const { user } = await renderForm()
    submit.mockRejectedValue(httpError(400, { username: ['A user with that username already exists.'], email: ['Enter a valid email address.'] }))
    await user.type(screen.getByLabelText('Name'), ' Jr')
    await user.click(createAccount())
    const username = screen.getByLabelText('Username')
    await waitFor(() => expect(username).toHaveFocus())
    expect(username).toHaveAccessibleDescription('A user with that username already exists.')
    expect(username).toBeInvalid()
    expect(screen.getByLabelText('Email address')).toBeInvalid()
    expect(screen.getByLabelText('Name')).toHaveValue('Maya Reyes Jr')
    expect(screen.queryByRole('button', { name: 'Sign in to that account' })).not.toBeInTheDocument()
  })

  it('an address in use offers to sign in to that account, and keeps the sign-up', async () => {
    const { user } = await renderForm()
    submit.mockRejectedValue(httpError(400, EMAIL_IN_USE))
    await user.click(createAccount())
    await user.click(await screen.findByRole('button', { name: 'Sign in to that account' }))
    expect(screen.getByTestId('where')).toHaveTextContent('/?auth_error=account_exists&provider=gitlab')
    expect(drop).not.toHaveBeenCalled()
  })

  it.each([
    [429, {}, 'Too many attempts. Wait a minute and try again.'],
    [500, {}, "Couldn't create your account. Try again."],
    [403, { detail: 'CSRF Failed' }, "Couldn't create your account. Try again."],
    [400, { signup_id: ['Required.'] }, "Couldn't create your account. Try again."],
  ])('%s with no field to blame is said above the button', async (status, data, message) => {
    const { user } = await renderForm()
    submit.mockRejectedValue(httpError(status, data))
    await user.click(createAccount())
    expect(await screen.findByText(message)).toHaveAttribute('role', 'alert')
    expect(createAccount()).not.toHaveAttribute('aria-disabled')
  })

  it('a lost answer does not claim that no account was created', async () => {
    const { user } = await renderForm()
    submit.mockRejectedValue(new Error('network'))
    await user.click(createAccount())
    expect(await screen.findByText("We couldn't tell if your account was created. Try again.")).toHaveAttribute('role', 'alert')
  })

  it('a refusal with a code goes to the sign-in page that explains it', async () => {
    const { user } = await renderForm()
    submit.mockRejectedValue(httpError(403, { code: 'invite_revoked', detail: 'x' }))
    await user.click(createAccount())
    expect(await screen.findByTestId('where')).toHaveTextContent('/?auth_error=invite_revoked')
  })

  it('"Sign in instead" drops the sign-up, and leaves even if that fails', async () => {
    const { user } = await renderForm()
    drop.mockRejectedValue(new Error('network'))
    await user.click(screen.getByRole('button', { name: 'Sign in instead' }))
    expect(drop).toHaveBeenCalledTimes(1)
    expect(await screen.findByTestId('where')).toHaveTextContent('/')
  })
})

describe('WelcomePage when the sign-up is gone (#1318)', () => {
  /** A reload or Back: a fresh page whose server-side sign-up is used up. */
  async function reload() {
    cleanup()
    get.mockRejectedValue(httpError(410))
    renderPage()
  }

  it('a reload after "Check your email" shows that card again, without storing the address', async () => {
    const { user } = await renderForm({ email_verification: 'mandatory' })
    submit.mockResolvedValue({ status: 'verify_email' })
    await user.click(createAccount())
    await screen.findByRole('heading', { name: 'Check your email' })
    expect(JSON.stringify({ ...sessionStorage })).not.toContain('maya@example.com')
    await reload()
    expect(await screen.findByRole('heading', { name: 'Check your email' })).toBeInTheDocument()
    expect(screen.getByText(
      "If the address you entered can be used for a new account, we've sent a link to it. Open the link, then sign in the same way.",
    )).toBeInTheDocument()
    // The address isn't stored, so a new link asks for it.
    expect(screen.getByLabelText('Email address')).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Send a new link' })).toBeInTheDocument()
  })

  it('a reload after a lost answer does not promise that no account exists outright', async () => {
    const { user } = await renderForm()
    submit.mockRejectedValue(new Error('network'))
    await user.click(createAccount())
    await screen.findByText("We couldn't tell if your account was created. Try again.")
    await reload()
    expect(await screen.findByRole('heading', { name: 'This sign-up has expired' })).toBeInTheDocument()
    expect(screen.getByText("For your security, we only hold it for 10 minutes. If you didn't finish it, no account was created.")).toBeInTheDocument()
  })

  it('a new sign-up forgets the last one', async () => {
    sessionStorage.setItem('welcomeProgress', 'check_email')
    await renderForm()
    expect(sessionStorage.getItem('welcomeProgress')).toBeNull()
  })

  it('works without sessionStorage', async () => {
    const blocked = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    const { onLogin, user } = await renderForm()
    submit.mockResolvedValue({ status: 'signed_in' })
    currentUser.mockResolvedValue(USER)
    await user.click(createAccount())
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(USER))
    blocked.mockRestore()
  })

  it('an expired sign-up does not leave its invite or link to the next person', async () => {
    sessionStorage.setItem('pendingJoinToken', 'vbng_tok')
    sessionStorage.setItem('invite_token', 'vbng_tok')
    sessionStorage.setItem('returnTo', '/boards/5')
    get.mockRejectedValue(httpError(410))
    renderPage()
    await screen.findByRole('heading', { name: 'This sign-up has expired' })
    expect(sessionStorage.getItem('pendingJoinToken')).toBeNull()
    expect(sessionStorage.getItem('invite_token')).toBeNull()
    expect(sessionStorage.getItem('returnTo')).toBeNull()
  })

  it('"Sign in instead" keeps the invite', async () => {
    const { user } = await renderForm()
    sessionStorage.setItem('pendingJoinToken', 'vbng_tok')
    await user.click(screen.getByRole('button', { name: 'Sign in instead' }))
    await screen.findByTestId('where')
    expect(sessionStorage.getItem('pendingJoinToken')).toBe('vbng_tok')
  })

  it('expired before the form: promises no account only for an unfinished sign-up', async () => {
    get.mockRejectedValue(httpError(410))
    renderPage()
    await waitFor(() => expect(screen.getByRole('heading', { name: 'This sign-up has expired' })).toHaveFocus())
    expect(screen.getByText("For your security, we only hold it for 10 minutes. If you didn't finish it, no account was created.")).toBeInTheDocument()
  })

  it('expired on submit: does not promise that no account exists outright', async () => {
    const { user } = await renderForm()
    submit.mockRejectedValue(httpError(410))
    await user.click(createAccount())
    expect(await screen.findByRole('heading', { name: 'This sign-up has expired' })).toBeInTheDocument()
    expect(screen.getByText("For your security, we only hold it for 10 minutes. If you didn't finish it, no account was created.")).toBeInTheDocument()
  })

  it('a submit that lost to its own twin continues as signed in', async () => {
    const { onLogin, user } = await renderForm()
    submit.mockRejectedValue(httpError(410))
    currentUser.mockResolvedValue(USER)
    await user.click(createAccount())
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith(USER))
  })

  it('a failed load is not called expired, and can be retried', async () => {
    get.mockRejectedValueOnce(httpError(500)).mockResolvedValueOnce(PENDING)
    renderPage()
    await waitFor(() => expect(screen.getByRole('heading', { name: "This page didn't load" })).toHaveFocus())
    await userEvent.setup().click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByLabelText('Username')).toHaveValue('maya')
  })

  it('a 410 whose session check fails is a load failure, not an expiry', async () => {
    get.mockRejectedValue(httpError(410))
    currentUser.mockRejectedValue(new Error('network'))
    renderPage()
    expect(await screen.findByRole('heading', { name: "This page didn't load" })).toBeInTheDocument()
  })
})
