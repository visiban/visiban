import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { useMemo, useRef, useState } from 'react'
import { render, screen, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import Navbar from '../components/Layout/Navbar'
import NavDrawer from '../components/Layout/NavDrawer'
import BoardSwitcher from '../components/Layout/BoardSwitcher'
import { NavDrawerContext, ShellNavDataContext } from '../contexts/ShellNavContext'
import type { ShellNavData } from '../contexts/ShellNavContext'
import { ThemeProvider } from '../context/ThemeContext'
import { OPEN_DRAWER_ACCOUNT_EVENT } from '../components/Layout/shellNavModel'
import type { User } from '../types'

// #3126 (fixes #3079): the phone board header is two lines built in DOM order, with no account menu; the account
// menu's Help & docs, Theme and Sign out live in the drawer, and G then U opens the drawer there.

vi.mock('../api/notifications', () => ({
  listNotifications: vi.fn().mockResolvedValue([]),
  getUnreadCount: vi.fn().mockResolvedValue(0),
  markAllRead: vi.fn().mockResolvedValue(undefined),
  markRead: vi.fn().mockResolvedValue(undefined),
}))

const user = { id: 1, username: 'jdoe', email: 'j@example.com', display_name: 'Jane Doe', is_site_admin: false } as unknown as User
const navData = { loading: false, groups: [], boards: [], starredBoards: [], recentBoards: [], flows: [] } as unknown as ShellNavData

let phone = true
// 600-639px: the app scope is phone, the board scope is not (#3253).
let only639 = false
const realMatchMedia = window.matchMedia
beforeEach(() => {
  phone = true
  only639 = false
  window.matchMedia = ((query: string) => ({
    matches: only639 ? query === '(max-width: 639px)' : /^\(max-width: (599|639)px\)$/.test(query) ? phone : false,
    media: query, onchange: null,
    addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia
})
afterEach(() => { window.matchMedia = realMatchMedia })

function Shell({ board = true, onLogout = vi.fn(), switcher = false }: { board?: boolean; onLogout?: () => void; switcher?: boolean }) {
  const [open, setOpen] = useState(false)
  const menuButtonRef = useRef<HTMLButtonElement>(null)
  const drawer = useMemo(() => ({ open, setOpen, toggle: () => setOpen((v) => !v), menuButtonRef, registerHeader: () => () => {} }), [open])
  return (
    <MemoryRouter initialEntries={['/boards/1']}>
      <ThemeProvider>
        <NavDrawerContext.Provider value={drawer}>
          <ShellNavDataContext.Provider value={navData}>
            <Navbar
              user={user}
              onLogout={onLogout}
              onUserUpdated={vi.fn()}
              afterBreadcrumb={board ? <div data-testid="board-header-actions"><button type="button">Board actions</button></div> : undefined}
              phoneHeaderSlots={board ? { live: <div data-testid="board-header-live"><span>Live</span></div>, activity: <div data-testid="board-header-activity"><button type="button">Activity</button></div> } : undefined}
              breadcrumb={[{ label: 'Roadmap', suffix: <button type="button">Star board</button>, render: switcher ? <BoardSwitcher board={{ id: 1, name: 'Roadmap', group: null }} /> : undefined }]}
            />
            <NavDrawer user={user} onLogout={onLogout} />
          </ShellNavDataContext.Provider>
        </NavDrawerContext.Provider>
      </ThemeProvider>
    </MemoryRouter>
  )
}

describe('phone board header (#3126)', () => {
  it('draws two lines in DOM order: menu, name, Search, ⋮ / star, Live, spacer, Notifications, Activity', () => {
    render(<Shell />)
    const banner = screen.getByRole('banner')
    expect(banner).toHaveAttribute('data-two-line', 'phone')
    const line1 = within(screen.getByTestId('board-header-line1'))
    const line2 = within(screen.getByTestId('board-header-line2'))
    expect(line1.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Open navigation', expect.stringMatching(/^Search/), 'Board actions',
    ])
    expect(line1.getByRole('heading', { level: 1 })).toHaveTextContent('Roadmap')
    expect(line2.getAllByRole('button').map((b) => b.getAttribute('aria-label') ?? b.textContent)).toEqual([
      'Star board', 'Notifications', 'Activity',
    ])
    expect(screen.getByTestId('board-header-line2-start')).toContainElement(screen.getByRole('button', { name: 'Star board' }))
    // Live comes before the spacer and Notifications.
    const live = screen.getByTestId('board-header-live')
    expect(live.compareDocumentPosition(screen.getByRole('button', { name: 'Notifications' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    // No CSS order and no display: contents anywhere in the header (shell-and-navigation § Phone toolbar sheets).
    expect(banner.outerHTML).not.toMatch(/\border-\d|max-sm:contents/)
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' }).className).not.toMatch(/contents/)
    // The account menu is in the drawer, not the header.
    expect(within(banner).queryByRole('button', { name: /Account menu/ })).toBeNull()
  })

  it('a desktop board header keeps one row with the account menu', () => {
    phone = false
    render(<Shell />)
    expect(screen.getByRole('banner')).not.toHaveAttribute('data-two-line')
    expect(screen.queryByTestId('board-header-line1')).toBeNull()
    expect(within(screen.getByRole('banner')).getByRole('button', { name: /Account menu/ })).toBeInTheDocument()
  })

  it('at 600-639px a board page keeps the one-line header and a non-board page the two-line phone one (#3253)', () => {
    only639 = true
    const board = render(<Shell />)
    expect(screen.getByRole('banner')).not.toHaveAttribute('data-two-line')
    expect(screen.queryByTestId('board-header-line1')).toBeNull()
    expect(within(screen.getByRole('banner')).getByRole('button', { name: /Account menu/ })).toBeInTheDocument()
    board.unmount()
    render(<Shell board={false} />)
    // Other pages stay on the app scope: still the phone one-row header at 639.
    expect(screen.getByRole('banner')).toHaveClass('max-sm:relative')
  })

  it('at 600-639px no part of a board header carries phone styling; a non-board page keeps max-sm (#3253)', async () => {
    only639 = true
    const u = userEvent.setup()
    const board = render(<Shell switcher />)
    const menu = screen.getByRole('button', { name: 'Open navigation' })
    // Menu button: logo tile and border stay until 600px.
    expect(menu.className).toMatch(/max-\[599px\]:border-transparent/)
    expect(menu.className).not.toMatch(/max-sm:/)
    expect(menu.querySelector('svg:last-child, [class*="w-[26px]"]')?.getAttribute('class') ?? '').not.toMatch(/max-sm:hidden/)
    const nav = screen.getByRole('navigation', { name: 'Breadcrumb' })
    expect(nav.className).not.toMatch(/flex-1/)
    // Search and the bell: phone sizing and the full-width panel start below 600px.
    const search = screen.getByRole('button', { name: /^Search/ })
    expect(search.className).toMatch(/max-\[599px\]:border-transparent/)
    expect(search.className).not.toMatch(/max-sm:/)
    expect(screen.getByRole('button', { name: 'Notifications' }).className).not.toMatch(/max-sm:/)
    // The board switcher: no phone styling on the name, and it opens as a popover, not the bottom sheet.
    const name = screen.getByTestId('board-name-text')
    expect(name.className).toMatch(/max-\[599px\]:line-clamp-2/)
    expect(name.className).not.toMatch(/max-sm:/)
    const trigger = within(screen.getByRole('heading', { level: 1 })).getByRole('button')
    expect(trigger.className).not.toMatch(/max-sm:/)
    await u.click(trigger)
    expect(document.querySelector('[data-variant="popover"]')).not.toBeNull()
    expect(document.querySelector('[data-variant="sheet"]')).toBeNull()
    board.unmount()
    // A non-board page is unchanged: the app scope's max-sm classes.
    render(<Shell board={false} />)
    const plainMenu = screen.getByRole('button', { name: 'Open navigation' })
    expect(plainMenu.className).toMatch(/max-sm:border-transparent/)
    expect(plainMenu.className).not.toMatch(/599px/)
    expect(screen.getByRole('navigation', { name: 'Breadcrumb' })).toHaveClass('max-sm:flex-1')
    expect(screen.getByRole('button', { name: /^Search/ }).className).toMatch(/max-sm:border-transparent/)
    expect(screen.getByRole('button', { name: 'Notifications' }).className).toMatch(/max-sm:min-h-11/)
  })

  it('below 600px the board switcher opens as the bottom sheet (#3253)', async () => {
    const u = userEvent.setup()
    render(<Shell switcher />)
    await u.click(within(screen.getByRole('heading', { level: 1 })).getByRole('button'))
    expect(document.querySelector('[data-variant="sheet"]')).not.toBeNull()
  })

  it('a phone page without a board keeps its one-row header and account menu, anchoring the bell panel to the header', () => {
    render(<Shell board={false} />)
    // The notifications panel is max-sm:top-full on the header (bell wrapper max-sm:static), so the header is positioned.
    expect(screen.getByRole('banner')).toHaveClass('max-sm:relative')
    expect(screen.queryByTestId('board-header-line1')).toBeNull()
    expect(within(screen.getByRole('banner')).getByRole('button', { name: /Account menu/ })).toBeInTheDocument()
  })

  it('the drawer holds Help & docs, Theme and Sign out', async () => {
    const onLogout = vi.fn()
    const u = userEvent.setup()
    render(<Shell onLogout={onLogout} />)
    await u.click(screen.getByRole('button', { name: 'Open navigation' }))
    const account = within(screen.getByTestId('drawer-account'))
    const help = account.getByRole('link', { name: /Help & docs/ })
    expect(help).toHaveAttribute('target', '_blank')
    expect(help.getAttribute('href')).toMatch(/^https?:/)
    const theme = account.getByRole('group', { name: 'Theme' })
    const light = within(theme).getByRole('button', { name: 'Light' })
    expect(within(theme).getAllByRole('button')).toHaveLength(3)
    await u.click(light)
    expect(light).toHaveAttribute('aria-pressed', 'true')
    expect(within(theme).getByRole('button', { name: 'Dark' })).toHaveAttribute('aria-pressed', 'false')
    await u.click(account.getByRole('button', { name: 'Sign out' }))
    expect(onLogout).toHaveBeenCalledTimes(1)
  })

  it('G then U opens the drawer at its account section on a phone board page', async () => {
    const u = userEvent.setup()
    render(<Shell />)
    expect(screen.queryByTestId('drawer-account')).toBeNull()
    await u.keyboard('g')
    await u.keyboard('u')
    const help = await screen.findByRole('link', { name: /Help & docs/ })
    expect(help).toHaveFocus()
    expect(screen.queryByRole('menu')).toBeNull()
  })

  it('the open-account request on an already open drawer focuses the account section, and a later open still focuses Close', async () => {
    // Inside the modal drawer the G U chord is ignored (a global shortcut), so the request is dispatched directly.
    const u = userEvent.setup()
    render(<Shell />)
    await u.click(screen.getByRole('button', { name: 'Open navigation' }))
    expect(screen.getByRole('button', { name: /Close/ })).toHaveFocus()
    act(() => { window.dispatchEvent(new CustomEvent(OPEN_DRAWER_ACCOUNT_EVENT)) })
    expect(screen.getByRole('link', { name: /Help & docs/ })).toHaveFocus()
    await u.keyboard('{Escape}')
    expect(screen.queryByTestId('drawer-account')).toBeNull()
    await u.click(screen.getByRole('button', { name: 'Open navigation' }))
    expect(screen.getByRole('button', { name: /Close/ })).toHaveFocus()
  })

  it('opening the drawer with its button still focuses Close, not the account section', async () => {
    const u = userEvent.setup()
    render(<Shell />)
    await act(async () => { await u.click(screen.getByRole('button', { name: 'Open navigation' })) })
    expect(screen.getByRole('button', { name: /Close/ })).toHaveFocus()
  })
})
