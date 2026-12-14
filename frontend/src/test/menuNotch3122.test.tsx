import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import OverflowMenu from '../components/Layout/OverflowMenu'
import { notchLeft, MENU_ATTACH_GAP } from '../components/Common/MenuNotch'

// #3122: the board header's menus attach to their trigger: 8px below it, left-aligned, with a 10px notch, and the
// trigger takes the open tint.
const rect = (left: number, right: number) =>
  ({ top: 10, bottom: 46, left, right, width: right - left, height: 36, x: left, y: 10, toJSON: () => ({}) }) as DOMRect

afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('notchLeft (#3122)', () => {
  it('centers over a narrow trigger and sits 16px in on a wide one', () => {
    expect(notchLeft(120, 20, 100, 240)).toBe(125)
    expect(notchLeft(100, 300, 100, 240)).toBe(111)
  })

  it('stays inside the panel corners when the panel is clamped away from the trigger', () => {
    expect(notchLeft(990, 30, 700, 240)).toBe(700 + 240 - 18)
    expect(notchLeft(0, 30, 8, 240)).toBe(16)
  })
})

function openMenu(attached: boolean, left = 100, right = 136) {
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
  render(<OverflowMenu items={[{ id: 'a', label: 'Alpha', onSelect: () => {} }]} ariaLabel="Board actions" align="left" attached={attached} />)
  const trigger = screen.getByRole('button', { name: 'Board actions' })
  trigger.getBoundingClientRect = () => rect(left, right)
  fireEvent.click(trigger)
  return { trigger, menu: screen.getByRole('menu') }
}

describe('OverflowMenu attached (#3122)', () => {
  it('opens 8px below the trigger, left-aligned, with a notch over the trigger and the open tint', () => {
    const { trigger, menu } = openMenu(true)
    expect(menu.style.top).toBe(`${46 + MENU_ATTACH_GAP}px`)
    expect(menu.style.left).toBe('100px')
    const notch = screen.getByTestId('menu-notch')
    expect(notch).toHaveAttribute('aria-hidden', 'true')
    expect(notch.style.top).toBe(`${46 + MENU_ATTACH_GAP - 5}px`)
    expect(notch.style.left).toBe('111px')
    expect(trigger).toHaveClass('text-info-on-tint', 'bg-info/10', 'border', 'border-primary-soft')
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).toBeNull()
    expect(screen.queryByTestId('menu-notch')).toBeNull()
    expect(trigger).toHaveClass('border-transparent')
  })

  it('drops the notch when the panel flips to right-aligned near the right edge', () => {
    openMenu(true, window.innerWidth - 30, window.innerWidth - 6)
    expect(screen.getByRole('menu').style.right).toBe('6px')
    expect(screen.queryByTestId('menu-notch')).toBeNull()
  })

  it('a plain menu keeps the 4px gap, no notch and no border', () => {
    const { trigger, menu } = openMenu(false)
    expect(menu.style.top).toBe('50px')
    expect(screen.queryByTestId('menu-notch')).toBeNull()
    expect(trigger.className).not.toMatch(/(^|\s)border(\s|$)/)
  })
})
