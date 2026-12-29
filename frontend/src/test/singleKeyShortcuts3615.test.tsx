// #3615 (WCAG 2.1.4): one setting turns every single-key shortcut, and every hint for one, off.
import { readdirSync, readFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { act, render, renderHook, screen, fireEvent, within } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { setSingleKeyShortcuts, singleKeyShortcutBlocked, useSingleKeyShortcuts } from '../utils/singleKeyShortcuts'
import KeyboardShortcutsOverlay from '../components/Board/KeyboardShortcutsOverlay'
import ShortcutsHelpHost from '../components/Layout/ShortcutsHelpHost'
import { buildTourSteps } from '../components/Board/onboardingTourSteps'
import { filterBarToggleTooltip } from '../components/Board/filterBarToggle'
import { viewMovedText } from '../components/Board/movedHereText'
import { organizeHint } from '../utils/groupOrganize'
import SettingsPage from '../pages/SettingsPage'
import type { User } from '../types'

vi.mock('../api/auth', () => ({}))
vi.mock('../context/ThemeContext', () => ({ useTheme: () => ({ preference: 'dark', setPreference: vi.fn() }) }))
vi.mock('../components/Layout/Navbar', () => ({ default: () => null }))

const KEY = 'user:prefs:single-key-shortcuts'
const press = (key: string, mods = {}) => ({ key, ctrlKey: false, metaKey: false, altKey: false, ...mods })

afterEach(() => { act(() => setSingleKeyShortcuts(true)) })

describe('the setting', () => {
  it('is on by default and blocks nothing', () => {
    expect(localStorage.getItem(KEY)).toBeNull()
    expect(singleKeyShortcutBlocked(press('f'))).toBe(false)
  })

  it('off, blocks printable characters and nothing else', () => {
    setSingleKeyShortcuts(false)
    expect(localStorage.getItem(KEY)).toBe('off')
    for (const key of ['f', 'A', '/', '?', '.', '[', '1']) expect(singleKeyShortcutBlocked(press(key))).toBe(true)
    for (const key of [' ', 'Enter', 'Escape', 'ArrowUp', 'Home', 'Delete', 'F2']) expect(singleKeyShortcutBlocked(press(key))).toBe(false)
    for (const mod of ['ctrlKey', 'metaKey', 'altKey']) expect(singleKeyShortcutBlocked(press('k', { [mod]: true }))).toBe(false)
  })

  it('follows a change made in another tab, and ignores other keys', () => {
    const { result } = renderHook(() => useSingleKeyShortcuts())
    localStorage.setItem(KEY, 'off')
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: 'something-else' })) })
    expect(result.current).toBe(true)
    act(() => { window.dispatchEvent(new StorageEvent('storage', { key: KEY })) })
    expect(result.current).toBe(false)
  })

  it('still applies for this visit when storage is unavailable', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota') })
    setSingleKeyShortcuts(false)
    expect(singleKeyShortcutBlocked(press('f'))).toBe(true)
    spy.mockRestore()
  })

  it('is a switch under Settings, Behavior', () => {
    render(
      <MemoryRouter initialEntries={['/settings?tab=behavior']}>
        <SettingsPage user={{ id: 1, username: 'jdoe' } as User} onLogout={vi.fn()} onUserUpdated={vi.fn()} />
      </MemoryRouter>,
    )
    const toggle = screen.getByRole('switch', { name: 'Single-key shortcuts' })
    expect(toggle).toBeChecked()
    expect(toggle).toHaveAccessibleDescription(/speech input.*Saved in this browser\./)
    fireEvent.click(toggle)
    expect(toggle).not.toBeChecked()
    expect(singleKeyShortcutBlocked(press('f'))).toBe(true)
  })
})

describe('hints while the setting is off', () => {
  const overlay = <KeyboardShortcutsOverlay onClose={vi.fn()} showLens canOpenSettings canExport canSwitchShowAs hasChildrenMode hasMatrix hasRelations />
  const keys = () => screen.getAllByRole('rowheader').map((h) => h.textContent)

  it('the shortcuts list drops single keys, keeps the rest, and says where to turn them on', () => {
    const { unmount } = render(overlay)
    expect(keys()).toEqual(expect.arrayContaining(['F', '[', '?', 'GthenU', 'Esc']))
    expect(screen.getByTestId('single-key-setting-hint')).toHaveTextContent('To turn off shortcuts')
    unmount()

    setSingleKeyShortcuts(false)
    render(overlay)
    expect(keys().filter((k) => /^[A-Z/.?[]$/.test(k!))).toEqual([])
    expect(keys()).not.toContain('GthenU')
    expect(screen.queryByText(/Show the card's recent activity/)).not.toBeInTheDocument()
    expect(screen.queryByText(/do nothing in/)).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: 'Board views' })).not.toBeInTheDocument()
    expect(keys()).toEqual(expect.arrayContaining(['Esc', '↑ / ↓', 'Space + drag', 'Enter / Space']))
    expect(within(screen.getByRole('region', { name: 'Shortcut list' })).getByText(/^Arrows, Home and End act on/)).toBeInTheDocument()
    expect(screen.getByTestId('single-key-setting-hint')).toHaveTextContent('Single-key shortcuts are off')
  })

  it('? does not open the list, which the menus still do', () => {
    render(<ShortcutsHelpHost />)
    setSingleKeyShortcuts(false)
    fireEvent.keyDown(document.body, { key: '?' })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    act(() => setSingleKeyShortcuts(true))
    fireEvent.keyDown(document.body, { key: '?' })
    expect(screen.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeInTheDocument()
  })

  it('copy that names a key leaves it out', () => {
    expect(filterBarToggleTooltip(true, true)).toBe('Hide the filter bar (F)')
    expect(filterBarToggleTooltip(false, false)).toBe('Show the filter bar')
    expect(viewMovedText(['cards', 'matrix'], true)).not.toMatch(/Press/)
    expect(organizeHint(true)).toMatch(/press M\.$/)
    expect(organizeHint(false)).toMatch(/choose Move…\.$/)
    const bodies = (singleKeys: boolean) => buildTourSteps({ canComment: true, canMoveCards: true, singleKeys }).map((s) => s.body).join(' ')
    expect(bodies(true)).toMatch(/press C while/)
    expect(bodies(false)).not.toMatch(/press [A-Z]\b(?!nter)/)
    expect(bodies(false)).toMatch(/press Enter/)
  })
})

// A new single-key handler or hint must follow the setting too. These read the source and check the shapes below only:
// key text built another way (a tooltip string, say) is not seen.
describe('every single-key handler and hint follows the setting', () => {
  const SRC = join(__dirname, '..')
  const files = readdirSync(SRC, { recursive: true, encoding: 'utf8' })
    .filter((f) => /\.tsx?$/.test(f) && !f.startsWith('test'))
    .map((f) => ({ path: relative(SRC, join(SRC, f)), text: readFileSync(join(SRC, f), 'utf8') }))

  it('handlers that compare against a printable key ask singleKeyShortcutBlocked', () => {
    // ⌘K only.
    const MODIFIER_ONLY = ['components/Common/GlobalCommandPalette.tsx']
    const handlers = files.filter((f) => /\bkey (===|!==) "[^"\s]"|case "[a-z]":\n/.test(f.text) && /KeyboardEvent|onKeyDown/.test(f.text))
    expect(handlers.length).toBeGreaterThan(8)
    expect(handlers.filter((f) => !f.text.includes('singleKeyShortcutBlocked(')).map((f) => f.path)).toEqual(MODIFIER_ONLY)
  })

  it('a key named in data is drawn by SingleKeyHint', () => {
    const named = files.filter((f) => /\b(hint|shortcut): "[^"]"/.test(f.text))
    expect(named.map((f) => f.path)).toEqual(['components/Common/CommandPalette.tsx'])
    expect(named.every((f) => f.text.includes('<SingleKeyHint'))).toBe(true)
  })

  it('no aria-keyshortcuts names a single key unconditionally', () => {
    expect(files.filter((f) => /aria-keyshortcuts="[^"]"/.test(f.text)).map((f) => f.path)).toEqual([])
    const expressions = files.flatMap((f) => f.text.split('\n')
      .flatMap((line) => line.match(/aria-keyshortcuts=\{.*/g) ?? [])
      // formatShortcut builds a modifier chord, which the setting does not cover.
      .filter((e) => /["`] ?[!-~]["`]/.test(e) && !e.includes('formatShortcut({ mod: true'))
      .map((e) => ({ path: f.path, e })))
    expect(expressions.length).toBeGreaterThan(8)
    expect(expressions.filter(({ e }) => !e.includes('singleKeys'))).toEqual([])
  })

  it('a literal <kbd> key sits in a block gated on the setting', () => {
    // The gate opens on the same line or one of the two above it.
    const hints = files.flatMap((f) => f.text.split('\n').flatMap((line, i, lines) =>
      /<kbd[^>]*>[!-~]<\/kbd>/.test(line) && !line.trim().startsWith('/*')
        ? [{ path: f.path, line: i + 1, gated: lines.slice(Math.max(0, i - 2), i + 1).join('\n').includes('singleKeys &&') }]
        : []))
    expect(hints.length).toBeGreaterThan(2)
    expect(hints.filter((h) => !h.gated)).toEqual([])
  })
})
