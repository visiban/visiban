import { afterEach, describe, expect, it } from 'vitest'
import { rememberSignedOutPath, safeReturnPath } from '../utils/signInReturn'

describe('safeReturnPath (#3341)', () => {
  it.each(['/boards/5?sort=due#x', '/', '/groups/2'])('keeps %s', (p) => expect(safeReturnPath(p)).toBe(p))
  it.each(['//evil.example', 'https://evil.example', '/\\evil.example', '/\t/evil.example', '', null, undefined, 'boards/5'])(
    'rejects %s', (p) => expect(safeReturnPath(p as string)).toBeNull())
})

describe('rememberSignedOutPath (#3341)', () => {
  afterEach(() => sessionStorage.clear())
  const at = (pathname: string, search = '', hash = '') => rememberSignedOutPath({ pathname, search, hash })

  it('stores the path with its query and hash', () => {
    at('/boards/5', '?sort=due', '#c1')
    expect(sessionStorage.getItem('returnTo')).toBe('/boards/5?sort=due#c1')
  })
  it('does not overwrite a join entry', () => {
    sessionStorage.setItem('returnTo', '/join/tok')
    at('/boards/5')
    expect(sessionStorage.getItem('returnTo')).toBe('/join/tok')
  })
  it('a newer link replaces an older one (#3370 round 2)', () => {
    at('/boards/5', '?a=1')
    at('/boards/6', '?b=2')
    expect(sessionStorage.getItem('returnTo')).toBe('/boards/6?b=2')
  })
  it.each(['/', '/login', '/join/abc', '/share/abc', '/forgot-password', '/reset-password/a/b', '/confirm-email/k', '/welcome'])(
    'ignores %s', (p) => { at(p); expect(sessionStorage.getItem('returnTo')).toBeNull() })
})
