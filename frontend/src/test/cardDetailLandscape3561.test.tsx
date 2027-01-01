import type React from 'react'
import userEvent from '@testing-library/user-event'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { act, fireEvent, render, screen, within } from '@testing-library/react'
import CardDetail from '../components/Card/CardDetail'
import CardSummary from '../components/Card/CardSummary'
import type { Card, BoardFull } from '../types'
import { rememberCardDetailTab } from '../components/Card/cardDetailTabMemory'
import { addCardComment, getCardComments, updateCard, uploadCardAttachment } from '../api/cards'
import { flagsWrapper } from './instanceFlagsWrapper'

// #3561: the opened card on a phone in landscape, in the real CardDetail. Sizes and overlaps are measured in
// e2e/card-phone-landscape-3561.spec.ts; these pin the structure, the composer's states and what a rotation keeps.
const view = vi.hoisted(() => ({ phone: false, landscape: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => view.phone, useIsStackedRail: () => false }))
vi.mock('../hooks/usePhoneLandscape', () => ({ usePhoneLandscape: () => view.landscape }))
// The real composer, with its latest props kept: the uploading and discard states need a driver the DOM does not offer.
const composerProps = vi.hoisted(() => ({ latest: null as null | Record<string, unknown> }))
vi.mock('../components/Card/CardCommentComposer', async (importOriginal) => {
  const real = await importOriginal<typeof import('../components/Card/CardCommentComposer')>()
  const Real = real.default as unknown as (p: Record<string, unknown>) => React.ReactElement
  return { default: (p: Record<string, unknown>) => { composerProps.latest = p; return <Real {...p} /> } }
})
vi.mock('../api/cards', () => ({
  // Time per stage (#2905): the Progress section reads the card's movements on mount.
  getCardMovements: vi.fn().mockResolvedValue([]),
  getCardStageHistory: vi.fn().mockResolvedValue({ segments: [], blocked_spans: [] }),
  getCardExtensions: vi.fn().mockResolvedValue({ sections: [] }),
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

const setWidth = (value: number) => Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value })
const goLandscape = () => { view.phone = false; view.landscape = true; setWidth(844) }
const goPortrait = () => { view.phone = true; view.landscape = false; setWidth(390) }

beforeEach(() => {
  vi.clearAllMocks()
  localStorage.clear()
  sessionStorage.clear()
  rememberCardDetailTab('details')
  goLandscape()
})

const withRole = (role: string) => ({ ...board, current_user_role: role }) as unknown as BoardFull
const element = (props: Record<string, unknown> = {}) => (
  <CardDetail card={card} board={board} currentUser={user as never} onClose={vi.fn()} onDeleted={vi.fn()} onUpdated={vi.fn()} onArchived={vi.fn()} onMoveCard={vi.fn()} {...props} />
)
const flush = async () => { await act(async () => {}); await act(async () => {}) }
const renderCard = async (props: Record<string, unknown> = {}, demo = false) => {
  const utils = render(element(props), demo ? { wrapper: flagsWrapper({ demo_mode: true }) } : undefined)
  await flush()
  return { ...utils, rotate: async (go: () => void) => { go(); utils.rerender(element(props)); await flush() } }
}
const composerBox = () => screen.getByTestId('card-tab-composer')
const editable = () => composerBox().querySelector('[contenteditable="true"]') as HTMLElement
const hidden = () => composerBox().classList.contains('sr-only')
const commentButton = () => screen.getByTestId('card-landscape-comment')
const nextTask = () => act(async () => { await new Promise((r) => setTimeout(r, 0)) })
const pressOutside = async () => { const el = screen.getByText('Assignee'); fireEvent.pointerDown(el); fireEvent.click(el); await nextTask() }

describe('landscape phone card: structure (#3561)', () => {
  it('is full screen with the title before the actions, and nothing of the docked or portrait layouts', async () => {
    await renderCard({ adjacentCardIds: { previous: null, next: 2 } })
    const dialog = screen.getByTestId('card-detail-dialog')
    expect(dialog).toHaveAttribute('data-sheet-mode', 'fullscreen')
    expect(dialog.className).toContain('pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]')
    expect(screen.queryByRole('button', { name: 'Back to board' })).not.toBeInTheDocument()
    expect(screen.queryByTestId('card-phone-bar')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /dock/i })).not.toBeInTheDocument()
    const order = [screen.getByLabelText('Card title'), screen.getByRole('button', { name: 'Block…' }), screen.getByTestId('card-sheet-previous'), screen.getByTestId('card-sheet-next'), screen.getByRole('button', { name: 'Close' }), screen.getAllByRole('tab')[0], screen.getByTestId('card-move-button'), commentButton(), screen.getByRole('list', { name: 'Key facts' })]
    order.slice(1).forEach((el, i) => expect(order[i].compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy())
  })

  it('has one Move control, in the tab line, and the place and key facts in the body', async () => {
    await renderCard()
    expect(within(screen.getByTestId('card-tab-line')).getByTestId('card-move-button')).toBeInTheDocument()
    expect(screen.getAllByTestId('card-move-button')).toHaveLength(1)
    const place = within(screen.getByRole('tabpanel')).getByTestId('card-landscape-place')
    expect(within(place).getByRole('button', { name: 'Customer A' })).toBeInTheDocument()
    expect(within(place).getByRole('list', { name: 'Key facts' })).toBeInTheDocument()
    await userEvent.click(screen.getByTestId('card-move-button'))
    expect(document.querySelector('[data-move-popover]')).not.toBeNull()
  })

  it('shows the move-refused sentence in the place block, and never the reorder buttons', async () => {
    const other = { id: 2, username: 'abrown', email: 'a@example.com', first_name: 'Alex', last_name: 'Brown', avatar_url: '', display_name: 'Alex Brown', is_site_admin: false, must_change_password: false, must_change_username: false }
    const refused = { ...withRole('member'), owner: { ...board.owner, id: 9 }, members: [{ id: 1, user, role: 'member', is_moderator: false, joined_at: '' }, { id: 2, user: other, role: 'member', is_moderator: false, joined_at: '' }] } as unknown as BoardFull
    await renderCard({ board: refused, card: { ...card, assignee: other, created_by: { ...card.created_by, id: 3 } } })
    const place = within(screen.getByRole('tabpanel')).getByTestId('card-landscape-place')
    expect(within(place).getByTestId('card-move-refused')).toHaveTextContent('Assigned to Alex Brown. Ask Alex Brown or a board admin to move it.')
    expect(screen.queryByTestId('card-detail-reorder')).not.toBeInTheDocument()
  })

  it('observes the body and every child of it, so a late first child is not the only one measured', async () => {
    const observed: Element[] = []
    vi.stubGlobal('ResizeObserver', class { observe(el: Element) { observed.push(el) } unobserve() {} disconnect() {} })
    try {
      await renderCard()
      const body = screen.getByTestId('card-landscape-place').closest('[class*="overflow-y"]') as HTMLElement
      expect(body.children.length).toBeGreaterThan(1)
      expect(observed).toContain(body)
      for (const child of Array.from(body.children)) expect(observed).toContain(child)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('ends the body with Archive and Delete on all three tabs, and shows key facts only on the Card tab', async () => {
    await renderCard({ card: { ...card, child_count: 2 } })
    for (const name of [/^Card$/, /^Children/, /^Comments and history/]) {
      await userEvent.click(screen.getByRole('tab', { name }))
      await flush()
      expect(screen.getByRole('tabpanel')).toContainElement(screen.getByTestId('card-sheet-footer'))
      expect(screen.getByTestId('card-move-button')).toBeInTheDocument()
      expect(screen.queryAllByRole('list', { name: 'Key facts' })).toHaveLength(name.source === '^Card$' ? 1 : 0)
    }
  })

  it('keeps the live move notice mounted between the two lines, and says why moves are paused there', async () => {
    await renderCard({ movesPaused: true })
    const strip = screen.getByTestId('card-landscape-notices')
    expect(within(strip).getByTestId('move-notice')).toBeInTheDocument()
    expect(within(strip).getByText('Moves are paused while the board is offline.')).toBeInTheDocument()
  })

  it('shows a failed comments read at the top of the Card tab body', async () => {
    vi.mocked(getCardComments).mockRejectedValueOnce(new Error('down'))
    await renderCard()
    expect(within(screen.getByRole('tabpanel')).getByText(/Failed to load comments/)).toBeInTheDocument()
  })

  it('leaves the card peek docked', async () => {
    render(<CardSummary {...({ card, board, currentUser: user, onClose: vi.fn(), onOpenCard: vi.fn(), onUpdated: vi.fn(), onMoveCard: vi.fn() } as unknown as React.ComponentProps<typeof CardSummary>)} />)
    await flush()
    expect(document.querySelector('[data-sheet-mode]')).toHaveAttribute('data-sheet-mode', 'docked')
  })
})

describe('landscape phone card: roles (#3561)', () => {
  it('a viewer gets no Move, no Comment and no composer; the breadcrumb names the column', async () => {
    await renderCard({ board: withRole('viewer') })
    expect(screen.queryByTestId('card-move-button')).not.toBeInTheDocument()
    expect(screen.queryByTestId('card-landscape-comment')).not.toBeInTheDocument()
    expect(screen.queryByTestId('card-tab-composer')).not.toBeInTheDocument()
    expect(within(screen.getByTestId('card-landscape-place')).getByRole('button', { name: 'To Do' })).toBeInTheDocument()
    expect(screen.getByRole('tabpanel').className).toContain(' pb-[max(1rem,env(safe-area-inset-bottom))]')
  })

  it('a commenter gets Comment without Move', async () => {
    await renderCard({ board: withRole('collaborator') })
    expect(screen.queryByTestId('card-move-button')).not.toBeInTheDocument()
    expect(commentButton()).toBeInTheDocument()
  })

  it('the demo ends the body with its note', async () => {
    await renderCard({}, true)
    expect(screen.getByRole('tabpanel')).toContainElement(screen.getByTestId('card-demo-footer'))
  })
})

describe('landscape phone card: the composer is shown while in use (#3561)', () => {
  it('is screen-reader only at rest; Comment shows and focuses it, and the bottom inset moves with it', async () => {
    await renderCard()
    expect(hidden()).toBe(true)
    const body = screen.getByRole('tabpanel')
    expect(body.className).toContain(' pb-[max(1rem,env(safe-area-inset-bottom))]')
    await userEvent.click(commentButton())
    expect(hidden()).toBe(false)
    expect(editable()).toHaveFocus()
    expect(composerBox().className).toContain('pb-[max(0.25rem,env(safe-area-inset-bottom))]')
    expect(body.className).not.toContain(' pb-[max(1rem,env(safe-area-inset-bottom))]')
  })

  it('stays open on a blur to nowhere (iOS, tapping Post) and closes when focus moves elsewhere', async () => {
    await renderCard()
    act(() => editable().focus())
    expect(hidden()).toBe(false)
    fireEvent.blur(editable(), { relatedTarget: null })
    expect(hidden()).toBe(false)
    act(() => screen.getByRole('button', { name: 'Close' }).focus())
    expect(hidden()).toBe(true)
  })

  it('an outside press closes an empty box and takes the caret out of it; a press inside does not', async () => {
    await renderCard()
    act(() => editable().focus())
    fireEvent.pointerDown(editable())
    expect(hidden()).toBe(false)
    await pressOutside()
    expect(hidden()).toBe(true)
    expect(composerBox().contains(document.activeElement)).toBe(false)
  })

  it('waits for the end of an outside press, so the layout never shifts under it; a swipe ends it too', async () => {
    await renderCard()
    act(() => editable().focus())
    const close = screen.getByRole('button', { name: 'Close' })
    fireEvent.pointerDown(close)
    act(() => close.focus())
    expect(hidden()).toBe(false)
    fireEvent(close, new Event('pointercancel', { bubbles: true }))
    await nextTask()
    expect(hidden()).toBe(true)
  })

  it('pressing Comment while the empty box is open keeps it open', async () => {
    await renderCard()
    act(() => editable().focus())
    fireEvent.pointerDown(commentButton())
    fireEvent.click(commentButton())
    await nextTask()
    expect(hidden()).toBe(false)
    expect(editable()).toHaveFocus()
  })

  it('a draft keeps it shown after an outside press', async () => {
    await renderCard()
    await userEvent.click(commentButton())
    await userEvent.keyboard('hello')
    await pressOutside()
    expect(hidden()).toBe(false)
  })

  it('deleting the draft to start again, after an outside press, does not hide the box being typed in', async () => {
    await renderCard()
    await userEvent.click(commentButton())
    await userEvent.keyboard('h')
    await pressOutside()
    expect(composerBox().contains(document.activeElement)).toBe(true)
    await userEvent.keyboard('{Backspace}')
    await flush()
    expect(hidden()).toBe(false)
  })

  it('a refused post keeps it shown with its error, even once the draft text is gone', async () => {
    vi.mocked(addCardComment).mockRejectedValueOnce(new Error('down'))
    await renderCard()
    await userEvent.click(commentButton())
    await userEvent.keyboard('hello')
    await userEvent.click(within(composerBox()).getByRole('button', { name: 'Post' }))
    await flush()
    expect(within(composerBox()).getByText('Could not post comment.')).toBeInTheDocument()
    // Empty body: only the error can keep the box open now.
    act(() => (composerProps.latest!.onChange as (v: string) => void)(''))
    await flush()
    expect(composerProps.latest!.value).toBe('')
    await pressOutside()
    expect(hidden()).toBe(false)
  })

  it('an upload in progress keeps an empty box shown', async () => {
    await renderCard()
    expect(hidden()).toBe(true)
    act(() => (composerProps.latest!.onBusyChange as (b: boolean) => void)(true))
    expect(editable().textContent).toBe('')
    expect(hidden()).toBe(false)
    act(() => (composerProps.latest!.onBusyChange as (b: boolean) => void)(false))
    expect(hidden()).toBe(true)
  })

  it('an open discard question keeps an empty box shown', async () => {
    vi.mocked(uploadCardAttachment).mockResolvedValueOnce({ id: 21, source: 'comment', title: 'a', filename: 'a.png' } as never)
    await renderCard({ currentUser: { ...user, uploads_enabled: true } })
    await act(async () => { await (composerProps.latest!.onUploadImage as (f: File) => Promise<unknown>)(new File(['x'], 'a.png', { type: 'image/png' })) })
    // A draft with a stored image, then emptied: Keep editing / Discard is asked, over an empty body.
    act(() => (composerProps.latest!.onChange as (v: string) => void)('See'))
    act(() => (composerProps.latest!.onChange as (v: string) => void)(''))
    await flush()
    expect(screen.getByText(/Discard the draft and its 1 image/)).toBeInTheDocument()
    expect(composerProps.latest!.value).toBe('')
    // Focus leaves the box (the question's own button may hold it), then a press outside: only the question keeps it.
    act(() => screen.getByRole('button', { name: 'Close' }).focus())
    await pressOutside()
    expect(hidden()).toBe(false)
  })

  it('keeps the comment draft and the same description and composer elements', async () => {
    goPortrait()
    const { rotate } = await renderCard()
    await userEvent.click(editable())
    await userEvent.keyboard('Half')
    // The editor commits typed text asynchronously: let it settle so the draft is read once, not mid-update.
    await flush()
    const box = editable()
    const draft = box.textContent!
    expect(draft).not.toBe('')
    const description = document.querySelector('[data-paste-target="description"]')
    for (const go of [goLandscape, goPortrait, goLandscape]) {
      await rotate(go)
      expect(editable()).toBe(box)
      expect(box.textContent).toBe(draft)
      expect(document.querySelector('[data-paste-target="description"]')).toBe(description)
    }
  })

  it('keeps an empty composer that has focus on screen', async () => {
    goPortrait()
    const { rotate } = await renderCard()
    act(() => editable().focus())
    await rotate(goLandscape)
    expect(hidden()).toBe(false)
    expect(editable()).toHaveFocus()
  })

  it('keeps the tab', async () => {
    const { rotate } = await renderCard()
    await userEvent.click(screen.getByRole('tab', { name: /^Comments and history/ }))
    await rotate(goPortrait)
    expect(screen.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
  })

  it('keeps a title edit and its focus, so leaving the field still saves it', async () => {
    vi.mocked(updateCard).mockResolvedValue({ ...card, title: 'Renamed', version: 2 } as never)
    const { rotate } = await renderCard()
    const title = () => screen.getByLabelText('Card title')
    await userEvent.clear(title())
    await userEvent.type(title(), 'Renamed')
    await rotate(goPortrait)
    expect(title()).toHaveValue('Renamed')
    expect(title()).toHaveFocus()
    expect(updateCard).not.toHaveBeenCalled()
    act(() => title().blur())
    await flush()
    expect(vi.mocked(updateCard).mock.calls[0]).toEqual(expect.arrayContaining([expect.objectContaining({ title: 'Renamed' })]))
  })

  it('does not take focus for a title that was not being edited', async () => {
    const { rotate } = await renderCard()
    await rotate(goPortrait)
    expect(screen.getByLabelText('Card title')).not.toHaveFocus()
  })
})

describe('a kept comment after a role drop (#3700)', () => {
  for (const [name, go] of [['landscape', goLandscape], ['portrait', goPortrait]] as const) {
    it(`scrolls in the Card body on a ${name} phone, never pinned at the foot`, async () => {
      go()
      const utils = await renderCard()
      act(() => { (composerProps.latest!.onChange as (v: string) => void)('Unsent words') })
      utils.rerender(element({ board: withRole('viewer') }))
      await flush()
      const kept = screen.getByTestId('kept-comment-comment')
      expect(screen.getByRole('tabpanel')).toContainElement(kept)
      expect(screen.getAllByTestId('kept-comment-comment')).toHaveLength(1)
      expect(screen.getByTestId('card-view-only-note').compareDocumentPosition(kept) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    })
  }
})
