import { act, renderHook } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PHONE_LANDSCAPE_QUERY, usePhoneLandscape } from '../hooks/usePhoneLandscape'

// #3561: one query decides the landscape phone layout, in the hook (structure) and in the `phone-land:` variant (sizes).
const original = window.matchMedia
afterEach(() => { window.matchMedia = original })

describe('usePhoneLandscape (#3561)', () => {
  it('follows the media query and stops listening on unmount', () => {
    let matches = false
    const listeners = new Set<() => void>()
    window.matchMedia = vi.fn((q: string) => ({
      get matches() { return q === PHONE_LANDSCAPE_QUERY && matches },
      addEventListener: (_: string, l: () => void) => listeners.add(l),
      removeEventListener: (_: string, l: () => void) => listeners.delete(l),
    })) as unknown as typeof window.matchMedia
    const { result, unmount } = renderHook(() => usePhoneLandscape())
    expect(result.current).toBe(false)
    act(() => { matches = true; listeners.forEach((l) => l()) })
    expect(result.current).toBe(true)
    act(() => { matches = false; listeners.forEach((l) => l()) })
    expect(result.current).toBe(false)
    unmount()
    expect(listeners.size).toBe(0)
  })

  it('is false where matchMedia is absent', () => {
    window.matchMedia = undefined as unknown as typeof window.matchMedia
    expect(renderHook(() => usePhoneLandscape()).result.current).toBe(false)
  })

  it('the phone-land Tailwind variant is the same query', () => {
    const variant = readFileSync('tailwind.config.js', 'utf8').match(/addVariant\("phone-land", "@media ([^"]+)"\)/)
    expect(variant?.[1]).toBe(PHONE_LANDSCAPE_QUERY)
  })
})
