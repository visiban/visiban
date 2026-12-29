import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { useState } from 'react'
import { render, screen, cleanup, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ModalWrapper from '../components/shared/ModalWrapper'
import OverflowMenu, { type OverflowItem } from '../components/Layout/OverflowMenu'
import { stubVisualViewport, clearVisualViewport } from "./visualViewportStub"

afterEach(() => {
  cleanup()
})

function item(
  id: string,
  label: string,
  overrides: Partial<OverflowItem> = {},
): OverflowItem {
  return {
    id,
    label,
    onSelect: vi.fn(),
    ...overrides,
  }
}

describe('OverflowMenu', () => {
  it('renders the kebab trigger with the correct aria-label', () => {
    render(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    expect(screen.getByRole('button', { name: 'Board actions' })).toBeInTheDocument()
  })

  it('sets aria-describedby on the trigger only when triggerDescribedBy is passed (#2083)', () => {
    const { rerender } = render(<OverflowMenu items={[item('a', 'Alpha')]} />)
    expect(screen.getByRole('button', { name: 'Board actions' })).not.toHaveAttribute('aria-describedby')
    rerender(<OverflowMenu items={[item('a', 'Alpha')]} triggerDescribedBy="why-short" />)
    expect(screen.getByRole('button', { name: 'Board actions' })).toHaveAttribute('aria-describedby', 'why-short')
  })

  it('does not render at all when the items array is empty', () => {
    const { container } = render(
      <OverflowMenu items={[]} showDot={false} onDismissDot={() => {}} />,
    )
    expect(container.firstChild).toBeNull()
  })

  it('clicking the trigger opens the menu and lists items', async () => {
    render(
      <OverflowMenu
        items={[item('a', 'Alpha'), item('b', 'Beta')]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Alpha' })).toBeInTheDocument()
    expect(screen.getByRole('menuitem', { name: 'Beta' })).toBeInTheDocument()
  })

  it('item click fires onSelect and closes the menu', async () => {
    const onSelect = vi.fn()
    render(
      <OverflowMenu
        items={[item('a', 'Alpha', { onSelect })]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Alpha' }))
    expect(onSelect).toHaveBeenCalledOnce()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('first-encounter dot renders only when showDot is true', () => {
    const { rerender, container } = render(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    expect(container.querySelector('.bg-primary-emphasis')).toBeNull()

    rerender(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={true}
        onDismissDot={() => {}}
      />,
    )
    const dot = container.querySelector('.bg-primary-emphasis')
    expect(dot).not.toBeNull()
    expect(dot?.className).toMatch(/pointer-events-none/)
  })

  it('intentional kebab click fires onDismissDot', async () => {
    const onDismissDot = vi.fn()
    render(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={true}
        onDismissDot={onDismissDot}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    expect(onDismissDot).toHaveBeenCalledOnce()
  })

  it('opening via externalOpen does NOT fire onDismissDot', () => {
    const onDismissDot = vi.fn()
    const { rerender } = render(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={true}
        onDismissDot={onDismissDot}
        externalOpen={false}
        onExternalOpenChange={() => {}}
      />,
    )
    rerender(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={true}
        onDismissDot={onDismissDot}
        externalOpen={true}
        onExternalOpenChange={() => {}}
      />,
    )
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(onDismissDot).not.toHaveBeenCalled()
  })

  it('Escape closes the menu and returns focus to the kebab', async () => {
    render(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Board actions' })
    await userEvent.setup().click(trigger)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(trigger)
  })

  it('outside click closes the menu', async () => {
    render(
      <div>
        <OverflowMenu
          items={[item('a', 'Alpha')]}
          showDot={false}
          onDismissDot={() => {}}
        />
        <button type="button">Outside</button>
      </div>,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.mouseDown(screen.getByRole('button', { name: 'Outside' }))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('renders shortcut hints as <kbd> elements when provided', async () => {
    render(
      <OverflowMenu
        items={[
          item('export', 'Export board', { shortcut: '⌘⇧E' }),
          item('shortcuts', 'Keyboard shortcuts', { shortcut: '?' }),
        ]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    const kbds = screen.getAllByText(/⌘⇧E|\?/)
    const kbdEls = kbds.filter((el) => el.tagName === 'KBD')
    expect(kbdEls.length).toBe(2)
  })

  it('renders separator before items that request separatorBefore', async () => {
    render(
      <OverflowMenu
        items={[
          item('a', 'Alpha'),
          item('b', 'Beta', { separatorBefore: true }),
        ]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    const separators = screen.getAllByRole('separator')
    expect(separators.length).toBe(1)
  })

  it('disabled item does not fire onSelect on click', async () => {
    const onSelect = vi.fn()
    render(
      <OverflowMenu
        items={[
          item('a', 'Alpha', {
            onSelect,
            disabled: true,
            disabledReason: 'Export is not available for this board',
          }),
        ]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    const menuItem = screen.getByRole('menuitem', { name: /Alpha/ })
    expect(menuItem).toHaveAttribute('aria-disabled', 'true')
    expect(menuItem).not.toBeDisabled()
    expect(menuItem.getAttribute('title')).toBeNull()
    // #3201: the reason is visible text and the row's description, not just a title.
    expect(screen.getByTestId('menu-item-reason')).toHaveTextContent('Export is not available for this board')
    expect(menuItem).toHaveAccessibleDescription('Export is not available for this board')
    await userEvent.setup().click(menuItem)
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('controlled mode: onExternalOpenChange reports state changes', async () => {
    const onExternalOpenChange = vi.fn()
    render(
      <OverflowMenu
        items={[item('a', 'Alpha')]}
        showDot={false}
        onDismissDot={() => {}}
        externalOpen={false}
        onExternalOpenChange={onExternalOpenChange}
      />,
    )
    await userEvent.setup().click(
      screen.getByRole('button', { name: 'Board actions' }),
    )
    expect(onExternalOpenChange).toHaveBeenCalledWith(true)
  })

  it('moves focus to the trigger before onSelect runs (#1775)', async () => {
    let activeDuringSelect: Element | null = null
    const onSelect = vi.fn(() => { activeDuringSelect = document.activeElement })
    render(<OverflowMenu items={[item('a', 'Alpha', { onSelect })]} />)
    const trigger = screen.getByRole('button', { name: 'Board actions' })
    await userEvent.setup().click(trigger)
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Alpha' }))
    expect(activeDuringSelect).toBe(trigger)
    expect(trigger).toHaveFocus()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('a ModalWrapper opened from an item returns focus to the trigger on close (#1775)', async () => {
    function Harness() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <OverflowMenu items={[item('a', 'Open it', { onSelect: () => setOpen(true) })]} />
          <ModalWrapper open={open} onClose={() => setOpen(false)} title="Thing">
            <button>Inside</button>
          </ModalWrapper>
        </>
      )
    }
    const user = userEvent.setup()
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: 'Board actions' })
    await user.click(trigger)
    await user.click(screen.getByRole('menuitem', { name: 'Open it' }))
    const dialog = await screen.findByRole('dialog', { name: 'Thing' })
    await user.tab()
    expect(dialog).toContainElement(document.activeElement as HTMLElement)
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('does not move focus or call onSelect for a disabled item (#1775)', async () => {
    const onSelect = vi.fn()
    render(<OverflowMenu items={[item('a', 'Alpha', { onSelect, disabled: true, disabledReason: 'No' })]} />)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Board actions' }))
    fireEvent.click(screen.getByRole('menuitem'))
    expect(onSelect).not.toHaveBeenCalled()
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })
})

describe('OverflowMenu — keyboard navigation', () => {
  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('auto-focuses the first enabled item when opened', async () => {
    render(
      <OverflowMenu
        items={[
          item('a', 'Alpha', { disabled: true, disabledReason: 'x' }),
          item('b', 'Beta'),
          item('c', 'Gamma'),
        ]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Board actions' })
    fireEvent.click(trigger)
    // The autofocus runs on a setTimeout(0) tick
    vi.runAllTimers()
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Beta' }))
  })

  it('ArrowDown moves focus onto an aria-disabled item too (#3201: it stays in the roving order)', () => {
    render(
      <OverflowMenu
        items={[
          item('a', 'Alpha'),
          item('b', 'Beta', { disabled: true, disabledReason: 'x' }),
          item('c', 'Gamma'),
        ]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
    vi.runAllTimers()
    const alpha = screen.getByRole('menuitem', { name: 'Alpha' })
    alpha.focus()
    fireEvent.keyDown(alpha, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: /Beta/ }))
  })

  it('ArrowUp wraps from the first enabled item to the last enabled item', () => {
    render(
      <OverflowMenu
        items={[item('a', 'Alpha'), item('b', 'Beta'), item('c', 'Gamma')]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Board actions' }))
    vi.runAllTimers()
    const alpha = screen.getByRole('menuitem', { name: 'Alpha' })
    alpha.focus()
    fireEvent.keyDown(alpha, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(screen.getByRole('menuitem', { name: 'Gamma' }))
  })

  describe('viewport fit (#1457)', () => {
    afterEach(() => { vi.restoreAllMocks() })

    const rectAt = (top: number, bottom: number) =>
      ({ top, bottom, left: 900, right: 924, width: 24, height: bottom - top, x: 900, y: top, toJSON: () => ({}) }) as DOMRect

    function openAt(top: number, bottom: number, height = 200) {
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(height)
      const utils = render(
        <OverflowMenu items={[item('a', 'Alpha'), item('b', 'Beta')]} ariaLabel="Actions for alice" />,
      )
      const trigger = screen.getByRole('button', { name: 'Actions for alice' })
      trigger.getBoundingClientRect = () => rectAt(top, bottom)
      fireEvent.click(trigger)
      return utils
    }

    it('opens below the trigger when the measured height fits', () => {
      openAt(100, 124)
      const menu = screen.getByRole('menu')
      expect(menu.style.top).toBe('128px')
      expect(menu.style.visibility).toBe('')
      expect(menu.style.maxHeight).toBe(`${window.innerHeight - 16}px`)
    })
    it('opens below the trigger when the measured height fits with a visualViewport (#2161)', () => {
      stubVisualViewport({ height: 300 });
      try {
      openAt(100, 124)
      const menu = screen.getByRole('menu')
      expect(menu.style.maxHeight).toBe('284px')
    
      } finally { clearVisualViewport(); }
    })

    it('opens upward for a bottom-row trigger instead of running off-screen', () => {
      openAt(window.innerHeight - 40, window.innerHeight - 16)
      expect(screen.getByRole('menu').style.top).toBe(`${window.innerHeight - 40 - 4 - 200}px`)
    })

    it('pins to the bottom edge when it fits neither below nor above', () => {
      const height = window.innerHeight - 60
      openAt(100, 124, height)
      expect(screen.getByRole('menu').style.top).toBe(`${window.innerHeight - 8 - height}px`)
    })

    it('closes on resize and on an outside scroll, not on a scroll of the menu itself', () => {
      openAt(100, 124)
      fireEvent.scroll(screen.getByRole('menu'))
      expect(screen.getByRole('menu')).toBeInTheDocument()
      fireEvent.scroll(document)
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Actions for alice' }))
      expect(screen.getByRole('menu')).toBeInTheDocument()
      fireEvent(window, new Event('resize'))
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })
  })

  describe('horizontal fit (#2988)', () => {
    afterEach(() => { vi.restoreAllMocks() })

    const rectX = (left: number, right: number) =>
      ({ top: 100, bottom: 124, left, right, width: right - left, height: 24, x: left, y: 100, toJSON: () => ({}) }) as DOMRect

    function openAtX(left: number, right: number, align?: 'left' | 'right', width = 0) {
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
      if (width) vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(width)
      render(<OverflowMenu items={[item('a', 'Alpha')]} ariaLabel="Actions" align={align} />)
      const trigger = screen.getByRole('button', { name: 'Actions' })
      trigger.getBoundingClientRect = () => rectX(left, right)
      fireEvent.click(trigger)
      return screen.getByRole('menu')
    }

    it('keeps a right-aligned panel inside the left edge for a leftmost trigger', () => {
      const menu = openAtX(4, 28)
      expect(menu.style.right).toBe('')
      expect(parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8)
    })

    it('uses the measured width, not the 240 minimum, for the fit', () => {
      // 300px panel: trigger right edge at 280 leaves a negative left (-20) -> clamped.
      const menu = openAtX(256, 280, 'right', 300)
      expect(parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8)
    })

    it('stays right-anchored when the panel fits', () => {
      const menu = openAtX(900, 924)
      expect(menu.style.right).toBe(`${window.innerWidth - 924}px`)
      expect(menu.style.left).toBe('')
    })

    it('align="left" still flips to right-aligned past the right edge', () => {
      const menu = openAtX(window.innerWidth - 30, window.innerWidth - 6, 'left')
      expect(menu.style.right).toBe('6px')
      expect(menu.style.left).toBe('')
    })

    it('align="left" anchors at the trigger left when it fits', () => {
      const menu = openAtX(100, 124, 'left')
      expect(menu.style.left).toBe('100px')
    })

    describe('narrow viewports', () => {
      const originalWidth = window.innerWidth
      const setWidth = (w: number) =>
        Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: w })
      afterEach(() => { setWidth(originalWidth) })

      it('keeps a flipped panel inside a 375px phone viewport', () => {
        setWidth(375)
        const menu = openAtX(4, 28)
        const left = parseFloat(menu.style.left)
        expect(left).toBeGreaterThanOrEqual(8)
        expect(left + 240).toBeLessThanOrEqual(367)
      })

      it('keeps the right anchor when the viewport is narrower than the panel', () => {
        setWidth(200)
        const menu = openAtX(4, 28)
        expect(menu.style.right).not.toBe('')
      })
    })
  })

})

describe('OverflowMenu — 44px rows on a phone (#3201)', () => {
  it('sizes menuitemcheckbox and menuitemradio rows like menuitem rows', async () => {
    render(
      <OverflowMenu
        items={[item('a', 'Alpha', { checked: true, toggle: true }), item('b', 'Beta', { checked: false })]}
        showDot={false}
        onDismissDot={() => {}}
      />,
    )
    await userEvent.setup().click(screen.getByRole('button', { name: 'Board actions' }))
    const menu = screen.getByRole('menu')
    expect(screen.getByRole('menuitemcheckbox')).toBeInTheDocument()
    // One prefix selector covers menuitem, menuitemcheckbox and menuitemradio.
    expect(menu.className).toMatch(/\[&_\[role\^=menuitem\]\]:min-h-11/)
  })
})

describe('OverflowMenu closed by a resize (#3593)', () => {
  const open = async () => {
    render(<><input aria-label="other" /><OverflowMenu items={[item('a', 'Alpha')]} /></>)
    await userEvent.setup().click(screen.getByRole('button', { name: 'Board actions' }))
  }

  it('moves focus from inside the menu to the kebab', async () => {
    await open()
    screen.getByRole('menuitem', { name: 'Alpha' }).focus()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Board actions' })).toHaveFocus()
  })

  it('leaves focus that was elsewhere alone', async () => {
    await open()
    screen.getByRole('textbox', { name: 'other' }).focus()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'other' })).toHaveFocus()
  })
})
