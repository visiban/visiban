import { describe, it, expect } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { createPortal } from 'react-dom'
import { isCardSheetKey, markCardSheetKey } from '../utils/keyboard'

function seen(target: Element): boolean {
  let result = false
  const listener = (e: KeyboardEvent) => { result = isCardSheetKey(e) }
  document.addEventListener('keydown', listener)
  fireEvent.keyDown(target, { key: 'e' })
  document.removeEventListener('keydown', listener)
  return result
}

describe('card sheet shortcut scope (#2767)', () => {
  it('counts keys from the sheet DOM and from layers it portals to <body>, and nothing else', () => {
    render(
      <>
        <button type="button">outside</button>
        <div onKeyDownCapture={markCardSheetKey} data-shortcut-scope="card-sheet">
          <button type="button">inside</button>
          {createPortal(<button type="button">portaled</button>, document.body)}
        </div>
      </>,
    )
    expect(seen(screen.getByText('inside'))).toBe(true)
    expect(seen(screen.getByText('portaled'))).toBe(true)
    expect(seen(screen.getByText('outside'))).toBe(false)
    expect(seen(document.body)).toBe(false)
  })
})
