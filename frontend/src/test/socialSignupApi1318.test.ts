import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn(), delete: vi.fn() } }))

import client from '../api/client'
import { dropPendingSocialSignup, getPendingSocialSignup, submitSocialSignup } from '../api/auth'

const URL = '/api/v1/auth/social-signup/'

describe('the Welcome step API (#1318)', () => {
  beforeEach(() => vi.clearAllMocks())

  it('reads the pending sign-up', async () => {
    vi.mocked(client.get).mockResolvedValue({ data: { signup_id: 's' } })
    await expect(getPendingSocialSignup()).resolves.toEqual({ signup_id: 's' })
    expect(client.get).toHaveBeenCalledWith(URL)
  })
  it('submits the form', async () => {
    vi.mocked(client.post).mockResolvedValue({ data: { status: 'signed_in' } })
    const form = { signup_id: 's', name: 'N', username: 'u', email: 'e@example.com' }
    await expect(submitSocialSignup(form)).resolves.toEqual({ status: 'signed_in' })
    expect(client.post).toHaveBeenCalledWith(URL, form)
  })
  it('drops it, resolving to nothing (204)', async () => {
    vi.mocked(client.delete).mockResolvedValue({ data: '' })
    await expect(dropPendingSocialSignup()).resolves.toBeUndefined()
    expect(client.delete).toHaveBeenCalledWith(URL)
  })
})
