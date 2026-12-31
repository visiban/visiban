import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useState } from 'react'
import type { EmailConfirmationStatus, SiteSettings } from '../types'

const api = vi.hoisted(() => ({
  getAdminSettings: vi.fn(), patchAdminSettings: vi.fn(),
  getEmailConfirmationStatus: vi.fn(), sendOwnConfirmationLink: vi.fn(),
}))
vi.mock('../api/auth', () => api)

import EmailConfirmationSection from '../components/Admin/EmailConfirmationSection'

const EMAIL = 'root@example.com'
const openEmail = vi.fn()
const openProfile = vi.fn()

const OFF = { require_email_confirmation: false, email_confirmation_mode: 'optional', email_confirmation_source: 'stored' } as SiteSettings
const ON = { require_email_confirmation: true, email_confirmation_mode: 'mandatory', email_confirmation_source: 'stored' } as SiteSettings
const UNDECIDED = { ...OFF, email_confirmation_source: 'default' } as SiteSettings
const READY: EmailConfirmationStatus = {
  own_email_confirmed: true, mail_available: true, link_requested: false, unconfirmed_active_users: 0,
  unconfirmed_site_admins: 0, active_users_without_email: 0, blocked_reason: null,
}
const OWN: EmailConfirmationStatus = { ...READY, own_email_confirmed: false, blocked_reason: 'own_email_unconfirmed' }

function Host({ initial, email }: { initial: SiteSettings; email: string }) {
  const [settings, setSettings] = useState(initial)
  return (
    <>
      <button type="button">elsewhere</button>
      <EmailConfirmationSection settings={settings} email={email} onSettings={setSettings} onOpenEmailSettings={openEmail} onOpenProfile={openProfile} />
    </>
  )
}

async function show(settings: SiteSettings, status: EmailConfirmationStatus | 'pending' | 'failed', email = EMAIL) {
  if (status === 'pending') api.getEmailConfirmationStatus.mockReturnValue(new Promise(() => {}))
  else if (status === 'failed') api.getEmailConfirmationStatus.mockRejectedValue(new Error('500'))
  else api.getEmailConfirmationStatus.mockResolvedValue(status)
  api.getAdminSettings.mockResolvedValue(settings)
  render(<Host initial={settings} email={email} />)
  if (status !== 'pending') await act(async () => {})
}

/** What `aria-describedby` points at, as written. */
const described = (el: HTMLElement) =>
  (el.getAttribute('aria-describedby') ?? '').split(' ').map((id) => document.getElementById(id)?.textContent).join(' ')
const toggle = () => screen.getByRole('switch', { name: 'Require email confirmation' })
const blocked = () => toggle().getAttribute('aria-disabled') === 'true'
const buttons = () => screen.queryAllByRole('button').map((b) => b.textContent).filter((t) => t !== 'elsewhere')
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }))
const line = () => screen.getByRole('status')
const refusal = { response: { status: 400, data: { require_email_confirmation: ['no'] } } }
async function openConfirm() {
  await userEvent.click(toggle())
  return screen.findByRole('group', { name: 'Turn on confirmation' })
}

beforeEach(() => { vi.resetAllMocks() })

describe('EmailConfirmationSection states (#3647)', () => {
  const TEST_FIRST = "Your address is confirmed, but that doesn't prove that mail from this server arrives. Send yourself a test email before you turn this on."
  const NOT_DECIDED = 'Not decided yet. Open a confirmation link sent to your own address and this turns on, because that proves mail arrives.'
  const NO_EMAIL = 'Your account has no email address. Add one in Settings → Profile.'
  it.each<[string, SiteSettings, EmailConfirmationStatus | 'pending' | 'failed', string, boolean, string[], string?]>([
    ['loading', OFF, 'pending', 'Checking email confirmation…', true, []],
    ['loading while on', ON, 'pending', 'Checking email confirmation…', false, []],
    ['failed while off', OFF, 'failed', "Couldn't check email confirmation.", true, ['Retry']],
    ['failed while on', ON, 'failed', "Couldn't check email confirmation.", false, ['Retry']],
    ['on without mail', ON, { ...READY, mail_available: false, blocked_reason: 'mail_unavailable' }, "Mail isn't set up, so people can't get confirmation links. Set up email, or turn this off.", false, ['Open email settings']],
    ['demo mode', OFF, { ...OWN, blocked_reason: 'demo_mode' }, "This can't be turned on in demo mode.", true, []],
    ['no mail', OFF, { ...OWN, blocked_reason: 'mail_unavailable' }, "Set up email first. Without it, people can't get a confirmation link.", true, ['Open email settings']],
    ['undecided', UNDECIDED, OWN, NOT_DECIDED, true, ['Send me a confirmation link', 'Keep it off']],
    ['undecided, link requested', UNDECIDED, { ...OWN, link_requested: true }, `We sent a link to ${EMAIL}. Opening it turns this on.`, true, ['Send another link', 'Keep it off']],
    ['off, own address unconfirmed', OFF, OWN, "Confirm your own address first, so you aren't locked out. The link doesn't turn this on; come back here afterward.", true, ['Send me a confirmation link']],
    ['undecided, no address', UNDECIDED, OWN, NO_EMAIL, true, ['Open profile settings', 'Keep it off'], ''],
    ['off, no address', OFF, OWN, NO_EMAIL, true, ['Open profile settings'], ''],
    ['off and ready', OFF, READY, TEST_FIRST, false, ['Open email settings']],
    ['undecided and ready', UNDECIDED, READY, TEST_FIRST, false, ['Open email settings', 'Keep it off']],
    ['pinned since the page loaded', OFF, { ...READY, blocked_reason: 'pinned' }, "This can't be changed here right now.", true, []],
  ])('%s', async (_name, settings, status, note, isBlocked, expected, email) => {
    await show(settings, status, email ?? EMAIL)
    expect(blocked()).toBe(isBlocked)
    expect(toggle()).toHaveAttribute('aria-checked', String(settings.require_email_confirmation))
    expect(described(toggle())).toBe(`People must confirm their email address before they can sign in. An address confirmed by a sign-in provider counts. ${note}`)
    expect(buttons()).toEqual(expected)
    if (isBlocked) {
      await userEvent.click(toggle())
      expect(api.getEmailConfirmationStatus).toHaveBeenCalledTimes(1)
      expect(api.patchAdminSettings).not.toHaveBeenCalled()
    }
  })

  it('on and working: no note, no buttons', async () => {
    await show(ON, READY)
    expect(blocked()).toBe(false)
    expect(toggle()).toHaveAccessibleDescription(/sign-in provider counts\.$/)
    expect(buttons()).toEqual([])
  })

  it.each([
    ['mandatory', true, 'On', ''],
    ['optional', false, 'Off', ' People get a link but can sign in without opening it.'],
    ['none', false, 'Off', ' No confirmation links are sent.'],
  ] as const)('pinned to %s: the value as text and no switch, even when the check fails', async (mode, on, value, extra) => {
    await show({ ...OFF, require_email_confirmation: on, email_confirmation_mode: mode, email_confirmation_source: 'environment' }, 'failed')
    expect(screen.queryByRole('switch')).not.toBeInTheDocument()
    expect(screen.getByText(value)).toBeInTheDocument()
    expect(screen.getByText(`Set on the server by EMAIL_VERIFICATION=${mode}, so it can't be changed here. To manage it here, remove that variable and restart Visiban.${extra}`)).toBeInTheDocument()
    expect(buttons()).toEqual([])
  })

  it('Retry checks again and keeps focus on the setting', async () => {
    await show(OFF, 'failed')
    api.getEmailConfirmationStatus.mockResolvedValue(READY)
    await press('Retry')
    await waitFor(() => expect(blocked()).toBe(false))
    expect(toggle()).toHaveFocus()
  })

  it('Open email settings goes there', async () => {
    await show(OFF, READY)
    await press('Open email settings')
    expect(openEmail).toHaveBeenCalledTimes(1)
  })
})

describe('turning it on', () => {
  it.each([
    [0, 0, 0, 'Everyone with an email address has confirmed it. No site admins are affected.', 'Everyone has an email address.'],
    [1, 1, 1, "1 active person hasn't confirmed yet. They get a link the next time they sign in. 1 of them is a site admin.", "1 active person has no email address. They'll be refused until an admin adds one."],
    [12, 3, 4, "12 active people haven't confirmed yet. They get a link the next time they sign in. 3 of them are site admins.", "4 active people have no email address. They'll be refused until an admin adds one."],
  ])('asks first, with counts read again: %i, %i, %i', async (people, admins, noEmail, first, second) => {
    await show(OFF, READY)
    api.getEmailConfirmationStatus.mockResolvedValue({ ...READY, unconfirmed_active_users: people, unconfirmed_site_admins: admins, active_users_without_email: noEmail })
    const group = await openConfirm()
    expect(within(group).getByText('Require everyone to confirm their email address?')).toBeInTheDocument()
    for (const text of [first, second, 'Existing sessions and API tokens keep working. Staff can still sign in at /admin/login/.']) {
      expect(within(group).getByText(text)).toBeInTheDocument()
    }
    // The question is announced by the shared region, so the description holds the rest only.
    expect(described(group).startsWith(first)).toBe(true)
    expect(within(group).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    expect(api.patchAdminSettings).not.toHaveBeenCalled()
  })

  it('moves the switch only after the save, then returns focus to it', async () => {
    await show(OFF, READY)
    await openConfirm()
    let saved: (s: SiteSettings) => void = () => {}
    api.patchAdminSettings.mockReturnValue(new Promise((resolve) => { saved = resolve }))
    await press('Turn on confirmation')
    expect(api.patchAdminSettings).toHaveBeenCalledWith({ require_email_confirmation: true })
    expect(screen.getByText('Turning on…')).toBeInTheDocument()
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    expect(toggle()).toHaveAttribute('aria-busy', 'true')
    // Escape is swallowed while the save runs.
    await userEvent.keyboard('{Escape}')
    expect(screen.getByRole('group', { name: 'Turn on confirmation' })).toBeInTheDocument()
    await act(async () => saved(ON))
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    expect(line()).toHaveTextContent('Email confirmation is now required.')
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    expect(toggle()).toHaveFocus()
  })

  it.each([['Cancel', () => press('Cancel')], ['Escape', () => userEvent.keyboard('{Escape}')]])('%s changes nothing and returns focus', async (_name, dismiss) => {
    await show(OFF, READY)
    await openConfirm()
    await dismiss()
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    expect(toggle()).toHaveFocus()
    expect(api.patchAdminSettings).not.toHaveBeenCalled()
  })

  it('shows the failed state when the check before the confirm fails', async () => {
    await show(OFF, READY)
    api.getEmailConfirmationStatus.mockRejectedValue(new Error('500'))
    await userEvent.click(toggle())
    expect(await screen.findByText("Couldn't check email confirmation.")).toBeInTheDocument()
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    expect(line()).toHaveTextContent("Couldn't check email confirmation. Nothing was changed.")
  })

  it('does not ask when something blocks it by then', async () => {
    await show(OFF, READY)
    api.getEmailConfirmationStatus.mockResolvedValue({ ...READY, mail_available: false, blocked_reason: 'mail_unavailable' })
    await userEvent.click(toggle())
    expect(await screen.findByText(/^Set up email first\./)).toBeInTheDocument()
    expect(line()).toHaveTextContent('Nothing was changed.')
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
  })

  it('a refused save closes the confirm and shows what blocks it', async () => {
    await show(OFF, READY)
    await openConfirm()
    api.patchAdminSettings.mockRejectedValue(refusal)
    api.getEmailConfirmationStatus.mockResolvedValue({ ...READY, blocked_reason: 'demo_mode' })
    await press('Turn on confirmation')
    expect(await screen.findByText("This can't be turned on in demo mode.")).toBeInTheDocument()
    expect(line()).toHaveTextContent('Nothing was changed.')
    expect(screen.queryByRole('group')).not.toBeInTheDocument()
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
    expect(toggle()).toHaveFocus()
  })

  it('a failed save says so', async () => {
    await show(OFF, READY)
    await openConfirm()
    api.patchAdminSettings.mockRejectedValue(new Error('500'))
    await press('Turn on confirmation')
    await waitFor(() => expect(line()).toHaveTextContent('Failed to save email confirmation. Please try again.'))
    expect(line()).toHaveClass('text-danger')
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })
})

describe('turning it off', () => {
  it('asks nothing, even when something blocks turning it on', async () => {
    await show(ON, { ...READY, mail_available: false, blocked_reason: 'mail_unavailable' })
    api.patchAdminSettings.mockResolvedValue(OFF)
    await userEvent.click(toggle())
    expect(api.patchAdminSettings).toHaveBeenCalledWith({ require_email_confirmation: false })
    await waitFor(() => expect(line()).toHaveTextContent("Email confirmation is no longer required. It won't turn on by itself."))
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })

  it('Keep it off stores the decision and moves focus to the switch', async () => {
    await show(UNDECIDED, OWN)
    api.patchAdminSettings.mockResolvedValue(OFF)
    await press('Keep it off')
    expect(api.patchAdminSettings).toHaveBeenCalledWith({ require_email_confirmation: false })
    await waitFor(() => expect(line()).toHaveTextContent("Email confirmation stays off. It won't turn on by itself."))
    expect(buttons()).toEqual(['Send me a confirmation link'])
    expect(toggle()).toHaveFocus()
  })
})

describe('the confirmation link', () => {
  it.each([[UNDECIDED, true, 'Open it to turn this on.'], [OFF, false, 'Open it to confirm your address.']])('says what opening it does', async (settings, turnsOn, end) => {
    await show(settings, OWN)
    let sent: (r: unknown) => void = () => {}
    api.sendOwnConfirmationLink.mockReturnValue(new Promise((resolve) => { sent = resolve }))
    await press('Send me a confirmation link')
    const button = screen.getByRole('button', { name: 'Sending…' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    await userEvent.click(button)
    expect(api.sendOwnConfirmationLink).toHaveBeenCalledTimes(1)
    await act(async () => sent({ detail: 'ok', turns_on_setting: turnsOn }))
    expect(line()).toHaveTextContent(`Link sent to ${EMAIL}. ${end}`)
    expect(screen.getByRole('button', { name: turnsOn ? 'Send another link' : 'Send me a confirmation link' })).toHaveFocus()
  })

  it('a 409 reads the state again', async () => {
    await show(UNDECIDED, OWN)
    api.sendOwnConfirmationLink.mockRejectedValue({ response: { status: 409, data: { code: 'already_confirmed' } } })
    api.getEmailConfirmationStatus.mockResolvedValue(READY)
    await press('Send me a confirmation link')
    await waitFor(() => expect(line()).toHaveTextContent('No link was sent. See the note above.'))
    expect(screen.getByText(/^Your address is confirmed/)).toBeInTheDocument()
    expect(toggle()).toHaveFocus()
  })

  it.each([
    [{ 'retry-after': '180' }, 'Too many links requested. Try again in about 3 minutes.'],
    [{ 'retry-after': '3600' }, 'Too many links requested. Try again in about 60 minutes.'],
    [{ 'retry-after': '20' }, 'Too many links requested. Try again in about 1 minute.'],
    [{}, 'Too many links requested. Try again later.'],
  ])('a 429 says how long to wait: %o', async (headers, text) => {
    await show(UNDECIDED, OWN)
    api.sendOwnConfirmationLink.mockRejectedValue({ response: { status: 429, headers } })
    await press('Send me a confirmation link')
    await waitFor(() => expect(line()).toHaveTextContent(text))
    expect(line()).toHaveClass('text-warning-on-tint')
  })

  it('an address another account has confirmed is said outright', async () => {
    await show(UNDECIDED, OWN)
    api.sendOwnConfirmationLink.mockRejectedValue({ response: { status: 409, data: { code: 'email_in_use' } } })
    await press('Send me a confirmation link')
    await waitFor(() => expect(line()).toHaveTextContent(`No link was sent. Another account has already confirmed ${EMAIL}. Change your address in Settings → Profile.`))
    expect(line()).toHaveClass('text-warning-on-tint')
    expect(screen.getByText(EMAIL, { selector: '[role="status"] span' })).toHaveClass('[overflow-wrap:anywhere]')
  })

  it('a mail server failure points at the email settings', async () => {
    await show(UNDECIDED, OWN)
    api.sendOwnConfirmationLink.mockRejectedValue({ response: { status: 502, data: { code: 'send_failed' } } })
    await press('Send me a confirmation link')
    await waitFor(() => expect(line()).toHaveTextContent("Couldn't send the link. Check the email settings in Site admin → Email, then try again."))
    expect(line()).toHaveClass('text-danger')
  })

  it('a blocked switch keeps a full-strength focus ring', async () => {
    await show(UNDECIDED, OWN)
    expect(toggle()).toHaveClass('opacity-40', 'focus:opacity-100')
  })

  it('Open profile settings goes there', async () => {
    await show(OFF, OWN, '')
    await press('Open profile settings')
    expect(openProfile).toHaveBeenCalledTimes(1)
  })

  it('any other failure can be tried again', async () => {
    await show(UNDECIDED, OWN)
    api.sendOwnConfirmationLink.mockRejectedValue({ response: { status: 500 } })
    await press('Send me a confirmation link')
    await waitFor(() => expect(line()).toHaveTextContent("Couldn't send the link. Please try again."))
    expect(line()).toHaveClass('text-danger')
  })
})

describe('coming back to the window', () => {
  const focusWindow = () => act(async () => { window.dispatchEvent(new Event('focus')) })

  it('shows and announces a setting the link turned on', async () => {
    await show(UNDECIDED, { ...OWN, link_requested: true })
    api.getAdminSettings.mockResolvedValue(ON)
    api.getEmailConfirmationStatus.mockResolvedValue(READY)
    await focusWindow()
    expect(toggle()).toHaveAttribute('aria-checked', 'true')
    expect(line()).toHaveTextContent('Email confirmation is now required.')
  })

  it('says nothing when nothing changed, and keeps what is shown when the check fails', async () => {
    await show(OFF, READY)
    api.getAdminSettings.mockRejectedValue(new Error('500'))
    api.getEmailConfirmationStatus.mockRejectedValue(new Error('500'))
    await focusWindow()
    expect(blocked()).toBe(false)
    expect(line()).toBeEmptyDOMElement()
  })

  it('does not read again while the confirm is open', async () => {
    await show(OFF, READY)
    await openConfirm()
    await focusWindow()
    expect(api.getAdminSettings).not.toHaveBeenCalled()
  })

  it('an answer that was on its way does not undo a save', async () => {
    await show(ON, READY)
    let late: (s: SiteSettings) => void = () => {}
    api.getAdminSettings.mockReturnValue(new Promise((resolve) => { late = resolve }))
    await focusWindow()
    api.patchAdminSettings.mockResolvedValue(OFF)
    await userEvent.click(toggle())
    await act(async () => late(ON))
    expect(toggle()).toHaveAttribute('aria-checked', 'false')
  })
})
