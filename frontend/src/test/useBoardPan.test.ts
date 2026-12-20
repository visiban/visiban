import { describe, it, expect, afterEach } from 'vitest'
import { renderHook, cleanup, act } from '@testing-library/react'
import { fireEvent } from '@testing-library/dom'
import { useBoardPan } from '../hooks/useBoardPan'

afterEach(() => {
  cleanup()
})

function makeScrollEl() {
  const el = document.createElement('div')
  // jsdom doesn't support real scroll, but we can write scrollLeft/scrollTop
  Object.defineProperty(el, 'scrollLeft', { writable: true, value: 0 })
  Object.defineProperty(el, 'scrollTop', { writable: true, value: 0 })
  document.body.appendChild(el)
  return el
}

function renderPan(el: HTMLDivElement) {
  return renderHook(() => {
    useBoardPan(el)
  })
}

describe('useBoardPan', () => {
  it('sets cursor grab on the scroll container when Space is held', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    expect(el.style.cursor).toBe('grab')
  })

  it('clears cursor when Space is released', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => { fireEvent.keyUp(document, { code: 'Space' }) })
    expect(el.style.cursor).toBe('')
  })

  it('does not arm pan when focus is inside an input', () => {
    const el = makeScrollEl()
    renderPan(el)
    const input = document.createElement('input')
    document.body.appendChild(input)
    input.focus()
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    expect(el.style.cursor).toBe('')
    input.remove()
  })

  it('does not arm pan when focus is inside a textarea', () => {
    const el = makeScrollEl()
    renderPan(el)
    const textarea = document.createElement('textarea')
    document.body.appendChild(textarea)
    textarea.focus()
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    expect(el.style.cursor).toBe('')
    textarea.remove()
  })

  it('calls preventDefault on Space keydown to suppress browser scroll', () => {
    const el = makeScrollEl()
    renderPan(el)
    let prevented = false
    act(() => {
      const ev = new KeyboardEvent('keydown', { code: 'Space', bubbles: true, cancelable: true })
      Object.defineProperty(ev, 'preventDefault', { value: () => { prevented = true } })
      document.dispatchEvent(ev)
    })
    expect(prevented).toBe(true)
  })

  it('does not arm pan on key repeat', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space', repeat: true }) })
    expect(el.style.cursor).toBe('')
  })

  it('sets cursor grabbing on mousedown while pan is armed', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => {
      fireEvent.mouseDown(el, { button: 0, clientX: 100, clientY: 50 })
    })
    expect(el.style.cursor).toBe('grabbing')
  })

  it('does not activate pan on non-primary button', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => { fireEvent.mouseDown(el, { button: 2, clientX: 100, clientY: 50 }) })
    expect(el.style.cursor).toBe('grab')
  })

  it('does not activate pan when mousedown target has data-no-pan', () => {
    const el = makeScrollEl()
    renderPan(el)
    const card = document.createElement('div')
    card.setAttribute('data-no-pan', '')
    el.appendChild(card)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => { fireEvent.mouseDown(card, { button: 0, clientX: 100, clientY: 50 }) })
    expect(el.style.cursor).toBe('grab')
    card.remove()
  })

  it('translates mousemove into scrollLeft/scrollTop delta', () => {
    const el = makeScrollEl()
    ;(el as unknown as { scrollLeft: number }).scrollLeft = 200
    ;(el as unknown as { scrollTop: number }).scrollTop = 100
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => { fireEvent.mouseDown(el, { button: 0, clientX: 50, clientY: 30 }) })
    act(() => { fireEvent.mouseMove(document, { clientX: 70, clientY: 50 }) })
    // dx=20, dy=20; new scrollLeft = 200-20=180, scrollTop=100-20=80
    expect((el as unknown as { scrollLeft: number }).scrollLeft).toBe(180)
    expect((el as unknown as { scrollTop: number }).scrollTop).toBe(80)
  })

  it('mousemove has no effect when pan is not active', () => {
    const el = makeScrollEl()
    ;(el as unknown as { scrollLeft: number }).scrollLeft = 100
    renderPan(el)
    act(() => { fireEvent.mouseMove(document, { clientX: 50, clientY: 50 }) })
    expect((el as unknown as { scrollLeft: number }).scrollLeft).toBe(100)
  })

  it('reverts cursor to grab after mouseup while Space is still held', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => { fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 }) })
    act(() => { fireEvent.mouseUp(document) })
    expect(el.style.cursor).toBe('grab')
  })

  it('clears cursor completely on mouseup if Space was released mid-drag', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => { fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 }) })
    act(() => { fireEvent.keyUp(document, { code: 'Space' }) })
    act(() => { fireEvent.mouseUp(document) })
    expect(el.style.cursor).toBe('')
  })

  it('disarms pan on window blur', () => {
    const el = makeScrollEl()
    renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    expect(el.style.cursor).toBe('grab')
    act(() => { fireEvent.blur(window) })
    expect(el.style.cursor).toBe('')
  })

  it('clears cursor on unmount', () => {
    const el = makeScrollEl()
    const { unmount } = renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    unmount()
    expect(el.style.cursor).toBe('')
  })

  it('does not move scroll after unmount', () => {
    const el = makeScrollEl()
    ;(el as unknown as { scrollLeft: number }).scrollLeft = 100
    const { unmount } = renderPan(el)
    act(() => { fireEvent.keyDown(document, { code: 'Space' }) })
    act(() => { fireEvent.mouseDown(el, { button: 0, clientX: 0, clientY: 0 }) })
    unmount()
    act(() => { fireEvent.mouseMove(document, { clientX: 50, clientY: 0 }) })
    expect((el as unknown as { scrollLeft: number }).scrollLeft).toBe(100)
  })

  it('does not arm pan when Space is pressed on a focused card face (it opens the detail panel)', () => {
    const el = makeScrollEl()
    renderPan(el)
    const card = document.createElement('div')
    card.setAttribute('data-card-id', '1')
    const inner = document.createElement('span')
    card.appendChild(inner)
    el.appendChild(card)
    act(() => { fireEvent.keyDown(inner, { code: 'Space' }) })
    expect(el.style.cursor).toBe('')
  })

  it('does not arm pan when Space was already handled (defaultPrevented)', () => {
    const el = makeScrollEl()
    renderPan(el)
    const btn = document.createElement('div')
    el.appendChild(btn)
    btn.addEventListener('keydown', (e) => e.preventDefault())
    act(() => { fireEvent.keyDown(btn, { code: 'Space' }) })
    expect(el.style.cursor).toBe('')
  })

  it('still arms pan when Space is pressed outside a card', () => {
    const el = makeScrollEl()
    renderPan(el)
    const other = document.createElement('div')
    el.appendChild(other)
    act(() => { fireEvent.keyDown(other, { code: 'Space' }) })
    expect(el.style.cursor).toBe('grab')
  })
})

describe('useBoardPan leaves Space to a focused control (#2966)', () => {
  it.each([
    ['button', {}],
    ['a', { href: '#x' }],
    ['div', { role: 'button', tabindex: '0' }],
    ['div', { role: 'menuitem', tabindex: '0' }],
    ['div', { role: 'switch', tabindex: '0' }],
  ] as const)('<%s %o> keeps its Space press and pan stays off', (tag, attrs) => {
    const el = makeScrollEl()
    renderPan(el)
    const control = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs)) control.setAttribute(k, v)
    el.appendChild(control)
    control.focus()
    let notCanceled = false
    act(() => { notCanceled = fireEvent.keyDown(control, { code: 'Space' }) })
    expect(notCanceled).toBe(true)
    expect(el.style.cursor).toBe('')
  })

  it('a span inside a button counts as the button', () => {
    const el = makeScrollEl()
    renderPan(el)
    const button = document.createElement('button')
    const inner = document.createElement('span')
    button.appendChild(inner)
    el.appendChild(button)
    act(() => { fireEvent.keyDown(inner, { code: 'Space' }) })
    expect(el.style.cursor).toBe('')
  })
})

describe('useBoardPan inside dialogs and popovers (#2710)', () => {
  it.each([
    ['aria-modal', 'true'],
    ['data-shortcut-scope', 'card-sheet'],
    ['data-shortcut-scope', 'popover'],
  ])('leaves Space on a button inside [%s="%s"] to the button', (attr, value) => {
    const el = makeScrollEl()
    renderPan(el)
    const scope = document.createElement('div')
    scope.setAttribute(attr, value)
    const button = document.createElement('button')
    scope.appendChild(button)
    document.body.appendChild(scope)
    button.focus()
    let notCanceled = false
    act(() => { notCanceled = fireEvent.keyDown(button, { code: 'Space' }) })
    expect(notCanceled).toBe(true)
    expect(el.style.cursor).toBe('')
    scope.remove()
  })

  // #975: the tour no longer has a pan step, so its dialog gets no exception: Space presses the tour's own button.
  it('does not arm pan from an onboarding tour step (no tour step says to hold Space)', () => {
    const el = makeScrollEl()
    renderPan(el)
    const scope = document.createElement('div')
    scope.setAttribute('aria-modal', 'true')
    scope.setAttribute('data-testid', 'onboarding-tour')
    const button = document.createElement('button')
    scope.appendChild(button)
    document.body.appendChild(scope)
    button.focus()
    let notCanceled = true
    act(() => { notCanceled = fireEvent.keyDown(button, { code: 'Space' }) })
    expect(notCanceled).toBe(true)
    expect(el.style.cursor).toBe('')
    scope.remove()
  })
})
