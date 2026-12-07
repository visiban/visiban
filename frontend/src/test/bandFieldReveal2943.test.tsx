import { describe, it, expect, afterEach, vi } from 'vitest'
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react'
import CustomFieldValueDisplay from '../components/Card/CustomFieldValueDisplay'
import type { FieldDefinitionShape } from '../types'

// #2943 — a clipped Band value, or a hidden field name, is revealed by hover, focus and tap, not by
// `title` alone; an unclipped value adds no tab stop. jsdom has no layout, so a measured clip is faked
// with scrollWidth/clientWidth.

const def = (over: Partial<FieldDefinitionShape> = {}) => ({ id: 1, name: 'Owner', field_type: 'text', ...over }) as FieldDefinitionShape

function band(value: string, props: { definition?: FieldDefinitionShape; hideName?: boolean; full?: boolean; singleLine?: boolean } = {}) {
  return render(<CustomFieldValueDisplay definition={props.definition ?? def()} value={value} variant="band" singleLine={props.singleLine ?? true} hideName={props.hideName} full={props.full} />)
}

afterEach(() => cleanup())

describe('Band field reveal (#2943)', () => {
  it('a value that is not clipped adds no tab stop and keeps its title', () => {
    band('Jo')
    const pair = screen.getByTestId('band-field')
    expect(pair).not.toHaveAttribute('tabindex')
    expect(pair).toHaveAttribute('title', 'Owner: Jo')
  })

  it('a value cut at 20 characters is a tab stop; focus shows the full text, blur hides it, and the title is dropped', () => {
    const long = 'x'.repeat(40)
    band(long)
    const pair = screen.getByTestId('band-field')
    expect(pair).toHaveAttribute('tabindex', '0')
    expect(pair).not.toHaveAttribute('title')
    act(() => pair.focus())
    const tip = screen.getByRole('tooltip')
    expect(tip).toHaveTextContent(`Owner: ${long}`)
    expect(pair).toHaveAttribute('aria-describedby', tip.id)
    act(() => pair.blur())
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('hover shows it too and Escape dismisses it', () => {
    band('y'.repeat(30))
    const pair = screen.getByTestId('band-field')
    fireEvent.mouseEnter(pair)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).toBeNull()
    fireEvent.mouseLeave(pair)
  })

  it('a multi-select with more than three entries reveals the "+N"; three or fewer do not', () => {
    const ms = def({ field_type: 'multi_select', name: 'Tags', choices: ['a', 'b', 'c', 'd', 'e'] } as Partial<FieldDefinitionShape>)
    const { unmount } = band('["a","b","c","d","e"]', { definition: ms })
    expect(screen.getByTestId('band-field')).toHaveAttribute('tabindex', '0')
    unmount()
    band('["a","b","c"]', { definition: ms })
    expect(screen.getByTestId('band-field')).not.toHaveAttribute('tabindex')
  })

  it('a value clipped by layout (a descendant wider than its box) becomes a tab stop', () => {
    Object.defineProperty(HTMLElement.prototype, 'scrollWidth', { configurable: true, get: () => 200 })
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 100 })
    try {
      band('short')
      expect(screen.getByTestId('band-field')).toHaveAttribute('tabindex', '0')
    } finally {
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).scrollWidth
      delete (HTMLElement.prototype as unknown as Record<string, unknown>).clientWidth
    }
  })

  it('with the field name hidden, even an unclipped pair is a tab stop whose reveal names the field', () => {
    band('Jo', { hideName: true })
    const pair = screen.getByTestId('band-field')
    expect(pair).toHaveAttribute('tabindex', '0')
    act(() => pair.focus())
    expect(screen.getByRole('tooltip')).toHaveTextContent('Owner: Jo')
  })

  it('the hidden-name pair carries no aria-label (its sr-only span names it; ARIA 1.2 forbids a label on a generic span)', () => {
    band('Jo', { hideName: true })
    const pair = screen.getByTestId('band-field')
    expect(pair).not.toHaveAttribute('aria-label')
    expect(pair).not.toHaveAttribute('role')
    expect(pair).toHaveTextContent('Owner:')
  })

  it('a tap (click) shows the reveal', () => {
    band('x'.repeat(40))
    fireEvent.click(screen.getByTestId('band-field'))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
  })

  it('a scroll hides it', () => {
    band('x'.repeat(40))
    fireEvent.click(screen.getByTestId('band-field'))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.scroll(window)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('is hoverable: moving from the pair onto the tooltip within 150 ms keeps it open (WCAG 1.4.13)', () => {
    vi.useFakeTimers()
    try {
      band('x'.repeat(40))
      const pair = screen.getByTestId('band-field')
      fireEvent.mouseEnter(pair)
      fireEvent.mouseLeave(pair)
      act(() => { vi.advanceTimersByTime(100) })
      fireEvent.mouseEnter(screen.getByRole('tooltip'))
      act(() => { vi.advanceTimersByTime(500) })
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a checkbox keeps its name visible, so it needs no reveal when unclipped', () => {
    band('true', { definition: def({ field_type: 'checkbox', name: 'Signed' }), hideName: true })
    expect(screen.getByTestId('band-field')).not.toHaveAttribute('tabindex')
  })

  it('the wrapping (full) and non-single-line forms keep the plain title and add no reveal', () => {
    band('x'.repeat(40), { full: true })
    expect(screen.queryByTestId('band-field')).toBeNull()
    cleanup()
    band('x'.repeat(40), { singleLine: false })
    expect(screen.queryByTestId('band-field')).toBeNull()
  })
})
