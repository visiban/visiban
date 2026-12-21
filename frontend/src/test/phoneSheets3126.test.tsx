import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type React from 'react'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import OverflowMenu from '../components/Layout/OverflowMenu'
import HealthStatusControl from '../components/Common/HealthStatusControl'

// #3126: on a phone, Board actions ⋮ and the board header's health pill open the shared bottom sheet
// (PhoneSheetHeader: handle, the trigger's label as the title, a sticky 44px Close), modal, with Escape closing it
// and focus going back to the trigger. Without the opt-in, or on a desktop, they stay popovers.

let phone = true
const realMatchMedia = window.matchMedia
beforeEach(() => {
  phone = true
  window.matchMedia = ((query: string) => ({
    matches: /^\(max-width: (599|639)px\)$/.test(query) ? phone : false,
    media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => { window.matchMedia = realMatchMedia })

const items = [
  { id: 'settings', label: 'Board settings', onClick: vi.fn(), shortcut: ',' },
  { id: 'export', label: 'Export board', onClick: vi.fn() },
] as unknown as React.ComponentProps<typeof OverflowMenu>['items']

describe('Board actions ⋮ phone sheet (#3126)', () => {
  it('opens as a modal sheet titled Board actions, with a sticky Close and the menu inside', async () => {
    const u = userEvent.setup()
    render(<OverflowMenu items={items} phoneSheetTitle="Board actions" />)
    const trigger = screen.getByRole('button', { name: 'Board actions' })
    await u.click(trigger)
    const sheet = screen.getByRole('dialog', { name: 'Board actions' })
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(sheet).toHaveAttribute('data-variant', 'sheet')
    expect(within(sheet).getByTestId('phone-sheet-handle')).toBeInTheDocument()
    expect(within(sheet).getByTestId('phone-sheet-header')).toHaveClass('sticky', 'top-0')
    expect(within(sheet).getByRole('menu', { name: 'Board actions' })).toBeInTheDocument()
    expect(within(sheet).getByRole('menuitem', { name: /Board settings/ })).toBeInTheDocument()
    expect(screen.getByTestId('overflow-menu-scrim')).toBeInTheDocument()
    await u.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('Escape closes the sheet and returns focus to ⋮', async () => {
    const u = userEvent.setup()
    render(<OverflowMenu items={items} phoneSheetTitle="Board actions" />)
    const trigger = screen.getByRole('button', { name: 'Board actions' })
    await u.click(trigger)
    expect(screen.getByRole('dialog', { name: 'Board actions' })).toBeInTheDocument()
    await u.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(trigger).toHaveFocus()
  })

  it('stays a popover menu on a desktop, and without phoneSheetTitle on a phone', async () => {
    const u = userEvent.setup()
    phone = false
    const { unmount } = render(<OverflowMenu items={items} phoneSheetTitle="Board actions" />)
    await u.click(screen.getByRole('button', { name: 'Board actions' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument()
    unmount()
    phone = true
    render(<OverflowMenu items={items} />)
    await u.click(screen.getByRole('button', { name: 'Board actions' }))
    expect(screen.queryByRole('dialog')).toBeNull()
  })
  it('with phoneScope="board" stays a popover at 600-639px and is a sheet only below 600px (#3253)', async () => {
    const u = userEvent.setup()
    const at = (matching: string[]) => {
      window.matchMedia = ((query: string) => ({
        matches: matching.includes(query), media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia
    }
    at(['(max-width: 639px)'])
    const first = render(<OverflowMenu items={items} phoneSheetTitle="Board actions" phoneScope="board" />)
    await u.click(screen.getByRole('button', { name: 'Board actions' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByRole('menu', { name: 'Board actions' })).toBeInTheDocument()
    first.unmount()
    // The default app scope is still a sheet at 639.
    const second = render(<OverflowMenu items={items} phoneSheetTitle="Board actions" />)
    await u.click(screen.getByRole('button', { name: 'Board actions' }))
    expect(screen.getByRole('dialog', { name: 'Board actions' })).toBeInTheDocument()
    second.unmount()
    at(['(max-width: 639px)', '(max-width: 599px)'])
    render(<OverflowMenu items={items} phoneSheetTitle="Board actions" phoneScope="board" />)
    await u.click(screen.getByRole('button', { name: 'Board actions' }))
    expect(screen.getByRole('dialog', { name: 'Board actions' })).toBeInTheDocument()
  })
})

const health = {
  health_status: null, effective_health_status: null, health_status_source: null, health_status_origin: null,
  health_status_changed_at: null, health_status_changed_by: null, health_status_note: '',
}
function renderHealth(phoneSheet: boolean, phoneScope?: 'app' | 'board') {
  const props = { entityKind: 'board', entityName: 'Roadmap', parentName: null, canEdit: true, onSave: vi.fn().mockResolvedValue({}), phoneSheet, phoneScope, ...health } as unknown as React.ComponentProps<typeof HealthStatusControl>
  return render(<HealthStatusControl {...props} />)
}

describe('board health phone sheet (#3126)', () => {
  it('with phoneScope="board" (the board header pill) is a popover at 600-639px and a sheet below 600px (#3253)', async () => {
    const u = userEvent.setup()
    const at = (matching: string[]) => {
      window.matchMedia = ((query: string) => ({
        matches: matching.includes(query), media: query, onchange: null,
        addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
      })) as unknown as typeof window.matchMedia
    }
    at(['(max-width: 639px)'])
    const mid = renderHealth(true, 'board')
    await u.click(screen.getByRole('button', { name: /^Health status/ }))
    expect(document.querySelector('[data-variant="popover"]')).not.toBeNull()
    expect(screen.queryByTestId('health-sheet-scrim')).toBeNull()
    mid.unmount()
    at(['(max-width: 639px)', '(max-width: 599px)'])
    renderHealth(true, 'board')
    await u.click(screen.getByRole('button', { name: /^Health status/ }))
    expect(screen.getByRole('dialog', { name: 'Health status' })).toHaveAttribute('data-variant', 'sheet')
  })

  it('opens as a modal sheet titled Health status; Close and Escape return focus to the pill', async () => {
    const u = userEvent.setup()
    renderHealth(true)
    const pill = screen.getByRole('button', { name: /^Health status/ })
    await u.click(pill)
    const sheet = screen.getByRole('dialog', { name: 'Health status' })
    expect(sheet).toHaveAttribute('aria-modal', 'true')
    expect(sheet).toHaveAttribute('data-variant', 'sheet')
    expect(screen.getByTestId('health-sheet-scrim')).toBeInTheDocument()
    expect(within(sheet).getByTestId('phone-sheet-handle')).toBeInTheDocument()
    await u.click(within(sheet).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pill).toHaveFocus()
    await u.click(pill)
    expect(screen.getByRole('dialog', { name: 'Health status' })).toBeInTheDocument()
    await u.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(pill).toHaveFocus()
  })

  it('stays the attached popover without phoneSheet (lane and group pills) and on a desktop', async () => {
    const u = userEvent.setup()
    renderHealth(false)
    await u.click(screen.getByRole('button', { name: /^Health status/ }))
    const pop = screen.getByRole('dialog', { name: /Health status for Roadmap/ })
    expect(pop).toHaveAttribute('data-variant', 'popover')
    expect(pop).not.toHaveAttribute('aria-modal')
  })
})
