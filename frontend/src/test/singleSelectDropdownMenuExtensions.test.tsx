/**
 * SingleSelectDropdown's additive props for the board preset picker (#1146):
 * option descriptions, a trigger suffix and label wrapper, a menu header, and
 * command items that share the roving focus with the options. Every prop is
 * optional; a caller that passes none renders exactly as before.
 */
import { describe, it, expect, vi } from 'vitest'
import { render, screen, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import SingleSelectDropdown from '../components/Common/SingleSelectDropdown'

const OPTIONS = [
  { value: 'a', label: 'Alpha', description: 'First letter' },
  { value: 'b', label: 'Beta' },
]

describe('SingleSelectDropdown menu extensions (#1146)', () => {
  it('renders an option description as a second line inside the menu item', async () => {
    render(<SingleSelectDropdown label="Pick" options={OPTIONS} selected={null} onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }))
    const alpha = screen.getByRole('menuitem', { name: 'Alpha First letter' })
    expect(within(alpha).getByText('First letter')).toHaveClass('text-xs', 'text-fg-tertiary')
    // An option without a description keeps its bare label.
    expect(screen.getByRole('menuitem', { name: 'Beta' }).textContent).toBe('Beta')
  })

  it('renders the trigger suffix and folds the detail into the accessible name', () => {
    render(
      <SingleSelectDropdown
        label="Pick" ariaLabel="Letter" ariaLabelDetail="modified" options={OPTIONS} selected="a"
        onChange={vi.fn()} triggerSuffix={<span>Modified</span>} labelClassName="truncate"
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Alpha, modified, Letter' })
    expect(trigger).toHaveTextContent('AlphaModified')
    expect(within(trigger).getByText('Alpha')).toHaveClass('truncate')
  })

  it('omits the detail when it is empty', () => {
    render(<SingleSelectDropdown label="Pick" ariaLabel="Letter" ariaLabelDetail="" options={OPTIONS} selected="a" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Alpha, Letter' })).toBeInTheDocument()
  })

  it('shows a non-interactive header and runs an action without calling onChange', async () => {
    const onChange = vi.fn()
    const onSelect = vi.fn()
    render(
      <SingleSelectDropdown
        label="Pick" options={OPTIONS} selected="a" onChange={onChange}
        menuHeader={<span>Changed: two things</span>}
        menuActions={[{ key: 'reset', label: 'Reset', onSelect }]}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Alpha' })
    await userEvent.click(trigger)
    expect(screen.getByText('Changed: two things')).toBeInTheDocument()
    expect(screen.getAllByRole('menuitem').map((i) => i.textContent)).toEqual(['Reset', 'AlphaFirst letter', 'Beta'])
    await userEvent.click(screen.getByRole('menuitem', { name: 'Reset' }))
    expect(onSelect).toHaveBeenCalledTimes(1)
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('roves Up/Down/Home/End across actions and options together', async () => {
    const user = userEvent.setup()
    render(
      <SingleSelectDropdown
        label="Pick" options={OPTIONS} selected={null} onChange={vi.fn()}
        menuActions={[{ key: 'reset', label: 'Reset', onSelect: vi.fn() }]}
      />,
    )
    screen.getByRole('button', { name: 'Pick' }).focus()
    await user.keyboard('{Enter}{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: 'Reset' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: /^Alpha/ })).toHaveFocus()
    await user.keyboard('{End}')
    expect(screen.getByRole('menuitem', { name: 'Beta' })).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(screen.getByRole('menuitem', { name: 'Beta' })).toHaveFocus()
    await user.keyboard('{Home}')
    expect(screen.getByRole('menuitem', { name: 'Reset' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('exposes the selection with menuitemradio + aria-checked when asked', async () => {
    render(<SingleSelectDropdown label="Pick" options={OPTIONS} selected="b" onChange={vi.fn()} optionRole="menuitemradio" />)
    await userEvent.click(screen.getByRole('button', { name: 'Beta' }))
    expect(screen.getByRole('menuitemradio', { name: 'Beta' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('menuitemradio', { name: /^Alpha/ })).toHaveAttribute('aria-checked', 'false')
    expect(screen.queryAllByRole('menuitem')).toHaveLength(0)
  })

  it('describes the menu with its header', async () => {
    render(<SingleSelectDropdown label="Pick" options={OPTIONS} selected={null} onChange={vi.fn()} menuHeader="Two changes" />)
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }))
    expect(screen.getByRole('menu')).toHaveAccessibleDescription('Two changes')
  })

  it('leaves callers without the new props unchanged', async () => {
    render(<SingleSelectDropdown label="Pick" options={[{ value: 'a', label: 'Alpha' }]} selected={null} onChange={vi.fn()} />)
    const trigger = screen.getByRole('button', { name: 'Pick' })
    // The label sits in one span that lets a long name wrap (#2883), with none of the opt-in wrappers around it.
    const text = within(trigger).getByText('Pick')
    expect(text.parentElement).toBe(trigger)
    expect(text).toHaveClass('min-w-0', 'break-words')
    await userEvent.click(trigger)
    expect(screen.getAllByRole('menuitem')).toHaveLength(1)
    expect(screen.getByRole('menuitem')).not.toHaveAttribute('aria-checked')
    expect(screen.getByRole('menu')).not.toHaveAttribute('aria-describedby')
  })
})

describe('SingleSelectDropdown selected-option semantics (#2108)', () => {
  const opts = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]
  it('marks only the selected option with a non-color check and aria-current (default role)', async () => {
    render(<SingleSelectDropdown label="Pick" options={opts} selected="b" onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: /Beta/ }))
    const beta = screen.getByRole('menuitem', { name: 'Beta' })
    const alpha = screen.getByRole('menuitem', { name: 'Alpha' })
    expect(beta).toHaveAttribute('aria-current', 'true')
    expect(within(beta).getByTestId('singleselect-selected-mark')).toBeInTheDocument()
    expect(alpha).not.toHaveAttribute('aria-current')
    expect(within(alpha).queryByTestId('singleselect-selected-mark')).toBeNull()
  })
  it('menuitemradio keeps aria-checked and also shows the check', async () => {
    render(<SingleSelectDropdown label="Pick" options={opts} selected="a" onChange={vi.fn()} optionRole="menuitemradio" />)
    await userEvent.click(screen.getByRole('button', { name: /Alpha/ }))
    const alpha = screen.getByRole('menuitemradio', { name: 'Alpha' })
    expect(alpha).toHaveAttribute('aria-checked', 'true')
    expect(alpha).not.toHaveAttribute('aria-current')
    expect(within(alpha).getByTestId('singleselect-selected-mark')).toBeInTheDocument()
    expect(screen.getByRole('menuitemradio', { name: 'Beta' })).toHaveAttribute('aria-checked', 'false')
  })
  it('shows no mark when nothing is selected', async () => {
    render(<SingleSelectDropdown label="Pick" options={opts} selected={null} onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }))
    expect(screen.queryByTestId('singleselect-selected-mark')).toBeNull()
  })
})

// #1171: the portal menu's anchor is measured once at open, so a resize (which can
// cross a breakpoint and shift the trigger) or an outside scroll closes it rather
// than leaving a `fixed` menu behind its trigger. A scroll inside the menu does not.
describe('SingleSelectDropdown portalMenu viewport dismissals (#1171)', () => {
  const open = async () => {
    const onOpenChange = vi.fn()
    render(<SingleSelectDropdown label="Pick" options={OPTIONS} selected={null} onChange={vi.fn()} portalMenu onOpenChange={onOpenChange} />)
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }))
    expect(screen.getByRole('menu')).toBeInTheDocument()
    return onOpenChange
  }

  it('closes on window resize', async () => {
    const onOpenChange = await open()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(onOpenChange).toHaveBeenLastCalledWith(false)
  })

  it('closes on a scroll outside the menu, not on one inside it', async () => {
    await open()
    fireEvent.scroll(screen.getByRole('menu').firstElementChild as Element)
    expect(screen.getByRole('menu')).toBeInTheDocument()
    fireEvent.scroll(document)
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
  })

  it('opens again anchored to a fresh measurement of the trigger', async () => {
    await open()
    const trigger = screen.getByRole('button', { name: 'Pick' })
    fireEvent(window, new Event('resize'))
    trigger.getBoundingClientRect = () => ({ top: 100, bottom: 120, left: 40, right: 200, width: 160, height: 20, x: 40, y: 100, toJSON: () => ({}) })
    await userEvent.click(trigger)
    const menu = screen.getByRole('menu')
    expect(menu.style.left).toBe('40px')
    expect(menu.style.top).toBe('124px')
  })
})

describe('SingleSelectDropdown option groups (#2336)', () => {
  const GROUPED = [
    { value: 'n', label: 'Lane name', group: 'Built-in' },
    { value: 'e', label: 'Contact email', group: 'Built-in' },
    { value: 'x', label: 'Notes', group: 'Custom fields' },
  ]
  const menuHtml = async (options: { value: string; label: string; group?: string }[]) => {
    const { unmount } = render(<SingleSelectDropdown label="Pick" options={options} selected={null} onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }))
    // useId differs per mount; compare structure, not generated ids.
    const html = screen.getByRole('menu').innerHTML.replace(/id="[^"]*"/g, '').replace(/aria-labelledby="[^"]*"/g, '')
    unmount()
    return html
  }

  it('renders a named group per heading when the options carry two groups', async () => {
    render(<SingleSelectDropdown label="Pick" options={GROUPED} selected={null} onChange={vi.fn()} />)
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }))
    const menu = screen.getByRole('menu')
    const builtIn = within(menu).getByRole('group', { name: 'Built-in' })
    expect(within(builtIn).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Lane name', 'Contact email'])
    const custom = within(menu).getByRole('group', { name: 'Custom fields' })
    expect(within(custom).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Notes'])
    expect(within(builtIn).getByText('Built-in')).toHaveClass('uppercase', 'text-xs', 'font-semibold', 'text-fg-tertiary')
    // One separator inside Built-in (between its two options), one above the Custom fields heading.
    expect(within(builtIn).getAllByRole('separator')).toHaveLength(1)
    const customSeps = within(custom).getAllByRole('separator')
    expect(customSeps).toHaveLength(1)
    expect(customSeps[0].nextElementSibling).toHaveTextContent('Custom fields')
  })

  it('arrow keys, Home and End skip the headings', async () => {
    const user = userEvent.setup()
    render(<SingleSelectDropdown label="Pick" options={GROUPED} selected={null} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Pick' }))
    const items = screen.getAllByRole('menuitem')
    items[0].focus()
    await user.keyboard('{ArrowDown}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(items[2]).toHaveFocus()
    await user.keyboard('{ArrowUp}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{End}')
    expect(items[2]).toHaveFocus()
    await user.keyboard('{Home}')
    expect(items[0]).toHaveFocus()
  })

  it('renders no blank heading or dangling aria-labelledby for an ungrouped option among two groups', async () => {
    const user = userEvent.setup()
    const opts = [{ value: 'u', label: 'Loose' }, ...GROUPED]
    render(<SingleSelectDropdown label="Pick" options={opts} selected={null} onChange={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Pick' }))
    const menu = screen.getByRole('menu')
    const groups = within(menu).getAllByRole('group')
    expect(groups).toHaveLength(3)
    expect(groups[0]).not.toHaveAttribute('aria-labelledby')
    expect(groups[0].querySelectorAll('[id]')).toHaveLength(0)
    expect(within(groups[0]).getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Loose'])
    expect(within(menu).getByRole('group', { name: 'Built-in' })).toBeInTheDocument()
    expect(within(menu).getByRole('group', { name: 'Custom fields' })).toBeInTheDocument()
    const items = screen.getAllByRole('menuitem')
    items[0].focus()
    await user.keyboard('{ArrowDown}')
    expect(items[1]).toHaveFocus()
    await user.keyboard('{End}')
    expect(items[3]).toHaveFocus()
  })

  it('renders exactly as before with no group or a single group', async () => {
    const plain = GROUPED.map(({ value, label }) => ({ value, label }))
    const before = await menuHtml(plain)
    expect(before).not.toContain('role="group"')
    expect(await menuHtml(GROUPED.map((o) => ({ ...o, group: 'Built-in' })))).toBe(before)
    expect(await menuHtml([{ ...plain[0], group: 'Only' }, plain[1], plain[2]])).toBe(before)
  })
})

describe('SingleSelectDropdown unselectedLabel (#2388)', () => {
  it('reads the unselected label instead of the label while nothing is selected', () => {
    render(<SingleSelectDropdown label="Overlay" unselectedLabel="None" options={OPTIONS} selected={null} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'None' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Overlay' })).not.toBeInTheDocument()
  })

  it('still reads the selected option once one is chosen', () => {
    render(<SingleSelectDropdown label="Overlay" unselectedLabel="None" options={OPTIONS} selected="a" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Alpha' })).toBeInTheDocument()
  })
})

describe('SingleSelectDropdown portaled menu closed by a resize (#3593)', () => {
  const open = async () => {
    render(<><input aria-label="other" /><SingleSelectDropdown label="Pick" portalMenu options={OPTIONS} selected={null} onChange={vi.fn()} /></>)
    await userEvent.click(screen.getByRole('button', { name: 'Pick' }))
  }

  it('moves focus from inside the menu to the trigger', async () => {
    await open()
    screen.getByRole('menuitem', { name: 'Beta' }).focus()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Pick' })).toHaveFocus()
  })

  it('leaves focus that was elsewhere alone', async () => {
    await open()
    screen.getByRole('textbox', { name: 'other' }).focus()
    fireEvent(window, new Event('resize'))
    expect(screen.queryByRole('menu')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: 'other' })).toHaveFocus()
  })
})
