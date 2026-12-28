import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { createRef } from 'react'
import { render, screen, fireEvent, act, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import SelectDropdown from '../components/Common/SelectDropdown'
import SingleSelectDropdown from '../components/Common/SingleSelectDropdown'
import CheckboxDropdown from '../components/Common/CheckboxDropdown'
import ModalWrapper from '../components/shared/ModalWrapper'

const options = [
  { value: 'a', label: 'Option A' },
  { value: 'b', label: 'Option B' },
  { value: 'c', label: 'Option C' },
]

describe('SelectDropdown', () => {
  beforeEach(() => {
    // no mocks needed — component is self-contained
  })

  // #3458 — a listbox allows only options as children; the divider is aria-hidden, not role="separator".
  it('an open listbox has no separator role and passes a full axe scan', async () => {
    const { baseElement } = render(<SelectDropdown value="a" onChange={() => undefined} options={options} ariaLabel="Sort" />)
    await userEvent.click(screen.getByRole('combobox'))
    const listbox = screen.getByRole('listbox')
    expect(listbox.querySelector('[role="separator"]')).toBeNull()
    const r = await axe.run(baseElement, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })
    expect(r.violations).toEqual([])
  })

  it('the open phone sheet passes a full axe scan', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    try {
      const { baseElement } = render(<SelectDropdown value="a" onChange={() => undefined} options={options} ariaLabel="Sort" phoneSheet />)
      await userEvent.click(screen.getByRole('combobox'))
      expect(screen.getByTestId('select-sheet-scrim')).toBeInTheDocument()
      const listbox = screen.getByRole('listbox')
      expect(listbox.querySelector('[role="separator"]')).toBeNull()
      const r = await axe.run(baseElement, { rules: { 'color-contrast': { enabled: false }, region: { enabled: false } } })
      expect(r.violations).toEqual([])
    } finally { vi.unstubAllGlobals() }
  })

  it('renders without crashing', () => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    expect(screen.getByRole('combobox')).toBeInTheDocument()
    expect(screen.getByText('Option A')).toBeInTheDocument()
  })

  // #2478 — the compact xs trigger (group role picker) keeps the 44px phone target; desktop sizing is unchanged.
  it.each(['xs', 'sm'] as const)('the %s trigger has a phone-only 44px minimum height', (size) => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} size={size} />)
    expect(screen.getByRole('combobox').className).toContain('max-sm:min-h-11')
  })

  it('has correct ARIA attributes when closed', () => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    const trigger = screen.getByRole('combobox')
    expect(trigger).toHaveAttribute('aria-haspopup', 'listbox')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('sets aria-expanded to true when open', async () => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    await userEvent.setup().click(screen.getByRole('combobox'))
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-expanded', 'true')
  })

  it('opens the menu when the trigger is clicked', async () => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    await userEvent.setup().click(screen.getByRole('combobox'))
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    expect(screen.getAllByRole('option').length).toBe(3)
  })

  it('closes the menu when the trigger is clicked again', async () => {
    const user = userEvent.setup()
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    await user.click(screen.getByRole('combobox'))
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    await user.click(screen.getByRole('combobox'))
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('marks the current value option as aria-selected=true', async () => {
    render(<SelectDropdown value="b" onChange={() => undefined} options={options} />)
    await userEvent.setup().click(screen.getByRole('combobox'))
    const selected = screen.getAllByRole('option').find(
      (opt) => opt.getAttribute('aria-selected') === 'true',
    )
    expect(selected).toBeDefined()
    expect(selected?.textContent).toBe('Option B')
  })

  it('calls onChange with the selected value and closes the menu', async () => {
    const onChange = vi.fn()
    render(<SelectDropdown value="a" onChange={onChange} options={options} />)
    await userEvent.setup().click(screen.getByRole('combobox'))
    await userEvent.setup().click(screen.getByRole('option', { name: 'Option B' }))
    expect(onChange).toHaveBeenCalledWith('b')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('opens with ArrowDown and selects with Enter', async () => {
    const onChange = vi.fn()
    render(<SelectDropdown value="a" onChange={onChange} options={options} />)
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    // ArrowDown opens the dropdown
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    // ArrowDown again moves to next option
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    // Enter selects the active option
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('b')
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  it('opens with Space and navigates with arrow keys', () => {
    const onChange = vi.fn()
    render(<SelectDropdown value="a" onChange={onChange} options={options} />)
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: ' ' })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    // ArrowDown → next option; ArrowUp → back to first
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('a')
  })

  it('ArrowUp at the first option stays on the first option (no wrap)', () => {
    const onChange = vi.fn()
    render(<SelectDropdown value="a" onChange={onChange} options={options} />)
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' }) // open; activeIndex = 0 (current value is 'a')
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })   // attempt to go above first — clamps at 0
    fireEvent.keyDown(trigger, { key: 'Enter' })
    // Should select the first option ('a') — no wrap
    expect(onChange).toHaveBeenCalledWith('a')
  })

  it('highlights the active option', () => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    // After opening + ArrowDown, activeIndex = 1 (Option B)
    const opts = screen.getAllByRole('option')
    expect(opts[1].className).toContain('bg-surface-hover')
  })

  // #3211 — fg-tertiary is 4.04:1 on the hover fill in dark theme; the rules line lifts on hover and on the keyboard-active row.
  it('lifts an enabled option description to fg-secondary on hover and on the active row', () => {
    const withDesc = [
      { value: 'a', label: 'Option A', description: 'Rules A' },
      { value: 'b', label: 'Option B', description: 'Rules B' },
    ]
    render(<SelectDropdown value="a" onChange={() => undefined} options={withDesc} />)
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const opts = screen.getAllByRole('option')
    const descs = screen.getAllByTestId('select-option-description')
    expect(opts[0].className).toMatch(/(^|\s)group(\s|$)/)
    expect(descs[0].className).toContain('group-hover:text-fg-secondary')
    expect(descs[0].className).not.toMatch(/(^|\s)text-fg-secondary/)
    expect(descs[1].className).toMatch(/(^|\s)text-fg-secondary/)
  })

  it('closes with Escape key', () => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
  })

  // #1480 — the menu is a fixed, anchored portal so a scrolling modal/panel
  // ancestor can never clip it (jsdom does not clip; see e2e/select-dropdown-clip.spec.ts).
  describe('option groups (#3462)', () => {
    const grouped = [
      { value: 'a', label: 'Apple', group: 'Fruit' },
      { value: 'b', label: 'Banana', group: 'Fruit' },
      { value: 'c', label: 'Carrot', group: 'Vegetable' },
    ]

    it('names each group by its heading, and the heading is not an option', () => {
      render(<SelectDropdown value="a" onChange={() => undefined} options={grouped} />)
      fireEvent.click(screen.getByRole('combobox'))
      expect(within(screen.getByRole('group', { name: 'Fruit' })).getAllByRole('option')).toHaveLength(2)
      expect(within(screen.getByRole('group', { name: 'Vegetable' })).getAllByRole('option')).toHaveLength(1)
      expect(screen.getAllByRole('option')).toHaveLength(3)
      // A press on the heading keeps focus on the trigger and the menu open.
      expect(fireEvent.mouseDown(screen.getByText('Fruit'))).toBe(false)
      expect(screen.getByRole('listbox')).toBeInTheDocument()
    })

    it('moves the highlight across a heading with arrows, Home, End and type-to-jump, and selects', () => {
      const onChange = vi.fn()
      render(<SelectDropdown value="b" onChange={onChange} options={grouped} />)
      const trigger = screen.getByRole('combobox')
      const active = () => document.getElementById(trigger.getAttribute('aria-activedescendant')!)!.textContent
      fireEvent.click(trigger)
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      expect(active()).toBe('Carrot')
      fireEvent.keyDown(trigger, { key: 'ArrowUp' })
      expect(active()).toBe('Banana')
      fireEvent.keyDown(trigger, { key: 'Home' })
      expect(active()).toBe('Apple')
      fireEvent.keyDown(trigger, { key: 'End' })
      expect(active()).toBe('Carrot')
      fireEvent.keyDown(trigger, { key: 'Enter' })
      expect(onChange).toHaveBeenCalledWith('c')
      // "v" matches only the heading "Vegetable", so type-to-jump finds nothing and the menu stays closed.
      fireEvent.keyDown(trigger, { key: 'v' })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    it('renders flat with a single distinct group', () => {
      render(<SelectDropdown value="a" onChange={() => undefined} options={grouped.slice(0, 2)} />)
      fireEvent.click(screen.getByRole('combobox'))
      expect(screen.queryByRole('group')).not.toBeInTheDocument()
      expect(screen.queryByText('Fruit')).not.toBeInTheDocument()
    })

    it('leaves options without a group unheaded next to headed ones', () => {
      render(<SelectDropdown value="a" onChange={() => undefined} options={[{ value: 'z', label: 'None' }, ...grouped]} />)
      fireEvent.click(screen.getByRole('combobox'))
      const groups = screen.getAllByRole('group')
      expect(groups).toHaveLength(3)
      expect(groups[0]).not.toHaveAttribute('aria-labelledby')
    })
  })

  describe('anchored portal menu (#1480)', () => {
    const rect = (top: number, bottom: number, left = 20, width = 100) =>
      ({ top, bottom, left, right: left + width, width, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect

    function mockGeometry(triggerTop: number, triggerBottom: number, menuHeight: number, left = 20, width = 100) {
      vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(triggerTop, triggerBottom, left, width))
      vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(menuHeight)
    }

    afterEach(() => { vi.restoreAllMocks() })

    const renderIt = (onChange: (v: string) => void = () => undefined) =>
      render(<SelectDropdown value="a" onChange={onChange} options={options} />)

    it('renders the menu in a body portal, outside the trigger subtree', async () => {
      const { container } = renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      const panel = screen.getByRole('listbox').parentElement as HTMLElement
      expect(container.contains(panel)).toBe(false)
      expect(panel.parentElement).toBe(document.body)
      expect(panel.style.position).toBe('fixed')
    })

    it('places the menu below the trigger when it fits', async () => {
      mockGeometry(100, 130, 120)
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      const panel = screen.getByRole('listbox').parentElement as HTMLElement
      expect(panel.style.top).toBe('134px')
      expect(panel.style.visibility).not.toBe('hidden')
    })

    it('flips above the trigger when there is no room below', async () => {
      mockGeometry(window.innerHeight - 40, window.innerHeight - 10, 120)
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      const panel = screen.getByRole('listbox').parentElement as HTMLElement
      expect(panel.style.top).toBe(`${window.innerHeight - 40 - 4 - 120}px`)
    })

    it('clamps to the viewport right edge and is at least trigger-wide', async () => {
      mockGeometry(100, 130, 120, window.innerWidth - 20, 100)
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      const panel = screen.getByRole('listbox').parentElement as HTMLElement
      expect(panel.style.left).toBe(`${window.innerWidth - 100 - 8}px`)
      expect(panel.style.minWidth).toBe('100px')
    })

    it('stays hidden until placed', async () => {
      renderIt()
      const trigger = screen.getByRole('combobox')
      // Observe the first committed style by reading it inside a layout-time spy.
      const seen: (string | undefined)[] = []
      const orig = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')!
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
        configurable: true,
        get() {
          const el = this as HTMLElement
          if (el.style?.position === 'fixed') seen.push(el.style.visibility)
          return 100
        },
      })
      await userEvent.click(trigger)
      Object.defineProperty(HTMLElement.prototype, 'offsetHeight', orig)
      expect(seen[0]).toBe('hidden')
      expect((screen.getByRole('listbox').parentElement as HTMLElement).style.visibility).not.toBe('hidden')
    })

    it('returns focus to the trigger after a selection', async () => {
      const onChange = vi.fn()
      renderIt(onChange)
      const trigger = screen.getByRole('combobox')
      await userEvent.click(trigger)
      await userEvent.click(screen.getByRole('option', { name: 'Option B' }))
      expect(onChange).toHaveBeenCalledWith('b')
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })

    it('closes on Tab and leaves focus on the trigger', async () => {
      renderIt()
      const trigger = screen.getByRole('combobox')
      await userEvent.click(trigger)
      fireEvent.keyDown(trigger, { key: 'Tab' })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      expect(trigger).toHaveFocus()
    })

    it('Escape closes only the menu, not an enclosing priority-40 handler', async () => {
      const outer = vi.fn()
      const { useEscapeStack } = await import('../hooks/useEscapeStack')
      function Host() {
        useEscapeStack(() => { outer() }, 40)
        return <SelectDropdown value="a" onChange={() => undefined} options={options} />
      }
      render(<Host />)
      const trigger = screen.getByRole('combobox')
      await userEvent.click(trigger)
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
      expect(outer).not.toHaveBeenCalled()
      expect(trigger).toHaveFocus()
      // With the menu closed, Escape falls through to the enclosing handler.
      fireEvent.keyDown(document, { key: 'Escape' })
      expect(outer).toHaveBeenCalledTimes(1)
    })

    it('marks the selected option with a check mark, not color alone (#2171)', async () => {
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      const selected = screen.getAllByRole('option').filter((o) => o.getAttribute('aria-selected') === 'true')
      expect(selected).toHaveLength(1)
      expect(within(selected[0]).getByTestId('select-selected-mark')).toBeInTheDocument()
      expect(screen.getAllByTestId('select-selected-mark')).toHaveLength(1)
    })

    it('shows the overflow fade only while more options sit below the fold', async () => {
      mockGeometry(100, 130, 120)
      vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
      vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      expect(screen.getByTestId('select-more-below')).toBeInTheDocument()
      // The fade covers the bottom 32px, so the active option scrolls clear of it (#2180).
      expect(screen.getByRole('listbox')).toHaveClass('scroll-pb-8')
    })

    it('caps the panel width to the viewport', async () => {
      mockGeometry(100, 130, 120)
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      expect((screen.getByRole('listbox').parentElement as HTMLElement).style.maxWidth).toBe('calc(100vw - 16px)')
    })

    it('scrolls the active option into view on arrow keys, and Home/End jump to the ends', async () => {
      const spy = vi.fn()
      Element.prototype.scrollIntoView = spy
      renderIt()
      const trigger = screen.getByRole('combobox')
      trigger.focus()
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      spy.mockClear()
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      expect(spy).toHaveBeenCalledWith({ block: 'nearest' })
      fireEvent.keyDown(trigger, { key: 'End' })
      expect(trigger.getAttribute('aria-activedescendant')).toMatch(/-2$/)
      fireEvent.keyDown(trigger, { key: 'Home' })
      expect(trigger.getAttribute('aria-activedescendant')).toMatch(/-0$/)
      expect(spy).toHaveBeenCalledTimes(3)
      delete (Element.prototype as unknown as Record<string, unknown>).scrollIntoView
    })

    it('ignores Home/End while closed', () => {
      renderIt()
      const trigger = screen.getByRole('combobox')
      fireEvent.keyDown(trigger, { key: 'End' })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    it('closes on window resize', async () => {
      mockGeometry(100, 130, 120)
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      act(() => { window.dispatchEvent(new Event('resize')) })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    it('closes on a scroll outside the menu but not inside it', async () => {
      mockGeometry(100, 130, 120)
      renderIt()
      await userEvent.click(screen.getByRole('combobox'))
      act(() => { screen.getByRole('listbox').dispatchEvent(new Event('scroll')) })
      expect(screen.getByRole('listbox')).toBeInTheDocument()
      act(() => { document.dispatchEvent(new Event('scroll')) })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    it('closes on an outside click but not on a click inside the portaled menu', async () => {
      render(
        <>
          <SelectDropdown value="a" onChange={() => undefined} options={options} />
          <button type="button">Outside</button>
        </>,
      )
      await userEvent.click(screen.getByRole('combobox'))
      fireEvent.mouseDown(screen.getByRole('listbox'))
      expect(screen.getByRole('listbox')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Outside' }))
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })
  })

  describe('size variants', () => {
    it('renders with default sm size', () => {
      render(<SelectDropdown value="a" onChange={() => undefined} options={options} size="sm" />)
      const trigger = screen.getByRole('combobox')
      // sm variant uses px-2.5 py-1.5
      expect(trigger.className).toMatch(/px-2\.5/)
    })

    it('renders with xs size', () => {
      render(<SelectDropdown value="a" onChange={() => undefined} options={options} size="xs" />)
      const trigger = screen.getByRole('combobox')
      // xs variant uses px-2 (without the .5)
      expect(trigger.className).toMatch(/px-2\b/)
    })
  })

  describe('disabled + disabledReason', () => {
    it('applies title and aria-label from disabledReason when disabled', () => {
      render(
        <SelectDropdown
          value="a"
          onChange={() => undefined}
          options={options}
          disabled={true}
          disabledReason="Test reason"
        />
      )
      const trigger = screen.getByRole('combobox')
      expect(trigger).toBeDisabled()
      expect(trigger).toHaveAttribute('title', 'Test reason')
      expect(trigger).toHaveAttribute('aria-label', 'Option A, Test reason')
    })

    it('does not set title or aria-label when disabled with no disabledReason', () => {
      render(
        <SelectDropdown
          value="a"
          onChange={() => undefined}
          options={options}
          disabled={true}
        />
      )
      const trigger = screen.getByRole('combobox')
      expect(trigger).toBeDisabled()
      expect(trigger).not.toHaveAttribute('title')
      expect(trigger).not.toHaveAttribute('aria-label')
    })

    it('does not set title or aria-label when enabled even if disabledReason is provided', () => {
      render(
        <SelectDropdown
          value="a"
          onChange={() => undefined}
          options={options}
          disabled={false}
          disabledReason="Should not appear"
        />
      )
      const trigger = screen.getByRole('combobox')
      expect(trigger).not.toBeDisabled()
      expect(trigger).not.toHaveAttribute('title')
      expect(trigger).not.toHaveAttribute('aria-label')
    })

    // #2747 — an unbroken label must be able to shrink the trigger, which break-words does not do.
    it('wraps the label of a disabled trigger, breaking anywhere', () => {
      render(<SelectDropdown value="a" onChange={() => undefined} options={options} disabled />)
      // #2883: the floor is 8ch, not 0, so a tight row cannot cut a short label ("None") in two.
      expect(screen.getByText('Option A')).toHaveClass('min-w-[8ch]', '[overflow-wrap:anywhere]')
      expect(screen.getByText('Option A')).not.toHaveClass('min-w-0')
      expect(screen.getByText('Option A')).not.toHaveClass('truncate')
    })

    it('does not open the menu when disabled and clicked', async () => {
      render(
        <SelectDropdown
          value="a"
          onChange={() => undefined}
          options={options}
          disabled={true}
          disabledReason="Not allowed"
        />
      )
      await userEvent.setup().click(screen.getByRole('combobox'))
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })

    it('does not respond to keyboard when disabled', () => {
      render(
        <SelectDropdown
          value="a"
          onChange={() => undefined}
          options={options}
          disabled={true}
        />
      )
      const trigger = screen.getByRole('combobox')
      trigger.focus()
      fireEvent.keyDown(trigger, { key: 'ArrowDown' })
      expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    })
  })
})

describe('SingleSelectDropdown', () => {
  // #2341 — option menus can render at document.body (portalMenu), outside any panel's 44px rule,
  // so the rows carry their own phone-only minimum height.
  it('gives every option row a phone-only 44px minimum height', async () => {
    render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
    await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
    const rows = within(screen.getByRole('menu')).getAllByRole('menuitem')
    expect(rows.length).toBeGreaterThan(0)
    for (const row of rows) expect(row.className).toContain('max-sm:min-h-11')
  })

  // #1147 — portalMenu escapes an `overflow-x-auto` toolbar strip, which clips an
  // in-flow `absolute top-full` menu to the strip's own height.
  describe('portalMenu', () => {
    it('keeps the menu inside the component subtree by default', async () => {
      const { container } = render(
        <SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} />
      )
      await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
      expect(container.querySelector('[role="menu"]')).not.toBeNull()
    })

    it('renders the menu outside the clipping subtree when portalMenu is set', async () => {
      const { container } = render(
        <SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />
      )
      await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
      const menu = screen.getByRole('menu')
      expect(menu).toBeInTheDocument()
      expect(container.contains(menu)).toBe(false)
      expect((menu as HTMLElement).style.position).toBe('fixed')
    })

    it('still selects an option and closes when the menu is portaled', async () => {
      const onChange = vi.fn()
      render(
        <SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={onChange} portalMenu />
      )
      await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
      await userEvent.click(screen.getByRole('menuitem', { name: 'Option B' }))
      expect(onChange).toHaveBeenCalledWith('b')
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })

    // #1478 — placement is measured, not assumed: below the trigger when it fits,
    // else above it, and dismissed when the page resizes or scrolls under it.
    describe('anchored placement (#1478)', () => {
      const rect = (top: number, bottom: number) =>
        ({ top, bottom, left: 20, right: 120, width: 100, height: bottom - top, x: 20, y: top, toJSON: () => ({}) }) as DOMRect

      function mockGeometry(triggerTop: number, triggerBottom: number, menuHeight: number) {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(rect(triggerTop, triggerBottom))
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(menuHeight)
      }

      afterEach(() => { vi.restoreAllMocks() })

      it('places the menu below the trigger when it fits', async () => {
        mockGeometry(100, 130, 120)
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
        const menu = screen.getByRole('menu') as HTMLElement
        expect(menu.style.top).toBe('134px')
        expect(menu.style.visibility).not.toBe('hidden')
      })

      it('flips above the trigger when there is no room below', async () => {
        mockGeometry(window.innerHeight - 40, window.innerHeight - 10, 120)
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
        const menu = screen.getByRole('menu') as HTMLElement
        expect(menu.style.top).toBe(`${window.innerHeight - 40 - 4 - 120}px`)
      })

      it('clamps the menu to the viewport right edge and is at least trigger-wide', async () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
          ({ top: 100, bottom: 130, left: window.innerWidth - 20, right: window.innerWidth + 80, width: 100, height: 30, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
        )
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120)
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
        const menu = screen.getByRole('menu') as HTMLElement
        expect(menu.style.left).toBe(`${window.innerWidth - 140 - 8}px`)
        expect(menu.style.minWidth).toBe('140px')
        expect(menu.style.maxWidth).toBe('calc(100vw - 16px)')
      })

      it('matches a wider trigger', async () => {
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue(
          ({ top: 100, bottom: 130, left: 20, right: 420, width: 400, height: 30, x: 20, y: 100, toJSON: () => ({}) }) as DOMRect,
        )
        vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(120)
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
        expect((screen.getByRole('menu') as HTMLElement).style.minWidth).toBe('400px')
      })

      it('returns focus to the trigger after a selection', async () => {
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        const trigger = screen.getByRole('button', { name: /Overlay/ })
        await userEvent.click(trigger)
        await userEvent.click(screen.getByRole('menuitem', { name: 'Option B' }))
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
        expect(trigger).toHaveFocus()
      })

      it('closes on Tab from an item and leaves focus on the trigger', async () => {
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        const trigger = screen.getByRole('button', { name: /Overlay/ })
        await userEvent.click(trigger)
        screen.getByRole('menuitem', { name: 'Option A' }).focus()
        fireEvent.keyDown(screen.getByRole('menuitem', { name: 'Option A' }), { key: 'Tab' })
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
        expect(trigger).toHaveFocus()
      })

      it('shows the overflow fade only while more choices sit below the fold', async () => {
        mockGeometry(100, 130, 120)
        const sh = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(500)
        vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(100)
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
        expect(screen.getByTestId('singleselect-more-below')).toBeInTheDocument()
        // The fade covers the bottom 32px, so a focused item scrolls clear of it (#2180).
        expect(screen.getByRole('menu').firstElementChild).toHaveClass('scroll-pb-8')
        sh.mockReturnValue(100)
      })

      it('closes on window resize', async () => {
        mockGeometry(100, 130, 120)
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
        act(() => { window.dispatchEvent(new Event('resize')) })
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      })

      it('closes on a scroll outside the menu but not inside it', async () => {
        mockGeometry(100, 130, 120)
        render(<SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />)
        await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
        act(() => { screen.getByRole('menu').dispatchEvent(new Event('scroll')) })
        expect(screen.getByRole('menu')).toBeInTheDocument()
        act(() => { document.dispatchEvent(new Event('scroll')) })
        expect(screen.queryByRole('menu')).not.toBeInTheDocument()
      })
    })

    it('closes a portaled menu on an outside click', async () => {
      render(
        <>
          <SingleSelectDropdown label="Overlay" options={options} selected={null} onChange={() => undefined} portalMenu />
          <button type="button">Outside</button>
        </>
      )
      await userEvent.click(screen.getByRole('button', { name: /Overlay/ }))
      expect(screen.getByRole('menu')).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Outside' }))
      expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    })
  })

  it('renders without crashing', () => {
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    expect(screen.getByRole('button', { name: /Filter/ })).toBeInTheDocument()
  })

  it('shows the label when nothing is selected', () => {
    render(
      <SingleSelectDropdown label="Priority" options={options} selected={null} onChange={() => undefined} />
    )
    expect(screen.getByRole('button').textContent).toMatch(/Priority/)
  })

  it('shows the selected option label when one is selected', () => {
    render(
      <SingleSelectDropdown label="Priority" options={options} selected="b" onChange={() => undefined} />
    )
    expect(screen.getByRole('button').textContent).toMatch(/Option B/)
  })

  it('has aria-haspopup="menu" and aria-expanded="false" when closed', () => {
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    const trigger = screen.getByRole('button')
    expect(trigger).toHaveAttribute('aria-haspopup', 'menu')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
  })

  it('sets aria-expanded to true when open', async () => {
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    await userEvent.setup().click(screen.getByRole('button'))
    expect(screen.getByRole('button')).toHaveAttribute('aria-expanded', 'true')
  })

  it('opens menu on click and shows all options as menuitems', async () => {
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    await userEvent.setup().click(screen.getByRole('button'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem').length).toBe(3)
  })

  it('closes menu when clicking the trigger a second time', async () => {
    const user = userEvent.setup()
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    await user.click(screen.getByRole('button'))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    await user.click(screen.getByRole('button'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('calls onChange with the selected value when a menuitem is clicked', async () => {
    const onChange = vi.fn()
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={onChange} />
    )
    await userEvent.setup().click(screen.getByRole('button'))
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Option B' }))
    expect(onChange).toHaveBeenCalledWith('b')
  })

  it('calls onChange with null when the already-selected option is clicked (deselect)', async () => {
    const onChange = vi.fn()
    render(
      <SingleSelectDropdown label="Filter" options={options} selected="b" onChange={onChange} />
    )
    await userEvent.setup().click(screen.getByRole('button'))
    await userEvent.setup().click(screen.getByRole('menuitem', { name: 'Option B' }))
    expect(onChange).toHaveBeenCalledWith(null)
  })

  it('opens with ArrowDown and navigates between items', () => {
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    const trigger = screen.getByRole('button')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('opens with Enter key', () => {
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    const trigger = screen.getByRole('button')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(screen.getByRole('menu')).toBeInTheDocument()
  })

  it('closes with Escape key', () => {
    render(
      <SingleSelectDropdown label="Filter" options={options} selected={null} onChange={() => undefined} />
    )
    const trigger = screen.getByRole('button')
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(screen.getByRole('menu')).toBeInTheDocument()
    // Escape is handled via useDropdownEscape — fire on document
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })
})
// #964 — CheckboxDropdown had no dedicated unit tests before this change; it
// was only ever exercised indirectly through FilterBar/CustomFieldFilterControl.
// This suite covers the new onOpenChange/badge/hideSelectionSummary props (and
// the forwardRef) directly, at the component level, independent of FilterBar's
// own facet-collapse wiring (which has its own coverage in filterBar.test.tsx).
describe('CheckboxDropdown', () => {
  const cbOptions = [
    { value: 'a', label: 'Option A' },
    { value: 'b', label: 'Option B' },
  ]

  it('renders without crashing', () => {
    render(<CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} />)
    expect(screen.getByRole('button', { name: 'Filter' })).toBeInTheDocument()
  })

  it('shows a badge with the count and a folded-in aria-label when badge is truthy', () => {
    render(<CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} badge={3} />)
    const trigger = screen.getByRole('button')
    expect(trigger).toHaveAttribute('aria-label', 'Filter, 3 active')
    // A real space before the badge: "Filter3" is one word to axe and misses the name (#2467).
    expect(trigger.textContent).toBe('Filter 3')
  })

  it('names a badged trigger from the label it paints, selection summary included (#2467)', () => {
    render(<CheckboxDropdown label="Assignee" options={cbOptions} selected={['a']} onChange={() => undefined} badge={1} />)
    const trigger = screen.getByRole('button')
    expect(trigger.textContent).toBe('Assignee: Option A 1')
    expect(trigger).toHaveAttribute('aria-label', 'Assignee: Option A, 1 active')
  })

  it('suppresses the badge and aria-label when badge is 0', () => {
    render(<CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} badge={0} />)
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-label')
  })

  it('suppresses the badge and aria-label when badge is undefined', () => {
    render(<CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} />)
    expect(screen.getByRole('button')).not.toHaveAttribute('aria-label')
  })

  it('badge count reflects the passed prop regardless of open/closed state', async () => {
    render(<CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} badge={2} />)
    const trigger = screen.getByRole('button')
    expect(trigger).toHaveTextContent('2')
    await userEvent.setup().click(trigger)
    expect(trigger).toHaveTextContent('2')
  })

  it('hideSelectionSummary keeps the visible and accessible label pinned to the static label even with selections', () => {
    render(
      <CheckboxDropdown label="+ Filter" options={cbOptions} selected={['a', 'b']} onChange={() => undefined} hideSelectionSummary />
    )
    const trigger = screen.getByRole('button', { name: '+ Filter' })
    expect(trigger).toHaveTextContent('+ Filter')
    expect(trigger.textContent).not.toContain('Option A')
  })

  it('without hideSelectionSummary, the trigger label reflects the normal selection summary', () => {
    render(<CheckboxDropdown label="Filter" options={cbOptions} selected={['a']} onChange={() => undefined} />)
    expect(screen.getByRole('button').textContent).toMatch(/Filter: Option A/)
  })

  it('calls onOpenChange(true) then onOpenChange(false) across a click-toggle open/close cycle', async () => {
    const onOpenChange = vi.fn()
    render(
      <CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} onOpenChange={onOpenChange} />
    )
    const user = userEvent.setup()
    const trigger = screen.getByRole('button')
    await user.click(trigger)
    expect(onOpenChange).toHaveBeenLastCalledWith(true)
    await user.click(trigger)
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('calls onOpenChange(false) on outside click', async () => {
    const onOpenChange = vi.fn()
    render(
      <div>
        <button>Outside</button>
        <CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} onOpenChange={onOpenChange} />
      </div>
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: 'Filter' }))
    expect(onOpenChange).toHaveBeenLastCalledWith(true)
    await user.click(screen.getByText('Outside'))
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('calls onOpenChange(false) on Escape', async () => {
    const onOpenChange = vi.fn()
    render(
      <CheckboxDropdown label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} onOpenChange={onOpenChange} />
    )
    const user = userEvent.setup()
    await user.click(screen.getByRole('button'))
    expect(onOpenChange).toHaveBeenLastCalledWith(true)
    await user.keyboard('{Escape}')
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('forwards a ref to the trigger button element', () => {
    const ref = createRef<HTMLButtonElement>()
    render(<CheckboxDropdown ref={ref} label="Filter" options={cbOptions} selected={[]} onChange={() => undefined} />)
    expect(ref.current).toBe(screen.getByRole('button'))
  })
})

describe('SelectDropdown option keyboard parity (#1376)', () => {
  it('an option that holds focus selects on Enter and Space', async () => {
    const onChange = vi.fn()
    const user = userEvent.setup()
    render(<SelectDropdown value="a" onChange={onChange} options={options} />)
    await user.click(screen.getByRole('combobox'))
    const opts = screen.getAllByRole('option')
    opts[1].focus()
    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith(options[1].value)
  })
})

describe('SelectDropdown type-to-jump (#2051)', () => {
  const zones = ['Africa/Cairo', 'America/Chicago', 'America/Denver', 'Asia/Tokyo', 'Pacific/Auckland'].map((z) => ({ value: z, label: z }))
  const setup = (onChange = vi.fn()) => {
    render(<SelectDropdown value="Africa/Cairo" onChange={onChange} options={zones} />)
    return { onChange, trigger: screen.getByRole('combobox') }
  }

  it('moves the highlight to the first label that starts with the typed text, then Enter selects it', async () => {
    const user = userEvent.setup()
    const { onChange, trigger } = setup()
    trigger.focus()
    await user.keyboard('{Enter}')
    await user.keyboard('asia')
    expect(trigger.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Asia/Tokyo' }).id)
    await user.keyboard('{Enter}')
    expect(onChange).toHaveBeenCalledWith('Asia/Tokyo')
  })

  it('opens the menu on the match when a letter is typed while closed', async () => {
    const user = userEvent.setup()
    const { trigger } = setup()
    trigger.focus()
    await user.keyboard('p')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
    expect(trigger.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Pacific/Auckland' }).id)
  })

  it('cycles through matches on a repeated letter and ignores a miss', async () => {
    const user = userEvent.setup()
    const { trigger } = setup()
    trigger.focus()
    await user.keyboard('{Enter}')
    await user.keyboard('a')
    expect(trigger.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'America/Chicago' }).id)
    await user.keyboard('a')
    expect(trigger.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'America/Denver' }).id)
    await user.keyboard('zzz')
    expect(trigger.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'America/Denver' }).id)
  })

  it('keeps typed letters from reaching document-level shortcuts, closed and open', async () => {
    const user = userEvent.setup()
    const { trigger } = setup()
    const spy = vi.fn()
    document.addEventListener('keydown', spy)
    try {
      trigger.focus()
      await user.keyboard('p')
      expect(trigger.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Pacific/Auckland' }).id)
      await user.keyboard('a')
      expect(trigger.getAttribute('aria-activedescendant')).toBe(screen.getByRole('option', { name: 'Pacific/Auckland' }).id)
      expect(spy).not.toHaveBeenCalled()
    } finally {
      document.removeEventListener('keydown', spy)
    }
  })

  it('does not hijack a modified key, and Space still opens when nothing was typed', async () => {
    const user = userEvent.setup()
    const { trigger } = setup()
    trigger.focus()
    await user.keyboard('{Control>}a{/Control}')
    expect(trigger).toHaveAttribute('aria-expanded', 'false')
    await user.keyboard(' ')
    expect(trigger).toHaveAttribute('aria-expanded', 'true')
  })
})

describe('SelectDropdown disabled options (#2719, #1692)', () => {
  // a, [b disabled], c, [d disabled]: the disabled rows sit between and after the enabled ones.
  const mixed = [
    { value: 'a', label: 'Alpha' },
    { value: 'b', label: 'Bravo', disabled: true, description: 'Add a swimlane first' },
    { value: 'c', label: 'Charlie' },
    { value: 'd', label: 'Delta', disabled: true, description: "Its first column doesn't allow new cards" },
  ]
  const setup = (value = 'a', opts = mixed) => {
    const onChange = vi.fn()
    render(<SelectDropdown value={value} onChange={onChange} options={opts} ariaDescribedBy="help" />)
    return { onChange, trigger: screen.getByRole('combobox') }
  }
  const active = (trigger: HTMLElement) => document.getElementById(trigger.getAttribute('aria-activedescendant') ?? '')?.textContent

  it('stays in the list, muted, aria-disabled, named by its label and described by its reason', async () => {
    const { trigger } = setup()
    await userEvent.setup().click(trigger)
    const bravo = screen.getByRole('option', { name: 'Bravo' })
    expect(bravo).toHaveAttribute('aria-disabled', 'true')
    expect(bravo).toHaveAccessibleDescription('Add a swimlane first')
    expect(bravo.className).toContain('text-fg-muted')
    expect(bravo.className).toContain('cursor-not-allowed')
    expect(bravo.className).not.toContain('hover:bg-surface-hover')
    expect(screen.getByRole('option', { name: 'Alpha' })).not.toHaveAttribute('aria-disabled')
    expect(screen.getAllByTestId('select-option-description').map((d) => d.textContent)).toEqual([
      'Add a swimlane first', "Its first column doesn't allow new cards",
    ])
  })

  it('names the disabled options with their reasons in the trigger description, after the caller\'s own', () => {
    const { trigger } = setup()
    const ids = trigger.getAttribute('aria-describedby')!.split(' ')
    expect(ids[0]).toBe('help')
    expect(document.getElementById(ids[1])).toHaveTextContent(
      "Unavailable: Bravo (Add a swimlane first); Delta (Its first column doesn't allow new cards).",
    )
  })

  it('adds no description when no option is disabled', () => {
    render(<SelectDropdown value="a" onChange={() => undefined} options={options} />)
    expect(screen.getByRole('combobox')).not.toHaveAttribute('aria-describedby')
  })

  it('ignores a click on a disabled option and keeps the menu open', async () => {
    const user = userEvent.setup()
    const { onChange, trigger } = setup()
    await user.click(trigger)
    await user.click(screen.getByRole('option', { name: 'Bravo' }))
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })

  it('a focused disabled option ignores Enter and Space', async () => {
    const user = userEvent.setup()
    const { onChange, trigger } = setup()
    await user.click(trigger)
    screen.getByRole('option', { name: 'Bravo' }).focus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(onChange).not.toHaveBeenCalled()
  })

  it('arrow keys skip disabled options and stop at the last enabled one (no wrap)', () => {
    const { onChange, trigger } = setup()
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' }) // open on Alpha
    expect(active(trigger)).toBe('Alpha')
    fireEvent.keyDown(trigger, { key: 'ArrowDown' }) // over Bravo
    expect(active(trigger)).toBe('Charlie')
    fireEvent.keyDown(trigger, { key: 'ArrowDown' }) // Delta is disabled and last: stay
    expect(active(trigger)).toBe('Charlie')
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    expect(active(trigger)).toBe('Alpha')
    fireEvent.keyDown(trigger, { key: 'ArrowUp' })
    expect(active(trigger)).toBe('Alpha')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('a')
  })

  it('Home and End land on the first and last enabled options', () => {
    const opts = [{ value: 'z', label: 'Zero', disabled: true, description: 'No' }, ...mixed]
    const { trigger } = setup('c', opts)
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(trigger, { key: 'Home' })
    expect(active(trigger)).toBe('Alpha')
    fireEvent.keyDown(trigger, { key: 'End' })
    expect(active(trigger)).toBe('Charlie')
  })

  it('type-to-jump skips a disabled match', async () => {
    const user = userEvent.setup()
    const opts = [
      { value: 'a', label: 'Alpha' },
      { value: 'b1', label: 'Bravo', disabled: true, description: 'No' },
      { value: 'b2', label: 'Beta' },
    ]
    const { trigger } = setup('a', opts)
    trigger.focus()
    await user.keyboard('b')
    expect(active(trigger)).toBe('Beta')
    await user.keyboard('{Escape}')
    await user.keyboard('{Enter}')
    await user.keyboard('bra')
    // "b" lands on Beta again; "br" matches only the disabled Bravo, so the highlight stays put.
    expect(active(trigger)).toBe('Beta')
  })

  it('is never the initial highlight: a disabled first option opens on the first enabled one', () => {
    const opts = [{ value: 'x', label: 'Xray', disabled: true, description: 'No' }, { value: 'y', label: 'Yankee' }]
    const { onChange, trigger } = setup('', opts)
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(active(trigger)).toBe('Yankee')
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(onChange).toHaveBeenCalledWith('y')
  })

  it('with every option disabled nothing is highlighted and Enter selects nothing', () => {
    const opts = [{ value: 'x', label: 'Xray', disabled: true, description: 'No' }]
    const { onChange, trigger } = setup('', opts)
    trigger.focus()
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    expect(trigger).not.toHaveAttribute('aria-activedescendant')
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    fireEvent.keyDown(trigger, { key: 'End' })
    fireEvent.keyDown(trigger, { key: 'Enter' })
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByRole('listbox')).toBeInTheDocument()
  })
})

describe('SelectDropdown anchored menu host (#3073)', () => {
  const options = [{ value: 'a', label: 'Apple' }, { value: 'b', label: 'Banana' }]
  const open = (style?: React.CSSProperties, modal = true) => {
    const onChange = vi.fn()
    render(
      <div role="dialog" aria-modal={modal || undefined} aria-label="Host" style={style}>
        <SelectDropdown value="a" onChange={onChange} options={options} ariaLabel="Fruit" />
      </div>,
    )
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    fireEvent.click(trigger)
    return { trigger, onChange }
  }

  it('portals into the aria-modal dialog, selects from it, and closes on Tab and Escape', () => {
    const onChange = vi.fn()
    const onClose = vi.fn()
    // A real modal: its focus trap and Escape handler compete with the menu's.
    render(
      <ModalWrapper open onClose={onClose} title="Host">
        <SelectDropdown value="a" onChange={onChange} options={options} ariaLabel="Fruit" />
      </ModalWrapper>,
    )
    const dialog = screen.getByRole('dialog', { name: 'Host' })
    const trigger = screen.getByRole('combobox')
    trigger.focus()
    fireEvent.click(trigger)
    expect(dialog).toContainElement(screen.getByRole('listbox'))
    expect(screen.getByRole('listbox').parentElement).toHaveClass('z-[61]')
    fireEvent.click(screen.getByRole('option', { name: 'Banana' }))
    expect(onChange).toHaveBeenCalledWith('b')
    fireEvent.click(trigger)
    // The trigger is the dialog's last stop, so the trap wraps to Close instead of leaving.
    fireEvent.keyDown(trigger, { key: 'Tab' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
    trigger.focus()
    fireEvent.click(trigger)
    fireEvent.keyDown(trigger, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).not.toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(trigger).toHaveFocus()
  })

  it.each([
    ['inside a modal dialog', true, 'z-[61]'],
    ['on <body>', false, 'z-50'],
  ])('layers the phone sheet and its scrim %s', (_where, modal, layer) => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }))
    render(
      <div role="dialog" aria-modal={modal || undefined} aria-label="Host">
        <SelectDropdown value="a" onChange={vi.fn()} options={options} ariaLabel="Fruit" phoneSheet />
      </div>,
    )
    fireEvent.click(screen.getByRole('combobox'))
    expect(screen.getByTestId('select-sheet-scrim')).toHaveClass(layer)
    expect(screen.getByRole('listbox').parentElement).toHaveClass(layer)
    vi.unstubAllGlobals()
  })

  it('stays on <body> outside a modal dialog', () => {
    open(undefined, false)
    expect(screen.getByRole('dialog', { name: 'Host' })).not.toContainElement(screen.getByRole('listbox'))
    expect(screen.getByRole('listbox').parentElement).toHaveClass('z-50')
    expect(screen.getByRole('listbox').parentElement).not.toHaveClass('z-[61]')
  })

  it('stays on <body> when the dialog would re-anchor a fixed child', () => {
    open({ transform: 'translateX(0px)' })
    expect(screen.getByRole('dialog', { name: 'Host' })).not.toContainElement(screen.getByRole('listbox'))
  })
})

// #3471: a value whose option was removed is an internal key, never text for a person.
describe('SelectDropdown with an unmatched value (#3471)', () => {
  it('shows a neutral fallback, names the trigger with it, and still opens on the first option', async () => {
    render(<SelectDropdown value="12:1" onChange={() => undefined} options={options} ariaLabel="Column" />)
    const trigger = screen.getByRole('combobox', { name: 'Choose an option, Column' })
    expect(trigger).toHaveTextContent('Choose an option')
    expect(screen.queryByText('12:1')).toBeNull()
    await userEvent.click(trigger)
    const first = screen.getByRole('option', { name: 'Option A' })
    expect(trigger).toHaveAttribute('aria-activedescendant', first.id)
  })

  it('prefers the placeholder', () => {
    render(<SelectDropdown value="gone" placeholder="Choose a field" onChange={() => undefined} options={options} />)
    expect(screen.getByRole('combobox')).toHaveTextContent('Choose a field')
  })
})

// #3471: the checkbox picker's label skips a picked value whose option was removed.
describe('CheckboxDropdown with a removed option (#3471)', () => {
  const lanes = [{ value: 1, label: 'EMEA' }, { value: 2, label: 'APAC' }, { value: 12, label: 'LATAM' }]
  const picker = (options: typeof lanes, selected: number[], placeholder?: string) =>
    <CheckboxDropdown label="Swimlanes" options={options} selected={selected} onChange={() => undefined} placeholder={placeholder} />
  const trigger = () => screen.getByRole('button')

  it('drops the removed pick from the label, and counts only real options toward All', () => {
    const { rerender } = render(picker(lanes, [1, 12]))
    expect(trigger()).toHaveTextContent(/^Swimlanes: EMEA, LATAM$/)
    rerender(picker(lanes.slice(0, 2), [1, 12]))
    expect(trigger()).toHaveTextContent(/^Swimlanes: EMEA$/)
    rerender(picker(lanes.slice(0, 2), [1, 2, 12]))
    expect(trigger()).toHaveTextContent(/^Swimlanes: All$/)
    rerender(picker(lanes.slice(0, 2), [12]))
    expect(trigger()).toHaveTextContent(/^Swimlanes$/)
  })

  it('reads the placeholder when every pick was removed', () => {
    render(picker(lanes.slice(0, 2), [12], 'Any swimlane'))
    expect(trigger()).toHaveTextContent(/^Any swimlane$/)
  })
})
