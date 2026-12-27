import { docsUrl } from '../help/docsUrl'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import KeyboardShortcutsOverlay from '../components/Board/KeyboardShortcutsOverlay'

describe('KeyboardShortcutsOverlay', () => {
  beforeEach(() => {
    // Pin platform to Mac so chord glyphs are deterministic. A parallel
    // non-Mac branch is exercised via KeyboardShortcutsOverlay's usage of
    // formatShortcut, which has its own coverage in platform.test.ts.
    Object.defineProperty(navigator, 'platform', { value: 'MacIntel', configurable: true })
    Object.defineProperty(navigator, 'userAgentData', { value: undefined, configurable: true })
  })

  it('groups the shortcuts by surface (#2710)', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Everywhere', 'Board views', 'Board', 'Cards', 'Filters', 'Lane order and board switcher',
      "Reorder lanes (on a lane's handle)", 'Card sheet', 'Card Children tab', 'Children view', 'Matrix view', 'History view', 'Command palette', 'Groups page',
    ])
  })

  it('documents the toolbar give-way order under Board, and not off a board (#3179)', () => {
    const { unmount } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText(/gives way in this order/)).toHaveTextContent('1. the count shortens to N cards; 2. View')
    expect(screen.getByText(/gives way in this order/)).toHaveTextContent('except the count, which keeps its full text in its tooltip until the last step and is hidden there (only the unfiltered total stays, in the Lanes menu\'s summary line; the filtered count is not shown at that step)')
    unmount()
    render(<KeyboardShortcutsOverlay onClose={() => {}} onBoard={false} />)
    expect(screen.queryByText(/gives way in this order/)).toBeNull()
  })

  it('lists the lane reorder keys (#2701)', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const section = screen.getByRole('heading', { name: "Reorder lanes (on a lane's handle)" }).parentElement!
    const rows = Array.from(section.querySelectorAll('tr')).map((tr) => Array.from(tr.querySelectorAll('th, td')).map((td) => td.textContent).join(' | '))
    expect(rows).toEqual(expect.arrayContaining([
      expect.stringMatching(/↑ .*↓ \| Move lane up or down$/),
      expect.stringMatching(/↑ .*↓ \| Move lane to top or bottom$/),
      'P | Pin or unpin lane (only while a sort is on)',
      'Esc | Cancel a pick-up and put the lane back',
    ]))
  })

  it('lists every 1.3 key under its surface (#2710)', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const rows = (heading: string) => Array.from(
      screen.getByRole('heading', { name: heading }).parentElement!.querySelectorAll('tr'),
    ).map((tr) => Array.from(tr.querySelectorAll('th, td')).map((td) => td.textContent).join(' | '))
    expect(rows('Filters')).toEqual(expect.arrayContaining([
      'Enter | In the panel\'s search box, add the first match and keep the panel open',
      '⇧Enter | In the panel\'s search box, add the first match and close the panel',
      'F | On a panel row or switch, toggle the filter bar',
    ]))
    // #2905: previous / next card, with the platform's Alt glyph.
    expect(rows('Card sheet')).toEqual([
      expect.stringMatching(/^(Alt\+|⌥)↑ \| Open the previous card$/),
      expect.stringMatching(/^(Alt\+|⌥)↓ \| Open the next card$/),
      // #2895: Links and files.
      expect.stringMatching(/^(Alt\+|⌥)L \| Add a link$/),
      expect.stringMatching(/^(Alt\+|⌥)U \| Upload a file$/),
      expect.stringMatching(/^(Alt\+|⌥)P \| On a focused link or file, pin or unpin it$/),
      'F2 | On a focused link or file, rename it',
      '← → | On the section chips, move between sections',
    ])
    expect(rows('Card Children tab')).toEqual(expect.arrayContaining([
      'Enter | On a child card, open its board preview in place',
      'E | Expand or collapse all previews',
      'O | Inside a preview, open that board',
      'Esc | Close the preview and return to the row that opened it',
    ]))
    expect(rows('Lane order and board switcher')).toHaveLength(3)
    // #2928: next / previous lane, listed with the other single-key board actions.
    expect(rows('Board')).toEqual(expect.arrayContaining(['J | Go to the next lane', 'K | Go to the previous lane']))
    // #3139: arrows and V on a focused board card, listed first in Cards.
    expect(rows('Cards').slice(0, 3)).toEqual([
      '↑ / ↓ | Go to the card above or below, continuing into the next lane',
      '← / → | Go to the card beside it in the previous or next column',
      'Home / End | Go to the first or last card in its column and lane',
    ])
    expect(rows('Cards')).toContain("V | Open the focused card's Move to… menu")
    expect(screen.getByText(/Arrows, Home, End and V act on a focused card on the board/)).toBeInTheDocument()
    expect(rows('Cards')).toEqual(expect.arrayContaining([
      'Esc | In an open card, cancel the open edit or prompt, then close the card',
      '⌘Enter | In the override reason box, submit the reason',
      '⌘Enter | In the bulk-add checklist box, add the items',
    ]))
    expect(rows('Groups page')).toEqual(expect.arrayContaining([
      'Home / End | First or last group',
      'Esc | In the search box, clear the search; in the add row, finish',
      'N | Add a subgroup under the selected group, in a row of the tree (group admins)',
    ]))
    expect(rows('Command palette')).toContain('⌘Enter | Open a board result in a new tab')
    expect(rows('Children view')).toEqual([
      '↑ ↓ ← → | Move between parents and children',
      'Home / End | First or last cell in the row; add Ctrl for the whole grid',
      '⇧Enter | On a parent row, open the parent card',
      'Esc | Leave the grid',
    ])
    expect(rows('Matrix view')).toEqual([
      '↑ ↓ ← → | Move between cells',
      'Home / End | First or last cell in the row; add ⌘ or Ctrl for the whole grid',
      'Page Up / Page Down | Move ten rows',
      'Enter / Space | Open the cell\'s detail',
    ])
    expect(rows('History view')).toEqual([
      '↑ / ↓ | Move between history rows',
      'Enter | Open the focused row\'s detail',
    ])
  })

  it('scrolls only the list, as a focusable named region (#1455)', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const region = screen.getByRole('region', { name: 'Shortcut list' })
    expect(region).toHaveClass('overflow-y-auto', 'scroll-pb-8')
    expect(region).toHaveAttribute('tabindex', '0')
    expect(region).not.toContainElement(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByRole('table', { name: 'Filters' })).toBeInTheDocument()
  })

  it('focuses an overflowing list and shows the fade (#1455)', () => {
    const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(900)
    const { container } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByRole('region', { name: 'Shortcut list' })).toHaveFocus()
    expect(container.querySelector('.bg-gradient-to-t')).not.toBeNull()
    height.mockRestore()
  })

  it('lists the board view bindings (B / S / H / A) in the Board view section', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText('Switch to Board view')).toBeInTheDocument()
    expect(screen.getByText('Switch to Summary view')).toBeInTheDocument()
    expect(screen.getByText('Open full history')).toBeInTheDocument()
    expect(screen.getByText('Switch to Analytics view')).toBeInTheDocument()
  })

  it('renders the G U chord as separate kbd chips joined by "then", not one combo chip', () => {
    const { container } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText('Open the account menu')).toBeInTheDocument()
    const keys = Array.from(container.querySelectorAll('kbd')).map((el) => el.textContent)
    // Two distinct <kbd> chips — G and U — never a single "G U" chip, so the
    // sequential chord can't be mistaken for a simultaneous combo like ⌘K.
    expect(keys).toContain('G')
    expect(keys).toContain('U')
    expect(keys).not.toContain('G U')
    expect(screen.getByText('then')).toBeInTheDocument()
  })

  it('leads with the Everywhere section and lists the board sections on a board (#2473)', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    expect(headings[0]).toBe('Everywhere')
    for (const copy of ['Search boards and groups', 'Open or close the navigation drawer', 'Open the account menu', 'Show this help']) {
      expect(screen.getByText(copy)).toBeInTheDocument()
    }
    expect(screen.getByText('Board views')).toBeInTheDocument()
    expect(screen.queryByText(/Open a board to see them here/)).not.toBeInTheDocument()
  })

  it('off a board, shows only the Everywhere keys and the board-shortcuts box (#2473)', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} onBoard={false} />)
    expect(screen.getByText('Everywhere')).toBeInTheDocument()
    expect(screen.queryByText('Board views')).not.toBeInTheDocument()
    expect(screen.getByText('Board shortcuts.')).toBeInTheDocument()
    expect(screen.getByText(/Filtering, moving cards and switching views have their own keys\. Open a board to see them here\./)).toBeInTheDocument()
  })

  it('shows the L shortcut for Lens view when a lens is available', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} showLens={true} />)
    expect(screen.getByText('Switch to Lens view')).toBeInTheDocument()
  })

  it('hides the L shortcut for Lens view when no lens is configured', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.queryByText('Switch to Lens view')).not.toBeInTheDocument()
  })

  it('lists the Collapse/expand (E), Archived (Y), and Layout (⌘⇧L) actions', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText('Collapse or expand everything')).toBeInTheDocument()
    expect(screen.getByText('Toggle the Archived tab of the Activity drawer')).toBeInTheDocument()
    expect(screen.getByText('Switch card layout (compact / expanded)')).toBeInTheDocument()
  })

  it('surfaces the search shortcut with imperative copy', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText('Focus the search box')).toBeInTheDocument()
    expect(screen.getByText('Show this help')).toBeInTheDocument()
    expect(screen.getByText('Close the topmost menu, panel or dialog; go back when nothing is open')).toBeInTheDocument()
  })

  it('renders platform-aware chord glyphs on Mac (⌘K, ⌘⇧L)', () => {
    const { container } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const keys = Array.from(container.querySelectorAll('kbd')).map((el) => el.textContent)
    expect(keys).toContain('⌘K')
    expect(keys).toContain('⌘⇧L')
    // Bare-letter view bindings render uppercased and on their own.
    expect(keys).toContain('B')
    expect(keys).toContain('S')
    expect(keys).toContain('Y')
  })

  it('keeps the overflow-menu shortcut documented (#853)', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText('Open the Board actions menu (Rename board, Board settings, Export board, Full history, Keyboard shortcuts, as your role allows)')).toBeInTheDocument()
  })

  it('calls onClose when the close button is clicked', () => {
    const onClose = vi.fn()
    render(<KeyboardShortcutsOverlay onClose={onClose} />)
    fireEvent.click(screen.getByRole('button', { name: 'Close' }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('calls onClose when the backdrop is clicked', () => {
    const onClose = vi.fn()
    const { container } = render(<KeyboardShortcutsOverlay onClose={onClose} />)
    const backdrop = container.firstChild as HTMLElement
    fireEvent.mouseDown(backdrop)
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('does not call onClose when clicking inside the card', () => {
    const onClose = vi.fn()
    render(<KeyboardShortcutsOverlay onClose={onClose} />)
    fireEvent.click(screen.getByText('Keyboard shortcuts'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('calls onClose when the Escape key is pressed', () => {
    const onClose = vi.fn()
    render(<KeyboardShortcutsOverlay onClose={onClose} />)
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('widens the key column to w-24 to fit multi-glyph chords', () => {
    const { container } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const firstKeyCell = container.querySelector('th.w-24')
    expect(firstKeyCell).not.toBeNull()
    // The old w-12 width would truncate ⌘⇧L / Ctrl+Shift+L — the audit
    // widened the column so the new longer chords don't clip.
    expect(container.querySelector('th.w-12')).toBeNull()
  })

  it('renders in a fixed overlay container', () => {
    const { container } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const root = container.firstChild as HTMLElement
    expect(root.className).toContain('fixed')
    expect(root.className).toContain('inset-0')
  })

  it('contains a heading for screen readers', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    const heading = screen.getByText('Keyboard shortcuts')
    expect(heading.tagName.toLowerCase()).toBe('h2')
  })
  // #2059 — the card context menu keys and the palette drill-in are platform /
  // non-letter keys; the registry lists them, and no bare letter was added.
  it('lists Menu / Shift+F10 and the palette → / ← drill-in', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText("Open the focused card's action menu")).toBeInTheDocument()
    expect(screen.getByText('Menu / ⇧F10')).toBeInTheDocument()
    expect(screen.getByText("Show a card result's actions / go back")).toBeInTheDocument()
    expect(screen.getByText('→ / ←')).toBeInTheDocument()
  })
})

describe('KeyboardShortcutsOverlay docs link (#2593)', () => {
  it('links the keyboard shortcuts docs page, on and off a board', () => {
    const { unmount } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByRole('link', { name: /Learn more about keyboard shortcuts, opens docs/ })).toHaveAttribute('href', docsUrl('shortcuts'))
    unmount()
    render(<KeyboardShortcutsOverlay onClose={() => {}} onBoard={false} />)
    expect(screen.getByRole('link', { name: /Learn more about keyboard shortcuts/ })).toBeInTheDocument()
  })
})

describe('KeyboardShortcutsOverlay qualifiers (#3100)', () => {
  it('hides the role-gated keys when the permission inputs are absent', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.queryByText('Open board settings')).not.toBeInTheDocument()
    expect(screen.queryByText('Export the board')).not.toBeInTheDocument()
  })

  it('lists each role-gated key only with its own permission', () => {
    const { unmount } = render(<KeyboardShortcutsOverlay onClose={() => {}} canOpenSettings />)
    expect(screen.getByText('Open board settings')).toBeInTheDocument()
    expect(screen.queryByText('Export the board')).not.toBeInTheDocument()
    unmount()
    render(<KeyboardShortcutsOverlay onClose={() => {}} canExport hasChildrenMode hasMatrix />)
    expect(screen.getByText('Export the board')).toBeInTheDocument()
    expect(screen.queryByText('Open board settings')).not.toBeInTheDocument()
  })

  it('states the Children mode limitation and that C toggles', () => {
    render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
    expect(screen.getByText('E, C, F, /, J and K do nothing in Children view.')).toBeInTheDocument()
    expect(screen.getByText('Collapse or expand the hovered swimlane')).toBeInTheDocument()
  })

  describe('Children and Matrix sections follow what the board offers (#3288)', () => {
    const headings = () => screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)
    const cardsNote = () => screen.getByText(/^Arrows, Home, End and V act on a focused card/).textContent

    it('a fresh board lists neither and names neither in the Cards note', () => {
      render(<KeyboardShortcutsOverlay onClose={() => {}} />)
      expect(headings()).not.toContain('Card Children tab')
      expect(headings()).not.toContain('Children view')
      expect(headings()).not.toContain('Matrix view')
      expect(cardsNote()).toMatch(/not on phones\. While/)
    })

    it('a board with both lists both and names both', () => {
      render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode hasMatrix />)
      expect(headings()).toEqual(expect.arrayContaining(['Card Children tab', 'Children view', 'Matrix view']))
      expect(cardsNote()).toMatch(/not on phones, in Children view or Matrix view\./)
    })

    it('a board with only one mode lists and names only that one', () => {
      const { unmount } = render(<KeyboardShortcutsOverlay onClose={() => {}} hasChildrenMode />)
      expect(headings()).toContain('Children view')
      expect(headings()).not.toContain('Matrix view')
      expect(cardsNote()).toMatch(/not on phones or in Children view\. While/)
      unmount()
      render(<KeyboardShortcutsOverlay onClose={() => {}} hasMatrix />)
      expect(headings()).toContain('Matrix view')
      expect(headings()).not.toContain('Children view')
      expect(cardsNote()).toMatch(/not on phones or in Matrix view\. While/)
    })

    it('off a board lists none of the board sections', () => {
      render(<KeyboardShortcutsOverlay onClose={() => {}} onBoard={false} />)
      expect(headings()).not.toContain('Matrix view')
      expect(headings()).not.toContain('Children view')
    })
  })

  it('lists Relations view only where the board offers it, in M, the Cards note and its own section (#1387)', () => {
    const { rerender } = render(<KeyboardShortcutsOverlay onClose={() => {}} canSwitchShowAs hasChildrenMode hasMatrix hasRelations />)
    expect(screen.getByText('Switch Show as (Cards, Children, Matrix, Relations)')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Relations view' })).toBeInTheDocument()
    expect(screen.getByText('E, C, F, /, J and K do nothing in Relations view.')).toBeInTheDocument()
    expect(screen.getByText(/not on phones, in Children view, Matrix view or Relations view\./)).toBeInTheDocument()
    rerender(<KeyboardShortcutsOverlay onClose={() => {}} canSwitchShowAs hasMatrix />)
    expect(screen.queryByRole('heading', { name: 'Relations view' })).toBeNull()
    expect(screen.getByText(/not on phones or in Matrix view\./)).toBeInTheDocument()
  })
})
