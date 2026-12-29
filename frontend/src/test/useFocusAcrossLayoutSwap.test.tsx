import { fireEvent, render, screen } from '@testing-library/react'
import { useState } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'
import HealthStatusControl from '../components/Common/HealthStatusControl'
import BoardSwitcher from '../components/Layout/BoardSwitcher'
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
  const scrollIntoView = Element.prototype.scrollIntoView
  afterEach(() => { Element.prototype.scrollIntoView = scrollIntoView })

  it('hands focus on the opener to its new self', () => {
    const view = render(<Toolbar phone={false} />)
    opener().focus()
    view.rerender(<Toolbar phone />)
    expect(screen.getByRole('button', { name: 'View phone' })).toHaveFocus()
  })

  it('brings the new self into view (#3630)', () => {
    const seen = vi.fn()
    const view = render(<Toolbar phone={false} />)
    opener().focus()
    Element.prototype.scrollIntoView = seen
    view.rerender(<Toolbar phone />)
    expect(seen).toHaveBeenCalledWith({ block: 'nearest', inline: 'nearest' })
    expect(seen.mock.contexts[0]).toBe(opener())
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

// The page header draws these two in a different place per layout, so both are mounted anew, popover closed.
describe.each([
  ['health status', /^Health status/, () => (
    <HealthStatusControl entityKind="board" entityName="Roadmap" parentName={null} canEdit health_status={null}
      effective_health_status={null} health_status_source={null} onSave={vi.fn()} />
  )],
  ['board switcher', /switch board$/, () => <BoardSwitcher board={{ id: 1, name: 'Roadmap', group: null }} />],
] as const)('the header %s opener (#3593)', (_, name, control) => {
  function Header({ phone }: { phone: boolean }) {
    useFocusAcrossLayoutSwap(phone)
    return (
      <MemoryRouter>
        <input aria-label="other" />
        {phone ? <section>{control()}</section> : <div>{control()}</div>}
      </MemoryRouter>
    )
  }
  const open = () => {
    const view = render(<Header phone={false} />)
    fireEvent.click(screen.getByRole('button', { name }))
    return view
  }

  it('gets focus back when it was inside the popover', () => {
    const view = open()
    const panel = screen.getByRole('dialog')
    panel.querySelector<HTMLElement>('input, button')!.focus()
    expect(panel).toContainElement(document.activeElement as HTMLElement)
    view.rerender(<Header phone />)
    expect(screen.getByRole('button', { name })).toHaveFocus()
  })

  it('leaves focus elsewhere alone', () => {
    const view = open()
    screen.getByRole('textbox', { name: 'other' }).focus()
    view.rerender(<Header phone />)
    expect(screen.getByRole('textbox', { name: 'other' })).toHaveFocus()
  })
})

describe('useFocusAcrossLayoutSwap stand-in (#3630)', () => {
  function Header({ phone }: { phone: boolean }) {
    useFocusAcrossLayoutSwap(phone)
    return (
      <>
        <input aria-label="other" />
        {phone
          ? <button type="button" data-focus-fallback="account-menu">Drawer</button>
          : <div><button type="button" data-focus-key="account-menu" aria-controls="account-panel">Account</button><div id="account-panel"><button type="button">Sign out</button></div></div>}
      </>
    )
  }

  it('moves focus to the named stand-in when the layout drops the opener', () => {
    const view = render(<Header phone={false} />)
    screen.getByRole('button', { name: 'Sign out' }).focus()
    view.rerender(<Header phone />)
    expect(screen.getByRole('button', { name: 'Drawer' })).toHaveFocus()
  })

  it('leaves focus that was elsewhere alone', () => {
    const view = render(<Header phone={false} />)
    screen.getByRole('textbox', { name: 'other' }).focus()
    view.rerender(<Header phone />)
    expect(screen.getByRole('textbox', { name: 'other' })).toHaveFocus()
  })
})

// A phone board shows one column: an opener from another column has no match there.
describe('useFocusAcrossLayoutSwap, an opener from a column the phone board is not showing (#3630)', () => {
  function Board({ phone, shown = 1, standIn = true }: { phone: boolean; shown?: number; standIn?: boolean }) {
    useFocusAcrossLayoutSwap(phone)
    const opener = (id: number) => (
      <button key={id} type="button" data-focus-key={`column-policy-${id}`} data-focus-group={`column-${id}`}>Policy {id}</button>
    )
    return phone
      ? <section>{standIn && <button type="button" data-focus-fallback="column-2">Column 2 tab</button>}{opener(shown)}</section>
      : <div>{opener(1)}{opener(2)}</div>
  }

  it("moves focus to that column's tab, and a later switch does not pull it again", () => {
    const view = render(<Board phone={false} />)
    screen.getByRole('button', { name: 'Policy 2' }).focus()
    view.rerender(<Board phone />)
    const tab = screen.getByRole('button', { name: 'Column 2 tab' })
    expect(tab).toHaveFocus()
    tab.blur()
    view.rerender(<Board phone shown={2} />)
    expect(document.body).toHaveFocus()
  })

  it.each(['pointerDown', 'keyDown'] as const)('drops a key nothing matched once the person acts (%s)', (event) => {
    const view = render(<Board phone={false} />)
    screen.getByRole('button', { name: 'Policy 2' }).focus()
    view.rerender(<Board phone standIn={false} />)
    fireEvent[event](document.body)
    view.rerender(<Board phone standIn={false} shown={2} />)
    expect(document.body).toHaveFocus()
  })
})

// A lane header, a card and a dialog's opener, each drawn anew (#3630).
describe('useFocusAcrossLayoutSwap groups (#3630)', () => {
  function Grid({ phone, tab = true }: { phone: boolean; tab?: boolean }) {
    useFocusAcrossLayoutSwap(phone)
    return (
      <div data-testid="board" tabIndex={-1} data-focus-group="board" data-focus-fallback="board">
        {phone
          ? <section>{tab && <button type="button" data-focus-fallback="column-1">Tab</button>}</section>
          : <div data-focus-group="column-1"><div tabIndex={0} data-testid="card" data-focus-key="card-5"><button type="button">In the card</button></div></div>}
      </div>
    )
  }

  it.each([
    ['the stand-in of the nearest group', true, () => screen.getByRole('button', { name: 'Tab' })],
    ['the group around it when that has none', false, () => screen.getByTestId('board')],
  ])('gives focus inside a removed element to %s', (_, tab, lands) => {
    const view = render(<Grid phone={false} />)
    screen.getByRole('button', { name: 'In the card' }).focus()
    view.rerender(<Grid phone tab={tab} />)
    expect(lands()).toHaveFocus()
  })

  it('gives focus on a control inside a card to the same card', () => {
    function Card({ phone }: { phone: boolean }) {
      useFocusAcrossLayoutSwap(phone)
      const card = <div tabIndex={0} data-testid="card" data-focus-key="card-5"><button type="button">In the card</button></div>
      return phone ? <section>{card}</section> : <div>{card}</div>
    }
    const view = render(<Card phone={false} />)
    screen.getByRole('button', { name: 'In the card' }).focus()
    view.rerender(<Card phone />)
    expect(screen.getByTestId('card')).toHaveFocus()
  })

  it('does not pull focus later once the person has pressed a key', async () => {
    const view = render(<Grid phone={false} />)
    const own = document.body.appendChild(document.createElement('button'))
    own.dataset.focusKey = 'gone'
    own.focus()
    own.remove()
    await Promise.resolve()
    fireEvent.keyDown(document.body, { key: 'a' })
    const back = document.body.appendChild(document.createElement('button'))
    back.dataset.focusKey = 'gone'
    view.rerender(<Grid phone />)
    expect(back).not.toHaveFocus()
    back.remove()
  })
})

describe('a lane health control drawn anew (#3630)', () => {
  it.each(['pill', 'icon'] as const)('follows the %s by the key its caller gives', (trigger) => {
    function Lane({ phone }: { phone: boolean }) {
      useFocusAcrossLayoutSwap(phone)
      const control = (
        <HealthStatusControl entityKind="swimlane" entityName="General" parentName={null} canEdit trigger={trigger} focusKey="lane-health-1"
          health_status={null} effective_health_status={null} health_status_source={null} onSave={vi.fn()} />
      )
      return phone ? <section>{control}</section> : <div>{control}</div>
    }
    const view = render(<Lane phone={false} />)
    const opener = () => screen.getByRole('button', { name: /health status/i })
    fireEvent.click(opener())
    screen.getByRole('dialog').querySelector<HTMLElement>('input, button')!.focus()
    view.rerender(<Lane phone />)
    expect(opener()).toHaveFocus()
  })
})
