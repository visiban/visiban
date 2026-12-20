import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import GroupPageTabs, { type GroupPageTab } from '../components/Group/GroupPageTabs'

// #3229: at 320px the strip scrolls; a switch (from the strip or from outside it) keeps the
// active tab whole inside the strip, and only the strip scrolls. jsdom has no layout, so the
// boxes are pinned on the rendered nodes.
const rect = (left: number, right: number) => ({ left, right, top: 0, bottom: 44, width: right - left, height: 44, x: left, y: 0, toJSON: () => ({}) }) as DOMRect

function setup(first: GroupPageTab) {
  const ui = (active: GroupPageTab) => <MemoryRouter><GroupPageTabs active={active} /></MemoryRouter>
  const view = render(ui(first))
  const nav = screen.getByRole('navigation', { name: 'Group sections' })
  let scrollLeft = 36
  Object.defineProperty(nav, 'scrollLeft', { configurable: true, get: () => scrollLeft, set: (v: number) => { scrollLeft = v } })
  nav.getBoundingClientRect = () => rect(16, 304)
  return { nav, switchTo: (tab: GroupPageTab, linkBox: DOMRect) => {
    const name = tab[0].toUpperCase() + tab.slice(1)
    screen.getByRole('link', { name }).getBoundingClientRect = () => linkBox
    view.rerender(ui(tab))
  } }
}

describe('GroupPageTabs keeps the active tab inside the strip (#3229)', () => {
  it('scrolls right by the overhang when the active tab ends past the strip', () => {
    const { nav, switchTo } = setup('overview')
    switchTo('settings', rect(256, 340))
    expect(nav.scrollLeft).toBe(36 + 36)
  })

  it('scrolls left by the overhang when the active tab starts before the strip', () => {
    const { nav, switchTo } = setup('settings')
    switchTo('overview', rect(-20, 70))
    expect(nav.scrollLeft).toBe(0)
  })

  it('leaves the strip alone when the active tab is already whole', () => {
    const { nav, switchTo } = setup('overview')
    switchTo('history', rect(120, 200))
    expect(nav.scrollLeft).toBe(36)
  })
})

describe('GroupPageTabs navigationOnly (#3270)', () => {
  it('offers only Overview and Settings', () => {
    render(<MemoryRouter><GroupPageTabs active="settings" navigationOnly /></MemoryRouter>)
    const links = screen.getAllByRole('link')
    expect(links.map((l) => l.textContent)).toEqual(['Overview', 'Settings'])
    expect(links[1]).toHaveAttribute('aria-current', 'page')
  })
})
