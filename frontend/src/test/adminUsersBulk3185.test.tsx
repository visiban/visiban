import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AdminPage from '../pages/AdminPage'
import type { AdminUser, AdminUserOrdering, AdminUserStatus, User } from '../types'

// Admin Users: last sign-in, activity counts, sort (#3184) and bulk account actions (#3185).
const phone = vi.hoisted(() => ({ value: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.value }))
vi.mock('../components/Layout/Navbar', () => ({ default: () => <div data-testid="navbar" /> }))
vi.mock('../components/Common/Avatar', () => ({ default: () => <span data-testid="avatar" /> }))

const api = vi.hoisted(() => ({ getAdminUsers: vi.fn(), patchAdminUser: vi.fn(), deactivateAdminUser: vi.fn() }))
vi.mock('../api/auth', () => ({
  getAdminLegacyTokens: vi.fn(() => Promise.resolve({ count: 0, offset: 0, page_size: 50, results: [] })),
  getAdminUsers: (...a: unknown[]) => api.getAdminUsers(...a),
  patchAdminUser: (...a: unknown[]) => api.patchAdminUser(...a),
  deactivateAdminUser: (...a: unknown[]) => api.deactivateAdminUser(...a),
  clearAdminUserLockout: vi.fn(),
  getAdminSettings: vi.fn().mockResolvedValue({ registration_mode: 'open', uploads_enabled: true, maintenance_mode: false, maintenance_message: '', require_email_confirmation: false, email_confirmation_mode: 'optional', email_confirmation_source: 'stored' }),
  getEmailConfirmationStatus: vi.fn().mockResolvedValue({ own_email_confirmed: true, mail_available: true, link_requested: false, unconfirmed_active_users: 0, unconfirmed_site_admins: 0, active_users_without_email: 0, blocked_reason: null }),
  patchAdminSettings: vi.fn(),
  createAdminUser: vi.fn(),
  createAdminInviteLink: vi.fn(),
  revokeAdminInviteLink: vi.fn(),
  getAdminInviteLinksPage: vi.fn().mockResolvedValue({ links: [], total: 0, truncated: false }),
  getAdminBoardInviteLinks: vi.fn().mockResolvedValue({ count: 0, offset: 0, page_size: 50, results: [] }),
  sendAdminInviteEmail: vi.fn(),
  getSiteConfig: vi.fn().mockResolvedValue({ registration_open: true, registration_mode: 'open', demo_mode: false, demo_login: null, invite_email_available: true }),
}))
vi.mock('../api/client', () => ({ default: { get: vi.fn().mockResolvedValue({ data: [] }) } }))

const actor = {
  id: 1, username: 'admin', email: 'admin@example.com', first_name: 'Admin', last_name: '', avatar_url: '',
  display_name: 'Admin', is_site_admin: true, can_access_all_content: false, is_superuser: false,
  must_change_password: false, must_change_username: false,
} as User

function row(over: Partial<AdminUser>): AdminUser {
  return {
    id: 2, username: 'alice', email: 'alice@example.com', display_name: 'Alice', first_name: 'Alice', last_name: '',
    avatar_url: '', is_active: true, is_site_admin: false, can_access_all_content: false, is_superuser: false,
    must_change_password: false, has_completed_tour: true, date_joined: '2024-01-01T00:00:00Z', last_login: null, owned_boards: [],
    ...over,
  }
}

const recent = new Date(Date.now() - 3 * 24 * 3600 * 1000).toISOString()

let db: AdminUser[] = []
type Params = { search?: string; offset?: number; page_size?: number; status?: AdminUserStatus; ordering?: AdminUserOrdering }
function serve() {
  api.getAdminUsers.mockImplementation(async (p: Params = {}) => {
    const results = db.filter((u) => !p.search || u.username.includes(p.search))
    return {
      count: results.length, offset: 0, page_size: 50, results,
      counts: { all: results.length, active: 0, deactivated: 0, admins: 0, inactive: 0 },
      activity: { active_7d: 4, active_30d: 9, active_90d: 12, never_signed_in: 3 },
    }
  })
}

async function renderUsers() {
  render(
    <MemoryRouter initialEntries={['/admin?tab=users']}>
      <AdminPage user={actor} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
    </MemoryRouter>,
  )
  await screen.findByLabelText('Users', { selector: 'ul' })
}

const usersList = () => screen.getByLabelText('Users', { selector: 'ul' })
const rowOf = (name: string) => within(usersList()).getByLabelText(`Select ${name}`).closest('li')!
const lastCall = () => api.getAdminUsers.mock.calls.at(-1)![0] as Params
const bar = () => screen.getByRole('region', { name: 'Bulk actions' })

beforeEach(() => {
  vi.clearAllMocks()
  phone.value = false
  db = [
    row({ id: 1, username: 'admin', display_name: 'Admin', is_site_admin: true, last_login: recent }),
    row({ id: 2, username: 'alice', display_name: 'Alice', last_login: recent }),
    row({ id: 3, username: 'bob', display_name: 'Bob' }),
    row({ id: 4, username: 'carol', display_name: 'Carol', is_active: false }),
    row({ id: 5, username: 'owen', display_name: 'Owen', owned_boards: [{ id: 9, uid: 'b9', name: 'Roadmap' }] }),
    row({ id: 6, username: 'root', display_name: 'Root', is_superuser: true, is_site_admin: true, can_access_all_content: true }),
  ]
  serve()
  api.deactivateAdminUser.mockImplementation(async (id: number) => {
    db = db.map((u) => (u.id === id ? { ...u, is_active: false } : u))
    return db.find((u) => u.id === id)
  })
  api.patchAdminUser.mockImplementation(async (id: number, patch: Partial<AdminUser>) => {
    db = db.map((u) => (u.id === id ? { ...u, ...patch } : u))
    return db.find((u) => u.id === id)
  })
})

describe('usage visibility (#3184)', () => {
  it('each row shows its last sign-in, or never', async () => {
    await renderUsers()
    expect(within(rowOf('Alice')).getByText(/Last sign-in 3 days ago/)).toBeInTheDocument()
    expect(within(rowOf('Bob')).getByText('Last sign-in: never')).toBeInTheDocument()
  })

  it('shows the activity counts', async () => {
    await renderUsers()
    const strip = screen.getByLabelText('Sign-ins by active accounts')
    expect(within(strip).getByText('Signed in, last 7 days').nextSibling).toHaveTextContent('4')
    expect(within(strip).getByText('Never signed in').nextSibling).toHaveTextContent('3')
  })

  it('offers an Inactive pill that explains itself and sends status=inactive', async () => {
    await renderUsers()
    fireEvent.click(within(screen.getByLabelText('Filter users')).getByRole('button', { name: /^Inactive/ }))
    await waitFor(() => expect(lastCall()).toMatchObject({ status: 'inactive', offset: 0 }))
    expect(screen.getByText(/no sign-in or personal access token use in 90 days/)).toBeInTheDocument()
  })

  it('under Inactive, a row action that keeps the account active leaves the row in place', async () => {
    await renderUsers()
    fireEvent.click(within(screen.getByLabelText('Filter users')).getByRole('button', { name: /^Inactive/ }))
    await waitFor(() => expect(lastCall()).toMatchObject({ status: 'inactive' }))
    await screen.findByLabelText('Users', { selector: 'ul' })
    const calls = api.getAdminUsers.mock.calls.length
    const r = within(rowOf('Bob'))
    fireEvent.click(r.getByRole('button', { name: 'Make admin Bob' }))
    fireEvent.click(await r.findByRole('button', { name: 'Make admin' }))
    await waitFor(() => expect(api.patchAdminUser).toHaveBeenCalledWith(3, { is_site_admin: true }))
    await waitFor(() => expect(within(rowOf('Bob')).getByText('Admin')).toBeInTheDocument())
    expect(api.getAdminUsers.mock.calls.length).toBe(calls)
  })

  it('under Inactive, deactivating a row refetches, since it left the filter', async () => {
    await renderUsers()
    fireEvent.click(within(screen.getByLabelText('Filter users')).getByRole('button', { name: /^Inactive/ }))
    await waitFor(() => expect(lastCall()).toMatchObject({ status: 'inactive' }))
    await screen.findByLabelText('Users', { selector: 'ul' })
    const r = within(rowOf('Bob'))
    fireEvent.click(r.getByRole('button', { name: 'Deactivate Bob' }))
    fireEvent.click(await r.findByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(lastCall()).toMatchObject({ status: 'inactive', offset: 0 }))
    expect(lastCall().page_size).toBeUndefined()
  })

  it('sorting by last sign-in sends the ordering and starts again at page 1', async () => {
    await renderUsers()
    fireEvent.click(screen.getByRole('combobox', { name: /Sort users/ }))
    fireEvent.click(await screen.findByRole('option', { name: 'Last sign-in (oldest)' }))
    await waitFor(() => expect(lastCall()).toMatchObject({ ordering: 'last_login', offset: 0 }))
  })
})

describe('bulk actions (#3185)', () => {
  it('your own row cannot be selected, and neither can a superuser row for a non-superuser', async () => {
    await renderUsers()
    expect(within(usersList()).getByLabelText('Select Admin')).toBeDisabled()
    expect(within(usersList()).getByLabelText('Select Root')).toBeDisabled()
    expect(within(usersList()).getByLabelText('Select Alice')).toBeEnabled()
  })

  it('select all takes every selectable row on the page and shows the bar with per-action counts', async () => {
    await renderUsers()
    fireEvent.click(screen.getByLabelText('Select all on this page'))
    expect(within(bar()).getByText('4 selected')).toBeInTheDocument()
    // Alice, Bob, Owen are active; Carol is not.
    expect(within(bar()).getByRole('button', { name: /^Deactivate \(3\)/ })).toBeInTheDocument()
    expect(within(bar()).getByRole('button', { name: /^Reactivate \(1\)/ })).toBeInTheDocument()
    fireEvent.click(screen.getByLabelText('Select all on this page'))
    expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument()
  })

  it('an action that applies to none is refused with its reason, sending nothing', async () => {
    await renderUsers()
    fireEvent.click(within(usersList()).getByLabelText('Select Alice'))
    const reactivate = within(bar()).getByRole('button', { name: /^Reactivate/ })
    expect(reactivate).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(reactivate)
    await waitFor(() => expect(within(bar()).getByRole('status')).toHaveTextContent('None of the selected accounts are deactivated'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('deactivate confirms by name, skips the board owner, runs per account and reports per row', async () => {
    await renderUsers()
    for (const n of ['Alice', 'Bob', 'Owen']) fireEvent.click(within(usersList()).getByLabelText(`Select ${n}`))
    fireEvent.click(within(bar()).getByRole('button', { name: /^Deactivate/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Deactivate 2 accounts?')).toBeInTheDocument()
    const names = within(dialog).getByLabelText('Accounts that will change')
    expect(within(names).getByText('Alice')).toBeInTheDocument()
    expect(within(names).queryByText('Owen')).not.toBeInTheDocument()
    expect(within(dialog).getByText(/Owns 1 board — use Deactivate on their row/)).toBeInTheDocument()
    expect(api.deactivateAdminUser).not.toHaveBeenCalled()

    fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate 2' }))
    await waitFor(() => expect(within(screen.getByRole('dialog')).getByText('2 deactivated, 1 skipped')).toBeInTheDocument())
    expect(api.deactivateAdminUser.mock.calls.map((c) => c[0])).toEqual([2, 3])
    expect(within(screen.getByRole('dialog')).getByText(/Skipped: Owns 1 board/)).toBeInTheDocument()

    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }))
    // The skipped owner stays selected; the deactivated accounts do not.
    await waitFor(() => expect(within(bar()).getByText('1 selected')).toBeInTheDocument())
    expect(within(usersList()).getByLabelText('Select Owen')).toBeChecked()
    expect(within(bar()).getByRole('status')).toHaveTextContent('2 deactivated, 1 skipped')
  })

  it('wraps a long @username in the confirm list instead of clipping it (#2747)', async () => {
    const long = 'u'.repeat(80)
    db = [...db, row({ id: 7, username: long, display_name: 'Longname' })]
    await renderUsers()
    fireEvent.click(within(usersList()).getByLabelText('Select Longname'))
    fireEvent.click(within(bar()).getByRole('button', { name: /^Deactivate/ }))
    const dialog = await screen.findByRole('dialog')
    const handle = within(within(dialog).getByLabelText('Accounts that will change')).getByText(`@${long}`)
    expect(handle).toBeInTheDocument()
    expect(handle).not.toHaveClass('truncate')
    expect(handle).toHaveClass('break-all')
    const name = within(within(dialog).getByLabelText('Accounts that will change')).getByText('Longname')
    expect(name).not.toHaveClass('truncate')
    expect(name).toHaveClass('break-words')
  })

  it('make admin names every account before granting', async () => {
    await renderUsers()
    for (const n of ['Alice', 'Bob']) fireEvent.click(within(usersList()).getByLabelText(`Select ${n}`))
    fireEvent.click(within(bar()).getByRole('button', { name: /^Make admin/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Make 2 accounts site admins?')).toBeInTheDocument()
    expect(within(within(dialog).getByLabelText('Accounts that will change')).getAllByRole('listitem')).toHaveLength(2)
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.patchAdminUser).not.toHaveBeenCalled()
    // Cancel keeps the selection.
    expect(within(bar()).getByText('2 selected')).toBeInTheDocument()
  })

  it('a server refusal shows as a skipped row with its reason', async () => {
    api.patchAdminUser.mockRejectedValueOnce(Object.assign(new Error('x'), { response: { status: 400, data: { detail: 'Cannot demote the last active site admin.' } } }))
    db = db.map((u) => (u.id === 2 ? { ...u, is_site_admin: true } : u))
    await renderUsers()
    fireEvent.click(within(usersList()).getByLabelText('Select Alice'))
    fireEvent.click(within(bar()).getByRole('button', { name: /^Demote admin/ }))
    fireEvent.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Demote 1' }))
    await waitFor(() => expect(screen.getByText('No accounts changed, 1 skipped')).toBeInTheDocument())
    expect(screen.getByText('Skipped: Cannot demote the last active site admin.')).toBeInTheDocument()
  })

  it('Cancel on the confirm returns focus to the bar action that opened it', async () => {
    await renderUsers()
    fireEvent.click(within(usersList()).getByLabelText('Select Alice'))
    const deactivate = within(bar()).getByRole('button', { name: /^Deactivate/ })
    deactivate.focus()
    fireEvent.click(deactivate)
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toHaveFocus()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(within(bar()).getByRole('button', { name: /^Deactivate/ })).toHaveFocus())
  })

  it('focus goes to the result summary when a run ends, and to the Users heading after Done', async () => {
    await renderUsers()
    fireEvent.click(within(usersList()).getByLabelText('Select Alice'))
    fireEvent.click(within(bar()).getByRole('button', { name: /^Deactivate/ }))
    const dialog = await screen.findByRole('dialog')
    fireEvent.click(within(dialog).getByRole('button', { name: 'Deactivate 1' }))
    const summary = await within(screen.getByRole('dialog')).findByRole('heading', { name: '1 deactivated' })
    await waitFor(() => expect(summary).toHaveFocus())
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }))
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Users' })).toHaveFocus())
  })

  it('a row deactivation re-reads only the counts, one row', async () => {
    await renderUsers()
    const r = within(rowOf('Alice'))
    fireEvent.click(r.getByRole('button', { name: 'Deactivate Alice' }))
    fireEvent.click(await r.findByRole('button', { name: 'Deactivate' }))
    await waitFor(() => expect(api.getAdminUsers).toHaveBeenCalledWith(expect.objectContaining({ page_size: 1, offset: 0 })))
  })

  it('changing the search, filter or sort clears the selection', async () => {
    await renderUsers()
    fireEvent.click(within(usersList()).getByLabelText('Select Alice'))
    expect(bar()).toBeInTheDocument()
    fireEvent.click(within(screen.getByLabelText('Filter users')).getByRole('button', { name: /^Active/ }))
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Bulk actions' })).not.toBeInTheDocument())
  })
})
