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

describe('a marked band value (#2217)', () => {
  it('is always a focus/tap reveal, even when not clipped and not single-line', () => {
    const marked = def({ field_type: 'number', threshold_direction: 'above', threshold_warn: 10, threshold_alert: null } as Partial<FieldDefinitionShape>)
    band('50', { definition: marked, singleLine: false, full: false })
    expect(screen.getByTestId('band-field')).toHaveAttribute('tabindex', '0')
    cleanup()
    band('5', { definition: marked, singleLine: false, full: false })
    expect(screen.queryByTestId('band-field')).not.toBeInTheDocument()
  })
})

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

  it('a scroll closes a reveal the pointer opened without focus (hover, an iOS tap)', () => {
    band('x'.repeat(40))
    fireEvent.click(screen.getByTestId('band-field'))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.scroll(window)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  it('a scroll keeps a focused pair\'s reveal open: focusing a pair below the fold scrolls it into view', () => {
    band('x'.repeat(40))
    const pair = screen.getByTestId('band-field')
    act(() => pair.focus())
    const tip = screen.getByRole('tooltip')
    fireEvent.scroll(window)
    expect(screen.getByRole('tooltip')).toBe(tip)
    expect(pair).toHaveAttribute('aria-describedby', tip.id)
    fireEvent(window, new Event('resize'))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
  })

  it('a scroll moves a focused pair\'s reveal with it, and closes it once the pair leaves the viewport', () => {
    band('x'.repeat(40))
    const pair = screen.getByTestId('band-field')
    const rect = (top: number) => ({ top, bottom: top + 20, left: 40, right: 140, width: 100, height: 20, x: 40, y: top, toJSON: () => ({}) }) as DOMRect
    const spy = vi.spyOn(pair, 'getBoundingClientRect').mockReturnValue(rect(600))
    try {
      act(() => pair.focus())
      spy.mockReturnValue(rect(200))
      fireEvent.scroll(window)
      expect(screen.getByRole('tooltip').style.top).toBe('226px')
      spy.mockReturnValue(rect(-50))
      fireEvent.scroll(window)
      expect(screen.queryByRole('tooltip')).toBeNull()
      expect(document.activeElement).toBe(pair)
    } finally {
      spy.mockRestore()
    }
  })

  it('a focused reveal closes when its pair scrolls out of the board scroller but stays in the window (#2959)', () => {
    const scroller = document.createElement('div')
    scroller.setAttribute('data-board-scroll', '')
    document.body.appendChild(scroller)
    const r = (left: number, right: number, top = 100, bottom = 120) => ({ top, bottom, left, right, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect
    const scrollSpy = vi.spyOn(scroller, 'getBoundingClientRect').mockReturnValue(r(200, 800, 50, 500))
    render(<CustomFieldValueDisplay definition={def()} value={'x'.repeat(40)} variant="band" singleLine />, { container: scroller })
    const pair = screen.getByTestId('band-field')
    const spy = vi.spyOn(pair, 'getBoundingClientRect').mockReturnValue(r(300, 400))
    try {
      act(() => pair.focus())
      spy.mockReturnValue(r(250, 350))
      fireEvent.scroll(window)
      expect(screen.getByRole('tooltip')).toBeInTheDocument()
      spy.mockReturnValue(r(100, 190)) // left of the scroller, still inside the window
      fireEvent.scroll(window)
      expect(screen.queryByRole('tooltip')).toBeNull()
      act(() => { pair.blur(); pair.focus() })
      spy.mockReturnValue(r(300, 400, 50, 70)) // under the sticky header row (header 56px: bottom 70 > 106 is false)
      scroller.style.setProperty('--board-header-h', '56px')
      fireEvent.scroll(window)
      expect(screen.queryByRole('tooltip')).toBeNull()
    } finally {
      spy.mockRestore(); scrollSpy.mockRestore(); scroller.remove()
    }
  })

  it('a pointerdown outside the pair and tooltip closes a tap reveal; one on the tooltip does not (#2954)', () => {
    band('x'.repeat(40), { hideName: true, full: true })
    fireEvent.click(screen.getByTestId('band-field'))
    const tip = screen.getByRole('tooltip')
    fireEvent.pointerDown(tip)
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.pointerDown(screen.getByTestId('band-field'))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.pointerDown(document.body)
    expect(screen.queryByRole('tooltip')).toBeNull()
  })

  /** Open a hidden-name pair's tooltip at `left` in a viewport `vw` wide, with the tooltip rendering `tipW` wide. */
  function tooltipLeft(vw: number, left: number, tipW: number, text: string): string {
    const prevW = window.innerWidth
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: vw })
    const ow = vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(tipW)
    band(text, { hideName: true, full: true })
    const pair = screen.getByTestId('band-field')
    vi.spyOn(pair, 'getBoundingClientRect').mockReturnValue({ top: 100, bottom: 120, left, right: left + 60, width: 60, height: 20, x: left, y: 100, toJSON: () => ({}) } as DOMRect)
    fireEvent.click(pair)
    const got = screen.getByRole('tooltip').style.left
    ow.mockRestore()
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: prevW })
    return got
  }

  it('a wide tooltip is clamped inside a 375px viewport using its measured width (#2954)', () => {
    expect(tooltipLeft(375, 300, 320, 'x'.repeat(40))).toBe('47px')
  })

  it('a short tooltip near the right edge stays at its pair, not pushed away by the 320px cap (#2954)', () => {
    expect(tooltipLeft(1280, 1100, 90, 'Bob')).toBe('1100px')
  })

  it('a short tooltip that would overflow is pulled back by only its own width (#2954)', () => {
    expect(tooltipLeft(1280, 1250, 90, 'Bob')).toBe('1182px')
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

  it('on the reveal path nothing inside the pair carries a native title, so one tooltip shows (#2939)', () => {
    const ms = def({ field_type: 'multi_select', name: 'Tags', choices: ['alpha', 'beta', 'gamma', 'delta', 'epsilon'], choice_colors: { alpha: 'blue' } } as Partial<FieldDefinitionShape>)
    band('["alpha","beta","gamma","delta","epsilon"]', { definition: ms })
    let pair = screen.getByTestId('band-field')
    expect(pair).toHaveTextContent('+2')
    expect(pair.querySelectorAll('[title]')).toHaveLength(0)
    expect(pair).not.toHaveAttribute('title')
    cleanup()
    band('https://' + 'very-long-subdomain-name.'.repeat(2) + 'example.com/path', { definition: def({ field_type: 'url', name: 'Spec' }) })
    pair = screen.getByTestId('band-field')
    expect(pair.querySelector('a')?.textContent).toMatch(/…$/)
    expect(pair.querySelectorAll('[title]')).toHaveLength(0)
    expect(pair).not.toHaveAttribute('title')
  })

  it('off the reveal path the multi-select chips and "+N" keep their titles', () => {
    const ms = def({ field_type: 'multi_select', name: 'Tags', choices: ['alpha', 'beta', 'gamma', 'delta', 'epsilon'] } as Partial<FieldDefinitionShape>)
    const { container } = band('["alpha","beta","gamma","delta","epsilon"]', { definition: ms, singleLine: false })
    expect(container.querySelector('[title="alpha"]')).not.toBeNull()
    expect(container.querySelector('[title="alpha, beta, gamma, delta, epsilon"]')).not.toBeNull()
    cleanup()
    const detail = render(<CustomFieldValueDisplay definition={ms} value='["alpha","beta"]' variant="detail" />)
    expect(detail.container.querySelector('[title="beta"]')).not.toBeNull()
  })

  it('the wrapping (full) phone band with names shown keeps the plain title and adds no reveal, clipped or not (#2954)', () => {
    band('x'.repeat(40), { full: true })
    expect(screen.queryByTestId('band-field')).toBeNull()
    cleanup()
    band('short', { full: true })
    expect(screen.queryByTestId('band-field')).toBeNull()
    cleanup()
    band('x'.repeat(40), { singleLine: false })
    expect(screen.queryByTestId('band-field')).toBeNull()
  })

  it('the phone band with the field name hidden is a tap reveal that names the field, wrapped value in full (#2954)', () => {
    band('x'.repeat(40), { full: true, hideName: true })
    const pair = screen.getByTestId('band-field')
    expect(pair).toHaveAttribute('tabindex', '0')
    expect(pair).not.toHaveAttribute('title')
    fireEvent.click(pair)
    expect(screen.getByRole('tooltip')).toHaveTextContent('Owner: ' + 'x'.repeat(40))
    expect(pair).toHaveTextContent('x'.repeat(40))
  })

  it('the phone band with a hidden name and a many-entry multi-select does not claim a clip (#2954)', () => {
    render(<CustomFieldValueDisplay definition={def({ field_type: 'multi_select', choices: ['a', 'b', 'c', 'd'] } as Partial<FieldDefinitionShape>)} value={'a,b,c,d'} variant="band" singleLine hideName full />)
    fireEvent.click(screen.getByTestId('band-field'))
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
  })

  it('a phone-band checkbox keeps its name visible, so it needs no reveal (#2954)', () => {
    band('true', { definition: def({ field_type: 'checkbox' }), full: true, hideName: true })
    expect(screen.queryByTestId('band-field')).toBeNull()
  })

  it('the non-single-line form keeps the plain title and adds no reveal', () => {
    cleanup()
    band('x'.repeat(40), { singleLine: false })
    expect(screen.queryByTestId('band-field')).toBeNull()
  })

  // #2987: jsdom has no layout, so the pair's rect and the tooltip's height are faked.
  function mockGeometry(pair: { top: number; bottom: number }, tipHeight: number) {
    const rect = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const isPair = this.getAttribute('data-testid') === 'band-field'
      return { top: isPair ? pair.top : 0, bottom: isPair ? pair.bottom : 0, left: 20, right: 120, width: 100, height: 20, x: 20, y: 0, toJSON: () => ({}) } as DOMRect
    })
    const h = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', { configurable: true, get: () => tipHeight })
    return () => {
      rect.mockRestore()
      if (h) Object.defineProperty(HTMLElement.prototype, 'offsetHeight', h)
      else delete (HTMLElement.prototype as unknown as Record<string, unknown>).offsetHeight
    }
  }

  it('places the tooltip below the pair when it fits (#2987)', () => {
    const restore = mockGeometry({ top: 100, bottom: 120 }, 30)
    try {
      band('x'.repeat(40))
      act(() => screen.getByTestId('band-field').focus())
      expect(screen.getByRole('tooltip').style.top).toBe('126px')
    } finally { restore() }
  })

  it('flips the tooltip above the pair when it would overflow the viewport bottom (#2987)', () => {
    const restore = mockGeometry({ top: window.innerHeight - 30, bottom: window.innerHeight - 10 }, 40)
    try {
      band('x'.repeat(40))
      act(() => screen.getByTestId('band-field').focus())
      expect(screen.getByRole('tooltip').style.top).toBe(`${window.innerHeight - 30 - 6 - 40}px`)
    } finally { restore() }
  })

  it('clamps a flipped tooltip that would leave the top of the viewport (#2987)', () => {
    const restore = mockGeometry({ top: 10, bottom: window.innerHeight - 5 }, 60)
    try {
      band('x'.repeat(40))
      act(() => screen.getByTestId('band-field').focus())
      expect(screen.getByRole('tooltip').style.top).toBe('8px')
    } finally { restore() }
  })
})

describe('Threshold marks on lane values (#2217)', () => {
  const spend = (over: Partial<FieldDefinitionShape> = {}) => def({
    name: 'Spend', field_type: 'number', number_prefix: '$', threshold_direction: 'above', threshold_warn: 5000, threshold_alert: 6000, ...over,
  })

  it('a marked value carries the chevron, weight and words, and its tooltip states the phrase', () => {
    const { container } = band('6500', { definition: spend() })
    const pair = screen.getByTestId('band-field')
    expect(container.querySelector('svg[data-threshold-mark="alert"]')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText('$6,500')).toHaveClass('font-semibold', 'text-fg')
    expect(screen.getByText(', Alert: at or above $6,000')).toHaveClass('sr-only')
    // The words are nowhere else on screen, so the pair is a tab stop although nothing is clipped.
    expect(pair).toHaveAttribute('tabindex', '0')
    act(() => pair.focus())
    expect(screen.getByRole('tooltip')).toHaveTextContent('Spend: $6,500 (Alert: at or above $6,000)')
  })

  it('no hue: neither the pair nor the mark uses a danger or warning token', () => {
    const { container } = band('6500', { definition: spend() })
    expect(container.innerHTML).not.toMatch(/(text|bg|border)-(danger|warning)/)
  })

  it('an uncrossed, off, unparseable or wrong-type value is unmarked and adds no tab stop', () => {
    for (const [value, d] of [
      ['4999', spend()], ['6500', spend({ threshold_direction: '', threshold_warn: null, threshold_alert: null })],
      ['lots', spend()], ['6500', spend({ field_type: 'text' })],
    ] as const) {
      const { container, unmount } = band(value, { definition: d })
      expect(container.querySelector('svg[data-threshold-mark]')).toBeNull()
      expect(screen.getByTestId('band-field')).not.toHaveAttribute('tabindex')
      unmount()
    }
  })

  it('the phone band (full) reveals the words on tap when marked, and stays plain when not', () => {
    const { unmount } = band('5000', { definition: spend(), full: true, singleLine: false })
    fireEvent.click(screen.getByTestId('band-field'))
    expect(screen.getByRole('tooltip')).toHaveTextContent('Warning: at or above $5,000')
    unmount()
    band('10', { definition: spend(), full: true, singleLine: false })
    expect(screen.queryByTestId('band-field')).toBeNull()
  })

  it('the Details grid value carries the mark, the words and the title', () => {
    const { container } = render(<CustomFieldValueDisplay definition={spend({ threshold_direction: 'below', threshold_warn: 100, threshold_alert: null })} value="100" variant="grid-value" />)
    expect(container.querySelector('svg[data-threshold-mark="warn"] g')).toHaveAttribute('transform')
    expect(screen.getByText('$100')).toHaveClass('font-semibold')
    expect(screen.getByTitle('$100 (Warning: at or below $100)')).toBeInTheDocument()
    expect(screen.getByText(', Warning: at or below $100')).toHaveClass('sr-only')
  })

  it('the legacy row chip and the read-only detail variant draw no mark of their own', () => {
    for (const variant of ['row-chip', 'detail', 'chip'] as const) {
      const { container, unmount } = render(<CustomFieldValueDisplay definition={spend()} value="6500" variant={variant} />)
      expect(container.querySelector('svg[data-threshold-mark]')).toBeNull()
      unmount()
    }
  })
})
