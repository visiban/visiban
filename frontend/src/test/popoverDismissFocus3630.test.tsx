import { act, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { createRef, type ReactNode } from 'react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import ColumnPolicyPopover from '../components/Board/ColumnPolicyPopover'
import CommitmentPopover from '../components/Board/CommitmentPopover'
import LanesMenu from '../components/Board/LanesMenu'
import StalenessPill from '../components/Board/StalenessPill'
import CheckboxDropdown from '../components/Common/CheckboxDropdown'
import ColorSwatchPicker from '../components/Common/ColorSwatchPicker'
import ConnectionStatus from '../components/Common/ConnectionStatus'
import MultiSelectDropdown from '../components/Common/MultiSelectDropdown'
import SelectDropdown from '../components/Common/SelectDropdown'
import SingleSelectDropdown from '../components/Common/SingleSelectDropdown'
import SplitButton from '../components/Common/SplitButton'
import OverflowMenu from '../components/Layout/OverflowMenu'
import UserMenu from '../components/Layout/UserMenu'
import { ThemeProvider } from '../context/ThemeContext'
import { COLUMN_COLORS } from '../constants/colors'
import type { User } from '../types'

// #3630: a resize or an outside scroll that closes a popover holding focus hands it to the popover's opener.
// Focus that was elsewhere stays there.

const resize = () => act(() => { window.dispatchEvent(new Event('resize')) })
const outsideScroll = () => act(() => { document.body.dispatchEvent(new Event('scroll')) })
const focus = (el: HTMLElement) => act(() => { el.focus() })
const other = () => screen.getByRole('textbox', { name: 'other' })

type Case = {
  name: string
  ui: () => ReactNode
  opener: () => HTMLElement
  /** Opens the popover and returns the element inside it that should hold focus. */
  open: (user: ReturnType<typeof userEvent.setup>) => Promise<HTMLElement>
  /** Gone once the popover has closed. */
  closed: () => boolean
  events?: ('resize' | 'scroll')[]
}

/** A host for the popovers that take their trigger from outside. */
function hosted(popover: (triggerRef: React.RefObject<HTMLButtonElement | null>, onDismiss: () => void) => ReactNode) {
  const ref = createRef<HTMLButtonElement>()
  const dismiss = vi.fn()
  return {
    dismiss,
    ui: () => (<><button ref={ref} type="button">Open it</button>{popover(ref, dismiss)}</>),
  }
}
const rect = new DOMRect(10, 10, 24, 24)
const trigger = () => screen.getByRole('button', { name: 'Open it' })
const byRole = (role: string) => () => screen.queryByRole(role) === null

const policy = hosted((triggerRef, onDismiss) => (
  <ColumnPolicyPopover columnName="Demo" policy={null} anchorRect={rect} onEdit={() => {}} onDismiss={onDismiss} triggerRef={triggerRef} />
))
const commitment = hosted((triggerRef, onDismiss) => (
  <CommitmentPopover columnName="Demo" inProgress={3} anchorRect={rect} onChangeSetting={() => {}} onDismiss={onDismiss} triggerRef={triggerRef} />
))

const CASES: Case[] = [
  {
    name: 'ColumnPolicyPopover', ui: policy.ui, opener: trigger,
    open: async () => screen.getByRole('dialog'),
    closed: () => policy.dismiss.mock.calls.length > 0,
  },
  {
    name: 'CommitmentPopover', ui: commitment.ui, opener: trigger,
    open: async () => screen.getByRole('button', { name: 'Close' }),
    closed: () => commitment.dismiss.mock.calls.length > 0,
  },
  {
    name: 'StalenessPill', ui: () => <StalenessPill columnName="Review" days={14} boardDays={7} isAdmin onChangeColumn={() => {}} onEditAll={() => {}} />,
    opener: () => screen.getAllByRole('button')[0],
    open: async (user) => { await user.click(screen.getByRole('button')); return screen.getByRole('dialog') },
    closed: byRole('dialog'),
  },
  {
    name: 'SelectDropdown', ui: () => <SelectDropdown value="a" onChange={() => {}} options={[{ value: 'a', label: 'Alpha' }]} ariaLabel="Sort" />,
    opener: () => screen.getByRole('combobox', { name: /Sort/ }),
    open: async (user) => { await user.click(screen.getByRole('combobox', { name: /Sort/ }))
      // The combobox keeps focus in the anchored menu; the list stands for focus anywhere inside it (the phone sheet's Close).
      const list = screen.getByRole('listbox')
      list.tabIndex = -1
      return list
    },
    closed: byRole('listbox'),
  },
  {
    name: 'MultiSelectDropdown', ui: () => <MultiSelectDropdown label="Tags" options={['Alpha']} selected={[]} onCommit={() => {}} escapePriority={39} />,
    opener: () => screen.getByRole('button', { name: /Tags$/ }),
    open: async (user) => { await user.click(screen.getByRole('button', { name: /Tags$/ }))
      const list = screen.getByRole('listbox')
      list.tabIndex = -1
      return list
    },
    closed: byRole('listbox'),
  },
  {
    name: 'SingleSelectDropdown', ui: () => <SingleSelectDropdown label="Overlay" portalMenu options={[{ value: 'a', label: 'Alpha' }]} selected={null} onChange={() => {}} />,
    opener: () => screen.getByRole('button', { name: 'Overlay' }),
    open: async (user) => { await user.click(screen.getByRole('button', { name: 'Overlay' })); return screen.getByRole('menuitem', { name: 'Alpha' }) },
    closed: byRole('menu'), events: ['scroll'],
  },
  {
    name: 'OverflowMenu', ui: () => <OverflowMenu items={[{ key: 'a', label: 'Alpha', onClick: () => {} }] as never} />,
    opener: () => screen.getAllByRole('button')[0],
    open: async (user) => { await user.click(screen.getByRole('button')); return screen.getAllByRole('menuitem')[0] },
    closed: byRole('menu'), events: ['scroll'],
  },
  {
    name: 'CheckboxDropdown (AnchoredMenuPanel)', ui: () => <CheckboxDropdown label="Label" options={[{ value: 'a', label: 'Alpha' }] as never} selected={[]} onChange={() => {}} />,
    opener: () => screen.getByRole('button', { name: /label/i }),
    open: async (user) => { await user.click(screen.getByRole('button', { name: /label/i })); return screen.getByRole('checkbox', { name: /alpha/i }) },
    closed: byRole('group'),
  },
  {
    name: 'ColorSwatchPicker', ui: () => <ColorSwatchPicker colors={COLUMN_COLORS} value={null} onChange={() => {}} allowCustom />,
    opener: () => screen.getByRole('button', { name: 'Choose custom color' }),
    open: async (user) => { await user.click(screen.getByRole('button', { name: 'Choose custom color' })); return screen.getByRole('button', { name: 'Cancel' }) },
    closed: byRole('dialog'),
  },
  {
    name: 'SplitButton', ui: () => <SplitButton primaryLabel="Collapse" onPrimary={() => {}} renderMenu={() => <button type="button" role="menuitem">Item</button>} />,
    opener: () => screen.getByRole('button', { name: 'Collapse menu' }),
    open: async (user) => { await user.click(screen.getByRole('button', { name: 'Collapse menu' })); return screen.getByRole('menuitem') },
    closed: byRole('menu'), events: ['scroll'],
  },
  {
    name: 'ConnectionStatus', ui: () => <ConnectionStatus status="connected" lastEventAt={Date.now()} onRefresh={() => {}} />,
    opener: () => screen.getByRole('button', { name: /Real-time updates active/i }),
    open: async (user) => { await user.click(screen.getByRole('button', { name: /Real-time updates active/i })); return screen.getByRole('button', { name: 'Refresh board' }) },
    closed: byRole('dialog'), events: ['scroll'],
  },
  {
    name: 'LanesMenu', ui: () => <LanesMenu label="Lanes" laneCount={3} cardCount={2} inProgress={1} isAdmin allCollapsed={false} allExpanded onCollapseAll={() => {}} onExpandAll={() => {}} />,
    opener: () => screen.getByTestId('lanes-menu-trigger'),
    open: async (user) => { await user.click(screen.getByTestId('lanes-menu-trigger')); return screen.getByRole('button', { name: 'Collapse all' }) },
    closed: byRole('dialog'), events: ['scroll'],
  },
]

describe.each(CASES)('$name closed by the viewport (#3630)', ({ ui, opener, open, closed, events = ['resize', 'scroll'] }) => {
  const mount = () => render(<><input aria-label="other" />{ui()}</>)
  const fire = { resize, scroll: outsideScroll }

  it.each(events)('hands focus from inside it to the opener on a %s', async (event) => {
    mount()
    const inside = await open(userEvent.setup())
    focus(inside)
    expect(inside).toHaveFocus()
    fire[event]()
    expect(closed()).toBe(true)
    expect(opener()).toHaveFocus()
  })

  it.each(events)('leaves focus that was elsewhere alone on a %s', async (event) => {
    mount()
    await open(userEvent.setup())
    focus(other())
    fire[event]()
    expect(other()).toHaveFocus()
  })
})

describe('UserMenu names what a layout swap needs (#3630)', () => {
  it('marks its trigger and points it at the open menu', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => {}, removeEventListener: () => {} }))
    render(<MemoryRouter><ThemeProvider><UserMenu user={{ username: 'u' } as User} open onOpenChange={() => {}} onLogout={() => {}} /></ThemeProvider></MemoryRouter>)
    const button = screen.getByRole('button', { name: /Account menu for/ })
    expect(button).toHaveAttribute('data-focus-key', 'account-menu')
    expect(button).toHaveAttribute('aria-controls', screen.getByRole('menu').id)
    vi.unstubAllGlobals()
  })
})
