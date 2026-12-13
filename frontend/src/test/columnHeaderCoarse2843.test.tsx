import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ColumnHeader from '../components/Board/ColumnHeader'
import type { Column, ColumnPolicy } from '../types'

// Touch column header layout (#2843): at a coarse pointer the Policy button and the collapse chevron
// become items of a 44px kebab in the header's left padding slot.

vi.mock('../api/boards', () => ({ updateColumn: vi.fn() }))

const POLICY: ColumnPolicy = { v: 1, entry: ['Has an owner', 'Tests pass', 'Spec linked'], done: ['Reviewed', 'Docs updated'], mode: 'confirm' }
const SUMMARY = '3 entry criteria, 2 done criteria'

function makeColumn(overrides: Partial<Column> = {}): Column {
  return {
    id: 10, uid: 'coluid000001', name: 'Review', position: 1, color: '#3B82F6',
    wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false,
    policy: null,
    ...overrides,
  }
}

function stubCoarse(coarse: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: coarse && query === '(pointer: coarse)',
    media: query,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

function baseProps(over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}): React.ComponentProps<typeof ColumnHeader> {
  return {
    column: makeColumn({ policy: POLICY }), cards: [], boardId: 1, isAdmin: true,
    onColumnUpdated: vi.fn(), onRequestDelete: vi.fn(),
    collapsed: false, onToggleCollapse: vi.fn(),
    ...over,
  }
}

function renderHeader(over: Partial<React.ComponentProps<typeof ColumnHeader>> = {}) {
  const props = baseProps(over)
  const utils = render(<ColumnHeader {...props} />)
  return { props, ...utils }
}

const KEBAB = 'Actions for column "Review"'
async function openKebab(user: ReturnType<typeof userEvent.setup>) {
  const trigger = screen.getByRole('button', { name: KEBAB })
  await user.click(trigger)
  return trigger
}
function itemLabels() {
  return within(screen.getByRole('menu')).getAllByRole('menuitem').map((i) => i.textContent?.trim())
}

beforeEach(() => { vi.clearAllMocks() })
afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
})

describe('ColumnHeader touch layout (#2843)', () => {
  it('keeps the fine-pointer tree: Policy button, chevron, the five admin kebab items (#3115)', async () => {
    const user = userEvent.setup()
    renderHeader({ onAddColumnAt: vi.fn(), columnIndex: 1 })
    expect(screen.getByRole('button', { name: `Column policy for Review: ${SUMMARY}` })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Collapse column Review' })).toBeInTheDocument()
    expect(screen.queryByTestId('column-kebab-coarse')).toBeNull()
    await openKebab(user)
    expect(itemLabels()).toEqual(['Rename', 'Column settings…', 'Insert column left', 'Insert column right', 'Delete column…'])
  })

  it('coarse admin with a policy: kebab holds Column policy and Collapse, no Policy or chevron button', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    renderHeader({ onAddColumnAt: vi.fn(), columnIndex: 1 })
    expect(screen.queryByRole('button', { name: /^Column policy for/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Collapse column/ })).toBeNull()
    const wrapper = screen.getByTestId('column-kebab-coarse')
    expect(wrapper).toHaveAttribute('data-has-policy', 'true')
    const trigger = screen.getByRole('button', { name: KEBAB })
    const desc = document.getElementById(trigger.getAttribute('aria-describedby')!)
    expect(desc).toHaveTextContent(`Column policy: ${SUMMARY}`)
    await user.click(trigger)
    expect(itemLabels()).toEqual(['Column policy', 'Collapse column', 'Rename', 'Column settings…', 'Insert column left', 'Insert column right', 'Delete column…'])
  })

  it('coarse admin without a policy: Collapse and the five admin items, no Add policy item or description (#3115)', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    renderHeader({ column: makeColumn(), onAddColumnAt: vi.fn(), columnIndex: 1 })
    const trigger = screen.getByRole('button', { name: KEBAB })
    expect(trigger).not.toHaveAttribute('aria-describedby')
    expect(screen.getByTestId('column-kebab-coarse')).not.toHaveAttribute('data-has-policy')
    await user.click(trigger)
    expect(itemLabels()).toEqual(['Collapse column', 'Rename', 'Column settings…', 'Insert column left', 'Insert column right', 'Delete column…'])
  })

  it('coarse non-admin with a policy: Column policy, Collapse and Column details only', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    renderHeader({ isAdmin: false })
    await openKebab(user)
    expect(itemLabels()).toEqual(['Column policy', 'Collapse column', 'Column details'])
  })

  it('coarse non-admin without a policy: Collapse and Column details only', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    renderHeader({ isAdmin: false, column: makeColumn() })
    await openKebab(user)
    expect(itemLabels()).toEqual(['Collapse column', 'Column details'])
  })

  it('Column policy opens the dialog; Escape closes it with focus on the kebab', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    renderHeader({ isAdmin: false })
    const trigger = await openKebab(user)
    await user.click(screen.getByRole('menuitem', { name: 'Column policy' }))
    expect(screen.getByRole('dialog', { name: 'Column policy for Review' })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: 'Column policy for Review' })).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('Edit policy from the popover opens the Policy tab and focus returns to the kebab on close', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    renderHeader()
    const trigger = await openKebab(user)
    await user.click(screen.getByRole('menuitem', { name: 'Column policy' }))
    await user.click(screen.getByRole('button', { name: /edit policy/i }))
    const modal = await screen.findByRole('dialog', { name: /column settings/i })
    expect(modal).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(trigger).toHaveFocus()
  })

  it('collapsing from the touch kebab moves focus to the collapsed strip\'s Expand button (#2957)', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    const { props, rerender } = renderHeader({ isAdmin: false, column: makeColumn() })
    await openKebab(user)
    await user.click(screen.getByRole('menuitem', { name: 'Collapse column' }))
    rerender(<ColumnHeader {...props} collapsed />)
    expect(screen.getByRole('button', { name: /^Expand Review/ })).toHaveFocus()
  })

  it('collapsing from the fine-pointer chevron moves focus to the Expand button (#2957)', async () => {
    stubCoarse(false)
    const user = userEvent.setup()
    const { props, rerender } = renderHeader({ isAdmin: false, column: makeColumn() })
    await user.click(screen.getByRole('button', { name: 'Collapse column Review' }))
    rerender(<ColumnHeader {...props} collapsed />)
    expect(screen.getByRole('button', { name: /^Expand Review/ })).toHaveFocus()
  })

  it('expanding from the collapsed strip returns focus to the collapse chevron (#2986)', async () => {
    stubCoarse(false)
    const user = userEvent.setup()
    const { props, rerender } = renderHeader({ isAdmin: false, column: makeColumn(), collapsed: true })
    await user.click(screen.getByRole('button', { name: /^Expand Review/ }))
    expect(props.onToggleCollapse).toHaveBeenCalled()
    rerender(<ColumnHeader {...props} collapsed={false} />)
    expect(screen.getByRole('button', { name: 'Collapse column Review' })).toHaveFocus()
  })

  it('expanding on touch returns focus to the column name (#2986)', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    const { props, rerender } = renderHeader({ isAdmin: true, column: makeColumn(), collapsed: true })
    await user.click(screen.getByRole('button', { name: /^Expand Review/ }))
    rerender(<ColumnHeader {...props} collapsed={false} />)
    expect(screen.getByTestId('column-name')).toHaveFocus()
  })

  it('a column expanded some other way does not steal focus (#2986)', () => {
    stubCoarse(false)
    const { props, rerender } = renderHeader({ isAdmin: false, column: makeColumn(), collapsed: true })
    rerender(<ColumnHeader {...props} collapsed={false} />)
    expect(screen.getByRole('button', { name: 'Collapse column Review' })).not.toHaveFocus()
  })

  it('the refocus flag expires after 1s: a later collapse from elsewhere does not steal focus (#2957)', async () => {
    stubCoarse(false)
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime })
      const { props, rerender } = renderHeader({ isAdmin: false, column: makeColumn() })
      await user.click(screen.getByRole('button', { name: 'Collapse column Review' }))
      // The parent did not collapse (e.g. a vetoed toggle); a second later something else collapses it.
      await act(async () => { vi.advanceTimersByTime(1000) })
      rerender(<ColumnHeader {...props} collapsed />)
      expect(screen.getByRole('button', { name: /^Expand Review/ })).not.toHaveFocus()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a column collapsed some other way (not from this header) does not steal focus (#2957)', () => {
    stubCoarse(false)
    const { props, rerender } = renderHeader({ isAdmin: false, column: makeColumn() })
    rerender(<ColumnHeader {...props} collapsed />)
    expect(screen.getByRole('button', { name: /^Expand Review/ })).not.toHaveFocus()
  })

  it('Collapse calls onToggleCollapse once and a fresh inline callback does not refocus the open menu', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    const { props, rerender } = renderHeader({ isAdmin: false, column: makeColumn() })
    await openKebab(user)
    await user.click(screen.getByRole('menuitem', { name: 'Collapse column' }))
    expect(props.onToggleCollapse).toHaveBeenCalledTimes(1)

    await openKebab(user)
    const item = screen.getByRole('menuitem', { name: 'Collapse column' })
    item.focus()
    const fresh = vi.fn()
    rerender(<ColumnHeader {...props} onToggleCollapse={fresh} />)
    expect(item).toHaveFocus()
    await user.click(item)
    // The menu memo omits onToggleCollapse; the ref must route the call to the latest callback.
    expect(fresh).toHaveBeenCalledTimes(1)
    expect(props.onToggleCollapse).toHaveBeenCalledTimes(1)
  })

  it('a policy cleared while the popover is open closes it and the menu drops Column policy (#3115: no Add policy item)', async () => {
    stubCoarse(true)
    const user = userEvent.setup()
    const { props, rerender } = renderHeader()
    await openKebab(user)
    await user.click(screen.getByRole('menuitem', { name: 'Column policy' }))
    expect(screen.getByRole('dialog', { name: 'Column policy for Review' })).toBeInTheDocument()
    rerender(<ColumnHeader {...props} column={makeColumn()} />)
    expect(screen.queryByRole('dialog', { name: 'Column policy for Review' })).toBeNull()
    await user.keyboard('{Escape}')
    await openKebab(user)
    expect(itemLabels()).not.toContain('Column policy')
    expect(itemLabels()).not.toContain('Add policy…')
    expect(itemLabels()).toContain('Column settings…')
  })

  it('pins the coarse sizing classes', () => {
    stubCoarse(true)
    renderHeader({ onAddCard: vi.fn() })
    const plus = screen.getByTestId('column-add-card')
    expect(plus.className).toContain('[@media(pointer:coarse)]:w-11')
    expect(plus.className).toContain('[@media(pointer:coarse)]:h-11')
    expect(screen.getByTestId('column-name').className).toContain('[@media(pointer:coarse)]:min-w-8')
    expect(screen.getByTestId('column-header-line').className).toContain('[@media(pointer:coarse)]:-mr-2.5')
    expect(screen.getByTestId('column-header-line').parentElement!.className).not.toContain('pr-0')
  })

  it('does not pull the line into the right padding when no "+" renders', () => {
    stubCoarse(true)
    renderHeader({})
    expect(screen.getByTestId('column-header-line').className).not.toContain('-mr-2.5')
  })
})
