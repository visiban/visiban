import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom'
import JoinPage from '../pages/JoinPage'
import type { User } from '../types'
import { INVITE_KINDS, type InviteKind } from '../api/inviteKinds'

vi.mock('../api/groups', () => ({
  resolveJoinToken: vi.fn(),
  joinGroup: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  getAuthProviders: vi.fn(),
  logout: vi.fn(() => Promise.resolve()),
}))

vi.mock('../api/boards', () => ({
  resolveBoardJoinToken: vi.fn(),
  joinBoard: vi.fn(),
}))

import { resolveJoinToken, joinGroup } from '../api/groups'
import { getAuthProviders, logout } from '../api/auth'
import { commentDraftKey } from '../components/Card/commentDraft'
import { DESCRIPTION_DRAFT_STORAGE_PREFIX } from '../components/Card/descriptionDraftGuard'
import { resolveBoardJoinToken, joinBoard } from '../api/boards'

const mockResolveJoinToken = resolveJoinToken as ReturnType<typeof vi.fn>
const mockJoinGroup = joinGroup as ReturnType<typeof vi.fn>
const mockGetAuthProviders = getAuthProviders as ReturnType<typeof vi.fn>
const mockLogout = logout as ReturnType<typeof vi.fn>

const fakeUser: User = {
  id: 1,
  username: 'jdoe',
  email: 'j@example.com',
  first_name: 'Jane',
  last_name: 'Doe',
  avatar_url: '',
  display_name: 'Jane Doe',
  is_site_admin: false,
  must_change_password: false, must_change_username: false,
}

function renderJoinPage(user: User | null = fakeUser, token = 'abc123') {
  return render(
    <MemoryRouter initialEntries={[`/join/${token}`]}>
      <Routes>
        <Route path="/join/:token" element={<JoinPage user={user} onLogin={vi.fn()} />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('JoinPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    mockGetAuthProviders.mockResolvedValue({ google: false, github: false, gitlab: false, oidc: false, oidc_name: null })
  })

  afterEach(() => {
    sessionStorage.clear()
  })

  it('previews a token through its own kind\'s resolve, not the group endpoint (#1491)', async () => {
    const resolve = vi.fn().mockResolvedValue({ group_name: 'Via new kind', group_id: 9, can_register: false })
    const extra: InviteKind = { name: 'group', prefix: 'vbnx_', resolve, join: vi.fn().mockResolvedValue({ path: '/', state: {} }) }
    ;(INVITE_KINDS as InviteKind[]).push(extra)
    try {
      renderJoinPage(null, 'vbnx_tok')
      await waitFor(() => expect(resolve).toHaveBeenCalledWith('vbnx_tok'))
      expect(mockResolveJoinToken).not.toHaveBeenCalled()
    } finally {
      ;(INVITE_KINDS as InviteKind[]).pop()
    }
  })

  it('shows loading state initially', () => {
    mockResolveJoinToken.mockReturnValue(new Promise(() => {}))
    renderJoinPage()
    expect(screen.getByText('Checking invite…')).toBeInTheDocument()
  })

  it('shows invalid invite message on error', async () => {
    mockResolveJoinToken.mockRejectedValue(new Error('Not found'))
    renderJoinPage()
    expect(await screen.findByText('Invalid or expired invite link')).toBeInTheDocument()
  })

  it('shows "already used" message when token returns 410', async () => {
    const err = Object.assign(new Error('Gone'), { response: { status: 410 } })
    mockResolveJoinToken.mockRejectedValue(err)
    renderJoinPage()
    expect(await screen.findByText('This link has already been used')).toBeInTheDocument()
    expect(screen.getByText(/single-use invite link/)).toBeInTheDocument()
  })

  it('shows generic error (not "already used") for non-410 failures', async () => {
    const err = Object.assign(new Error('Not Found'), { response: { status: 404 } })
    mockResolveJoinToken.mockRejectedValue(err)
    renderJoinPage()
    expect(await screen.findByText('Invalid or expired invite link')).toBeInTheDocument()
    expect(screen.queryByText('This link has already been used')).not.toBeInTheDocument()
  })

  it('auto-joins and shows spinner for authenticated user', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockJoinGroup.mockReturnValue(new Promise(() => {})) // keep pending so spinner stays
    renderJoinPage(fakeUser)
    expect(await screen.findByText('Joining…')).toBeInTheDocument()
  })

  it('shows group name in invite message', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    renderJoinPage(fakeUser)
    expect(await screen.findByText('Engineering')).toBeInTheDocument()
  })

  it('shows auth buttons and explanation for unauthenticated user', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    renderJoinPage(null)
    expect(await screen.findByText('Create account and join')).toBeInTheDocument()
    expect(screen.getByText('I already have an account')).toBeInTheDocument()
    expect(screen.getByText(/To accept this invitation you need a Visiban account/)).toBeInTheDocument()
  })

  it('does not show social login buttons when no providers are configured', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockGetAuthProviders.mockResolvedValue({ google: false, github: false, gitlab: false, oidc: false, oidc_name: null })
    renderJoinPage(null)
    await screen.findByText('Create account and join')
    expect(screen.queryByText('Continue with Google')).not.toBeInTheDocument()
    expect(screen.queryByText('Continue with GitHub')).not.toBeInTheDocument()
    expect(screen.queryByText('Continue with GitLab')).not.toBeInTheDocument()
  })

  it('shows Google button when Google provider is configured', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockGetAuthProviders.mockResolvedValue({ google: true, github: false, gitlab: false, oidc: false, oidc_name: null })
    renderJoinPage(null)
    expect(await screen.findByText('Continue with Google')).toBeInTheDocument()
    expect(screen.queryByText('Continue with GitHub')).not.toBeInTheDocument()
  })

  it('shows GitHub and GitLab buttons when those providers are configured', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockGetAuthProviders.mockResolvedValue({ google: false, github: true, gitlab: true, oidc: false, oidc_name: null })
    renderJoinPage(null)
    expect(await screen.findByText('Continue with GitHub')).toBeInTheDocument()
    expect(screen.getByText('Continue with GitLab')).toBeInTheDocument()
  })

  it('redirects to / with register authMode for a site invite token (#1374)', async () => {
    render(
      <MemoryRouter initialEntries={['/join/vbnl_abc123']}>
        <Routes>
          <Route path="/join/:token" element={<JoinPage user={null} onLogin={vi.fn()} />} />
          <Route path="/" element={<div data-testid="home-page" />} />
        </Routes>
      </MemoryRouter>
    )
    await waitFor(() => expect(screen.getByTestId('home-page')).toBeInTheDocument())
    expect(sessionStorage.getItem('invite_token')).toBe('vbnl_abc123')
    expect(mockResolveJoinToken).not.toHaveBeenCalled()
  })

  it('does not fetch providers when user is authenticated', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockJoinGroup.mockReturnValue(new Promise(() => {}))
    renderJoinPage(fakeUser)
    await screen.findByText('Joining…')
    expect(mockGetAuthProviders).not.toHaveBeenCalled()
  })

  it('sets returnTo and pendingJoinToken in sessionStorage when redirecting to register', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    renderJoinPage(null)
    fireEvent.click(await screen.findByText('Create account and join'))
    expect(sessionStorage.getItem('returnTo')).toBe('/join/abc123')
    expect(sessionStorage.getItem('pendingJoinToken')).toBe('abc123')
  })

  it('sets returnTo and pendingJoinToken in sessionStorage when redirecting to sign in', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    renderJoinPage(null)
    fireEvent.click(await screen.findByText('I already have an account'))
    expect(sessionStorage.getItem('returnTo')).toBe('/join/abc123')
    expect(sessionStorage.getItem('pendingJoinToken')).toBe('abc123')
  })

  it('hands the group invite to the registration form as invite_token (#1445)', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    renderJoinPage(null, 'vbng_emailed')
    fireEvent.click(await screen.findByText('Create account and join'))
    expect(sessionStorage.getItem('invite_token')).toBe('vbng_emailed')
  })

  it('does not set invite_token when signing in to an existing account (#1445)', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    renderJoinPage(null, 'vbng_emailed')
    fireEvent.click(await screen.findByText('I already have an account'))
    expect(sessionStorage.getItem('invite_token')).toBeNull()
  })

  it('passes the group invite to the OAuth login URL (#1445)', async () => {
    const original = window.location
    Object.defineProperty(window, 'location', { value: { ...original, href: '' }, writable: true, configurable: true })
    try {
      mockGetAuthProviders.mockResolvedValue({ google: true, github: false, gitlab: false, oidc: false, oidc_name: null })
      mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
      renderJoinPage(null, 'vbng_emailed')
      fireEvent.click(await screen.findByText('Continue with Google'))
      expect(window.location.href).toMatch(/\/accounts\/google\/login\/\?process=login&invite_token=vbng_emailed$/)
      expect(sessionStorage.getItem('pendingJoinToken')).toBe('vbng_emailed')
    } finally {
      Object.defineProperty(window, 'location', { value: original, writable: true, configurable: true })
    }
  })

  it('shows countdown redirect on invalid invite', async () => {
    mockResolveJoinToken.mockRejectedValue(new Error('Not found'))
    renderJoinPage(fakeUser)
    expect(await screen.findByText(/Redirecting to (sign in|Home) in/)).toBeInTheDocument()
  })

  it('auto-joins and navigates to group page on success', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 42, group_name: 'Engineering' })
    mockJoinGroup.mockResolvedValue({ id: 42, name: 'Engineering' })
    render(
      <MemoryRouter initialEntries={['/join/abc123']}>
        <Routes>
          <Route path="/join/:token" element={<JoinPage user={fakeUser} onLogin={vi.fn()} />} />
          <Route path="/groups/:id" element={<div data-testid="group-page" />} />
        </Routes>
      </MemoryRouter>
    )
    await waitFor(() => expect(screen.getByTestId('group-page')).toBeInTheDocument())
    expect(mockJoinGroup).toHaveBeenCalledWith('abc123')
  })

  it('shows error and Try again button when auto-join fails', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockJoinGroup.mockRejectedValue(new Error('Gone'))
    renderJoinPage(fakeUser)
    expect(await screen.findByText('Failed to join group. The invite may have expired.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument()
  })

  // #1678: an emailed invite bound to another address answers 403 with a
  // neutral detail; the page shows it instead of "may have expired".
  const mismatch = (detail?: string) => Object.assign(new Error('Forbidden'), {
    response: { status: 403, data: { code: 'invite_recipient_mismatch', ...(detail ? { detail } : {}) } },
  })

  it('shows the server detail when the group invite was sent to another address', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockJoinGroup.mockRejectedValue(mismatch('This invite was sent to a different email address. Sign in with the account that uses that address, or ask for a new invite.'))
    renderJoinPage(fakeUser)
    expect(await screen.findByText('This invite was sent to a different email address. Sign in with the account that uses that address, or ask for a new invite.')).toBeInTheDocument()
    expect(screen.queryByText('Failed to join group. The invite may have expired.')).not.toBeInTheDocument()
  })

  it('shows the mismatch detail on Try again too, with a fallback when the detail is missing', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockJoinGroup.mockRejectedValueOnce(new Error('Gone')).mockRejectedValueOnce(mismatch())
    renderJoinPage(fakeUser)
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('This invite was sent to a different email address.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { level: 1 })).toHaveFocus()
  })

  it('a 403 without the mismatch code keeps the generic group message', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockJoinGroup.mockRejectedValue(Object.assign(new Error('Forbidden'), { response: { status: 403, data: { detail: 'x' } } }))
    renderJoinPage(fakeUser)
    expect(await screen.findByText('Failed to join group. The invite may have expired.')).toBeInTheDocument()
  })

  it('shows SSO button when oidc provider is enabled', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockGetAuthProviders.mockResolvedValue({ google: false, github: false, gitlab: false, oidc: true, oidc_name: null })
    renderJoinPage(null)
    expect(await screen.findByText('Continue with SSO')).toBeInTheDocument()
  })

  it('shows OIDC provider name when oidc_name is set', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    mockGetAuthProviders.mockResolvedValue({ google: false, github: false, gitlab: false, oidc: true, oidc_name: 'Acme Corp' })
    renderJoinPage(null)
    expect(await screen.findByText('Continue with Acme Corp')).toBeInTheDocument()
  })
})

describe('JoinPage — can_register preview (#1481)', () => {
  const BLOCKED_COPY = "This invite link can't be used to create a new account. Sign in with an existing account to join."

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    mockGetAuthProviders.mockResolvedValue({ google: false, github: false, gitlab: false, oidc: false, oidc_name: null })
  })

  afterEach(() => {
    sessionStorage.clear()
  })

  function HomeProbe() {
    const location = useLocation()
    return <div data-testid="home-page">{(location.state as { authMode?: string } | null)?.authMode}</div>
  }

  it('shows the sign-in-only view to an anonymous visitor when the link cannot register', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', role: 'viewer', can_register: false })
    renderJoinPage(null)
    expect(await screen.findByText(BLOCKED_COPY)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: "You're invited" })).toBeInTheDocument()
    expect(screen.getByText('Engineering')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Sign in to join Engineering' })).toBeInTheDocument()
    expect(screen.queryByText('Create account and join')).not.toBeInTheDocument()
    expect(screen.queryByText('I already have an account')).not.toBeInTheDocument()
    expect(screen.queryByText(/To accept this invitation you need a Visiban account/)).not.toBeInTheDocument()
  })

  it('names the role on a group invite, with a/an, and omits it when the preview has none', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', role: 'viewer', can_register: false })
    const { unmount } = renderJoinPage(null)
    expect(await screen.findByText(/as a Viewer/)).toHaveTextContent('Join the group Engineering as a Viewer')
    unmount()
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', role: 'admin', can_register: false })
    const second = renderJoinPage(null)
    expect(await screen.findByText(/as an Admin/)).toBeInTheDocument()
    second.unmount()
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', can_register: false })
    renderJoinPage(null)
    const line = await screen.findByText(/Join the group/)
    expect(line).toHaveTextContent(/^Join the group Engineering$/)
  })

  it('Sign in stores the join return path, navigates to login, and sets no invite_token', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', can_register: false })
    render(
      <MemoryRouter initialEntries={['/join/vbng_shared']}>
        <Routes>
          <Route path="/join/:token" element={<JoinPage user={null} onLogin={vi.fn()} />} />
          <Route path="/" element={<HomeProbe />} />
        </Routes>
      </MemoryRouter>
    )
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in to join Engineering' }))
    expect(await screen.findByTestId('home-page')).toHaveTextContent('login')
    expect(sessionStorage.getItem('returnTo')).toBe('/join/vbng_shared')
    expect(sessionStorage.getItem('pendingJoinToken')).toBe('vbng_shared')
    expect(sessionStorage.getItem('invite_token')).toBeNull()
  })

  it('keeps the original layout when can_register is true', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', can_register: true })
    renderJoinPage(null)
    expect(await screen.findByText('Create account and join')).toBeInTheDocument()
    expect(screen.getByText('I already have an account')).toBeInTheDocument()
    expect(screen.getByText(/To accept this invitation you need a Visiban account/)).toBeInTheDocument()
    expect(screen.queryByText(BLOCKED_COPY)).not.toBeInTheDocument()
  })

  it('keeps the original layout when can_register is absent (older backend)', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering' })
    renderJoinPage(null)
    expect(await screen.findByText('Create account and join')).toBeInTheDocument()
    expect(screen.getByText('I already have an account')).toBeInTheDocument()
    expect(screen.queryByText(BLOCKED_COPY)).not.toBeInTheDocument()
  })

  it('keeps the original layout when can_register is null', async () => {
    mockResolveJoinToken.mockResolvedValue({
      group_id: 1,
      group_name: 'Engineering',
      can_register: null as unknown as boolean,
    })
    renderJoinPage(null)
    expect(await screen.findByText('Create account and join')).toBeInTheDocument()
    expect(screen.getByText('I already have an account')).toBeInTheDocument()
    expect(screen.queryByText(BLOCKED_COPY)).not.toBeInTheDocument()
  })

  it('still auto-joins a signed-in user when can_register is false', async () => {
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', can_register: false })
    mockJoinGroup.mockReturnValue(new Promise(() => {}))
    renderJoinPage(fakeUser)
    expect(await screen.findByText('Joining…')).toBeInTheDocument()
    expect(mockJoinGroup).toHaveBeenCalledWith('abc123')
    expect(screen.queryByText(BLOCKED_COPY)).not.toBeInTheDocument()
  })

  it('keeps the OAuth buttons below Sign in when can_register is false', async () => {
    mockGetAuthProviders.mockResolvedValue({ google: true, github: false, gitlab: false, oidc: false, oidc_name: null })
    mockResolveJoinToken.mockResolvedValue({ group_id: 1, group_name: 'Engineering', can_register: false })
    renderJoinPage(null)
    const google = await screen.findByText('Continue with Google')
    const signIn = screen.getByRole('button', { name: 'Sign in to join Engineering' })
    expect(screen.getByText('or continue with')).toBeInTheDocument()
    expect(signIn.compareDocumentPosition(google) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('still shows the invalid-link message on a 410', async () => {
    const err = Object.assign(new Error('Gone'), { response: { status: 410 } })
    mockResolveJoinToken.mockRejectedValue(err)
    renderJoinPage(null)
    expect(await screen.findByText('This link has already been used')).toBeInTheDocument()
    expect(screen.queryByText(BLOCKED_COPY)).not.toBeInTheDocument()
  })
})

describe('JoinPage — board invites (vbnb_, #1444)', () => {
  const TOKEN = 'vbnb_abc123'
  const mockResolveBoard = resolveBoardJoinToken as ReturnType<typeof vi.fn>
  const mockJoinBoard = joinBoard as ReturnType<typeof vi.fn>
  const preview = { board_id: 7, board_name: 'Launch Plan', role: 'collaborator', can_register: true }

  function gone(code: string) {
    return Object.assign(new Error('Gone'), { response: { status: 410, data: { code } } })
  }

  function BoardProbe() {
    const location = useLocation()
    return <div data-testid="board-page">{JSON.stringify(location.state)}</div>
  }

  function renderBoardJoin(user: User | null) {
    return render(
      <MemoryRouter initialEntries={[`/join/${TOKEN}`]}>
        <Routes>
          <Route path="/join/:token" element={<JoinPage user={user} onLogin={vi.fn()} />} />
          <Route path="/boards/:id" element={<BoardProbe />} />
        </Routes>
      </MemoryRouter>
    )
  }

  beforeEach(() => {
    vi.clearAllMocks()
    sessionStorage.clear()
    mockGetAuthProviders.mockResolvedValue({ google: false, github: false, gitlab: false, oidc: false, oidc_name: null })
  })

  afterEach(() => { sessionStorage.clear() })

  it('previews through the board API with the role and its capability line', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    renderBoardJoin(null)
    expect(await screen.findByText('Launch Plan')).toHaveClass('break-words')
    expect(screen.getByText(/as a Collaborator/)).toBeInTheDocument()
    expect(screen.getByText("You'll be able to comment and upload files.")).toHaveClass('text-xs', 'text-fg-tertiary', 'mt-1')
    expect(mockResolveBoard).toHaveBeenCalledWith(TOKEN)
    expect(mockResolveJoinToken).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Create account and join' })).toBeInTheDocument()
  })

  it.each([
    ['member', "You'll be able to create, edit, and move cards."],
    ['viewer', "You'll be able to view the board."],
  ])('capability line for %s', async (role, line) => {
    mockResolveBoard.mockResolvedValue({ ...preview, role })
    renderBoardJoin(null)
    expect(await screen.findByText(line)).toBeInTheDocument()
  })

  it('signed out and cannot register: the sign-in-only view names the board', async () => {
    mockResolveBoard.mockResolvedValue({ ...preview, can_register: false })
    renderBoardJoin(null)
    expect(await screen.findByRole('button', { name: 'Sign in to join Launch Plan' })).toBeInTheDocument()
    expect(screen.queryByText('Create account and join')).not.toBeInTheDocument()
  })

  it('signed in: joins and navigates to the board with the joined state', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    mockJoinBoard.mockResolvedValue({ board_id: 7, board_name: 'Launch Plan', role: 'collaborator', created: true })
    renderBoardJoin(fakeUser)
    const page = await screen.findByTestId('board-page')
    expect(JSON.parse(page.textContent ?? 'null')).toEqual({ joinedBoard: 'Launch Plan', joinedRole: 'collaborator', created: true })
    expect(mockJoinBoard).toHaveBeenCalledWith(TOKEN)
    expect(mockJoinGroup).not.toHaveBeenCalled()
  })

  it('signed in: shows "Joining …" while the join is in flight', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    mockJoinBoard.mockReturnValue(new Promise(() => {}))
    renderBoardJoin(fakeUser)
    expect(await screen.findByText('Joining…')).toBeInTheDocument()
  })

  it.each([
    ['used', 'This invite has already been used', 'This invite could only be used once. Ask a board admin to send you a new one.', 'neutral'],
    ['expired', 'This invite has expired', 'Ask a board admin for a new invite.', 'danger'],
    ['revoked', 'This invite is no longer valid', 'It may have been revoked. Ask a board admin for a new one.', 'danger'],
  ])('preview 410 %s shows its own message and focuses the title', async (code, title, body, tone) => {
    mockResolveBoard.mockRejectedValue(gone(code))
    renderBoardJoin(null)
    const heading = await screen.findByText(title)
    expect(screen.getByTestId('join-page').querySelector('[data-tone]')).toHaveAttribute('data-tone', tone)
    expect(screen.getByText(body)).toBeInTheDocument()
    await waitFor(() => expect(heading).toHaveFocus())
    expect(screen.getByText(/Redirecting to (sign in|Home) in/)).toBeInTheDocument()
  })

  it('an unknown token (404) reads as no longer valid', async () => {
    mockResolveBoard.mockRejectedValue(Object.assign(new Error('nf'), { response: { status: 404 } }))
    renderBoardJoin(null)
    expect(await screen.findByText('This invite is no longer valid')).toBeInTheDocument()
  })

  it('join failure shows the error with Try again; a 410 on retry switches to the invalid view', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    mockJoinBoard.mockRejectedValueOnce(new Error('network'))
    renderBoardJoin(fakeUser)
    const failure = await screen.findByText("Couldn't join Launch Plan. The invite may have expired or been used.")
    expect(failure).toHaveClass('text-danger', 'break-words')
    expect(failure).toHaveAttribute('role', 'alert')
    await waitFor(() => expect(screen.getByRole('heading', { name: "You're invited" })).toHaveFocus())
    mockJoinBoard.mockRejectedValueOnce(gone('used'))
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('This invite has already been used')).toBeInTheDocument()
  })

  it('Try again can succeed', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    mockJoinBoard
      .mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce({ board_id: 7, board_name: 'Launch Plan', role: 'collaborator', created: false })
    renderBoardJoin(fakeUser)
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('board-page')).toHaveTextContent('"created":false')
  })

  it('a board invite sent to another address shows the server detail (#1678)', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    mockJoinBoard.mockRejectedValue(Object.assign(new Error('Forbidden'), {
      response: { status: 403, data: { code: 'invite_recipient_mismatch', detail: 'This invite was sent to a different email address. Sign in with the account that uses that address, or ask for a new invite.' } },
    }))
    renderBoardJoin(fakeUser)
    const failure = await screen.findByText('This invite was sent to a different email address. Sign in with the account that uses that address, or ask for a new invite.')
    expect(failure).toHaveAttribute('role', 'alert')
    expect(screen.queryByText("Couldn't join Launch Plan. The invite may have expired or been used.")).not.toBeInTheDocument()
    // #2479: a mismatch offers to switch account instead of a retry that would fail the same way.
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument()
    // #3135 / #3128: unsent drafts do not survive the account switch.
    sessionStorage.setItem(commentDraftKey(1, 7), 'unsent')
    sessionStorage.setItem(`${DESCRIPTION_DRAFT_STORAGE_PREFIX}1:7`, 'unsaved')
    const assign = vi.fn()
    const original = window.location
    Object.defineProperty(window, 'location', { configurable: true, value: { ...original, assign } })
    try {
      fireEvent.click(screen.getByRole('button', { name: 'Sign out and switch account' }))
      await waitFor(() => expect(assign).toHaveBeenCalledWith(`/join/${TOKEN}`))
      expect(mockLogout).toHaveBeenCalled()
      expect(sessionStorage.getItem(commentDraftKey(1, 7))).toBeNull()
      expect(sessionStorage.getItem(`${DESCRIPTION_DRAFT_STORAGE_PREFIX}1:7`)).toBeNull()
    } finally {
      Object.defineProperty(window, 'location', { configurable: true, value: original })
    }
  })

  it('a 410 on the first join goes straight to the invalid view', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    mockJoinBoard.mockRejectedValue(gone('expired'))
    renderBoardJoin(fakeUser)
    expect(await screen.findByText('This invite has expired')).toBeInTheDocument()
  })

  it('register hands the board invite to the registration form', async () => {
    mockResolveBoard.mockResolvedValue(preview)
    renderBoardJoin(null)
    fireEvent.click(await screen.findByRole('button', { name: 'Create account and join' }))
    expect(sessionStorage.getItem('invite_token')).toBe(TOKEN)
    expect(sessionStorage.getItem('pendingJoinToken')).toBe(TOKEN)
    expect(sessionStorage.getItem('returnTo')).toBe(`/join/${TOKEN}`)
  })
})
