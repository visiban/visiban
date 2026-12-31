import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'

const api = vi.hoisted(() => ({
  login: vi.fn(), register: vi.fn(), getCurrentUser: vi.fn(), getAuthProviders: vi.fn(),
  getSiteConfig: vi.fn(), resendRegistrationEmail: vi.fn(),
}))
vi.mock('../api/auth', () => api)

import LoginPage from '../components/Auth/LoginPage'
import ResendConfirmation from '../components/Auth/ResendConfirmation'

const PASSWORD = 'Sup3rS3cr3t!xyz'
const SAME_ANSWER = 'If that address is waiting to be confirmed, a new link is on its way.'
const WAITING = 'You can ask for a new link 3 minutes after the last one.'
const READY = "Didn't get it? Check your spam folder first."
const INVITE = /^Your invite is still here\. If you don't see the board or group/
const onLogin = vi.fn()

beforeEach(() => {
  vi.resetAllMocks()
  sessionStorage.clear()
  api.getAuthProviders.mockResolvedValue({ google: true, github: false, gitlab: false, oidc: false, oidc_name: null })
  api.getSiteConfig.mockResolvedValue({ registration_open: true, invite_email_available: false })
})
afterEach(() => { vi.useRealTimers(); sessionStorage.clear() })

function open(entry: string | { pathname: string; state: unknown } = '/') {
  return render(<MemoryRouter initialEntries={[entry]}><LoginPage onLogin={onLogin} /></MemoryRouter>)
}
const registerEntry = { pathname: '/', state: { authMode: 'register' } }

async function signUp(email = 'ada@example.com') {
  open(registerEntry)
  await userEvent.type(screen.getByLabelText('Email address'), email)
  await userEvent.type(screen.getByLabelText('Password'), PASSWORD)
  await userEvent.type(screen.getByLabelText('Confirm password'), PASSWORD)
  await userEvent.click(screen.getByRole('button', { name: 'Create account' }))
}
async function signIn(name: string) {
  api.login.mockRejectedValue({ response: { status: 400, data: { non_field_errors: ['E-mail is not verified.'], code: 'email_unverified' } } })
  open()
  await userEvent.type(screen.getByLabelText('Username or email'), name)
  await userEvent.type(screen.getByLabelText('Password'), PASSWORD)
  await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
}

describe('the sign-in page when an address has to be confirmed (#3647)', () => {
  it('sign-up: shows where the link went, asks for no session and keeps the invite', async () => {
    api.register.mockResolvedValue({ detail: 'sent', code: 'email_unverified' })
    sessionStorage.setItem('invite_token', 'vbnb_x')
    sessionStorage.setItem('pendingJoinToken', 'vbnb_x')
    sessionStorage.setItem('returnTo', '/join/vbnb_x')
    await signUp()
    const heading = await screen.findByRole('heading', { name: 'Check your email' })
    expect(heading).toHaveFocus()
    expect(screen.getByText('ada@example.com')).toBeInTheDocument()
    expect(screen.getByText(INVITE)).toBeInTheDocument()
    expect(api.getCurrentUser).not.toHaveBeenCalled()
    expect(onLogin).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('invite_token')).toBeNull()
    expect(sessionStorage.getItem('pendingJoinToken')).toBe('vbnb_x')
    expect(sessionStorage.getItem('returnTo')).toBe('/join/vbnb_x')
    expect(Object.keys(sessionStorage)).toHaveLength(2)
    // The card replaces the page: no form, no providers. A link was just sent, so it waits.
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument()
    expect(screen.queryByText(/Google/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Send a new link' })).toHaveAttribute('aria-disabled', 'true')
  })

  it('sign-up without the code signs in as before', async () => {
    api.register.mockResolvedValue({})
    api.getCurrentUser.mockResolvedValue({ id: 1 })
    await signUp()
    await waitFor(() => expect(onLogin).toHaveBeenCalledWith({ id: 1 }))
    expect(screen.queryByTestId('check-email-card')).not.toBeInTheDocument()
  })

  it('refused by email: resends to the typed address, and Back returns to a cleared form', async () => {
    await signIn('ada@example.com')
    expect(await screen.findByRole('heading', { name: 'Confirm your email to sign in' })).toHaveFocus()
    expect(screen.getByText('If your account has an email address, we sent a link to it. Open it, then sign in again. If it has none, ask your admin.')).toBeInTheDocument()
    expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument()
    expect(screen.queryByText(INVITE)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Back to sign in' }))
    expect(screen.getByLabelText('Username or email')).toHaveFocus()
    expect(screen.getByLabelText('Username or email')).toHaveValue('ada@example.com')
    expect(screen.getByLabelText('Password')).toHaveValue('')
  })

  it('refused by username: asks for the address', async () => {
    sessionStorage.setItem('pendingJoinToken', 'vbng_x')
    await signIn('ada')
    await screen.findByRole('heading', { name: 'Confirm your email to sign in' })
    expect(screen.getByLabelText('Email address')).not.toHaveFocus()
    expect(screen.getByText(INVITE)).toBeInTheDocument()
  })

  it('Back after a sign-up returns to sign in, not to sign-up', async () => {
    api.register.mockResolvedValue({ code: 'email_unverified' })
    await signUp()
    await userEvent.click(await screen.findByRole('button', { name: 'Back to sign in' }))
    expect(screen.getByRole('heading', { name: 'Sign in to Visiban' })).toBeInTheDocument()
    expect(screen.getByLabelText('Username or email')).toHaveValue('ada@example.com')
  })

  it('a refused provider sign-in shows the same card', async () => {
    open('/?auth_error=email_unverified')
    expect(await screen.findByRole('heading', { name: 'Confirm your email to sign in' })).toBeInTheDocument()
    expect(screen.getByLabelText('Email address')).toBeInTheDocument()
    expect(screen.queryByTestId('auth-error')).not.toBeInTheDocument()
  })

  it('any other refusal stays on the form', async () => {
    open()
    api.login.mockRejectedValue({ response: { status: 400, data: { non_field_errors: ['Unable to log in.'] } } })
    await userEvent.type(screen.getByLabelText('Username or email'), 'ada')
    await userEvent.type(screen.getByLabelText('Password'), PASSWORD)
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }))
    expect(await screen.findByText('Unable to log in.')).toBeInTheDocument()
  })
})

describe('ResendConfirmation (#3647)', () => {
  const button = () => screen.getByRole('button', { name: 'Send a new link' })
  const submit = async () => { await act(async () => { fireEvent.click(button()) }) }

  it('gives the same answer whatever the server says', async () => {
    for (const answer of [undefined, { detail: 'ok' }, { detail: 'no such account' }]) {
      api.resendRegistrationEmail.mockResolvedValue(answer)
      const { unmount } = render(<ResendConfirmation email="ada@example.com" justSent={false} />)
      expect(button()).toHaveAccessibleDescription(READY)
      await submit()
      expect(screen.getByRole('status')).toHaveTextContent(SAME_ANSWER)
      expect(button()).toHaveAttribute('aria-disabled', 'true')
      expect(button()).toHaveAccessibleDescription(WAITING)
      unmount()
    }
  })

  it('waits 3 minutes after a link was just sent, without a countdown', async () => {
    vi.useFakeTimers()
    api.resendRegistrationEmail.mockResolvedValue(undefined)
    render(<ResendConfirmation email="ada@example.com" justSent />)
    await submit()
    expect(api.resendRegistrationEmail).not.toHaveBeenCalled()
    act(() => { vi.advanceTimersByTime(179_000) })
    expect(button()).toHaveAccessibleDescription(WAITING)
    act(() => { vi.advanceTimersByTime(1_000) })
    expect(button()).not.toHaveAttribute('aria-disabled')
    await submit()
    expect(api.resendRegistrationEmail).toHaveBeenCalledWith('ada@example.com')
  })

  it.each([
    [{ 'retry-after': '600' }, 'Too many requests. Try again in about 10 minutes.', 600],
    [{}, 'Too many requests. Try again later.', 180],
  ])('a 429 waits as long as it says: %o', async (headers, text, seconds) => {
    vi.useFakeTimers()
    api.resendRegistrationEmail.mockRejectedValue({ response: { status: 429, headers } })
    render(<ResendConfirmation email="ada@example.com" justSent={false} />)
    await submit()
    expect(screen.getByRole('status')).toHaveTextContent(text)
    expect(screen.getByText("You can't ask for a new link yet.")).toBeInTheDocument()
    expect(screen.queryByText(WAITING)).not.toBeInTheDocument()
    act(() => { vi.advanceTimersByTime((seconds - 1) * 1000) })
    expect(button()).toHaveAttribute('aria-disabled', 'true')
    act(() => { vi.advanceTimersByTime(1000) })
    expect(screen.queryByText(text)).not.toBeInTheDocument()
    expect(screen.getByText(READY)).toBeInTheDocument()
    expect(button()).not.toHaveAttribute('aria-disabled')
  })

  it('an unusable address is a field error, here or from the server', async () => {
    render(<ResendConfirmation email={null} justSent={false} />)
    const field = screen.getByLabelText('Email address')
    await userEvent.type(field, 'ada')
    await submit()
    expect(api.resendRegistrationEmail).not.toHaveBeenCalled()
    expect(field).toHaveAccessibleDescription('Enter a valid email address.')
    expect(field).toHaveFocus()
    api.resendRegistrationEmail.mockRejectedValue({ response: { status: 400 } })
    await userEvent.type(field, '@x')
    expect(field).not.toHaveAttribute('aria-invalid')
    await submit()
    expect(field).toHaveAttribute('aria-invalid', 'true')
    expect(button()).not.toHaveAttribute('aria-disabled')
  })

  it('shows progress, clears the last answer, and a failure does not wait', async () => {
    let fail: (e: unknown) => void = () => {}
    api.resendRegistrationEmail.mockReturnValue(new Promise((_, reject) => { fail = reject }))
    render(<ResendConfirmation email="ada@example.com" justSent={false} />)
    await submit()
    expect(screen.getByRole('button', { name: 'Sending…' })).toHaveAttribute('aria-busy', 'true')
    await act(async () => fail(new Error('Network Error')))
    expect(screen.getByRole('status')).toHaveTextContent("Couldn't send the link. Please try again.")
    expect(button()).not.toHaveAttribute('aria-disabled')
    api.resendRegistrationEmail.mockReturnValue(new Promise(() => {}))
    await submit()
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
  })
})
