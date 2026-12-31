import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, renderHook } from '@testing-library/react'
import type { AdminUser } from '../types'

// The bulk account runner (#3185): one request per account through the per-user endpoints,
// sequential, pre-skipping what cannot apply, halting when the actor loses standing.
const api = vi.hoisted(() => ({ patchAdminUser: vi.fn(), deactivateAdminUser: vi.fn() }))
vi.mock('../api/auth', () => ({
  patchAdminUser: (...a: unknown[]) => api.patchAdminUser(...a),
  deactivateAdminUser: (...a: unknown[]) => api.deactivateAdminUser(...a),
}))

import { appliesTo, bulkSummary, preSkipReason, useBulkUserActions, type BulkResult } from '../components/Admin/useBulkUserActions'
import { bulkSelectRefusal } from '../components/Admin/userRowGates'

const actor = { id: 1, is_superuser: false }

function row(over: Partial<AdminUser>): AdminUser {
  return {
    id: 2, username: 'alice', email: 'a@example.com', display_name: 'Alice', first_name: '', last_name: '',
    avatar_url: '', is_active: true, is_site_admin: false, can_access_all_content: false, is_superuser: false,
    must_change_password: false, date_joined: '2024-01-01T00:00:00Z', last_login: null, owned_boards: [],
    ...over,
  }
}

const httpError = (status: number, data: Record<string, unknown> = {}) => Object.assign(new Error('http'), { response: { status, data } })

beforeEach(() => vi.clearAllMocks())

describe('eligibility', () => {
  it('appliesTo follows the row gates and the current state', () => {
    expect(appliesTo('deactivate', row({}), actor)).toBe(true)
    expect(appliesTo('deactivate', row({ is_active: false }), actor)).toBe(false)
    expect(appliesTo('reactivate', row({ is_active: false }), actor)).toBe(true)
    expect(appliesTo('make_admin', row({ is_site_admin: true }), actor)).toBe(false)
    expect(appliesTo('demote_admin', row({ is_site_admin: true }), actor)).toBe(true)
    // Your own row and a superuser row (for a non-superuser actor) never apply.
    expect(appliesTo('deactivate', row({ id: 1 }), actor)).toBe(false)
    expect(appliesTo('deactivate', row({ is_superuser: true }), actor)).toBe(false)
    // A superuser's site admin cannot be cleared by anyone.
    expect(appliesTo('demote_admin', row({ is_superuser: true, is_site_admin: true }), { id: 1, is_superuser: true })).toBe(false)
  })

  it('a board owner is pre-skipped for deactivation with the transfer route named', () => {
    const owner = row({ owned_boards: [{ id: 1, uid: 'a', name: 'A' }, { id: 2, uid: 'b', name: 'B' }] })
    expect(preSkipReason('deactivate', owner, actor)).toBe('Owns 2 boards — use Deactivate on their row to transfer them')
    expect(preSkipReason('make_admin', owner, actor)).toBeNull()
  })

  it.each([
    ['deactivate', row({ is_active: false }), 'Already deactivated'],
    ['reactivate', row({}), 'Already active'],
    ['make_admin', row({ is_site_admin: true }), 'Already an admin'],
    ['demote_admin', row({}), 'Not an admin'],
    ['deactivate', row({ id: 1 }), "You can't change your own account"],
    ['deactivate', row({ is_superuser: true }), 'Only a superuser can change this account'],
  ] as const)('%s pre-skips with "%s"', (action, u, reason) => {
    expect(preSkipReason(action, u, actor)).toBe(reason)
  })

  it('a row is selectable unless no action could apply to it', () => {
    expect(bulkSelectRefusal(row({}), actor)).toBeNull()
    expect(bulkSelectRefusal(row({ id: 1 }), actor)).toBe("You can't change your own account")
    // A superuser row: a non-superuser cannot change its activation, and its admin flag is fixed.
    expect(bulkSelectRefusal(row({ is_superuser: true, is_site_admin: true }), actor)).toBe('Only a superuser can change this account')
    // ...but a superuser actor can still deactivate it.
    expect(bulkSelectRefusal(row({ is_superuser: true, is_site_admin: true }), { id: 1, is_superuser: true })).toBeNull()
  })
})

describe('bulkSummary', () => {
  const r = (outcome: BulkResult['outcome']): BulkResult => ({ user: row({}), outcome })
  it('names each outcome', () => {
    expect(bulkSummary('deactivate', [r('ok'), r('ok'), r('skipped')])).toBe('2 deactivated, 1 skipped')
    expect(bulkSummary('make_admin', [r('ok'), r('failed'), r('not_attempted')])).toBe('1 made admin, 1 failed, 1 not attempted')
  })
  it('says so when nothing changed', () => {
    expect(bulkSummary('reactivate', [r('skipped')])).toBe('No accounts changed, 1 skipped')
  })
})

describe('useBulkUserActions', () => {
  const a = row({ id: 2, username: 'a' })
  const b = row({ id: 3, username: 'b' })
  const c = row({ id: 4, username: 'c' })
  const owner = row({ id: 5, username: 'owner', owned_boards: [{ id: 1, uid: 'x', name: 'X' }] })

  it('splits the selection into requests and pre-skips, then runs one request per account in order', async () => {
    const order: number[] = []
    api.deactivateAdminUser.mockImplementation(async (id: number) => { order.push(id); return row({ id, is_active: false }) })
    const onFinished = vi.fn()
    const { result } = renderHook(() => useBulkUserActions({ actor, onFinished }))
    act(() => result.current.start('deactivate', [a, owner, b]))
    expect(result.current.phase).toBe('confirm')
    expect(result.current.eligible.map((u) => u.id)).toEqual([2, 3])
    expect(result.current.preSkipped.map((r) => r.user.id)).toEqual([5])
    expect(api.deactivateAdminUser).not.toHaveBeenCalled()
    await act(async () => { await result.current.confirm() })
    expect(order).toEqual([2, 3])
    // No transfers: a board owner is never deactivated by the bulk path.
    expect(api.deactivateAdminUser).toHaveBeenCalledWith(2)
    expect(result.current.phase).toBe('done')
    expect(result.current.results.map((r) => [r.user.id, r.outcome])).toEqual([[5, 'skipped'], [2, 'ok'], [3, 'ok']])
    expect(onFinished).toHaveBeenCalledWith(result.current.results)
  })

  it('reports a server refusal per row and keeps going', async () => {
    api.patchAdminUser
      .mockResolvedValueOnce(row({ id: 2, is_site_admin: false }))
      .mockRejectedValueOnce(httpError(400, { detail: 'Cannot demote the last active site admin.' }))
      .mockRejectedValueOnce(httpError(500))
    const admins = [a, b, c].map((u) => ({ ...u, is_site_admin: true }))
    const { result } = renderHook(() => useBulkUserActions({ actor, onFinished: vi.fn() }))
    act(() => result.current.start('demote_admin', admins))
    await act(async () => { await result.current.confirm() })
    expect(api.patchAdminUser).toHaveBeenNthCalledWith(1, 2, { is_site_admin: false })
    expect(result.current.results.map((r) => [r.outcome, r.reason])).toEqual([
      ['ok', undefined],
      ['skipped', 'Cannot demote the last active site admin.'],
      ['failed', 'Something went wrong'],
    ])
  })

  it('a refused reactivation keeps the server reason on its row and the rest go on', async () => {
    const detail = 'The active account "bob" already signs in with this account\'s email address or username.'
    api.patchAdminUser
      .mockRejectedValueOnce(httpError(409, { detail, code: 'email_in_use' }))
      .mockResolvedValueOnce(row({ id: 3, is_active: true }))
    const { result } = renderHook(() => useBulkUserActions({ actor, onFinished: vi.fn() }))
    act(() => result.current.start('reactivate', [a, b].map((u) => ({ ...u, is_active: false }))))
    await act(async () => { await result.current.confirm() })
    expect(result.current.halted).toBe(false)
    expect(result.current.results.map((r) => [r.user.id, r.outcome, r.reason])).toEqual([
      [2, 'skipped', detail],
      [3, 'ok', undefined],
    ])
  })

  it('a deactivation refused as an owner since the page loaded is skipped with the transfer route', async () => {
    api.deactivateAdminUser.mockRejectedValueOnce(httpError(409, { code: 'owned_boards', owned_boards: [{}] }))
    const { result } = renderHook(() => useBulkUserActions({ actor, onFinished: vi.fn() }))
    act(() => result.current.start('deactivate', [a]))
    await act(async () => { await result.current.confirm() })
    expect(result.current.results[0]).toMatchObject({ outcome: 'skipped', reason: 'Owns 1 board — use Deactivate on their row to transfer it' })
  })

  it('halts on a 403 and marks the rest not attempted without sending them', async () => {
    api.patchAdminUser.mockResolvedValueOnce(row({ id: 2, is_site_admin: true })).mockRejectedValueOnce(httpError(403, { detail: 'nope' }))
    const { result } = renderHook(() => useBulkUserActions({ actor, onFinished: vi.fn() }))
    act(() => result.current.start('make_admin', [a, b, c]))
    await act(async () => { await result.current.confirm() })
    expect(api.patchAdminUser).toHaveBeenCalledTimes(2)
    expect(result.current.halted).toBe(true)
    expect(result.current.results.map((r) => r.outcome)).toEqual(['ok', 'not_attempted', 'not_attempted'])
  })

  it('stop lets the current request finish and sends no more', async () => {
    let release!: () => void
    api.patchAdminUser.mockImplementationOnce(() => new Promise((r) => { release = () => r(row({ id: 2, is_active: true })) }))
    const inactive = [a, b].map((u) => ({ ...u, is_active: false }))
    const { result } = renderHook(() => useBulkUserActions({ actor, onFinished: vi.fn() }))
    act(() => result.current.start('reactivate', inactive))
    let run!: Promise<void>
    act(() => { run = result.current.confirm() })
    expect(result.current.phase).toBe('running')
    act(() => result.current.stop())
    expect(result.current.stopping).toBe(true)
    await act(async () => { release(); await run })
    expect(api.patchAdminUser).toHaveBeenCalledTimes(1)
    expect(result.current.halted).toBe(false)
    expect(result.current.results.map((r) => r.outcome)).toEqual(['ok', 'not_attempted'])
  })

  it('warns before the page unloads only while running', async () => {
    let release!: () => void
    api.patchAdminUser.mockImplementationOnce(() => new Promise((r) => { release = () => r(row({ id: 2 })) }))
    const { result } = renderHook(() => useBulkUserActions({ actor, onFinished: vi.fn() }))
    const fire = () => { const e = new Event('beforeunload', { cancelable: true }); window.dispatchEvent(e); return e.defaultPrevented }
    act(() => result.current.start('reactivate', [{ ...a, is_active: false }]))
    expect(fire()).toBe(false)
    let run!: Promise<void>
    act(() => { run = result.current.confirm() })
    expect(fire()).toBe(true)
    await act(async () => { release(); await run })
    expect(fire()).toBe(false)
  })
})
