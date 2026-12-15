import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LegacyTokensTab from '../components/Admin/LegacyTokensTab'
import { docsUrl } from '../help/docsUrl'
import type { AdminLegacyToken } from '../types'

const phone = vi.hoisted(() => ({ on: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on }))

// #3044 / #3045 — Admin → Legacy tokens: read-only list plus per-row revoke.

vi.mock('../api/auth', () => ({
  getAdminLegacyTokens: vi.fn(),
  revokeAdminLegacyToken: vi.fn(),
}))

import { getAdminLegacyTokens, revokeAdminLegacyToken } from '../api/auth'

const mockList = getAdminLegacyTokens as ReturnType<typeof vi.fn>
const mockRevoke = revokeAdminLegacyToken as ReturnType<typeof vi.fn>

function tok(overrides: Partial<AdminLegacyToken> = {}): AdminLegacyToken {
  return {
    id: 17,
    name: 'ci-deploy',
    prefix: 'vbn_3f9a',
    owner: { id: 42, username: 'jordan' },
    created_at: '2026-03-02T10:15:00Z',
    last_used_at: '2026-12-10T08:01:12Z',
    expires_at: null,
    ...overrides,
  }
}

function page(results: AdminLegacyToken[], extra: { count?: number; page_size?: number } = {}) {
  return { count: results.length, offset: 0, page_size: 50, results, ...extra }
}

function httpError(status: number) {
  return Object.assign(new Error('x'), { response: { status } })
}

describe('LegacyTokensTab (#3044)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    phone.on = false
    mockList.mockResolvedValue(page([]))
  })

  it('shows Loading… then the empty state with a docs link', async () => {
    render(<LegacyTokensTab />)
    expect(screen.getByText('Loading…')).toBeInTheDocument()
    expect(await screen.findByText('No legacy tokens.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /Personal access tokens/ })).toHaveAttribute('href', docsUrl('tokens.personal'))
  })

  it('links the heading to its admin-panel docs section', async () => {
    render(<LegacyTokensTab />)
    const heading = await screen.findByRole('heading', { level: 3, name: 'Legacy tokens' })
    const link = within(heading.parentElement!.parentElement!).getByRole('link', { name: /legacy tokens, opens docs/i })
    expect(link).toHaveAttribute('href', docsUrl('admin.legacy-tokens'))
  })

  it('shows the load error and retries', async () => {
    mockList.mockRejectedValueOnce(new Error('boom'))
    render(<LegacyTokensTab />)
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Failed to load legacy tokens.'))
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByText('No legacy tokens.')).toBeInTheDocument()
  })

  it('renders owner, token, created, last used and expires', async () => {
    mockList.mockResolvedValue(page([
      tok(),
      tok({ id: 18, name: 'old', prefix: 'vbn_zzzz', owner: { id: 5, username: 'sam' }, last_used_at: null, expires_at: '2027-01-05T12:00:00Z' }),
    ]))
    render(<LegacyTokensTab />)
    const rows = await screen.findAllByRole('row')
    const first = within(rows[1])
    expect(first.getByText('jordan')).toBeInTheDocument()
    expect(first.getByText('ci-deploy')).toBeInTheDocument()
    expect(first.getByText('vbn_3f9a')).toBeInTheDocument()
    expect(first.getByText('Mar 2, 2026')).toBeInTheDocument()
    expect(first.getByText('Dec 10, 2026')).toBeInTheDocument()
    expect(first.getByText('Never')).toBeInTheDocument()
    const second = within(rows[2])
    expect(second.getByText('Never')).toBeInTheDocument()
    expect(second.getByText('Jan 5, 2027')).toBeInTheDocument()
    expect(screen.getByText('Showing 1–2 of 2')).toBeInTheDocument()
  })

  it('confirm warns, DELETEs and removes the row', async () => {
    mockList.mockResolvedValue(page([tok(), tok({ id: 18, name: 'other', prefix: 'vbn_zzzz' })]))
    mockRevoke.mockResolvedValue(undefined)
    render(<LegacyTokensTab />)
    await userEvent.click(await screen.findByRole('button', { name: 'Revoke token vbn_3f9a owned by jordan' }))
    expect(screen.getByText(/stops working immediately and can't be undone\. Anything using it will break/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Revoke token' }))
    await waitFor(() => expect(mockRevoke).toHaveBeenCalledWith(17))
    await waitFor(() => expect(screen.queryByText('ci-deploy')).not.toBeInTheDocument())
    expect(screen.getByText('other')).toBeInTheDocument()
    expect(screen.getByText('Showing 1–1 of 1')).toBeInTheDocument()
    expect(mockList).toHaveBeenCalledTimes(1)
  })

  it('Cancel closes the prompt without calling the API', async () => {
    mockList.mockResolvedValue(page([tok()]))
    render(<LegacyTokensTab />)
    await userEvent.click(await screen.findByRole('button', { name: /Revoke token vbn_3f9a/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(mockRevoke).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: /Revoke token vbn_3f9a/ })).toBeInTheDocument()
  })

  it('404 after a revoke refetches and says it is already gone', async () => {
    mockList.mockResolvedValueOnce(page([tok()])).mockResolvedValueOnce(page([]))
    mockRevoke.mockRejectedValue(httpError(404))
    render(<LegacyTokensTab />)
    await userEvent.click(await screen.findByRole('button', { name: /Revoke token vbn_3f9a/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Revoke token' }))
    expect(await screen.findByText(/already revoked or has expired/)).toBeInTheDocument()
    expect(mockList).toHaveBeenCalledTimes(2)
    expect(screen.getByText('No legacy tokens.')).toBeInTheDocument()
  })

  it('a failed revoke keeps the prompt open with an inline error', async () => {
    mockList.mockResolvedValue(page([tok()]))
    mockRevoke.mockRejectedValue(httpError(500))
    render(<LegacyTokensTab />)
    await userEvent.click(await screen.findByRole('button', { name: /Revoke token vbn_3f9a/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Revoke token' }))
    expect(await screen.findByText('Failed to revoke token. Please try again.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Revoke token' })).toBeEnabled()
    expect(screen.getByText('ci-deploy')).toBeInTheDocument()
  })

  it('pages through the list and steps back when the last row of a page is revoked', async () => {
    mockList
      .mockResolvedValueOnce({ count: 3, offset: 0, page_size: 2, results: [tok({ id: 1, name: 'a' }), tok({ id: 2, name: 'b' })] })
      .mockResolvedValueOnce({ count: 3, offset: 2, page_size: 2, results: [tok({ id: 3, name: 'c', prefix: 'vbn_cccc' })] })
      .mockResolvedValueOnce({ count: 2, offset: 0, page_size: 2, results: [tok({ id: 1, name: 'a' }), tok({ id: 2, name: 'b' })] })
    mockRevoke.mockResolvedValue(undefined)
    render(<LegacyTokensTab />)
    await screen.findByText('a')
    await userEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(mockList).toHaveBeenLastCalledWith({ offset: 2 })
    await userEvent.click(await screen.findByRole('button', { name: /Revoke token vbn_cccc/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Revoke token' }))
    await waitFor(() => expect(mockList).toHaveBeenLastCalledWith({ offset: 0 }))
    expect(await screen.findByText('a')).toBeInTheDocument()
  })

  describe('phone layout (#3044 ux-review)', () => {
    beforeEach(() => { phone.on = true })

    it('renders stacked cards, not a table, with the details on one line', async () => {
      mockList.mockResolvedValue(page([tok()]))
      render(<LegacyTokensTab />)
      const card = await screen.findByTestId('legacy-token-card')
      expect(screen.queryByRole('table')).not.toBeInTheDocument()
      expect(within(card).getByText('jordan')).toBeInTheDocument()
      expect(within(card).getByText('ci-deploy')).toBeInTheDocument()
      expect(within(card).getByText('vbn_3f9a')).toBeInTheDocument()
      expect(card).toHaveTextContent('Created Mar 2, 2026 · Last used Dec 10, 2026 · Expires Never')
    })

    it('confirms under the card, revokes, and returns focus to the heading', async () => {
      mockList.mockResolvedValue(page([tok(), tok({ id: 18, prefix: 'vbn_zzzz', owner: { id: 5, username: 'sam' } })]))
      mockRevoke.mockResolvedValue(undefined)
      render(<LegacyTokensTab />)
      await userEvent.click(await screen.findByRole('button', { name: 'Revoke token vbn_3f9a owned by jordan' }))
      const group = screen.getByRole('group', { name: 'Revoke token' })
      expect(screen.getAllByTestId('legacy-token-card')[0]).toContainElement(group)
      expect(group).toHaveTextContent('Revoke "ci-deploy" (vbn_3f9a) owned by jordan?')
      await userEvent.click(within(group).getByRole('button', { name: 'Revoke token' }))
      await waitFor(() => expect(mockRevoke).toHaveBeenCalledWith(17))
      await waitFor(() => expect(screen.getAllByTestId('legacy-token-card')).toHaveLength(1))
      expect(screen.getByRole('heading', { level: 3, name: 'Legacy tokens' })).toHaveFocus()
    })

    it('Cancel closes the prompt and returns focus to its Revoke button', async () => {
      mockList.mockResolvedValue(page([tok()]))
      render(<LegacyTokensTab />)
      await userEvent.click(await screen.findByRole('button', { name: /Revoke token vbn_3f9a/ }))
      await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
      expect(mockRevoke).not.toHaveBeenCalled()
      await waitFor(() => expect(screen.getByRole('button', { name: /Revoke token vbn_3f9a/ })).toHaveFocus())
    })
  })
})
