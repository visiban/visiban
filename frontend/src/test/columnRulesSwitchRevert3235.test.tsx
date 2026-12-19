import { describe, expect, it, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import BoardViewMenu from '../components/Board/BoardViewMenu'
import { ToastProvider } from '../contexts/ToastContext'
import { COLUMN_RULES_SAVE_FAILED, useColumnRulesSwitch } from '../hooks/useColumnRulesSwitch'
import { updateQuietDefaultsPrefs } from '../api/auth'
import type { User } from '../types'

// #3235: View › Show column rules puts itself back when the account save fails, and says so.
vi.mock('../api/auth', () => ({ updateQuietDefaultsPrefs: vi.fn() }))

const user = { id: 7, show_column_rules: false } as unknown as User

function Harness({ onUserUpdated }: { onUserUpdated: (u: User) => void }) {
  const rules = useColumnRulesSwitch({ isAdmin: false, boardLock: false, currentUser: user, demoMode: false, onUserUpdated })
  return (
    <BoardViewMenu
      columnRules={rules.switchProps} presetPicker={<span />} overlayPicker={<span />} density="standard" onDensityChange={vi.fn()}
      cardLayout="expanded" onCardLayoutChange={vi.fn()} allColumnsCollapsed={false} allColumnsExpanded onCollapseColumns={vi.fn()}
      onExpandColumns={vi.fn()} showArchived={false} onToggleArchived={vi.fn()}
    />
  )
}

describe('View › Show column rules, failed save (#3235)', () => {
  beforeEach(() => vi.mocked(updateQuietDefaultsPrefs).mockReset())

  it('flips back to off and announces the failure; the account is never told it is on', async () => {
    // A lazily created rejection (not mockRejectedValue at module scope): the promise only exists once the switch
    // calls the API, so nothing rejects unhandled before the hook attaches its catch.
    let reject!: (e: Error) => void
    vi.mocked(updateQuietDefaultsPrefs).mockImplementationOnce(() => new Promise<User>((_, rej) => { reject = rej }))
    const onUserUpdated = vi.fn()
    render(<ToastProvider><Harness onUserUpdated={onUserUpdated} /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    const box = screen.getByRole('checkbox', { name: 'Show column rules' })
    expect(box).not.toBeChecked()

    fireEvent.click(box)
    // Optimistic: it reads on while the save is in flight.
    expect(box).toBeChecked()
    expect(updateQuietDefaultsPrefs).toHaveBeenCalledWith({ show_column_rules: true })

    reject(new Error('offline'))
    await waitFor(() => expect(box).not.toBeChecked())
    // Shown as a danger toast, and announced through the provider's live region (the visible toast is never live).
    await waitFor(() => {
      const live = [screen.getByTestId('toast-announcer-polite'), screen.queryByTestId('toast-announcer-assertive')]
      expect(live.map((el) => el?.textContent ?? '').join(' ')).toContain(COLUMN_RULES_SAVE_FAILED)
    })
    expect(screen.getAllByText(COLUMN_RULES_SAVE_FAILED).length).toBeGreaterThanOrEqual(1)
    expect(onUserUpdated).not.toHaveBeenCalled()
  })

  it('a successful save after a failure keeps it on', async () => {
    vi.mocked(updateQuietDefaultsPrefs)
      .mockImplementationOnce(() => Promise.reject(new Error('offline')))
      .mockImplementationOnce(() => Promise.resolve({ ...user, show_column_rules: true }))
    const onUserUpdated = vi.fn()
    render(<ToastProvider><Harness onUserUpdated={onUserUpdated} /></ToastProvider>)
    fireEvent.click(screen.getByRole('button', { name: 'View' }))
    const box = screen.getByRole('checkbox', { name: 'Show column rules' })
    fireEvent.click(box)
    await waitFor(() => expect(box).not.toBeChecked())
    fireEvent.click(box)
    await waitFor(() => expect(onUserUpdated).toHaveBeenCalledWith(expect.objectContaining({ show_column_rules: true })))
  })
})
