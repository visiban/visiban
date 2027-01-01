import { useState } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError, AxiosHeaders } from 'axios'
import MoveBlockedToast from '../components/Board/MoveBlockedToast'
import EntryWarnToast from '../components/Board/EntryWarnToast'
import EntryResolveDialog from '../components/Board/EntryResolveDialog'
import { requirementHint, unmetEditors } from '../components/Board/entryResolve'
import { docsUrl } from '../help/docsUrl'
import { ToastProvider } from '../contexts/ToastContext'
import { toastAnnouncement } from '../utils/toastQueue'
import { heldSummary, moveCardsToColumn } from '../utils/cardActions'
import { cardEntryDetailLine, cardEntryUnmetFieldIds } from '../utils/entryRequirements'
import { activityLabel } from '../utils/cardTimelineLabels'
import type { OverrideEligibility } from '../utils/forceOverride'
import type { Card, Column, CustomFieldDefinition, CustomFieldSet, EntryUnmetItem } from '../types'

vi.mock('../api/cards', () => ({ moveCard: vi.fn(), updateCard: vi.fn(), archiveCard: vi.fn() }))
import { moveCard } from '../api/cards'

// #2571: Fill in and move, the override per role, and the bulk held summary.

function httpError(status: number, data: unknown = {}) {
  return new AxiosError('x', 'ERR', undefined, undefined, { status, data, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } })
}

const amountReq: EntryUnmetItem = {
  requirement_uid: 'r1', operator: 'gt', operand: '50000', field_uid: 'f-amount', field_name: 'Amount',
  field_set_uid: null, field_set_name: null,
}
const ownerReq: EntryUnmetItem = {
  requirement_uid: 'r2', operator: 'filled', operand: null, field_uid: 'f-owner', field_name: 'Owner',
  field_set_uid: null, field_set_name: null,
}
const meddicReq: EntryUnmetItem = {
  requirement_uid: 'r3', operator: 'set_complete', operand: null, field_uid: null, field_name: null,
  field_set_uid: 's-meddic', field_set_name: 'MEDDIC',
}

function def(over: Partial<CustomFieldDefinition>): CustomFieldDefinition {
  return {
    id: 1, uid: 'f-amount', name: 'Amount', field_type: 'number', choices: [], position: 0, show_on_card: false,
    is_required: false, help_text: '', number_prefix: '', ...over,
  } as CustomFieldDefinition
}
const amount = def({})
const owner = def({ id: 2, uid: 'f-owner', name: 'Owner', field_type: 'text', position: 1 })
const champion = def({ id: 3, uid: 'f-champ', name: 'Champion', field_type: 'text', position: 2, field_set: 9 })
const metrics = def({ id: 4, uid: 'f-metrics', name: 'Metrics', field_type: 'text', position: 3, field_set: 9 })
const sets = [{ id: 9, uid: 's-meddic', name: 'MEDDIC' } as CustomFieldSet]

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'u1', column: 10, swimlane: 20, title: 'Deal',
    description: '', priority: 'low', assignee: null, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    created_at: '', updated_at: '', last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
    external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  } as Card
}

const refusal = (mode: 'block' | 'hard' = 'block', unmet = [amountReq]) => ({
  code: 'entry_requirements_unmet' as const, detail: 'x', column_name: 'Proposal', mode, unmet, also: [] as string[],
})

describe('requirementHint and unmetEditors', () => {
  it('words each operator as a rule', () => {
    expect(requirementHint(amountReq, amount)).toBe('Must be more than 50,000')
    expect(requirementHint({ ...amountReq, operator: 'gte' })).toMatch(/^Must be at least /)
    expect(requirementHint({ ...amountReq, operator: 'lt' })).toMatch(/^Must be less than /)
    expect(requirementHint({ ...amountReq, operator: 'lte' })).toMatch(/^Must be at most /)
    expect(requirementHint({ ...amountReq, operator: 'min_count', operand: '1' })).toBe('Choose at least 1 option')
    expect(requirementHint({ ...amountReq, operator: 'min_count', operand: '2' })).toBe('Choose at least 2 options')
    expect(requirementHint({ ...amountReq, operator: 'satisfied' })).toBe('Must be done')
    expect(requirementHint(ownerReq)).toBe('Required')
  })

  it('maps a field rule to its field and a set rule to the set\'s empty fields', () => {
    const card = makeCard({ custom_field_values: [{ field_definition: 3, value: 'Ana' }] })
    const editors = unmetEditors([amountReq, meddicReq, { ...ownerReq, field_uid: 'gone' }], card, [amount, owner, champion, metrics], sets)
    expect(editors.map((e) => e.fields.map((f) => f.name))).toEqual([['Amount'], ['Metrics'], []])
    // An unknown set has no editors; the label still lists it.
    expect(unmetEditors([meddicReq], card, [champion], [])[0].fields).toEqual([])
  })
})

describe('MoveBlockedToast: two actions on the entry refusal (#2571)', () => {
  const show = (eligibility: OverrideEligibility, props: { onFillIn?: () => void; valuesSaved?: boolean; mode?: 'block' | 'hard' } = {}) =>
    render(
      <ToastProvider>
        <MoveBlockedToast
          error={refusal(props.mode)} eligibility={eligibility} onForce={vi.fn()} onDismiss={vi.fn()}
          onFillIn={props.onFillIn} valuesSaved={props.valuesSaved}
        />
      </ToastProvider>,
    )
  const buttons = () => screen.getByTestId('move-blocked-toast').querySelectorAll('button:not([aria-label])')
  const labels = () => [...buttons()].map((b) => b.textContent)

  it.each([
    ['admin', { kind: 'admin' } as OverrideEligibility, ['Fill in and move', 'Move anyway (admin override)']],
    ['eligible assignee', { kind: 'assignee' } as OverrideEligibility, ['Fill in and move', 'Move anyway (assignee override)']],
    ['self-assigned member', { kind: 'self_assigned' } as OverrideEligibility, ['Fill in and move']],
    ['other member', { kind: 'other_member', assigneeName: 'Bo' } as OverrideEligibility, ['Fill in and move']],
  ])('%s', (_name, eligibility, expected) => {
    show(eligibility, { onFillIn: vi.fn() })
    expect(labels()).toEqual(expected)
  })

  it('names who can override for a member without the action', () => {
    show({ kind: 'self_assigned' }, { onFillIn: vi.fn() })
    expect(screen.getByText('You assigned this card to yourself, so a board admin needs to move it anyway.')).toBeInTheDocument()
  })

  it('Hard: Fill in and move only, with the no-override hint', () => {
    show({ kind: 'admin' }, { onFillIn: vi.fn(), mode: 'hard' })
    expect(labels()).toEqual(['Fill in and move'])
    expect(screen.getByText("No one can override this column's requirements. Change them in Column settings.")).toBeInTheDocument()
  })

  it('Fill in and move takes the toast down without dismissing the refusal (#2571 item 1)', async () => {
    const onFillIn = vi.fn()
    const onDismiss = vi.fn()
    render(
      <ToastProvider>
        <MoveBlockedToast error={refusal()} eligibility={{ kind: 'admin' }} onForce={vi.fn()} onDismiss={onDismiss} onFillIn={onFillIn} />
      </ToastProvider>,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Fill in and move' }))
    expect(onFillIn).toHaveBeenCalledTimes(1)
    // The toast region sits above every modal; a toast left up covers the bottom sheet.
    expect(screen.queryByTestId('move-blocked-toast')).not.toBeInTheDocument()
    // The refused move stays pending for the dialog's retry.
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('a viewer gets no action at all', () => {
    show({ kind: 'none' })
    expect(labels()).toEqual([])
  })

  it('Fill in and move runs the host callback, and the first action is the compact Primary', async () => {
    const onFillIn = vi.fn()
    show({ kind: 'admin' }, { onFillIn })
    const lead = screen.getByRole('button', { name: 'Fill in and move' })
    expect(lead.className).toContain('bg-button-primary')
    await userEvent.setup().click(lead)
    expect(onFillIn).toHaveBeenCalledTimes(1)
  })

  it('says the values were saved when another limit refused the retry', () => {
    show({ kind: 'admin' }, { valuesSaved: true })
    expect(screen.getByText('Your values were saved.')).toBeInTheDocument()
  })

  it('the override step lists the tripped limits above the reason', async () => {
    show({ kind: 'admin' }, { onFillIn: vi.fn() })
    await userEvent.setup().click(screen.getByRole('button', { name: 'Move anyway (admin override)' }))
    const list = await screen.findByTestId('override-tripped-limits')
    expect(list.textContent).toContain('Needs: Amount more than 50,000.')
    expect(screen.getByText('Visible to everyone on this board.')).toBeInTheDocument()
  })
})

describe('toastAnnouncement with a lead action', () => {
  it('counts both actions, lead first', () => {
    expect(toastAnnouncement({
      variant: 'blocked', title: 'T', leadAction: { label: 'Fill in and move', onAction: () => {} },
      action: { label: 'Move anyway (admin override)', onAction: () => {} },
    })).toBe('T. Fill in and move available. Move anyway (admin override) available.')
  })
})

describe('EntryWarnToast Fill in (#2571)', () => {
  it('opens the fill step through the host instead of the card', async () => {
    const onFillIn = vi.fn()
    const open = vi.fn()
    window.addEventListener('visiban:open-card', open)
    const warning = { cardId: 1, columnName: 'Negotiation', unmet: [ownerReq], seq: 1 }
    render(<ToastProvider><EntryWarnToast canFill warning={warning} onDismiss={vi.fn()} onFillIn={onFillIn} /></ToastProvider>)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Fill in' }))
    expect(onFillIn).toHaveBeenCalledWith(warning)
    expect(open).not.toHaveBeenCalled()
    window.removeEventListener('visiban:open-card', open)
  })
})

describe('EntryWarnToast without permission to fill (#3089)', () => {
  it('shows the warning with no Fill in action', async () => {
    const warning = { cardId: 1, columnName: 'Negotiation', unmet: [ownerReq], seq: 1 }
    render(<ToastProvider><EntryWarnToast canFill={false} warning={warning} onDismiss={vi.fn()} onFillIn={vi.fn()} /></ToastProvider>)
    expect((await screen.findAllByText(/Negotiation/)).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Fill in' })).toBeNull()
  })
})

describe('EntryResolveDialog (#2571)', () => {
  const setup = (over: Partial<Parameters<typeof EntryResolveDialog>[0]> = {}) => {
    const props = {
      open: true, card: makeCard(), columnName: 'Proposal', unmet: [amountReq], definitions: [amount, owner],
      eligibility: { kind: 'none' } as OverrideEligibility, mode: 'move' as const, save: vi.fn().mockResolvedValue(undefined), retry: vi.fn().mockResolvedValue({ ok: true }),
      onClose: vi.fn(), onSurfaced: vi.fn(), ...over,
    }
    render(<EntryResolveDialog {...props} />)
    return props
  }
  const fill = async (user: ReturnType<typeof userEvent.setup>, value: string) => {
    const input = screen.getByRole('textbox')
    await user.clear(input)
    await user.type(input, value)
    await user.tab()
  }

  it('links to the refused-move docs section (#2592)', () => {
    setup()
    expect(screen.getByRole('link', { name: /why a move is refused/i })).toHaveAttribute('href', docsUrl('entry-requirements.refused'))
  })

  it('names each editor after its field and describes it with the requirement hint (#2571)', () => {
    const stage = def({ id: 5, uid: 'f-stage', name: 'Stage', field_type: 'dropdown', choices: ['A', 'B'], position: 4 })
    const stageReq: EntryUnmetItem = { ...ownerReq, requirement_uid: 'r5', field_uid: 'f-stage', field_name: 'Stage' }
    setup({ unmet: [amountReq, ownerReq, stageReq], definitions: [amount, owner, stage] })
    const hintOf = (id: number) => document.getElementById(`entry-resolve-${id}-hint`)!.textContent!
    expect(hintOf(1)).not.toBe('')
    expect(screen.getByRole('textbox', { name: 'Amount' })).toHaveAccessibleDescription(hintOf(1))
    expect(screen.getByRole('textbox', { name: 'Owner' })).toHaveAccessibleDescription(hintOf(2))
    expect(screen.getByRole('button', { name: /, Stage$/ })).toHaveAccessibleDescription(hintOf(5))
  })

  it('lets the number editor fill the phone sheet, with or without a unit (#2571)', () => {
    setup()
    expect(screen.getByRole('textbox')).toHaveClass('w-32', 'max-sm:w-full')
    cleanup()
    setup({ definitions: [{ ...amount, number_prefix: '$' }] })
    expect(screen.getByRole('textbox')).toHaveClass('max-sm:w-full')
    expect(screen.getByRole('textbox').parentElement).toHaveClass('max-sm:flex', 'max-sm:w-full')
  })

  it('shows one editor per unmet field with its rule', () => {
    setup()
    expect(screen.getByRole('dialog', { name: 'Required to enter Proposal' })).toBeInTheDocument()
    expect(screen.getByText('Must be more than 50,000')).toBeInTheDocument()
  })

  it('saves only what was filled in here, not the card\'s other fields (#3487)', async () => {
    const card = makeCard({ custom_field_values: [{ field_definition: 3, value: 'Ana' }] })
    const props = setup({ card })
    const user = userEvent.setup()
    await fill(user, '60000')
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    await waitFor(() => expect(props.save).toHaveBeenCalledWith([{ field_definition: 1, value: '60000' }]))
  })

  describe('a multi-select a teammate fills in meanwhile, and a late failure (#3508)', () => {
    const regions = def({ id: 6, uid: 'f-regions', name: 'Regions', field_type: 'multi_select', choices: ['EMEA', 'APAC', 'LATAM'] })
    const regionsReq: EntryUnmetItem = { ...ownerReq, requirement_uid: 'r6', field_uid: 'f-regions', field_name: 'Regions' }
    const card = (value?: string) => makeCard({ custom_field_values: value ? [{ field_definition: 6, value }] : [] })
    const props = (over = {}) => ({
      open: true, columnName: 'Proposal', unmet: unmetRegions, definitions: [regions], mode: 'move' as const, eligibility: { kind: 'none' } as OverrideEligibility,
      save: vi.fn().mockResolvedValue({}), retry: vi.fn().mockResolvedValue({ ok: true }), onClose: vi.fn(), ...over,
    })
    const unmetRegions = [regionsReq]
    const pick = async (user: ReturnType<typeof userEvent.setup>, name: string) => {
      await user.click(screen.getByRole('button', { name: /, Regions$/ }))
      await user.click(screen.getByRole('option', { name }))
      await user.click(screen.getByRole('button', { name: 'Done' }))
    }

    it('keeps their choice beside the one picked here, and starts from both after a refused move', async () => {
      const user = userEvent.setup()
      const p = props({ retry: vi.fn().mockResolvedValue({ ok: false, error: new Error('x') }) })
      const { rerender } = render(<EntryResolveDialog {...p} card={card()} />)
      await pick(user, 'APAC')
      rerender(<EntryResolveDialog {...p} card={card('["EMEA"]')} />)
      await user.click(screen.getByRole('button', { name: 'Save and move' }))
      await waitFor(() => expect(p.save).toHaveBeenCalledWith([{ field_definition: 6, value: '["EMEA","APAC"]' }]))
      rerender(<EntryResolveDialog {...p} card={card('["EMEA","APAC"]')} />)
      expect(await screen.findByRole('button', { name: 'EMEA, APAC, Regions' })).toBeInTheDocument()
      await pick(user, 'EMEA')
      await user.click(screen.getByRole('button', { name: 'Save and move' }))
      await waitFor(() => expect(p.save).toHaveBeenLastCalledWith([{ field_definition: 6, value: '["APAC"]' }]))
    })

    it('says in a toast that the save failed once the dialog is gone', async () => {
      const user = userEvent.setup()
      let refuse = () => {}
      const p = props({ save: vi.fn(() => new Promise((_, reject) => { refuse = () => reject(new Error('x')) })) })
      const { rerender } = render(<ToastProvider><EntryResolveDialog {...p} card={card()} /></ToastProvider>)
      await pick(user, 'APAC')
      await user.click(screen.getByRole('button', { name: 'Save and move' }))
      rerender(<ToastProvider><div /></ToastProvider>)
      refuse()
      expect(await screen.findByText('Regions not saved on “Deal”')).toBeInTheDocument()
      expect(p.retry).not.toHaveBeenCalled()
    })
  })

  it('Save and move saves the values, then sends the move again', async () => {
    const user = userEvent.setup()
    const props = setup()
    await fill(user, '60000')
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalled())
    expect(props.save).toHaveBeenCalledWith([{ field_definition: 1, value: '60000' }])
    expect(props.retry).toHaveBeenCalledTimes(1)
    expect(vi.mocked(props.save).mock.invocationCallOrder[0]).toBeLessThan(vi.mocked(props.retry!).mock.invocationCallOrder[0])
  })

  it('a failed save keeps the dialog and the values, and never moves', async () => {
    const user = userEvent.setup()
    const props = setup({ save: vi.fn().mockRejectedValue(httpError(400, { custom_field_values: ['bad'] })) })
    await fill(user, '60000')
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    expect(await screen.findByText(/^Your values could not be saved/)).toBeInTheDocument()
    expect(props.retry).not.toHaveBeenCalled()
    expect(props.onClose).not.toHaveBeenCalled()
    expect((screen.getByRole('textbox') as HTMLInputElement).value.replace(/,/g, '')).toBe('60000')
  })

  it('refused again: "Still needed:" in place with the remaining requirements', async () => {
    const user = userEvent.setup()
    setup({
      unmet: [amountReq, ownerReq],
      retry: vi.fn().mockResolvedValue({ ok: false, error: httpError(409, refusal('block', [ownerReq])) }),
    })
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    expect(await screen.findByText('Still needed:')).toBeInTheDocument()
    // A live region, so the swap is announced while focus stays on the button.
    expect(screen.getByRole('status')).toHaveTextContent('Still needed:')
    expect(screen.queryByText('Must be more than 50,000')).not.toBeInTheDocument()
    expect(screen.getByText('Owner')).toBeInTheDocument()
  })

  it.each<[string, 'block' | 'hard', OverrideEligibility, string | null]>([
    ['Block, no override', 'block', { kind: 'none' }, 'A board admin can move it anyway.'],
    ['Hard, admin', 'hard', { kind: 'admin' }, "No one can override this column's requirements. Change them in Column settings."],
    ['Hard, member', 'hard', { kind: 'none' }, "No one can override this column's requirements. Only a board admin can change them."],
    ['Block, self-assigned', 'block', { kind: 'self_assigned' }, 'You assigned this card to yourself, so a board admin needs to move it anyway.'],
    ['Block, other member', 'block', { kind: 'other_member', assigneeName: 'Bo' }, "Ask Bo (the card's assignee) or a board admin to move it anyway."],
    ['Block, admin', 'block', { kind: 'admin' }, null],
    ['Block, assignee', 'block', { kind: 'assignee' }, null],
  ])('refused again says who can clear it, in the status region: %s (#3626)', async (_name, mode, eligibility, line) => {
    const user = userEvent.setup()
    setup({ eligibility, retry: vi.fn().mockResolvedValue({ ok: false, error: httpError(409, refusal(mode)) }) })
    expect(screen.getByRole('status')).toBeEmptyDOMElement()
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    await screen.findByText('Still needed:')
    expect(screen.getByRole('status').textContent).toBe(`Still needed:${line ?? ''}`)
    expect(screen.queryByRole('button', { name: /Move anyway/ })).toBeNull()
  })

  it('only a WIP limit still trips: closes and tells the host', async () => {
    const user = userEvent.setup()
    const props = setup({ retry: vi.fn().mockResolvedValue({ ok: false, error: httpError(409, { code: 'wip_limit_exceeded' }), surfaced: true }) })
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalled())
    expect(props.onSurfaced).toHaveBeenCalledTimes(1)
  })

  it('a limit refusal on the retry names what is full and the next step (#3262)', async () => {
    const user = userEvent.setup()
    setup({ eligibility: { kind: 'admin' }, retry: vi.fn().mockResolvedValue({ ok: false, error: httpError(409, { code: 'wip_limit_exceeded', column_name: 'Proposal', current_count: 3, wip_limit: 3 }) }) })
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    expect(await screen.findByText('Your values were saved, but the card could not be moved. WIP limit reached: "Proposal" is at its limit of 3 cards (3 active). Move a card out of "Proposal" first, or raise the limit in Column settings.')).toBeInTheDocument()
  })

  it('any other failure stays open and says the values were saved', async () => {
    const user = userEvent.setup()
    setup({ retry: vi.fn().mockResolvedValue({ ok: false, error: new Error('down') }) })
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    expect(await screen.findByText(/^Your values were saved, but the card could not be moved/)).toBeInTheDocument()
  })

  it('warn mode saves only', async () => {
    const user = userEvent.setup()
    const props = setup({ mode: 'warn', columnName: 'Negotiation' })
    expect(screen.getByRole('dialog', { name: 'Needed for Negotiation' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(props.onClose).toHaveBeenCalled())
    expect(props.retry).not.toHaveBeenCalled()
  })

  it('a requirement with no editor tells the user to fill it on the card', () => {
    setup({ unmet: [meddicReq], definitions: [amount] })
    expect(screen.getByText('Fill this in on the card.')).toBeInTheDocument()
  })

  // ux-review (#2656): the toast that opened the dialog is gone when it closes,
  // so focus goes to the card, never <body>.
  const Host = ({ moveTo, ...over }: { moveTo?: string } & Partial<Parameters<typeof EntryResolveDialog>[0]>) => {
    const [open, setOpen] = useState(true)
    const [column, setColumn] = useState('src')
    const card = <div tabIndex={-1} data-card-id={1}>Deal</div>
    return (
      <>
        <div data-testid="col-src">{column === 'src' && card}</div>
        <div data-testid="col-dst">{column === 'dst' && card}</div>
        {open && (
          <EntryResolveDialog
            open card={makeCard()} columnName="Proposal" unmet={[amountReq]} definitions={[amount, owner]} mode="move" eligibility={{ kind: 'none' }}
            save={vi.fn().mockResolvedValue(undefined)}
            retry={async () => { if (moveTo) setColumn(moveTo); return { ok: true } }}
            onClose={() => setOpen(false)}
            {...over}
          />
        )}
      </>
    )
  }

  it('a successful move returns focus to the moved card', async () => {
    const user = userEvent.setup()
    render(<Host moveTo="dst" />)
    await user.click(screen.getByRole('button', { name: 'Save and move' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    const moved = screen.getByTestId('col-dst').querySelector('[data-card-id="1"]')
    await waitFor(() => expect(document.activeElement).toBe(moved))
  })

  it('Cancel returns focus to the card, never <body>', async () => {
    const user = userEvent.setup()
    render(<Host />)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText('Deal')))
    expect(document.activeElement).not.toBe(document.body)
  })

  it('is a bottom sheet on a phone, not a full-screen sheet (#2571 item 1)', () => {
    setup()
    expect(screen.getByRole('dialog')).toHaveAttribute('data-placement', 'bottom')
    expect(screen.queryByRole('button', { name: /back to board/i })).not.toBeInTheDocument()
  })

  it('stacks the actions primary first on a phone, in DOM order', () => {
    const mq = { matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }
    Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: vi.fn(() => mq) })
    try {
      setup()
      const names = screen.getAllByRole('button').map((b) => b.textContent)
      const primary = names.indexOf('Save and move')
      expect(primary).toBeGreaterThan(-1)
      expect(primary).toBeLessThan(names.indexOf('Cancel'))
    } finally {
      Object.defineProperty(window, 'matchMedia', { configurable: true, writable: true, value: undefined })
    }
  })

  it('keeps Cancel before the primary action on a wider screen', () => {
    setup()
    const names = screen.getAllByRole('button').map((b) => b.textContent)
    expect(names.indexOf('Cancel')).toBeLessThan(names.indexOf('Save and move'))
  })

  it('Cancel closes without saving', async () => {
    const props = setup()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
    expect(props.onClose).toHaveBeenCalled()
    expect(props.save).not.toHaveBeenCalled()
  })
})

describe('bulk move held summary (#2571)', () => {
  const column = { id: 11, uid: 'c', name: 'Proposal', position: 1, color: '#000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null } as Column
  beforeEach(() => vi.mocked(moveCard).mockReset())

  it('moved and held: one summary, never a force', async () => {
    vi.mocked(moveCard)
      .mockResolvedValueOnce({ card: makeCard({ id: 1, column: 11 }) } as never)
      .mockRejectedValueOnce(httpError(409, refusal()))
      .mockRejectedValueOnce(httpError(409, refusal('hard')))
    const cards = [makeCard({ id: 1 }), makeCard({ id: 2 }), makeCard({ id: 3 })]
    const r = await moveCardsToColumn(1, cards, column)
    expect(r.failureMessage).toBe('1 moved, 2 held at Proposal: entry requirements not met.')
    expect(r.held?.map((c) => c.id)).toEqual([2, 3])
    expect(r.failed).toBe(2)
    for (const call of vi.mocked(moveCard).mock.calls) expect(call).toHaveLength(3)
  })

  it('held and failed for another reason: both sentences', async () => {
    vi.mocked(moveCard)
      .mockRejectedValueOnce(httpError(409, refusal()))
      .mockRejectedValueOnce(httpError(409, { code: 'wip_limit_exceeded' }))
    const r = await moveCardsToColumn(1, [makeCard({ id: 1 }), makeCard({ id: 2 })], column)
    expect(r.failureMessage).toBe('0 moved, 1 held at Proposal: entry requirements not met. 1 of 2 cards could not be moved — a column limit was reached.')
  })

  it('all moved: no message and no held list', async () => {
    vi.mocked(moveCard).mockResolvedValue({ card: makeCard({ column: 11 }) } as never)
    const r = await moveCardsToColumn(1, [makeCard()], column)
    expect(r.failureMessage).toBeNull()
    expect(r.held).toBeUndefined()
  })

  it('heldSummary names more than one other reason generically', () => {
    const r = heldSummary([], [makeCard()], 3, 'Proposal', new Set(['a', 'b']))
    expect(r.failureMessage).toBe('0 moved, 1 held at Proposal: entry requirements not met. 2 of 3 cards could not be moved — for more than one reason.')
  })
})

describe('cardEntryDetailLine (#2571)', () => {
  it('names the count and the column, or the override', () => {
    expect(cardEntryDetailLine(0, 'Proposal', false)).toBe('')
    expect(cardEntryDetailLine(1, 'Proposal', false)).toBe('1 entry requirement for Proposal not met')
    expect(cardEntryDetailLine(3, 'Proposal', false)).toBe('3 entry requirements for Proposal not met')
    expect(cardEntryDetailLine(2, 'Proposal', true)).toBe('Moved in anyway · 2 not met')
  })
})

describe('override activity for entry requirements (#2571)', () => {
  const row = (to_value: string, from_value = 'admin', item_text = 'Signed') =>
    activityLabel('override_used', { from_value, to_value, item_text })
  it('reads as the move, with the reason', () => {
    expect(row('entry_requirements')).toBe('Moved this in anyway past its entry requirements (admin override). Reason: Signed')
    expect(row('wip,entry_requirements', 'assignee')).toBe('Moved this in anyway past its entry requirements and the WIP limit (assignee override). Reason: Signed')
  })
  it('leaves WIP and weight overrides as they were', () => {
    expect(row('wip')).toBe('WIP limit overridden (admin override). Reason: Signed')
    expect(activityLabel('override_used', { from_value: 'admin', to_value: 'wip', item_text: '', column_name: 'Proposal' }))
      .toBe('WIP limit overridden (admin override)')
  })
  it('names the column when the row carries it (item 5)', () => {
    const named = (to_value: string, from_value = 'admin', extra: Record<string, unknown> = {}) =>
      activityLabel('override_used', { from_value, to_value, item_text: 'Signed', column_name: 'Proposal', ...extra })
    expect(named('entry_requirements')).toBe('Moved this to Proposal anyway (admin override). Reason: Signed')
    expect(named('wip,entry_requirements', 'assignee', { assigned_by: { id: 2, username: 'ann', display_name: 'Ann' } }))
      .toBe('Moved this to Proposal anyway, past its entry requirements and the WIP limit (assignee override). Reason: Signed · Assigned by Ann')
    // A null column (older or imported row) names none rather than guessing.
    expect(named('entry_requirements', 'admin', { column_name: null }))
      .toBe('Moved this in anyway past its entry requirements (admin override). Reason: Signed')
    // An overlong name is capped like other names in a History row.
    expect(named('entry_requirements', 'admin', { column_name: 'P'.repeat(300) })).toMatch(/^Moved this to P+\u2026 anyway/)
  })
})

describe('cardEntryUnmetFieldIds (#2571)', () => {
  const col = (over: Partial<Column> = {}) => ({
    id: 10, uid: 'c10', name: 'Proposal', position: 1, color: '#000', wip_limit: null, weight_limit: null,
    allow_card_creation: true, is_done: false, policy: null, entry_enforcement: 'block',
    entry_requirements: [
      { uid: 'r1', field_uid: 'f-amount', field_set_uid: null, operator: 'gt', operand: '50000', position: 0 },
      { uid: 'r3', field_uid: null, field_set_uid: 's-meddic', operator: 'set_complete', operand: null, position: 1 },
      { uid: 'r9', field_uid: 'f-gone', field_set_uid: null, operator: 'filled', operand: null, position: 2 },
    ],
    ...over,
  }) as Column
  const lanes = [{ id: 20, not_applicable_field_ids: [] }]
  const ctx = { customFieldDefinitions: [amount, owner, champion, metrics], customFieldSets: sets }

  it("names a field rule's field and a set rule's empty fields, never a field the board no longer has", () => {
    const card = makeCard({ custom_field_values: [{ field_definition: 1, value: '100' }, { field_definition: 3, value: 'Dana' }] })
    expect([...cardEntryUnmetFieldIds(card, [col()], lanes, ctx)].sort()).toEqual([1, 4])
  })

  it('is empty once every rule is met, and on a column with no mode', () => {
    const met = makeCard({ custom_field_values: [{ field_definition: 1, value: '60000' }, { field_definition: 3, value: 'a' }, { field_definition: 4, value: 'b' }] })
    expect(cardEntryUnmetFieldIds(met, [col({ entry_requirements: col().entry_requirements!.slice(0, 2) })], lanes, ctx).size).toBe(0)
    expect(cardEntryUnmetFieldIds(makeCard(), [col({ entry_enforcement: null })], lanes, ctx).size).toBe(0)
    expect(cardEntryUnmetFieldIds(makeCard({ column: 99 }), [col()], lanes, ctx).size).toBe(0)
  })
})
