import userEvent from '@testing-library/user-event'
import { flagsWrapper } from './instanceFlagsWrapper'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import { ToastContext } from '../contexts/useToast'
import type { Card, BoardFull } from '../types'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { ALL_SECTIONS_ON } from '../components/Board/cardSections'
import { getChecklist, getCardExtensions, getCardRelations, getCardTimeline, updateCardExtension } from '../api/cards'

// #2905 W2: the empty sections' add actions (the phone bar's Add list; the "Add to this card" row
// itself is #3305's), "Hidden on this board" and extension `group` placement, rendered in the
// real CardDetail with empty section reads.
const phone = vi.hoisted(() => ({ on: true }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on, useIsStackedRail: () => false }))
vi.mock('../api/cards', () => ({
  // Time per stage (#2905): the Progress section reads the card's movements on mount.
  getCardMovements: vi.fn().mockResolvedValue([]),
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  getCardExtensions: vi.fn().mockResolvedValue({ sections: [] }),
  updateCardExtension: vi.fn(),
  blockCard: vi.fn(),
  unblockCard: vi.fn(),
  getCardBlocks: vi.fn().mockResolvedValue([]),
  getCardParent: vi.fn().mockResolvedValue(null),
  getParentBoards: vi.fn().mockResolvedValue([]),
  deleteCard: vi.fn(),
  archiveCard: vi.fn(),
  getCardComments: vi.fn().mockResolvedValue([]),
  getCardTimeline: vi.fn().mockResolvedValue({ count: 0, next: null, previous: null, results: [] }),
  addCardComment: vi.fn(),
  deleteComment: vi.fn(),
  updateCard: vi.fn(),
  getCardAttachments: vi.fn().mockResolvedValue([]),
  getCardReferences: vi.fn().mockResolvedValue([]),
  uploadCardAttachment: vi.fn(),
  deleteCardAttachment: vi.fn(),
  updateCardAttachment: vi.fn(),
  getChecklist: vi.fn().mockResolvedValue([]),
  addChecklistItem: vi.fn(),
  updateChecklistItem: vi.fn(),
  deleteChecklistItem: vi.fn(),
  getCardRelations: vi.fn().mockResolvedValue([]),
  addCardRelation: vi.fn(),
  deleteCardRelation: vi.fn(),
  searchCards: vi.fn().mockResolvedValue([]),
  getCardChildren: vi.fn().mockResolvedValue({ results: [], hidden_count: 0 }),
  getChildBoardOptions: vi.fn().mockResolvedValue({ fixed_board: null, default: null, can_set_default: false, boards: [] }),
  getChildCandidates: vi.fn().mockResolvedValue([]),
}))
vi.mock('../api/boards', () => ({ createLabel: vi.fn() }))

const user = { id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane', last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe', is_site_admin: false, must_change_password: false, must_change_username: false }

const card = {
  id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Test Card', description: '',
  priority: 'medium', assignee: null, labels: [], due_date: null, weight: 1, position: 0,
  created_by: { id: 1, username: 'user1', display_name: 'User 1', avatar_url: '' },
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z', last_moved_at: null,
  attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null,
  version: 1, custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false,
  blocked_at: null, blocked_reason: '', next_action: '',
} as unknown as Card

const board = {
  id: 1, uid: 'boarduid0001', name: 'Test Board', description: '', group: null, group_name: null,
  cards_can_have_children: true, default_child_board: null, parent_name_singular: '', parent_name_plural: '',
  columns: [{ id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null }],
  swimlanes: [{ id: 20, uid: 'laneuid00001', name: 'Customer A', position: 0, color: '#6B7280' }],
  cards: [], labels: [], members: [{ id: 1, user, role: 'admin', is_moderator: false, joined_at: '' }],
  custom_field_definitions: [], swimlane_custom_field_definitions: [], allowed_priorities: [],
  current_user_role: 'admin', owner: { id: 1, username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' },
  capabilities: { movement_export: false },
} as unknown as BoardFull

beforeEach(() => {
  vi.clearAllMocks()
  rememberCardDetailTab('details')
  phone.on = true
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 })
})

const withRole = (role: string, over: Record<string, unknown> = {}) => ({ ...board, current_user_role: role, ...over }) as unknown as BoardFull
const renderCard = async (props: Record<string, unknown> = {}, wrapper?: ReturnType<typeof flagsWrapper>) => {
  render(<CardDetail card={card} board={board} currentUser={user as never} onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} {...props} />, wrapper ? { wrapper } : undefined)
  await act(async () => {})
  await act(async () => {})
}
// The phone bar's Add opens the list; with nothing to add there is no Add button.
const openAdd = async () => {
  const bar = screen.queryByTestId('card-phone-bar')
  const add = bar ? within(bar).queryByRole('button', { name: 'Add' }) : null
  if (!add) return null
  await userEvent.click(add)
  return within(bar as HTMLElement).getByRole('group', { name: 'Add to this card' })
}
const addButtons = async () => {
  const list = await openAdd()
  return list ? within(list).getAllByRole('button').map((b) => b.textContent) : []
}
const clickAdd = async (name: string) => {
  const list = await openAdd()
  await userEvent.click(within(list as HTMLElement).getByRole('button', { name }))
}

describe('Add actions in CardDetail, via the phone bar (#2905)', () => {
  it('offers every empty section to an editor', async () => {
    await renderCard()
    expect(await addButtons()).toEqual(['Checklist', 'Link', 'File or image', 'Related card'])
  })

  it('offers nothing to a viewer, and renders no desktop row of its own (#3305 owns it)', async () => {
    await renderCard({ board: withRole('viewer') })
    expect(screen.queryByRole('group', { name: 'Add to this card' })).not.toBeInTheDocument()
    expect(await addButtons()).toEqual([])
  })

  it('hides Link, File or image and Related card in demo mode', async () => {
    await renderCard({}, flagsWrapper({ demo_mode: true }))
    expect(await addButtons()).toEqual(['Checklist'])
  })

  it('hides File or image when uploads are off', async () => {
    await renderCard({ currentUser: { ...user, uploads_enabled: false } })
    expect(await addButtons()).toEqual(['Checklist', 'Link', 'Related card'])
  })

  it('never offers a checklist whose read failed', async () => {
    vi.mocked(getChecklist).mockRejectedValueOnce(new Error('down'))
    await renderCard()
    expect(await addButtons()).not.toContain('Checklist')
  })

  it('offers Checklist again once a refresh reads the list after a failed read', async () => {
    vi.mocked(getChecklist).mockRejectedValueOnce(new Error('down'))
    const props = { card, board, currentUser: user as never, onClose: vi.fn(), onDeleted: vi.fn(), onUpdated: vi.fn(), onArchived: vi.fn() }
    const { rerender } = render(<CardDetail {...props} refreshSignal={0} />)
    await act(async () => {})
    expect(await addButtons()).not.toContain('Checklist')
    // Close the list the check above opened, so the next check opens it fresh.
    await userEvent.click(within(screen.getByTestId('card-phone-bar')).getByRole('button', { name: 'Add' }))
    rerender(<CardDetail {...props} refreshSignal={1} />)
    await act(async () => {})
    await act(async () => {})
    expect(await addButtons()).toContain('Checklist')
  })

  it('drops the Checklist button once the card has items, and skips a switched-off section', async () => {
    vi.mocked(getChecklist).mockResolvedValueOnce([{ id: 5, text: 'One', is_done: false, position: 0 }] as never)
    await renderCard({ board: withRole('admin', { card_sections: { ...ALL_SECTIONS_ON, relations: false } }) })
    expect(await addButtons()).toEqual(['Link', 'File or image'])
  })

  it('Checklist opens Progress and focuses the add-item field', async () => {
    await renderCard()
    await clickAdd('Checklist')
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(screen.getByRole('textbox', { name: 'Add checklist item' })).toHaveFocus()
  })
})

describe("The bar's Add list matches #3305's row (#2905)", () => {
  const rowButtons = () => {
    const row = screen.queryByTestId('card-add-row')
    return row ? within(row).getAllByRole('button').map((b) => b.textContent?.replace(/^\+/, '')) : []
  }
  it.each([
    ['an editor', {}, undefined],
    ['a viewer', { board: withRole('viewer') }, undefined],
    ['demo mode', {}, { demo_mode: true }],
    ['uploads off', { currentUser: { ...user, uploads_enabled: false } }, undefined],
  ])('for %s', async (_name, props, flags) => {
    await renderCard(props, flags ? flagsWrapper(flags) : undefined)
    const row = rowButtons()
    expect(await addButtons()).toEqual(row)
  })
})

describe('Add actions lead to the section add controls (#2905)', () => {
  it('Link opens the Links and files add form', async () => {
    await renderCard()
    await clickAdd('Link')
    await act(async () => {})
    expect(await screen.findByPlaceholderText('https://')).toBeInTheDocument()
  })

  it('File or image opens the file chooser', async () => {
    await renderCard()
    const input = screen.getByTestId('card-file-input') as HTMLInputElement
    const click = vi.spyOn(input, 'click')
    await clickAdd('File or image')
    await act(async () => {})
    expect(click).toHaveBeenCalled()
  })

  it('Related card opens the relation picker', async () => {
    await renderCard()
    await clickAdd('Related card')
    await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
    expect(await screen.findByRole('combobox', { name: 'Search for a card to link' })).toBeInTheDocument()
  })
})

describe('Hidden on this board in CardDetail (#2905)', () => {
  const offWeight = { card_sections: { ...ALL_SECTIONS_ON, weight: false } }
  it('shows hidden values with Turn back on for a board admin', async () => {
    const onOpenCardSections = vi.fn()
    await renderCard({ card: { ...card, weight: 3 }, board: withRole('admin', offWeight), onOpenCardSections })
    expect(screen.getByTestId('card-hidden-values')).toHaveTextContent('Hidden on this board: Weight 3')
    await userEvent.click(screen.getByRole('button', { name: 'Turn back on' }))
    expect(onOpenCardSections).toHaveBeenCalledTimes(1)
  })

  it('is read-only for a member (the host passes no opener)', async () => {
    await renderCard({ card: { ...card, weight: 3 }, board: withRole('member', offWeight) })
    expect(screen.getByTestId('card-hidden-values')).toHaveTextContent('Weight 3')
    expect(screen.queryByRole('button', { name: 'Turn back on' })).not.toBeInTheDocument()
  })
})

describe('extension sections by group in CardDetail (#2905)', () => {
  const relation = { id: 5, relation_type: 'relates_to', direction: 'outgoing', created_at: '2026-01-01T00:00:00Z', card: { id: 2, uid: 'carduid00002', title: 'Linked card', column: 10, archived: false } }
  const connectedExt = { sections: [
    { id: 'c', title: 'Ext connected', group: 'connected', fields: [{ key: 'k', label: 'K', type: 'text', value: 'v' }] },
  ] }

  it('places each section last in its group and fetches once', async () => {
    const f = [{ key: 'k', label: 'K', type: 'text', value: 'v' }]
    vi.mocked(getCardExtensions).mockResolvedValueOnce({ sections: [
      { id: 'a', title: 'Ext about', fields: f },
      { id: 'p', title: 'Ext progress', group: 'progress', fields: f },
      { id: 'c', title: 'Ext connected', group: 'connected', fields: f },
    ] } as never)
    vi.mocked(getCardRelations).mockResolvedValueOnce([relation] as never)
    await renderCard()
    // Progress and Connected start collapsed behind their headings.
    await userEvent.click(screen.getByRole('button', { name: /^Progress/ }))
    await userEvent.click(screen.getByRole('button', { name: /^Connected/ }))
    const inSection = (name: string, key: string) => screen.getByRole('region', { name }).closest('[data-card-section]')?.getAttribute('data-card-section') === key
    expect(inSection('Ext about', 'about')).toBe(true)
    expect(inSection('Ext progress', 'progress')).toBe(true)
    expect(inSection('Ext connected', 'connected')).toBe(true)
    expect(getCardExtensions).toHaveBeenCalledTimes(1)
  })

  it('keeps connected sections when Relations is off', async () => {
    vi.mocked(getCardExtensions).mockResolvedValueOnce({ sections: [
      { id: 'c', title: 'Ext connected', group: 'connected', fields: [{ key: 'k', label: 'K', type: 'text', value: 'v' }] },
    ] } as never)
    await renderCard({ board: withRole('admin', { card_sections: { ...ALL_SECTIONS_ON, relations: false } }) })
    expect(screen.getByRole('region', { name: 'Ext connected' })).toBeInTheDocument()
  })

  // With no relations the Connected section is hidden whole (#3305), so its extension sections must not sit inside it.
  it.each(['admin', 'viewer'])('shows connected sections on a card with no relations (%s)', async (role) => {
    vi.mocked(getCardExtensions).mockResolvedValueOnce(connectedExt as never)
    await renderCard({ board: withRole(role) })
    expect(getCardRelations).toHaveBeenCalled()
    expect(screen.getAllByRole('region', { name: 'Ext connected', hidden: true })).toHaveLength(1)
    expect(screen.getByRole('region', { name: 'Ext connected' })).toBeVisible()
  })

  // #2452: a field that is still on its way when its row goes. The header alert names it, and its next save clears that.
  it('reports a save that fails after its section was collapsed, until the next save of that field', async () => {
    const stage = (value: string) => ({ id: 'p', title: 'Ext progress', group: 'progress', fields: [{ key: 'stage', label: 'Stage', type: 'choice', value, choices: ['Draft', 'Signed'], editable: true }] })
    vi.mocked(getCardExtensions).mockResolvedValueOnce({ sections: [stage('Draft')] } as never)
    let refuse: (e: Error) => void = () => {}
    vi.mocked(updateCardExtension).mockReturnValueOnce(new Promise((_res, rej) => { refuse = rej }))
    await renderCard()
    const heading = () => screen.getByRole('button', { name: /^Progress/ })
    const pick = async (choice: string) => {
      await userEvent.click(screen.getByRole('button', { name: /, Stage$/ }))
      await userEvent.click(await screen.findByRole('menuitem', { name: choice }))
    }
    await userEvent.click(heading())
    await pick('Signed')
    expect(updateCardExtension).toHaveBeenCalledWith(expect.any(Number), expect.any(Number), 'p', { values: { stage: 'Signed' } })
    await userEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
    await act(async () => { refuse(new Error('secret value')) })
    const alert = screen.getByText(/^Couldn't save Stage\./).closest('[role="alert"]')
    expect(document.body).not.toHaveTextContent('secret value')

    await userEvent.click(screen.getByRole('tab', { name: /^Card/ }))
    vi.mocked(updateCardExtension).mockResolvedValueOnce({ section: stage('Signed') })
    if (heading().getAttribute('aria-expanded') !== 'true') await userEvent.click(heading())
    await pick('Signed')
    await act(async () => {})
    expect(alert).toBeEmptyDOMElement()
  })

  // The edit wrote a history row and bumped nothing on the card, so this signal has to bring the row in.
  it('re-reads the history with the sections when an extension was edited (#2452)', async () => {
    const props = { card, board, currentUser: user as never, onClose: vi.fn(), onDeleted: vi.fn(), onUpdated: vi.fn(), onArchived: vi.fn() }
    const { rerender } = render(<CardDetail {...props} extensionRefreshSignal={0} />)
    await act(async () => {})
    const before = vi.mocked(getCardTimeline).mock.calls.length
    const checklistReads = vi.mocked(getChecklist).mock.calls.length
    rerender(<CardDetail {...props} extensionRefreshSignal={1} />)
    await act(async () => {})
    expect(getCardTimeline).toHaveBeenCalledTimes(before + 1)
    expect(getChecklist).toHaveBeenCalledTimes(checklistReads)
  })

  // A filtered History tab keeps its own read, apart from the card's unfiltered one, so it needs the signal too.
  it('re-reads a filtered History tab when an extension was edited (#2452)', async () => {
    const props = { card, board, currentUser: user as never, onClose: vi.fn(), onDeleted: vi.fn(), onUpdated: vi.fn(), onArchived: vi.fn() }
    const { rerender } = render(<CardDetail {...props} extensionRefreshSignal={0} />)
    await act(async () => {})
    await userEvent.click(screen.getByRole('tab', { name: /^Comments/ }))
    await userEvent.click(within(screen.getByRole('group', { name: 'Show' })).getByRole('button', { name: /^Moves/ }))
    await act(async () => {})
    const filteredReads = () => vi.mocked(getCardTimeline).mock.calls
      .filter((call) => call[2]?.event_types === 'field,checklist,attachment,system').length
    const before = filteredReads()
    expect(before).toBeGreaterThan(0)
    rerender(<CardDetail {...props} extensionRefreshSignal={1} />)
    await act(async () => {})
    expect(filteredReads()).toBe(before + 1)
  })

  it('reports a save that fails after the card was closed in a notification that names the card', async () => {
    vi.mocked(getCardExtensions).mockResolvedValueOnce({ sections: [
      { id: 'a', title: 'Ext about', fields: [{ key: 'k', label: 'Contract owner', type: 'text', value: 'v', editable: true }] },
    ] } as never)
    vi.mocked(updateCardExtension).mockRejectedValueOnce(new Error('secret value'))
    const toast = { notify: vi.fn().mockReturnValue(1), dismiss: vi.fn() }
    await renderCard({}, ({ children }) => <ToastContext.Provider value={toast}>{children}</ToastContext.Provider>)
    fireEvent.change(screen.getByRole('textbox', { name: 'Contract owner' }), { target: { value: 'typed' } })
    cleanup()
    await act(async () => {})
    expect(updateCardExtension).toHaveBeenLastCalledWith(expect.any(Number), expect.any(Number), 'a', { values: { k: 'typed' } })
    expect(toast.notify).toHaveBeenCalledWith(expect.objectContaining({ title: `Contract owner not saved on “${card.title}”` }))
    expect(JSON.stringify(toast.notify.mock.calls)).not.toContain('secret value')
  })

  it('shows one failure line with Retry in About, holds About open, and recovers', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(getCardExtensions).mockRejectedValueOnce(new Error('secret value')).mockResolvedValueOnce(connectedExt as never)
    await renderCard()
    const alert = screen.getByText('Failed to load extension details. Please try again.')
    expect(alert).toHaveAttribute('role', 'alert')
    expect(alert.closest('[data-card-section]')).toHaveAttribute('data-card-section', 'about')
    expect(document.body).not.toHaveTextContent('secret value')
    const heading = screen.getByRole('button', { name: /^About/ })
    expect(heading).toHaveAttribute('aria-disabled', 'true')

    await userEvent.click(within(alert.parentElement as HTMLElement).getByRole('button', { name: 'Retry' }))
    await act(async () => {})
    expect(screen.queryByText(/Failed to load extension details/)).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Ext connected' })).toBeVisible()
    expect(heading).toHaveFocus()
    expect(heading).toHaveAttribute('aria-expanded', 'true')
    expect(heading).not.toHaveAttribute('aria-disabled', 'true')
    expect(getCardExtensions).toHaveBeenCalledTimes(2)
    warn.mockRestore()
  })
})
