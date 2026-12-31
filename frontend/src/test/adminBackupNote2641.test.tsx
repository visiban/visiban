import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import AdminPage from '../pages/AdminPage'
import type { SiteSettings, User } from '../types'
import { setRuntimeDocsBase } from '../help/docsUrl'

// Site admin → General → Backups note (#2641): a static reminder that backups are the operator's job.
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => false }))
vi.mock('../components/Layout/Navbar', () => ({ default: () => <div data-testid="navbar" /> }))

const api = vi.hoisted(() => ({ getAdminSettings: vi.fn(), patchAdminSettings: vi.fn() }))
vi.mock('../api/auth', () => ({
  getAdminLegacyTokens: vi.fn(() => Promise.resolve({ count: 0, offset: 0, page_size: 50, results: [] })),
  getAdminSettings: (...a: unknown[]) => api.getAdminSettings(...a),
  patchAdminSettings: (...a: unknown[]) => api.patchAdminSettings(...a),
  getEmailConfirmationStatus: () => Promise.resolve({ own_email_confirmed: true, mail_available: true, link_requested: false, unconfirmed_active_users: 0, unconfirmed_site_admins: 0, active_users_without_email: 0, blocked_reason: null }),
  getAdminUsers: vi.fn().mockResolvedValue({ count: 1, offset: 0, page_size: 50, results: [], counts: { all: 1, active: 1, deactivated: 0, admins: 1 } }),
  patchAdminUser: vi.fn(),
  deactivateAdminUser: vi.fn(),
  clearAdminUserLockout: vi.fn(),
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

const base: SiteSettings = {
  registration_mode: 'open', uploads_enabled: true, maintenance_mode: false, maintenance_message: '',
  maintenance_scheduled_start_at: null,
  maintenance_expected_end_at: null,
  pat_max_lifetime_days: null, pat_default_lifetime_days: null, docs_base_url: null,
  require_email_confirmation: false, email_confirmation_mode: 'optional', email_confirmation_source: 'stored',
}

async function renderGeneral(settings: Partial<SiteSettings> = {}) {
  api.getAdminSettings.mockResolvedValue({ ...base, ...settings })
  render(
    <MemoryRouter initialEntries={['/admin?tab=general']}>
      <AdminPage user={actor} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
    </MemoryRouter>,
  )
  return screen.findByTestId('admin-backups-note')
}

beforeEach(() => {
  vi.clearAllMocks()
  setRuntimeDocsBase(null)
})

describe('Backups note (#2641)', () => {
  it('tells a site admin backups are theirs, with a link to the backup docs', async () => {
    const note = await renderGeneral()
    expect(note).toHaveTextContent(/keeps no backups of its own/)
    const link = screen.getByRole('link', { name: /How to back up this instance/ })
    expect(link.getAttribute('href')).toMatch(/^https:\/\/docs\.visiban\.com\/.*administration\/backup-and-restore\/#cadence-and-off-host-copies$/)
    expect(link).toHaveAttribute('target', '_blank')
    expect(link).toHaveAttribute('rel', expect.stringContaining('noopener'))
  })

  it('is static: no dismiss control', async () => {
    await renderGeneral()
    expect(screen.queryByRole('button', { name: /dismiss|close/i })).toBeNull()
  })

  it('follows the docs address a site admin set', async () => {
    setRuntimeDocsBase('https://docs.example.internal/visiban')
    await renderGeneral()
    expect(screen.getByRole('link', { name: /How to back up this instance/ })).toHaveAttribute('href', 'https://docs.example.internal/visiban/administration/backup-and-restore/#cadence-and-off-host-copies')
    setRuntimeDocsBase(null)
  })
})
