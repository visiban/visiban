import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import BoardActivityDrawer from '../components/Board/BoardActivityDrawer'

const viewport = (large: boolean) => {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query === '(min-width: 1024px)' ? large : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
}

beforeEach(() => vi.unstubAllGlobals())
afterEach(() => vi.unstubAllGlobals())

describe('activity drawer below lg (#3384)', () => {
  it('is a modal dialog with a scrim, keeps Tab inside and returns focus', () => {
    viewport(false)
    const onClose = vi.fn()
    const opener = document.body.appendChild(document.createElement('button'))
    opener.focus()
    const { unmount } = render(<BoardActivityDrawer feed={[]} onClose={onClose} onOpenHistory={vi.fn()} />)
    const dialog = screen.getByRole('dialog', { name: 'Activity' })
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    const stops = dialog.querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')
    stops[stops.length - 1].focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(stops[0])
    fireEvent.click(screen.getByTestId('activity-scrim'))
    expect(onClose).toHaveBeenCalled()
    unmount()
    expect(document.activeElement).toBe(opener)
    opener.remove()
  })

  it.each([[true, 'H'], [false, null]] as const)('offers the H shortcut only where it works (large=%s)', (large, shortcut) => {
    viewport(large)
    render(<BoardActivityDrawer feed={[]} onClose={vi.fn()} onOpenHistory={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Full history' }).getAttribute('aria-keyshortcuts')).toBe(shortcut)
  })

  it('stays non-modal from lg up', () => {
    viewport(true)
    render(<BoardActivityDrawer feed={[]} onClose={vi.fn()} onOpenHistory={vi.fn()} />)
    expect(screen.getByRole('complementary', { name: 'Activity' })).not.toHaveAttribute('aria-modal')
    expect(screen.queryByTestId('activity-scrim')).not.toBeInTheDocument()
    // No trap: Tab from the last stop is left to the browser rather than wrapped to the first.
    const stops = screen.getByRole('complementary').querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')
    stops[stops.length - 1].focus()
    fireEvent.keyDown(document.activeElement!, { key: 'Tab' })
    expect(document.activeElement).toBe(stops[stops.length - 1])
  })
})
