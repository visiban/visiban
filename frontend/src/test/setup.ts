import '@testing-library/jest-dom'
import { afterEach } from 'vitest'
import { configure } from '@testing-library/react'

// A lane's Details open state is remembered per device (#2936); forget it between tests so one test's
// open Details never reaches the next.
afterEach(() => {
  if (typeof localStorage === 'undefined') return
  for (const key of Object.keys(localStorage)) if (key.endsWith(':lane-details-open')) localStorage.removeItem(key)
})

// useConfirmAnnouncement (#1435) keeps one hidden live region on document.body
// that repeats each open inline-confirm prompt's text. Text queries would see
// every prompt twice, so skip it by default; the hook's own test reads it with
// `ignore: ''` or a direct selector.
configure({ defaultIgnore: 'script, style, [data-confirm-announcer]' })

// findBy* and waitFor give up after 1s by default, which loaded CI runners also
// exceed (#2610). Same CI-only allowance as testTimeout in vitest.config.ts.
if (process.env.CI) configure({ asyncUtilTimeout: 5_000 })

// jsdom does not implement PointerEvent.  Polyfill it as a MouseEvent subclass
// so tests that exercise real @dnd-kit/core sensors (which check event.isPrimary
// and event.button) can dispatch pointer events without mocking the library.
// Tests that mock @dnd-kit/core entirely are unaffected.
if (typeof window !== 'undefined' && !('PointerEvent' in window)) {
  class PointerEvent extends MouseEvent {
    readonly pointerId: number
    readonly isPrimary: boolean
    readonly pointerType: string

    constructor(type: string, params: PointerEventInit = {}) {
      super(type, params)
      this.pointerId = params.pointerId ?? 0
      this.isPrimary = params.isPrimary ?? false
      this.pointerType = params.pointerType ?? 'mouse'
    }
  }
  Object.defineProperty(window, 'PointerEvent', { value: PointerEvent, writable: true })
}
