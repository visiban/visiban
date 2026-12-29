import { render, screen } from '@testing-library/react'
import { useState } from 'react'
import { describe, expect, it } from 'vitest'
import { useFocusAcrossLayoutSwap } from '../hooks/useFocusAcrossLayoutSwap'

// #3593 — the two layouts draw the opener in different places, so React mounts a new button.
function Toolbar({ phone, late = false }: { phone: boolean; late?: boolean }) {
  useFocusAcrossLayoutSwap(phone)
  const [sheet] = useState(true)
  const opener = <button type="button" data-focus-key="view" aria-controls="view-panel">View {phone ? 'phone' : 'desktop'}</button>
  return (
    <>
      <input aria-label="other" />
      {phone ? <section>{!late && opener}</section> : <div>{opener}</div>}
      {sheet && <div id="view-panel"><button type="button">In the panel</button></div>}
    </>
  )
}
const opener = () => screen.getByRole('button', { name: /^View/ })

describe('useFocusAcrossLayoutSwap (#3593)', () => {
  it('hands focus on the opener to its new self', () => {
    const view = render(<Toolbar phone={false} />)
    opener().focus()
    view.rerender(<Toolbar phone />)
    expect(screen.getByRole('button', { name: 'View phone' })).toHaveFocus()
  })

  it('waits for an opener that arrives a commit later', () => {
    const view = render(<Toolbar phone={false} />)
    opener().focus()
    view.rerender(<Toolbar phone late />)
    expect(document.body).toHaveFocus()
    view.rerender(<Toolbar phone />)
    expect(opener()).toHaveFocus()
  })

  it('counts focus inside the popover the opener controls', () => {
    function Sheet({ phone }: { phone: boolean }) {
      useFocusAcrossLayoutSwap(phone)
      return phone
        ? <section><button type="button" data-focus-key="view" aria-controls="s">View</button><div id="s"><button type="button">In the sheet</button></div></section>
        : <div><button type="button" data-focus-key="view">View</button></div>
    }
    const view = render(<Sheet phone />)
    screen.getByRole('button', { name: 'In the sheet' }).focus()
    view.rerender(<Sheet phone={false} />)
    expect(opener()).toHaveFocus()
  })

  it('leaves focus that was elsewhere alone', () => {
    const view = render(<Toolbar phone={false} />)
    screen.getByRole('textbox', { name: 'other' }).focus()
    view.rerender(<Toolbar phone />)
    expect(screen.getByRole('textbox', { name: 'other' })).toHaveFocus()
  })

  it('does not take focus back once the person has moved it', () => {
    const view = render(<Toolbar phone={false} />)
    opener().focus()
    view.rerender(<Toolbar phone late />)
    screen.getByRole('textbox', { name: 'other' }).focus()
    view.rerender(<Toolbar phone />)
    expect(screen.getByRole('textbox', { name: 'other' })).toHaveFocus()
  })

  it('still knows the opener when the page header removed it before this render', async () => {
    // A header of its own, outside React, as the page header is to the board.
    const header = document.body.appendChild(document.createElement('header'))
    header.innerHTML = '<button type="button" data-focus-key="live">Live</button>'
    function Board({ phone }: { phone: boolean }) {
      useFocusAcrossLayoutSwap(phone)
      return phone ? <button type="button" data-focus-key="live">Live phone</button> : null
    }
    const view = render(<Board phone={false} />)
    header.querySelector('button')!.focus()
    header.remove()
    await Promise.resolve()
    view.rerender(<Board phone />)
    expect(screen.getByRole('button', { name: 'Live phone' })).toHaveFocus()
  })
})
