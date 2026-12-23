import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import axe from 'axe-core'
import RelationCardPicker from '../components/Card/RelationCardPicker'

const card = (id: number) => ({ id, title: `Card ${id}`, column: 1, card_number: id, tags: [] })
vi.mock('../hooks/useCardSearchResults', () => ({
  useCardSearchResults: () => ({ results: [card(2), card(3)], isSearching: false, failed: false }),
}))

// #3458: a listbox allows only options as children, so the divider is aria-hidden, not role="separator".
describe('RelationCardPicker listbox (#3458)', () => {
  it('has no separator role in the listbox and passes axe aria-required-children', async () => {
    const { container } = render(
      <RelationCardPicker boardId={1} columns={[]} currentCardId={1} existing={[]} submitting={false} onSelect={vi.fn()} onCancel={vi.fn()} />,
    )
    const listbox = screen.getByRole('listbox', { name: 'Matching cards' })
    expect(listbox.querySelector('[role="separator"]')).toBeNull()
    const r = await axe.run(container, { runOnly: ['aria-required-children'] })
    expect(r.violations).toEqual([])
  })
})
