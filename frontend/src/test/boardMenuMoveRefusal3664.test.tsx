/**
 * One card moved from its menu gives the same answer as a drag (#3664): the refusal's reason, Fill in and
 * Move anyway, or the Warn notice. Real App, BoardProvider and BoardView, with only the API mocked, by each way
 * in: right-click, V on the focused card, and the phone's ⋯ button. Several cards keep the bulk summary.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach, onTestFinished } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { AxiosError, AxiosHeaders } from 'axios'
import App from '../App'
import { useAuth } from '../hooks/useAuth'
import { useInstanceFlagsState } from '../hooks/useInstanceFlagsState'
import { DEFAULT_INSTANCE_FLAGS } from '../contexts/InstanceFlagsContext'
import { getBoardFull } from '../api/boards'
import { moveCard } from '../api/cards'
import client from '../api/client'

vi.mock('../hooks/useAuth', () => ({ useAuth: vi.fn() }))
vi.mock('../hooks/useInstanceFlagsState', () => ({ useInstanceFlagsState: vi.fn() }))
vi.mock('../contexts/LaneViewContext', () => ({ LaneViewProvider: ({ children }: { children: React.ReactNode }) => <>{children}</> }))
vi.mock('../hooks/useBoardSocket', () => ({
  useBoardSocket: () => ({ connected: true, status: 'connected', lastEventAt: null, reconnectAttempt: 0 }),
}))
// Every other read answers empty: no request leaves jsdom.
vi.mock('../api/client', async (orig) => {
  const real = await orig<typeof import('../api/client')>()
  real.default.defaults.adapter = (config) => Promise.resolve({ data: [], status: 200, statusText: 'OK', headers: {}, config })
  return real
})
vi.mock('../api/boards', async (orig) => ({ ...(await orig<object>()), getBoardFull: vi.fn() }))
vi.mock('../api/cards', async (orig) => ({ ...(await orig<object>()), moveCard: vi.fn(), getCardStageHistory: vi.fn(() => new Promise(() => {})) }))

const ME = { id: 1, username: 'me', display_name: 'Me', avatar_url: '' }
const ADA = { id: 5, username: 'ada', display_name: 'Ada', avatar_url: '' }
const requirement = { uid: 'req1', field_uid: 'fldowner', field_set_uid: null, operator: 'filled', operand: null, position: 0 }
const column = (id: number, name: string, over: object = {}) => ({
  id, uid: `col${id}`, name, position: id, color: '#6B7280', wip_limit: null, weight_limit: null, allow_card_creation: true,
  is_done: false, policy: null, sub_columns: [], tracks: [], entry_enforcement: null, entry_requirements: [], ...over,
})
const COLUMNS = [
  column(10, 'To Do'),
  column(11, 'Warned', { entry_enforcement: 'warn', entry_requirements: [requirement] }),
  column(12, 'Blocked', { entry_enforcement: 'block', entry_requirements: [requirement] }),
  column(13, 'Hardened', { entry_enforcement: 'hard', entry_requirements: [requirement] }),
  column(14, 'Full', { wip_limit: 1 }),
  column(15, 'Heavy', { weight_limit: 1 }),
]
const card = (id: number, columnId: number, over: object = {}) => ({
  id, uid: `card${id}`, column: columnId, swimlane: 20, title: `Card ${id}`, description: '', priority: 'medium', assignee: null,
  labels: [], due_date: null, weight: 1, position: id, created_by: ME, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
  last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, archived_at: null, version: 1,
  custom_field_values: [], blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '', gates_passed: 0, ...over,
})
const CARDS = [card(1, 10), card(2, 10), card(3, 14), card(4, 15)]
const makeBoard = (role: string) => ({
  id: 1, uid: 'board1', name: 'B', description: '', group: null, group_name: null, current_user_role: role, columns: COLUMNS,
  swimlanes: [{ id: 20, uid: 'lane20', name: 'General', contact_email: '', notes: '', position: 0, color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, custom_field_values: [] }],
  cards: CARDS, labels: [], members: [{ id: 1, user: ME, role, is_moderator: false, joined_at: '' }], owner: ADA,
  custom_field_definitions: [{ id: 501, uid: 'fldowner', name: 'Owner', field_type: 'text', position: 0, field_set: null, choices: [], is_required: false }],
  custom_field_sets: [], swimlane_custom_field_definitions: [], archived_card_count: 0, staleness_threshold_days: 7, stale_warning_pct: 50,
  allowed_priorities: ['low', 'medium', 'high', 'critical'], enforce_wip_limits: true, enforce_wip_hard: false, enforce_weight_limits: true,
  card_density: 'comfortable', is_starred: false, capabilities: {}, allow_assignee_override: false, export_min_role: 'viewer',
  time_zone: null, cards_can_have_children: false, created_at: '', updated_at: '',
})

const UNMET = [{ requirement_uid: 'req1', operator: 'filled', operand: null, field_uid: 'fldowner', field_name: 'Owner', field_set_uid: null, field_set_name: null }]
const entry = (column_name: string, mode: string) => ({ code: 'entry_requirements_unmet', detail: 'x', column_name, mode, unmet: UNMET, also: [] })
const REFUSALS: Record<number, object> = {
  12: entry('Blocked', 'block'),
  13: entry('Hardened', 'hard'),
  14: { code: 'wip_limit_exceeded', detail: 'x', column_name: 'Full', current_count: 1, wip_limit: 1 },
  15: { code: 'weight_limit_exceeded', detail: 'x', column_name: 'Heavy', current_weight: 1, card_weight: 1, weight_limit: 1 },
}

type Way = 'right-click' | 'V' | 'phone ⋯'
const WAYS: Way[] = ['right-click', 'V', 'phone ⋯']
const face = (id: number) => document.querySelector<HTMLElement>(`[data-card-id="${id}"]`)!

async function open(role: string, way: Way) {
  if (way === 'phone ⋯') {
    // Phone width with a coarse pointer; every other media query stays off.
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: /max-width: (599|639)px|pointer: coarse/.test(query), media: query, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    }))
  }
  vi.mocked(getBoardFull).mockResolvedValue(makeBoard(role) as never)
  render(<MemoryRouter initialEntries={['/boards/1']}><App /></MemoryRouter>)
  await waitFor(() => expect(face(1)).not.toBeNull(), { timeout: 10_000 })
}

/** Opens Card 1's menu the given way and picks a column in Move to…. */
async function moveFromMenu(way: Way, columnName: string) {
  const target = face(1)
  act(() => target.focus())
  if (way === 'right-click') fireEvent.contextMenu(target)
  else if (way === 'V') fireEvent.keyDown(target, { key: 'v' })
  else fireEvent.click(within(target).getByTestId('card-more-actions'))
  if (way !== 'V') fireEvent.click(await screen.findByRole('menuitem', { name: /^Move to…/ }))
  const sub = await screen.findByTestId('card-context-submenu')
  fireEvent.click(within(sub).getByText(columnName))
}

const ENTRY_COLUMNS = ['Blocked', 'Hardened']
/** The refusal of a move into this column: a toast, or the bottom sheet a phone shows for an entry refusal. */
async function refusal(way: Way, columnName: string): Promise<HTMLElement> {
  if (way === 'phone ⋯' && ENTRY_COLUMNS.includes(columnName)) return screen.findByRole('dialog', { name: `Can't move to ${columnName}` })
  // The next refusal replaces the last one's toast in place, so wait for this column's.
  return waitFor(() => {
    const toast = screen.getByTestId('move-blocked-toast')
    expect(toast).toHaveTextContent(columnName)
    return toast
  })
}

// Each test renders the whole app and makes several moves.
vi.setConfig({ testTimeout: 30_000 })

describe('a one-card move from the card menu answers as a drag does (#3664)', () => {
  // App loads the board lazily; load it here so no test waits for the first transform.
  // BoardView lazy-loads the card sheet; a cold transform of it took ~5s here and went past the 10s wait on a loaded CI
  // runner (the "card sheet Move popover" case), so warm both chunks up front rather than inside a test's own wait.
  beforeAll(async () => {
    await import('../components/Board/BoardView')
    await import('../components/Card/CardDetail')
  }, 120_000)
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    vi.mocked(useAuth).mockReturnValue({
      user: { ...ME, email: 'me@example.test', must_change_password: false, must_change_username: false, has_completed_tour: true, dismissed_notices: ['tip_entry_requirements', 'moved_board_actions', 'moved_view', 'upgrade_line', 'upgrade_line_admin'] },
      loading: false, sessionUnavailable: false, logout: vi.fn(), updateUser: vi.fn(),
    } as never)
    vi.mocked(useInstanceFlagsState).mockReturnValue({ flags: DEFAULT_INSTANCE_FLAGS, loaded: true } as never)
    vi.mocked(moveCard).mockImplementation((_board, id, data, force) => {
      const refused = force ? undefined : REFUSALS[data.column_id]
      if (refused) {
        const config = { headers: new AxiosHeaders() }
        return Promise.reject(new AxiosError('x', 'ERR', undefined, undefined, { status: 409, statusText: '', headers: {}, config, data: refused }))
      }
      return Promise.resolve({
        card: { ...CARDS.find((c) => c.id === id)!, column: data.column_id, version: 2 },
        ...(data.column_id === 11 ? { entry_unmet: UNMET } : {}),
      } as never)
    })
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks() })

  // One board per way in and role: a refused card stays put, so the next column can be tried from there.
  describe.each(WAYS)('%s', (way) => {
    it.each(['admin', 'member'])('as %s: the reason and the choices of each column', async (role) => {
      await open(role, way)
      for (const name of ['Blocked', 'Hardened', 'Full', 'Heavy']) {
        await moveFromMenu(way, name)
        const shown = await refusal(way, name)
        const isEntry = ENTRY_COLUMNS.includes(name)
        expect(shown).toHaveTextContent(isEntry ? 'Needs: Owner filled.' : name === 'Full' ? /WIP limit/ : /[Ww]eight limit/)
        expect(!!within(shown).queryByRole('button', { name: 'Fill in and move' }), `${name}: Fill in`).toBe(isEntry)
        expect(!!within(shown).queryByRole('button', { name: /^Move anyway/ }), `${name}: Move anyway`).toBe(role === 'admin' && name !== 'Hardened')
        // Refused, so the card is back in its own column, and the bulk summary says nothing.
        expect(screen.queryByText(/held at|could not be moved/)).not.toBeInTheDocument()
        if (shown.getAttribute('role') === 'dialog') {
          fireEvent.click(within(shown).getByRole('button', { name: 'Cancel' }))
          await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
        }
      }
      expect(moveCard).toHaveBeenCalledTimes(4)

      // Warn: the card moves, the last refusal goes and the notice offers Fill in.
      await moveFromMenu(way, 'Warned')
      const region = await screen.findByTestId('toast-region')
      await waitFor(() => expect(region).toHaveTextContent('Moved to Warned'))
      expect(within(region).getByRole('button', { name: 'Fill in' })).toBeInTheDocument()
      expect(screen.queryByTestId('move-blocked-toast')).not.toBeInTheDocument()
    })
  })

  it('Move anyway forces the move the menu tried', async () => {
    await open('admin', 'right-click')
    await moveFromMenu('right-click', 'Full')
    fireEvent.click(within(await refusal('right-click', 'Full')).getByRole('button', { name: /^Move anyway/ }))
    await waitFor(() => expect(moveCard).toHaveBeenLastCalledWith(1, 1, expect.objectContaining({ column_id: 14, swimlane_id: 20 }), true))
  })

  // jsdom has no layout, and the menu hands focus back only to a card with a box.
  const giveBoxes = () => vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(10, 10, 100, 40))

  it('a refused move leaves focus on the card, which is back in its column', async () => {
    giveBoxes()
    await open('member', 'V')
    await moveFromMenu('V', 'Full')
    await screen.findByTestId('move-blocked-toast')
    await waitFor(() => expect(face(1)).toHaveFocus())
    expect(face(1).closest('[data-column-id]')).toHaveAttribute('data-column-id', '10')
  })

  it('focus the person moved elsewhere while the move ran is left there', async () => {
    giveBoxes()
    await open('member', 'V')
    let refuse = () => {}
    vi.mocked(moveCard).mockImplementationOnce(() => new Promise((_, reject) => { refuse = () => reject(new Error('x')) }))
    await moveFromMenu('V', 'Full')
    act(() => face(2).focus())
    await act(async () => refuse())
    await screen.findByTestId('move-blocked-toast')
    expect(face(2)).toHaveFocus()
  })

  it.each<Way>(['right-click', 'phone ⋯'])('a palette move is reported while the peek Move form is open (%s width)', async (way) => {
    await open('member', way)
    // The peek, as the card menu opens it.
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'summary' } })) })
    fireEvent.click(await screen.findByRole('button', { name: 'Move to…' }))
    expect(screen.getByTestId('card-summary-move-form')).toBeInTheDocument()
    // What the command palette sends for the peeked card.
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'move', value: 12 } })) })
    const shown = await refusal(way, 'Blocked')
    expect(shown).toHaveTextContent('Needs: Owner filled.')
    expect(screen.queryByTestId('card-summary-move-form')).not.toBeInTheDocument()
    // Desktop: the toast is the only report, so it is announced.
    if (way === 'right-click') await waitFor(() => expect(screen.getByTestId('toast-announcer-assertive')).toHaveTextContent('Blocked'))
  })

  // The palette restores focus to what opened it, which is inside the form that this move closes.
  it.each([
    ['peek Move form', 'summary', 'Move to…', /^Move to…$/, () => screen.getByTestId('card-summary-move-form')],
    ['card sheet Move popover', 'open', /^Move card: in /, /^Move card: in /, () => document.querySelector<HTMLElement>('[data-move-popover]')!],
  ] as const)('⌘K from the %s hands focus to the Move button', async (_name, how, opener, moveButton, form) => {
    // The card sheet reads some endpoints as pages; the module's bare empty list would crash it.
    const adapter = client.defaults.adapter
    client.defaults.adapter = (config) => Promise.resolve({ data: Object.assign([], { results: [], boards: [], count: 0, next: null }), status: 200, statusText: 'OK', headers: {}, config })
    onTestFinished(() => { client.defaults.adapter = adapter })
    await open('member', 'right-click')
    act(() => {
      window.dispatchEvent(how === 'summary'
        ? new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'summary' } })
        : new CustomEvent('visiban:open-card', { detail: { cardId: 1 } }))
    })
    fireEvent.click((await screen.findAllByRole('button', { name: opener }, { timeout: 10_000 }))[0])
    const picker = within(form()).getAllByRole('combobox')[0]
    act(() => picker.focus())
    fireEvent.keyDown(picker, { key: 'k', metaKey: true })
    const palette = await screen.findByRole('dialog', { name: /command palette/i })
    await waitFor(() => expect(palette).toContainElement(document.activeElement as HTMLElement))
    fireEvent.click(within(palette).getByText('Move card to…'))
    fireEvent.click(within(palette).getByText('Blocked'))
    await refusal('right-click', 'Blocked')
    expect(document.querySelector('[data-testid="card-summary-move-form"]')).toBeNull()
    await waitFor(() => expect(screen.getAllByRole('button', { name: moveButton })[0]).toHaveFocus())
  })

  // #3701: the form's own move is marked as reported by the form, through BoardView's wrappers to useBoard.
  // The forced move behind the form's Move anyway link is marked the same way.
  const FORMS = [
    ['peek Move form', 'summary', /^Move to…$/, () => screen.getByTestId('card-summary-move-form')],
    ['card sheet Move popover', 'open', /^Move card: in /, () => document.querySelector<HTMLElement>('[data-move-popover]')!],
  ] as const
  it.each(
    FORMS.flatMap(([name, how, opener, form]) => [
      [name, 'Move', how, opener, form] as const,
      [name, 'Move anyway', how, opener, form] as const,
    ]),
  )('a refusal of the %s %s is not announced a second time by the toast', async (_name, send, how, opener, form) => {
    const adapter = client.defaults.adapter
    client.defaults.adapter = (config) => Promise.resolve({ data: Object.assign([], { results: [], boards: [], count: 0, next: null }), status: 200, statusText: 'OK', headers: {}, config })
    onTestFinished(() => { client.defaults.adapter = adapter })
    // Only a board admin is offered Move anyway. Its forced move is refused too, with a fuller column: a toast that
    // repeats its own words is never announced again, marked or not.
    if (send === 'Move anyway') {
      vi.mocked(moveCard).mockImplementation((_board, _id, _data, force) => Promise.reject(new AxiosError('x', 'ERR', undefined, undefined, { status: 409, statusText: '', headers: {}, config: { headers: new AxiosHeaders() }, data: force ? { ...REFUSALS[14], current_count: 7 } : REFUSALS[14] })))
    }
    await open(send === 'Move anyway' ? 'admin' : 'member', 'right-click')
    act(() => {
      window.dispatchEvent(how === 'summary'
        ? new CustomEvent('visiban:card-action', { detail: { cardIds: [1], action: 'summary' } })
        : new CustomEvent('visiban:open-card', { detail: { cardId: 1 } }))
    })
    fireEvent.click((await screen.findAllByRole('button', { name: opener }, { timeout: 10_000 }))[0])
    fireEvent.click(within(form()).getAllByRole('combobox')[how === 'open' ? 1 : 0]) // the card sheet lists Swimlane first
    fireEvent.click(await screen.findByRole('option', { name: /Full/ }))
    fireEvent.click(within(form()).getByRole('button', { name: /^Move( card)?$/ }))
    await refusal('right-click', 'Full')
    if (send === 'Move anyway') {
      fireEvent.click(await within(form()).findByRole('button', { name: /^Move anyway/ }))
      await waitFor(() => expect(moveCard).toHaveBeenLastCalledWith(1, 1, expect.objectContaining({ column_id: 14 }), true))
      await waitFor(() => expect(screen.getByTestId('move-blocked-toast')).toHaveTextContent('7'))
    }
    // The announcer writes on a timer; give it the turn an announcement would have taken.
    await act(async () => { await new Promise((r) => setTimeout(r, 50)) })
    expect(screen.getByTestId('toast-announcer-assertive')).toHaveTextContent('')
    expect(form()).toBeInTheDocument()
  })

  it('several cards keep the bulk summary: no reason toast, no override', async () => {
    await open('admin', 'right-click')
    act(() => { window.dispatchEvent(new CustomEvent('visiban:card-action', { detail: { cardIds: [1, 2], action: 'move', value: 12 } })) })
    expect(await screen.findByText('0 moved, 2 held at Blocked: entry requirements not met.')).toBeInTheDocument()
    expect(screen.queryByTestId('move-blocked-toast')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^Move anyway/ })).not.toBeInTheDocument()
  })
})
