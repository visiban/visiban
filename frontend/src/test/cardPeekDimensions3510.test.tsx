import { act, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CardItem from '../components/Card/CardItem'
import { CardSectionsContext, resolveCardSections } from '../components/Board/cardSections'
import type { Card, CustomFieldDefinition } from '../types'

// #3510: the hover preview's dimensions row, opened from the real card. `CardItem` leaves dimension fields out of its
// own field rows; passing that shortened list on left the preview with nothing to count. Tests that render
// `CardPeekPopover` alone cannot see this.

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

const def = (id: number, name: string, over: Partial<CustomFieldDefinition> = {}) => ({
  id, uid: `cfuid${id}`, name, field_type: 'dropdown', choices: ['Pending', 'Approved'], position: id, show_on_card: false,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
  is_dimension: true, choice_resolutions: { Approved: 'satisfied' }, ...over,
}) as unknown as CustomFieldDefinition

const LEGAL = def(1, 'Legal review')
const SECURITY = def(2, 'Security review', { show_on_card: true })
const REGION = def(3, 'Region', { is_dimension: false, choices: ['EMEA'], choice_resolutions: {} } as Partial<CustomFieldDefinition>)
const DEFS = [LEGAL, SECURITY, REGION]

const card = {
  id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Fraud scoring pilot', description: 'About the pilot.',
  priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1, position: 0,
  created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' },
  created_at: new Date().toISOString(), updated_at: new Date().toISOString(), last_moved_at: new Date().toISOString(),
  attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false,
  custom_field_values: [
    { field_definition: 1, value: 'Approved' }, { field_definition: 2, value: 'Pending' }, { field_definition: 3, value: 'EMEA' },
  ],
  dimension_plans: [{ field_id: 2, owner: null, next_action: '', target_date: '2020-01-02', updated_at: '2020-01-01T00:00:00Z' }],
  blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '', archived_at: null, version: 1,
} as unknown as Card

const hover = async (props: Partial<Parameters<typeof CardItem>[0]> = {}, dimensionsOn = true) => {
  const { container } = render(
    <CardSectionsContext.Provider value={resolveCardSections({ dimensions: dimensionsOn })}>
      <CardItem card={card} customFieldDefinitions={DEFS} {...props} />
    </CardSectionsContext.Provider>,
  )
  fireEvent.mouseEnter(container.querySelector('[data-tour-step="card"]') as HTMLElement)
  await act(async () => { vi.advanceTimersByTime(600) })
  return within(screen.getByRole('dialog'))
}

describe('hover preview of a card with dimension fields (#3510)', () => {
  beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: false }) })
  afterEach(() => { vi.useRealTimers() })

  it.each(['comfortable', 'standard', 'dense'] as const)('counts them and names what needs attention, at %s density', async (density) => {
    const row = (await hover({ density })).getByTestId('card-peek-dimensions')
    expect(row).toHaveTextContent('1 of 2 done · 1 needs attention')
    expect(row).toHaveTextContent('Security review: open, target Jan 2 passed, Unassigned')
  })

  it("follows the swimlane's not-applicable rule", async () => {
    const row = (await hover({ laneNotApplicableIds: [2] })).getByTestId('card-peek-dimensions')
    expect(row).toHaveTextContent('1 of 1 done')
    expect(row).not.toHaveTextContent('Security review')
  })

  it('does not list them again among the pinned or other fields', async () => {
    const peek = await hover()
    expect(peek.queryByTestId('card-peek-pinned')).toBeNull()
    // "Other fields" is said only when a field is pinned; a pinned dimension is a state chip, not a pinned field.
    expect(peek.getByTestId('card-peek-custom-fields').textContent).toBe('Region: EMEA')
  })

  it('has no row when the board has the section off', async () => {
    expect((await hover({}, false)).queryByTestId('card-peek-dimensions')).toBeNull()
  })

  it('has no row on a board with no dimension field', async () => {
    expect((await hover({ customFieldDefinitions: [REGION] })).queryByTestId('card-peek-dimensions')).toBeNull()
  })
})
