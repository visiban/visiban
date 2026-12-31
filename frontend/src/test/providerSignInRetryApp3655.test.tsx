/**
 * #3655: a second provider try still carries the invite after the full page load that returns from
 * the provider. Runs the real App, useAuth and axios client, so the signed-out 401 on that load
 * happens; only the network adapter is stubbed.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, type InternalAxiosRequestConfig } from 'axios'
import { MemoryRouter } from 'react-router-dom'
import client from '../api/client'
import App from '../App'

const originalAdapter = client.defaults.adapter
let starts: unknown[]

async function adapter(config: InternalAxiosRequestConfig) {
  const url = config.url ?? ''
  const answer = (data: unknown, status = 200) => ({ data, status, statusText: '', headers: {}, config })
  if (url.includes('/login/') && config.method === 'post') {
    starts.push(JSON.parse(config.data as string))
    return answer({ authorization_url: '#provider' })
  }
  if (url.endsWith('/auth/user/')) throw new AxiosError('Unauthorized', 'ERR_BAD_REQUEST', config, null, answer({}, 401))
  if (url.includes('providers')) return answer({ google: true, github: false, gitlab: false, oidc: false, oidc_name: null })
  if (url.includes('config')) return answer({ registration_open: false, registration_mode: 'invite_only' })
  return answer({ group_id: 1, group_name: 'G', board_id: 1, board_name: 'B', role: 'member', can_register: true })
}

const renderApp = (path: string) => render(<MemoryRouter initialEntries={[path]}><App /></MemoryRouter>)
const clickProvider = async () =>
  userEvent.click(await screen.findByRole('button', { name: 'Continue with Google' }, { timeout: 5000 }))

beforeEach(() => {
  starts = []
  sessionStorage.clear()
  client.defaults.adapter = adapter
})

afterEach(() => {
  client.defaults.adapter = originalAdapter
  sessionStorage.clear()
})

describe('a second provider try after returning from the provider', () => {
  it.each(['vbnl_site', 'vbng_group', 'vbnb_board'])('carries the invite again: %s', async (token) => {
    const first = renderApp(`/join/${token}`)
    await clickProvider()
    await waitFor(() => expect(starts).toHaveLength(1))
    first.unmount()

    renderApp('/')
    await clickProvider()
    await waitFor(() => expect(starts).toHaveLength(2))
    expect(starts).toEqual([{ invite_token: token }, { invite_token: token }])
  })
})
