import { describe, it, expect, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CardSummary from '../components/Card/CardSummary'
import type { BoardFull, Card, Column, Swimlane } from '../types'

// #2956: the summary's Move to... form predicts refusals with the drag's own rule (moveRefusalsFor), in
// warning text, and leaves every column selectable. blocked / warn / open / unknown card.

vi.mock('../api/cards', () => ({ updateCard: vi.fn() }))

const entryRule = [{ uid: 'r1', field_uid: 'missing', field_set_uid: null, operator: 'filled', operand: null, position: 0 }]
function col(id: number, name: string, extra: Partial<Column> = {}): Column {
  return { id, uid: `c${id}`, name, position: id, color: '#000000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...extra } as Column
}
function lane(id: number, name: string): Swimlane {
  return { id, uid: `s${id}`, name, position: id, color: '#000000', is_collapsed: false, created_at: '', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null } as Swimlane
}
function card(id: number, column: number, swimlane: number): Card {
  return { id, uid: `k${id}`, column, swimlane, title: `Card ${id}`, description: '', priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1, position: 0, created_at: '', updated_at: '', last_moved_at: null, is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false } as unknown as Card
}

const moving = card(1, 1, 10)
function makeBoard(extra: Partial<BoardFull> = {}, cards: Card[] = [moving, card(2, 2, 10)]): BoardFull {
  return {
    id: 1, current_user_role: 'admin', custom_field_definitions: [], custom_field_sets: [],
    enforce_wip_limits: true, enforce_wip_hard: false, enforce_weight_limits: true,
    columns: [
      col(1, 'Backlog'), col(2, 'Doing', { wip_limit: 1 }),
      col(3, 'Review', { entry_enforcement: 'block', entry_requirements: entryRule } as Partial<Column>),
      col(4, 'QA', { entry_enforcement: 'warn', entry_requirements: entryRule } as Partial<Column>),
      col(5, 'Done'),
    ],
    swimlanes: [lane(10, 'Lane A'), lane(11, 'Lane B')],
    cards,
    ...extra,
  } as unknown as BoardFull
}

async function openForm(board: BoardFull, c: Card = moving) {
  const user = userEvent.setup()
  render(<CardSummary card={c} board={board} canEdit onClose={vi.fn()} onOpenCard={vi.fn()} onMoveCard={vi.fn().mockResolvedValue({ ok: true })} />)
  await user.click(screen.getByRole('button', { name: /Move to/ }))
  return { user, form: screen.getByTestId('card-summary-move-form') }
}

describe('CardSummary Move form refusals (#2956)', () => {
  it('marks refused columns with the drag chip text, keeps them selectable, and leaves warn and open ones plain', async () => {
    const { form } = await openForm(makeBoard())
    const option = (name: string) => within(form).getByRole('option', { name }) as HTMLOptionElement
    expect(option('Doing · WIP 1/1').disabled).toBe(false)
    expect(option('Review · 1 unmet, can override').disabled).toBe(false)
    expect(option('QA')).toBeInTheDocument()
    expect(option('Done')).toBeInTheDocument()
    expect(option('Backlog')).toBeInTheDocument()
  })

  // #3174: the option text and the note read the viewer's own override right. A Member on a board that does
  // not let assignees override is never told "can override" or "unless overridden".
  it('a Member who cannot override sees the plain verdict on the options and the note', async () => {
    const { user, form } = await openForm(makeBoard({ current_user_role: 'member', allow_assignee_override: false } as Partial<BoardFull>))
    const options = within(form).getAllByRole('option').map((o) => o.textContent ?? '')
    expect(options.join('|')).not.toMatch(/overrid/)
    expect(options).toContain('Review · Will refuse: 1 unmet')
    await user.selectOptions(within(form).getByLabelText('Column'), 'Doing · WIP 1/1')
    expect(within(form).getByTestId('move-refusal-note')).toHaveTextContent('Will refuse: WIP limit 1/1 · Doing')
    expect(within(form).getByTestId('move-refusal-note').textContent).not.toMatch(/overrid/)
  })

  it('names the chosen target\'s verdict in a polite live region, in warning text and never danger', async () => {
    const { user, form } = await openForm(makeBoard())
    const column = within(form).getByLabelText('Column')
    const note = within(form).getByRole('status')
    expect(note).toBeEmptyDOMElement()
    await user.selectOptions(column, 'Doing · WIP 1/1')
    const line = within(form).getByTestId('move-refusal-note')
    expect(line).toHaveTextContent('Will refuse unless overridden: WIP limit 1/1 · Doing')
    expect(line.className).toContain('text-warning-on-tint')
    expect(line.className).not.toContain('danger')
    expect(line.querySelector('[data-status-icon="warning"]')).not.toBeNull()
    // The note is one of the select's descriptions; the column rules line (#3211) is the other.
    expect(column.getAttribute('aria-describedby')?.split(' ')).toContain(note.id)
    await user.selectOptions(column, 'Done')
    expect(screen.queryByTestId('move-refusal-note')).not.toBeInTheDocument()
    await user.selectOptions(column, 'QA')
    expect(screen.queryByTestId('move-refusal-note')).not.toBeInTheDocument()
  })

  it('says "Will refuse" for a hard limit, with the barred mark', async () => {
    const { user, form } = await openForm(makeBoard({ enforce_wip_hard: true }))
    await user.selectOptions(within(form).getByLabelText('Column'), 'Doing · WIP 1/1')
    const line = within(form).getByTestId('move-refusal-note')
    expect(line).toHaveTextContent(/^Will refuse: WIP limit 1\/1 · Doing$/)
    expect(line.querySelector('[data-status-icon="blocked"]')).not.toBeNull()
  })

  it('re-forecasts for the chosen swimlane (a full destination lane refuses every column)', async () => {
    const full = makeBoard({ swimlanes: [lane(10, 'Lane A'), { ...lane(11, 'Lane B'), wip_limit: 1 }] }, [moving, card(2, 5, 11)])
    const { user, form } = await openForm(full)
    const names = () => within(form).getAllByRole('option', { name: /^(Backlog|Doing|Done)/ }).map((o) => o.textContent)
    expect(names()).toEqual(['Backlog', 'Doing', 'Done'])
    await user.selectOptions(within(form).getByLabelText('Swimlane'), 'Lane B')
    expect(names()).toEqual(['Backlog · WIP 1/1', 'Doing · WIP 1/1', 'Done · WIP 1/1'])
  })

  it('marks nothing for a card the board does not hold (fails open; the server decides)', async () => {
    const { form } = await openForm(makeBoard(), card(99999, 1, 404))
    expect(within(form).getByLabelText('Column').querySelectorAll('option')).toHaveLength(5)
    expect([...within(form).getByLabelText('Column').querySelectorAll('option')].map((o) => o.textContent)).toEqual(['Backlog', 'Doing', 'Review', 'QA', 'Done'])
    expect(screen.queryByTestId('move-refusal-note')).not.toBeInTheDocument()
  })
})
