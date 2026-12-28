import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import UsersBulkDialog from '../components/Admin/UsersBulkDialog'
import { HALTED_REASON } from '../components/Admin/useBulkUserActions'

const props = {
  action: 'deactivate' as const,
  eligible: [], preSkipped: [], results: [], progress: { done: 0, total: 1 },
  stopping: false,
  onConfirm: () => {}, onStop: () => {}, onClose: () => {}, restoreFocusTo: () => null,
}

describe('UsersBulkDialog halt alert (#3453)', () => {
  it('mounts the alert before the run halts, then fills the same node', () => {
    const { rerender } = render(<UsersBulkDialog {...props} phase="running" halted={false} />)
    const slot = screen.getByRole('alert')
    expect(slot).toHaveTextContent('')
    rerender(<UsersBulkDialog {...props} phase="done" halted />)
    expect(screen.getByRole('alert')).toBe(slot)
    expect(slot).toHaveTextContent(HALTED_REASON)
  })
})
