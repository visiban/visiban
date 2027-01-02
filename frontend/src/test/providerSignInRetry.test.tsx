/**
 * A provider sign-in that was canceled, failed or refused, and the next one in the same tab: which
 * invite goes along. Runs the real App, useAuth and axios client, so the signed-out 401 on the page
 * load that returns from the provider happens; only the network adapter and window.location are
 * stubbed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import client from '../api/client'
import { resetSiteConfigShare } from '../api/auth'
import App from '../App'

const INVITES = ['vbnl_site', 'vbng_group', 'vbnb_board']
const START = /\/accounts\/google\/login\/\?process=login/
const originalAdapter = client.defaults.adapter
const originalLocation = window.location
let signedIn: boolean
let posts: string[]

async function adapter(config: InternalAxiosRequestConfig) {
  const url = config.url ?? ''
  const answer = (data: unknown, status = 200) => ({ data, status, statusText: '', headers: {}, config })
  if (config.method === 'post') posts.push(url)
  if (url.endsWith('/auth/user/')) {
    if (!signedIn) throw new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, null, answer({}, 401))
    // A pending username change keeps the shell, and every request it makes, out of the test.
    return answer({ id: 1, username: 'kim', must_change_username: true })
  }
  if (url.includes('providers')) return answer({ google: true, github: false, gitlab: false, oidc: false, oidc_name: null })
  if (url.includes('config')) return answer({ registration_open: false, registration_mode: 'invite_only' })
  return answer({ id: 1, group_id: 1, group_name: 'G', board_id: 1, board_name: 'B', role: 'member', can_register: true })
}

/** A full page load: nothing but sessionStorage survives from the page before. */
function loadPage(path: string) {
  resetSiteConfigShare()
  window.location.href = ''
  return render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
}

/** Click the provider and return the address the browser goes to, from a link or from JoinPage's button. */
async function startSignIn() {
  const control = await screen.findByText('Continue with Google', undefined, { timeout: 5000 })
  const link = control.closest('a')
  if (link) return link.getAttribute('href') ?? ''
  await userEvent.click(control)
  return window.location.href
}

const inviteOf = (url: string) => new URL(url).searchParams.get('invite_token')

beforeEach(() => {
  signedIn = false
  posts = []
  sessionStorage.clear()
  client.defaults.adapter = adapter
  Object.defineProperty(window, 'location', { value: { ...originalLocation, href: '' }, writable: true, configurable: true })
})

afterEach(() => {
  client.defaults.adapter = originalAdapter
  Object.defineProperty(window, 'location', { value: originalLocation, writable: true, configurable: true })
  sessionStorage.clear()
})

describe.each(INVITES)('a sign-in started from the invite %s', (token) => {
  it.each(['oauth_canceled', 'oauth_failed'])('carries the invite again after %s, and after a reload', async (code) => {
    const invitePage = loadPage(`/join/${token}`)
    const first = await startSignIn()
    expect(first).toMatch(START)
    expect(inviteOf(first)).toBe(token)
    invitePage.unmount()

    const back = loadPage(`/?auth_error=${code}`)
    expect(await screen.findByRole('alert')).toHaveTextContent(/try again/)
    expect(inviteOf(await startSignIn())).toBe(token)
    back.unmount()

    loadPage('/')
    expect(inviteOf(await startSignIn())).toBe(token)
  })

  it('sends no invite once it was refused', async () => {
    const invitePage = loadPage(`/join/${token}`)
    await startSignIn()
    invitePage.unmount()

    const back = loadPage('/?auth_error=invite_expired')
    await screen.findByText(/This invite link has expired/)
    await waitFor(async () => expect(inviteOf(await startSignIn())).toBeNull())
    back.unmount()

    loadPage('/')
    expect(inviteOf(await startSignIn())).toBeNull()
  })

  it('sends no invite once a sign-in used it', async () => {
    const invitePage = loadPage(`/join/${token}`)
    await startSignIn()
    invitePage.unmount()

    signedIn = true
    const home = loadPage('/')
    await waitFor(() => expect(sessionStorage.getItem('invite_token')).toBeNull())
    home.unmount()

    signedIn = false
    loadPage('/')
    expect(inviteOf(await startSignIn())).toBeNull()
  })
})

describe('the newest invite wins', () => {
  it.each([
    ['vbnl_site', 'vbng_group'],
    ['vbng_group', 'vbnb_board'],
    ['vbnb_board', 'vbnl_site'],
  ])('%s, then %s', async (earlier, later) => {
    const first = loadPage(`/join/${earlier}`)
    await startSignIn()
    first.unmount()
    const second = loadPage(`/join/${later}`)
    expect(inviteOf(await startSignIn())).toBe(later)
    second.unmount()

    loadPage('/')
    expect(inviteOf(await startSignIn())).toBe(later)
  })

  it('also through the Sign in button of the invite page', async () => {
    sessionStorage.setItem('invite_token', 'vbnl_earlier')
    loadPage('/join/vbng_group')
    await userEvent.click(await screen.findByText('Sign in'))
    await screen.findByPlaceholderText('Username or email')
    expect(inviteOf(await startSignIn())).toBe('vbng_group')
  })
})

it('a sign-in without an invite sends none', async () => {
  loadPage('/')
  const url = await startSignIn()
  expect(url).toMatch(START)
  expect(inviteOf(url)).toBeNull()
  expect(posts).toEqual([])
})
