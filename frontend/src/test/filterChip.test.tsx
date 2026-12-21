import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import axe from 'axe-core'
import FilterChip from '../components/Board/FilterChip'
import { EscapeLowerHandlers } from './escapeSelectionProbe'
import type { User } from '../types'

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: false, must_change_username: false,
}

describe('FilterChip', () => {
  it('a remove-only chip dismisses on a plain click, the screen-reader double-tap (#2839)', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    const { container } = render(<FilterChip label="Bug" onDismiss={onDismiss} />)
    await user.click(container.querySelector<HTMLElement>('[role="button"]')!)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('an editable chip opens its editor on click and does not dismiss (#2839)', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    const onEdit = vi.fn()
    const { container } = render(<FilterChip label="Bug" onDismiss={onDismiss} onEdit={onEdit} />)
    await user.click(container.querySelector<HTMLElement>('[role="button"]')!)
    expect(onEdit).toHaveBeenCalledTimes(1)
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('lets Escape from the × button reach the Escape stack', async () => {
    const user = userEvent.setup()
    const onLower = vi.fn()
    const onDismiss = vi.fn()
    const { container } = render(<><EscapeLowerHandlers onLower={onLower} /><FilterChip label="Bug" onDismiss={onDismiss} /></>)
    container.querySelector<HTMLElement>('[role="button"]')!.focus()
    await user.keyboard('{Escape}')
    expect(onLower).toHaveBeenCalled()
    expect(onDismiss).not.toHaveBeenCalled()
  })

  it('gives the × button a phone-only 44px target (#2341)', () => {
    const { container } = render(<FilterChip label="Bug" onDismiss={vi.fn()} />)
    const btn = container.querySelector('[data-chip-remove]')!
    expect(btn.className).toContain('max-sm:min-w-11')
    expect(btn.className).toContain('max-sm:min-h-11')
  })

  it('gives the chip body a phone-only 44px target and one active fill shared with the panel (#2696)', () => {
    render(<FilterChip label="Bug" onDismiss={vi.fn()} onEdit={vi.fn()} field="Label" />)
    const chip = screen.getByRole('button', { name: /Enter to edit/ })
    expect(chip.className).toContain('max-sm:min-h-11')
    expect(chip.className).toContain('bg-primary-emphasis/10')
    expect(chip.className).toContain('text-info-on-tint')
    // #2741 — the chip opens its editor popover.
    expect(chip).toHaveAttribute('aria-haspopup', 'dialog')
    expect(chip).toHaveAttribute('aria-expanded', 'false')
  })

  it('renders label text', () => {
    render(<FilterChip label="Bug" onDismiss={vi.fn()} />)
    expect(screen.getByText('Bug')).toBeInTheDocument()
  })

  it('calls onDismiss on × button click', async () => {
    const onDismiss = vi.fn()
    const { container } = render(<FilterChip label="Bug" onDismiss={onDismiss} />)
    // The × is an aria-hidden span inside the chip, not a second control (#2839).
    const dismissBtn = container.querySelector('[data-chip-remove]') as HTMLElement
    await userEvent.setup().click(dismissBtn)
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  // #2839 — axe `nested-interactive`: a role="button" chip may not hold a focusable control.
  it('holds no focusable descendant and no nested button, with or without an editor', () => {
    for (const onEdit of [undefined, vi.fn()]) {
      const { container, unmount } = render(<FilterChip label="Bug" onDismiss={vi.fn()} onEdit={onEdit} field="Label" />)
      const chip = container.querySelector('[role="button"]') as HTMLElement
      expect(chip.querySelectorAll('button, a, input, [tabindex], [role="button"]').length).toBe(0)
      expect(chip.querySelector('[data-chip-remove]')).toHaveAttribute('aria-hidden', 'true')
      unmount()
    }
  })

  it.each([[false], [true]])('passes the axe nested-interactive rule (editor: %s)', async (edit) => {
    const { container } = render(<FilterChip label="Bug" onDismiss={vi.fn()} onEdit={edit ? vi.fn() : undefined} field="Label" />)
    const r = await axe.run(container, { runOnly: ['nested-interactive'] })
    expect(r.violations.map((v) => v.id)).toEqual([])
  })

  it('× click dismisses without opening the editor', async () => {
    const onDismiss = vi.fn()
    const onEdit = vi.fn()
    const { container } = render(<FilterChip label="Bug" onDismiss={onDismiss} onEdit={onEdit} field="Label" />)
    await userEvent.setup().click(container.querySelector('[data-chip-remove]') as HTMLElement)
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(onEdit).not.toHaveBeenCalled()
  })

  it('calls onDismiss on Delete key', async () => {
    const onDismiss = vi.fn()
    const { container } = render(<FilterChip label="Bug" onDismiss={onDismiss} />)
    const chip = container.querySelector('[role="button"]') as HTMLElement
    chip.focus()
    await userEvent.setup().keyboard('{Delete}')
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('calls onDismiss on Backspace key', async () => {
    const onDismiss = vi.fn()
    const { container } = render(<FilterChip label="Bug" onDismiss={onDismiss} />)
    const chip = container.querySelector('[role="button"]') as HTMLElement
    chip.focus()
    await userEvent.setup().keyboard('{Backspace}')
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('calls onDismiss on Enter key', async () => {
    const onDismiss = vi.fn()
    const { container } = render(<FilterChip label="Bug" onDismiss={onDismiss} />)
    const chip = container.querySelector('[role="button"]') as HTMLElement
    chip.focus()
    await userEvent.setup().keyboard('{Enter}')
    expect(onDismiss).toHaveBeenCalledTimes(1)
  })

  it('renders color dot when colorDot provided', () => {
    const { container } = render(<FilterChip label="Bug" colorDot="#EF4444" onDismiss={vi.fn()} />)
    const dot = container.querySelector('.rounded-full.w-2.h-2') as HTMLElement
    expect(dot).toBeInTheDocument()
    expect(dot.style.backgroundColor).toBe('rgb(239, 68, 68)')
  })

  it('renders avatar when avatarUser provided', () => {
    const { container } = render(<FilterChip label="Jane Doe" avatarUser={fakeUser} onDismiss={vi.fn()} />)
    // Avatar renders initials or img — check it rendered inside the chip
    expect(container.querySelector('.rounded-full')).toBeInTheDocument()
  })

  it('renders avatar initials at the text-xs typography floor, not a sub-12px override (#1311)', () => {
    render(<FilterChip label="Jane Doe" avatarUser={fakeUser} onDismiss={vi.fn()} />)
    const avatar = screen.getByText('JD')
    expect(avatar.className).toMatch(/\btext-xs\b/)
    expect(avatar.className).not.toMatch(/text-\[(8|9|10|11)px\]/)
  })

  it('an assignee chip names its avatar initials so the name contains the visible text (#2467)', () => {
    const user = { username: 'jdoe', display_name: 'Jane Doe', avatar_url: '' } as never
    const { container } = render(<FilterChip label="Jane Doe" avatarUser={user} onDismiss={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: 'Remove JD Jane Doe filter' }).length).toBeGreaterThan(0)
    // axe joins adjacent elements' text with no separator: without a real space the visible
    // text is the one word "JDJane", which no name can contain (WCAG 2.5.3).
    const chip = container.querySelector('[role="button"]') as HTMLElement
    expect(chip.textContent).toBe('JD Jane Doe×')
  })

  it('a tagged chip keeps a real space between its tag and label, and names both in order (#2467)', () => {
    const { container } = render(<FilterChip tag="Lane filters" label="Tier is Gold" onDismiss={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: 'Lane filters: Tier is Gold, remove' }).length).toBeGreaterThan(0)
    const chip = container.querySelector('[role="button"]') as HTMLElement
    expect(chip.textContent).toBe('Lane filters Tier is Gold×')
  })
})
