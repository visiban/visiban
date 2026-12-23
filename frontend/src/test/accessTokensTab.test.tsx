import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { PersonalAccessToken, CreatedPersonalAccessToken } from '../types'

vi.mock('../api/auth', () => ({
  updateCurrentUser: vi.fn(),
  changePassword: vi.fn(),
  listTokens: vi.fn(),
  createToken: vi.fn(),
  revokeToken: vi.fn(),
  getTokenPolicy: vi.fn(),
}))

vi.mock('../api/boards', () => ({ getBoards: vi.fn(() => Promise.resolve([])) }))
vi.mock('../context/ThemeContext', () => ({
  useTheme: () => ({ preference: 'dark', setPreference: vi.fn() }),
  ThemeProvider: ({ children }: { children: React.ReactNode }) => children,
}))

import { listTokens, createToken, revokeToken, getTokenPolicy } from '../api/auth'
const mockGetTokenPolicy = getTokenPolicy as ReturnType<typeof vi.fn>
const NO_POLICY = { max_lifetime_days: null, default_lifetime_days: null, hard_max_lifetime_days: 365, max_tokens: 10 }
const utcDateIn = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)
const mockListTokens = listTokens as ReturnType<typeof vi.fn>
const mockCreateToken = createToken as ReturnType<typeof vi.fn>
const mockRevokeToken = revokeToken as ReturnType<typeof vi.fn>

// We render AccessTokensTab by rendering SettingsPage with the tab active.
// It's simpler to test the tab in isolation by rendering it via SettingsPage.
// However the component is not exported directly, so we test it through the page.
// To avoid mounting the full page (Navbar etc.), we import and render the full page
// and switch to the access-tokens tab.

import { MemoryRouter } from 'react-router-dom'

const mockNavigate = vi.fn()
vi.mock('react-router-dom', async () => {
  const actual = await vi.importActual<typeof import('react-router-dom')>('react-router-dom')
  return { ...actual, useNavigate: () => mockNavigate }
})
import SettingsPage from '../pages/SettingsPage'
import { announced, expectNoLiveRegionAncestor } from './confirmAnnouncer'
import type { User } from '../types'

const fakeUser: User = {
  id: 1,
  username: 'alice',
  email: 'alice@example.com',
  first_name: 'Alice',
  last_name: 'Smith',
  avatar_url: '',
  display_name: 'Alice Smith',
  is_site_admin: false,
  must_change_password: false, must_change_username: false,
}

const token1: PersonalAccessToken = {
  id: 1,
  name: 'CI pipeline',
  prefix: 'vbn_1234',
  created_at: '2026-01-01T00:00:00Z',
  last_used_at: null,
  expires_at: null,
  scopes: ['read', 'write'],
}

const token2: PersonalAccessToken = {
  id: 2,
  name: 'Local dev',
  prefix: 'vbn_5678',
  created_at: '2026-01-02T00:00:00Z',
  last_used_at: null,
  expires_at: '2027-01-02T00:00:00Z',
  // Legacy token issued before #1110 — scopes is null, not [].
  scopes: null,
}

function renderPage() {
  return render(
    <MemoryRouter>
      <SettingsPage user={fakeUser} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
    </MemoryRouter>
  )
}

async function switchToAccessTokensTab() {
  const tab = screen.getByRole('button', { name: 'Access tokens' })
  await userEvent.click(tab)
}

describe('AccessTokensTab', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListTokens.mockResolvedValue([])
    mockGetTokenPolicy.mockResolvedValue(NO_POLICY)
  })

  it('renders the tab navigation item', () => {
    renderPage()
    expect(screen.getByRole('button', { name: 'Access tokens' })).toBeInTheDocument()
  })

  it('shows no-tokens message when list is empty', async () => {
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => {
      expect(screen.getByTestId('no-tokens-message')).toBeInTheDocument()
    })
  })

  // #1374 — fetchTokens had no catch at all, so a failed load left the user
  // staring at "No access tokens yet." indistinguishable from a real empty list.
  it('shows an error instead of the empty-state message when loading tokens fails', async () => {
    mockListTokens.mockRejectedValue(new Error('network error'))
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => {
      expect(screen.getByTestId('tokens-load-error')).toHaveTextContent('Failed to load access tokens.')
    })
    expect(screen.queryByTestId('no-tokens-message')).not.toBeInTheDocument()
  })

  it('renders existing tokens', async () => {
    mockListTokens.mockResolvedValue([token1, token2])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => {
      expect(screen.getByText('CI pipeline')).toBeInTheDocument()
      expect(screen.getByText('Local dev')).toBeInTheDocument()
    })
  })

  it('shows token prefix for each token', async () => {
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => {
      expect(screen.getByText('vbn_1234…')).toBeInTheDocument()
    })
  })

  it('creates a token and shows the one-time reveal panel', async () => {
    const created: CreatedPersonalAccessToken = {
      ...token1,
      token: 'vbn_1234abcd5678efgh9012ijkl3456mnop7890qrst',
    }
    mockCreateToken.mockResolvedValue(created)
    mockListTokens.mockResolvedValue([]).mockResolvedValueOnce([]).mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('create-token-form')).toBeInTheDocument())

    await userEvent.type(screen.getByTestId('token-name-input'), 'CI pipeline', { delay: null })
    await userEvent.click(screen.getByTestId('create-token-button'))

    await waitFor(() => {
      expect(screen.getByTestId('new-token-reveal')).toBeInTheDocument()
      expect(screen.getByTestId('new-token-value')).toHaveTextContent(created.token)
    })
    expect(mockCreateToken).toHaveBeenCalledWith('CI pipeline', undefined, ['read', 'write'])
  })

  // #1934 — default selection is read+write, so an untouched form mints the
  // same token as before; mcp:* is opt-in.
  it('pre-checks read and write only', async () => {
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('token-scopes')).toBeInTheDocument())
    expect(screen.getByTestId('token-scope-read')).toBeChecked()
    expect(screen.getByTestId('token-scope-write')).toBeChecked()
    expect(screen.getByTestId('token-scope-mcp:read')).not.toBeChecked()
    expect(screen.getByTestId('token-scope-mcp:write')).not.toBeChecked()
    expect(screen.getByTestId('token-scopes')).toHaveTextContent('An MCP client needs mcp:read to use this token')
  })

  it('sends mcp:read when the user opts in', async () => {
    mockCreateToken.mockResolvedValue({ ...token1, token: 'vbn_x' })
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('create-token-form')).toBeInTheDocument())
    await userEvent.type(screen.getByTestId('token-name-input'), 'claude', { delay: null })
    await userEvent.click(screen.getByTestId('token-scope-read'))
    await userEvent.click(screen.getByTestId('token-scope-write'))
    await userEvent.click(screen.getByTestId('token-scope-mcp:read'))
    await userEvent.click(screen.getByTestId('create-token-button'))
    await waitFor(() => expect(mockCreateToken).toHaveBeenCalledWith('claude', undefined, ['mcp:read']))
  })

  it('blocks submit when no scope is selected', async () => {
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('create-token-form')).toBeInTheDocument())
    await userEvent.type(screen.getByTestId('token-name-input'), 'none', { delay: null })
    await userEvent.click(screen.getByTestId('token-scope-read'))
    await userEvent.click(screen.getByTestId('token-scope-write'))
    expect(screen.getByTestId('token-scopes-error')).toBeInTheDocument()
    expect(screen.getByTestId('create-token-button')).toHaveAttribute('aria-disabled', 'true')
    fireEvent.submit(screen.getByTestId('create-token-form'))
    expect(mockCreateToken).not.toHaveBeenCalled()
  })

  it('shows the admin scope only to site admins', async () => {
    const { unmount } = renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('token-scopes')).toBeInTheDocument())
    expect(screen.queryByTestId('token-scope-admin')).not.toBeInTheDocument()
    unmount()
    render(
      <MemoryRouter>
        <SettingsPage user={{ ...fakeUser, is_site_admin: true }} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
      </MemoryRouter>
    )
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('token-scope-admin')).not.toBeChecked())
  })

  it('shows each token scopes in the list, flagging legacy tokens', async () => {
    mockListTokens.mockResolvedValue([token1, token2])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('token-scopes-1')).toHaveTextContent('readwrite'))
    expect(screen.getByTestId('token-scopes-2')).toHaveTextContent('Legacy: full REST access')
  })

  it('dismisses the reveal panel when the user confirms copy', async () => {
    const created: CreatedPersonalAccessToken = {
      ...token1,
      token: 'vbn_1234abcd5678efgh9012ijkl3456mnop7890qrst',
    }
    mockCreateToken.mockResolvedValue(created)
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('create-token-form')).toBeInTheDocument())

    await userEvent.type(screen.getByTestId('token-name-input'), 'CI pipeline', { delay: null })
    await userEvent.click(screen.getByTestId('create-token-button'))
    await waitFor(() => expect(screen.getByTestId('new-token-reveal')).toBeInTheDocument())

    await userEvent.click(screen.getByTestId('dismiss-token'))
    expect(screen.queryByTestId('new-token-reveal')).not.toBeInTheDocument()
  })

  it('shows error when create fails', async () => {
    mockCreateToken.mockRejectedValue({ response: { data: { detail: 'Maximum tokens reached.' } } })
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('create-token-form')).toBeInTheDocument())

    await userEvent.type(screen.getByTestId('token-name-input'), 'bad', { delay: null })
    await userEvent.click(screen.getByTestId('create-token-button'))

    await waitFor(() => {
      expect(screen.getByText('Maximum tokens reached.')).toBeInTheDocument()
    })
  })

  it('asks for confirmation before revoking a token', async () => {
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId(`revoke-${token1.id}`)).toBeInTheDocument())

    await userEvent.click(screen.getByTestId(`revoke-${token1.id}`))
    expect(screen.getByTestId(`confirm-revoke-${token1.id}`)).toBeInTheDocument()
  })

  it('Cancel on the revoke confirm returns focus to the Revoke trigger (#1367)', async () => {
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId(`revoke-${token1.id}`)).toBeInTheDocument())

    await userEvent.click(screen.getByTestId(`revoke-${token1.id}`))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId(`revoke-${token1.id}`)).toHaveFocus()
  })

  it('revokes a token after confirmation and removes it from list', async () => {
    mockListTokens.mockResolvedValue([token1])
    mockRevokeToken.mockResolvedValue(undefined)
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId(`revoke-${token1.id}`)).toBeInTheDocument())

    await userEvent.click(screen.getByTestId(`revoke-${token1.id}`))
    await userEvent.click(screen.getByTestId(`confirm-revoke-${token1.id}`))

    await waitFor(() => {
      expect(screen.queryByText('CI pipeline')).not.toBeInTheDocument()
    })
    expect(mockRevokeToken).toHaveBeenCalledWith(token1.id)
  })

  it('cancels revoke confirmation when Cancel is clicked', async () => {
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId(`revoke-${token1.id}`)).toBeInTheDocument())

    await userEvent.click(screen.getByTestId(`revoke-${token1.id}`))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))

    expect(screen.queryByTestId(`confirm-revoke-${token1.id}`)).not.toBeInTheDocument()
    expect(mockRevokeToken).not.toHaveBeenCalled()
  })

  it('shows max-tokens notice when at the limit', async () => {
    const tenTokens: PersonalAccessToken[] = Array.from({ length: 10 }, (_, i) => ({
      id: i + 1,
      name: `token-${i}`,
      prefix: `vbn_000${i}`,
      created_at: '2026-01-01T00:00:00Z',
      last_used_at: null,
      expires_at: null,
      scopes: ['read', 'write'],
    }))
    mockListTokens.mockResolvedValue(tenTokens)
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => {
      expect(screen.getByTestId('max-tokens-notice')).toBeInTheDocument()
    })
    // The form stays; New token is disabled and the notice says why (#2477).
    expect(screen.getByTestId('create-token-button')).toHaveAttribute('aria-disabled', 'true')
  })

  it('mcp:write turns on and locks mcp:read (#2477)', async () => {
    mockCreateToken.mockResolvedValue({ ...token1, token: 'vbn_x' })
    renderPage()
    await switchToAccessTokensTab()
    await waitFor(() => expect(screen.getByTestId('token-scopes')).toBeInTheDocument())
    await userEvent.click(screen.getByTestId('token-scope-mcp:write'))
    expect(screen.getByTestId('token-scope-mcp:read')).toBeChecked()
    expect(screen.getByTestId('token-scope-mcp:read')).toHaveAttribute('aria-disabled', 'true')
    await userEvent.click(screen.getByTestId('token-scope-mcp:read'))
    expect(screen.getByTestId('token-scope-mcp:read')).toBeChecked()
    await userEvent.type(screen.getByTestId('token-name-input'), 'mcp', { delay: null })
    await userEvent.click(screen.getByTestId('create-token-button'))
    await waitFor(() => expect(mockCreateToken).toHaveBeenCalledWith('mcp', undefined, ['read', 'write', 'mcp:read', 'mcp:write']))
  })

  it('Escape cancels the revoke confirm without navigating away (#1238)', async () => {
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await userEvent.click(await screen.findByRole('button', { name: `Revoke ${token1.name}` }))
    expect(screen.getByText(/Anything using this token will lose access/)).toBeInTheDocument()
    await waitFor(() => expect(announced()).toBe(`Revoke ${token1.name}? Anything using this token will lose access.`))
    expectNoLiveRegionAncestor(screen.getByRole('button', { name: 'Cancel' }))
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByText(/Anything using this token will lose access/)).not.toBeInTheDocument()
    expect(mockNavigate).not.toHaveBeenCalled()
  })

  it('keeps the confirm open and shows Revoking… while the request is in flight', async () => {
    mockListTokens.mockResolvedValue([token1])
    let resolveRevoke: () => void = () => {}
    mockRevokeToken.mockReturnValue(new Promise<void>((r) => { resolveRevoke = r }))
    renderPage()
    await switchToAccessTokensTab()
    await userEvent.click(await screen.findByRole('button', { name: `Revoke ${token1.name}` }))
    await userEvent.click(screen.getByTestId(`confirm-revoke-${token1.id}`))
    const confirm = screen.getByTestId(`confirm-revoke-${token1.id}`)
    expect(confirm).toHaveTextContent('Revoking…')
    // aria-disabled, not disabled, so the focused button keeps focus (#2504).
    expect(confirm).toHaveAttribute('aria-disabled', 'true')
    expect(confirm).toHaveAttribute('aria-busy', 'true')
    // A second click while pending sends no second request (#1435).
    fireEvent.click(confirm)
    expect(mockRevokeToken).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId(`revoke-${token1.id}`)).not.toBeInTheDocument()
    resolveRevoke()
    await waitFor(() => expect(screen.queryByText('CI pipeline')).not.toBeInTheDocument())
  })

  it('shows an error and keeps the prompt open when revoke fails', async () => {
    mockListTokens.mockResolvedValue([token1])
    mockRevokeToken.mockRejectedValue(new Error('boom'))
    renderPage()
    await switchToAccessTokensTab()
    await userEvent.click(await screen.findByRole('button', { name: `Revoke ${token1.name}` }))
    // The failure slot is mounted, empty, with the prompt; the same element then takes the text (#2232).
    const prompt = screen.getByTestId(`confirm-revoke-${token1.id}`).closest('tr')!
    const slot = within(prompt).getByRole('alert')
    expect(slot).toHaveTextContent('')
    await userEvent.click(screen.getByTestId(`confirm-revoke-${token1.id}`))
    expect(await screen.findByText('Failed to revoke token. Please try again.')).toBe(slot)
    expect(screen.getByTestId(`confirm-revoke-${token1.id}`)).not.toBeDisabled()
  })
})

describe('access token leave guard and phone layout (#2477)', () => {
  beforeEach(() => { vi.clearAllMocks() })

  async function revealToken() {
    mockCreateToken.mockResolvedValue({ ...token1, token: 'vbn_secret' })
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    await userEvent.type(await screen.findByTestId('token-name-input'), 'CI', { delay: null })
    await userEvent.click(screen.getByTestId('create-token-button'))
    await screen.findByTestId('new-token-reveal')
  }

  it('warns the token will not be shown again before leaving the section; Cancel keeps it', async () => {
    await revealToken()
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Appearance' }))
    expect(screen.getByRole('group', { name: 'Discard' })).toHaveTextContent("It won't be shown again")
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('new-token-reveal')).toBeInTheDocument()
  })

  it('Discard leaves the section and the token is gone', async () => {
    await revealToken()
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Appearance' }))
    await userEvent.click(screen.getByTestId('leave-discard'))
    expect(screen.queryByTestId('new-token-reveal')).not.toBeInTheDocument()
  })

  it('no guard once the token is dismissed', async () => {
    await revealToken()
    await userEvent.click(screen.getByTestId('dismiss-token'))
    await userEvent.click(within(screen.getByRole('navigation', { name: 'Settings sections' })).getByRole('button', { name: 'Appearance' }))
    expect(screen.queryByRole('group', { name: 'Discard' })).not.toBeInTheDocument()
  })

  it('announces Copied in a status region after copying', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    await revealToken()
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    await userEvent.click(screen.getByTestId('copy-token'))
    await waitFor(() => expect(screen.getByTestId('copied-status')).toHaveTextContent('Copied'))
  })

  it('stacks token rows on phones with full-width 44px actions and 44px scope targets', async () => {
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    const row = await screen.findByTestId(`token-row-${token1.id}`)
    expect(row.className).toContain('max-sm:flex-col')
    expect(screen.getByTestId('token-list').className).not.toContain('overflow-x-auto')
    expect(screen.getByTestId(`revoke-${token1.id}`).className).toContain('max-sm:h-11')
    expect(screen.getByTestId('token-scope-read').closest('label')?.className).toContain('max-sm:min-h-11')
  })

  // #2477 — a real table on desktop: a column header per column, Scopes included.
  it('renders the token list as a table with Name, Scopes, Created, Expires and Actions columns', async () => {
    mockListTokens.mockResolvedValue([token1])
    renderPage()
    await switchToAccessTokensTab()
    const table = await screen.findByRole('table', { name: 'Access tokens' })
    const headers = within(table).getAllByRole('columnheader').map((h) => h.textContent)
    expect(headers).toEqual(['Name', 'Scopes', 'Created', 'Expires', 'Actions'])
    for (const h of within(table).getAllByRole('columnheader')) expect(h).toHaveAttribute('scope', 'col')
    const row = within(table).getByTestId(`token-row-${token1.id}`)
    expect(within(row).getAllByRole('cell')).toHaveLength(5)
    expect(within(row).getByTestId(`token-scopes-${token1.id}`)).toBeInTheDocument()
    expect(within(row).getByRole('button', { name: `Revoke ${token1.name}` })).toBeInTheDocument()
  })
})

describe('AccessTokensTab — site token lifetime policy (#1572)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockListTokens.mockResolvedValue([])
  })

  async function openForm() {
    renderPage()
    await switchToAccessTokensTab()
    return screen.findByTestId('token-expiry-input')
  }

  it('without a policy the expiry stays optional, blank, and capped at a year', async () => {
    mockGetTokenPolicy.mockResolvedValue(NO_POLICY)
    const input = await openForm()
    await waitFor(() => expect(mockGetTokenPolicy).toHaveBeenCalled())
    expect(screen.getByLabelText('Expires (optional)')).toBe(input)
    expect(input).not.toBeRequired()
    expect(input).toHaveValue('')
    expect(input).toHaveAttribute('max', utcDateIn(365))
  })

  it('a maximum makes the expiry required, limits the picker, and says why', async () => {
    mockGetTokenPolicy.mockResolvedValue({ ...NO_POLICY, max_lifetime_days: 30 })
    const input = await openForm()
    await waitFor(() => expect(input).toBeRequired())
    expect(screen.getByLabelText('Expires')).toBe(input)
    expect(input).toHaveAttribute('max', utcDateIn(30))
    expect(screen.getByText(`This site requires tokens to expire within 30 days (by ${utcDateIn(30)}).`)).toBeInTheDocument()
  })

  it('a required expiry left blank does not submit', async () => {
    mockGetTokenPolicy.mockResolvedValue({ ...NO_POLICY, max_lifetime_days: 30 })
    const input = await openForm()
    await waitFor(() => expect(input).toBeRequired())
    fireEvent.change(screen.getByTestId('token-name-input'), { target: { value: 'ci' } })
    fireEvent.submit(input.closest('form')!)
    expect(mockCreateToken).not.toHaveBeenCalled()
  })

  it('pre-fills the default expiry and sends it, then pre-fills it again', async () => {
    mockGetTokenPolicy.mockResolvedValue({ ...NO_POLICY, max_lifetime_days: 90, default_lifetime_days: 30 })
    mockCreateToken.mockResolvedValue({ ...token1, id: 9, token: 'vbn_' + 'a'.repeat(40) })
    const input = await openForm()
    await waitFor(() => expect(input).toHaveValue(utcDateIn(30)))
    fireEvent.change(screen.getByTestId('token-name-input'), { target: { value: 'ci' } })
    fireEvent.submit(input.closest('form')!)
    await waitFor(() => expect(mockCreateToken).toHaveBeenCalledWith('ci', utcDateIn(30), ['read', 'write']))
    await waitFor(() => expect(screen.getByTestId('token-expiry-input')).toHaveValue(utcDateIn(30)))
  })

  it('a default with no maximum pre-fills but stays optional', async () => {
    mockGetTokenPolicy.mockResolvedValue({ ...NO_POLICY, default_lifetime_days: 7 })
    const input = await openForm()
    await waitFor(() => expect(input).toHaveValue(utcDateIn(7)))
    expect(input).not.toBeRequired()
  })

  it('a policy that fails to load leaves the form as it was', async () => {
    mockGetTokenPolicy.mockRejectedValue(new Error('network'))
    const input = await openForm()
    await waitFor(() => expect(mockGetTokenPolicy).toHaveBeenCalled())
    expect(input).not.toBeRequired()
    expect(input).toHaveAttribute('max', utcDateIn(365))
  })
})
