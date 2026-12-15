import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import type { ComponentProps } from 'react'
import { CHUNK_RELOAD_KEY } from '../utils/chunkReload'

// #2829: the Analytics view is a React.lazy chunk with a loading state and a chunk-failure state.

const state = vi.hoisted(() => ({ failLoads: 0, renderThrows: false, loads: 0 }))

import SectionErrorBoundary from '../components/SectionErrorBoundary'
import { findFilledAlert } from './findAlert'

// A fresh module per test: the lazy component caches its first import for the page's lifetime.
async function freshView() {
  vi.resetModules()
  // doMock, not mock: the factory must run again for every fresh import so a load can be made to fail.
  vi.doMock('../components/Board/AnalyticsView', () => {
    state.loads += 1
    if (state.failLoads > 0) {
      state.failLoads -= 1
      throw new Error('Failed to fetch dynamically imported module')
    }
    return {
      default: () => {
        if (state.renderThrows) throw new Error('view blew up')
        return <div data-testid="analytics-view">Analytics</div>
      },
    }
  })
  return (await import('../components/Board/LazyAnalyticsView')).default
}

// The mocked view ignores its props; the cast only satisfies the type.
const props = {} as ComponentProps<Awaited<ReturnType<typeof freshView>>>

describe('LazyAnalyticsView (#2829)', () => {
  beforeEach(() => {
    state.failLoads = 0
    state.renderThrows = false
    state.loads = 0
    // #2944: the one automatic reload has already been spent, so a failed chunk reaches the card.
    sessionStorage.setItem(CHUNK_RELOAD_KEY, '1')
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => {
    vi.restoreAllMocks()
    sessionStorage.clear()
  })

  it('announces a loading status, then renders the view once the chunk arrives', async () => {
    const LazyView = await freshView()
    render(<LazyView {...props} />)
    // The live region exists before the load completes and carries the text; it empties afterward.
    const status = screen.getByRole('status')
    await waitFor(() => expect(status).toHaveTextContent('Loading Analytics…'))
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    expect(screen.getByRole('status')).toBe(status)
    // PendingCue clears the text from a passive-effect cleanup, one flush after the view mounts, so
    // findByTestId can resolve first. Wait for it: an immediate assertion failed about 1 run in 3.
    await waitFor(() => expect(status).toBeEmptyDOMElement())
  })

  it('shows an alert with Retry when the chunk fails, and Retry loads the view', async () => {
    state.failLoads = 1
    const LazyView = await freshView()
    render(<LazyView {...props} />)
    const alert = await findFilledAlert()
    expect(alert).toHaveTextContent("Analytics couldn't load")
    expect(alert).toHaveTextContent('If it keeps failing, reload the page.')
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('stays on the failure state when Retry fails again', async () => {
    state.failLoads = 2
    const LazyView = await freshView()
    render(<LazyView {...props} />)
    await findFilledAlert()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
    expect(await findFilledAlert()).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
  })

  it('leaves an error thrown while rendering the view to the section boundary', async () => {
    state.renderThrows = true
    const LazyView = await freshView()
    render(<SectionErrorBoundary section="Analytics"><LazyView {...props} /></SectionErrorBoundary>)
    expect(await screen.findByText('Analytics failed to load')).toBeInTheDocument()
    expect(screen.getByText('view blew up')).toBeInTheDocument()
    expect(screen.queryByText("Analytics couldn't load")).not.toBeInTheDocument()
  })
  it('reloads the page once, without showing the card, on the first chunk failure (#2944)', async () => {
    sessionStorage.removeItem(CHUNK_RELOAD_KEY)
    const reload = vi.fn()
    vi.spyOn(window, 'location', 'get').mockReturnValue({ ...window.location, reload } as Location)
    state.failLoads = 1
    const LazyView = await freshView()
    render(<LazyView {...props} />)
    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1))
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBe('1')
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('clears the reload guard once the chunk loads (#2944)', async () => {
    const LazyView = await freshView()
    render(<LazyView {...props} />)
    expect(await screen.findByTestId('analytics-view')).toBeInTheDocument()
    expect(sessionStorage.getItem(CHUNK_RELOAD_KEY)).toBeNull()
  })
})
