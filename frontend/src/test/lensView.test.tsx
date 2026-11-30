import { describe, it, expect, vi, beforeEach } from 'vitest'
import { useState } from 'react'
import { render, screen, fireEvent, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import LensView from '../components/Board/Lens/LensView'
import type { LensConnection } from '../types'

// LensView had no test file at all before this. The two behaviors pinned here are
// the ones the #1064 toolbar split moved or changed and that nothing else covers:
// the `showFilters` gate (the filter row's visibility now lives in BoardView and
// arrives as a prop) and the "*" collapse-all sentinel's resolution against the
// live lane set.

const refresh = vi.fn()
const mockUseLensData = vi.fn()
vi.mock('../hooks/useLensData', () => ({
  useLensData: (...args: unknown[]) => mockUseLensData(...args),
}))

const conn = {
  id: 1,
  provider: 'gitlab',
  repo_slug: 'acme/widgets',
  column_dim: 'status',
  swimlane_dim: 'milestone',
} as unknown as LensConnection

function lensData(laneKeys: string[]) {
  return {
    columns: [{ key: 'open', label: 'Open' }],
    swimlanes: laneKeys.map((k) => ({ key: k, label: k })),
    // One issue per lane: LensGrid renders a repo-level empty state when the
    // issue list is empty, so a lane-less fixture never reaches the swimlane rows.
    issues: laneKeys.map((k, i) => ({
      number: i + 1,
      title: `issue in ${k}`,
      url: `https://gitlab.com/acme/widgets/-/issues/${i + 1}`,
      state: 'open',
      labels: [],
      assignees: [],
      milestone: null,
      milestone_due: null,
      milestone_state: null,
      column_keys: ['open'],
      swimlane_keys: [k],
    })),
    fetched_at: new Date().toISOString(),
    source: { provider: 'gitlab', repo: 'acme/widgets', url: 'https://gitlab.com/acme/widgets' },
    truncated: false,
    available_milestones: [],
  }
}

function setup(url: string, showFilters = false, laneKeys = ['v1', 'v2', 'v3'], data?: unknown) {
  mockUseLensData.mockReturnValue({
    data: data ?? lensData(laneKeys), error: null, loading: false, refetching: false, refresh,
  })
  return render(
    <MemoryRouter initialEntries={[url]}>
      <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters={showFilters} />
    </MemoryRouter>,
  )
}

/** Fixture whose single issue carries labels and assignees, for the suggestion tests. */
function labelledData() {
  const base = lensData(['v1'])
  base.issues[0].labels = [
    { name: 'bug', color: 'd73a4a' },
    { name: 'backend', color: '0075ca' },
  ] as never
  base.issues[0].assignees = [{ username: 'alice', avatar_url: '' }] as never
  return base
}

describe('LensView', () => {
  beforeEach(() => vi.clearAllMocks())

  it('auth_required links "Manage connected accounts" to the Security tab (#1740)', () => {
    mockUseLensData.mockReturnValue({
      data: null, error: { code: 'auth_required', detail: 'Connect' }, loading: false, refetching: false, refresh,
    })
    render(
      <MemoryRouter initialEntries={['/']}>
        <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters={false} />
      </MemoryRouter>,
    )
    expect(screen.getByRole('link', { name: 'Manage connected accounts' })).toHaveAttribute('href', '/settings?tab=security')
  })

  it('Try again hands focus to the view before the spinner replaces the error (#2575)', () => {
    mockUseLensData.mockReturnValue({
      data: null, error: { code: 'provider_error', detail: 'down' }, loading: false, refetching: false, refresh,
    })
    const { container } = render(
      <MemoryRouter initialEntries={['/']}>
        <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters={false} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
    expect(refresh).toHaveBeenCalled()
    expect(container.firstElementChild).toHaveFocus()
  })

  it('reports the lane count only once lanes exist, so the toolbar never says "0 lanes" (#2323)', () => {
    const onLaneCountChange = vi.fn()
    mockUseLensData.mockReturnValue({ data: null, error: null, loading: true, refetching: false, refresh })
    const { rerender } = render(
      <MemoryRouter>
        <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters={false} onLaneCountChange={onLaneCountChange} />
      </MemoryRouter>,
    )
    expect(onLaneCountChange).toHaveBeenLastCalledWith(undefined)
    mockUseLensData.mockReturnValue({ data: lensData(['v1', 'v2']), error: null, loading: false, refetching: false, refresh })
    rerender(
      <MemoryRouter>
        <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters={false} onLaneCountChange={onLaneCountChange} />
      </MemoryRouter>,
    )
    expect(onLaneCountChange).toHaveBeenLastCalledWith(2)
    // An empty lens has no swimlanes; fall back to the count-less wording.
    mockUseLensData.mockReturnValue({ data: lensData([]), error: null, loading: false, refetching: false, refresh })
    rerender(
      <MemoryRouter>
        <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters={false} onLaneCountChange={onLaneCountChange} />
      </MemoryRouter>,
    )
    expect(onLaneCountChange).toHaveBeenLastCalledWith(undefined)
  })

  // #2814: the count used to be reported by a passive effect, a later task than the commit that draws the lanes.
  // The data arrives from a state update outside act, as a real read does, and the MutationObserver reads the
  // calls right after that commit's DOM writes.
  it('reports the lane count in the same commit that draws the lanes (#2814)', async () => {
    let answer!: (data: unknown) => void
    mockUseLensData.mockImplementation(function useDeferredLensData() {
      const [data, setData] = useState<unknown>(null)
      answer = setData
      return { data, error: null, loading: data === null, refetching: false, refresh }
    })
    const onLaneCountChange = vi.fn()
    render(
      <MemoryRouter>
        <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters={false} onLaneCountChange={onLaneCountChange} />
      </MemoryRouter>,
    )
    const atLanes = new Promise<unknown>((resolve) => {
      const mo = new MutationObserver(() => {
        if (!document.querySelector('[aria-label="Collapse v1"]')) return
        mo.disconnect()
        resolve(onLaneCountChange.mock.lastCall?.[0])
      })
      mo.observe(document.body, { childList: true, subtree: true })
    })
    void Promise.resolve().then(() => answer(lensData(['v1', 'v2'])))
    expect(await atLanes).toBe(2)
  })

  it('hides the filter row unless showFilters is set', () => {
    setup('/')
    expect(screen.queryByRole('button', { name: /clear filters/i })).not.toBeInTheDocument()
  })

  it('the filter row hide control calls onHideFilters (#2459)', () => {
    const onHideFilters = vi.fn()
    mockUseLensData.mockReturnValue({
      data: lensData(['v1']), error: null, loading: false, refetching: false, refresh,
    })
    render(
      <MemoryRouter initialEntries={['/']}>
        <LensView boardId={5} connection={conn} cardLayout="expanded" showFilters onHideFilters={onHideFilters} />
      </MemoryRouter>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Hide filter bar' }))
    expect(onHideFilters).toHaveBeenCalledTimes(1)
  })

  it('renders every swimlane expanded by default', () => {
    setup('/')
    for (const k of ['v1', 'v2', 'v3']) {
      expect(screen.getByRole('button', { name: `Collapse ${k}` })).toBeInTheDocument()
    }
  })

  it('resolves the "*" collapse-all sentinel against the live lane set', () => {
    setup('/?lens_collapsed=*')
    for (const k of ['v1', 'v2', 'v3']) {
      expect(screen.getByRole('button', { name: `Expand ${k}` })).toBeInTheDocument()
    }
  })

  it('ignores collapsed keys for lanes that no longer exist', () => {
    // A re-pivot or a filter can shrink the lane set while stale keys linger in
    // the URL. They must not affect the lanes that are actually on screen.
    setup('/?lens_collapsed=gone-1,gone-2,v1')
    expect(screen.getByRole('button', { name: 'Expand v1' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Collapse v2' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Collapse v3' })).toBeInTheDocument()
  })

  it('collapsing one lane while stale keys linger does not collapse the board', async () => {
    // Regression guard: the write path used to build its working set from the raw
    // URL list without filtering against live lanes, so stale keys inflated the
    // count and tripped the ">= laneKeys.size" collapse-all normalization.
    const user = userEvent.setup()
    setup('/?lens_collapsed=gone-1,gone-2,v1')
    await user.click(screen.getByRole('button', { name: 'Collapse v2' }))
    expect(screen.getByRole('button', { name: 'Collapse v3' })).toBeInTheDocument()
  })

  it('focus and exit-focus work through the stable ref-based handlers (#1088)', async () => {
    const user = userEvent.setup()
    setup('/')
    await user.click(screen.getByRole('button', { name: 'Focus on v2' }))
    // Focused: only v2 remains and its button flips to "Exit focus".
    expect(screen.queryByRole('button', { name: 'Collapse v1' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Focus on v2' })).not.toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: 'Exit focus' })[0])
    for (const k of ['v1', 'v2', 'v3']) {
      expect(screen.getByRole('button', { name: `Collapse ${k}` })).toBeInTheDocument()
    }
    expect(screen.getByRole('button', { name: 'Focus on v2' })).toBeInTheDocument()
  })

  it('drops a focus key that does not match a live lane', () => {
    setup('/?lens_focus=nonexistent')
    expect(screen.queryByRole('button', { name: 'Exit focus' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Collapse v1' })).toBeInTheDocument()
  })

  it('passes the server-side filters from the URL into the fetch', () => {
    setup('/?state=open&milestone=1.2&labels=bug,backend&assignee=alice', true)
    expect(mockUseLensData).toHaveBeenCalledWith(5, {
      columnDim: 'status',
      swimlaneDim: 'milestone',
      filters: {
        state: 'open',
        milestone: '1.2',
        // Canonicalized on read so a hand-edited or reordered shared link lands on
        // the same server cache key the UI would have produced.
        labels: ['backend', 'bug'],
        assignee: 'alice',
      },
    })
  })

  it('derives label and assignee suggestions from the fetched issues', async () => {
    const user = userEvent.setup()
    setup('/', true, ['v1'], labelledData())
    await user.click(screen.getByRole('button', { name: /Label/ }))
    expect(screen.getByLabelText('backend')).toBeInTheDocument()
    expect(screen.getByLabelText('bug')).toBeInTheDocument()

    const opts = document.querySelectorAll('#lens-assignee-options option')
    expect(Array.from(opts).map((o) => (o as HTMLOptionElement).value)).toEqual(['alice'])
  })

  it('orders label suggestions with localeCompare, not UTF-16 code-unit order (#1372)', async () => {
    // A bare `.sort()` compares code units, so every uppercase letter sorts before
    // every lowercase one ("Zebra" before "ant" before "café"). That is not the
    // order a reader of a user-visible label list expects; pin the locale-aware
    // order instead so a regression back to the bare sort fails loudly.
    const user = userEvent.setup()
    const data = lensData(['v1'])
    data.issues[0].labels = [
      { name: 'Zebra', color: 'd73a4a' },
      { name: 'ant', color: '0075ca' },
      { name: 'café', color: '0075ca' },
    ] as never
    setup('/', true, ['v1'], data)
    await user.click(screen.getByRole('button', { name: /Label/ }))

    const group = screen.getByRole('group', { name: /Label/ })
    const names = Array.from(group.querySelectorAll('input[type="checkbox"]')).map(
      (input) => input.closest('label')?.textContent?.trim(),
    )
    expect(names).toEqual(['ant', 'café', 'Zebra'])
  })

  it('orders assignee suggestions with localeCompare, not UTF-16 code-unit order (#1372)', async () => {
    // Same regression guard as the label-suggestion test above, for the sibling
    // `availableAssignees` sort in LensView.
    const data = lensData(['v1'])
    data.issues[0].assignees = [
      { username: 'Zoe', avatar_url: '' },
      { username: 'ana', avatar_url: '' },
      { username: 'émile', avatar_url: '' },
    ] as never
    setup('/', true, ['v1'], data)

    const opts = document.querySelectorAll('#lens-assignee-options option')
    expect(Array.from(opts).map((o) => (o as HTMLOptionElement).value)).toEqual([
      'ana',
      'émile',
      'Zoe',
    ])
  })

  it('keeps an active label in the suggestion list even when nothing in the response carries it', async () => {
    // Label filtering is SERVER-SIDE, so a filtered response only contains issues
    // that match. Deriving the menu from the current response alone would collapse
    // it to the selection and make a second label unaddable.
    const user = userEvent.setup()
    setup('/?labels=from-a-shared-link', true, ['v1'])
    await user.click(screen.getByRole('button', { name: /Label/ }))
    expect(screen.getByLabelText('from-a-shared-link')).toBeInTheDocument()
  })

  it('counts every active filter dimension and clears them all', async () => {
    const user = userEvent.setup()
    setup('/?state=open&milestone=1.2&labels=bug&assignee=alice&q=pag', true)
    expect(screen.getByText(/5 filters/)).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Clear' }))
    expect(screen.queryByText(/filters ·/)).not.toBeInTheDocument()
  })

  it('writes a label selection to the URL, canonicalized, and re-fetches', async () => {
    // Read-direction (URL -> fetch filters) is covered above; this is the write
    // direction — LensFilterBar's onLabelsChange must flow through setLabels's
    // serializeLensLabels canonicalization and back out through the URL-read path
    // on the next render, landing on the exact same filters shape a shared link
    // carrying ?labels=bug would produce.
    const user = userEvent.setup()
    setup('/', true, ['v1'], labelledData())
    mockUseLensData.mockClear()
    await user.click(screen.getByRole('button', { name: /Label/ }))
    await user.click(screen.getByLabelText('bug'))
    expect(mockUseLensData).toHaveBeenLastCalledWith(
      5,
      expect.objectContaining({
        filters: expect.objectContaining({ labels: ['bug'] }),
      }),
    )
  })

  it('writes a debounced, trimmed assignee filter to the URL and re-fetches', () => {
    vi.useFakeTimers()
    setup('/', true, ['v1'])
    mockUseLensData.mockClear()
    const input = screen.getByLabelText('Filter by assignee')
    act(() => {
      fireEvent.change(input, { target: { value: '  alice  ' } })
      vi.advanceTimersByTime(400)
    })
    expect(mockUseLensData).toHaveBeenLastCalledWith(
      5,
      expect.objectContaining({
        filters: expect.objectContaining({ assignee: 'alice' }),
      }),
    )
    vi.useRealTimers()
  })

  describe('closed-issue limit (#1581)', () => {
    it('passes a non-default limit from the URL into the fetch', () => {
      setup('/?closed_limit=0', true)
      expect(mockUseLensData).toHaveBeenLastCalledWith(
        5, expect.objectContaining({ filters: expect.objectContaining({ closedLimit: '0' }) }),
      )
    })

    it('sends closed_limit=50 explicitly by default, since the API default is all', () => {
      // The API keeps its pre-#1581 default (all) for the 1.x contract, so the
      // SPA's 50 must be on the request whenever no state filter is set.
      for (const url of ['/', '/?closed_limit=50', '/?closed_limit=bogus']) {
        mockUseLensData.mockClear()
        const { unmount } = setup(url, true)
        const [, opts] = mockUseLensData.mock.calls.at(-1) as [number, { filters: { closedLimit?: string } }]
        expect(opts.filters.closedLimit, url).toBe('50')
        unmount()
      }
    })

    it('omits the limit under a state filter', () => {
      setup('/?state=open&closed_limit=0', true)
      const [, opts] = mockUseLensData.mock.calls.at(-1) as [number, { filters: { closedLimit?: string } }]
      expect(opts.filters.closedLimit).toBeUndefined()
    })

    it('writes a choice to the URL and re-fetches, and Clear resets it', async () => {
      const user = userEvent.setup()
      setup('/', true, ['v1'])
      mockUseLensData.mockClear()
      await user.click(screen.getByRole('button', { name: /Closed: Last 50/ }))
      await user.click(screen.getByRole('menuitem', { name: 'Closed: Last 100' }))
      expect(mockUseLensData).toHaveBeenLastCalledWith(
        5, expect.objectContaining({ filters: expect.objectContaining({ closedLimit: '100' }) }),
      )
      expect(screen.getByText(/1 filter ·/)).toBeInTheDocument()
      await user.click(screen.getByRole('button', { name: 'Clear' }))
      const [, opts] = mockUseLensData.mock.calls.at(-1) as [number, { filters: { closedLimit?: string } }]
      expect(opts.filters.closedLimit).toBe('50')
    })

    it('counts only open issues in the cap warning when a closed limit applied', () => {
      const data = lensData(['v1', 'v2'])
      ;(data.issues[1] as { state: string }).state = 'closed'
      setup('/', false, ['v1', 'v2'], { ...data, truncated: true, closed_limit: 50, closed_truncated: true })
      expect(screen.getByText(/Showing first 1 open issue$/)).toBeInTheDocument()
      expect(screen.getByTestId('lens-closed-note')).toHaveTextContent('50 most recently updated')
    })
  })
})
