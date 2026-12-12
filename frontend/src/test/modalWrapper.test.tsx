import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent, act } from '@testing-library/react'
import { useRef, useState } from 'react'
import userEvent from '@testing-library/user-event'
import ModalWrapper from '../components/shared/ModalWrapper'

describe('ModalWrapper', () => {
  it('renders nothing when open is false', () => {
    const { container } = render(
      <ModalWrapper open={false} onClose={vi.fn()} title="Test">
        <p>Content</p>
      </ModalWrapper>
    )
    expect(container.innerHTML).toBe('')
  })

  it('renders backdrop, panel, title, and children when open', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="My Modal">
        <p>Hello</p>
      </ModalWrapper>
    )
    expect(screen.getByText('My Modal')).toBeInTheDocument()
    expect(screen.getByText('Hello')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('has correct ARIA attributes', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="ARIA Test">
        <p>Body</p>
      </ModalWrapper>
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(dialog).toHaveAttribute('aria-labelledby', 'modal-title')
  })

  it('uses custom labelId for aria-labelledby', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Custom" labelId="custom-id">
        <p>Body</p>
      </ModalWrapper>
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog).toHaveAttribute('aria-labelledby', 'custom-id')
    expect(screen.getByText('Custom')).toHaveAttribute('id', 'custom-id')
  })

  it('renders close button that calls onClose', () => {
    const onClose = vi.fn()
    render(
      <ModalWrapper open={true} onClose={onClose} title="Closable">
        <p>Body</p>
      </ModalWrapper>
    )
    const closeBtn = screen.getByRole('button', { name: 'Close' })
    fireEvent.click(closeBtn)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('calls onClose when backdrop is clicked', () => {
    const onClose = vi.fn()
    const { container } = render(
      <ModalWrapper open={true} onClose={onClose} title="Backdrop Test">
        <p>Body</p>
      </ModalWrapper>
    )
    const backdrop = container.firstChild as HTMLElement
    fireEvent.mouseDown(backdrop)
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('does not call onClose when panel content is clicked', () => {
    const onClose = vi.fn()
    render(
      <ModalWrapper open={true} onClose={onClose} title="Panel Click">
        <p>Body</p>
      </ModalWrapper>
    )
    fireEvent.click(screen.getByText('Body'))
    expect(onClose).not.toHaveBeenCalled()
  })

  it('calls onClose on Escape key', () => {
    const onClose = vi.fn()
    render(
      <ModalWrapper open={true} onClose={onClose} title="Escape Test">
        <p>Body</p>
      </ModalWrapper>
    )
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('hides close button and blocks backdrop click when dismissable is false', () => {
    const onClose = vi.fn()
    const { container } = render(
      <ModalWrapper open={true} onClose={onClose} title="Non-dismissable" dismissable={false}>
        <p>Body</p>
      </ModalWrapper>
    )
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument()
    const backdrop = container.firstChild as HTMLElement
    fireEvent.mouseDown(backdrop)
    fireEvent.click(backdrop)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('renders subtitle when provided', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Title" subtitle="A subtitle">
        <p>Body</p>
      </ModalWrapper>
    )
    expect(screen.getByText('A subtitle')).toBeInTheDocument()
  })

  it('does not render subtitle when not provided', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Title Only">
        <p>Body</p>
      </ModalWrapper>
    )
    const dialog = screen.getByRole('dialog')
    const paragraphs = dialog.querySelectorAll('p')
    // Only the child paragraph, no subtitle
    expect(paragraphs).toHaveLength(1)
    expect(paragraphs[0].textContent).toBe('Body')
  })

  it('applies custom maxWidth', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Width" maxWidth="max-w-2xl">
        <p>Body</p>
      </ModalWrapper>
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('max-w-2xl')
    expect(dialog.className).not.toContain('max-w-lg')
  })

  it('applies panelClassName', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Panel" panelClassName="h-[85vh]">
        <p>Body</p>
      </ModalWrapper>
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('h-[85vh]')
  })

  it('renders header border when headerBorder is true', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Bordered" headerBorder>
        <p>Body</p>
      </ModalWrapper>
    )
    const dialog = screen.getByRole('dialog')
    const header = dialog.firstChild as HTMLElement
    expect(header.className).toContain('border-b')
    expect(header.className).toContain('border-line')
  })

  it('uses design system panel classes', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Design System">
        <p>Body</p>
      </ModalWrapper>
    )
    const dialog = screen.getByRole('dialog')
    expect(dialog.className).toContain('bg-surface')
    expect(dialog.className).toContain('border-line')
    expect(dialog.className).toContain('rounded-lg')
    expect(dialog.className).toContain('shadow-xl')
  })

  it('uses design system backdrop classes', () => {
    const { container } = render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Backdrop">
        <p>Body</p>
      </ModalWrapper>
    )
    const backdrop = container.firstChild as HTMLElement
    expect(backdrop.className).toContain('bg-backdrop/60')
    expect(backdrop.className).toContain('z-50')
    expect(backdrop.className).toContain('fixed')
    expect(backdrop.className).toContain('inset-0')
  })

  it('wraps children in padding div when noPadding is false', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Padded">
        <p>Padded content</p>
      </ModalWrapper>
    )
    const p = screen.getByText('Padded content')
    expect(p.parentElement?.className).toContain('px-6')
    expect(p.parentElement?.className).toContain('pb-6')
  })

  it('traps Tab focus inside the modal panel', async () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Focus Trap">
        <button>First</button>
        <button>Second</button>
      </ModalWrapper>
    )
    const user = userEvent.setup()
    // Buttons inside the modal
    const second = screen.getByRole('button', { name: 'Second' })

    // Move focus to the last focusable element (Close button appears first in DOM)
    // Tab past the last to wrap to first
    second.focus()
    await user.tab()
    // After the last button (second), Tab wraps to the first focusable (close)
    // or back to first button — either way focus stays inside the dialog
    const focused = document.activeElement
    expect(screen.getByRole('dialog').contains(focused)).toBe(true)
    // Specifically not the document body
    expect(focused).not.toBe(document.body)
  })

  it('traps Shift+Tab focus to the last element when on first', async () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Focus Trap Reverse">
        <button>Alpha</button>
        <button>Beta</button>
      </ModalWrapper>
    )
    const user = userEvent.setup()
    // Focus the close button (appears first in DOM as first focusable)
    screen.getByRole('button', { name: 'Close' }).focus()
    await user.tab({ shift: true })
    // Should wrap to last focusable (Beta button)
    const focused = document.activeElement
    expect(screen.getByRole('dialog').contains(focused)).toBe(true)
    expect(focused).not.toBe(document.body)
  })

  it('does not wrap children in padding div when noPadding is true', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="No Padding" noPadding>
        <div data-testid="direct-child" className="custom">Content</div>
      </ModalWrapper>
    )
    const child = screen.getByTestId('direct-child')
    expect(child.className).toBe('custom')
    // Parent should be the dialog panel itself, not a padding wrapper
    expect(child.parentElement?.getAttribute('role')).toBe('dialog')
  })
})

describe('ModalWrapper — backdrop press origin (#2095)', () => {
  it('does not close when a press inside the panel is released on the backdrop', () => {
    const onClose = vi.fn()
    const { container } = render(
      <ModalWrapper open={true} onClose={onClose} title="Drag">
        <p>Body</p>
      </ModalWrapper>
    )
    const backdrop = container.firstChild as HTMLElement
    // The browser fires the click on the common ancestor of press and release.
    fireEvent.mouseDown(screen.getByText('Body'))
    fireEvent.mouseUp(backdrop)
    fireEvent.click(backdrop)
    expect(onClose).not.toHaveBeenCalled()
  })

  it('does not let an earlier backdrop press license a later click', () => {
    const onClose = vi.fn()
    const { container } = render(
      <ModalWrapper open={true} onClose={onClose} title="Drag">
        <p>Body</p>
      </ModalWrapper>
    )
    const backdrop = container.firstChild as HTMLElement
    fireEvent.mouseDown(backdrop)
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
    fireEvent.click(backdrop)
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ModalWrapper — backdrop semantics (#1376)', () => {
  it('marks the click-to-dismiss backdrop presentational; Close button is keyboard-operable', async () => {
    const onClose = vi.fn()
    render(
      <ModalWrapper open={true} onClose={onClose} title="Kbd Modal">
        <p>Body</p>
      </ModalWrapper>
    )
    expect(screen.getByRole('dialog').parentElement).toHaveAttribute('role', 'presentation')
    const user = userEvent.setup()
    screen.getByRole('button', { name: 'Close' }).focus()
    await user.keyboard('{Enter}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ModalWrapper — keyboard operation of the presentational backdrop (#1376)', () => {
  it('Escape closes via the keyboard and the presentation backdrop wraps the dialog', async () => {
    const onClose = vi.fn()
    render(
      <ModalWrapper open={true} onClose={onClose} title="Kbd">
        <p>Body</p>
      </ModalWrapper>
    )
    const backdrop = screen.getByRole('dialog').parentElement as HTMLElement
    expect(backdrop).toHaveAttribute('role', 'presentation')
    expect(backdrop).toContainElement(screen.getByRole('dialog'))
    await userEvent.setup().keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})

describe('ModalWrapper initial focus (#1732)', () => {
  it('moves focus to the panel when no child takes it', () => {
    render(
      <ModalWrapper open onClose={vi.fn()} title="Plain">
        <button>Action</button>
      </ModalWrapper>,
    )
    expect(screen.getByRole('dialog')).toHaveFocus()
  })

  it('does not steal focus from an autofocused child', () => {
    render(
      <ModalWrapper open onClose={vi.fn()} title="Auto">
        <input aria-label="Name" autoFocus />
      </ModalWrapper>,
    )
    expect(screen.getByLabelText('Name')).toHaveFocus()
  })

  // #2204: when the opener is gone by the time the modal closes, focus goes to the fallback.
  describe('restoreFocusTo (#2204)', () => {
    function Harness({ removeOpener }: { removeOpener: boolean }) {
      const [open, setOpen] = useState(false)
      const [openerShown, setOpenerShown] = useState(true)
      const fallbackRef = useRef<HTMLButtonElement>(null)
      return (
        <div>
          <button ref={fallbackRef}>Fallback</button>
          {openerShown && <button onClick={() => setOpen(true)}>Opener</button>}
          <ModalWrapper open={open} onClose={() => setOpen(false)} title="Confirm" restoreFocusTo={() => fallbackRef.current}>
            <button onClick={() => { if (removeOpener) setOpenerShown(false); setOpen(false) }}>Confirm</button>
          </ModalWrapper>
        </div>
      )
    }

    it('focuses the fallback when the opener unmounted with the close', async () => {
      const user = userEvent.setup()
      render(<Harness removeOpener />)
      await user.click(screen.getByRole('button', { name: 'Opener' }))
      await user.click(screen.getByRole('button', { name: 'Confirm' }))
      expect(screen.queryByRole('button', { name: 'Opener' })).not.toBeInTheDocument()
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Fallback' }))
    })

    it('still returns focus to the opener when it is still there', async () => {
      const user = userEvent.setup()
      render(<Harness removeOpener={false} />)
      await user.click(screen.getByRole('button', { name: 'Opener' }))
      act(() => { fireEvent.click(screen.getByRole('button', { name: 'Confirm' })) })
      expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Opener' }))
    })
  })
})

describe('ModalWrapper phone touch targets (#2407)', () => {
  it('carries the 44px container rule for every control kind on the panel', () => {
    render(
      <ModalWrapper open={true} onClose={vi.fn()} title="Phone">
        <button type="button">Go</button>
      </ModalWrapper>
    )
    const panel = screen.getByRole('dialog')
    for (const c of ['max-sm:[&_button]:min-h-11', 'max-sm:[&_button]:min-w-11', 'max-sm:[&_select]:min-h-11', 'max-sm:[&_textarea]:min-h-11']) {
      expect(panel.className).toContain(c)
    }
    expect(panel.className).toContain('max-sm:[&_input:not([type=checkbox]):not([type=radio]):not([type=file]):not([type=color]):not([type=range]):not([type=hidden]):not(.inset-0)]:min-h-11')
    expect(panel.className).toContain('max-sm:[&_label:has(input[type=checkbox])]:min-h-11')
    expect(panel.className).toContain('max-sm:[&_label:has(input[type=radio])]:min-h-11')
    // #3043: the same lifts on a coarse pointer at any width, including a 44px width for checkbox and radio rows.
    const coarse = '[@media(pointer:coarse)]:'
    for (const c of ['[&_button:not([data-touch-exempt])]:min-h-11', '[&_button:not([data-touch-exempt])]:min-w-11', '[&_select]:min-h-11', '[&_textarea]:min-h-11', '[&_label:has(input[type=checkbox])]:min-h-11', '[&_label:has(input[type=checkbox])]:min-w-11', '[&_label:has(input[type=radio])]:min-w-11']) {
      expect(panel.className).toContain(coarse + c)
    }
    // A fine pointer on a desktop is unchanged: every lift is scoped to a phone or a coarse pointer.
    expect(panel.className.split(' ').filter((c) => c.includes('min-h-11')).every((c) => c.startsWith('max-sm:') || c.startsWith(coarse))).toBe(true)
  })

  it('keeps a caller panelClassName after the rule', () => {
    render(<ModalWrapper open={true} onClose={vi.fn()} title="X" panelClassName="max-h-[90vh]"><p>b</p></ModalWrapper>)
    expect(screen.getByRole('dialog').className).toMatch(/min-w-11 max-h-\[90vh\]$/)
  })
})

describe('ModalWrapper bottom placement (#2571)', () => {
  it('docks the panel to the bottom edge below sm and keeps the centered panel above it', () => {
    render(<ModalWrapper open onClose={vi.fn()} title="Sheet" placement="bottom"><button type="button">Inside</button></ModalWrapper>)
    const panel = screen.getByRole('dialog')
    expect(panel).toHaveAttribute('data-placement', 'bottom')
    expect(panel.className).toContain('max-sm:rounded-t-2xl')
    expect(panel.className).toContain('max-sm:max-h-[90dvh]')
    const backdrop = panel.parentElement!
    expect(backdrop.className).toContain('max-sm:items-end')
    expect(backdrop.className).toContain('items-center')
  })

  it('draws a decorative grab handle hidden from assistive tech', () => {
    render(<ModalWrapper open onClose={vi.fn()} title="Sheet" placement="bottom"><p>Body</p></ModalWrapper>)
    const handle = screen.getByRole('dialog').firstElementChild!
    expect(handle).toHaveAttribute('aria-hidden', 'true')
    expect(handle.className).toContain('sm:hidden')
  })

  it('traps focus inside the sheet and returns it to the opener on close', async () => {
    const user = userEvent.setup()
    function Host() {
      const [open, setOpen] = useState(false)
      return (
        <>
          <button type="button" onClick={() => setOpen(true)}>Open sheet</button>
          <ModalWrapper open={open} onClose={() => setOpen(false)} title="Sheet" placement="bottom">
            <button type="button">First</button>
            <button type="button">Last</button>
          </ModalWrapper>
        </>
      )
    }
    render(<Host />)
    const opener = screen.getByRole('button', { name: 'Open sheet' })
    await user.click(opener)
    const dialog = screen.getByRole('dialog')
    for (let i = 0; i < 5; i += 1) {
      await user.tab()
      expect(dialog.contains(document.activeElement)).toBe(true)
    }
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(document.activeElement).toBe(opener)
  })

  it('the centered default carries none of the sheet classes', () => {
    render(<ModalWrapper open onClose={vi.fn()} title="Plain"><p>Body</p></ModalWrapper>)
    const panel = screen.getByRole('dialog')
    expect(panel).not.toHaveAttribute('data-placement')
    expect(panel.className).not.toContain('rounded-t-2xl')
    expect(panel.parentElement!.className).not.toContain('max-sm:items-end')
  })
})
