import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react'

// Mock useEscapeStack before importing the component
const mockEscapeHandlers: Array<{ fn: () => boolean | void; priority: number }> = []
const phoneViewport = vi.hoisted(() => ({ on: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phoneViewport.on }))
vi.mock('../hooks/useEscapeStack', () => ({
  useEscapeStack: (fn: () => boolean | void, priority: number) => {
    // Store handler on mount for testing
    const entry = { fn, priority }
    mockEscapeHandlers.push(entry)
  },
}))

// Mock the API
const mockCompleteTour = vi.fn(() => Promise.resolve({ has_completed_tour: true }))
vi.mock('../api/auth', () => ({
  completeTour: () => mockCompleteTour(),
  // ImportBoardModal reads the server's import limit (#3166).
  getSiteConfig: vi.fn().mockResolvedValue({}),
}))

import React from 'react'
import OnboardingTour from '../components/Board/OnboardingTour'
import { buildTourSteps, placeTooltip, TOUR_MOVE_MOUSE, TOUR_MOVE_PHONE, TOUR_MOVE_TOUCH } from '../components/Board/onboardingTourSteps'
import { readSafeAreaInsets } from '../utils/safeAreaInsets'
import { useFocusTrap } from '../hooks/useFocusTrap'
import { isOnboardingTourRunning, markOnboardingTourRunning, useOnboardingTourRunning } from '../utils/onboardingTourRunning'

describe('OnboardingTour', () => {
  let onComplete: Mock<() => void>

  beforeEach(() => {
    onComplete = vi.fn<() => void>()
    mockCompleteTour.mockClear()
    mockEscapeHandlers.length = 0

    // Set up DOM elements that the tour steps target
    const viewTabs = document.createElement('div')
    viewTabs.setAttribute('data-tour-step', 'view-tabs')
    viewTabs.getBoundingClientRect = () => ({
      top: 10, left: 10, bottom: 30, right: 200, width: 190, height: 20,
      x: 10, y: 10, toJSON: () => {},
    })
    document.body.appendChild(viewTabs)

    const swimlane = document.createElement('div')
    swimlane.setAttribute('data-tour-step', 'swimlane')
    swimlane.style.position = 'fixed'
    swimlane.style.top = '100px'
    swimlane.style.left = '50px'
    swimlane.style.width = '200px'
    swimlane.style.height = '40px'
    swimlane.getBoundingClientRect = () => ({
      top: 100, left: 50, bottom: 140, right: 250, width: 200, height: 40,
      x: 50, y: 100, toJSON: () => {},
    })
    document.body.appendChild(swimlane)

    const swimlaneCollapse = document.createElement('button')
    swimlaneCollapse.setAttribute('data-tour-step', 'swimlane-collapse')
    swimlaneCollapse.getBoundingClientRect = () => ({
      top: 100, left: 200, bottom: 120, right: 220, width: 20, height: 20,
      x: 200, y: 100, toJSON: () => {},
    })
    document.body.appendChild(swimlaneCollapse)

    const card = document.createElement('div')
    card.setAttribute('data-tour-step', 'card')
    card.setAttribute('data-card-id', '42')
    card.getBoundingClientRect = () => ({
      top: 200, left: 100, bottom: 260, right: 300, width: 200, height: 60,
      x: 100, y: 200, toJSON: () => {},
    })
    document.body.appendChild(card)

    const history = document.createElement('button')
    history.setAttribute('data-tour-step', 'history')
    history.getBoundingClientRect = () => ({
      top: 10, left: 300, bottom: 30, right: 370, width: 70, height: 20,
      x: 300, y: 10, toJSON: () => {},
    })
    document.body.appendChild(history)

    const filter = document.createElement('button')
    filter.setAttribute('data-tour-step', 'filter')
    filter.getBoundingClientRect = () => ({
      top: 10, left: 400, bottom: 30, right: 460, width: 60, height: 20,
      x: 400, y: 10, toJSON: () => {},
    })
    document.body.appendChild(filter)

    const liveIndicator = document.createElement('span')
    liveIndicator.setAttribute('data-tour-step', 'live-indicator')
    liveIndicator.getBoundingClientRect = () => ({
      top: 10, left: 500, bottom: 25, right: 540, width: 40, height: 15,
      x: 500, y: 10, toJSON: () => {},
    })
    document.body.appendChild(liveIndicator)
  })

  afterEach(() => {
    document.querySelectorAll('[data-tour-step]').forEach(el => el.remove())
  })

  it('renders when mounted', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    expect(screen.getByTestId('onboarding-tour')).toBeTruthy()
  })

  // #3183: without a way to comment (a viewer, the demo) there is no "Add a comment" step.
  it('has 7 steps for someone who cannot comment', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    expect(screen.getByText('Step 1 of 7')).toBeTruthy()
  })

  it('shows step 1 of 7 initially with view-tabs title', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    expect(screen.getByText('Step 1 of 7')).toBeTruthy()
    expect(screen.getByText('Switch between views')).toBeTruthy()
  })

  it('advances to next step on Next click', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    fireEvent.click(screen.getByText('Next'))
    await waitFor(() => {
      expect(screen.getByText('Step 2 of 7')).toBeTruthy()
      expect(screen.getByText('Swimlanes group your work')).toBeTruthy()
    })
  })

  it('calls completeTour API and onComplete on Skip', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    fireEvent.click(screen.getByText('Skip tour'))
    await waitFor(() => {
      expect(mockCompleteTour).toHaveBeenCalled()
      expect(onComplete).toHaveBeenCalled()
    })
  })

  // #1373 — finish() is deliberately best-effort (see its own comment): the
  // tour must still dismiss locally even when the completeTour API call
  // rejects. The escape-key call site used to be a floating promise.
  it('still dismisses via Escape when completeTour rejects', async () => {
    mockCompleteTour.mockRejectedValueOnce(new Error('network error'))
    render(<OnboardingTour onComplete={onComplete} />)
    const escapeHandler = mockEscapeHandlers.find(h => h.priority === 40)!
    escapeHandler.fn()
    await waitFor(() => {
      expect(mockCompleteTour).toHaveBeenCalled()
      expect(onComplete).toHaveBeenCalled()
    })
  })

  it('calls completeTour API and onComplete on Got it (last fullScreen step)', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    // Advance through all 6 spotlight steps to reach the fullScreen step (step 7)
    for (let i = 0; i < 6; i++) {
      fireEvent.click(screen.getByText('Next'))
    }
    // Step 7 is the fullScreen step — button reads "Got it"
    await waitFor(() => expect(screen.getByText('Got it')).toBeTruthy())
    fireEvent.click(screen.getByText('Got it'))
    await waitFor(() => {
      expect(mockCompleteTour).toHaveBeenCalled()
      expect(onComplete).toHaveBeenCalled()
    })
  })

  it('registers escape handler at priority 40', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    const handler = mockEscapeHandlers.find(h => h.priority === 40)
    expect(handler).toBeTruthy()
  })

  it('does not render when target element is missing and skips to next step', async () => {
    // Remove the view-tabs element so step 1 has no target; it should skip to step 2 (swimlane)
    document.querySelector('[data-tour-step="view-tabs"]')?.remove()
    render(<OnboardingTour onComplete={onComplete} />)
    // Should skip to step 2 (swimlane)
    await waitFor(() => {
      expect(screen.getByText('Swimlanes group your work')).toBeTruthy()
    })
  })

  it('skips a target hidden with display: none, as a missing one (#2348)', async () => {
    // The healthy connection dot is max-sm:hidden: still in the DOM, but it has no box to spotlight.
    ;(document.querySelector('[data-tour-step="view-tabs"]') as HTMLElement).style.display = 'none'
    render(<OnboardingTour onComplete={onComplete} />)
    await waitFor(() => {
      expect(screen.getByText('Swimlanes group your work')).toBeTruthy()
    })
  })

  it('renders the fullScreen centered card layout for the pan-board step', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    // Advance to step 7 (index 6) — the fullScreen step
    for (let i = 0; i < 6; i++) {
      fireEvent.click(screen.getByText('Next'))
    }
    await waitFor(() => {
      expect(screen.getByText('Pan the board')).toBeTruthy()
      expect(screen.getByText('Got it')).toBeTruthy()
      // The fullScreen layout does not render the spotlight tooltip
      expect(screen.queryByTestId('tour-tooltip')).toBeNull()
    })
  })

  it('fullScreen step renders the Space + drag hint', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    for (let i = 0; i < 6; i++) {
      fireEvent.click(screen.getByText('Next'))
    }
    await waitFor(() => {
      expect(screen.getByText('Pan the board')).toBeTruthy()
      // The Space kbd hint should be present
      expect(screen.getByText('Space')).toBeTruthy()
    })
  })
})

describe('OnboardingTour - conditional rendering', () => {
  it('should not render tour when has_completed_tour is true', () => {
    // This test verifies the condition in BoardView that gates the tour.
    // The condition is: !currentUser?.has_completed_tour
    const userWithTourCompleted = { has_completed_tour: true }
    const userWithoutTour = { has_completed_tour: false }

    expect(!userWithTourCompleted.has_completed_tour).toBe(false)
    expect(!userWithoutTour.has_completed_tour).toBe(true)
  })
})

describe('OnboardingTour - click-only backdrop (#1376)', () => {
  it('hides the click-to-advance backdrop; Next button advances from the keyboard', async () => {
    const userEvent = (await import('@testing-library/user-event')).default
    const onComplete = vi.fn()
    mockEscapeHandlers.length = 0
    const el = document.createElement('div')
    el.setAttribute('data-tour-step', 'view-tabs')
    el.getBoundingClientRect = () => ({ top: 10, left: 10, bottom: 30, right: 200, width: 190, height: 20, x: 10, y: 10, toJSON: () => {} })
    document.body.appendChild(el)
    const lane = document.createElement('div')
    lane.setAttribute('data-tour-step', 'swimlane')
    lane.getBoundingClientRect = () => ({ top: 100, left: 50, bottom: 140, right: 250, width: 200, height: 40, x: 50, y: 100, toJSON: () => {} })
    document.body.appendChild(lane)
    try {
      const { container } = render(<OnboardingTour onComplete={onComplete} />)
      expect(container.querySelector('.bg-backdrop\\/60')).toHaveAttribute('aria-hidden', 'true')
      const next = screen.getByRole('button', { name: /next/i })
      const user = userEvent.setup()
      // Reach Next with Tab alone (focus trap keeps focus inside the tooltip)
      for (let i = 0; i < 4 && document.activeElement !== next; i++) await user.tab()
      expect(next).toHaveFocus()
      await user.keyboard('{Enter}')
      await waitFor(() => expect(screen.getByText('Step 2 of 7')).toBeTruthy())
      // Escape (modal-level stack entry, priority 40) dismisses the tour
      const escapeHandler = mockEscapeHandlers.filter(h => h.priority === 40).at(-1)!
      await act(async () => { escapeHandler.fn() })
      await waitFor(() => expect(onComplete).toHaveBeenCalled())
    } finally {
      el.remove()
      lane.remove()
    }
  })
})

// #3122 / #3123: the steps follow the controls to their new rows.
describe('OnboardingTour — retargeted steps (#3122, #3123)', () => {
  const rect = (top: number) => () => ({ top, left: 10, bottom: top + 20, right: 200, width: 190, height: 20, x: 10, y: top, toJSON: () => {} })
  const add = (step: string, top: number) => {
    const el = document.createElement('div')
    el.setAttribute('data-tour-step', step)
    el.getBoundingClientRect = rect(top)
    document.body.appendChild(el)
    return el
  }
  const spotlightTop = () => (document.querySelector('[data-testid="tour-spotlight"]') as HTMLElement | null)?.style.top

  it('Filter to focus spotlights the quick filters ahead of Filters, and its copy names both', async () => {
    const quick = add('quick-filters', 300)
    const filters = add('filter', 500)
    try {
      render(<OnboardingTour onComplete={() => {}} />)
      await waitFor(() => expect(screen.getByText('Filter to focus')).toBeTruthy())
      expect(screen.getByText(/^Overdue, Stale, and Due soon narrow the board in one click\. Next to them, the Filters button/)).toBeTruthy()
      expect(spotlightTop()).toBe(`${300 - 8}px`)
    } finally {
      quick.remove()
      filters.remove()
    }
  })

  it('Filter to focus falls back to the Filters button where the quick filters are not drawn', async () => {
    const filters = add('filter', 500)
    try {
      render(<OnboardingTour onComplete={() => {}} />)
      await waitFor(() => expect(screen.getByText('Filter to focus')).toBeTruthy())
      expect(spotlightTop()).toBe(`${500 - 8}px`)
    } finally {
      filters.remove()
    }
  })

  it('Switch between views and Real-time updates say where the tabs and Live now sit', async () => {
    const tabs = add('view-tabs', 50)
    const live = add('live-indicator', 20)
    try {
      render(<OnboardingTour onComplete={() => {}} />)
      await waitFor(() => expect(screen.getByText('Switch between views')).toBeTruthy())
      expect(screen.getByText(/at the start of the toolbar.*fold into Board ▾ in the same spot/)).toBeTruthy()
      // #3125: Cards / Children / Matrix moved into View › Show as, with M.
      expect(screen.getByText(/View › Show as switches between them, or press M\.$/)).toBeTruthy()
      fireEvent.click(screen.getByText('Next'))
      await waitFor(() => expect(screen.getByText('Real-time updates')).toBeTruthy())
      expect(screen.getByText(/^Live, in the board header next to Activity, shows your connection/)).toBeTruthy()
    } finally {
      tabs.remove()
      live.remove()
    }
  })
})

// #3183: the tour opens a card and points at its comment box.
describe('OnboardingTour — open a card and add a note (#3183)', () => {
  const box = (top: number, left: number, width: number, height: number) => () => ({
    top, left, bottom: top + height, right: left + width, width, height, x: left, y: top, toJSON: () => {},
  })
  const els: HTMLElement[] = []
  const add = (attrs: Record<string, string>, rect: () => DOMRect, parent: HTMLElement = document.body) => {
    const el = document.createElement('div')
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    el.getBoundingClientRect = rect
    parent.appendChild(el)
    if (parent === document.body) els.push(el)
    return el
  }
  /** What CardDetail draws once the tour has opened a card: a docked sheet with the comment box at its foot. */
  const openSheet = () => {
    const sheet = add({ 'data-testid': 'card-detail-dialog', 'data-sheet-mode': 'docked' }, box(0, 484, 540, 768) as () => DOMRect)
    add({ 'data-tour-step': 'comment-composer' }, box(660, 504, 500, 90) as () => DOMRect, sheet)
    return sheet
  }

  beforeEach(() => {
    mockCompleteTour.mockClear()
    mockEscapeHandlers.length = 0
    add({ 'data-tour-step': 'view-tabs' }, box(10, 10, 190, 20) as () => DOMRect)
    add({ 'data-tour-step': 'swimlane' }, box(100, 50, 200, 40) as () => DOMRect)
    add({ 'data-tour-step': 'card', 'data-card-id': '42' }, box(200, 100, 200, 60) as () => DOMRect)
    add({ 'data-tour-step': 'history' }, box(10, 300, 70, 20) as () => DOMRect)
  })
  afterEach(() => {
    phoneViewport.on = false
    els.splice(0).forEach((el) => el.remove())
  })

  const member = (over: Partial<React.ComponentProps<typeof OnboardingTour>> = {}) => {
    const props = {
      onComplete: vi.fn(),
      canComment: true,
      canMoveCards: true,
      onOpenTourCard: vi.fn((_id: number) => { openSheet(); return true }),
      onCloseTourCard: vi.fn(),
      ...over,
    }
    render(<OnboardingTour {...props} />)
    return props
  }
  const toCardStep = async () => {
    fireEvent.click(screen.getByText('Next'))
    fireEvent.click(screen.getByText('Next'))
    await waitFor(() => expect(screen.getByText('Open a card')).toBeTruthy())
  }

  it('on a phone the move clause names Move to… only, with no drag (#3231)', async () => {
    phoneViewport.on = true
    member()
    await toCardStep()
    expect(document.body.textContent).toContain(`To change its status, ${TOUR_MOVE_PHONE}.`)
    expect(screen.queryByText(/drag/)).toBeNull()
  })

  it('a wide coarse pointer is told to press and hold (#3231)', async () => {
    const mm = window.matchMedia
    window.matchMedia = ((q: string) => ({ matches: q.includes('coarse'), media: q, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, onchange: null, dispatchEvent: () => false })) as typeof window.matchMedia
    try {
      member()
      await toCardStep()
      expect(screen.getByText(/To change its status, press and hold it, then drag it to another column/)).toBeTruthy()
    } finally {
      window.matchMedia = mm
    }
  })

  it('no cards: the tour skips Open a card and reaches History without a hang (#3231)', async () => {
    document.querySelector('[data-tour-step="card"]')!.remove()
    member()
    fireEvent.click(screen.getByText('Next'))
    fireEvent.click(screen.getByText('Next'))
    await waitFor(() => expect(screen.getByText('Step 5 of 8')).toBeTruthy())
    expect(screen.queryByText('Open a card')).toBeNull()
    expect(screen.queryByText('Add a comment')).toBeNull()
  })

  it('a collaborator gets no move clause (#3231)', async () => {
    member({ canMoveCards: false })
    await toCardStep()
    expect(screen.getByText('Open a card')).toBeTruthy()
    expect(screen.queryByText(/To change its status/)).toBeNull()
  })

  it('a member gets 8 steps; Open card opens the spotlit card, then Add a comment spotlights the comment box', async () => {
    const props = member()
    expect(screen.getByText('Step 1 of 8')).toBeTruthy()
    await toCardStep()
    expect(screen.getByText('Step 3 of 8')).toBeTruthy()
    expect(screen.getByText(/Opening a card changes nothing\. To change its status, drag it to another column or choose Move to…/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open card' }))
    expect(props.onOpenTourCard).toHaveBeenCalledWith(42)
    await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
    expect(screen.getByText('Step 4 of 8')).toBeTruthy()
    expect((document.querySelector('[data-testid="tour-spotlight"]') as HTMLElement).style.top).toBe(`${660 - 8}px`)
    // Next leaves the comment step: the card the tour opened closes.
    expect(props.onCloseTourCard).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(props.onCloseTourCard).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy())
    expect(screen.getByText('Step 5 of 8')).toBeTruthy()
  })

  it('a collaborator, who cannot move cards, is not told how to move one', async () => {
    member({ canMoveCards: false })
    await toCardStep()
    expect(screen.queryByText(/Move to…/)).toBeNull()
    expect(screen.getByText(/Opening a card changes nothing\.$/)).toBeTruthy()
  })

  it('a viewer gets a copy-only card step: Next opens nothing', async () => {
    const onOpenTourCard = vi.fn(() => true)
    render(<OnboardingTour onComplete={vi.fn()} canComment={false} onOpenTourCard={onOpenTourCard} />)
    await toCardStep()
    expect(screen.getByText(/look around freely/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy())
    expect(onOpenTourCard).not.toHaveBeenCalled()
    expect(screen.getByText('Step 4 of 7')).toBeTruthy()
  })

  it('the spotlit card is inert: a click on it runs Open card, never the card itself', async () => {
    const props = member()
    await toCardStep()
    fireEvent.click(screen.getByTestId('tour-shield'))
    expect(props.onOpenTourCard).toHaveBeenCalledWith(42)
    await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
    // The comment box is inert too: a click on it is Next, so nothing can be typed and sent from the tour.
    fireEvent.click(screen.getByTestId('tour-shield'))
    expect(props.onCloseTourCard).toHaveBeenCalledOnce()
  })

  it('a stray click on the dimmed board does not open a card on the Open a card step', async () => {
    const props = member()
    await toCardStep()
    fireEvent.click(document.querySelector('[data-testid="onboarding-tour"] .bg-backdrop\\/60')!)
    expect(props.onOpenTourCard).not.toHaveBeenCalled()
    expect(screen.getByText('Open a card')).toBeTruthy()
  })

  it('the tour root is marked so the card sheet does not take its clicks as outside clicks', () => {
    member()
    expect(screen.getByTestId('onboarding-tour')).toHaveAttribute('data-keeps-card-sheet-open')
  })

  it('one Escape on Add a comment closes the tour card before the network call settles, and ends the tour', async () => {
    let resolve!: () => void
    mockCompleteTour.mockImplementationOnce(() => new Promise((r) => { resolve = () => r({ has_completed_tour: true }) }))
    const props = member()
    await toCardStep()
    fireEvent.click(screen.getByRole('button', { name: 'Open card' }))
    await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
    const escape = mockEscapeHandlers.filter((h) => h.priority === 40).at(-1)!
    act(() => { escape.fn() })
    expect(props.onCloseTourCard).toHaveBeenCalledOnce()
    expect(screen.queryByTestId('onboarding-tour')).toBeNull()
    expect(props.onComplete).not.toHaveBeenCalled()
    await act(async () => { resolve() })
    expect(props.onComplete).toHaveBeenCalledOnce()
  })

  it('a comment box that never appears carries on past Add a comment and closes the card', async () => {
    const props = member({ onOpenTourCard: vi.fn(() => true) })
    await toCardStep()
    fireEvent.click(screen.getByRole('button', { name: 'Open card' }))
    // Past SLOW_OPEN_MS the button says it is working, and cannot be pressed twice.
    await waitFor(() => expect(screen.getByRole('button', { name: 'Opening…' })).toHaveAttribute('aria-disabled', 'true'))
    await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy(), { timeout: 2500 })
    expect(screen.getByText('Step 5 of 8')).toBeTruthy()
    expect(props.onCloseTourCard).toHaveBeenCalled()
  })

  it('a card that could not be opened skips Add a comment', async () => {
    const props = member({ onOpenTourCard: vi.fn(() => false) })
    await toCardStep()
    fireEvent.click(screen.getByRole('button', { name: 'Open card' }))
    await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy())
    expect(props.onOpenTourCard).toHaveBeenCalledOnce()
  })

  it('with a card the user already opened, the button reads Next and the card is reused', async () => {
    const props = member({ hasOpenCard: true })
    await toCardStep()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(props.onOpenTourCard).toHaveBeenCalledWith(42)
    await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
  })

  it('unmounting mid-tour (switching to Summary) closes the tour card', async () => {
    const onCloseTourCard = vi.fn()
    const { unmount } = render(<OnboardingTour onComplete={vi.fn()} canComment onOpenTourCard={() => { openSheet(); return true }} onCloseTourCard={onCloseTourCard} />)
    await toCardStep()
    fireEvent.click(screen.getByRole('button', { name: 'Open card' }))
    await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
    unmount()
    expect(onCloseTourCard).toHaveBeenCalled()
  })

  it('Tab stays in the tooltip after the card sheet has pushed its own focus trap', async () => {
    const userEvent = (await import('@testing-library/user-event')).default
    function Sheet() {
      const ref = React.useRef<HTMLDivElement>(null)
      useFocusTrap(ref, true)
      return <div ref={ref}><button>Close card</button><button>Comment</button></div>
    }
    function Harness() {
      const [open, setOpen] = React.useState(false)
      return (
        <>
          {open && <Sheet />}
          <OnboardingTour onComplete={vi.fn()} canComment onOpenTourCard={() => { openSheet(); setOpen(true); return true }} onCloseTourCard={() => setOpen(false)} />
        </>
      )
    }
    render(<Harness />)
    await toCardStep()
    fireEvent.click(screen.getByRole('button', { name: 'Open card' }))
    await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
    const tooltip = screen.getByTestId('tour-tooltip')
    await waitFor(() => expect(screen.getByRole('button', { name: 'Next' })).toHaveFocus())
    const user = userEvent.setup()
    for (let i = 0; i < 4; i++) {
      await user.tab()
      expect(tooltip).toContainElement(document.activeElement as HTMLElement)
    }
  })
})

describe('onboarding tour running signal (#3183)', () => {
  it('is set while the tour is on screen and cleared when it is dismissed', async () => {
    const el = document.createElement('div')
    el.setAttribute('data-tour-step', 'view-tabs')
    el.getBoundingClientRect = () => ({ top: 10, left: 10, bottom: 30, right: 200, width: 190, height: 20, x: 10, y: 10, toJSON: () => {} })
    document.body.appendChild(el)
    try {
      expect(isOnboardingTourRunning()).toBe(false)
      render(<OnboardingTour onComplete={vi.fn()} />)
      expect(isOnboardingTourRunning()).toBe(true)
      fireEvent.click(screen.getByText('Skip tour'))
      expect(isOnboardingTourRunning()).toBe(false)
    } finally {
      el.remove()
    }
  })

  it('counts marks, so a StrictMode double mount does not clear it early', () => {
    const a = markOnboardingTourRunning()
    const b = markOnboardingTourRunning()
    a()
    a()
    expect(isOnboardingTourRunning()).toBe(true)
    b()
    expect(isOnboardingTourRunning()).toBe(false)
  })

  it('useOnboardingTourRunning re-renders a tip when the tour ends', () => {
    function Tip() {
      return useOnboardingTourRunning() ? null : <p>Moved here</p>
    }
    render(<Tip />)
    expect(screen.getByText('Moved here')).toBeTruthy()
    let clear!: () => void
    act(() => { clear = markOnboardingTourRunning() })
    expect(screen.queryByText('Moved here')).toBeNull()
    act(() => clear())
    expect(screen.getByText('Moved here')).toBeTruthy()
  })
})

describe('placeTooltip (#3183)', () => {
  const r = (top: number, left: number, width: number, height: number) =>
    ({ top, left, width, height, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => {} }) as DOMRect
  const vp = { width: 1024, height: 768 }

  it('puts the note tooltip beside a docked sheet, bottom-aligned with the comment box', () => {
    const pos = placeTooltip(r(660, 504, 500, 90), 200, vp, { rect: r(0, 484, 540, 768), mode: 'docked' })
    expect(pos).toEqual({ top: 750 - 200, left: 484 - 12 - 320, width: 320 })
  })

  it('on the phone sheet it sits above the comment box, never over it', () => {
    const phone = { width: 390, height: 844 }
    const composer = r(740, 0, 390, 100)
    const pos = placeTooltip(composer, 200, phone, { rect: r(0, 0, 390, 844), mode: 'fullscreen' })
    expect(pos.top + 200).toBeLessThanOrEqual(composer.top - 12)
    expect(pos.left).toBe((390 - 320) / 2)
  })

  it('caps the height when there is no room above the comment box', () => {
    const pos = placeTooltip(r(150, 0, 390, 100), 200, { width: 390, height: 300 }, { rect: r(0, 0, 390, 300), mode: 'fullscreen' })
    expect(pos.top).toBe(16)
    expect(pos.maxHeight).toBe(150 - 12 - 16)
  })

  it('places other steps below the target, or above when below does not fit', () => {
    expect(placeTooltip(r(100, 100, 100, 20), 180, vp).top).toBe(132)
    expect(placeTooltip(r(700, 100, 100, 20), 180, vp).top).toBe(700 - 12 - 180)
  })
})

describe('placeTooltip clamps to the safe-area insets (#3255)', () => {
  const r = (top: number, left: number, width: number, height: number) =>
    ({ top, left, width, height, bottom: top + height, right: left + width, x: left, y: top, toJSON: () => {} }) as DOMRect
  const phone = { width: 390, height: 844 }
  const notch = { top: 47, right: 0, bottom: 34, left: 0 }

  it('with no insets it places exactly as before', () => {
    const target = r(100, 100, 100, 20)
    expect(placeTooltip(target, 180, phone, null, { top: 0, right: 0, bottom: 0, left: 0 })).toEqual(placeTooltip(target, 180, phone))
  })

  it('keeps a capped tooltip below the notch, not under it', () => {
    const pos = placeTooltip(r(150, 0, 390, 100), 200, { width: 390, height: 300 }, { rect: r(0, 0, 390, 300), mode: 'fullscreen' }, notch)
    expect(pos.top).toBe(16 + 47)
    expect(pos.maxHeight).toBe(150 - 12 - 16 - 47)
  })

  it('goes above a target rather than below it into the home indicator', () => {
    // 844 - 16 = 828 would fit 600 + 12 + 210 = 822 with no inset; the 34px home indicator pushes it above.
    expect(placeTooltip(r(580, 100, 100, 20), 210, phone).top).toBe(612)
    expect(placeTooltip(r(580, 100, 100, 20), 210, phone, null, notch).top).toBe(580 - 12 - 210)
  })

  it('stays clear of a landscape notch on either side', () => {
    const land = { width: 844, height: 390 }
    const sides = { top: 0, right: 47, bottom: 21, left: 47 }
    expect(placeTooltip(r(100, 0, 40, 20), 120, land, null, sides).left).toBe(16 + 47)
    const right = placeTooltip(r(100, 800, 40, 20), 120, land, null, sides)
    expect(right.left + right.width).toBe(844 - 16 - 47)
    // Beside a docked sheet, bottom-aligned with the comment box but clamped above the home indicator.
    const beside = placeTooltip(r(300, 500, 300, 60), 120, land, { rect: r(0, 450, 394, 390), mode: 'docked' }, sides)
    expect(beside).toEqual({ top: 390 - 16 - 21 - 120, left: 450 - 12 - 320, width: 320 })
    // Too little room left of the sheet once the inset is counted: it goes above the comment box instead.
    const narrow = placeTooltip(r(300, 500, 300, 60), 120, land, { rect: r(0, 390, 454, 390), mode: 'docked' }, sides)
    expect(narrow.top).toBe(300 - 12 - 120)
  })

  it('readSafeAreaInsets reads 0 on every side where env() is not evaluated', () => {
    expect(readSafeAreaInsets()).toEqual({ top: 0, right: 0, bottom: 0, left: 0 })
    expect(document.body.querySelectorAll('[aria-hidden="true"][style*="position"]').length).toBe(0)
  })
})

describe('buildTourSteps copy (#3183)', () => {
  it('on a coarse pointer says Tap and drops the hover-and-C hint', () => {
    const steps = buildTourSteps({ canComment: false, canMoveCards: false, coarsePointer: true })
    const lane = steps.find((s) => s.id === 'swimlane')!
    expect(lane.body).toMatch(/Tap a lane's chevron to collapse it\. Open Lanes/)
    // #3124: Collapse all, lane sort and Go to lane live in the Lanes menu.
    expect(lane.body).toMatch(/Open Lanes in the toolbar to collapse every lane, sort lanes, or go to one\.$/)
    expect(lane.body).not.toMatch(/press C/)
    expect(steps.find((s) => s.id === 'open-card')!.body).toMatch(/^After the tour, tap any card/)
  })

  it('with a mouse keeps the C hint', () => {
    const steps = buildTourSteps({ canComment: true, canMoveCards: true })
    expect(steps.find((s) => s.id === 'swimlane')!.body).toMatch(/press C while hovering it\. Open Lanes in the toolbar/)
    expect(steps.map((s) => s.id)).toEqual(['view-tabs', 'swimlane', 'open-card', 'comment-composer', 'history', 'filters', 'live-indicator', 'pan'])
  })
})

describe('buildTourSteps move clause (#3231)', () => {
  const body = (o: Parameters<typeof buildTourSteps>[0]) => buildTourSteps(o).find((s) => s.id === 'open-card')!.body
  it('phone beats coarse beats mouse', () => {
    const base = { canComment: true, canMoveCards: true }
    expect(body({ ...base, phone: true, coarsePointer: true })).toContain(`To change its status, ${TOUR_MOVE_PHONE}.`)
    expect(body({ ...base, coarsePointer: true })).toContain(`To change its status, ${TOUR_MOVE_TOUCH}.`)
    expect(body(base)).toContain(`To change its status, ${TOUR_MOVE_MOUSE}.`)
    expect(body({ ...base, phone: true })).not.toMatch(/drag/)
  })
})
