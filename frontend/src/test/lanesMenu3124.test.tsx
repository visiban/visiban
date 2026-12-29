import SingleSelectDropdown from '../components/Common/SingleSelectDropdown'
import { act } from '@testing-library/react'
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import React from 'react'
import LanesMenu from '../components/Board/LanesMenu'
import LaneJumpPicker from '../components/Board/LaneJumpPicker'
import type { LaneJumpEntry } from '../utils/laneJump'

const entries: LaneJumpEntry[] = [
  { id: 1, name: 'North America', overdue: 0, stale: 0, noMatch: false, collapsed: false, color: '#eab308', cardCount: 9 },
  { id: 2, name: 'APAC', overdue: 0, stale: 0, noMatch: false, collapsed: false, color: '#f97316', cardCount: 1 },
]

function setup(over: Partial<React.ComponentProps<typeof LanesMenu>> = {}) {
  const props: React.ComponentProps<typeof LanesMenu> = {
    label: 'Lanes',
    laneCount: 3,
    cardCount: 29,
    inProgress: 12,
    isAdmin: true,
    allCollapsed: false,
    allExpanded: true,
    onCollapseAll: vi.fn(),
    onExpandAll: vi.fn(),
    onFilterByLane: vi.fn(),
    onHideUnmatchedChange: vi.fn(),
    renderJump: (active) => <LaneJumpPicker inline active={active} entries={entries} hiddenCount={0} currentLaneId={() => 1} onJump={over.onCollapseAll ?? vi.fn()} />,
    laneOrder: <button type="button">Board order</button>,
    ...over,
  }
  render(<LanesMenu {...props} />)
  return props
}
const trigger = () => screen.getByRole('button', { name: /^Lanes/ })
const panel = () => within(screen.getByRole('dialog', { name: 'Lanes' }))

describe('LanesMenu (#3124)', () => {
  it('the phone sheet says what a lane is too (#3260)', async () => {
    const user = userEvent.setup()
    setup({ phone: true })
    await user.click(trigger())
    expect(panel().getByText(/^A swimlane, or lane, is a row that groups cards/)).toBeInTheDocument()
  })

  it('opens a Lanes dialog with the header line, the canvas sections and captions, focusing Find a lane', async () => {
    const user = userEvent.setup()
    setup()
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
    await user.click(trigger())
    expect(trigger()).toHaveAttribute('aria-expanded', 'true')
    expect(panel().getByTestId('lanes-menu-summary')).toHaveTextContent('3 lanes · 29 cards · 12 in progress')
    expect(panel().getByText('A swimlane, or lane, is a row that groups cards, for example by customer or project.')).toBeInTheDocument()
    expect(panel().queryByRole('link')).toBeNull() // the panel's focus trap does not count links (#3260)
    expect(panel().getByRole('combobox', { name: 'Find a lane' })).toHaveFocus()
    expect(panel().getByRole('option', { name: /North America.*9 cards/ })).toBeInTheDocument()
    expect(panel().getByRole('option', { name: /APAC.*1 card/ })).toBeInTheDocument()
    expect(panel().getByText('Everyone on this board sees this order. Choose a field to sort lanes for yourself.')).toBeInTheDocument()
    expect(panel().getByText('Admins can save a sort as the board order.')).toBeInTheDocument()
    expect(panel().getByRole('button', { name: 'Expand all' })).toBeDisabled()
    expect(panel().getByRole('button', { name: 'Expand all' })).toHaveAccessibleDescription('All lanes are open. C collapses the lane under the pointer.')
    expect(panel().getByText('Hide lanes with no matching cards')).toBeInTheDocument()
  })

  it('leaves the in-progress part out with no commitment column, and the admin line out for viewers', async () => {
    const user = userEvent.setup()
    setup({ inProgress: null, isAdmin: false, laneCount: 1, cardCount: 1 })
    await user.click(trigger())
    expect(panel().getByTestId('lanes-menu-summary')).toHaveTextContent(/^1 lane · 1 card$/)
    expect(panel().queryByText('Admins can save a sort as the board order.')).toBeNull()
  })

  it('collapses all, announces it with the count, and hands focus to Expand all', async () => {
    const user = userEvent.setup()
    function Harness() {
      const [collapsed, setCollapsed] = React.useState(false)
      return <LanesMenu label="Lanes" laneCount={3} cardCount={2} inProgress={0} isAdmin allCollapsed={collapsed} allExpanded={!collapsed} onCollapseAll={() => setCollapsed(true)} onExpandAll={() => setCollapsed(false)} />
    }
    render(<Harness />)
    await user.click(trigger())
    await user.click(panel().getByRole('button', { name: 'Collapse all' }))
    await waitFor(() => expect(screen.getByTestId('lanes-menu-status')).toHaveTextContent('Collapsed all 3 lanes'))
    await waitFor(() => expect(panel().getByRole('button', { name: 'Expand all' })).toHaveFocus())
    expect(panel().getByRole('button', { name: 'Collapse all' })).toHaveAccessibleDescription(/^All lanes are collapsed\./)
    await user.click(panel().getByRole('button', { name: 'Expand all' }))
    await waitFor(() => expect(screen.getByTestId('lanes-menu-status')).toHaveTextContent('Expanded all 3 lanes'))
  })

  it('Filter by lane closes the menu and opens the lane filters; the checkbox toggles Hide lanes with no matching cards', async () => {
    const user = userEvent.setup()
    const props = setup()
    await user.click(trigger())
    await user.click(panel().getByTestId('lanes-menu-hide-unmatched'))
    expect(props.onHideUnmatchedChange).toHaveBeenCalledWith(true)
    await user.click(panel().getByRole('button', { name: /Filter by lane/ }))
    expect(props.onFilterByLane).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
  })

  it('jumps to a lane with Enter from Find a lane, and Escape closes the menu back to its trigger', async () => {
    const user = userEvent.setup()
    const onJump = vi.fn()
    setup({ renderJump: (active) => <LaneJumpPicker inline active={active} entries={entries} hiddenCount={0} currentLaneId={() => null} onJump={onJump} /> })
    await user.click(trigger())
    await user.keyboard('APAC{Enter}')
    expect(onJump).toHaveBeenCalledWith(2)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('closes on an outside press, and Tab off the last control closes it', async () => {
    const user = userEvent.setup()
    setup({ onHideUnmatchedChange: undefined })
    await user.click(trigger())
    await user.click(document.body)
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
    await user.click(trigger())
    panel().getByRole('button', { name: 'Collapse all' }).focus()
    await user.tab()
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
  })

  it('caps the widest trigger, a long personal sort label, at 18rem and truncates it, keeping the full name (#3124)', () => {
    const label = 'Lanes (only you): Sorted by Customer escalation priority tier A to Z +2'
    setup({ label, sortActive: true })
    const trigger = screen.getByTestId('lanes-menu-trigger')
    expect(trigger).toHaveClass('max-w-[18rem]')
    expect(trigger).toHaveAccessibleName(label)
    expect(within(trigger).getByText(label)).toHaveClass('truncate', 'min-w-0')
  })

  it('names the dialog by its visible title, not an aria-label (#3124 ux-review)', async () => {
    const u = userEvent.setup()
    setup()
    await u.click(screen.getByTestId('lanes-menu-trigger'))
    const dialog = screen.getByRole('dialog', { name: 'Lanes' })
    expect(dialog).not.toHaveAttribute('aria-label')
    expect(document.getElementById(dialog.getAttribute('aria-labelledby')!)).toHaveTextContent('Lanes')
  })

  it('shows the active sort label on the trigger', () => {
    setup({ label: 'Lanes (only you): Deal value', sortActive: true })
    expect(screen.getByRole('button', { name: 'Lanes (only you): Deal value' })).toBeInTheDocument()
  })

  it('is a bottom sheet on phones: Close button, no shortcut hints', async () => {
    const user = userEvent.setup()
    setup({ phone: true })
    await user.click(trigger())
    expect(panel().getByRole('button', { name: 'Close' })).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Lanes' })).toHaveAttribute('aria-modal', 'true')
    expect(screen.getByRole('dialog', { name: 'Lanes' }).querySelector('kbd')).toBeNull()
    await user.click(panel().getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
  })

  // #3124 e2e regression: the closed panel stays mounted under `hidden`. As a dialog (or, on phones, aria-modal) it
  // froze the #2927 tabs-row collapse and would have blocked every single-key shortcut (utils/keyboard.ts).
  it.each([false, true])('closed, the kept-mounted panel is no dialog and never aria-modal (phone: %s)', async (phone) => {
    const user = userEvent.setup()
    setup({ phone })
    const el = screen.getByTestId('lanes-menu-panel')
    expect(el).toHaveAttribute('hidden')
    expect(el).not.toHaveAttribute('role')
    expect(document.querySelector('[role="dialog"], [aria-modal="true"]')).toBeNull()
    await user.click(trigger())
    expect(el).toHaveAttribute('role', 'dialog')
    await user.keyboard('{Escape}')
    expect(el).not.toHaveAttribute('role')
    expect(el).not.toHaveAttribute('aria-modal')
  })

  it('closes under the modal that "Save as board order…" opens, so the menu never sits over it', async () => {
    const user = userEvent.setup()
    setup({ laneOrder: <button type="button" data-save-board-order-open>Save as board order…</button> })
    await user.click(trigger())
    await user.click(panel().getByRole('button', { name: 'Save as board order…' }))
    expect(screen.getByTestId('lanes-menu-panel')).toHaveAttribute('hidden')
  })
})

describe('LanesMenu closed by a resize (#3593)', () => {
  const resize = () => act(() => { window.dispatchEvent(new Event('resize')) })
  const picker = <SingleSelectDropdown label="Then by" portalMenu options={[{ value: 'a', label: 'Alpha' }]} selected={null} onChange={() => {}} />

  it('moves focus from inside the panel, where the order popover sits, to the trigger', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(trigger())
    panel().getByRole('button', { name: 'Board order' }).focus()
    resize()
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('counts a menu that the panel portaled elsewhere as inside it', async () => {
    const user = userEvent.setup()
    setup({ laneOrder: picker })
    await user.click(trigger())
    await user.click(panel().getByRole('button', { name: 'Then by' }))
    screen.getByRole('menuitem', { name: 'Alpha' }).focus()
    expect(screen.getByRole('dialog', { name: 'Lanes' })).not.toContainElement(document.activeElement as HTMLElement)
    resize()
    expect(trigger()).toHaveFocus()
  })

  it('hands focus to the trigger when a phone sheet is widened to the desktop layout', async () => {
    const user = userEvent.setup()
    const props = { label: 'Lanes', laneCount: 3, cardCount: 29, inProgress: 12, isAdmin: true, allCollapsed: false, allExpanded: true, onCollapseAll: vi.fn(), onExpandAll: vi.fn() }
    const view = render(<LanesMenu {...props} phone />)
    await user.click(trigger())
    panel().getByRole('button', { name: 'Collapse all' }).focus()
    view.rerender(<LanesMenu {...props} phone={false} />)
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
    expect(trigger()).toHaveFocus()
  })

  it('leaves focus that was elsewhere alone', async () => {
    const user = userEvent.setup()
    setup()
    const other = document.body.appendChild(document.createElement('input'))
    await user.click(trigger())
    other.focus()
    resize()
    expect(screen.queryByRole('dialog', { name: 'Lanes' })).toBeNull()
    expect(other).toHaveFocus()
    other.remove()
  })
})
