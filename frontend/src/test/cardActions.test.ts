import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AxiosError, AxiosHeaders } from 'axios'
import {
  MOVES_PAUSED_REASON, reorderChoices,
  DEMO_BLOCK_REASON, MAINTENANCE_REASON, MOVE_ASSIGNED_REASON, OWNER_ONLY_REASON, PALETTE_COMMAND_LABELS, SELECT_ONE_REASON,
  REFUSAL_CLAUSE, archiveCards, assignCards, cardActionEntries, cardRefusal, partitionRefused, cardIdFromElement, cardLink, cardTargetSummary,
  contextMenuTargetIds, focusedCardFaceId, moveCardsToColumn, paletteCardActions, resolveCardTarget, setCardsPriority, successMessage,
  type CardActionContext,
} from '../utils/cardActions'
import { DEMO_CARD_FOOTER_NOTE } from '../constants/demoCopy'
import type { Card, Column } from '../types'

vi.mock('../api/cards', () => ({ moveCard: vi.fn(), updateCard: vi.fn(), archiveCard: vi.fn() }))
import { archiveCard, moveCard, updateCard } from '../api/cards'

// Shared card-action rules for the context menu and the ⌘K palette (#2059).

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'u1', column: 10, swimlane: 20, title: 'Fix payout rounding',
    description: '', priority: 'low', assignee: null, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    created_at: '', updated_at: '', last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0,
    is_stale: false, archived_at: null, version: 1, custom_field_values: [], blocker_count: 0,
    external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}
const column: Column = { id: 11, uid: 'c', name: 'Doing', position: 1, color: '#000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }
const member: CardActionContext = { role: 'member', currentUserId: 1, isModerator: false, demoMode: false, maintenanceBlocked: false }
const byId = (cards: Card[], ctx: CardActionContext) => Object.fromEntries(cardActionEntries(cards, ctx).map((e) => [e.id, e]))

function httpError(status: number, data: unknown = {}) {
  return new AxiosError('x', 'ERR', undefined, undefined, { status, data, statusText: '', headers: {}, config: { headers: new AxiosHeaders() } })
}

describe('target resolution', () => {
  it('prefers the open sheet, then the focused card, then the selection, else none', () => {
    expect(resolveCardTarget({ openCardId: 3, focusedCardId: 4, selectedIds: [5] })).toEqual({ cardIds: [3], source: 'open' })
    expect(resolveCardTarget({ openCardId: null, focusedCardId: 4, selectedIds: [5] })).toEqual({ cardIds: [4], source: 'focused' })
    expect(resolveCardTarget({ openCardId: null, focusedCardId: null, selectedIds: new Set([5, 6]) })).toEqual({ cardIds: [5, 6], source: 'selection' })
    expect(resolveCardTarget({ openCardId: undefined, focusedCardId: undefined, selectedIds: [] })).toBeNull()
  })

  it('a card inside the selection targets the selection; outside, only itself', () => {
    expect(contextMenuTargetIds(2, new Set([1, 2, 3]))).toEqual([1, 2, 3])
    expect(contextMenuTargetIds(9, new Set([1, 2]))).toEqual([9])
  })

  it('counts only the card face itself as focused, never a control inside it', () => {
    const face = document.createElement('div')
    face.setAttribute('data-card-id', '42')
    const checkbox = document.createElement('div')
    checkbox.setAttribute('role', 'checkbox')
    face.appendChild(checkbox)
    expect(focusedCardFaceId(face)).toBe(42)
    expect(focusedCardFaceId(checkbox)).toBeNull()
    expect(focusedCardFaceId(null)).toBeNull()
  })

  it('reads the card id off any element inside a card face', () => {
    const face = document.createElement('div')
    face.setAttribute('data-card-id', '42')
    const inner = document.createElement('span')
    face.appendChild(inner)
    expect(cardIdFromElement(inner)).toBe(42)
    expect(cardIdFromElement(document.body)).toBeNull()
    expect(cardIdFromElement(null)).toBeNull()
  })
})

describe('cardActionEntries', () => {
  it('a member on their own card may do everything', () => {
    const e = byId([makeCard()], member)
    expect(Object.values(e).every((x) => x.enabled)).toBe(true)
    expect(e.block.label).toBe('Block card…')
  })

  it('offers Summary for one card and asks for a single card otherwise (#2358)', () => {
    expect(byId([makeCard()], member).summary).toMatchObject({ label: 'Summary', enabled: true })
    expect(byId([makeCard({ id: 1 }), makeCard({ id: 2 })], member).summary).toMatchObject({ enabled: false, reason: SELECT_ONE_REASON })
  })

  it('is state-aware: a manually blocked card offers Unblock card', () => {
    const e = byId([makeCard({ blocked_at: '2026-10-01T00:00:00Z' })], member)
    expect(e.unblock).toMatchObject({ label: 'Unblock card', enabled: true })
    expect(e.block).toBeUndefined()
  })

  it('viewers and collaborators read the reason, Open and Copy link stay enabled', () => {
    const v = byId([makeCard()], { ...member, role: 'viewer' })
    expect(v.open.enabled && v['copy-link'].enabled).toBe(true)
    expect(v.block).toMatchObject({ enabled: false, reason: "Viewers can't block cards" })
    expect(v.priority.reason).toBe("Viewers can't change the priority of cards")
    const c = byId([makeCard()], { ...member, role: 'collaborator' })
    expect(c.move.reason).toBe("Collaborators can't move cards")
  })

  it('offline pauses Move only, with the paused reason (#2325)', () => {
    const e = byId([makeCard()], { ...member, movesPaused: true })
    expect(e.move.enabled).toBe(false)
    expect(e.move.reason).toBe(MOVES_PAUSED_REASON)
    for (const id of ['assign', 'priority', 'archive']) expect(e[id].enabled).toBe(true)
    // A role or maintenance gate still names its own reason first.
    expect(byId([makeCard()], { ...member, role: 'viewer', movesPaused: true }).move.reason).toBe("Viewers can't move cards")
  })

  it('reorderChoices lists only the steps that exist (#2327)', () => {
    expect(reorderChoices(null)).toEqual([])
    expect(reorderChoices({ earlier: null, later: null })).toEqual([])
    expect(reorderChoices({ earlier: 0, later: 3 }).map((c) => [c.label, c.value])).toEqual([
      ['Move earlier in this cell', 'earlier'],
      ['Move later in this cell', 'later'],
    ])
    expect(reorderChoices({ earlier: null, later: 2 }).map((c) => c.value)).toEqual(['later'])
  })

  it('maintenance mode disables every write with its own reason', () => {
    const e = byId([makeCard()], { ...member, role: 'admin', maintenanceBlocked: true })
    for (const id of ['move', 'assign', 'priority', 'block', 'archive', 'delete']) expect(e[id].reason).toBe(MAINTENANCE_REASON)
    expect(e.open.enabled).toBe(true)
  })

  it('the hosted demo withholds block, archive and delete with the demo lead', () => {
    const e = byId([makeCard()], { ...member, demoMode: true })
    expect(e.block.reason).toBe(DEMO_BLOCK_REASON)
    expect(e.archive.reason).toBe(DEMO_CARD_FOOTER_NOTE)
    expect(e.delete.reason).toBe(DEMO_CARD_FOOTER_NOTE)
    expect(e.move.enabled && e.priority.enabled).toBe(true)
    // The demo widens reassigning cards others created (CardDetail's carve-out).
    expect(byId([makeCard({ created_by: { id: 9, username: 'z', display_name: 'Z', avatar_url: '' } })], { ...member, demoMode: true }).assign.enabled).toBe(true)
  })

  it('ownership: disabled only when every creator is known and none is the user', () => {
    const other = makeCard({ created_by: { id: 9, username: 'z', display_name: 'Z', avatar_url: '' } })
    const e = byId([other], member)
    expect(e.archive.reason).toBe(OWNER_ONLY_REASON)
    expect(e.delete.reason).toBe(OWNER_ONLY_REASON)
    expect(e.block.reason).toBe(OWNER_ONLY_REASON)
    expect(e.assign.reason).toBe(OWNER_ONLY_REASON)
    expect(e.priority.reason).toBe(OWNER_ONLY_REASON)
    // Move: refused only for a card assigned to someone else that the user did not create.
    expect(e.move.enabled).toBe(true)
    const assignedElsewhere = makeCard({ created_by: { id: 9, username: 'z', display_name: 'Z', avatar_url: '' }, assignee: { id: 8, username: 'y', display_name: 'Y', avatar_url: '' } })
    expect(byId([assignedElsewhere], member).move.reason).toBe(MOVE_ASSIGNED_REASON)
    expect(byId([assignedElsewhere], { ...member, currentUserId: 8 }).move.enabled).toBe(true)
    expect(byId([assignedElsewhere], { ...member, isModerator: true }).move.enabled).toBe(true)
    expect(byId([assignedElsewhere, makeCard({ id: 2 })], member).move.enabled).toBe(true)
    // Unknown creator: leave enabled, the server decides.
    expect(byId([makeCard({ created_by: null })], member).archive.enabled).toBe(true)
    // …except Block / Unblock, which open the sheet's form and must match
    // CardDetail's canBlock exactly (known owner, or moderator/admin).
    expect(byId([makeCard({ created_by: null })], member).block.reason).toBe(OWNER_ONLY_REASON)
    expect(byId([makeCard()], { ...member, currentUserId: null }).block.reason).toBe(OWNER_ONLY_REASON)
    expect(byId([makeCard({ created_by: null })], { ...member, isModerator: true }).block.enabled).toBe(true)
    expect(byId([makeCard({ created_by: null, blocked_at: '2026-10-01T00:00:00Z' })], member).unblock.reason).toBe(OWNER_ONLY_REASON)
    // A moderator or admin may act on others' cards.
    expect(byId([other], { ...member, isModerator: true }).delete.enabled).toBe(true)
    expect(byId([other], { ...member, role: 'admin' }).archive.enabled).toBe(true)
    // Mixed set: one own card is enough; the rest report as partial failure.
    expect(byId([other, makeCard({ id: 2 })], member).archive.enabled).toBe(true)
  })

  it('several cards: single-card items say "Select one card"', () => {
    const e = byId([makeCard(), makeCard({ id: 2 })], member)
    expect(e.open.reason).toBe(SELECT_ONE_REASON)
    expect(e['copy-link'].reason).toBe(SELECT_ONE_REASON)
    expect(e.block.reason).toBe(SELECT_ONE_REASON)
    expect(e.move.enabled).toBe(true)
  })
})

describe('palette commands', () => {
  it('has no Open and no Delete, names the card, and puts block first', () => {
    const info = { cardIds: [1], source: 'focused' as const, summary: 'x', actions: cardActionEntries([makeCard()], member) }
    const labels = paletteCardActions(info).map((a) => a.label)
    expect(labels).toEqual(['Block card…', 'Move card to…', 'Assign card to…', 'Set priority…', 'Copy link to card', 'Archive card'])
    expect(labels.every((l) => PALETTE_COMMAND_LABELS.includes(l))).toBe(true)
  })

  it('summarizes the target, with block state', () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-04T05:00:00Z'))
    try {
      expect(cardTargetSummary([makeCard({ blocked_at: '2026-10-01T00:00:00Z' })], 'open')).toBe('Fix payout rounding · Blocked 3d')
    } finally {
      vi.useRealTimers()
    }
    expect(cardTargetSummary([makeCard()], 'focused')).toBe('Fix payout rounding')
    expect(cardTargetSummary([makeCard(), makeCard({ id: 2 })], 'selection')).toBe('2 selected cards')
    expect(cardTargetSummary([makeCard(), makeCard({ id: 2 })], 'result')).toBe('2 cards')
  })

  it('links to the board with ?card=', () => {
    expect(cardLink(5, 9, 'https://kanban.example')).toBe('https://kanban.example/boards/5?card=9')
  })
})

describe('writes over a target set (§ Bulk operations wording)', () => {
  beforeEach(() => { vi.clearAllMocks() })
  afterEach(() => { vi.clearAllMocks() })

  it('sends nothing while moves are paused, even from an already-open control (#2325)', async () => {
    const r = await moveCardsToColumn(1, [makeCard(), makeCard({ id: 2 })], column, { ...member, movesPaused: true })
    expect(moveCard).not.toHaveBeenCalled()
    expect(r.done).toHaveLength(0)
    expect(r.failureMessage).toBe('2 of 2 cards could not be moved — moves are paused while the board is offline.')
  })

  it('moves serially and names a single cause', async () => {
    vi.mocked(moveCard)
      .mockResolvedValueOnce({ card: makeCard({ column: 11 }) } as never)
      .mockRejectedValueOnce(httpError(409, { code: 'wip_limit_exceeded' }))
    const r = await moveCardsToColumn(1, [makeCard(), makeCard({ id: 2 })], column)
    expect(moveCard).toHaveBeenNthCalledWith(1, 1, 1, { column_id: 11, swimlane_id: 20, position: 9999 })
    expect(r.done).toHaveLength(1)
    expect(r.failureMessage).toBe('1 of 2 cards could not be moved — a column limit was reached.')
  })

  const full = (lane: string, code = 'swimlane_wip_limit_exceeded') => httpError(409, { code, swimlane_name: lane, current_count: 2, wip_limit: 2 })
  const lanes = { swimlanes: [{ name: 'East' }, { name: 'West' }, { name: 'North' }] }

  it('names the one column that refused, with the next step for the role (#3262)', async () => {
    vi.mocked(moveCard).mockRejectedValue(httpError(409, { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 3, wip_limit: 3 }))
    expect((await moveCardsToColumn(1, [makeCard(), makeCard({ id: 2 })], column, member)).failureMessage)
      .toBe('2 of 2 cards could not be moved — "Doing" is at its limit. Move a card out of "Doing" first, or ask a board admin to raise the limit.')
    expect((await moveCardsToColumn(1, [makeCard()], column, { ...member, role: 'admin' })).failureMessage)
      .toBe('1 of 1 card could not be moved — "Doing" is at its limit. Move a card out of "Doing" first, or raise the limit in Column settings.')
  })

  it('names the first swimlane in board order and counts the others (#3262)', async () => {
    vi.mocked(moveCard).mockRejectedValueOnce(full('North')).mockRejectedValueOnce(full('West'))
    expect((await moveCardsToColumn(1, [makeCard(), makeCard({ id: 2 })], column, { ...member, ...lanes })).failureMessage)
      .toBe('2 of 2 cards could not be moved — swimlane "West" and 1 other swimlane are at their limit. Make room in each first, or ask a board admin to raise the limits.')
    vi.mocked(moveCard).mockRejectedValueOnce(full('East', 'swimlane_wip_hard_blocked')).mockRejectedValueOnce(full('West')).mockRejectedValueOnce(full('North'))
    expect((await moveCardsToColumn(1, [1, 2, 3].map((id) => makeCard({ id })), column, { ...member, ...lanes, role: 'site_admin' })).failureMessage)
      .toBe('3 of 3 cards could not be moved — swimlane "East" and 2 other swimlanes are at their limit. To unblock, make room in each, or raise the limits in Edit swimlane.')
  })

  it('keeps the limit next step after the held sentence (#3262)', async () => {
    vi.mocked(moveCard)
      .mockRejectedValueOnce(httpError(409, { code: 'entry_requirements_unmet', column_name: 'Done', unmet: [], also: [] }))
      .mockRejectedValueOnce(httpError(409, { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 3, wip_limit: 3 }))
    expect((await moveCardsToColumn(1, [makeCard(), makeCard({ id: 2 })], column, member)).failureMessage)
      .toBe(`0 moved, 1 held at ${column.name}: entry requirements not met. 1 of 2 cards could not be moved — "Doing" is at its limit. Move a card out of "Doing" first, or ask a board admin to raise the limit.`)
  })

  it('keeps the generic wording when it cannot say which refused (#3262)', async () => {
    // No board order for the lanes.
    vi.mocked(moveCard).mockRejectedValueOnce(full('North')).mockRejectedValueOnce(full('West'))
    expect((await moveCardsToColumn(1, [makeCard(), makeCard({ id: 2 })], column, member)).failureMessage)
      .toBe('2 of 2 cards could not be moved — a swimlane limit was reached.')
    // A column and a swimlane: two different causes.
    vi.mocked(moveCard).mockRejectedValueOnce(full('West')).mockRejectedValueOnce(httpError(409, { code: 'wip_limit_exceeded', column_name: 'Doing' }))
    expect((await moveCardsToColumn(1, [makeCard(), makeCard({ id: 2 })], column, { ...member, ...lanes })).failureMessage)
      .toBe('2 of 2 cards could not be moved — for more than one reason.')
  })

  it('a server 403 on move names the move clause, and mixed with a client skip stays one reason', async () => {
    vi.mocked(moveCard).mockRejectedValue(httpError(403))
    expect((await moveCardsToColumn(1, [makeCard()], column)).failureMessage)
      .toBe('1 of 1 card could not be moved — a card assigned to someone else can only be moved by its creator, its assignee or a board admin.')
    const mine = makeCard({ id: 1, created_by: { id: 1, username: 'u', display_name: 'U', avatar_url: '' } })
    const theirs = makeCard({
      id: 2, created_by: { id: 9, username: 'o', display_name: 'O', avatar_url: '' },
      assignee: { id: 8, username: 'a', display_name: 'A', avatar_url: '' } as never,
    })
    const r = await moveCardsToColumn(1, [mine, theirs], column, member)
    expect(moveCard).toHaveBeenCalledTimes(2)
    expect(r.failureMessage)
      .toBe('2 of 2 cards could not be moved — a card assigned to someone else can only be moved by its creator, its assignee or a board admin.')
  })

  it('assigns and sets priority with Promise.allSettled', async () => {
    vi.mocked(updateCard).mockResolvedValue(makeCard() as never)
    expect((await assignCards(1, [makeCard()], null)).failureMessage).toBeNull()
    expect(updateCard).toHaveBeenCalledWith(1, 1, { assignee_id: null })
    vi.mocked(updateCard).mockRejectedValueOnce(httpError(404))
    expect((await assignCards(1, [makeCard()], null)).failureMessage).toBe('1 of 1 card could not be unassigned — not found.')
    vi.mocked(updateCard).mockRejectedValueOnce(httpError(403)).mockRejectedValueOnce(httpError(404))
    expect((await setCardsPriority(1, [makeCard(), makeCard({ id: 2 })], 'high')).failureMessage)
      .toBe('2 of 2 cards could not be updated — for more than one reason.')
    vi.mocked(updateCard).mockRejectedValueOnce(httpError(403))
    expect((await setCardsPriority(1, [makeCard()], 'high')).failureMessage)
      .toBe('1 of 1 card could not be updated — you can only edit cards you created.')
  })

  it('archive uses the creator-only 403 wording', async () => {
    vi.mocked(archiveCard).mockRejectedValue(httpError(403))
    expect((await archiveCards(1, [makeCard()])).failureMessage)
      .toBe('1 of 1 card could not be archived — you can only archive cards you created.')
  })

  it('success lines', () => {
    const one = [makeCard()]
    const two = [makeCard(), makeCard({ id: 2 })]
    expect(successMessage('move', one, 'Doing')).toBe('Moved “Fix payout rounding” to Doing.')
    expect(successMessage('assign', two, 'Alice')).toBe('Assigned 2 cards to Alice.')
    expect(successMessage('assign', one)).toBe('Unassigned “Fix payout rounding”.')
    expect(successMessage('priority', one, 'high')).toBe('Set “Fix payout rounding” to high priority.')
    expect(successMessage('archive', two)).toBe('Archived 2 cards.')
    expect(successMessage('copy-link', one)).toBe('Link copied to the clipboard.')
    expect(successMessage('delete', one)).toBe('Deleted “Fix payout rounding”.')
    expect(successMessage('open', one)).toBe('')
  })
})


describe('cardRefusal (#2173)', () => {
  const other = makeCard({ id: 2, created_by: { id: 9, username: 'z', display_name: 'Z', avatar_url: '' } })
  const assignedElsewhere = makeCard({ id: 3, created_by: other.created_by, assignee: { id: 8, username: 'y', display_name: 'Y', avatar_url: '' } })
  const actions = ['assign', 'priority', 'archive', 'delete'] as const

  it('refuses ownership-gated actions on a card someone else created, with the shared clause', () => {
    for (const a of actions) {
      expect(cardRefusal(other, a, member)).toBe(REFUSAL_CLAUSE[a])
      expect(cardRefusal(makeCard(), a, member)).toBeUndefined() // own card
    }
  })

  it('Move is refused only for a card assigned to someone else that the user did not create', () => {
    expect(cardRefusal(other, 'move', member)).toBeUndefined() // unassigned
    expect(cardRefusal(assignedElsewhere, 'move', member)).toBe(REFUSAL_CLAUSE.move)
    expect(cardRefusal(assignedElsewhere, 'move', { ...member, currentUserId: 8 })).toBeUndefined() // the assignee
  })

  it('moderators and admins are never refused; the demo visitor widens everything but delete', () => {
    for (const a of [...actions, 'move' as const]) {
      expect(cardRefusal(assignedElsewhere, a, { ...member, isModerator: true })).toBeUndefined()
      expect(cardRefusal(assignedElsewhere, a, { ...member, role: 'admin' })).toBeUndefined()
      expect(cardRefusal(assignedElsewhere, a, { ...member, role: 'site_admin' })).toBeUndefined()
    }
    const demo = { ...member, demoMode: true }
    expect(cardRefusal(other, 'assign', demo)).toBeUndefined()
    expect(cardRefusal(other, 'archive', demo)).toBeUndefined()
    expect(cardRefusal(other, 'delete', demo)).toBe(REFUSAL_CLAUSE.delete)
  })

  it('stays lenient: an unknown creator or current user is left to the server', () => {
    for (const a of [...actions, 'move' as const]) {
      expect(cardRefusal(makeCard({ created_by: null, assignee: other.created_by }), a, member)).toBeUndefined()
      expect(cardRefusal(assignedElsewhere, a, { ...member, currentUserId: null })).toBeUndefined()
    }
  })

  it('cardActionEntries is exactly "every card refuses" (parity)', () => {
    const sets = [[other], [other, makeCard({ id: 4 })], [other, assignedElsewhere], [assignedElsewhere], [makeCard({ created_by: null })], []]
    const ctxs = [member, { ...member, isModerator: true }, { ...member, demoMode: true }, { ...member, currentUserId: null }, { ...member, role: 'admin' as const }]
    const reasonFor = (a: string) => (a === 'move' ? MOVE_ASSIGNED_REASON : OWNER_ONLY_REASON)
    for (const cards of sets) for (const ctx of ctxs) {
      const e = byId(cards, ctx)
      for (const a of [...actions, 'move' as const]) {
        const every = cards.every((c) => cardRefusal(c, a, ctx) !== undefined)
        if (ctx.demoMode && (a === 'archive' || a === 'delete')) continue // demo note wins
        expect(e[a].enabled, `${a} ${JSON.stringify(ctx)} ${cards.length}`).toBe(!every)
        if (every) expect(e[a].reason).toBe(reasonFor(a))
      }
    }
  })

  it('partitionRefused sends everything when there is no context', () => {
    expect(partitionRefused([other], 'archive', undefined)).toEqual({ sendable: [other], refused: 0, clause: undefined })
    const p = partitionRefused([other, makeCard({ id: 4 })], 'archive', member)
    expect(p.sendable.map((c) => c.id)).toEqual([4])
    expect(p.refused).toBe(1)
    expect(p.clause).toBe(REFUSAL_CLAUSE.archive)
  })

  it('executors skip refused cards, count them failed and name the cause', async () => {
    vi.mocked(updateCard).mockReset().mockResolvedValue(makeCard({ id: 4 }))
    const r = await assignCards(1, [other, makeCard({ id: 4 })], 5, member)
    expect(updateCard).toHaveBeenCalledTimes(1)
    expect(r.failed).toBe(1)
    expect(r.failureMessage).toBe('1 of 2 cards could not be assigned — you can only assign cards you created.')
  })
})
