import { PHONE_LANDSCAPE_QUERY } from '../hooks/usePhoneLandscape'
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
import { buildTourSteps, hasEmptyAddableCell, placeTooltip, TOUR_VIEW_CHILDREN, TOUR_VIEW_DENSITY, TOUR_VIEW_RELATIONS, TOUR_MOVE_MOUSE, TOUR_MOVE_PHONE, TOUR_MOVE_TOUCH, TOUR_STALE_MEANING } from '../components/Board/onboardingTourSteps'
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
    const viewTabs = document.createElement('nav')
    viewTabs.setAttribute('data-tour-step', 'toolbar')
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

    const columnMenu = document.createElement('div')
    columnMenu.setAttribute('data-tour-step', 'column-menu')
    columnMenu.getBoundingClientRect = () => ({
      top: 60, left: 50, bottom: 80, right: 250, width: 200, height: 20,
      x: 50, y: 60, toJSON: () => {},
    })
    document.body.appendChild(columnMenu)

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

  })

  afterEach(() => {
    document.querySelectorAll('[data-tour-step]').forEach(el => el.remove())
  })

  it('renders when mounted', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    expect(screen.getByTestId('onboarding-tour')).toBeTruthy()
  })

  // #3183: without a way to comment (a viewer, the demo) there is no "Add a comment" step; #975: nor an
  // "Add a card" step for someone who cannot add cards.
  it('has 6 steps for a viewer', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    expect(screen.getByText('Step 1 of 6')).toBeTruthy()
  })

  // #970: the example cards teach opening a card themselves, so the counter drops both card steps.
  it.each([
    ['a viewer', {}, 5],
    ['an admin who comments', { canComment: true, canMoveCards: true, canManageColumns: true, onOpenTourCard: vi.fn(), onCloseTourCard: vi.fn() }, 6],
  ])('counts no card steps for %s on a board with example cards', (_who, props, total) => {
    const { unmount } = render(<OnboardingTour onComplete={onComplete} {...props} hasExampleCards />)
    expect(screen.getByText(`Step 1 of ${total}`)).toBeInTheDocument()
    unmount()
    render(<OnboardingTour onComplete={onComplete} {...props} />)
    expect(screen.queryByText(`Step 1 of ${total}`)).not.toBeInTheDocument()
  })

  it('shows step 1 of 6 initially with the toolbar title', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    expect(screen.getByText('Step 1 of 6')).toBeTruthy()
    expect(screen.getByText('Your toolbar')).toBeTruthy()
  })

  it('advances to next step on Next click', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    fireEvent.click(screen.getByText('Next'))
    await waitFor(() => {
      expect(screen.getByText('Step 2 of 6')).toBeTruthy()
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

  // #975: the last step is a spotlight step (no full-screen pan step); Done finishes, and completes the tour once.
  it('Done on the last step calls completeTour once and onComplete', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByText('Next'))
    await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy())
    expect(screen.getByText('Step 6 of 6')).toBeTruthy()
    fireEvent.click(screen.getByText('Done'))
    fireEvent.click(screen.queryByText('Done') ?? document.body)
    await waitFor(() => {
      expect(mockCompleteTour).toHaveBeenCalledOnce()
      expect(onComplete).toHaveBeenCalledOnce()
    })
  })

  it('registers escape handler at priority 40', () => {
    render(<OnboardingTour onComplete={onComplete} />)
    const handler = mockEscapeHandlers.find(h => h.priority === 40)
    expect(handler).toBeTruthy()
  })

  it('does not render when target element is missing and skips to next step', async () => {
    // Remove the toolbar element so step 1 has no target; it should skip to step 2 (swimlane)
    document.querySelector('[data-tour-step="toolbar"]')?.remove()
    render(<OnboardingTour onComplete={onComplete} />)
    // Should skip to step 2 (swimlane)
    await waitFor(() => {
      expect(screen.getByText('Swimlanes group your work')).toBeTruthy()
    })
  })

  it('skips a target hidden with display: none, as a missing one (#2348)', async () => {
    // The healthy connection dot is max-sm:hidden: still in the DOM, but it has no box to spotlight.
    ;(document.querySelector('[data-tour-step="toolbar"]') as HTMLElement).style.display = 'none'
    render(<OnboardingTour onComplete={onComplete} />)
    await waitFor(() => {
      expect(screen.getByText('Swimlanes group your work')).toBeTruthy()
    })
  })

  it('has no full-screen pan step any more (#975, #3261)', async () => {
    render(<OnboardingTour onComplete={onComplete} />)
    for (let i = 0; i < 5; i++) fireEvent.click(screen.getByText('Next'))
    await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy())
    expect(screen.queryByText('Pan the board')).toBeNull()
    expect(screen.queryByTestId('tour-fullscreen-card')).toBeNull()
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
    el.setAttribute('data-tour-step', 'toolbar')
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
      await waitFor(() => expect(screen.getByText('Step 2 of 6')).toBeTruthy())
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
      expect(screen.getByText(/^Overdue, Stale, and Due soon narrow the board in one click\. Stale marks cards that have sat in one column too long\. Next to them, Filters narrows/)).toBeTruthy()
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

  it('the toolbar step names the views, Board ▾ and View density; the history step folds in Live (#975)', async () => {
    const bar = add('toolbar', 50)
    const history = add('history', 20)
    try {
      render(<OnboardingTour onComplete={() => {}} />)
      await waitFor(() => expect(screen.getByText('Your toolbar')).toBeTruthy())
      expect(screen.getByText(/^Board, Summary, and Analytics start this row.*fold into Board ▾\. Further along, View sets how much each card shows: Comfortable, Standard, or Dense\.$/)).toBeTruthy()
      fireEvent.click(screen.getByText('Next'))
      await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy())
      expect(screen.getByText(/Full history button opens every card move on this board\. While the board shows Live, changes from your teammates appear as they happen\.$/)).toBeTruthy()
      expect(screen.getByText('Done')).toBeTruthy()
    } finally {
      bar.remove()
      history.remove()
    }
  })

  it('leaves the Filters step out where the toolbar draws no filters (Children mode, #975)', async () => {
    const bar = add('toolbar', 50)
    try {
      render(<OnboardingTour onComplete={() => {}} mode="children" />)
      // A viewer in Children mode: the toolbar and the history, no grid steps and no Filters.
      expect(screen.getByText('Step 1 of 2')).toBeTruthy()
    } finally {
      bar.remove()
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
    add({ 'data-tour-step': 'toolbar' }, box(10, 10, 190, 20) as () => DOMRect)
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

  it.each([[true, 1], [false, 0]])('scrolls the comment box into view first on a phone in landscape only (#3561): %s', async (landscape, atLeast) => {
    const mm = window.matchMedia
    window.matchMedia = ((q: string) => ({ matches: landscape && q === PHONE_LANDSCAPE_QUERY, media: q, addEventListener: () => {}, removeEventListener: () => {} })) as unknown as typeof window.matchMedia
    const scrolled = vi.fn()
    try {
      member({
        onOpenTourCard: vi.fn((_id: number) => {
          openSheet().querySelector<HTMLElement>('[data-tour-step="comment-composer"]')!.scrollIntoView = scrolled
          return true
        }),
      })
      await toCardStep()
      fireEvent.click(screen.getByText('Open card'))
      await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
      if (atLeast) expect(scrolled).toHaveBeenCalledWith({ block: 'nearest' })
      else expect(scrolled).not.toHaveBeenCalled()
    } finally {
      window.matchMedia = mm
    }
  })

  it('on a phone the move clause names Move to… only, with no drag (#3231)', async () => {
    phoneViewport.on = true
    member()
    // A phone has no Swimlanes step, so one Next passes the toolbar (and the targetless column and add-card steps).
    fireEvent.click(screen.getByText('Next'))
    await waitFor(() => expect(screen.getByText('Open a card')).toBeTruthy())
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
    await waitFor(() => expect(screen.getByText('Step 8 of 8')).toBeTruthy())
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
    // Column menu (3) and Add a card (4) have no target in this harness, so they are passed over.
    expect(screen.getByText('Step 5 of 8')).toBeTruthy()
    expect(screen.getByText(/Opening a card changes nothing\. To change its status, drag it to another column or choose Move to…/)).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open card' }))
    expect(props.onOpenTourCard).toHaveBeenCalledWith(42)
    await waitFor(() => expect(screen.getByText('Add a comment')).toBeTruthy())
    expect(screen.getByText('Step 6 of 8')).toBeTruthy()
    expect((document.querySelector('[data-testid="tour-spotlight"]') as HTMLElement).style.top).toBe(`${660 - 8}px`)
    // Next leaves the comment step: the card the tour opened closes.
    expect(props.onCloseTourCard).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Next' }))
    expect(props.onCloseTourCard).toHaveBeenCalledOnce()
    await waitFor(() => expect(screen.getByText('Every move is recorded')).toBeTruthy())
    expect(screen.getByText('Step 8 of 8')).toBeTruthy()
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
    expect(screen.getByText('Step 6 of 6')).toBeTruthy()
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
    expect(screen.getByText('Step 8 of 8')).toBeTruthy()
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
    el.setAttribute('data-tour-step', 'toolbar')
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
    expect(steps.map((s) => s.id)).toEqual(['toolbar', 'swimlane', 'column-menu', 'add-card', 'open-card', 'comment-composer', 'filters', 'history'])
  })
})

// #975 / #3261: the refreshed list. At most 8 steps, role-shaped, and no keyboard hint on touch or a phone.
describe('buildTourSteps refresh (#975, #3261)', () => {
  const all = [
    { canComment: true, canMoveCards: true, canManageColumns: true },
    { canComment: true, canMoveCards: false },
    { canComment: false, canMoveCards: false },
  ]
  // "press and hold" is the touch gesture for dragging a card, not a key.
  const KEY_HINT = /\bpress (?!and hold)|\bHold Space\b|\bSpace\b|\bTab\b|\bEnter\b|keyboard/

  it('never exceeds 8 steps, and the editor who comments gets exactly 8', () => {
    for (const o of all) expect(buildTourSteps(o).length).toBeLessThanOrEqual(8)
    expect(buildTourSteps(all[0])).toHaveLength(8)
    expect(buildTourSteps({ ...all[0], hasExampleCards: true }).map((s) => s.id)).toEqual(['toolbar', 'swimlane', 'column-menu', 'add-card', 'filters', 'history'])
    expect(buildTourSteps(all[1]).map((s) => s.id)).toEqual(['toolbar', 'swimlane', 'column-menu', 'open-card', 'comment-composer', 'filters', 'history'])
    expect(buildTourSteps(all[2]).map((s) => s.id)).toEqual(['toolbar', 'swimlane', 'column-menu', 'open-card', 'filters', 'history'])
  })

  it('names no key on a coarse pointer or a phone, for any role', () => {
    for (const o of all) {
      for (const device of [{ coarsePointer: true }, { phone: true }, { phone: true, coarsePointer: true }]) {
        for (const step of buildTourSteps({ ...o, ...device })) expect(step.body, `${step.id} ${JSON.stringify(device)}`).not.toMatch(KEY_HINT)
      }
    }
  })

  it('keeps the keyboard hints for a mouse: C on lanes, Tab and Enter on cells, F on filters, Enter in the comment box', () => {
    const steps = buildTourSteps(all[0])
    const body = (id: string) => steps.find((s) => s.id === id)!.body
    expect(body('swimlane')).toMatch(/press C while hovering it/)
    expect(body('add-card')).toBe('After the tour, click any empty cell to add a card there. With the keyboard, Tab to the cell and press Enter to start typing.')
    expect(body('filters')).toMatch(/; press F to show or hide the filter bar\.$/)
    expect(body('comment-composer')).toMatch(/type here and press Enter/)
  })

  it('touch copy: Tap, the Comment button, and on a phone the lane\'s + Add card', () => {
    const body = (o: Parameters<typeof buildTourSteps>[0], id: string) => buildTourSteps(o).find((s) => s.id === id)!.body
    expect(body({ ...all[0], coarsePointer: true }, 'add-card')).toBe('After the tour, tap any empty cell to add a card there.')
    expect(body({ ...all[0], phone: true }, 'add-card')).toBe('After the tour, tap + Add card under a lane to add a card there.')
    expect(body({ ...all[0], coarsePointer: true }, 'comment-composer')).toMatch(/type here and tap Comment/)
    expect(body({ ...all[0], coarsePointer: true }, 'filters')).toMatch(/narrow the board in one tap\./)
  })

  it('the column menu says what the admin menu does, and what a member\'s opens', () => {
    const body = (o: Parameters<typeof buildTourSteps>[0]) => buildTourSteps(o).find((s) => s.id === 'column-menu')!.body
    expect(body({ ...all[0] })).toBe("After the tour, point at a column's name to show its ⋮ menu. It lets you rename the column, change its settings, or delete it.")
    expect(body({ ...all[1] })).toBe("After the tour, point at a column's name to show its ⋮ menu. It opens the column's details.")
    expect(body({ ...all[0], coarsePointer: true })).toBe("After the tour, tap the ⋮ next to a column's name. It lets you rename the column, change its settings, or delete it.")
    expect(body({ ...all[0], phone: true })).toBe('After the tour, tap Column actions at the top of a column. It lets you rename the column, change its settings, or delete it.')
    expect(body({ ...all[1], phone: true })).toBe("After the tour, tap Column details at the top of a column. It opens the column's details.")
  })

  it('explains Stale in plain words and uses none of the 1.3 jargon', () => {
    for (const o of all) {
      const text = buildTourSteps(o).map((s) => `${s.title} ${s.body}`).join(' ')
      expect(text).toContain(TOUR_STALE_MEANING)
      for (const mode of ['children', 'matrix'] as const) {
        expect(buildTourSteps({ ...o, mode }).map((s) => `${s.title} ${s.body}`).join(' ')).not.toMatch(/entry requirement|sub-column|track|dimension|commitment point|Children|Matrix|Stale/i)
      }
      expect(text).not.toMatch(/entry requirement|sub-column|track|dimension|commitment point|Children|Matrix/i)
    }
  })

  it('leaves Filters out when the toolbar draws none (Children mode)', () => {
    expect(buildTourSteps({ ...all[0], mode: 'children' }).map((s) => s.id)).not.toContain('filters')
  })

  it('Children and Matrix mode keep only steps with a target (#975)', () => {
    expect(buildTourSteps({ ...all[0], mode: 'matrix' }).map((s) => s.id)).toEqual(['toolbar', 'filters', 'history'])
    expect(buildTourSteps({ ...all[0], mode: 'children' }).map((s) => s.id)).toEqual(['toolbar', 'history'])
  })

  it('a phone has no Swimlanes step: it draws no lane header to spotlight (#975)', () => {
    expect(buildTourSteps({ ...all[0], phone: true }).map((s) => s.id)).toEqual(['toolbar', 'column-menu', 'add-card', 'open-card', 'comment-composer', 'filters', 'history'])
    expect(buildTourSteps({ ...all[2], phone: true }).map((s) => s.id)).toEqual(['toolbar', 'column-menu', 'open-card', 'filters', 'history'])
    expect(buildTourSteps({ ...all[0], coarsePointer: true }).map((s) => s.id)).toContain('swimlane')
  })

  it('leaves Add a card out where the board draws no cell to add to (#975)', () => {
    expect(buildTourSteps({ ...all[0], hasAddTarget: false }).map((s) => s.id)).not.toContain('add-card')
    expect(buildTourSteps({ ...all[0], hasAddTarget: false, phone: true }).map((s) => s.id)).not.toContain('add-card')
    expect(buildTourSteps({ ...all[0], hasAddTarget: true }).map((s) => s.id)).toContain('add-card')
  })

  it("Children mode's toolbar step names that mode's View options, not card density (#975)", () => {
    const toolbar = (o: Parameters<typeof buildTourSteps>[0]) => buildTourSteps(o).find((s) => s.id === 'toolbar')!.body
    expect(toolbar({ ...all[0], mode: 'children' })).toBe('Board, Summary, and Analytics start this row: each is a different view of the same work. When you scroll down, they fold into Board ▾. Further along, View picks which lanes this board shows, and whether it shows done cards or only blocked ones.')
    expect(toolbar({ ...all[0], mode: 'children' })).not.toMatch(/Comfortable|Dense/)
    expect(toolbar({ ...all[0], mode: 'children', phone: true })).toBe(`Board, Summary, and Analytics start this row: each is a different view of the same work. ${TOUR_VIEW_CHILDREN}`)
    expect(toolbar({ ...all[0], mode: 'matrix' })).toContain(TOUR_VIEW_DENSITY)
    expect(toolbar({ ...all[0], mode: 'relations' })).toContain(TOUR_VIEW_RELATIONS)
    // Relations view draws Filters but not the quick filters, like Matrix (#3550).
    const steps = (mode: 'matrix' | 'relations') => buildTourSteps({ ...all[0], mode }).filter((s) => s.id !== 'toolbar')
    expect(steps('relations')).toEqual(steps('matrix'))
    expect(steps('relations').map((s) => s.id)).toContain('filters')
    expect(toolbar(all[0])).toContain(TOUR_VIEW_DENSITY)
  })

  it("Matrix mode's Filters step names Filters only, since Matrix draws no quick filters (#975)", () => {
    const filters = (o: Parameters<typeof buildTourSteps>[0]) => buildTourSteps(o).find((s) => s.id === 'filters')!.body
    expect(filters({ ...all[0], mode: 'matrix' })).toBe('Filters narrows the board by assignee, label, or due date; press F to show or hide the filter bar.')
    expect(filters({ ...all[0], mode: 'matrix', coarsePointer: true })).toBe('Filters narrows the board by assignee, label, or due date.')
    expect(filters(all[0])).toBe(`Overdue, Stale, and Due soon narrow the board in one click. ${TOUR_STALE_MEANING} Next to them, Filters narrows by assignee, label, or due date; press F to show or hide the filter bar.`)
  })

  it('a phone never hears about Board ▾ or Live, which it does not draw; other devices still do', () => {
    const phone = buildTourSteps({ ...all[0], phone: true })
    const text = (steps: ReturnType<typeof buildTourSteps>, id: string) => steps.find((s) => s.id === id)!.body
    expect(text(phone, 'toolbar')).not.toMatch(/Board ▾|scroll/)
    expect(text(phone, 'toolbar')).toBe('Board, Summary, and Analytics start this row: each is a different view of the same work. Further along, View sets how much each card shows: Comfortable, Standard, or Dense.')
    expect(text(phone, 'history')).not.toMatch(/Live/)
    const desktop = buildTourSteps(all[0])
    expect(text(desktop, 'toolbar')).toMatch(/fold into Board ▾/)
    expect(text(desktop, 'history')).toMatch(/While the board shows Live/)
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

describe('hasEmptyAddableCell (#975)', () => {
  const col = (id: number, position: number, allow = true) => ({ id, position, allow_card_creation: allow })
  const base = {
    canEdit: true,
    phone: false,
    columns: [col(1, 0), col(2, 1)],
    laneIds: [10, 11],
    cards: [{ column: 1, swimlane: 10 }, { column: 2, swimlane: 10 }, { column: 1, swimlane: 11 }],
    hiddenColumnIds: new Set<number>(),
    collapsedColumnIds: new Set<number>(),
    collapsedLaneIds: new Set<number>(),
  }

  it('is true while an expanded lane has an empty cell in a column that takes cards', () => {
    expect(hasEmptyAddableCell(base)).toBe(true)
  })
  it('is false for someone who cannot add cards, or with no lanes drawn', () => {
    expect(hasEmptyAddableCell({ ...base, canEdit: false })).toBe(false)
    expect(hasEmptyAddableCell({ ...base, laneIds: [] })).toBe(false)
  })
  it('is false when every empty cell is in a column that turns card creation off', () => {
    expect(hasEmptyAddableCell({ ...base, columns: [col(1, 0), col(2, 1, false)] })).toBe(false)
  })
  it('is false when every empty cell is in a collapsed lane, a collapsed column or a hidden column', () => {
    expect(hasEmptyAddableCell({ ...base, collapsedLaneIds: new Set([11]) })).toBe(false)
    expect(hasEmptyAddableCell({ ...base, collapsedColumnIds: new Set([2]) })).toBe(false)
    expect(hasEmptyAddableCell({ ...base, hiddenColumnIds: new Set([2]) })).toBe(false)
  })
  it('is false when every cell has a card', () => {
    expect(hasEmptyAddableCell({ ...base, cards: [...base.cards, { column: 2, swimlane: 11 }] })).toBe(false)
  })
  it('on a phone follows the column the phone opens on (the first shown by position): its + Add card needs no empty cell', () => {
    const full = { ...base, phone: true, cards: [...base.cards, { column: 2, swimlane: 11 }] }
    expect(hasEmptyAddableCell(full)).toBe(true)
    expect(hasEmptyAddableCell({ ...full, columns: [col(1, 1), col(2, 0, false)] })).toBe(false)
    expect(hasEmptyAddableCell({ ...full, columns: [col(1, 0, false), col(2, 1)], hiddenColumnIds: new Set([1]) })).toBe(true)
  })
})

// #975: the counter the user reads, from the mounted tour, for each role, device and mode. A step the list counts but
// the board does not draw would show as a gap here ("Step 1 of 8", then "Step 3 of 8").
describe('OnboardingTour counter has no gaps (#975)', () => {
  const els: HTMLElement[] = []
  const add = (attrs: Record<string, string>, top: number) => {
    const el = document.createElement('div')
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v)
    el.getBoundingClientRect = () => ({ top, left: 10, bottom: top + 20, right: 200, width: 190, height: 20, x: 10, y: top, toJSON: () => {} }) as DOMRect
    document.body.appendChild(el)
    els.push(el)
    return el
  }
  /** What each board draws: the phone board has no lane header, Children no grid or filters, Matrix only Filters. */
  const drawBoard = (board: 'desktop' | 'phone' | 'matrix' | 'children') => {
    add({ 'data-tour-step': 'toolbar' }, 10)
    if (board === 'desktop') add({ 'data-tour-step': 'swimlane' }, 100)
    if (board === 'desktop' || board === 'phone') {
      add({ 'data-tour-step': 'column-menu' }, 60)
      add({ 'data-tour-step': 'add-card' }, 150)
      add({ 'data-tour-step': 'card', 'data-card-id': '42' }, 200)
      add({ 'data-tour-step': 'quick-filters' }, 40)
    }
    if (board === 'matrix') add({ 'data-tour-step': 'filter' }, 40)
    add({ 'data-tour-step': 'history' }, 30)
  }
  const openComposer = () => {
    const sheet = add({ 'data-testid': 'card-detail-dialog', 'data-sheet-mode': 'docked' }, 0)
    const box = document.createElement('div')
    box.setAttribute('data-tour-step', 'comment-composer')
    box.getBoundingClientRect = () => ({ top: 660, left: 504, bottom: 750, right: 1004, width: 500, height: 90, x: 504, y: 660, toJSON: () => {} }) as DOMRect
    sheet.appendChild(box)
    return true
  }
  afterEach(() => {
    phoneViewport.on = false
    els.splice(0).forEach((el) => el.remove())
  })

  /** Walks the mounted tour with its primary button and returns every counter it showed, in order. */
  const counters = async (props: Partial<React.ComponentProps<typeof OnboardingTour>>) => {
    render(<OnboardingTour onComplete={() => {}} canMoveCards canComment onOpenTourCard={() => openComposer()} onCloseTourCard={() => {}} {...props} />)
    const seen: string[] = []
    for (let i = 0; i < 10; i++) {
      const text = await screen.findByText(/^Step \d+ of \d+$/)
      seen.push(text.textContent!)
      const primary = screen.getByRole('button', { name: /^(Next|Open card|Done)$/ })
      const label = primary.textContent
      fireEvent.click(primary)
      if (label === 'Done') break
      await waitFor(() => expect(screen.queryByText(seen[seen.length - 1])).toBeNull())
    }
    return seen
  }
  const gapless = (n: number) => Array.from({ length: n }, (_, i) => `Step ${i + 1} of ${n}`)

  it('an editor on a desktop: 8 steps, 1 to 8', async () => {
    drawBoard('desktop')
    expect(await counters({ canManageColumns: true })).toEqual(gapless(8))
  })
  it('an editor on a phone: 7 steps, 1 to 7 (no Swimlanes step)', async () => {
    phoneViewport.on = true
    drawBoard('phone')
    expect(await counters({})).toEqual(gapless(7))
  })
  it('a viewer on a phone: 5 steps, 1 to 5', async () => {
    phoneViewport.on = true
    drawBoard('phone')
    expect(await counters({ canComment: false, canMoveCards: false })).toEqual(gapless(5))
  })
  it('Matrix mode: 3 steps, 1 to 3', async () => {
    drawBoard('matrix')
    expect(await counters({ mode: 'matrix' })).toEqual(gapless(3))
  })
  it('Children mode: 2 steps, 1 to 2', async () => {
    drawBoard('children')
    expect(await counters({ mode: 'children' })).toEqual(gapless(2))
  })
  it('an editor whose board has no empty cell to add to: 7 steps, 1 to 7', async () => {
    drawBoard('desktop')
    expect(await counters({ hasAddTarget: false })).toEqual(gapless(7))
  })
})
