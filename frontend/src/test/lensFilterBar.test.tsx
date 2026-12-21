import { describe, it, expect, vi, afterEach } from 'vitest'
import { useEffect, useState } from 'react'
import { render, screen, fireEvent, act, cleanup, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import LensFilterBar from '../components/Board/Lens/LensFilterBar'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import { stallEventLoopAfterWaitFor } from './eventLoopStall'

function setup(overrides: Partial<React.ComponentProps<typeof LensFilterBar>> = {}) {
  const props: React.ComponentProps<typeof LensFilterBar> = {
    state: 'all',
    closedLimit: '50',
    milestone: '',
    labels: [],
    assignee: '',
    q: '',
    availableMilestones: ['1.2', '0.3'],
    availableLabels: ['backend', 'bug'],
    availableAssignees: ['alice', 'bob'],
    activeCount: 0,
    onStateChange: vi.fn(),
    onClosedLimitChange: vi.fn(),
    onMilestoneChange: vi.fn(),
    onLabelsChange: vi.fn(),
    onAssigneeChange: vi.fn(),
    onQChange: vi.fn(),
    onClear: vi.fn(),
    ...overrides,
  }
  render(<LensFilterBar {...props} />)
  return props
}

describe('LensFilterBar hide control (#2459)', () => {
  afterEach(cleanup)

  it('renders the trailing hide chevron only when onHide is given, and calls it on click', () => {
    setup()
    expect(screen.queryByRole('button', { name: 'Hide filter bar' })).not.toBeInTheDocument()
    cleanup()
    const onHide = vi.fn()
    setup({ onHide })
    const btn = screen.getByRole('button', { name: 'Hide filter bar' })
    expect(btn).toHaveAttribute('aria-keyshortcuts', 'f')
    expect(btn).toHaveClass('max-[599px]:w-11', 'max-[599px]:h-11')
    fireEvent.click(btn)
    expect(onHide).toHaveBeenCalledTimes(1)
  })

  it('the chevron tooltip uses the one filter bar name the panel switch uses (#2691)', async () => {
    const user = userEvent.setup()
    setup({ onHide: vi.fn() })
    await user.hover(screen.getByRole('button', { name: 'Hide filter bar' }))
    expect(await screen.findByText('Hide the filter bar (F)')).toBeInTheDocument()
  })
})

describe('LensFilterBar', () => {
  afterEach(() => {
    cleanup()
    vi.useRealTimers()
  })

  it('renders state, milestone, label, assignee, and text controls', () => {
    setup()
    expect(screen.getByText('State: All')).toBeInTheDocument()
    expect(screen.getByLabelText('Filter by milestone')).toBeInTheDocument()
    expect(screen.getByText('Label')).toBeInTheDocument()
    expect(screen.getByLabelText('Filter by assignee')).toBeInTheDocument()
    expect(screen.getByLabelText('Filter issues by title or number')).toBeInTheDocument()
  })

  it('offers "(no milestone)" as an explicit milestone option', () => {
    setup()
    const opts = document.querySelectorAll('#lens-milestone-options option')
    // Leads the list — "no milestone" is a first-class choice, not a discovery.
    expect((opts[0] as HTMLOptionElement).value).toBe('(no milestone)')
  })

  it('maps the "(no milestone)" option to the __none__ sentinel', () => {
    vi.useFakeTimers()
    const props = setup()
    act(() => {
      fireEvent.change(screen.getByLabelText('Filter by milestone'), {
        target: { value: '(no milestone)' },
      })
      vi.advanceTimersByTime(400)
    })
    expect(props.onMilestoneChange).toHaveBeenCalledWith('__none__')
  })

  it('shows the friendly label when the __none__ sentinel is active', () => {
    setup({ milestone: '__none__' })
    expect(screen.getByLabelText('Filter by milestone')).toHaveValue('(no milestone)')
  })

  it('lists available labels and assignees as options', async () => {
    const user = userEvent.setup()
    setup()
    await user.click(screen.getByRole('button', { name: /Label/ }))
    expect(screen.getByLabelText('backend')).toBeInTheDocument()
    expect(screen.getByLabelText('bug')).toBeInTheDocument()

    const assigneeOpts = document.querySelectorAll('#lens-assignee-options option')
    expect(Array.from(assigneeOpts).map((o) => (o as HTMLOptionElement).value)).toEqual([
      'alice',
      'bob',
    ])
  })

  it('calls onLabelsChange when a label is ticked', async () => {
    const user = userEvent.setup()
    const props = setup()
    await user.click(screen.getByRole('button', { name: /Label/ }))
    await user.click(screen.getByLabelText('bug'))
    expect(props.onLabelsChange).toHaveBeenCalledWith(['bug'])
  })

  it('surfaces the label cap once the maximum is selected', () => {
    setup({ labels: ['a', 'b', 'c', 'd', 'e'], availableLabels: ['a', 'b', 'c', 'd', 'e', 'f'] })
    expect(screen.getByText('max 5 labels')).toBeInTheDocument()
  })

  it('does not show the label cap hint below the maximum', () => {
    setup({ labels: ['a'] })
    expect(screen.queryByText(/max 5/)).not.toBeInTheDocument()
  })

  it('refuses a label past the cap instead of silently dropping another one', async () => {
    // The serializer sorts and slices, so letting a sixth click through would
    // evict whichever label sorts last — routinely one the user never touched,
    // with the click appearing to have succeeded. Refuse it at the click instead.
    const user = userEvent.setup()
    const props = setup({
      labels: ['a', 'b', 'c', 'd', 'e'],
      availableLabels: ['a', 'b', 'c', 'd', 'e', 'zebra'],
    })
    await user.click(screen.getByRole('button', { name: /Label/ }))
    await user.click(screen.getByLabelText('zebra'))
    expect(props.onLabelsChange).not.toHaveBeenCalled()
  })

  it('still allows deselecting at the cap, so the control is never a dead end', async () => {
    const user = userEvent.setup()
    const props = setup({
      labels: ['a', 'b', 'c', 'd', 'e'],
      availableLabels: ['a', 'b', 'c', 'd', 'e', 'zebra'],
    })
    await user.click(screen.getByRole('button', { name: /Label/ }))
    await user.click(screen.getByLabelText('a'))
    expect(props.onLabelsChange).toHaveBeenCalledWith(['b', 'c', 'd', 'e'])
  })

  it('announces the cap in a live region rather than a bare hint', () => {
    setup({ labels: ['a', 'b', 'c', 'd', 'e'] })
    // The cap makes further clicks do nothing, so a screen-reader user has to be
    // told it was reached — a sibling span with no role conveys nothing.
    expect(screen.getByRole('status')).toHaveTextContent('max 5 labels')
  })

  it('clears the milestone and assignee inputs on Escape', async () => {
    const user = userEvent.setup()
    setup({ milestone: '1.2', assignee: 'alice' })
    const milestone = screen.getByLabelText('Filter by milestone')
    await user.click(milestone)
    await user.keyboard('{Escape}')
    expect(milestone).toHaveValue('')

    const assignee = screen.getByLabelText('Filter by assignee')
    await user.click(assignee)
    await user.keyboard('{Escape}')
    expect(assignee).toHaveValue('')
  })

  it('debounces the assignee commit (does not fetch per keystroke)', () => {
    vi.useFakeTimers()
    const props = setup()
    act(() => {
      fireEvent.change(screen.getByLabelText('Filter by assignee'), {
        target: { value: 'alice' },
      })
    })
    expect(props.onAssigneeChange).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(props.onAssigneeChange).toHaveBeenCalledWith('alice')
  })

  it('lists available milestones as datalist options', () => {
    setup()
    const opts = document.querySelectorAll('#lens-milestone-options option')
    // The "(no milestone)" sentinel leads; the fetched titles follow in order.
    expect(Array.from(opts).map((o) => (o as HTMLOptionElement).value)).toEqual([
      '(no milestone)',
      '1.2',
      '0.3',
    ])
  })

  it('calls onQChange on text input', async () => {
    const user = userEvent.setup()
    const props = setup()
    await user.type(screen.getByLabelText('Filter issues by title or number'), 'x')
    expect(props.onQChange).toHaveBeenCalledWith('x')
  })

  it('debounces the milestone commit (does not fetch per keystroke)', () => {
    vi.useFakeTimers()
    const props = setup()
    const input = screen.getByLabelText('Filter by milestone')
    act(() => {
      fireEvent.change(input, { target: { value: '0.3' } })
    })
    expect(props.onMilestoneChange).not.toHaveBeenCalled()
    act(() => {
      vi.advanceTimersByTime(400)
    })
    expect(props.onMilestoneChange).toHaveBeenCalledWith('0.3')
  })

  it('shows Clear only when filters are active and calls onClear', async () => {
    const user = userEvent.setup()
    const props = setup({ activeCount: 2 })
    const clear = screen.getByRole('button', { name: 'Clear' })
    await user.click(clear)
    expect(props.onClear).toHaveBeenCalled()
  })

  it('hides Clear when no filters are active', () => {
    setup({ activeCount: 0 })
    expect(screen.queryByRole('button', { name: 'Clear' })).not.toBeInTheDocument()
  })

  it('syncs external milestone and assignee changes (Clear, a shared URL) back into the inputs', () => {
    const props: React.ComponentProps<typeof LensFilterBar> = {
      state: 'all', closedLimit: '50', milestone: '1.2', labels: [], assignee: 'alice', q: '',
      availableMilestones: [], availableLabels: [], availableAssignees: [], activeCount: 2,
      onStateChange: vi.fn(), onClosedLimitChange: vi.fn(), onMilestoneChange: vi.fn(), onLabelsChange: vi.fn(),
      onAssigneeChange: vi.fn(), onQChange: vi.fn(), onClear: vi.fn(),
    }
    const { rerender } = render(<LensFilterBar {...props} />)
    rerender(<LensFilterBar {...props} milestone="__none__" assignee="bob" />)
    expect(screen.getByLabelText('Filter by milestone')).toHaveValue('(no milestone)')
    expect(screen.getByLabelText('Filter by assignee')).toHaveValue('bob')
    rerender(<LensFilterBar {...props} milestone="" assignee="" />)
    expect(screen.getByLabelText('Filter by milestone')).toHaveValue('')
    expect(screen.getByLabelText('Filter by assignee')).toHaveValue('')
  })

  // #1319: the milestone and assignee buffers used to be synced from their
  // props by a useEffect, which also runs on mount. Mounted after a fetch
  // (outside act()), an edit landing between the commit and that effect was
  // overwritten by it. See ./eventLoopStall for the window.
  it.each([
    ['Filter by milestone', '1.2', '0.3'],
    ['Filter by assignee', 'alice', 'bob'],
  ])('keeps a %s edit typed before the mount effects run (#1319)', async (label, initial, typed) => {
    let mountEffectsRan = false
    function Probe() {
      useEffect(() => { mountEffectsRan = true }, [])
      return null
    }
    function MountAfterFetch() {
      const [ready, setReady] = useState(false)
      useEffect(() => { void Promise.resolve().then(() => setReady(true)) }, [])
      if (!ready) return null
      return (
        <>
          <LensFilterBar
            state="all" closedLimit="50" onClosedLimitChange={vi.fn()} milestone="1.2" labels={[]} assignee="alice" q=""
            availableMilestones={[]} availableLabels={[]} availableAssignees={[]} activeCount={0}
            onStateChange={vi.fn()} onMilestoneChange={vi.fn()} onLabelsChange={vi.fn()}
            onAssigneeChange={vi.fn()} onQChange={vi.fn()} onClear={vi.fn()}
          />
          <Probe />
        </>
      )
    }
    render(<MountAfterFetch />)
    const input = await waitFor(() => {
      const el = screen.getByLabelText(label)
      stallEventLoopAfterWaitFor()
      return el
    })
    expect(input).toHaveValue(initial)
    // Proves the test is inside the window: effects from that commit are still pending.
    expect(mountEffectsRan).toBe(false)
    fireEvent.change(input, { target: { value: typed } })
    expect(screen.getByLabelText(label)).toHaveValue(typed)
  })
})

describe('LensFilterBar — Escape in the text inputs (#1860)', () => {
  it('clears the title filter without reaching the lens focus-exit handler', async () => {
    const user = userEvent.setup()
    const onLower = vi.fn()
    const onQChange = vi.fn()
    render(<><EscapeLowerHandlers onLower={onLower} /><LensFilterBar state="all" closedLimit="50" onClosedLimitChange={vi.fn()} milestone="" labels={[]} assignee="" q="x" availableMilestones={[]} availableLabels={[]} availableAssignees={[]} activeCount={0} onStateChange={vi.fn()} onMilestoneChange={vi.fn()} onLabelsChange={vi.fn()} onAssigneeChange={vi.fn()} onQChange={onQChange} onClear={vi.fn()} /></>)
    await user.click(screen.getByLabelText('Filter issues by title or number'))
    await user.keyboard('{Escape}')
    expect(onQChange).toHaveBeenCalledWith('')
    expect(onLower).not.toHaveBeenCalled()
  })
})

describe('LensFilterBar closed-issue limit (#1581)', () => {
  afterEach(cleanup)

  it('shows the default limit on the trigger and reports a new choice', async () => {
    const user = userEvent.setup()
    const props = setup()
    await user.click(screen.getByRole('button', { name: /Closed: Last 50/ }))
    await user.click(screen.getByRole('menuitem', { name: 'Closed: Hidden' }))
    expect(props.onClosedLimitChange).toHaveBeenCalledWith('0')
  })

  it('shows a non-default choice on the trigger', () => {
    setup({ closedLimit: 'all' })
    expect(screen.getByRole('button', { name: /Closed: All/ })).toBeInTheDocument()
  })

  it('steps aside when a state filter is set', () => {
    setup({ state: 'open' })
    expect(screen.queryByRole('button', { name: /Closed:/ })).not.toBeInTheDocument()
  })
})
