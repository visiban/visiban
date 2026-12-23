import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent } from '@testing-library/react'
import { Link, MemoryRouter, Route, Routes } from 'react-router-dom'
import ShareBoardPage from '../pages/ShareBoardPage'
import type { BoardPublic } from '../types'

vi.mock('../api/boards', () => ({
  getPublicBoard: vi.fn(),
}))

const cvSpy = vi.hoisted(() => ({ list: vi.fn(() => Promise.resolve([])), results: vi.fn(() => Promise.resolve([])) }))
vi.mock('../api/computedValues', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/computedValues')>()),
  listComputedValues: cvSpy.list,
  getComputedValueResults: cvSpy.results,
}))

import { getPublicBoard } from '../api/boards'
const mockGetPublicBoard = getPublicBoard as ReturnType<typeof vi.fn>

const fakeBoard: BoardPublic = {
  uid: 'shareuid01',
  name: 'My Shared Board',
  columns: [
    { id: 1, uid: 'col1', name: 'Todo', position: 0, color: '#3B82F6', wip_limit: null, weight_limit: null, allow_card_creation: false, is_done: false },
    { id: 2, uid: 'col2', name: 'Done', position: 1, color: '#10B981', wip_limit: null, weight_limit: null, allow_card_creation: false, is_done: false },
  ],
  swimlanes: [
    { id: 10, uid: 'lane1', name: 'Customer A', position: 0, color: '#3B82F6', is_collapsed: false, created_at: '' },
  ],
  labels: [
    { id: 100, uid: 'lbl1', name: 'Bug', color: '#EF4444' },
  ],
  cards: [
    {
      uid: 'card1',
      column: 1,
      swimlane: 10,
      title: 'Fix login bug',
      priority: 'high',
      assignee: { display_name: 'Alice' },
      labels: [{ id: 100, uid: 'lbl1', name: 'Bug', color: '#EF4444' }],
      due_date: null,
      weight: 1,
      position: 0,
      last_moved_at: null,
      checklist_total: 0,
      checklist_done: 0,
      is_stale: false,
      blocker_count: 0,
    },
  ],
}

function renderSharePage(token = 'valid-token-abc') {
  return render(
    <MemoryRouter initialEntries={[`/share/${token}`]}>
      <Routes>
        <Route path="/share/:token" element={<ShareBoardPage />} />
      </Routes>
    </MemoryRouter>
  )
}

describe('ShareBoardPage — tab title after a board that is gone (#3382)', () => {
  it.each([404, 500])('does not keep the previous board name when the next link answers %i', async (status) => {
    mockGetPublicBoard.mockReset()
    mockGetPublicBoard.mockResolvedValueOnce(fakeBoard).mockRejectedValue(Object.assign(new Error('no'), { response: { status } }))
    render(
      <MemoryRouter initialEntries={['/share/a']}>
        <Link to="/share/b">next</Link>
        <Routes>
          <Route path="/share/:token" element={<ShareBoardPage />} />
        </Routes>
      </MemoryRouter>,
    )
    await waitFor(() => expect(document.title).toBe('My Shared Board – Visiban'))
    fireEvent.click(screen.getByText('next'))
    await screen.findByTestId(status === 404 ? 'share-expired-page' : 'share-load-error')
    expect(document.title).toBe('Shared board – Visiban')
  })
})

describe('ShareBoardPage — valid token', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPublicBoard.mockResolvedValue(fakeBoard)
  })

  it('names the tab after the loaded board (#3382)', async () => {
    renderSharePage()
    await screen.findByTestId('share-board-page')
    expect(document.title).toBe('My Shared Board – Visiban')
  })

  it('renders the share board page with the board name', async () => {
    renderSharePage()
    await waitFor(() => expect(screen.getByTestId('share-board-page')).toBeInTheDocument())
    expect(screen.getByText('My Shared Board')).toBeInTheDocument()
  })

  it('never reads or shows Summary widgets: they are for signed-in members only (#2664)', async () => {
    renderSharePage()
    await waitFor(() => expect(screen.getByTestId('share-board-page')).toBeInTheDocument())
    expect(cvSpy.list).not.toHaveBeenCalled()
    expect(cvSpy.results).not.toHaveBeenCalled()
    expect(screen.queryByText('Summary widgets')).not.toBeInTheDocument()
  })

  it('renders the "Shared view, read-only" pill', async () => {
    renderSharePage()
    await waitFor(() => expect(screen.getByText('Shared view, read-only')).toBeInTheDocument())
  })

  it('renders a card from the board', async () => {
    renderSharePage()
    await waitFor(() => expect(screen.getByText('Fix login bug')).toBeInTheDocument())
  })

  it('renders column headers', async () => {
    renderSharePage()
    await waitFor(() => {
      expect(screen.getByText('Todo')).toBeInTheDocument()
      expect(screen.getByText('Done')).toBeInTheDocument()
    })
  })

  it('calls getPublicBoard with the token from the URL', async () => {
    renderSharePage('abc123tok')
    await waitFor(() => expect(mockGetPublicBoard).toHaveBeenCalledWith('abc123tok'))
  })

  it('renders card with readOnly (no drag handles — data-testid present)', async () => {
    renderSharePage()
    await waitFor(() => {
      const cards = screen.getAllByTestId('share-card')
      expect(cards.length).toBeGreaterThan(0)
    })
  })

  it('does not show stale indicator when is_stale is false', async () => {
    renderSharePage()
    await waitFor(() => expect(screen.getByText('Fix login bug')).toBeInTheDocument())
    expect(screen.queryByLabelText('Stale')).not.toBeInTheDocument()
  })

  it('renders full swimlane name without truncation', async () => {
    const longName = 'Mobile Application Relaunch - Phase Two'
    mockGetPublicBoard.mockResolvedValue({
      ...fakeBoard,
      swimlanes: [{ ...fakeBoard.swimlanes[0], name: longName }],
    })
    renderSharePage()
    await waitFor(() => expect(screen.getByText(longName)).toBeInTheDocument())
    const nameEl = screen.getByText(longName)
    expect(nameEl.className).not.toContain('truncate')
  })

  it('does not show stale indicator even when is_stale is true (removed from share page)', async () => {
    // The amber dot was removed from the share page per spec — aging tint is board-view-only.
    mockGetPublicBoard.mockResolvedValue({
      ...fakeBoard,
      cards: [{ ...fakeBoard.cards[0], is_stale: true }],
    })
    renderSharePage()
    await waitFor(() => expect(screen.getByText('Fix login bug')).toBeInTheDocument())
    expect(screen.queryByLabelText('Stale')).not.toBeInTheDocument()
  })
})

describe('ShareBoardPage — card section switches (#2891)', () => {
  const full = {
    ...fakeBoard,
    cards: [{ ...fakeBoard.cards[0], due_date: '2026-12-24', weight: 5, checklist_total: 4, checklist_done: 1 }],
  }

  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('draws every section when the switches are on or absent', async () => {
    mockGetPublicBoard.mockResolvedValue(full)
    renderSharePage()
    const card = await screen.findByTestId('share-card')
    expect(card.className).toContain('border-l-4')
    expect(card.textContent).toContain('Priority: high')
    expect(card.textContent).toContain('2026-12-24')
    expect(card.textContent).toContain('1/4')
    // The check mark is aria-hidden, so the count needs its own words (#2932).
    expect(card.textContent).toContain('Checklist 1/4')
    expect([...card.querySelectorAll('.sr-only')].map((e) => e.textContent)).toContain('Checklist ')
    expect(screen.getByTitle('Weight: 5')).toBeInTheDocument()
  })

  it('hides the priority stripe, due date, checklist count and weight when their sections are off', async () => {
    mockGetPublicBoard.mockResolvedValue({
      ...full,
      card_sections: { priority: false, due_date: false, weight: false, checklist: false, child_cards: false, relations: true, pull_requests: true, dimensions: true },
    })
    renderSharePage()
    const card = await screen.findByTestId('share-card')
    expect(card.className).not.toContain('border-l-4')
    expect(card.getAttribute('style') ?? '').not.toContain('border-left-color')
    expect(card.textContent).not.toContain('Priority: high')
    expect(card.textContent).not.toContain('2026-12-24')
    expect(card.textContent).not.toContain('1/4')
    expect(screen.queryByTitle('Weight: 5')).not.toBeInTheDocument()
    // Labels and the assignee are not sections and still show.
    expect(card.textContent).toContain('Bug')
    expect(card.textContent).toContain('Alice')
  })
})

describe('ShareBoardPage — expired/invalid token', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPublicBoard.mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404 } }))
  })

  it('renders the expired page on 404', async () => {
    renderSharePage('revoked-token')
    await waitFor(() => expect(screen.getByTestId('share-expired-page')).toBeInTheDocument())
    expect(document.title).toBe('Shared board – Visiban')
  })

  it('shows the correct heading on the expired page', async () => {
    renderSharePage('revoked-token')
    await waitFor(() =>
      expect(screen.getByText('This board is no longer shared')).toBeInTheDocument()
    )
  })

  it('shows sign in link on expired page', async () => {
    renderSharePage('revoked-token')
    await waitFor(() =>
      expect(screen.getByText('Sign in to Visiban')).toBeInTheDocument()
    )
  })
})

// #2366 — a split stage renders its sub-columns and track names read-only.
describe('ShareBoardPage — gated stage and tracks (#2366)', () => {
  const card = (uid: string, gates: number | undefined, position: number, column = 1) => ({
    ...fakeBoard.cards[0], uid, title: uid, column, position, labels: [], assignee: null, gates_passed: gates,
  })
  const split: BoardPublic = {
    ...fakeBoard,
    columns: [
      {
        ...fakeBoard.columns[0],
        sub_columns: [
          { id: 201, uid: 's1', position: 1, name: 'Ready' },
          { id: 200, uid: 's0', position: 0, name: 'Doing' },
        ],
        tracks: [
          { id: 2, field_id: 8, field_uid: 'f8', name: 'Business', position: 1 },
          { id: 1, field_id: 7, field_uid: 'f7', name: 'Technical', position: 0 },
        ],
      },
      fakeBoard.columns[1],
    ],
    cards: [card('b-ready', 1, 0), card('a-doing-2', 0, 1), card('a-doing-1', 0, 0), card('plain', undefined, 0, 2)],
  } as BoardPublic

  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPublicBoard.mockResolvedValue(split)
  })

  it('shows sub-column headers in position order with per-sub-column counts', async () => {
    renderSharePage()
    const headers = await screen.findAllByTestId('share-sub-column-header')
    expect(headers.map((h) => h.textContent)).toEqual(['Doing2, 2 cards', 'Ready1, 1 card'])
  })

  it('splits the cell by gates_passed, each list in position order', async () => {
    renderSharePage()
    const cells = await screen.findAllByTestId('share-sub-column-cell')
    expect(cells).toHaveLength(2)
    expect(Array.from(cells[0].querySelectorAll('[data-testid="share-card"]')).map((c) => c.querySelector('p')?.textContent)).toEqual(['a-doing-1', 'a-doing-2'])
    expect(cells[1]).toHaveTextContent('b-ready')
  })

  it('lists the stage tracks by name in order, with no state claimed', async () => {
    renderSharePage()
    const chips = await screen.findByTestId('share-track-chips')
    expect(Array.from(chips.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Technical', 'Business'])
    expect(chips.querySelector('[data-track-state]')).toBeNull()
  })

  it('shows sub-columns and track chips on phones too', async () => {
    const original = window.matchMedia
    window.matchMedia = ((q: string) => ({
      matches: true, media: q, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      renderSharePage()
      const stage = await screen.findByTestId('share-phone-stage')
      const headers = stage.querySelectorAll('[data-testid="share-sub-column-header"]')
      expect(Array.from(headers).map((h) => h.textContent)).toEqual(['Doing2, 2 cards', 'Ready1, 1 card'])
      const chips = stage.querySelector('[data-testid="share-track-chips"]')!
      expect(Array.from(chips.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Technical', 'Business'])
      fireEvent.click(screen.getByRole('combobox', { name: /Column/ }))
      fireEvent.click(screen.getByRole('option', { name: /^Done/ }))
      expect(screen.queryByTestId('share-phone-stage')).toBeNull()
    } finally {
      window.matchMedia = original
    }
  })

  it('renders a plain column with no sub-column or track chrome', async () => {
    mockGetPublicBoard.mockResolvedValue(fakeBoard)
    renderSharePage()
    await screen.findByText('Fix login bug')
    expect(screen.queryByTestId('share-sub-columns')).toBeNull()
    expect(screen.queryByTestId('share-track-chips')).toBeNull()
    expect(screen.queryByTestId('share-split-cell')).toBeNull()
  })

  it('is read-only: no buttons, inputs or links in the split stage', async () => {
    renderSharePage()
    const list = await screen.findByTestId('share-sub-columns')
    expect(list.querySelectorAll('button, input, a')).toHaveLength(0)
  })
})

describe('ShareBoardPage on the shared look (#2480)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('says what the snapshot is, with lane and card counts', async () => {
    mockGetPublicBoard.mockResolvedValue(fakeBoard)
    renderSharePage()
    expect(await screen.findByTestId('share-board-summary')).toHaveTextContent(
      "1 lane · 1 card. A read-only snapshot of this board. Cards can't be opened or moved here. Reload to see the latest.",
    )
  })

  it('names the priority for screen readers on the card face', async () => {
    mockGetPublicBoard.mockResolvedValue(fakeBoard)
    renderSharePage()
    const card = await screen.findByTestId('share-card')
    expect(card).toHaveTextContent('Priority: high.')
    expect(card.className).toContain('border-l-4')
  })

  it('shows a grid skeleton, not a spinner, while loading', () => {
    mockGetPublicBoard.mockReturnValue(new Promise(() => {}))
    renderSharePage()
    const skeleton = screen.getByTestId('share-board-skeleton')
    expect(skeleton).toHaveAttribute('role', 'status')
    expect(skeleton).toHaveAttribute('aria-busy', 'true')
    expect(skeleton).toHaveTextContent('Loading board')
    expect(screen.getByRole('heading', { level: 1, name: 'Loading board' })).toBeInTheDocument()
    expect(screen.getByRole('main')).toBeInTheDocument()
  })

  it('the revoked state is the empty-state part with an h1 and Sign in to Visiban', async () => {
    mockGetPublicBoard.mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404 } }))
    renderSharePage()
    expect(await screen.findByRole('heading', { level: 1, name: 'This board is no longer shared' })).toBeInTheDocument()
    expect(screen.getByText('The share link has been revoked or the board has been deleted.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Sign in to Visiban' })).toHaveAttribute('href', '/')
  })

  it('on phones shows one column at a time, chosen with a select, lanes stacked with counts', async () => {
    const original = window.matchMedia
    window.matchMedia = ((q: string) => ({
      matches: true, media: q, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      mockGetPublicBoard.mockResolvedValue(fakeBoard)
      renderSharePage()
      const select = await screen.findByRole('combobox', { name: /Column/ })
      expect(screen.getByTestId('share-phone-board')).toBeInTheDocument()
      expect(screen.getByRole('region', { name: 'Customer A' })).toHaveTextContent('Fix login bug')
      // The open phone sheet hides the page behind it from assistive tech, so read the lanes before opening it.
      fireEvent.click(select)
      expect(screen.getByRole('option', { name: 'Todo (1)' })).toBeInTheDocument()
      expect(screen.getByRole('option', { name: 'Done (0)' })).toBeInTheDocument()
      fireEvent.click(screen.getByRole('option', { name: 'Done (0)' }))
      expect(screen.getByRole('region', { name: 'Customer A' })).toHaveTextContent('No cards here')
    } finally {
      window.matchMedia = original
    }
  })
  it('on phones keeps the summary and read-only notice on a board with no columns (#3455)', async () => {
    const original = window.matchMedia
    window.matchMedia = ((q: string) => ({
      matches: true, media: q, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    try {
      mockGetPublicBoard.mockResolvedValue({ ...fakeBoard, columns: [], cards: [] })
      renderSharePage()
      expect(await screen.findByTestId('share-board-summary')).toHaveTextContent('read-only snapshot')
      expect(screen.queryByLabelText('Column')).not.toBeInTheDocument()
    } finally {
      window.matchMedia = original
    }
  })

  it('a transient failure is retryable, not the revoked message', async () => {
    mockGetPublicBoard.mockRejectedValueOnce(Object.assign(new Error('500'), { response: { status: 500 } })).mockResolvedValueOnce(fakeBoard)
    renderSharePage()
    expect(await screen.findByRole('heading', { level: 1, name: "The board didn't load" })).toBeInTheDocument()
    expect(screen.queryByText('This board is no longer shared')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(await screen.findByTestId('share-board-page')).toBeInTheDocument()
    // The retried view's landmark takes the focus the button had (#2575).
    expect(screen.getByRole('main')).toHaveFocus()
  })
  it('announces a retry that fails again', async () => {
    mockGetPublicBoard.mockRejectedValue(new Error('500'))
    renderSharePage()
    fireEvent.click(await screen.findByRole('button', { name: 'Try again' }))
    expect(await screen.findByText("The board still didn't load.")).toHaveAttribute('role', 'status')
  })
  it('keeps Try again mounted and inert while the retry is in flight (#2575)', async () => {
    mockGetPublicBoard.mockRejectedValueOnce(new Error('500'))
    renderSharePage()
    const button = await screen.findByRole('button', { name: 'Try again' })
    mockGetPublicBoard.mockReturnValueOnce(new Promise(() => {}))
    button.focus()
    fireEvent.click(button)
    fireEvent.click(button)
    expect(button).toHaveFocus()
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveTextContent('Retrying')
    expect(mockGetPublicBoard).toHaveBeenCalledTimes(2)
  })

  it('a 404 is the revoked state', async () => {
    mockGetPublicBoard.mockRejectedValue(Object.assign(new Error('404'), { response: { status: 404 } }))
    renderSharePage()
    expect(await screen.findByTestId('share-expired-page')).toBeInTheDocument()
  })
})

describe('ShareBoardPage: no Children mode (#2370 item 13)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mockGetPublicBoard.mockResolvedValue({ ...fakeBoard, cards_can_have_children: true } as BoardPublic)
  })

  it('a public share link has no Show as and no Children mode, even with ?show=children&lane=', async () => {
    renderSharePage('valid-token-abc?show=children&lane=1')
    await waitFor(() => expect(screen.getByTestId('share-board-page')).toBeInTheDocument())
    expect(screen.queryByTestId('show-mode')).toBeNull()
    expect(screen.queryByRole('group', { name: 'Show as' })).toBeNull()
    expect(screen.queryByTestId('children-mode')).toBeNull()
    expect(screen.queryByTestId('lane-children-action')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Children/ })).toBeNull()
    expect(screen.getByText('My Shared Board')).toBeInTheDocument()
  })
})

describe('ShareBoardPage — long card text wraps on the read-only card (#2747)', () => {
  it('shows the whole title and label name with nothing clipped', async () => {
    vi.clearAllMocks()
    mockGetPublicBoard.mockResolvedValue({
      ...fakeBoard,
      labels: [{ ...fakeBoard.labels[0], name: 'Customer escalation' }],
    })
    renderSharePage()
    const label = await screen.findByText('Customer escalation')
    expect(label.className).toContain('break-words')
    const title = screen.getByText('Fix login bug')
    expect(title.className).toContain('break-words')
    expect(title.className).not.toContain('line-clamp')
  })
})

describe('ShareBoardPage — headers keep the wrapping layout by decision (#2937)', () => {
  it('column and lane names wrap in full; nothing on the page is a one-line clipped header', async () => {
    vi.clearAllMocks()
    mockGetPublicBoard.mockResolvedValue({
      ...fakeBoard,
      columns: [{ ...fakeBoard.columns[0], name: 'A very long column name that would not fit on one line' }, fakeBoard.columns[1]],
    })
    renderSharePage()
    const name = await screen.findByText('A very long column name that would not fit on one line')
    expect(name.className).toContain('break-words')
    expect(name.className).not.toContain('truncate')
    expect(name.closest('[data-testid="share-sub-columns"]')).toBeNull()
    const lane = screen.getByText(fakeBoard.swimlanes[0].name)
    expect(lane.className).toContain('break-words')
    expect(lane.className).not.toContain('truncate')
  })
})

describe('ShareBoardPage — swimlane values on the share (#3224)', () => {
  const lane2 = { id: 11, uid: 'lane2', name: 'Customer B', position: 1, color: '#10B981', is_collapsed: false, created_at: '' }
  const value = (uid: string, label: string, extra: Partial<NonNullable<BoardPublic['computed_values']>[number]> = {}) => ({
    uid, label, aggregate: 'sum' as const,
    number_format: { number_prefix: '$', number_suffix: '', number_decimals: 0 },
    lanes: [{ swimlane_id: 10, value: 450000, cards: 3, without_number: 2 }],
    ...extra,
  })
  const withValues = (values: NonNullable<BoardPublic['computed_values']>): BoardPublic => ({
    ...fakeBoard, swimlanes: [...fakeBoard.swimlanes, lane2], computed_values: values,
  })
  const asPhone = (matches: boolean) => {
    const original = window.matchMedia
    window.matchMedia = ((q: string) => ({
      matches, media: q, onchange: null,
      addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
    })) as unknown as typeof window.matchMedia
    return () => { window.matchMedia = original }
  }

  beforeEach(() => vi.clearAllMocks())

  it('draws the label and formatted number in the lane panel, from the payload only', async () => {
    mockGetPublicBoard.mockResolvedValue(withValues([
      value('a', 'Seats total'),
      value('b', 'Open cards', { aggregate: 'count', number_format: null, lanes: [{ swimlane_id: 10, value: 3, cards: 3, without_number: 0 }] }),
    ]))
    renderSharePage()
    const group = await screen.findByRole('group', { name: 'Swimlane values for Customer A' })
    expect(group).toHaveAttribute('data-testid', 'share-lane-values')
    expect(group).toHaveTextContent('Seats total $450,000')
    expect(group).toHaveTextContent('Seats total, $450,000, 2 cards have no number')
    // A count has no field, so no "have no number" clause.
    expect(group).toHaveTextContent('Open cards, 3')
    expect(group).not.toHaveTextContent(/of shown|shown cards only|whole/)
    expect(screen.queryByTestId('swimlane-value-placeholder')).not.toBeInTheDocument()
    // The share never reads the authenticated computed-values endpoint.
    expect(cvSpy.list).not.toHaveBeenCalled()
    expect(cvSpy.results).not.toHaveBeenCalled()
  })

  it('leaves out a value with no entry for a lane, and a lane with none renders nothing', async () => {
    mockGetPublicBoard.mockResolvedValue(withValues([value('a', 'Seats total')]))
    renderSharePage()
    await screen.findByRole('group', { name: 'Swimlane values for Customer A' })
    expect(screen.queryByRole('group', { name: 'Swimlane values for Customer B' })).not.toBeInTheDocument()
  })

  it('shows two values and the rest behind a +N pill', async () => {
    mockGetPublicBoard.mockResolvedValue(withValues([value('a', 'One'), value('b', 'Two'), value('c', 'Three')]))
    renderSharePage()
    const toggle = await screen.findByRole('button', { name: 'Show 1 more value for Customer A' })
    expect(screen.queryByText('Three')).not.toBeInTheDocument()
    fireEvent.click(toggle)
    expect(screen.getByText('Three')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show fewer values for Customer A' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('renders as before with no values or an older server', async () => {
    mockGetPublicBoard.mockResolvedValue(fakeBoard)
    renderSharePage()
    await screen.findByTestId('share-board-page')
    expect(screen.queryByTestId('share-lane-values')).not.toBeInTheDocument()
  })

  it('shows lane-wide values inside the lane header card on phones', async () => {
    const restore = asPhone(true)
    try {
      mockGetPublicBoard.mockResolvedValue(withValues([value('a', 'Seats total')]))
      renderSharePage()
      const group = await screen.findByRole('group', { name: 'Swimlane values for Customer A' })
      expect(group).toHaveAttribute('data-testid', 'phone-lane-values')
      expect(screen.getByRole('region', { name: 'Customer A' })).toContainElement(group)
      // The column select does not filter lane-wide values.
      // The picker is a SelectDropdown button; assert the pick took effect, or this proves nothing.
      const picker = screen.getByRole('combobox', { name: /Column/ })
      fireEvent.click(picker)
      fireEvent.click(screen.getByRole('option', { name: /^Done/ }))
      expect(screen.getByRole('combobox', { name: /Column/ })).toHaveTextContent(/Done/)
      expect(screen.getByRole('group', { name: 'Swimlane values for Customer A' })).toHaveTextContent('$450,000')
    } finally {
      restore()
    }
  })
})
