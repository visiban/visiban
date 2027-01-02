import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, screen } from '@testing-library/react'
import { Profiler } from 'react'
import { computeAccessibleName } from 'dom-accessibility-api'
import CardItem from '../components/Card/CardItem'
import Avatar from '../components/Common/Avatar'
import { NeedsReassignmentContext } from '../components/Board/needsReassignment'
import { resetSharedResizeObserverForTests } from '../hooks/useSharedResizeObserver'
import { WeightLimitActiveContext } from '../components/Board/cardSections'
import type { Card, CustomFieldDefinition } from '../types'

// #3317: the Compact row. jsdom has no layout, so the layout tests stub widths by `data-drop-id`.
const dnd = vi.hoisted(() => ({ dragging: false }))
vi.mock('@dnd-kit/core', () => ({
  useDraggable: () => ({ attributes: { role: 'group', tabIndex: 0 }, listeners: {}, setNodeRef: () => {}, isDragging: dnd.dragging }),
}))

const PAST = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
const SOON = new Date(Date.now() + 1 * 86_400_000).toISOString().slice(0, 10)

function makeCard(overrides: Partial<Card> = {}): Card {
  return {
    id: 7, uid: 'carduid00007', column: 10, swimlane: 20, title: 'Mumbai logistics renewal', description: '', priority: 'low',
    assignee: { id: 3, username: 'dlee', display_name: 'Dana Lee', avatar_url: '' }, labels: [], due_date: null, weight: 1, position: 0,
    created_by: { id: 1, username: 'u1', display_name: 'U 1', avatar_url: '' }, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
    last_moved_at: null, attachment_count: 0, checklist_total: 0, checklist_done: 0, is_stale: false, custom_field_values: [],
    blocker_count: 0, external_ref: null, is_blocked: false, blocked_at: null, blocked_reason: '', archived_at: null, version: 1,
    ...overrides,
  } as Card
}

const def = (id: number, name: string, field_type: CustomFieldDefinition['field_type'], extra: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition => ({
  id, uid: `fld${id}`, name, field_type, choices: [], position: id, show_on_card: true, is_required: false, help_text: '',
  number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain', choice_colors: {},
  threshold_direction: '', threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null, threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null, threshold_warn_date: null, threshold_alert_date: null,
  ...extra,
} as CustomFieldDefinition)

const DEFS = [
  def(1, 'Deal value', 'number', { number_prefix: '$' }),
  def(2, 'Forecast', 'dropdown', { choices: ['Commit', 'Best case'] }),
  def(3, 'Next step', 'text'),
]
const LABELS = [
  { id: 1, uid: 'l1', name: 'Enterprise', color: '#3366ff' },
  { id: 2, uid: 'l2', name: 'Renewal', color: '#22aa55' },
  { id: 3, uid: 'l3', name: 'Pilot', color: '#aa2255' },
]
const fullDeal = () => makeCard({
  due_date: PAST,
  labels: LABELS,
  custom_field_values: [
    { field_definition: 1, value: '120000' },
    { field_definition: 2, value: 'Commit' },
    { field_definition: 3, value: 'Call Raj' },
  ] as Card['custom_field_values'],
})
const renderDeal = (card: Card, props: Partial<React.ComponentProps<typeof CardItem>> = {}) => render(
  <NeedsReassignmentContext.Provider value={new Map([[card.id, 'no_access' as const]])}>
    <CardItem card={card} compact density="standard" customFieldDefinitions={DEFS} {...props} />
  </NeedsReassignmentContext.Provider>,
)

describe('Compact row content (#3317)', () => {
  it('names the card container and carries the narrow-pad queries on a Compact root (#3328)', () => {
    const { container } = render(<CardItem card={makeCard()} compact onSelect={() => {}} />)
    expect(container.querySelector('[class*="[container:card/inline-size]"]')).not.toBeNull()
    expect(container.innerHTML).toContain('[@container_card_(max-width:165px)]:!pl-3')
  })

  it('the accessible name starts with the title and carries state, values, +N contents and the owner, in DOM order', () => {
    renderDeal(fullDeal())
    const group = screen.getByRole('group')
    // jsdom has no stylesheet, so block boundaries add a space before each comma; the words and order are what count.
    const name = computeAccessibleName(group).replace(/\s+,/g, ',')
    expect(name.startsWith('Mumbai logistics renewal, Overdue')).toBe(true)
    const order = ['needs reassignment: assignee no longer has access', 'Deal value: $120,000', 'Forecast: Commit', 'Next step: Call Raj', 'Labels: Enterprise, Renewal, Pilot', 'Assigned to Dana Lee']
    let at = 0
    for (const part of order) {
      const i = name.indexOf(part, at)
      expect(i, part).toBeGreaterThan(at - 1)
      at = i
    }
    expect(name.endsWith('Assigned to Dana Lee')).toBe(true)
  })

  it('draws the slots in order: glyph, title, word, Reassign, value 1, value 2, +N, owner', () => {
    renderDeal(fullDeal())
    const row = screen.getByTestId('card-compact-row')
    const ids = Array.from(row.children).map((el) => (el as HTMLElement).dataset.testid).filter(Boolean)
    expect(ids).toEqual([
      'card-compact-signal-glyph', 'card-compact-title', 'card-compact-signal-word', 'card-needs-reassignment', 'card-reassign-short-form',
      'card-compact-v1', 'card-compact-v2', 'card-compact-more', 'card-owner',
    ])
    expect(screen.getByTestId('card-compact-v1')).toHaveTextContent('$120k')
    expect(screen.getByTestId('card-compact-v2')).toHaveTextContent('Commit')
    // Next step (text, never drawn) and three labels.
    expect(screen.getByTestId('card-compact-more')).toHaveTextContent('+4')
    expect(screen.getByTestId('card-needs-reassignment')).toHaveTextContent('⇄ Reassign')
    // Before any layout the short form waits on the clipped second line.
    expect(screen.getByTestId('card-reassign-short-form').className).toContain('order-[10]')
  })

  it.each([
    ['0 values', [], [], null, null],
    ['1 value', [{ field_definition: 1, value: '5' }], [], '$5', null],
    ['5 values', [{ field_definition: 1, value: '1200000' }, { field_definition: 2, value: 'Commit' }], LABELS, '$1.2M', '+3'],
  ])('%s', (_n, values, labels, v1, more) => {
    renderDeal(makeCard({ custom_field_values: values as Card['custom_field_values'], labels }))
    if (v1) expect(screen.getByTestId('card-compact-v1')).toHaveTextContent(v1)
    else expect(screen.queryByTestId('card-compact-v1')).toBeNull()
    if (more) expect(screen.getByTestId('card-compact-more')).toHaveTextContent(more)
    else expect(screen.queryByTestId('card-compact-more')?.className ?? 'order-[10]').toContain('order-[10]')
  })

  it('an untitled card reads "Untitled card" in regular weight, tertiary', () => {
    render(<CardItem card={makeCard({ title: '' })} compact />)
    const title = screen.getByTestId('card-compact-title')
    expect(title).toHaveTextContent('Untitled card')
    expect(title.className).toContain('font-normal')
    expect(title.className).toContain('text-fg-tertiary')
  })

  it('has no colored border, no shadow, no lift and no aging tint (owner decision 2)', () => {
    const { container } = render(<CardItem card={makeCard({ due_date: PAST, is_stale: true, last_moved_at: new Date(Date.now() - 40 * 86_400_000).toISOString() })} compact staleness_threshold_days={14} />)
    const root = container.querySelector('[data-card-id]') as HTMLElement
    expect(root.style.borderColor).toBe('')
    expect(root.style.boxShadow).not.toContain('--card-shadow')
    expect(root.className).not.toContain('hover:-translate-y-px')
    expect(root.className).toContain('border-line')
    expect(container.querySelector('[class*="bg-stale"]')).toBeNull()
  })

  it('an archived card steps down by surface and carries no urgency signal', () => {
    const { container } = render(<CardItem card={makeCard({ due_date: PAST, archived_at: '2026-02-01T00:00:00Z' })} compact />)
    expect((container.querySelector('[data-card-id]') as HTMLElement).className).toContain('!bg-sunken')
    expect(screen.queryByTestId('card-compact-signal-glyph')).toBeNull()
    expect(screen.getByTestId('card-compact-row')).toHaveTextContent('Archived')
  })

  it('due soon leads with the flag glyph and its word', () => {
    render(<CardItem card={makeCard({ due_date: SOON })} compact />)
    expect(screen.getByTestId('card-compact-signal-glyph').querySelector('[data-testid="urgency-glyph-due-soon-flag"]')).not.toBeNull()
    expect(screen.getByTestId('card-compact-signal-word')).toHaveTextContent('Due soon')
  })

  it('overdue and due soon draw different flag shapes: filled vs outlined, on every face', async () => {
    const { default: UrgencyGlyph } = await import('../components/Card/UrgencyGlyph')
    const { container } = render(<><UrgencyGlyph kind="overdue" /><UrgencyGlyph kind="due-soon-flag" /></>)
    const [overdue, soon] = Array.from(container.querySelectorAll('svg')).map((svg) => svg.querySelectorAll('path')[1])
    expect(overdue.getAttribute('fill')).toBe('currentColor')
    expect(soon.getAttribute('fill')).toBe('none')
  })

  it('an unassigned card ends with the dashed circle and "Unassigned"', () => {
    render(<CardItem card={makeCard({ assignee: null })} compact />)
    expect(screen.getByTestId('card-unassigned')).toHaveTextContent('Unassigned')
    expect(screen.getByTestId('card-unassigned').className).toContain('border-dashed')
  })

  it('never draws the "Moved" word, the parent line or the priority chip', () => {
    render(<CardItem card={makeCard({ priority: 'urgent', parent: { id: 2, title: 'Parent', hidden: false } } as Partial<Card>)} compact density="comfortable" />)
    expect(screen.queryByTestId('card-arrival')).toBeNull()
    expect(screen.queryByTestId('card-parent-line')).toBeNull()
    expect(screen.queryByTestId('card-priority-chip')).toBeNull()
  })

  it('the Avatar has an 18 px card size', () => {
    const { container } = render(<Avatar user={{ username: 'dlee', display_name: 'Dana Lee', avatar_url: '' }} size="card" />)
    expect((container.firstElementChild as HTMLElement).className).toContain('w-[18px] h-[18px] text-xs')
  })

  it('the card-size Avatar shows one initial (two clip at 12 px in 18 px); other sizes keep two', () => {
    const user = { username: 'dlee', display_name: 'Dana Lee', avatar_url: '' }
    const card = render(<Avatar user={user} size="card" />)
    expect(card.container.firstElementChild?.textContent).toBe('D')
    const sm = render(<Avatar user={user} size="sm" />)
    expect(sm.container.firstElementChild?.textContent).toHaveLength(2)
  })

  it('a read-only Compact card still has the 46 px touch minimum (the row is the touch target)', () => {
    const { container } = render(<CardItem card={makeCard()} compact readOnly />)
    expect((container.querySelector('[data-card-id]') as HTMLElement).className).toContain('[@media(pointer:coarse)]:min-h-[46px]')
  })
})

// Layout stubs: each droppable item's width by `data-drop-id`, fixed items 18, the row's width from ROW_W.
const WIDTHS: Record<string, number> = { signalWord: 48, reassign: 74, 'reassign-short': 18, v1: 36, v2: 56, more: 16 }
let ROW_W = 268
const observers: { cb: ResizeObserverCallback; els: Element[] }[] = []
class FakeRO {
  els: Element[] = []
  cb: ResizeObserverCallback
  constructor(cb: ResizeObserverCallback) { this.cb = cb; observers.push(this) }
  observe(el: Element) { this.els.push(el) }
  unobserve(el: Element) { this.els = this.els.filter((e) => e !== el) }
  disconnect() { this.els = [] }
}
const resize = (w: number) => act(() => {
  ROW_W = w
  for (const o of observers) o.cb(o.els.map((target) => ({ target, contentRect: { width: w } } as unknown as ResizeObserverEntry)), o as unknown as ResizeObserver)
})
function stubPointer(coarse: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: coarse && query === '(pointer: coarse)', media: query, addEventListener: vi.fn(), removeEventListener: vi.fn(),
  })) as unknown as typeof window.matchMedia
}

describe('Compact row drop plan in the component (#3317)', () => {
  const realMatchMedia = window.matchMedia
  const realRO = globalThis.ResizeObserver
  beforeEach(() => {
    observers.length = 0
    resetSharedResizeObserverForTests()
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      const id = this.dataset.dropId
      return id ? WIDTHS[id] ?? 0 : this.dataset.dropFixed !== undefined ? (this.dataset.testid === 'card-compact-signal-glyph' ? 12 : 18) : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'card-compact-row' ? ROW_W : 0
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    window.matchMedia = realMatchMedia
    globalThis.ResizeObserver = realRO
    resetSharedResizeObserverForTests()
  })
  const dropped = (id: string) => screen.getByTestId(id).className.includes('order-[10]')

  it('mouse, 286 px card: "⚑ title ⇄ $120k +N", the value outranks the signal word', () => {
    stubPointer(false)
    ROW_W = 268
    renderDeal(fullDeal())
    expect(dropped('card-compact-signal-word')).toBe(true)
    expect(dropped('card-needs-reassignment')).toBe(true)
    expect(dropped('card-reassign-short-form')).toBe(false)
    expect(dropped('card-compact-v1')).toBe(false)
    expect(dropped('card-compact-v2')).toBe(true)
    expect(screen.getByTestId('card-compact-more')).toHaveTextContent('+5')
    expect(screen.getByTestId('card-compact-more').getAttribute('title')).toContain('Forecast: Commit')
  })

  it('touch, same width: the Reassign word shows before any value', () => {
    stubPointer(true)
    // At 290 px a mouse keeps $120k (see the planner tests); touch keeps the word instead.
    ROW_W = 290
    renderDeal(fullDeal())
    expect(dropped('card-needs-reassignment')).toBe(false)
    expect(dropped('card-compact-v1')).toBe(true)
  })

  // Owner decision 1: from 320 px a card with at most one signal keeps two values; below that `+N` spells them out.
  // The card is the row plus 18 px, so a 320 px card has a 302 px row.
  const twoValues = (extra: Partial<Card> = {}) => makeCard({
    labels: LABELS.slice(0, 2), last_moved_at: new Date().toISOString(),
    ...extra,
  })
  const hidden = (id: string) => screen.getByTestId(id).className.includes('order-[10]')

  it('320 px, Overdue only: the word drops, both values stay', () => {
    stubPointer(false)
    ROW_W = 302
    render(<CardItem card={twoValues({ due_date: PAST })} compact density="standard" customFieldDefinitions={DEFS} />)
    expect(hidden('card-compact-signal-word')).toBe(true)
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(false)
    expect(screen.getByTestId('card-compact-signal-glyph')).toBeInTheDocument()
  })

  it('320 px, Reassign only: both values stay', () => {
    stubPointer(false)
    ROW_W = 302
    const card = twoValues()
    render(<NeedsReassignmentContext.Provider value={new Map([[card.id, 'no_access' as const]])}><CardItem card={card} compact density="standard" customFieldDefinitions={DEFS} /></NeedsReassignmentContext.Provider>)
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(false)
  })

  it('320 px, a plain card with two values and extras: both values stay', () => {
    stubPointer(false)
    ROW_W = 302
    render(<CardItem card={twoValues({ labels: LABELS })} compact density="standard" customFieldDefinitions={DEFS} />)
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(false)
    expect(screen.getByTestId('card-compact-more')).toHaveTextContent('+1')
  })

  it('357 px with extras, Overdue only: both values stay', () => {
    stubPointer(false)
    ROW_W = 339
    render(<CardItem card={twoValues({ due_date: PAST, labels: LABELS })} compact density="standard" customFieldDefinitions={DEFS} />)
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(false)
  })

  it('319 px: the fallback is +N, with the dropped value spelled out in its title and sr-only text', () => {
    stubPointer(false)
    ROW_W = 301
    const { container } = render(<CardItem card={twoValues({ due_date: PAST })} compact density="standard" customFieldDefinitions={DEFS} />)
    expect(hidden('card-compact-v2')).toBe(true)
    expect(screen.getByTestId('card-compact-more')).toHaveTextContent('+1')
    expect(screen.getByTestId('card-compact-more').getAttribute('title')).toContain('Label: Renewal')
    expect(container.textContent).toContain('Label: Renewal')
  })

  it('weight (#3316 drew it on the old row) has no slot: it is in +N, its title and the accessible name after the values', () => {
    stubPointer(false)
    ROW_W = 600
    render(
      <WeightLimitActiveContext.Provider value={true}>
        <CardItem card={twoValues({ weight: 3, labels: LABELS.slice(0, 1) })} compact density="standard" customFieldDefinitions={DEFS} />
      </WeightLimitActiveContext.Provider>,
    )
    expect(screen.queryByTestId('card-weight')).toBeNull()
    expect(screen.getByTestId('card-compact-more')).toHaveTextContent('+1')
    expect(screen.getByTestId('card-compact-more').getAttribute('title')).toContain('Weight: 3')
    const name = computeAccessibleName(screen.getByRole('group')).replace(/\s+,/g, ',')
    expect(name.indexOf('Weight: 3')).toBeGreaterThan(name.indexOf('Label: Enterprise'))
    expect(name.indexOf('Weight: 3')).toBeLessThan(name.indexOf('Assigned to'))
  })

  it('one shared ResizeObserver for N cards, and at most one plan commit per card per resize', () => {
    stubPointer(false)
    ROW_W = 600
    const cards = [1, 2, 3, 4, 5].map((id) => ({ ...fullDeal(), id }))
    render(<>{cards.map((c) => <CardItem key={c.id} card={c} compact density="standard" customFieldDefinitions={DEFS} />)}</>)
    expect(observers).toHaveLength(1)
    expect(observers[0].els).toHaveLength(5)
    // The observer's first delivery at the mount width is skipped.
    resize(600)
    expect(screen.getAllByTestId('card-compact-v2').every((el) => !el.className.includes('order-[10]'))).toBe(true)
    resize(260)
    expect(screen.getAllByTestId('card-compact-v2').every((el) => el.className.includes('order-[10]'))).toBe(true)
  })

  // Architect decision 10, the perf hard gate: about 1,000 Compact cards must not mean 1,000 observers, and a resize
  // must cost each card at most one commit (one read pass, one plan, state only on change; never drop-and-remeasure).
  it('perf gate: N cards hold ONE observer, and a resize commits each card at most once (0 when the plan is unchanged)', () => {
    stubPointer(false)
    ROW_W = 600
    const N = 60
    const commits = new Map<number, number>()
    const count = (id: string) => commits.set(Number(id), (commits.get(Number(id)) ?? 0) + 1)
    const cards = Array.from({ length: N }, (_v, i) => ({ ...fullDeal(), id: i + 1 }))
    render(<>{cards.map((c) => (
      <Profiler key={c.id} id={String(c.id)} onRender={count}>
        <CardItem card={c} compact density="standard" customFieldDefinitions={DEFS} />
      </Profiler>
    ))}</>)
    expect(observers).toHaveLength(1)
    expect(observers[0].els).toHaveLength(N)
    const commitsDuring = (w: number) => { commits.clear(); resize(w); return cards.map((c) => commits.get(c.id) ?? 0) }
    // The first delivery at the mount width: no commit at all.
    expect(commitsDuring(600)).toEqual(Array(N).fill(0))
    // A resize that changes the plan (value 2 drops): exactly one commit per card.
    expect(commitsDuring(260)).toEqual(Array(N).fill(1))
    // A resize that leaves the plan as it was: no commit.
    expect(commitsDuring(258)).toEqual(Array(N).fill(0))
    // Back out: one commit each again, and still one observer.
    expect(commitsDuring(600)).toEqual(Array(N).fill(1))
    expect(observers).toHaveLength(1)
  })

  // An overdue card inside its aging warning window: the hollow warning rung is not a signal (only the stale rungs
  // are), so it is one signal and keeps both values, as Compact draws only its flag.
  it('320 px, Overdue inside the aging warning window: one signal, both values stay', () => {
    stubPointer(false)
    ROW_W = 302
    const WARNING = new Date(Date.now() - 10 * 86_400_000).toISOString() // 10 of 14 days: the warning rung
    const { unmount } = render(<CardItem card={twoValues({ last_moved_at: WARNING })} compact density="standard" customFieldDefinitions={DEFS} />)
    // The stage is the warning rung: its hollow meter is drawn, with no word.
    expect(screen.getByTestId('card-compact-signal-glyph')).toBeInTheDocument()
    expect(screen.queryByTestId('card-compact-signal-word')).toBeNull()
    unmount()
    render(<CardItem card={twoValues({ due_date: PAST, last_moved_at: WARNING })} compact density="standard" customFieldDefinitions={DEFS} />)
    expect(hidden('card-compact-signal-word')).toBe(true)
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(false)
  })

  // Owner ruling on #3317: on a coarse pointer the Reassign word outranks the values (a bare ⇄ is unexplained on
  // touch), so the two-values guarantee is for fine pointers only. A 344 px Standard touch card keeps one value.
  it('touch, 344 px Standard, Reassign only: the Reassign word stays and only one value fits beside it', () => {
    const card = twoValues()
    const at = (coarse: boolean) => {
      stubPointer(coarse)
      ROW_W = 326
      return render(<NeedsReassignmentContext.Provider value={new Map([[card.id, 'no_access' as const]])}><CardItem card={card} compact density="standard" customFieldDefinitions={DEFS} /></NeedsReassignmentContext.Provider>)
    }
    const touch = at(true)
    expect(hidden('card-needs-reassignment')).toBe(false)
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(true)
    expect(screen.getByTestId('card-compact-more')).toHaveTextContent('+1')
    touch.unmount()
    // The same card at a fine pointer keeps both values: the Reassign word gives way to ⇄ first.
    at(false)
    expect(hidden('card-needs-reassignment')).toBe(true)
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(false)
  })
})

// The edit path (#3316 via an edit): a value, choice or label name that changes re-renders the card, and the row must
// re-measure then, not at the next resize. Widths follow the drawn text here: a longer text is a wider item.
describe('Compact row re-measures when what it draws changes (#3317)', () => {
  const realMatchMedia = window.matchMedia
  const realRO = globalThis.ResizeObserver
  const realWidths = { ...WIDTHS }
  let measures = 0
  beforeEach(() => {
    observers.length = 0
    measures = 0
    resetSharedResizeObserverForTests()
    globalThis.ResizeObserver = FakeRO as unknown as typeof ResizeObserver
    stubPointer(false)
    ROW_W = 280
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) {
      const id = this.dataset.dropId
      return id ? WIDTHS[id] ?? 0 : this.dataset.dropFixed !== undefined ? 18 : 0
    })
    vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) {
      return this.dataset.testid === 'card-compact-row' ? ROW_W : 0
    })
    const realGCS = window.getComputedStyle.bind(window)
    // One `getComputedStyle` on the row per measure: the count of measures.
    vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element, pseudo?: string | null) => {
      if ((el as HTMLElement).dataset?.testid === 'card-compact-row') measures += 1
      return realGCS(el, pseudo)
    })
  })
  afterEach(() => {
    vi.restoreAllMocks()
    Object.assign(WIDTHS, realWidths)
    window.matchMedia = realMatchMedia
    globalThis.ResizeObserver = realRO
    resetSharedResizeObserverForTests()
  })
  const hidden = (id: string) => screen.getByTestId(id).className.includes('order-[10]')
  // A plain card (no signal, moved just now): value 1 and value 2 fit at 280 px (120 floor + owner + 36 + 56 + gaps = 248).
  const plain = (extra: Partial<Card>) => makeCard({ last_moved_at: new Date().toISOString(), ...extra })
  const commits = { n: 0 }
  const tree = (card: Card) => (
    <Profiler id="card" onRender={() => { commits.n += 1 }}>
      <CardItem card={card} compact density="standard" customFieldDefinitions={DEFS} />
    </Profiler>
  )

  it('a pinned choice that changes ("Commit" -> "Best case") re-measures and the plan updates', () => {
    const card = plain({ labels: LABELS.slice(0, 1), custom_field_values: [{ field_definition: 2, value: 'Commit' }] as Card['custom_field_values'] })
    const { rerender } = render(tree(card))
    expect(hidden('card-compact-v1')).toBe(false)
    expect(hidden('card-compact-v2')).toBe(false)
    const before = measures
    WIDTHS.v1 = 80 // "Best case" is wider than "Commit": 120 + 24 + 86 + 62 = 292 > 280
    rerender(tree({ ...card, custom_field_values: [{ field_definition: 2, value: 'Best case' }] as Card['custom_field_values'] }))
    expect(screen.getByTestId('card-compact-v1')).toHaveTextContent('Best case')
    expect(measures).toBe(before + 1)
    expect(hidden('card-compact-v2')).toBe(true)
    expect(screen.getByTestId('card-compact-more')).toHaveTextContent('+1')
  })

  it('a renamed label re-measures and the plan updates', () => {
    const card = plain({ labels: LABELS.slice(0, 2) })
    const { rerender } = render(tree(card))
    expect(hidden('card-compact-v2')).toBe(false)
    const before = measures
    WIDTHS.v1 = 80
    rerender(tree({ ...card, labels: [{ ...LABELS[0], name: 'Enterprise strategic' }, LABELS[1]] }))
    expect(measures).toBe(before + 1)
    expect(hidden('card-compact-v2')).toBe(true)
  })

  it('a re-render that draws the same text (a label recolored) does not re-measure, and a re-measure that changes nothing commits nothing more', () => {
    const card = plain({ labels: LABELS.slice(0, 2) })
    const { rerender } = render(tree(card))
    // Settle the card's own first-update work (not the row's: no measure runs) before counting.
    rerender(tree({ ...card, labels: [{ ...LABELS[0], color: '#111111' }, LABELS[1]] }))
    const before = measures
    commits.n = 0
    rerender(tree({ ...card, labels: [{ ...LABELS[0], color: '#000000' }, LABELS[1]] }))
    expect(screen.getAllByTestId('card-label-dot')[0]).toHaveStyle({ backgroundColor: '#000000' })
    // No measure, so the row sets no state: one commit, the re-render itself.
    expect(measures).toBe(before)
    expect(commits.n).toBe(1)
    // New text at the same width: one measure, the same plan, and still one commit.
    commits.n = 0
    rerender(tree({ ...card, labels: [{ ...LABELS[0], color: '#000000' }, { ...LABELS[1], name: 'Renewals' }] }))
    expect(measures).toBe(before + 1)
    expect(hidden('card-compact-v2')).toBe(false)
    expect(commits.n).toBe(1)
  })
})

describe('Compact drag and hover states (#3317 state matrix)', () => {
  afterEach(() => { dnd.dragging = false })
  const face = () => screen.getByTestId('card-compact-row').closest('[data-card-id]') as HTMLElement

  it('dragging: the source is a dashed border-line-boundary slot that shows only the title, never faded', () => {
    dnd.dragging = true
    renderDeal(fullDeal())
    expect(face().className).toContain('!border-dashed')
    expect(face().className).toContain('!border-line-boundary')
    expect(face().className).not.toContain('opacity-25')
    const row = screen.getByTestId('card-compact-row')
    expect(row).toHaveAttribute('data-drag-source')
    // Every slot but the title (the only <p>) is invisible; the title keeps its place.
    expect(row.className).toContain('[&>:not(p)]:invisible')
    expect(row.querySelector(':scope > p')).toHaveTextContent('Mumbai logistics renewal')
  })

  it('the drag copy (overlay) is the only Compact state with a shadow, and is not a dashed slot', () => {
    dnd.dragging = true
    render(<CardItem card={fullDeal()} compact density="standard" customFieldDefinitions={DEFS} overlay />)
    const copy = screen.getByTestId('card-compact-row').parentElement!.closest('.group') as HTMLElement
    expect(copy.className).toMatch(/shadow-2xl/)
    expect(copy.className).not.toContain('!border-dashed')
    expect(screen.getByTestId('card-compact-row')).not.toHaveAttribute('data-drag-source')
  })

  it('at rest a Compact card has no shadow, and an expanded drag source keeps the #2276 fade', () => {
    renderDeal(fullDeal())
    expect(face().style.boxShadow).not.toContain('--card-shadow')
    expect(screen.getByTestId('card-compact-row')).not.toHaveAttribute('data-drag-source')
    dnd.dragging = true
    const { container } = render(<CardItem card={{ ...fullDeal(), id: 8 }} density="standard" customFieldDefinitions={DEFS} />)
    const expanded = container.querySelector('[data-card-id="8"]') as HTMLElement
    expect(expanded.className).toContain('opacity-25')
    expect(expanded.className).not.toContain('!border-dashed')
  })

  it('hover ⋯ (24 px, surface backing) sits left of the owner, centered on the row, and is absolute (no title reflow)', () => {
    renderDeal(fullDeal(), { onOpenMenu: vi.fn(), canEdit: true })
    const more = screen.getByTestId('card-more-actions')
    expect(more.className).toMatch(/(^|\s)absolute(\s|$)/)
    expect(more.className).toContain('right-8')
    expect(more.className).toContain('top-1/2')
    expect(more.className).not.toContain('right-0.5')
    expect(more.className).toMatch(/(^|\s)w-6 h-6(\s|$)/)
    expect(more.firstElementChild!.className).toContain('bg-surface-hover')
    // It is outside the row, so showing it cannot move the title.
    expect(screen.getByTestId('card-compact-row').contains(more)).toBe(false)
  })
})
