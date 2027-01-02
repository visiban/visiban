import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest'
import { CardSectionsContext, ALL_SECTIONS_ON } from '../components/Board/cardSections'
import { WeightLimitActiveContext } from '../components/Board/cardSections'
import { act, fireEvent, render, screen } from '@testing-library/react'
import CardItem from '../components/Card/CardItem'
import { NeedsReassignmentContext } from '../components/Board/needsReassignment'
import { Profiler } from 'react'
import { resetSharedResizeObserverForTests } from '../hooks/useSharedResizeObserver'
import { visibleTextPx } from '../hooks/useRowDropPlan'
import * as textWidth from '../utils/textWidth'
import { publishActivePreset } from '../boardPresets/activePresetStore'
import type { Card } from '../types'

vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: () => {}, isDragging: false }),
}))

vi.mock('../components/Common/Avatar', () => ({
  default: ({ user }: { user: { display_name: string } }) => (
    <span data-testid="avatar">{user.display_name}</span>
  ),
}))

const TODAY = new Date()
const TWO_DAYS_FROM_NOW = new Date(TODAY.getTime() + 2 * 86_400_000).toISOString().slice(0, 10)
const FAR_DUE = new Date(TODAY.getTime() + 14 * 86_400_000).toISOString().slice(0, 10)
const FIVE_DAYS_AGO = new Date(TODAY.getTime() - 5 * 86_400_000).toISOString().slice(0, 10)
const TWELVE_HOURS_AGO = new Date(TODAY.getTime() - 12 * 60 * 60 * 1000).toISOString()

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 1, uid: 'carduid00001', column: 10, swimlane: 20, title: 'Density test',
    description: 'A description', priority: 'medium',
    assignee: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    labels: [
      { id: 100, uid: 'lbluid001', name: 'backend', color: '#10B981' },
      { id: 101, uid: 'lbluid002', name: 'security', color: '#8B5CF6' },
      { id: 102, uid: 'lbluid003', name: 'q2-goal', color: '#F59E0B' },
    ],
    due_date: null, weight: 5, position: 0,
    created_by: { id: 1, username: 'alice', display_name: 'Alice', avatar_url: '' },
    // Relative to now: a never-moved card ages from created_at (#1841), so an old
    // hardcoded date would tint the card and change badge tones and tooltips.
    created_at: new Date(Date.now() - 2 * 86_400_000).toISOString(), updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: null, attachment_count: 3, checklist_total: 5, checklist_done: 2,
    is_stale: false, archived_at: null, version: 1,
    custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '',
    ...overrides,
  }
}

// The card face does not depend on the preset: `classic` resolves to the redesigned board
// and there is no Classic-only face (#2279). These tests still publish the Default preset
// exactly as BoardView would, so the store path the app uses stays exercised.
function publishPreset(activePresetId: 'classic' | 'default' | null, boardId = 7) {
  act(() => publishActivePreset({ boardId, activePresetId, modified: false }))
}

describe('CardItem — card_density (#961)', () => {
  beforeEach(() => publishPreset('default'))
  afterEach(() => act(() => publishActivePreset(null)))

  // ---- comfortable: minimal layout ----

  describe('density="comfortable"', () => {
    it('shows up to three chips at comfortable and +N beyond (#2892)', () => {
      const labels = [1, 2, 3, 4, 5].map((id) => ({ id, uid: `u${id}`, name: `lab${id}`, color: '#3B82F6' }))
      render(<CardItem card={makeCard({ labels })} density="comfortable" />)
      expect(screen.getByText('lab1')).toBeInTheDocument()
      expect(screen.getByText('lab3')).toBeInTheDocument()
      expect(screen.queryByText('lab4')).not.toBeInTheDocument()
      expect(screen.getByText('+2')).toBeInTheDocument()
    })

    it('shows up to two chips at standard (#2892)', () => {
      const labels = [1, 2, 3].map((id) => ({ id, uid: `u${id}`, name: `lab${id}`, color: '#3B82F6' }))
      render(<CardItem card={makeCard({ labels })} density="standard" />)
      expect(screen.getByText('lab2')).toBeInTheDocument()
      expect(screen.queryByText('lab3')).not.toBeInTheDocument()
      expect(screen.getByText('+1')).toBeInTheDocument()
    })

    it('hides the description indicator (icon)', () => {
      const { container } = render(<CardItem card={makeCard()} density="comfortable" />)
      // The icon carries an aria-label="Has description"; absence proves it was suppressed.
      expect(container.querySelector('[aria-label="Has description"]')).not.toBeInTheDocument()
    })

    it('shows the links and files count at comfortable (#2892)', () => {
      render(<CardItem card={makeCard()} density="comfortable" />)
      expect(screen.getByText(/^📎/)).toBeInTheDocument()
    })

    it('hides weight pill', () => {
      render(<CardItem card={makeCard({ weight: 5 })} density="comfortable" />)
      expect(screen.queryByTitle('Weight: 5')).not.toBeInTheDocument()
    })

    it('hides last-moved text label and recently-moved dot — urgency badge takes over', () => {
      const { container } = render(
        <CardItem card={makeCard({ last_moved_at: TWELVE_HOURS_AGO })} density="comfortable" />,
      )
      expect(container.querySelector('[title="Recently moved"]')).not.toBeInTheDocument()
    })

    it('shows a High priority chip, and no priority chip at Medium (#2892)', () => {
      const { rerender } = render(<CardItem card={makeCard({ priority: 'high' })} density="comfortable" />)
      expect(screen.getByTitle('Priority: high')).toBeInTheDocument()
      rerender(<CardItem card={makeCard({ priority: 'medium' })} density="comfortable" />)
      expect(screen.queryByTestId('card-priority-chip')).not.toBeInTheDocument()
    })

    it('renders an overdue status line: flag, "Overdue <month day>", danger text (#2272)', () => {
      const { container } = render(<CardItem card={makeCard({ due_date: FIVE_DAYS_AGO })} density="comfortable" />)
      const line = container.querySelector('[data-testid="card-status-line"]') as HTMLElement
      expect(line.textContent).toMatch(/^Overdue [A-Z][a-z]{2} \d{1,2}$/)
      expect(line.className).toContain('text-danger')
      expect(line.textContent).not.toMatch(/⚑/)
      const glyph = line.querySelector('svg[data-testid="urgency-glyph-overdue"]')
      expect(glyph).not.toBeNull()
      expect(glyph?.getAttribute('aria-hidden')).toBe('true')
      // The status line sits on its own row under the metadata at Comfortable.
      expect(container.querySelector('[data-testid="card-status-row"]')).toContainElement(line)
    })

    it('renders a due-soon status line: flag, relative date, secondary text, no color (#2272)', () => {
      const { container } = render(<CardItem card={makeCard({ due_date: TWO_DAYS_FROM_NOW })} density="comfortable" />)
      const line = container.querySelector('[data-testid="card-status-line"]') as HTMLElement
      expect(line.textContent).toMatch(/^Due /)
      expect(line.textContent).not.toBe('Due soon')
      expect(line.className).toContain('text-fg-secondary')
      expect(line.querySelector('svg[data-testid="urgency-glyph-due-soon-flag"]')?.getAttribute('aria-hidden')).toBe('true')
    })

    it('renders the urgency badge "Stale" with the full warning on-tint tone (not text-fg-secondary)', () => {
      render(<CardItem card={makeCard({ is_stale: true })} density="comfortable" />)
      const badge = screen.getByTestId('card-status-line')
      expect(badge).toHaveTextContent(/^Stale/)
      // Stale tone bumped from warning-soft → warning per VoC panel feedback —
      // text-fg-secondary read as too quiet next to a calm card. Since #1841 the
      // badge sits on the aging tint, so it uses the on-tint token (#1550).
      expect(badge.className).toContain('text-warning-on-tint')
      expect(badge.className).not.toContain('text-fg-secondary')
    })

    it('draws an on-track due date in the footer at comfortable (#2892)', () => {
      const FAR_FUTURE = new Date(TODAY.getTime() + 14 * 86_400_000).toISOString().slice(0, 10)
      render(<CardItem card={makeCard({ due_date: FAR_FUTURE })} density="comfortable" />)
      expect(screen.getByTitle(`Due ${FAR_FUTURE}`)).toBeInTheDocument()
    })

    it('keeps the assignee avatar and checklist on the face', () => {
      render(<CardItem card={makeCard()} density="comfortable" />)
      expect(screen.getByTestId('avatar')).toBeInTheDocument()
      expect(screen.getByText('2/5')).toBeInTheDocument()
    })
  })

  // ---- compact: middle ground ----

  describe('density="standard" (the middle tier — formerly named "compact")', () => {
    it('renders up to two labels + overflow pill', () => {
      render(<CardItem card={makeCard()} density="standard" />)
      expect(screen.getByText('backend')).toBeInTheDocument()
      expect(screen.getByText('security')).toBeInTheDocument()
      expect(screen.queryByText('q2-goal')).not.toBeInTheDocument()
      expect(screen.getByText('+1')).toBeInTheDocument()
    })

    it('shows attachment count and weight pill on the face', () => {
      render(<WeightLimitActiveContext.Provider value><CardItem card={makeCard()} density="standard" /></WeightLimitActiveContext.Provider>)
      expect(screen.getByText(/📎3/)).toBeInTheDocument()
      expect(screen.getByTitle('Weight: 5')).toBeInTheDocument()
    })

    it('shows the Urgent priority chip first in the chip row at standard (#2892)', () => {
      render(<CardItem card={makeCard({ priority: 'urgent' })} density="standard" />)
      expect(screen.getByTestId('card-metadata-row').firstElementChild).toBe(screen.getByTestId('card-priority-chip'))
    })

    it('still hides the recently-moved dot when urgency=recent fires', () => {
      const { container } = render(
        <CardItem card={makeCard({ last_moved_at: TWELVE_HOURS_AGO })} density="standard" />,
      )
      expect(container.querySelector('[title="Recently moved"]')).not.toBeInTheDocument()
    })

    it('shows standalone due-date pill at standard density when due_date is far out (no urgency)', () => {
      const FAR_FUTURE = new Date(TODAY.getTime() + 14 * 86_400_000).toISOString().slice(0, 10)
      render(<CardItem card={makeCard({ due_date: FAR_FUTURE })} density="standard" />)
      // urgency is null (>72h, not overdue), so the standalone date pill renders
      expect(screen.getByTitle(`Due ${FAR_FUTURE}`)).toBeInTheDocument()
    })
  })

  // ---- dense: today's full layout — no urgency badge added ----

  describe('a closed card carries no overdue signal on its due pill (#2313)', () => {
    it.each([
      ['standard', 'done column', { inDoneColumn: true }, {}],
      ['standard', 'archived', {}, { archived_at: '2026-01-01T00:00:00Z' }],
      ['dense', 'done column', { inDoneColumn: true }, {}],
      ['dense', 'archived', {}, { archived_at: '2026-01-01T00:00:00Z' }],
    ] as const)('%s density, %s', (density, _why, props, cardExtra) => {
      const { container } = render(
        <CardItem card={makeCard({ due_date: FIVE_DAYS_AGO, ...cardExtra })} density={density} {...props} />,
      )
      expect(container.textContent).not.toContain('Overdue')
      expect(container.querySelector('[data-testid="urgency-glyph-overdue"]')).toBeNull()
      expect(container.querySelector('.text-danger')).toBeNull()
    })
  })

  describe('density="dense"', () => {
    it('shows a short status instead of the urgency badge and the due pill (#2272)', () => {
      render(<CardItem card={makeCard({ due_date: FIVE_DAYS_AGO })} density="dense" />)
      const line = screen.getByTitle(`Due ${FIVE_DAYS_AGO}`)
      expect(line.textContent).toBe('Overdue')
      expect(line.className).toContain('text-danger')
      expect(line.querySelector('svg[data-testid="urgency-glyph-overdue"]')?.getAttribute('aria-hidden')).toBe('true')
    })

    it('shows a short due-soon status in secondary text (#2272)', () => {
      render(<CardItem card={makeCard({ due_date: TWO_DAYS_FROM_NOW })} density="dense" />)
      const line = screen.getByTitle(`Due ${TWO_DAYS_FROM_NOW}`)
      expect(line.textContent).toBe('Due soon')
      expect(line.className).toContain('text-fg-secondary')
      expect(line.querySelector('svg[data-testid="urgency-glyph-due-soon-flag"]')).not.toBeNull()
    })

    it('shows stale as bare days with the word for screen readers (#2272)', () => {
      const { container } = render(
        <CardItem card={makeCard({ is_stale: true, last_moved_at: '2026-01-01T00:00:00Z' })} density="dense" />,
      )
      const line = container.querySelector('[data-testid="card-status-line"]') as HTMLElement
      expect(line.textContent).toMatch(/^Stale \d+d$/)
      expect(line.querySelector('.sr-only')?.textContent).toBe('Stale ')
      expect(line.querySelector('svg[data-testid="urgency-glyph-stale"]')).not.toBeNull()
    })

    describe('due-today pill (#871, #2313)', () => {
      afterEach(() => { vi.useRealTimers() })

      it('renders a due-today card as due soon, not overdue, in the short status', () => {
        // 15:00 UTC on 2026-06-15: the due date is today in the instance zone
        // (UTC by default), so the overdue rule (#2313) does not apply until
        // midnight. Before #2313 the classifier parsed the date as UTC midnight
        // and called it overdue all day.
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-06-15T15:00:00Z'))
        render(
          <CardItem
            card={makeCard({ due_date: '2026-06-15', created_at: '2026-06-14T00:00:00Z' })}
            density="dense"
            userTimezone="UTC"
          />,
        )
        expect(screen.getByTitle('Due 2026-06-15').textContent).not.toBe('Overdue')
        expect(screen.getByTitle('Due 2026-06-15').textContent).toBe('Due soon')
      })

      it('applies the on-tint tone class to the pill on a tinted card', () => {
        vi.useFakeTimers({ toFake: ['Date'] })
        vi.setSystemTime(new Date('2026-06-15T15:00:00Z'))
        // Never moved, created 30 days ago against the 14-day default: stale 2x tint.
        // Due yesterday, so overdue under the #2313 rule.
        render(
          <CardItem
            card={makeCard({ due_date: '2026-06-14', created_at: '2026-05-16T00:00:00Z' })}
            density="dense"
            userTimezone="UTC"
          />,
        )
        const pill = screen.getByTitle('Due 2026-06-14')
        expect(pill.className).toContain('text-danger-on-tint')
        expect(pill.className).not.toMatch(/text-(danger|warning)(?!-on-tint)/)
      })
    })

    it('is one row: title, short status, first pinned field, avatar; the rest moves to the peek (#2272)', () => {
      const FAR = new Date(TODAY.getTime() + 14 * 86_400_000).toISOString().slice(0, 10)
      const def = (id: number, name: string, position: number) => ({
        id, uid: `cf${id}`, name, field_type: 'text' as const, choices: [], position, show_on_card: true,
        is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const,
        choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null,
        threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z',
      })
      const { container } = render(
        <CardItem
          card={makeCard({
            due_date: FIVE_DAYS_AGO, priority: 'high', weight: 5, attachment_count: 2, checklist_total: 3,
            checklist_done: 1, last_moved_at: TWELVE_HOURS_AGO, description: 'x',
            custom_field_values: [{ field_definition: 2, value: 'Acme' }, { field_definition: 3, value: 'Other' }],
          })}
          customFieldDefinitions={[def(2, 'Account', 0), def(3, 'Region', 1)]}
          density="dense"
        />,
      )
      const row = container.querySelector('[data-testid="card-dense-row"]') as HTMLElement
      expect(row).not.toBeNull()
      expect(row.querySelector('p')).not.toBeNull()
      expect(row.querySelector('[data-testid="card-status-line"]')?.textContent).toBe('Overdue')
      expect(screen.getByTitle('Account: Acme')).toBeInTheDocument()
      expect(screen.queryByTitle('Region: Other')).toBeNull()
      expect(screen.getByTestId('avatar')).toBeInTheDocument()
      // Everything else is off the face (the priority stays in the accessible name).
      expect(screen.queryByText('backend')).toBeNull()
      expect(screen.queryByTitle('Priority: high')).toBeNull()
      expect(screen.queryByTitle('Weight: 5')).toBeNull()
      expect(screen.queryByTitle('2 attachment(s)')).toBeNull()
      expect(screen.queryByTitle('1/3 checklist items')).toBeNull()
      expect(container.querySelector('[title="Recently moved"]')).toBeNull()
      expect(screen.queryByTitle(`Due ${FAR}`)).toBeNull()
    })

    // #3314: jsdom has no layout, so the geometry is e2e/card-dense-overprint-3314.spec.ts; this pins the classes that make it hold.
    it('Dense one-row face: metadata items drop whole (nowrap, no shrink), the title keeps a minimum, the owner stays in the shrinkable wrapper (#3314)', () => {
      const { container } = render(
        <CardItem card={makeCard({ due_date: FIVE_DAYS_AGO, weight: 5 })} density="dense" />,
      )
      const row = container.querySelector('[data-testid="card-dense-row"]') as HTMLElement
      const meta = row.querySelector('[data-testid="card-metadata-row"]') as HTMLElement
      expect(meta.className).toContain('flex-wrap')
      expect(meta.className).toContain('overflow-hidden')
      // No pinned slot drawn: at most one text line (1rem), the same box as before #3314, so a plain Dense card keeps
      // its height (the linux Dense baselines); the 22 px / 44 px row is only for a drawn chip.
      expect(meta.className).toContain('max-h-4')
      expect(meta.className).not.toContain('h-[1.375rem]')
      expect(meta.className).not.toContain('pointer:coarse)]:h-11')
      expect(meta.className).not.toContain('gap-y-1 ')
      // 8ch, or less only when the row cannot hold 8ch beside the owner (and weight, Reassign): the owner stays whole.
      expect(row.querySelector('p')!.className).toMatch(/min-w-\[min\(8ch,calc\(100cqw-[0-9.]+rem\)\)\]/)
      // A dropped (wrapped-away) pinned chip must not scroll the clipped row to itself.
      meta.scrollTop = 9
      fireEvent.scroll(meta)
      expect(meta.scrollTop).toBe(0)
      const lead = row.querySelector('[data-testid="card-status-line"]') as HTMLElement
      expect(lead.className).toContain('shrink-0')
      expect(lead.className).toContain('whitespace-nowrap')
      // The word stays in the DOM when it is clipped away, so the accessible name never loses it.
      expect(lead.textContent).toBe('Overdue')
      // The right-hand wrapper may shrink (min-w-0) but never below its owner: the owner is a shrink-0 sibling.
      const wrap = meta.parentElement as HTMLElement
      expect(wrap.className).toContain('min-w-0')
      expect(wrap.className).not.toContain('shrink-0')
      expect(wrap.contains(screen.getByTestId('avatar'))).toBe(true) // the owner closes the same wrapper
    })

    describe('Dense pinned slot wrap measure (#3314)', () => {
      const def = { id: 2, uid: 'cf2', name: 'Account', field_type: 'text' as const, choices: [], position: 0, show_on_card: true,
        is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain' as const,
        choice_colors: {}, threshold_direction: '' as const, threshold_warn: null, threshold_alert: null,
        threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null, created_at: '2026-01-01T00:00:00Z' }
      const card = () => makeCard({ due_date: FIVE_DAYS_AGO, custom_field_values: [{ field_definition: 2, value: 'Acme' }] })
      // jsdom has no layout: the metadata cluster is `width.px` wide (the planner's read), the row around it four
      // times that (so the field's value reservation, #2910, still fits), and each item is as wide as its kind here. The gap is 4 px: lead 60 · callout 40 · glyph 12 · field 50 · `+1` 16.
      const width = { px: 400 }
      // 0: the lead's word is not measured, so the lead counts as one 60 px item.
      const word = { px: 0 }
      const layout = (px = 400) => {
        width.px = px
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
          return this.dataset.testid === 'card-metadata-row' ? width.px : width.px * 4
        })
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
          const id = this.dataset.dropId
          if (this.dataset.dropFixed !== undefined) return 60
          if (this.tagName === 'SPAN' && this.parentElement?.dataset.dropFixed !== undefined) return word.px
          if (id === 'v1') return 50
          if (id === 'more') return 16
          if (id === 'callout') return 40
          return id ? 12 : 0
        })
      }
      // Blocked leads, so the face also has the stale callout and the overdue glyph behind it.
      const busy = () => makeCard({ due_date: FIVE_DAYS_AGO, is_stale: true, last_moved_at: '2026-01-01T00:00:00Z', is_blocked: true,
        blocked_at: '2026-01-01T00:00:00Z', custom_field_values: [{ field_definition: 2, value: 'Acme' }] })
      const metaOf = (container: HTMLElement) => container.querySelector('[data-testid="card-dense-row"] [data-testid="card-metadata-row"]') as HTMLElement
      const stubObserver = () => {
        const observers: { fire: () => void; observed: Element[] }[] = []
        vi.stubGlobal('ResizeObserver', class {
          observed: Element[] = []
          constructor(cb: ResizeObserverCallback) {
            observers.push({ observed: this.observed, fire: () => cb(this.observed.map((target) => ({ target, contentRect: { width: width.px * 4 } }) as unknown as ResizeObserverEntry), this as unknown as ResizeObserver) })
          }
          observe(el: Element) { this.observed.push(el) }
          unobserve(el: Element) { this.observed.splice(this.observed.indexOf(el), 1) }
          disconnect() { this.observed.length = 0 }
        })
        return observers
      }
      beforeEach(() => { word.px = 0; resetSharedResizeObserverForTests() })
      afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); resetSharedResizeObserverForTests() })

      it('a drawn slot keeps the chip-height row (rem) and the 44 px touch row', () => {
        const { container } = render(<CardItem card={card()} customFieldDefinitions={[def]} density="dense" />)
        expect(screen.getByTestId('card-dense-field')).toBeInTheDocument()
        const meta = metaOf(container)
        expect(meta.className).toContain('h-[1.375rem]')
        expect(meta.className).toContain('[@media(pointer:coarse)]:h-11')
        expect(meta.className).not.toContain('max-h-4')
      })

      it('a slot with no room beside the lead becomes the visible +1, and the row drops the chip height', () => {
        layout(90) // lead 60 + field 50 does not fit; lead + +1 does
        const { container } = render(<CardItem card={card()} customFieldDefinitions={[def]} density="dense" />)
        expect(screen.queryByTestId('card-dense-field')).toBeNull()
        expect(screen.getByTestId('card-dense-field-more')).toBeInTheDocument()
        // The undrawn field stays for the next read, out of flow and unseen (so never focusable).
        expect(metaOf(container).querySelector('[data-drop-id="v1"]')).toHaveClass('invisible', 'absolute')
        const meta = metaOf(container)
        expect(meta.className).toContain('max-h-4')
        expect(meta.className).not.toContain('pointer:coarse)]:h-11')
        expect(screen.getByTestId('card-dense-field-more').className).not.toContain('order-')
      })

      it('the +1 outranks the age and the glyphs: they go to the clipped line first', () => {
        layout(90)
        const { container } = render(<CardItem card={busy()} customFieldDefinitions={[def]} density="dense" />)
        expect(screen.getByTestId('card-dense-field-more')).toBeInTheDocument()
        const meta = metaOf(container)
        expect(meta.className).toContain('[&>[data-drop-id=callout]]:order-[10]')
        expect(meta.className).toContain('[&>[data-drop-id=sec-overdue]]:order-[10]')
        expect(screen.getByTestId('card-dense-field-more').className).not.toContain('order-')
      })

      it("the lead's word gives way before the +1, stays in the DOM, and comes back with the room (#2924)", () => {
        layout(200)
        word.px = 44 // the lead is a 12 px glyph and a 44 px word (4 px apart)
        vi.spyOn(SVGElement.prototype, 'getBoundingClientRect').mockReturnValue({ width: 12 } as DOMRect)
        const observers = stubObserver()
        const { container } = render(<CardItem card={card()} customFieldDefinitions={[def]} density="dense" />)
        const dropped = '[&_[data-drop-word]]:sr-only'
        expect(metaOf(container).className).not.toContain(dropped)
        const resize = (px: number) => { width.px = px; act(() => observers[0].fire()) }
        resize(80) // glyph 12 + word 44 + +1 16 with two gaps
        expect(screen.getByTestId('card-dense-field-more')).toBeInTheDocument()
        expect(metaOf(container).className).not.toContain(dropped)
        resize(40)
        expect(metaOf(container).className).toContain(dropped)
        expect(screen.getByTestId('card-dense-field-more')).toHaveAttribute('title', 'Account: Acme')
        const lead = screen.getByTestId('card-status-line')
        expect(lead).toHaveTextContent('Overdue')
        // The read put the word's attribute back.
        expect(lead.querySelector('[data-drop-word]')).toHaveTextContent('Overdue')
        resize(200)
        expect(metaOf(container).className).not.toContain(dropped)
      })

      it('a field 0.1 px too wide for the row turns into its +1: the browser would wrap it out of view (#2924)', () => {
        layout(118) // lead 60 + its empty word 0 + field 50 with two gaps: exact
        const exact = render(<CardItem card={card()} customFieldDefinitions={[def]} density="dense" />)
        expect(screen.getByTestId('card-dense-field')).toBeInTheDocument()
        exact.unmount()
        layout(117.9)
        render(<CardItem card={card()} customFieldDefinitions={[def]} density="dense" />)
        expect(screen.queryByTestId('card-dense-field')).toBeNull()
        expect(screen.getByTestId('card-dense-field-more')).toBeInTheDocument()
      })

      it('the 4px title gap goes to a card with a pinned field and no Reassign chip only (#2924)', () => {
        const gap = '[@container(min-width:6.5rem)_and_(max-width:8.5rem)]:-mr-1'
        const title = (c: HTMLElement) => c.querySelector('[data-testid="card-dense-row"] p')!.className
        expect(title(render(<CardItem card={card()} customFieldDefinitions={[def]} density="dense" />).container)).toContain(gap)
        expect(title(render(<CardItem card={card()} density="dense" />).container)).not.toContain(gap)
        const flagged = render(
          <NeedsReassignmentContext.Provider value={new Map([[card().id, 'no_access' as const]])}>
            <CardItem card={card()} customFieldDefinitions={[def]} density="dense" />
          </NeedsReassignmentContext.Provider>)
        expect(title(flagged.container)).not.toContain(gap)
      })

      it('the glyphs drop before the age (last first), and the age stays when there is room for it', () => {
        layout(132) // lead 60 + callout 40 + +1 16 with two gaps = 124; the glyph would make 140
        const { container } = render(<CardItem card={busy()} customFieldDefinitions={[def]} density="dense" />)
        expect(metaOf(container).className).toContain('[&>[data-drop-id=sec-overdue]]:order-[10]')
        expect(metaOf(container).className).not.toContain('[&>[data-drop-id=callout]]')
      })

      it('an unset pinned field (the "—" slot) is measured too: no room, it is a +1', () => {
        layout(90)
        render(<CardItem card={makeCard({ due_date: FIVE_DAYS_AGO })} customFieldDefinitions={[def]} density="dense" />)
        expect(screen.queryByTestId('card-dense-field')).toBeNull()
        expect(screen.getByTestId('card-dense-field-more')).toBeInTheDocument()
      })

      it('with room beside the lead, the slot stays drawn (no false +1)', () => {
        layout()
        render(<CardItem card={card()} customFieldDefinitions={[def]} density="dense" />)
        expect(screen.getByTestId('card-dense-field')).toBeInTheDocument()
        expect(screen.queryByTestId('card-dense-field-more')).toBeNull()
      })

      // #3641: the `+1` caps a text lead, so a sum that read the capped box said the value fits, drew it, lost the cap,
      // and read the full box again: "Maximum update depth exceeded" took the whole board grid down.
      it.each([
        ['planned', { planned: true, parent: { hidden: false, column_name: 'In Delivery' }, needed_at_column: 5, needed_at_column_name: 'In Delivery' } as unknown as Partial<Card>, undefined, 'card-status-line', 'Planned · In Delivery'],
        ['entry requirements', {}, 2, 'card-entry-unmet', '2 unmet'],
      ])('a text lead (%s) that the +1 shortens settles on the +1 (#3641)', (_name, more, entryUnmet, leadId, visible) => {
        // Widths traced on the board that failed: a 161 px row, whose 60% is 96.6 px. The lead gets the 50 px its line has, or 30 beside the `+1`. The field not drawn is still boxed by the last, larger sum.
        const leadPx = 50
        const plusOneDrawn = (el: HTMLElement) => !!el.parentElement!.querySelector('[data-testid="card-dense-field-more"]')
        const px = (el: HTMLElement) => {
          if (el.dataset.testid === 'card-metadata-row') return leadPx
          if (el.dataset.dropText !== undefined) return plusOneDrawn(el) ? leadPx - 20 : leadPx
          if (el.dataset.testid === 'card-unassigned') return 31 // the owner and the weight
          return el.dataset.dropId === 'v1' ? (plusOneDrawn(el) ? 7.6 : 27.6) : el.dataset.dropId === 'more' ? 13 : 0
        }
        vi.spyOn(textWidth, 'measureTextPx').mockReturnValue(7)
        vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(161)
        vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return px(this) })
        vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) { return { width: px(this) || 161 } as DOMRect })
        const rangeRect = Object.getOwnPropertyDescriptor(Range.prototype, 'getBoundingClientRect')
        // 6 px a character, spoken-only words included when the range holds them, as a browser measures them.
        Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value(this: Range) { return { width: this.toString().length * 6 } } })
        try {
          render(<CardItem card={makeCard({ assignee: null, custom_field_values: [{ field_definition: 2, value: '1' }], ...more })} customFieldDefinitions={[def]} density="dense" entryUnmet={entryUnmet} />)
          expect(screen.getByTestId(leadId)).toHaveAttribute('data-drop-text')
          expect(screen.getByTestId('card-dense-field-more')).toBeInTheDocument()
          expect(screen.queryByTestId('card-dense-field')).toBeNull()
          expect(visibleTextPx(screen.getByTestId(leadId))).toBe(visible.length * 6)
        } finally {
          if (rangeRect) Object.defineProperty(Range.prototype, 'getBoundingClientRect', rangeRect)
          else delete (Range.prototype as Partial<Range>).getBoundingClientRect
        }
      })

      it('one commit per card when a resize flips whether the value fits (#3329)', () => {
        vi.spyOn(textWidth, 'measureTextPx').mockReturnValue(80)
        layout(400)
        const observers = stubObserver()
        const onRender = vi.fn()
        render(<Profiler id="c" onRender={onRender}><CardItem card={busy()} customFieldDefinitions={[def]} density="dense" /></Profiler>)
        expect(screen.getByTestId('card-dense-field')).toBeInTheDocument()
        const resize = (px: number) => {
          width.px = px
          onRender.mockClear()
          act(() => observers[0].fire())
          return onRender.mock.calls.map((call) => call[1])
        }
        resize(400)
        for (const narrow of [75, 65]) {
          expect(resize(narrow)).toEqual(['update']) // the row is 4 × narrow: the 30% slot no longer holds the value
          expect(screen.queryByTestId('card-dense-field')).toBeNull()
          expect(screen.getByTestId('card-dense-field-more')).toBeInTheDocument()
          expect(resize(400)).toEqual(['update'])
          expect(screen.getByTestId('card-dense-field')).toBeInTheDocument()
        }
      })

      it('one shared observer for all cards, and one commit per card per resize (#3329)', () => {
        layout(400)
        const observers = stubObserver()
        const commits = [vi.fn(), vi.fn(), vi.fn()]
        const { unmount } = render(<>{commits.map((onRender, i) => (
          <Profiler key={i} id={String(i)} onRender={onRender}>
            <CardItem card={{ ...busy(), id: i + 1 }} customFieldDefinitions={[def]} density="dense" />
          </Profiler>
        ))}</>)
        // No observer per card: one for the board, watching each card's row once.
        expect(observers).toHaveLength(1)
        expect(observers[0].observed).toHaveLength(3)
        const resize = (px: number) => {
          width.px = px
          commits.forEach((c) => c.mockClear())
          act(() => observers[0].fire())
          return commits.map((c) => c.mock.calls.length)
        }
        expect(resize(400)).toEqual([0, 0, 0]) // the first delivery, at the mounted width
        expect(resize(90)).toEqual([1, 1, 1]) // field -> +1, age and glyph dropped, all in one commit
        expect(screen.getAllByTestId('card-dense-field-more')).toHaveLength(3)
        expect(resize(90)).toEqual([0, 0, 0])
        expect(resize(400)).toEqual([1, 1, 1])
        expect(screen.getAllByTestId('card-dense-field')).toHaveLength(3)
        unmount()
        expect(observers[0].observed).toHaveLength(0)
      })
    })

    it('at Dense the title takes no coarse-pointer menu reserve (the row 34px, inside the body 10px, clears the ⋯); Standard keeps it (#3314, #2924)', () => {
      const { container, unmount } = render(<CardItem card={makeCard({})} density="dense" selected onOpenMenu={() => {}} />)
      expect(container.querySelector('[data-testid="card-dense-row"] p')!.className).not.toContain('pr-[clamp')
      expect(container.querySelector('[data-testid="card-dense-row"]')!.className).toContain('[@media(pointer:coarse)]:pr-[34px]')
      unmount()
      const std = render(<CardItem card={makeCard({})} density="standard" selected onOpenMenu={() => {}} />)
      expect(std.container.innerHTML).toContain('[@media(pointer:coarse)]:pr-[clamp(2.75rem,calc(100%-6rem),7rem)]')
      expect(std.container.innerHTML).toContain('[@media(pointer:coarse)]:pr-11')
    })

    it('the Comfortable and Standard faces do not take the Dense drop classes (#3314)', () => {
      const { container } = render(<CardItem card={makeCard({ due_date: FIVE_DAYS_AGO })} density="standard" />)
      expect(container.querySelector('[data-testid="card-dense-row"]')).toBeNull()
      expect(container.querySelector('[data-testid="card-status-line"]')!.className).not.toContain('whitespace-nowrap')
    })

    it('renders no second row for a dense card with only a title (just the unassigned marker)', () => {
      const { container } = render(<CardItem card={makeCard({ labels: [], assignee: null })} density="dense" />)
      expect(container.querySelector('[data-testid="card-status-row"]')).toBeNull()
      expect(screen.getByTestId('card-unassigned')).toBeInTheDocument()
    })
  })

  describe('assignee avatar placement (#2272)', () => {
    it('puts the owner last in the footer, after weight and due date (#2892)', () => {
      render(
        <WeightLimitActiveContext.Provider value>
          <CardItem card={makeCard({ weight: 5, due_date: FAR_DUE })} density="standard" />
        </WeightLimitActiveContext.Provider>,
      )
      const avatar = screen.getByTestId('avatar')
      const footer = screen.getByTestId('card-footer')
      const order = Array.from(footer.children[1].children)
      const weight = screen.getByTitle('Weight: 5')
      const due = screen.getByTitle(`Due ${FAR_DUE}`)
      expect(order.findIndex((n) => n.contains(weight))).toBeLessThan(order.findIndex((n) => n.contains(due)))
      expect(order.findIndex((n) => n.contains(due))).toBeLessThan(order.findIndex((n) => n.contains(avatar)))
      expect(order[order.length - 1]).toContainElement(avatar)
      expect(avatar.className).not.toContain('absolute')
    })

    it('wraps the right group onto its own right-aligned line instead of squeezing the counts (#2984)', () => {
      render(
        <WeightLimitActiveContext.Provider value>
          <CardItem card={makeCard({ weight: 5, due_date: FAR_DUE, checklist_total: 3, checklist_done: 3 })} density="standard" />
        </WeightLimitActiveContext.Provider>,
      )
      const footer = screen.getByTestId('card-footer')
      expect(footer.className).toContain('flex-wrap')
      const counts = screen.getByTestId('card-footer-counts')
      const meta = screen.getByTestId('card-footer-meta')
      // counts left, meta right, in that order; the counts group must not be a squeezable flex-1/min-w-0 box
      expect(footer.children[0]).toBe(counts)
      expect(footer.children[1]).toBe(meta)
      expect(counts.className).toContain('grow')
      expect(counts.className).not.toContain('min-w-0')
      expect(counts.className).not.toContain('flex-1')
      expect(meta.className).toContain('ml-auto')
      expect(meta.className).toContain('max-w-full')
    })

    it('marks an unassigned card with a dashed circle and sr-only text (#2892)', () => {
      render(<CardItem card={makeCard({ assignee: null })} density="comfortable" />)
      const marker = screen.getByTestId('card-unassigned')
      expect(marker).toHaveTextContent('Unassigned')
      expect(marker.className).toContain('border-dashed')
    })
  })

  // ---- blocked indicator (#449) ----

  describe('blocked indicator', () => {
    it.each(['comfortable', 'standard', 'dense'] as const)(
      'renders at %s density — blocked-ness is never density-gated',
      (density) => {
        render(<CardItem card={makeCard({ blocker_count: 1 })} density={density} />)
        expect(screen.getByLabelText('Blocked by 1 card')).toBeInTheDocument()
      },
    )

    it('is absent when the card has no blockers', () => {
      render(<CardItem card={makeCard({ blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '' })} density="dense" />)
      expect(screen.queryByLabelText(/^Blocked by/)).not.toBeInTheDocument()
    })

    it('shows no numeral at a single blocker', () => {
      render(<CardItem card={makeCard({ blocker_count: 1 })} density="dense" />)
      expect(screen.getByLabelText('Blocked by 1 card')).toHaveTextContent(/^Blocked$/)
    })

    it('shows the count above one, and pluralizes without "(s)"', () => {
      render(<CardItem card={makeCard({ blocker_count: 3 })} density="dense" />)
      const badge = screen.getByLabelText('Blocked by 3 cards')
      expect(badge).toHaveTextContent(/^Blocked$/)
    })

    it('uses the danger token, not a raw hex', () => {
      render(<CardItem card={makeCard({ blocker_count: 2 })} density="dense" />)
      expect(screen.getByLabelText('Blocked by 2 cards')).toHaveClass('text-danger')
    })

    it('renders the metadata row for a card whose only metadata is being blocked', () => {
      // hasMetadata gates the whole row; without blocker_count in it the badge
      // would vanish on exactly the sparse cards that most need it.
      render(
        <CardItem
          card={makeCard({
            blocker_count: 1, labels: [], assignee: null, checklist_total: 0,
            checklist_done: 0, attachment_count: 0, weight: 1, description: '',
          })}
          density="comfortable"
        />,
      )
      expect(screen.getByLabelText('Blocked by 1 card')).toBeInTheDocument()
    })

    it('leads in the attention row (slot 3) as the one lead signal', () => {
      render(<CardItem card={makeCard({ blocker_count: 2 })} density="standard" />)
      expect(screen.getByTestId('card-status-row').firstElementChild).toHaveAttribute('aria-label', 'Blocked by 2 cards')
    })
  })

  // ---- default + drag-overlay graceful fallback ----

  describe('default and overlay fallbacks', () => {
    it('defaults to comfortable when density prop is omitted (drag overlay etc.)', () => {
      render(<CardItem card={makeCard()} />)
      // Comfortable's chip budget is 3 (#2892): all three labels fit, so there is no +N.
      expect(screen.getByText('backend')).toBeInTheDocument()
      expect(screen.getByText('security')).toBeInTheDocument()
      expect(screen.queryByText(/^\+\d/)).not.toBeInTheDocument()
    })
  })

describe('secondary signals are always spoken (#2892 ux-review)', () => {
  it('says "Also overdue" under a Blocked lead even with the Due date section off', () => {
    render(
      <CardSectionsContext.Provider value={{ ...ALL_SECTIONS_ON, due_date: false }}>
        <CardItem card={makeCard({ blocker_count: 1, due_date: FIVE_DAYS_AGO })} density="comfortable" />
      </CardSectionsContext.Provider>,
    )
    expect(screen.getByTestId('card-secondary-sr')).toHaveTextContent('Also overdue')
  })
})

describe('planned lead never leaks the date with Due date off (#2891)', () => {
  const planned = { planned: true, needed_at_column_name: 'QA', due_date: FIVE_DAYS_AGO } as Partial<Card>
  const dateText = new Date(FIVE_DAYS_AGO + 'T00:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })

  it('keeps the passed signal but not the date', () => {
    const { container } = render(
      <CardSectionsContext.Provider value={{ ...ALL_SECTIONS_ON, due_date: false }}>
        <CardItem card={makeCard(planned)} density="comfortable" />
      </CardSectionsContext.Provider>,
    )
    expect(container.textContent).toMatch(/Passed while planned/)
    expect(container.textContent).not.toContain(dateText)
  })

  it('shows the date with the section on', () => {
    const { container } = render(<CardItem card={makeCard(planned)} density="comfortable" />)
    expect(container.textContent).toContain(`${dateText} passed while planned`)
  })

  it('drops the date from a future planned line', () => {
    const { container } = render(
      <CardSectionsContext.Provider value={{ ...ALL_SECTIONS_ON, due_date: false }}>
        <CardItem card={makeCard({ ...planned, due_date: TWO_DAYS_FROM_NOW })} density="comfortable" />
      </CardSectionsContext.Provider>,
    )
    expect(container.textContent).toMatch(/Planned for QA/)
    expect(container.textContent).not.toMatch(/counts once needed/)
  })
})
})

describe('section switches gate the face (#2891, #2892)', () => {
  const ref = { provider: 'github' as const, ref: 'acme/app#9', url: 'https://github.com/acme/app/pull/9' }
  const cases: [string, Partial<typeof ALL_SECTIONS_ON>, () => HTMLElement | null][] = [
    ['priority', { priority: false }, () => screen.queryByTestId('card-priority-chip')],
    ['weight', { weight: false }, () => screen.queryByTitle('Weight: 5')],
    ['pull_requests', { pull_requests: false }, () => screen.queryByText('acme/app#9')],
    ['checklist', { checklist: false }, () => screen.queryByTitle('2/5 checklist items')],
  ]
  it.each(cases)('shows the %s element with the switch on and drops it with the switch off', (_n, off, find) => {
    const card = makeCard({ priority: 'urgent', weight: 5, external_ref: ref })
    const ui = (sections: typeof ALL_SECTIONS_ON) => (
      <CardSectionsContext.Provider value={sections}>
        <WeightLimitActiveContext.Provider value><CardItem card={card} density="comfortable" /></WeightLimitActiveContext.Provider>
      </CardSectionsContext.Provider>
    )
    const { unmount } = render(ui(ALL_SECTIONS_ON))
    expect(find()).not.toBeNull()
    unmount()
    render(ui({ ...ALL_SECTIONS_ON, ...off }))
    expect(find()).toBeNull()
    expect(screen.getByText('Density test')).toBeInTheDocument()
  })
})

describe('links and files count (#2892)', () => {
  it('adds reference_count to attachment_count under one paperclip count', () => {
    render(<CardItem card={makeCard({ reference_count: 2, attachment_count: 3 })} density="standard" />)
    const el = screen.getByTestId('card-links-files')
    expect(el).toHaveTextContent('📎5')
    expect(el).toHaveAttribute('title', '2 links, 3 files')
  })
  it('re-renders the face when only reference_count changes (memo comparator)', () => {
    const { rerender } = render(<CardItem card={makeCard({ reference_count: 1, attachment_count: 0 })} density="standard" />)
    expect(screen.getByTestId('card-links-files')).toHaveTextContent('📎1')
    rerender(<CardItem card={makeCard({ reference_count: 4, attachment_count: 0 })} density="standard" />)
    expect(screen.getByTestId('card-links-files')).toHaveTextContent('📎4')
  })
})

describe('open card border (#2892)', () => {
  const root = (container: HTMLElement) => container.querySelector('[aria-current="true"]') as HTMLElement
  it('keeps the danger border and adds only the ring on an overdue open card', () => {
    const { container } = render(<CardItem card={makeCard({ due_date: FIVE_DAYS_AGO })} density="comfortable" current />)
    const el = root(container)
    expect(el.style.borderColor).toBe('rgb(var(--danger-emphasis))')
    expect(el.className).toContain('ring-primary-emphasis')
    expect(el.className).not.toContain('border-primary-emphasis')
  })
  it('gives a not-overdue open card the primary emphasis border', () => {
    const { container } = render(<CardItem card={makeCard()} density="comfortable" current />)
    const el = root(container)
    expect(el.className).toContain('border-primary-emphasis')
    expect(el.style.borderColor).toBe('')
  })
})
