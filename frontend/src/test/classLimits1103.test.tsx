import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import {
  activeClassLimits, cardClass, classFieldOf, classLimitDraft, classLimitReading, classLimitRows, classLimitsFromDraft, classLimitsText,
  classLimitText, editClassLimit,
} from '../utils/classLimits'
import { placementVerdict, trippedLimitLabel, trippedLimitSentence, type LimitFlags } from '../utils/placementLimits'
import { computeDropForecast, forecastChipLabel, forecastFullLabel, forecastKey } from '../utils/dropForecast'
import {
  alsoSentences, isHardLimit, limitBlockedMessage, limitCounts, limitNextStep, toastBody, toastTitle, type LimitRefusal,
} from '../components/Board/moveBlockedMessages'
import { failureReason, isLimitFailure, moveBlockedFromError } from '../utils/moveFailure'
import { fieldSaveFailureReason } from '../utils/fieldSaveFailure'
import { activityLabel } from '../utils/cardTimelineLabels'
import { configurationValueText } from '../utils/columnSettings'
import CustomFieldEditRow from '../components/Card/CustomFieldEditRow'
import type { BoardFull, Card, Column, CustomFieldDefinition, Swimlane } from '../types'

const CLASS_FIELD = 7
const field = { id: CLASS_FIELD, uid: 'f7', name: 'Class', field_type: 'dropdown', choices: ['Expedite', 'Fixed date', 'Standard'], choice_colors: {}, help_text: '' } as unknown as CustomFieldDefinition

const column = (id: number, over: Partial<Column> = {}): Column =>
  ({ id, uid: `c${id}`, name: id === 1 ? 'Ideas' : 'Proposal', position: id, color: '#000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null, ...over }) as Column
const lane = { id: 1, uid: 's1', name: 'Acme', position: 0, color: '#000', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null } as unknown as Swimlane
const card = (id: number, col: number, cls?: string, over: Partial<Card> = {}): Card =>
  ({ id, uid: `k${id}`, column: col, swimlane: 1, title: 't', weight: 1, archived_at: null, custom_field_values: cls ? [{ field_definition: CLASS_FIELD, value: cls }] : [], ...over }) as Card

const limited = (limits: Record<string, number>, over: Partial<Column> = {}) => column(2, { class_wip_limits: { field: CLASS_FIELD, limits }, ...over })
const flags = (over: Partial<LimitFlags> = {}): LimitFlags =>
  ({ enforce_wip_limits: true, enforce_wip_hard: false, enforce_weight_limits: false, class_of_service_field: CLASS_FIELD, ...over })

describe('which class limits apply (#1103)', () => {
  it('reads limits written for the board\'s class field only', () => {
    expect([...activeClassLimits(limited({ Expedite: 1 }), CLASS_FIELD)]).toEqual([['Expedite', 1]])
    expect(activeClassLimits(limited({ Expedite: 1 }), 8).size).toBe(0)
  })
  it('gives none when an input is absent or malformed', () => {
    expect(activeClassLimits(limited({ Expedite: 1 }), null).size).toBe(0)
    expect(activeClassLimits(limited({ Expedite: 1 }), undefined).size).toBe(0)
    expect(activeClassLimits(column(2), CLASS_FIELD).size).toBe(0)
    expect(activeClassLimits(column(2, { class_wip_limits: null }), CLASS_FIELD).size).toBe(0)
    expect(activeClassLimits(column(2, { class_wip_limits: { field: CLASS_FIELD } as never }), CLASS_FIELD).size).toBe(0)
    expect(activeClassLimits(limited({ Expedite: 0, Standard: -1, 'Fixed date': 1.5 }), CLASS_FIELD).size).toBe(0)
  })
  it('reads a card\'s class, or "" for none', () => {
    expect(cardClass(card(1, 1, 'Expedite'), CLASS_FIELD)).toBe('Expedite')
    expect(cardClass(card(1, 1), CLASS_FIELD)).toBe('')
    expect(cardClass(card(1, 1, 'Expedite'), null)).toBe('')
    expect(cardClass({}, CLASS_FIELD)).toBe('')
  })
  it('names the class field only while it is a dropdown on the board', () => {
    expect(classFieldOf({ class_of_service_field: CLASS_FIELD, custom_field_definitions: [field] })).toBe(field)
    expect(classFieldOf({ class_of_service_field: CLASS_FIELD, custom_field_definitions: [{ ...field, field_type: 'text' }] })).toBeNull()
    expect(classFieldOf({ class_of_service_field: CLASS_FIELD })).toBeNull()
    expect(classFieldOf({ custom_field_definitions: [field] })).toBeNull()
    expect(classFieldOf(null)).toBeNull()
  })
  it('counts each limited class in choice order, active cards of this column only', () => {
    const rows = classLimitRows(limited({ Standard: 3, Expedite: 1, 'Fixed date': 1 }), field, [
      card(1, 2, 'Expedite'), card(2, 2, 'Expedite'), card(3, 2, 'Fixed date'), card(4, 1, 'Standard'),
      card(5, 2, 'Standard', { archived_at: '2026-12-01T00:00:00Z' }), card(6, 2),
    ])
    expect(rows.map((r) => [r.name, r.count, r.limit, r.state])).toEqual([['Expedite', 2, 1, 'over'], ['Fixed date', 1, 1, 'at'], ['Standard', 0, 3, 'under']])
    expect(rows.map((r) => classLimitReading(r))).toEqual(['Over WIP · 2/1', '1/1 · At limit', '0/3'])
    expect(classLimitRows(limited({ Expedite: 1 }), null, [])).toEqual([])
  })
  it('round-trips a draft; blank and 0 mean no limit', () => {
    const draft = (text: Record<string, string>, f: number | null = CLASS_FIELD) => ({ field: f, text })
    expect(classLimitDraft({ field: CLASS_FIELD, limits: { Expedite: 1 } })).toEqual(draft({ Expedite: '1' }))
    expect(classLimitDraft(null)).toEqual(draft({}, null))
    expect(classLimitsFromDraft(draft({ Expedite: '2', Standard: '', 'Fixed date': '0' }))).toEqual({ field: CLASS_FIELD, limits: { Expedite: 2 } })
    expect(classLimitsFromDraft(draft({ Expedite: '' }))).toBeNull()
    expect(classLimitsFromDraft(draft({ Expedite: '2' }, null))).toBeNull()
    // Order of typing never makes a draft look changed.
    expect(JSON.stringify(classLimitsFromDraft(draft({ Standard: '3', Expedite: '1' })))).toBe(JSON.stringify(classLimitsFromDraft(draft({ Expedite: '1', Standard: '3' }))))
  })
  it('keeps limits written for another field until a number is really typed over them', () => {
    const base = classLimitDraft({ field: 8, limits: { Gold: 2 } })
    expect(classLimitText(base, CLASS_FIELD, 'Gold')).toBe('')
    const typed = editClassLimit(base, base, CLASS_FIELD, 'Expedite', '1')
    expect(classLimitsFromDraft(typed)).toEqual({ field: CLASS_FIELD, limits: { Expedite: 1 } })
    expect(classLimitText(typed, CLASS_FIELD, 'Expedite')).toBe('1')
    expect(editClassLimit(typed, base, CLASS_FIELD, 'Expedite', '')).toBe(base)
  })
  it('lists limits as text', () => {
    expect(classLimitsText({ field: CLASS_FIELD, limits: { Expedite: 1, Standard: 3 } })).toBe('Expedite 1, Standard 3')
    expect(classLimitsText(null)).toBe('none')
    expect(configurationValueText('class_wip_limits', { field: CLASS_FIELD, limits: { Expedite: 1 } })).toBe('Expedite 1')
  })
})

describe('class limit prediction (#1103)', () => {
  const verdict = (over: { flags?: LimitFlags; target?: Column; cards?: Card[]; moved?: Card } = {}) => {
    const target = over.target ?? limited({ Expedite: 1 })
    const moved = over.moved ?? card(10, 1, 'Expedite')
    return placementVerdict({ flags: over.flags ?? flags(), columns: [column(1), target], cards: [moved, ...(over.cards ?? [card(11, 2, 'Expedite')])], card: moved, column: target, lane })
  }
  it('refuses a card whose class is full, in the column WIP mode', () => {
    expect(verdict()).toMatchObject([{ scope: 'class', kind: 'wip', mode: 'block', name: 'Proposal', className: 'Expedite', current: 1, limit: 1 }])
    expect(verdict({ flags: flags({ enforce_wip_hard: true }) })[0].mode).toBe('hard')
  })
  it('lets it through with enforcement off, another class, no class, room left, or inert limits', () => {
    expect(verdict({ flags: flags({ enforce_wip_limits: false }) })).toEqual([])
    expect(verdict({ moved: card(10, 1, 'Standard') })).toEqual([])
    expect(verdict({ moved: card(10, 1) })).toEqual([])
    expect(verdict({ cards: [card(11, 2, 'Standard')] })).toEqual([])
    expect(verdict({ flags: flags({ class_of_service_field: 8 }) })).toEqual([])
    expect(verdict({ flags: flags({ class_of_service_field: undefined }) })).toEqual([])
  })
  it('never refuses a move that stays in the column', () => {
    expect(verdict({ moved: card(10, 2, 'Expedite') })).toEqual([])
  })
  it('reports the column before the class', () => {
    expect(verdict({ target: limited({ Expedite: 1 }, { wip_limit: 1 }) }).map((t) => t.scope)).toEqual(['column', 'class'])
  })
  it('words the refusal by class, for the drag label, the chip and the live region', () => {
    const [t] = verdict()
    expect(trippedLimitSentence(t)).toBe('Column "Proposal" is at its Expedite limit (1/1), admins can override.')
    expect(trippedLimitLabel(t)).toBe('Expedite limit 1/1 · Proposal')
    expect(forecastChipLabel(t, true)).toBe('Expedite 1/1')
    expect(forecastChipLabel({ ...t, className: 'A class with a very long name' }, true)).toBe('Class 1/1')
    expect(forecastFullLabel(t, false)).toBe('Will refuse: Expedite limit 1/1 · Proposal')
  })
  it('reaches the drop forecast from the board alone', () => {
    const target = limited({ Expedite: 1 })
    const board = { ...flags(), columns: [column(1), target], cards: [card(10, 1, 'Expedite'), card(11, 2, 'Expedite')], custom_field_definitions: [field] }
    expect(computeDropForecast(board as unknown as BoardFull, 10, board.columns, [lane]).get(forecastKey(2, 1))?.scope).toBe('class')
  })
})

const soft = { code: 'class_wip_limit_exceeded', column_name: 'Proposal', class_name: 'Expedite', current_count: 1, wip_limit: 1 } as LimitRefusal
const hard = { ...soft, code: 'class_wip_hard_blocked' } as LimitRefusal
const refused = (data: unknown) => Object.assign(new Error('409'), { isAxiosError: true, response: { status: 409, data } })

describe('class refusal copy (#1103)', () => {
  it('titles and explains it', () => {
    expect(toastTitle(soft)).toBe('Class limit reached')
    expect(toastTitle(hard)).toBe('Class at capacity — no exceptions')
    expect(toastBody(soft)).toBe('"Proposal" is at its Expedite limit of 1 card (1 active).')
    expect(toastBody({ ...soft, wip_limit: 2, current_count: 2 } as LimitRefusal)).toBe('"Proposal" is at its Expedite limit of 2 cards (2 active).')
    expect(limitCounts(soft)).toBe('Expedite limit 1 card, 1 active.')
    expect(isHardLimit(hard.code)).toBe(true)
    expect(isHardLimit(soft.code)).toBe(false)
  })
  it('asks for a card of that class to move, never just any card', () => {
    const move = 'ove a card with class "Expedite" out of "Proposal"'
    expect(limitNextStep(soft)).toBe(`M${move} first, or ask a board admin to raise the limit.`)
    expect(limitNextStep(soft, undefined, true)).toBe(`M${move} first, or raise the limit in Column settings.`)
    expect(limitNextStep(soft, { kind: 'none' })).toBe(`M${move} first, or ask a board admin to move it anyway.`)
    expect(limitNextStep(soft, { kind: 'admin' })).toBeNull()
    expect(limitNextStep(hard, { kind: 'admin' })).toBe(`To unblock, m${move}, or raise the limit in Column settings.`)
    expect(limitNextStep(hard, { kind: 'none' })).toBe(`To unblock, m${move}, or ask an admin to raise the class limit.`)
    expect(limitNextStep(hard, undefined, true)).toBe(`To unblock, m${move}, or raise the limit in Column settings.`)
  })
  it('names it for create, restore, bulk moves and the server\'s `also`', () => {
    expect(limitBlockedMessage(refused(soft))).toMatch(/^Class limit reached: "Proposal" is at its Expedite limit of 1 card \(1 active\)\. Move a card with class/)
    expect(failureReason(refused(soft))).toBe('"Proposal" is at its Expedite limit')
    expect(isLimitFailure(refused(hard))).toBe(true)
    expect(moveBlockedFromError(refused(soft))).toEqual(soft)
    expect(alsoSentences([soft])).toEqual(['"Proposal" is at its Expedite limit of 1 card (1 active).'])
  })
  it('explains a refused field save in words, never as the raw code', () => {
    expect(fieldSaveFailureReason(refused(soft))).toMatch(/^Class limit reached/)
    expect(fieldSaveFailureReason(refused(hard))).toMatch(/ask an admin to raise the class limit\.$/)
    expect(fieldSaveFailureReason(refused(hard), 'card', true)).toMatch(/or raise the limit in Column settings\.$/)
  })
  it('reads as "class" in card history', () => {
    expect(activityLabel('override_used', { from_value: 'admin', to_value: 'wip,class_wip' })).toBe('WIP and class limits overridden (admin override)')
    expect(activityLabel('override_used', { from_value: 'admin', to_value: 'class_wip' })).toBe('Class limit overridden (admin override)')
  })
})

describe('a class change refused in the card (#1103)', () => {
  beforeEach(() => { vi.clearAllMocks() })
  const pick = async (name: string) => {
    await userEvent.click(screen.getByRole('button', { name: /Standard|Class/ }))
    await userEvent.click(await screen.findByRole('menuitem', { name }))
  }
  it('says why under the field, offers no override, and clears on the next save', async () => {
    const onSave = vi.fn().mockRejectedValueOnce(refused(soft)).mockResolvedValue(undefined)
    render(<CustomFieldEditRow definition={field} value="Standard" disabled={false} onSave={onSave} />)
    await pick('Expedite')
    expect(await screen.findByTestId('field-limit-reason')).toHaveTextContent('Class limit reached: "Proposal" is at its Expedite limit of 1 card (1 active).')
    expect(screen.queryByRole('button', { name: /anyway/i })).toBeNull()
    // The card is still Standard, so the field says so.
    expect(screen.getByRole('button', { name: 'Standard, Class' })).toBeInTheDocument()
    await pick('Fixed date')
    await waitFor(() => expect(screen.queryByTestId('field-limit-reason')).toBeNull())
  })
  it('points an admin at the setting, not at an admin', async () => {
    const onSave = vi.fn().mockRejectedValue(refused(hard))
    render(<CustomFieldEditRow definition={field} value="Standard" disabled={false} onSave={onSave} isAdmin />)
    await pick('Expedite')
    expect(await screen.findByTestId('field-limit-reason')).toHaveTextContent(/or raise the limit in Column settings\.$/)
  })
  it('shows no reason for any other failure', async () => {
    const onSave = vi.fn().mockRejectedValue(new Error('network'))
    render(<CustomFieldEditRow definition={field} value="Standard" disabled={false} onSave={onSave} />)
    await pick('Expedite')
    await waitFor(() => expect(onSave).toHaveBeenCalled())
    expect(screen.queryByTestId('field-limit-reason')).toBeNull()
  })
})
