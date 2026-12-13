import { describe, expect, it } from 'vitest'
import { canEditCardContent, canModifyOthersContent, canModifyOthersContentInDemo } from '../utils/cardContentAccess'
import type { BoardFull, Card } from '../types'

const board = (current_user_role: string, extra: Partial<BoardFull> = {}) =>
  ({ current_user_role, owner: { id: 500 }, members: [{ user: { id: 7 }, is_moderator: true }], ...extra }) as unknown as BoardFull
const card = { created_by: { id: 1 } } as unknown as Card

describe('card content access (#3089)', () => {
  it('lets admins, site admins, the board owner and moderators modify others', () => {
    expect(canModifyOthersContent(board('admin'), 99)).toBe(true)
    expect(canModifyOthersContent(board('site_admin'), 99)).toBe(true)
    expect(canModifyOthersContent(board('member'), 500)).toBe(true)
    expect(canModifyOthersContent(board('member'), 7)).toBe(true)
  })

  it('denies a plain member and an unknown user', () => {
    expect(canModifyOthersContent(board('member'), 99)).toBe(false)
    expect(canModifyOthersContent(board('member', { owner: undefined }), undefined)).toBe(false)
  })

  it('widens to the demo visitor only in demo mode', () => {
    expect(canModifyOthersContentInDemo(board('member'), 99, true)).toBe(true)
    expect(canModifyOthersContentInDemo(board('member'), 99, undefined)).toBe(false)
  })

  it('denies an unknown card, user or creator', () => {
    expect(canEditCardContent(card, 1, false)).toBe(true)
    expect(canEditCardContent(card, 99, false)).toBe(false)
    expect(canEditCardContent(undefined, 1, false)).toBe(false)
    expect(canEditCardContent(card, undefined, false)).toBe(false)
    expect(canEditCardContent({ created_by: null } as unknown as Card, undefined, false)).toBe(false)
  })
})
