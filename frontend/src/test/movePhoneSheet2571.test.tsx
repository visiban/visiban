import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ReactNode } from 'react'
import { ToastProvider } from '../contexts/ToastContext'
import MoveBlockedToast from '../components/Board/MoveBlockedToast'
import { ADMIN_OVERRIDE, NO_OVERRIDE, type OverrideEligibility } from '../utils/forceOverride'
import type { MoveBlockedError } from '../hooks/useBoard'
import type { EntryUnmetItem } from '../types'

// #2571 Phone: a refused move into a column with entry requirements is never a toast on a phone. It opens a
// summary bottom sheet ("Can't move to {column}", Needs, Also, Fill in and move / Move anyway / Cancel).

const item = (over: Partial<EntryUnmetItem>): EntryUnmetItem => ({
  requirement_uid: 'r1', operator: 'filled', operand: null, field_uid: 'f1', field_name: 'Economic buyer',
  field_set_uid: null, field_set_name: null, ...over,
})
const entryError = (mode: 'block' | 'hard' = 'block', also: string[] = []): MoveBlockedError => ({
  code: 'entry_requirements_unmet', detail: 'x', column_name: 'Proposal', mode,
  unmet: [item({}), item({ requirement_uid: 'r2', operator: 'min_count', operand: '1', field_uid: 'f2', field_name: 'Decision criteria' })],
  also,
})
const wipError: MoveBlockedError = { code: 'wip_limit_exceeded', detail: 'Proposal is at its WIP limit.', column_name: 'Proposal', limit: 4, count: 4 } as unknown as MoveBlockedError

let phone = true
beforeEach(() => {
  phone = true
  Object.defineProperty(window, 'matchMedia', {
    configurable: true, writable: true,
    value: vi.fn(() => ({ matches: phone, addEventListener: vi.fn(), removeEventListener: vi.fn() })),
  })
})
afterEach(() => {
  Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
})

const wrap = (ui: ReactNode) => <ToastProvider>{ui}</ToastProvider>

function setup(over: { error?: MoveBlockedError; eligibility?: OverrideEligibility; held?: boolean; fill?: boolean } = {}) {
  const props = {
    onForce: vi.fn().mockResolvedValue({ ok: true }),
    onDismiss: vi.fn(),
    onFillIn: over.fill === false ? undefined : vi.fn(),
  }
  const view = (error: MoveBlockedError, held = over.held ?? false) => wrap(
    <MoveBlockedToast
      error={error} eligibility={over.eligibility ?? ADMIN_OVERRIDE} cardId={7}
      onForce={props.onForce} onDismiss={props.onDismiss} onFillIn={props.onFillIn} held={held}
    />,
  )
  const utils = render(view(over.error ?? entryError()))
  return { ...props, rerender: (error: MoveBlockedError, held?: boolean) => utils.rerender(view(error, held)) }
}

describe('phone move summary sheet (#2571)', () => {
  it('opens a bottom sheet with the summary and no toast', () => {
    setup({ error: entryError('block', ['Proposal is at its WIP limit (4/4).']) })
    const sheet = screen.getByRole('dialog')
    expect(sheet).toHaveAttribute('data-placement', 'bottom')
    // The glyph is aria-hidden: the name is the title alone.
    expect(within(sheet).getByRole('heading', { name: "Can't move to Proposal" })).toHaveTextContent("Can't move to Proposal")
    expect(within(sheet).getByRole('heading', { name: "Can't move to Proposal" }).querySelector('[data-status-icon="warning"]')).not.toBeNull()
    expect(within(sheet).getByText(/^Needs: /)).toBeInTheDocument()
    expect(within(sheet).getByText('Also: Proposal is at its WIP limit (4/4).')).toBeInTheDocument()
    expect(screen.queryByTestId('move-blocked-toast')).not.toBeInTheDocument()
    const names = within(sheet).getAllByRole('button').map((b) => b.textContent)
    // Primary first, then the override, then Cancel, in DOM order (the tab order matches the paint order).
    expect(names.slice(-3)).toEqual(['Fill in and move', 'Move anyway (admin override)', 'Cancel'])
  })

  it('Fill in and move closes the sheet and hands off to the fill dialog', async () => {
    const { onFillIn, onDismiss } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Fill in and move' }))
    expect(onFillIn).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled() // the refused move stays pending for the retry
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
  })

  it('a refusal arriving while the fill dialog is open (its retry) does not reopen the sheet', async () => {
    const { rerender } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Fill in and move' }))
    const retried = entryError()
    rerender(retried, true)
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
    rerender(retried, false) // the dialog closed (Cancel): the sheet stays down
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
    rerender(entryError()) // a new refusal later opens it again
    expect(screen.getByTestId('move-blocked-sheet')).toBeInTheDocument()
  })

  it('Move anyway asks for the reason, and Cancel there goes back to the sheet', async () => {
    const { onForce } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Move anyway (admin override)' }))
    expect(screen.getByRole('dialog', { name: 'Move to Proposal anyway?' })).toBeInTheDocument()
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
    await userEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }))
    expect(screen.getByTestId('move-blocked-sheet')).toBeInTheDocument()
    expect(onForce).not.toHaveBeenCalled()
  })

  it('Cancel and Escape dismiss the refusal', async () => {
    const { onDismiss } = setup()
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onDismiss).toHaveBeenCalledTimes(1)
    const second = setup()
    await userEvent.keyboard('{Escape}')
    expect(second.onDismiss).toHaveBeenCalledTimes(1)
  })

  it('traps focus inside the sheet and returns it to the card on close', async () => {
    const card = document.createElement('button')
    card.setAttribute('data-card-id', '7')
    document.body.appendChild(card)
    card.focus()
    try {
      setup()
      const sheet = screen.getByTestId('move-blocked-sheet').closest('[role="dialog"]') as HTMLElement
      expect(sheet.contains(document.activeElement)).toBe(true)
      for (let i = 0; i < 6; i++) {
        await userEvent.tab()
        expect(sheet.contains(document.activeElement)).toBe(true)
      }
      await userEvent.click(within(sheet).getByRole('button', { name: 'Cancel' }))
      expect(card).toHaveFocus()
    } finally {
      card.remove()
    }
  })

  it('tells a member who cannot override that a board admin can (#3626)', () => {
    setup({ eligibility: NO_OVERRIDE })
    expect(within(screen.getByRole('dialog')).getByText('A board admin can move it anyway.')).toBeInTheDocument()
  })

  it('Hard: ⛔, the no-override hint, no override button', () => {
    setup({ error: entryError('hard') })
    const sheet = screen.getByRole('dialog')
    expect(within(sheet).getByRole('heading', { name: "Can't move to Proposal" })).toHaveTextContent("Can't move to Proposal")
    expect(within(sheet).getByRole('heading', { name: "Can't move to Proposal" }).querySelector('[data-status-icon="blocked"]')).not.toBeNull()
    expect(within(sheet).getByText("No one can override this column's requirements. Only a board admin can change them.")).toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
  })

  it('a viewer gets Cancel only', () => {
    setup({ eligibility: NO_OVERRIDE, fill: false })
    const sheet = screen.getByRole('dialog')
    expect(within(sheet).queryByRole('button', { name: 'Fill in and move' })).not.toBeInTheDocument()
    expect(within(sheet).queryByRole('button', { name: /Move anyway/ })).not.toBeInTheDocument()
    expect(within(sheet).getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
  })

  it.each(['card sheet Move popover', 'peek Move form'])('does not open over a refusal the %s already reports inline', (surface) => {
    const inline = document.createElement('div')
    inline.setAttribute('data-move-popover', '')
    inline.setAttribute('aria-label', surface)
    document.body.appendChild(inline)
    try {
      const { onForce } = setup()
      expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
      expect(screen.queryByTestId('move-blocked-toast')).not.toBeInTheDocument()
      expect(onForce).not.toHaveBeenCalled()
    } finally {
      inline.remove()
    }
  })

  it('the reason step is a bottom sheet too', async () => {
    setup()
    await userEvent.click(screen.getByRole('button', { name: 'Move anyway (admin override)' }))
    expect(screen.getByRole('dialog', { name: 'Move to Proposal anyway?' })).toHaveAttribute('data-placement', 'bottom')
  })

  it('other refusals stay toasts on a phone', () => {
    setup({ error: wipError })
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
    expect(screen.getByTestId('move-blocked-toast')).toBeInTheDocument()
  })

  it('a wider screen keeps the toast', () => {
    phone = false
    setup()
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
    expect(screen.getByTestId('move-blocked-toast')).toBeInTheDocument()
  })
  it('at 600-639px (app scope phone, board scope not) the desktop board keeps the toast (#3253)', () => {
    Object.defineProperty(window, 'matchMedia', {
      configurable: true, writable: true,
      value: vi.fn((q: string) => ({ matches: q === '(max-width: 639px)', addEventListener: vi.fn(), removeEventListener: vi.fn() })),
    })
    setup()
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.getByTestId('move-blocked-toast')).toBeInTheDocument()
  })
})
