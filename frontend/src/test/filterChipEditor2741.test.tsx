import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import FilterBar, { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'
import FilterChipEditor, { type ChipEditorRequest } from '../components/Board/FilterChipEditor'
import type { BoardFull, User } from '../types'

const mk = (id: number, name: string): User => ({
  id, username: name, email: `${name}@example.com`, first_name: name, last_name: '', avatar_url: '', display_name: name,
  is_site_admin: false, must_change_password: false, must_change_username: false,
})
const board = {
  id: 7, uid: 'b7', name: 'B', columns: [], swimlanes: [],
  cards: [{ id: 1, title: 'C1', description: '', priority: 'high', assignee: null, labels: [], custom_field_values: [], blocked_by: [] }],
  labels: [{ id: 100, uid: 'l0', name: 'Bug', color: '#EF4444' }],
  members: [{ id: 1, user: mk(1, 'Jane'), role: 'admin', is_moderator: false, joined_at: '' }],
  current_user_role: 'admin', custom_field_definitions: [], swimlane_custom_field_definitions: [],
} as unknown as BoardFull

/** The real bar and popover, wired the way BoardView wires them. */
function Harness({ initial, onClosed }: { initial: FilterState; onClosed?: () => void }) {
  const [filters, setFilters] = useState(initial)
  const [editor, setEditor] = useState<ChipEditorRequest | null>(null)
  return (
    <>
      <button type="button" data-filters-trigger>Filters</button>
      <FilterBar
        board={board}
        filters={filters}
        onChange={setFilters}
        editingChipKey={editor?.chipKey ?? null}
        onEditChip={(rowId, chip, chipKey) => setEditor((open) => (open?.chipKey === chipKey ? null : { rowId, chipKey, field: chip.dataset.chipField!, chip, anchor: { top: 0, bottom: 20, left: 0, right: 80 } }))}
      />
      {editor && <FilterChipEditor board={board} request={editor} filters={filters} onChange={setFilters} onClose={() => { setEditor(null); onClosed?.() }} />}
    </>
  )
}
const chip = (name: RegExp) => screen.getByRole('button', { name })
afterEach(() => { vi.restoreAllMocks() })

describe('chip-anchored filter editor (#2741)', () => {
  const two: FilterState = { ...EMPTY_FILTER, priorities: ['high'], labelIds: [100] }

  it('opens the field editor in a dialog on the chip, without the Filters panel', async () => {
    const user = userEvent.setup()
    render(<Harness initial={two} />)
    const priority = chip(/^Priority: High\. Enter to edit/)
    expect(priority).toHaveAttribute('aria-expanded', 'false')
    priority.focus()
    await user.keyboard('{Enter}')
    const dialog = screen.getByRole('dialog', { name: 'Edit Priority filter' })
    expect(priority).toHaveAttribute('aria-expanded', 'true')
    expect(screen.queryByRole('dialog', { name: 'Filters' })).toBeNull()
    expect(within(dialog).getByRole('checkbox', { name: 'High' })).toBeChecked()
    expect(dialog.querySelector('[data-shortcut-scope="popover"]')).not.toBeNull()
  })

  it('Escape closes it and returns focus to the chip', async () => {
    const user = userEvent.setup()
    render(<Harness initial={two} />)
    const label = chip(/^Label: Bug\. Enter to edit/)
    await user.click(label)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(label)
  })

  it('applies a change at once; when the chip goes away, Escape lands on the next chip', async () => {
    const user = userEvent.setup()
    render(<Harness initial={two} />)
    await user.click(chip(/^Priority: High\./))
    await user.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'High' }))
    expect(screen.queryByRole('button', { name: /^Priority: High\./ })).toBeNull()
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(chip(/^Label: Bug\./))
  })

  it('lands on the Filters button when no chip is left', async () => {
    const user = userEvent.setup()
    render(<Harness initial={{ ...EMPTY_FILTER, blockedOnly: true }} />)
    await user.click(chip(/Blocked.*Enter to edit/))
    await user.click(within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Blocked only' }))
    await user.keyboard('{Escape}')
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Filters' }))
  })

  it('closes on a second click of its chip and on a press outside', async () => {
    const user = userEvent.setup()
    const onClosed = vi.fn()
    render(<Harness initial={two} onClosed={onClosed} />)
    await user.click(chip(/^Label: Bug\./))
    await user.click(chip(/^Label: Bug\./))
    expect(screen.queryByRole('dialog')).toBeNull()
    await user.click(chip(/^Label: Bug\./))
    fireEvent.mouseDown(document.body)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(onClosed).toHaveBeenCalled()
  })

  it('closes on a window resize, returning focus that was inside it to the chip', async () => {
    const user = userEvent.setup()
    render(<Harness initial={two} />)
    const label = chip(/^Label: Bug\./)
    await user.click(label)
    const box = within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Bug' })
    box.focus()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(label)
  })

  it('stays open on a scroll that cannot move its chip', async () => {
    const user = userEvent.setup()
    render(<Harness initial={two} />)
    await user.click(chip(/^Label: Bug\./))
    // A scroller beside the chip, like the board clamping its scroll position after filtering.
    const scroller = document.body.appendChild(document.createElement('div'))
    fireEvent.scroll(scroller)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    scroller.remove()
  })

  it('closes on a scroll of an element holding its chip, returning focus to the chip', async () => {
    const user = userEvent.setup()
    render(<Harness initial={two} />)
    const label = chip(/^Label: Bug\./)
    await user.click(label)
    within(screen.getByRole('dialog')).getByRole('checkbox', { name: 'Bug' }).focus()
    fireEvent.scroll(label.parentElement!)
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(label)
  })

  it('opens a radio group on its checked value and treats it as one Tab stop', async () => {
    const user = userEvent.setup()
    render(<Harness initial={{ ...EMPTY_FILTER, dueDate: 'today' }} />)
    const due = chip(/Enter to edit/)
    await user.click(due)
    const dialog = screen.getByRole('dialog')
    const checked = within(dialog).getAllByRole<HTMLInputElement>('radio').find((r) => r.checked)!
    expect(document.activeElement).toBe(checked)
    // Shift+Tab from the checked (middle) radio leaves the group, so the popover closes to the chip.
    fireEvent.keyDown(checked, { key: 'Tab', shiftKey: true })
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(document.activeElement).toBe(due)
  })

  it('keeps the editor open for a press in a dropdown menu it portaled', async () => {
    const user = userEvent.setup()
    render(<Harness initial={two} />)
    await user.click(chip(/^Label: Bug\./))
    const menu = document.body.appendChild(document.createElement('div'))
    menu.setAttribute('role', 'menu')
    fireEvent.mouseDown(menu)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    menu.remove()
  })
})

