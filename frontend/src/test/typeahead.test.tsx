import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import OverflowMenu from '../components/Layout/OverflowMenu'
import UserMenu from '../components/Layout/UserMenu'
import SplitButton from '../components/Common/SplitButton'
import SingleSelectDropdown from '../components/Common/SingleSelectDropdown'
import { TYPEAHEAD_RESET_MS } from '../hooks/useTypeahead'
import type { User } from '../types'

vi.mock('../context/ThemeContext', () => ({ useTheme: () => ({ preference: 'dark', setPreference: vi.fn() }) }))

afterEach(() => vi.useRealTimers())

const key = (k: string, extra: object = {}) => fireEvent.keyDown(document.activeElement!, { key: k, ...extra })
const names = () => document.activeElement?.textContent

describe('type-to-jump (#3097)', () => {
  it('OverflowMenu: prefix match, repeated-letter cycle, disabled skip, reset, and no leak to document', () => {
    vi.useFakeTimers()
    const items = ['Archive', 'Board settings', 'Banned', 'Bulk add', 'Export'].map((label) => ({
      id: label, label, onSelect: vi.fn(), disabled: label === 'Banned',
    }))
    render(<OverflowMenu items={items} />)
    fireEvent.click(screen.getByRole('button'))
    act(() => { vi.advanceTimersByTime(10) })
    expect(names()).toBe('Archive')
    const onDocument = vi.fn()
    document.addEventListener('keydown', onDocument)
    key('b')
    expect(names()).toBe('Board settings')
    key('b')
    expect(names()).toBe('Bulk add')
    act(() => { vi.advanceTimersByTime(TYPEAHEAD_RESET_MS) })
    key('e')
    expect(names()).toBe('Export')
    key('z')
    expect(names()).toBe('Export')
    expect(onDocument).not.toHaveBeenCalled()
    // Modified keys and punctuation are left to the page's shortcuts.
    key('a', { ctrlKey: true })
    key('.')
    expect(onDocument).toHaveBeenCalledTimes(2)
    expect(names()).toBe('Export')
    document.removeEventListener('keydown', onDocument)
  })

  it('OverflowMenu: a key shown as an item shortcut runs that item', () => {
    vi.useFakeTimers()
    const onSelect = vi.fn()
    render(<OverflowMenu items={[{ id: 'a', label: 'Archive', onSelect: vi.fn() }, { id: 'h', label: 'Full history', shortcut: 'H', onSelect }]} />)
    fireEvent.click(screen.getByRole('button'))
    act(() => { vi.advanceTimersByTime(10) })
    key('h')
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('UserMenu: jumps to links, buttons and the labeled theme buttons', () => {
    const user = { id: 1, username: 'sam', display_name: 'Sam', email: 's@example.com' } as unknown as User
    render(<MemoryRouter><UserMenu user={user} open onOpenChange={vi.fn()} onLogout={vi.fn()} /></MemoryRouter>)
    key('k')
    expect(document.activeElement).toHaveTextContent('Keyboard shortcuts')
  })

  it('UserMenu: theme buttons match by accessible name', () => {
    const user = { id: 1, username: 'sam', display_name: 'Sam', email: '' } as unknown as User
    render(<MemoryRouter><UserMenu user={user} open onOpenChange={vi.fn()} onLogout={vi.fn()} /></MemoryRouter>)
    key('l')
    expect(document.activeElement).toHaveAttribute('aria-label', 'Light')
  })

  it('SplitButton: jumps from the chevron into the menu and between items', () => {
    vi.useFakeTimers()
    render(
      <SplitButton
        primaryLabel="Collapse"
        onPrimary={vi.fn()}
        renderMenu={() => (
          <>
            <button type="button" role="menuitem">Hide all</button>
            <button type="button" role="menuitem">Show all</button>
          </>
        )}
      />,
    )
    const chevron = screen.getByRole('button', { name: 'Collapse menu' })
    chevron.focus()
    fireEvent.click(chevron)
    key('s')
    expect(names()).toBe('Show all')
    // Typed on a focused item: it has to move to a different one.
    act(() => { vi.advanceTimersByTime(TYPEAHEAD_RESET_MS) })
    key('h')
    expect(names()).toBe('Hide all')
  })

  const options = [{ value: 'a', label: 'Alice' }, { value: 'b', label: 'Bob' }, { value: 'c', label: 'Carol' }]

  it('SingleSelectDropdown: jumps from the trigger and between items, typing a whole prefix', () => {
    vi.useFakeTimers()
    render(<SingleSelectDropdown label="Member" options={options} selected={null} onChange={vi.fn()} />)
    const trigger = screen.getByRole('button')
    trigger.focus()
    fireEvent.click(trigger)
    key('c')
    expect(names()).toContain('Carol')
    key('a')
    expect(names()).toContain('Carol')
    // Typed on a focused item: it has to move to a different one.
    act(() => { vi.advanceTimersByTime(TYPEAHEAD_RESET_MS) })
    key('b')
    expect(names()).toContain('Bob')
  })

  it('SingleSelectDropdown: a searchable menu keeps its search box and does not jump', () => {
    render(<SingleSelectDropdown label="Member" searchLabel="Search members" options={options} selected={null} onChange={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Member' }))
    const first = screen.getByRole('menuitem', { name: 'Alice' })
    first.focus()
    key('c')
    expect(document.activeElement).toBe(first)
  })
})
