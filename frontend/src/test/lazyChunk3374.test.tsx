import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import type { ReactElement } from 'react'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { lazyChunk } from '../components/Common/lazyChunk'
import { CHUNK_RELOAD_KEY } from '../utils/chunkReload'

// #3374: the shared chunk-failure handling behind every lazy route and dialog.

describe('lazyChunk (#3374)', () => {
  beforeEach(() => {
    sessionStorage.setItem(CHUNK_RELOAD_KEY, '1') // the one automatic reload is already spent
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks(); sessionStorage.clear() })

  it('renders the loaded component with its props', async () => {
    const Lazy = lazyChunk(() => Promise.resolve({ default: ({ n }: { n: number }) => <p>value {n}</p> }), { label: 'Thing' })
    render(<Lazy n={4} />)
    expect(await screen.findByText('value 4')).toBeInTheDocument()
  })

  it('says what is loading, visibly unless quiet, and always in the live region', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const Loud = lazyChunk<object>(() => gate.then((): { default: () => ReactElement } => ({ default: () => <p>done</p> })), { label: 'Settings' })
    const { unmount } = render(<Loud />)
    expect(await screen.findByRole('status')).toHaveTextContent('Loading Settings…')
    expect(screen.getByText('Loading Settings…', { selector: '[aria-hidden="true"]' })).toBeInTheDocument()
    release()
    expect(await screen.findByText('done')).toBeInTheDocument()
    unmount()

    const Quiet = lazyChunk<object>(() => new Promise<{ default: () => ReactElement }>(() => {}), { label: 'the card', quiet: true })
    render(<Quiet />)
    expect(await screen.findByRole('status')).toHaveTextContent('Loading the card…')
    expect(document.querySelector('[aria-hidden="true"]')).toBeNull()
  })

  it('shows a Retry card when the chunk fails, and recovers on Retry', async () => {
    let fail = true
    const Lazy = lazyChunk<object>(() => (fail ? Promise.reject<{ default: () => ReactElement }>(new Error('Failed to fetch dynamically imported module')) : Promise.resolve({ default: () => <p>back</p> })), { label: 'Admin' })
    render(<main><Lazy /></main>)
    expect(await screen.findByRole('alert')).toHaveTextContent("Admin couldn't load")
    expect(screen.getByRole('alert')).toHaveTextContent("Admin didn't download.")
    fail = false
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }))
    expect(await screen.findByText('back')).toBeInTheDocument()
  })

  it('lets a render error inside the loaded component reach the surrounding boundary', async () => {
    const { default: SectionErrorBoundary } = await import('../components/SectionErrorBoundary')
    const Lazy = lazyChunk(() => Promise.resolve({ default: () => { throw new Error('view blew up') } }), { label: 'Admin' })
    render(<SectionErrorBoundary section="Page"><Lazy /></SectionErrorBoundary>)
    expect(await screen.findByText('Page failed to load')).toBeInTheDocument()
    expect(screen.queryByText("Admin couldn't load")).toBeNull()
  })

  it('starts the body sentence with a capital for a lowercase label', async () => {
    const Lazy = lazyChunk<object>(() => Promise.reject<{ default: () => ReactElement }>(new Error('Failed to fetch dynamically imported module')), { label: 'the board' })
    render(<main><Lazy /></main>)
    expect(await screen.findByRole('alert')).toHaveTextContent("The board didn't download.")
  })
})
