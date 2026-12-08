import { describe, it, expect, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardSettingsEntryRequirementsSection from '../components/Board/BoardSettingsEntryRequirementsSection'
import type { EntryRequirementsPreview } from '../api/boards'
import type { Column, CustomFieldDefinition, Swimlane } from '../types'

// #2649: the "N cards in Discovery do not meet these requirements today" footer line and the
// "Save and block entry?" confirm, both fed by the entry-requirements preview endpoint.

const col = (id: number, name: string, over: Partial<Column> = {}): Column => ({
  id, uid: `c${id}`, name, position: id, color: '#3B82F6', wip_limit: null, weight_limit: null,
  allow_card_creation: true, is_done: false, policy: null, entry_enforcement: null, entry_requirements: [], ...over,
})
const fields = [{ id: 1, uid: 'f1', name: 'Amount', field_type: 'number', choices: [] }] as unknown as CustomFieldDefinition[]
const proposal = col(2, 'Proposal', {
  entry_enforcement: 'block',
  entry_requirements: [{ uid: 'r1', field_uid: 'f1', field_set_uid: null, operator: 'gt', operand: '50000', position: 0 }],
})
const columns = [col(1, 'Discovery'), proposal]
const lanes: Swimlane[] = []

const result = (cards: number, newly_blocked: number): EntryRequirementsPreview => ({
  source_column: { id: 1, name: 'Discovery' }, cards, newly_blocked,
})

function setup(onPreview: (id: number, body: unknown) => Promise<EntryRequirementsPreview>, initialColumnId = 2) {
  const onSave = vi.fn().mockResolvedValue(undefined)
  const preview = vi.fn(onPreview)
  render(
    <BoardSettingsEntryRequirementsSection
      columns={columns} fields={fields} sets={[]} swimlanes={lanes} isAdmin initialColumnId={initialColumnId}
      onSave={onSave} onPreview={preview}
    />,
  )
  return { onSave, preview }
}

async function raiseOperand(to = '70000') {
  const input = screen.getByRole('spinbutton', { name: 'Condition 1 value' })
  await userEvent.clear(input)
  await userEvent.type(input, to)
}

const save = () => userEvent.click(screen.getByRole('button', { name: 'Save requirements' }))

describe('entry-requirements preview (#2649)', () => {
  it('shows the footer count for the draft, debounced, in the column before', async () => {
    const { preview } = setup(async (_id, body) =>
      JSON.stringify(body).includes('70000') ? result(3, 2) : result(1, 0))
    expect(await screen.findByTestId('entry-affected-count', {}, { timeout: 2000 }))
      .toHaveTextContent('1 card in Discovery does not meet these requirements today.')
    await raiseOperand()
    expect(await screen.findByText(/3 cards in Discovery do not meet/, {}, { timeout: 2000 })).toBeInTheDocument()
    expect(preview).toHaveBeenLastCalledWith(2, {
      entry_enforcement: 'block', requirements: [{ field_uid: 'f1', operator: 'gt', operand: '70000' }],
    })
  })

  it('asks for no count when the column checks nothing', async () => {
    const { preview } = setup(async () => result(0, 0), 1)
    // Outlast the 400ms debounce: the absence only means something once it would have fired.
    await new Promise((resolve) => setTimeout(resolve, 600))
    expect(preview).not.toHaveBeenCalled()
  })

  it('asks before a save that newly blocks cards, and saves on confirm', async () => {
    const { onSave } = setup(async () => result(3, 2))
    await raiseOperand()
    await save()
    expect(await screen.findByText(
      "Save and block entry? 3 cards in Discovery don't meet these requirements, so they won't be able to move into Proposal.",
    )).toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: 'Save and block entry' }))
    expect(onSave).toHaveBeenCalledWith(2, {
      entry_enforcement: 'block', requirements: [{ field_uid: 'f1', operator: 'gt', operand: '70000' }],
    })
    expect(screen.queryByText(/Save and block entry\?/)).not.toBeInTheDocument()
    // The confirm unmounted with its button: focus goes to the column's strip marker.
    await waitFor(() => expect(screen.getByRole('radio', { name: /^Entering Proposal:/ })).toHaveFocus())
  })

  it('the confirm is described by its sentence, and Save by the always-mounted count status', async () => {
    setup(async () => result(3, 2))
    const status = screen.getAllByRole('status').find((el) => el.id.endsWith('-count'))!
    expect(status).toBeEmptyDOMElement()
    await raiseOperand()
    await waitFor(() => expect(status).toHaveTextContent('3 cards in Discovery do not meet these requirements today.'), { timeout: 2000 })
    expect(screen.getByRole('button', { name: 'Save requirements' }).getAttribute('aria-describedby')).toContain(status.id)
    await save()
    const group = await screen.findByRole('group', { name: 'Save and block entry' })
    expect(group).toHaveAccessibleDescription(/^Save and block entry\? 3 cards in Discovery/)
    // Consequential but removes nothing: the warning tone, never danger (#2571).
    expect(group).toHaveClass('bg-warning/10')
    expect(screen.getByRole('button', { name: 'Save and block entry' })).toHaveClass('bg-warning-bg')
  })

  it('reads singular for one card', async () => {
    setup(async () => result(1, 1))
    await raiseOperand()
    await save()
    expect(await screen.findByText(
      "Save and block entry? 1 card in Discovery doesn't meet these requirements, so it won't be able to move into Proposal.",
    )).toBeInTheDocument()
  })

  it('Cancel and Escape take the confirm down and return focus to Save', async () => {
    const { onSave } = setup(async () => result(2, 2))
    await raiseOperand()
    await save()
    await screen.findByText(/Save and block entry\?/)
    // The confirm renders above the footer, so its Cancel is the first of the two.
    await userEvent.click(screen.getAllByRole('button', { name: 'Cancel' })[0])
    expect(screen.queryByText(/Save and block entry\?/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save requirements' })).toHaveFocus()
    await save()
    expect(await screen.findByText(/Save and block entry\?/)).toBeInTheDocument()
    await userEvent.keyboard('{Escape}')
    expect(screen.queryByText(/Save and block entry\?/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Save requirements' })).toHaveFocus()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('an edit takes the confirm down: it asked about another body', async () => {
    setup(async () => result(2, 2))
    await raiseOperand()
    await save()
    expect(await screen.findByText(/Save and block entry\?/)).toBeInTheDocument()
    await userEvent.type(screen.getByRole('spinbutton', { name: 'Condition 1 value' }), '1')
    expect(screen.queryByText(/Save and block entry\?/)).not.toBeInTheDocument()
  })

  it('saves straight through when nothing is newly blocked', async () => {
    const { onSave } = setup(async () => result(4, 0))
    await raiseOperand()
    await save()
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.queryByText(/Save and block entry\?/)).not.toBeInTheDocument()
  })

  it('a failed preview shows no line and never blocks the save', async () => {
    const { onSave, preview } = setup(async () => { throw new Error('boom') })
    await raiseOperand()
    await save()
    expect(preview).toHaveBeenCalled()
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('entry-affected-count')).not.toBeInTheDocument()
  })

  it('no source column (first column): no line, no confirm', async () => {
    const { onSave } = setup(async () => ({ source_column: null, cards: 0, newly_blocked: 0 }))
    await raiseOperand()
    await save()
    expect(onSave).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('entry-affected-count')).not.toBeInTheDocument()
  })
})
