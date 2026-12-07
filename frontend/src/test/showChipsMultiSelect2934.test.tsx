import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ShowChips from '../components/Board/ShowChips'

// #2934 — the phone Show row is multi-select: a chip toggles itself, All cards clears them all.
const counts = { all: 10, overdue: 3, stale: 2, due_soon: 1 }

function setup(active: React.ComponentProps<typeof ShowChips>['active']) {
  const onChange = vi.fn()
  render(<ShowChips active={active} counts={counts} onChange={onChange} columnCount={3} laneCount={2} cardCount={10} phone />)
  return onChange
}

describe('ShowChips phone multi-select (#2934)', () => {
  it('clicking Stale with Overdue on turns both on', async () => {
    const onChange = setup(['overdue'])
    await userEvent.setup().click(screen.getByRole('button', { name: /^Stale/ }))
    expect(onChange).toHaveBeenCalledWith(['overdue', 'stale'])
  })

  it('clicking a chip that is on turns just that one off', async () => {
    const onChange = setup(['overdue', 'stale'])
    await userEvent.setup().click(screen.getByRole('button', { name: /^Overdue/ }))
    expect(onChange).toHaveBeenCalledWith(['stale'])
  })

  it('All cards clears every chip', async () => {
    const onChange = setup(['overdue', 'stale'])
    await userEvent.setup().click(screen.getByRole('button', { name: /^All cards/ }))
    expect(onChange).toHaveBeenCalledWith([])
  })

  it('sums the status text over the chips that are on, and is empty with none on', () => {
    setup(['overdue', 'stale'])
    expect(screen.getByTestId('show-chip-status')).toHaveTextContent('Showing 5 overdue or stale cards')
  })

  it('shows All cards pressed and no status with nothing on', () => {
    setup([])
    expect(screen.getByRole('button', { name: /^All cards/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByTestId('show-chip-status')).toBeEmptyDOMElement()
  })
})
