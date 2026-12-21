import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render } from '@testing-library/react'

// #3253: the tour follows the board scope (below 600px), the width at which BoardView draws the phone board. This file
// uses the REAL useIsPhoneViewport (onboardingTour.test.tsx mocks it and ignores the scope), so it pins the scope.
vi.mock('../hooks/useEscapeStack', () => ({ useEscapeStack: () => {} }))
vi.mock('../api/auth', () => ({ completeTour: vi.fn(() => Promise.resolve({ has_completed_tour: true })), getSiteConfig: vi.fn().mockResolvedValue({}) }))
const built = vi.hoisted(() => ({ steps: [] as Array<{ title: string; body: string }>, phone: undefined as boolean | undefined }))
vi.mock('../components/Board/onboardingTourSteps', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../components/Board/onboardingTourSteps')>()
  return {
    ...actual,
    buildTourSteps: (opts: Parameters<typeof actual.buildTourSteps>[0]) => {
      const steps = actual.buildTourSteps(opts)
      built.phone = opts.phone
      built.steps = steps as unknown as Array<{ title: string; body: string }>
      return steps
    },
  }
})

import OnboardingTour from '../components/Board/OnboardingTour'

const realMatchMedia = window.matchMedia
function viewport(matching: string[]) {
  window.matchMedia = ((query: string) => ({
    matches: matching.includes(query), media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
}
beforeEach(() => { built.steps = []; built.phone = undefined })
afterEach(() => { window.matchMedia = realMatchMedia })

describe('onboarding tour viewport scope (#3253)', () => {
  it('at 600-639px (app scope phone, board scope not) builds the desktop tour: Swimlanes step and column header wording', () => {
    viewport(['(max-width: 639px)'])
    render(<OnboardingTour onComplete={vi.fn()} canMoveCards canManageColumns />)
    expect(built.phone).toBe(false)
    const titles = built.steps.map((s) => s.title)
    expect(titles).toContain('Swimlanes group your work')
    const text = built.steps.map((s) => s.body).join('\n')
    expect(text).not.toMatch(/tap Column actions at the top of a column/)
    expect(text).toMatch(/point at a column's name to show its ⋮ menu/)
  })

  it('below 600px builds the phone tour: no Swimlanes step', () => {
    viewport(['(max-width: 639px)', '(max-width: 599px)'])
    render(<OnboardingTour onComplete={vi.fn()} canMoveCards canManageColumns />)
    expect(built.phone).toBe(true)
    expect(built.steps.map((s) => s.title)).not.toContain('Swimlanes group your work')
    expect(built.steps.map((s) => s.body).join('\n')).toMatch(/tap Column actions at the top of a column/)
  })
})
