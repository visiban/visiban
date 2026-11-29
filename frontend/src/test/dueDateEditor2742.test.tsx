import { describe, it, expect, vi } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { DueDateEditor } from '../components/Board/DueDateEditor'
import { EMPTY_FILTER, type FilterState } from '../components/Board/FilterBar'

function Harness({ initial, spy }: { initial: FilterState; spy: (f: FilterState) => void }) {
  const [filters, setFilters] = useState(initial)
  return <DueDateEditor filters={filters} name="t-due" onChange={(f) => { spy(f); setFilters(f) }} />
}

describe('DueDateEditor (#2742)', () => {
  it('offers Any, the presets and Custom range, with no date inputs until Custom range is picked', () => {
    render(<Harness initial={EMPTY_FILTER} spy={vi.fn()} />)
    for (const name of ['Any', 'Overdue', 'Today', 'Due this week', 'No due date', 'Custom range']) {
      expect(screen.getByRole('radio', { name })).toBeInTheDocument()
    }
    expect(screen.getByRole('radio', { name: 'Any' })).toBeChecked()
    expect(screen.queryByLabelText('From')).not.toBeInTheDocument()
  })

  it('Custom range clears a preset, shows From / To, and stores only set bounds', async () => {
    const spy = vi.fn()
    render(<Harness initial={{ ...EMPTY_FILTER, dueDate: 'today' }} spy={spy} />)
    await userEvent.click(screen.getByRole('radio', { name: 'Custom range' }))
    expect(spy).toHaveBeenLastCalledWith(expect.objectContaining({ dueDate: null }))
    expect(screen.getByRole('radio', { name: 'Custom range' })).toBeChecked()
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '2026-03-01' } })
    expect(spy.mock.lastCall?.[0].dueRange).toEqual({ from: '2026-03-01' })
    fireEvent.change(screen.getByLabelText('To'), { target: { value: '2026-03-31' } })
    expect(spy.mock.lastCall?.[0].dueRange).toEqual({ from: '2026-03-01', to: '2026-03-31' })
    expect(screen.getByLabelText('To')).toHaveAttribute('min', '2026-03-01')
    expect(screen.getByText(/Both dates are included/)).toBeInTheDocument()
  })

  it('clearing both bounds drops the range but keeps Custom range selected', () => {
    const spy = vi.fn()
    render(<Harness initial={{ ...EMPTY_FILTER, dueRange: { from: '2026-03-01' } }} spy={spy} />)
    expect(screen.getByRole('radio', { name: 'Custom range' })).toBeChecked()
    fireEvent.change(screen.getByLabelText('From'), { target: { value: '' } })
    expect(spy.mock.lastCall?.[0]).not.toHaveProperty('dueRange')
    expect(screen.getByRole('radio', { name: 'Custom range' })).toBeChecked()
  })

  it('a preset drops the range', async () => {
    const spy = vi.fn()
    render(<Harness initial={{ ...EMPTY_FILTER, dueRange: { from: '2026-03-01', to: '2026-03-31' } }} spy={spy} />)
    await userEvent.click(screen.getByRole('radio', { name: 'Overdue' }))
    expect(spy.mock.lastCall?.[0]).toEqual(expect.objectContaining({ dueDate: 'overdue' }))
    expect(spy.mock.lastCall?.[0]).not.toHaveProperty('dueRange')
    expect(screen.queryByLabelText('From')).not.toBeInTheDocument()
  })

  it('says when From is after To', () => {
    render(<Harness initial={{ ...EMPTY_FILTER, dueRange: { from: '2026-03-31', to: '2026-03-01' } }} spy={vi.fn()} />)
    expect(screen.getByText('From is after To, so no card matches.')).toBeInTheDocument()
  })
})
