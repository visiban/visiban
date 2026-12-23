import { describe, it, expect } from 'vitest'
import { fieldSaveFailureReason } from '../utils/fieldSaveFailure'

const httpError = (status: number, data: unknown) => Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data } })

describe('fieldSaveFailureReason (#3364)', () => {
  it('no response (offline) asks to check the connection', () => {
    expect(fieldSaveFailureReason(new Error('Network Error'))).toBe('Check your connection and try again.')
    expect(fieldSaveFailureReason(Object.assign(new Error('x'), { isAxiosError: true }))).toBe('Check your connection and try again.')
  })

  it("prefers the server's own reason: detail, then a field's first error, ending in a period", () => {
    expect(fieldSaveFailureReason(httpError(403, { detail: 'Not yours.' }))).toBe('Not yours.')
    expect(fieldSaveFailureReason(httpError(400, { due_date: ['Date has wrong format'] }))).toBe('Date has wrong format.')
    expect(fieldSaveFailureReason(httpError(400, { title: 'Too long!' }))).toBe('Too long!')
  })

  it('falls back by status when the body says nothing', () => {
    expect(fieldSaveFailureReason(httpError(403, {}))).toBe("You don't have permission to change this card.")
    expect(fieldSaveFailureReason(httpError(429, ''))).toBe('Too many changes at once. Wait a moment and try again.')
    expect(fieldSaveFailureReason(httpError(400, { detail: '  ', other: [1] }))).toBe('Please try again.')
  })

  it("a 404 or a server error gets plain words, not the server's terse body", () => {
    expect(fieldSaveFailureReason(httpError(404, { detail: 'Not found.' }))).toBe("This card may have been deleted or moved to a board you can't see.")
    expect(fieldSaveFailureReason(httpError(500, { detail: 'Internal Server Error' }))).toBe('Something went wrong on the server. Please try again.')
    expect(fieldSaveFailureReason(httpError(503, '<html>'))).toBe('Something went wrong on the server. Please try again.')
  })
})
