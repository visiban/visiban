import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'

const mockStartConnectedAccount = vi.fn()
const mockStartReauth = vi.fn()
const mockStartSignIn = vi.fn()
vi.mock('../api/auth', () => ({
  startProviderSignIn: (...args: unknown[]) => mockStartSignIn(...args),
  startProviderReauthentication: (...args: unknown[]) => mockStartReauth(...args),
  startConnectedAccount: (...args: unknown[]) => mockStartConnectedAccount(...args),
}))

import { startProviderConnect, startProviderLogin, startProviderReauth } from '../utils/oauth'

describe('startProviderConnect (#2233)', () => {
  const originalLocation = window.location
  let assign: ReturnType<typeof vi.fn>

  beforeEach(() => {
    mockStartConnectedAccount.mockReset()
    assign = vi.fn()
    // jsdom does not implement navigation; capture it instead.
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...originalLocation, assign },
    })
  })

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: originalLocation })
  })

  it('starts the connect through the API and navigates to the provider URL', async () => {
    mockStartConnectedAccount.mockResolvedValue({
      authorization_url: 'https://github.com/login/oauth/authorize?client_id=x&state=abc',
    })
    await startProviderConnect('github')
    expect(mockStartConnectedAccount).toHaveBeenCalledWith('github')
    expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?client_id=x&state=abc')
  })

  it('never posts a form (the Origin: null path is gone)', async () => {
    const submit = vi.spyOn(HTMLFormElement.prototype, 'submit').mockImplementation(() => {})
    mockStartConnectedAccount.mockResolvedValue({ authorization_url: 'https://accounts.google.com/o/oauth2/v2/auth' })
    await startProviderConnect('google')
    expect(submit).not.toHaveBeenCalled()
    expect(document.querySelector('form')).toBeNull()
    submit.mockRestore()
  })

  it('rejects and does not navigate when the start fails', async () => {
    mockStartConnectedAccount.mockRejectedValue(new Error('403'))
    await expect(startProviderConnect('github')).rejects.toThrow('403')
    expect(assign).not.toHaveBeenCalled()
  })

  it('refuses a non-http(s) URL', async () => {
    mockStartConnectedAccount.mockResolvedValue({ authorization_url: 'javascript:alert(1)' })
    await expect(startProviderConnect('github')).rejects.toThrow(/non-http/)
    expect(assign).not.toHaveBeenCalled()
  })

  it('refuses a value that is not a URL', async () => {
    mockStartConnectedAccount.mockResolvedValue({ authorization_url: 'not a url' })
    await expect(startProviderConnect('github')).rejects.toThrow()
    expect(assign).not.toHaveBeenCalled()
  })

  it('navigates to the re-authentication URL with the return path (#2065)', async () => {
    mockStartReauth.mockResolvedValue({ authorization_url: 'https://github.com/login/oauth/authorize?state=r' })
    await startProviderReauth('github', '/boards/3', () => true)
    expect(mockStartReauth).toHaveBeenCalledWith('github', '/boards/3')
    expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=r')
  })

  it('does not navigate when the re-authentication is no longer wanted (#2065)', async () => {
    mockStartReauth.mockResolvedValue({ authorization_url: 'https://github.com/login/oauth/authorize?state=r' })
    await startProviderReauth('github', '/boards/3', () => false)
    expect(assign).not.toHaveBeenCalled()
  })

  it('navigates to the sign-in URL and passes the invite along (#3655)', async () => {
    mockStartSignIn.mockResolvedValue({ authorization_url: 'https://github.com/login/oauth/authorize?state=s' })
    await startProviderLogin('github', 'vbnl_abc', () => true)
    expect(mockStartSignIn).toHaveBeenCalledWith('github', 'vbnl_abc')
    expect(assign).toHaveBeenCalledWith('https://github.com/login/oauth/authorize?state=s')
  })

  it('does not navigate when the sign-in is no longer wanted (#3655)', async () => {
    mockStartSignIn.mockResolvedValue({ authorization_url: 'https://github.com/login/oauth/authorize?state=s' })
    await startProviderLogin('github', undefined, () => false)
    expect(assign).not.toHaveBeenCalled()
  })
})
