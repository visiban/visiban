import { useState } from 'react'
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardSettingsFieldsTab from '../components/Board/BoardSettingsFieldsTab'
import BoardSettingsSwimlaneFieldsTab from '../components/Board/BoardSettingsSwimlaneFieldsTab'
import { LaneTierDetails } from '../components/Board/LaneFieldGrid'
import SummaryWidgetTable from '../components/Board/SummaryWidgetTable'
import SwimlaneFieldEditRow from '../components/Board/SwimlaneFieldEditRow'
import ThresholdFields from '../components/Board/ThresholdFields'
import CardItem from '../components/Card/CardItem'
import CardKeyFacts from '../components/Card/CardKeyFacts'
import CardPeekPopover from '../components/Card/CardPeekPopover'
import CustomFieldEditRow from '../components/Card/CustomFieldEditRow'
import CustomFieldValueDisplay from '../components/Card/CustomFieldValueDisplay'
import type { BoardFull, Card, ComputedValueDefinition, ComputedValueResult, CustomFieldDefinition, FieldDefinitionShape, SwimlaneCustomFieldDefinition } from '../types'
import * as boardsApi from '../api/boards'
import { buildKeyFacts } from '../utils/cardKeyFacts'
import {
  EMPTY_THRESHOLD_DRAFT, thresholdCrossing, thresholdDraftError, thresholdDraftFrom, thresholdPayload, thresholdPhrase,
  withThresholdDirection, type ThresholdDraft,
} from '../utils/customFieldValue'

// #2219: "Low or high" bands on number fields and fixed-date thresholds on date fields.

vi.mock('@dnd-kit/core', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@dnd-kit/core')>()),
  useDraggable: () => ({ attributes: {}, listeners: {}, setNodeRef: vi.fn(), isDragging: false }),
}))

const ALL_OFF = {
  threshold_direction: '' as const, threshold_warn: null, threshold_alert: null, threshold_warn_days: null, threshold_alert_days: null,
  threshold_low_alert: null, threshold_low_warn: null, threshold_high_warn: null, threshold_high_alert: null,
  threshold_warn_date: null, threshold_alert_date: null,
}

function makeDef(o: Partial<CustomFieldDefinition> = {}): CustomFieldDefinition {
  return {
    id: 1, uid: 'cfuid0002219', name: 'Margin', field_type: 'number', choices: [], position: 0, show_on_card: true, is_required: false,
    help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, number_style: 'plain', choice_colors: {},
    ...ALL_OFF, created_at: '2026-01-01T00:00:00Z', ...o,
  }
}
const band = (o: Partial<CustomFieldDefinition> = {}) => makeDef({
  threshold_direction: 'band', threshold_low_alert: 5, threshold_low_warn: 10, threshold_high_warn: 80, threshold_high_alert: 90, ...o,
})
const fixed = (o: Partial<CustomFieldDefinition> = {}) => makeDef({
  name: 'Renewal', field_type: 'date', threshold_direction: 'above', threshold_warn_date: '2027-03-01', threshold_alert_date: '2027-03-31', ...o,
})

const NOW = new Date('2026-03-10T12:00:00Z')
const cross = (def: FieldDefinitionShape, raw: string, now = NOW, tz = 'UTC') => thresholdCrossing(def, raw, now, tz)
const NONE = { level: 'none', side: null }

describe('thresholdCrossing', () => {
  it.each([
    ['4.99', 'alert', 'below'], ['5', 'alert', 'below'], ['5.01', 'warn', 'below'], ['10', 'warn', 'below'],
    ['10.01', 'none', null], ['45', 'none', null], ['79.99', 'none', null],
    ['80', 'warn', 'above'], ['89.99', 'warn', 'above'], ['90', 'alert', 'above'], ['1e6', 'alert', 'above'],
    ['', 'none', null], ['lots', 'none', null],
  ])('band 5 / 10 / 80 / 90: %s is %s on side %s', (raw, level, side) => {
    expect(cross(band(), raw)).toEqual({ level, side })
  })

  it('accepts one bound per side, and a band holding zero', () => {
    const def = band({ threshold_low_alert: null, threshold_low_warn: 0, threshold_high_warn: null, threshold_high_alert: 1 })
    expect(cross(def, '0')).toEqual({ level: 'warn', side: 'below' })
    expect(cross(def, '-50')).toEqual({ level: 'warn', side: 'below' })
    expect(cross(def, '0.5')).toEqual(NONE)
    expect(cross(def, '1')).toEqual({ level: 'alert', side: 'above' })
  })

  it.each([
    ['above', '2027-02-28', 'none'], ['above', '2027-03-01', 'warn'], ['above', '2027-03-30', 'warn'], ['above', '2027-03-31', 'alert'], ['above', '2028-01-01', 'alert'],
    ['below', '2027-04-01', 'none'], ['below', '2027-03-31', 'warn'], ['below', '2027-03-02', 'warn'], ['below', '2027-03-01', 'alert'], ['below', '2020-01-01', 'alert'],
  ] as const)('fixed date, %s: %s is %s', (side, raw, level) => {
    const def = side === 'above' ? fixed() : fixed({ threshold_direction: 'below', threshold_warn_date: '2027-03-31', threshold_alert_date: '2027-03-01' })
    expect(cross(def, raw)).toEqual(level === 'none' ? NONE : { level, side })
  })

  it('a fixed date gives the same result whatever the time and timezone', () => {
    for (const raw of ['2027-02-28', '2027-03-01', '2027-03-31']) {
      const results = [NOW, new Date('2027-03-30T23:30:00Z'), new Date('2030-01-01T00:00:00Z')]
        .flatMap((now) => ['UTC', 'Pacific/Auckland', 'America/Los_Angeles', ''].map((tz) => cross(fixed(), raw, now, tz)))
      expect(new Set(results.map((r) => `${r.level} ${r.side}`)).size).toBe(1)
    }
  })

  it('gives no mark for a direction it does not know, whatever values come with it', () => {
    const everything = { threshold_warn: 1, threshold_alert: 2, threshold_warn_days: 1, threshold_alert_days: 2 }
    const unknown = { threshold_direction: 'outside' } as unknown as Partial<CustomFieldDefinition>
    for (const raw of ['-100', '7', '1000']) expect(cross(band({ ...everything, ...unknown }), raw)).toEqual(NONE)
    for (const raw of ['2000-01-01', '2027-03-31']) expect(cross(fixed({ ...everything, ...unknown }), raw)).toEqual(NONE)
  })

  it('ignores a band on a date field, leftover values with the direction off, and an impossible stored date', () => {
    expect(cross(fixed({ threshold_direction: 'band' }), '2027-03-31')).toEqual(NONE)
    expect(cross(band({ threshold_direction: '' }), '1')).toEqual(NONE)
    expect(cross(fixed({ threshold_warn_date: null, threshold_alert_date: '2027-02-30' }), '2028-01-01')).toEqual(NONE)
  })

  it('relative days win over dates left beside them by an old server', () => {
    const def = fixed({ threshold_direction: 'below', threshold_alert_days: 0 })
    expect(cross(def, '2026-03-11')).toEqual(NONE)
    expect(thresholdPhrase(def, cross(def, '2026-03-10'), 'YYYY-MM-DD')).toBe('Alert: today or earlier')
  })
})

describe('thresholdPhrase', () => {
  it('words a band by the side crossed, in the field\'s number format', () => {
    const say = (raw: string, def = band()) => thresholdPhrase(def, cross(def, raw), 'MM/DD/YYYY')
    expect(['5', '10', '50', '80', '90'].map((r) => say(r))).toEqual([
      'Alert: at or below 5', 'Warning: at or below 10', '', 'Warning: at or above 80', 'Alert: at or above 90',
    ])
    expect(say('9000', band({ number_prefix: '$', threshold_high_warn: 1000, threshold_high_alert: 9000 }))).toBe('Alert: at or above $9,000')
  })

  it('words a fixed date in the viewer\'s format', () => {
    const at = (def: CustomFieldDefinition, raw: string, format: string) => thresholdPhrase(def, cross(def, raw), format)
    expect(at(fixed(), '2027-04-01', 'MM/DD/YYYY')).toBe('Alert: on or after 03/31/2027')
    expect(at(fixed(), '2027-04-01', 'DD/MM/YYYY')).toBe('Alert: on or after 31/03/2027')
    expect(at(fixed(), '2027-03-01', 'YYYY-MM-DD')).toBe('Warning: on or after 2027-03-01')
    expect(at(fixed({ threshold_direction: 'below' }), '2027-03-01', 'YYYY-MM-DD')).toBe('Alert: on or before 2027-03-31')
  })
})

/**
 * Frozen copy of the evaluator as it shipped in 1.3.0-beta.1, before #2219. Tabs left open and older
 * clients still run it against the new definitions. Do not "fix" it or import the live code here.
 */
function shippedThresholdLevel(def: CustomFieldDefinition, rawValue: string, todayMs: number): 'none' | 'warn' | 'alert' {
  const direction = def.threshold_direction ?? ''
  if (direction === '') return 'none'
  const [warn, alert] = def.field_type === 'number' ? [def.threshold_warn ?? null, def.threshold_alert ?? null]
    : def.field_type === 'date' ? [def.threshold_warn_days ?? null, def.threshold_alert_days ?? null] : [null, null]
  if (warn === null && alert === null) return 'none'
  const measure = def.field_type === 'number' ? Number(rawValue) : (Date.parse(rawValue) - todayMs) / 86_400_000
  if (!Number.isFinite(measure)) return 'none'
  const reached = (t: number | null) => t !== null && (direction === 'above' ? measure >= t : measure <= t)
  if (reached(alert)) return 'alert'
  if (reached(warn)) return 'warn'
  return 'none'
}

describe('an older client reading the new shapes', () => {
  const today = Date.parse('2026-03-10')
  // What the settings form sends, so the promise holds for what is really stored.
  const saved = (type: 'number' | 'date', draft: ThresholdDraft) => makeDef({ field_type: type, ...thresholdPayload(type, draft) })

  it('marks nothing on a band or a fixed-date field', () => {
    const bandDef = saved('number', thresholdDraftFrom(band()))
    for (const raw of ['-1', '5', '10', '50', '80', '90', '1000']) expect(shippedThresholdLevel(bandDef, raw, today)).toBe('none')
    for (const direction of ['above', 'below'] as const) {
      const draft = { ...EMPTY_THRESHOLD_DRAFT, direction, shape: direction, basis: 'date' as const, warnDate: '2027-03-01' }
      for (const raw of ['2020-01-01', '2026-03-10', '2027-03-01', '2030-01-01']) expect(shippedThresholdLevel(saved('date', draft), raw, today)).toBe('none')
    }
  })

  it('still marks the original shapes (the control: the copy can return a mark)', () => {
    expect(shippedThresholdLevel(makeDef({ threshold_direction: 'above', threshold_alert: 10 }), '10', today)).toBe('alert')
    expect(shippedThresholdLevel(makeDef({ field_type: 'date', threshold_direction: 'below', threshold_warn_days: 0 }), '2026-03-10', today)).toBe('warn')
  })
})

describe('chevron side and words on every surface', () => {
  function makeCard(value: string): Card {
    return {
      id: 1, uid: 'carduid00001', version: 1, column: 1, swimlane: null, title: 'Card', description: '', assignee: null, due_date: null, weight: null,
      priority: 'none', position: 0, labels: [], is_archived: false, pr_url: '', checklist_total: 0, checklist_completed: 0, blocked_by_count: 0,
      is_stale: false, attachment_count: 0, comment_count: 0, last_moved_at: null, created_by: 1, created_at: '', updated_at: '',
      custom_field_values: [{ field_definition: 1, value }],
    } as unknown as Card
  }
  const rect = { top: 100, left: 50, bottom: 160, right: 250, width: 200, height: 60, x: 50, y: 100, toJSON: () => {} } as DOMRect
  const DATE = { userDateFormat: 'DD/MM/YYYY', userTimezone: 'UTC' }
  const keyFact = (def: CustomFieldDefinition, value: string) => {
    const board = { columns: [{ id: 1, name: 'Doing' }], swimlanes: [], members: [], custom_field_definitions: [def] } as unknown as BoardFull
    return buildKeyFacts({ card: makeCard(value), board, ...DATE }).filter((f) => f.key === 'field-1')
  }
  const surfaces: [string, (def: CustomFieldDefinition, value: string) => React.ReactElement, boolean][] = [
    ['card chip', (d, v) => <CardItem card={makeCard(v)} customFieldDefinitions={[d]} {...DATE} />, true],
    ['peek, pinned field', (d, v) => <CardPeekPopover card={makeCard(v)} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} customFieldDefinitions={[d]} {...DATE} />, true],
    ['peek, other field', (d, v) => <CardPeekPopover card={makeCard(v)} anchorRect={rect} onMouseEnter={() => {}} onMouseLeave={() => {}} customFieldDefinitions={[{ ...d, show_on_card: false }]} {...DATE} />, false],
    ['card key facts', (d, v) => <CardKeyFacts facts={keyFact(d, v)} onJump={vi.fn()} />, true],
    ['card detail note', (d, v) => <CustomFieldEditRow definition={d} value={v} disabled onSave={vi.fn()} {...DATE} />, true],
    ['Edit swimlane note', (d, v) => <SwimlaneFieldEditRow definition={d as unknown as SwimlaneCustomFieldDefinition} value={v} onChange={vi.fn()} {...DATE} />, true],
    ['lane band', (d, v) => <CustomFieldValueDisplay definition={d} value={v} variant="band" singleLine {...DATE} />, true],
    ['lane details', (d, v) => <LaneTierDetails id="x" laneColor="" tiers={{ band: [], details: [{ def: d as unknown as SwimlaneCustomFieldDefinition, value: v }], hidden: [] }} {...DATE} />, true],
  ]

  it.each(surfaces)('%s', (_name, show, drawsMark) => {
    const cases: [CustomFieldDefinition, string, string, boolean][] = [
      [band(), '5', 'Alert: at or below 5', true],
      [band(), '10', 'Warning: at or below 10', true],
      [band(), '80', 'Warning: at or above 80', false],
      [band(), '90', 'Alert: at or above 90', false],
      [fixed(), '2027-04-02', 'Alert: on or after 31/03/2027', false],
      [fixed({ threshold_direction: 'below', threshold_warn_date: null }), '2027-03-02', 'Alert: on or before 31/03/2027', true],
    ]
    for (const [def, value, phrase, pointsLeft] of cases) {
      const { container, unmount } = render(show(def, value))
      // Words reach a screen reader through the text, or through the key fact button's own name.
      const spoken = document.body.textContent + Array.from(document.querySelectorAll('[aria-label]'), (e) => e.getAttribute('aria-label')).join(' ')
      expect(spoken).toContain(phrase)
      const mark = (container.querySelector('svg[data-threshold-mark]') ?? document.querySelector('svg[data-threshold-mark]'))
      if (drawsMark) {
        expect(mark).toHaveAttribute('data-threshold-mark', phrase.startsWith('Alert') ? 'alert' : 'warn')
        expect(mark!.querySelector('g')!.hasAttribute('transform')).toBe(pointsLeft)
      } else expect(mark).toBeNull()
      unmount()
    }
    const { unmount } = render(show(band(), '50'))
    expect(document.querySelector('svg[data-threshold-mark]')).toBeNull()
    expect(document.body.textContent).not.toMatch(/Alert:|Warning:/)
    unmount()
  })

  it('Summary widget lowest and highest', () => {
    const board = { columns: [{ id: 1, name: 'A' }, { id: 2, name: 'B' }, { id: 3, name: 'C' }], swimlanes: [], custom_field_definitions: [band()] } as unknown as BoardFull
    const group = (id: number, value: number) => ({ kind: 'column', id, choice: null, value, cards: 1, without_number: 0 })
    const result = { groups: [group(1, 5), group(2, 50), group(3, 90)] } as unknown as ComputedValueResult
    for (const aggregate of ['min', 'max']) {
      const definition = { id: 1, label: 'Margin', aggregate, field: 1, group_by: 'column', group_field: null, filter_mode: 'follow' } as unknown as ComputedValueDefinition
      const { unmount } = render(<SummaryWidgetTable board={board} definition={definition} result={result} filterActive={false} filterUnavailable={false} changed={new Set()} isAdmin={false} onEdit={vi.fn()} />)
      const cells = screen.getAllByRole('row').slice(1, 4).map((r) => within(r).getAllByRole('cell')[0])
      expect(cells[0]).toHaveTextContent('5, Alert: at or below 5')
      expect(cells[0].querySelector('svg g')).toHaveAttribute('transform')
      expect(cells[1].querySelector('svg')).toBeNull()
      expect(cells[2]).toHaveTextContent('90, Alert: at or above 90')
      expect(cells[2].querySelector('svg g')).not.toHaveAttribute('transform')
      unmount()
    }
  })
})

const draft = (o: Partial<ThresholdDraft>): ThresholdDraft => ({ ...EMPTY_THRESHOLD_DRAFT, ...(o.direction ? { shape: o.direction } : {}), ...o })

describe('switching direction keeps what was typed', () => {
  it('offers the pair as the matching side of an empty band', () => {
    expect(withThresholdDirection(draft({ direction: 'above', warn: '80', alert: '90' }), 'band'))
      .toEqual(draft({ direction: 'band', warn: '80', alert: '90', highWarn: '80', highAlert: '90' }))
    expect(withThresholdDirection(draft({ direction: 'below', warn: '10', alert: '5' }), 'band'))
      .toEqual(draft({ direction: 'band', warn: '10', alert: '5', lowWarn: '10', lowAlert: '5' }))
  })

  it('never overwrites a band side that has a value', () => {
    const above = draft({ direction: 'above', warn: '1', alert: '2', highAlert: '90' })
    expect(withThresholdDirection(above, 'band')).toMatchObject({ highWarn: '', highAlert: '90' })
    const below = draft({ direction: 'below', warn: '1', alert: '2', lowWarn: '10' })
    expect(withThresholdDirection(below, 'band')).toMatchObject({ lowWarn: '10', lowAlert: '' })
  })

  it('leaving a band takes the chosen side, or keeps the pair when that side is empty', () => {
    const full = draft({ direction: 'band', warn: '1', alert: '2', lowAlert: '5', lowWarn: '10', highWarn: '80', highAlert: '90' })
    expect(withThresholdDirection(full, 'above')).toMatchObject({ direction: 'above', shape: 'above', warn: '80', alert: '90', lowAlert: '5' })
    expect(withThresholdDirection(full, 'below')).toMatchObject({ direction: 'below', shape: 'below', warn: '10', alert: '5', highAlert: '90' })
    const lowOnly = draft({ direction: 'band', warn: '1', alert: '2', lowAlert: '5' })
    expect(withThresholdDirection(lowOnly, 'above')).toMatchObject({ warn: '1', alert: '2' })
  })

  it('Off changes nothing but the direction, and Above and Below share the pair', () => {
    const d = draft({ direction: 'band', lowAlert: '5', highAlert: '90' })
    expect(withThresholdDirection(d, '')).toEqual({ ...d, direction: '' })
    expect(withThresholdDirection(withThresholdDirection(d, ''), 'band')).toEqual(d)
    expect(withThresholdDirection(draft({ direction: 'above', warn: '3' }), 'below')).toEqual(draft({ direction: 'below', warn: '3' }))
  })
})

describe('draft errors', () => {
  const B = { direction: 'band' as const }
  const F = { direction: 'above' as const, basis: 'date' as const }
  it.each<[string, boolean, Partial<ThresholdDraft>, string, string[]]>([
    ['bad number, before any order check', false, { ...B, lowAlert: '1e999', lowWarn: '3', highWarn: '2', highAlert: '1e16' }, 'Enter a number.', ['lowAlert', 'highAlert']],
    ['bad days', true, { direction: 'above', warn: '1.5', alert: '3651' }, 'Enter whole days from -3650 to 3650.', ['warn', 'alert']],
    ['partial year', true, { ...F, warnDate: '2027-01-01', alertDate: '0002-01-01' }, 'Enter a full date.', ['alertDate']],
    ['one-sided, both empty', false, { direction: 'below' }, 'Enter a warning or an alert threshold.', ['warn']],
    ['fixed date, both empty', true, F, 'Enter a warning or an alert threshold.', ['warnDate']],
    ['band, both sides empty', false, B, 'Enter at least one low and one high threshold.', ['lowAlert', 'highAlert']],
    ['no low', false, { ...B, highWarn: '1' }, 'Enter a low threshold, or choose Above.', ['lowAlert']],
    ['no high', false, { ...B, lowWarn: '1' }, 'Enter a high threshold, or choose Below.', ['highAlert']],
    ['low order, equal', false, { ...B, lowAlert: '5', lowWarn: '5', highWarn: '9' }, 'The low alert must be below the low warning.', ['lowAlert']],
    ['high order, equal', false, { ...B, lowWarn: '1', highWarn: '9', highAlert: '9' }, 'The high alert must be above the high warning.', ['highAlert']],
    ['sides cross, warnings', false, { ...B, lowAlert: '1', lowWarn: '9', highWarn: '9', highAlert: '10' }, 'Low thresholds must be below high thresholds.', ['lowWarn', 'highWarn']],
    ['sides cross, alerts only', false, { ...B, lowAlert: '10', highAlert: '9' }, 'Low thresholds must be below high thresholds.', ['lowAlert', 'highAlert']],
    ['days order', true, { direction: 'above', warn: '3', alert: '3' }, 'The alert threshold must be above the warning threshold.', ['alert']],
    ['fixed, on or after', true, { ...F, warnDate: '2027-01-02', alertDate: '2027-01-02' }, 'The alert date must be after the warning date.', ['alertDate']],
    ['fixed, on or before', true, { ...F, direction: 'below', warnDate: '2027-01-02', alertDate: '2027-01-03' }, 'The alert date must be before the warning date.', ['alertDate']],
  ])('%s', (_name, isDate, over, message, inputs) => {
    const d = draft(over)
    expect(thresholdDraftError(isDate, d)).toMatchObject({ message, inputs })
    expect(thresholdPayload(isDate ? 'date' : 'number', d)).toBeNull()
    // The same message on screen, and only the named inputs marked.
    const { container } = render(<ThresholdFields isDate={isDate} draft={d} onChange={() => {}} shownOn="cards" userDateFormat="MM/DD/YYYY" />)
    expect(screen.getByRole('alert')).toHaveTextContent(message)
    expect(container.querySelectorAll('[aria-invalid="true"]')).toHaveLength(inputs.length)
    // The legend stays in the layout, so the help slot keeps its height.
    expect(screen.getByTestId('threshold-legend')).toHaveClass('invisible')
  })

  it('marks the input the message is about', () => {
    render(<ThresholdFields isDate={false} draft={draft({ ...B, highWarn: '1' })} onChange={() => {}} shownOn="cards" userDateFormat="MM/DD/YYYY" />)
    expect(screen.getByLabelText('Alert at or below')).toHaveAttribute('aria-invalid', 'true')
    expect(screen.getByLabelText('Alert at or above')).not.toHaveAttribute('aria-invalid')
  })

  it('accepts a band with one bound per side and a single fixed date', () => {
    expect(thresholdDraftError(false, draft({ ...B, lowAlert: '-5', highWarn: '0' }))).toBeNull()
    expect(thresholdDraftError(true, draft({ ...F, alertDate: '2027-01-01' }))).toBeNull()
    expect(thresholdDraftError(true, draft({ ...F, direction: 'below', warnDate: '2027-02-01', alertDate: '2027-01-31' }))).toBeNull()
  })
})

describe('payload', () => {
  // Every slot filled: a save must send the chosen shape and null for the rest.
  const full = { warn: '1', alert: '2', lowAlert: '5', lowWarn: '10', highWarn: '80', highAlert: '90', warnDate: '2027-03-01', alertDate: '2027-03-31' }
  it.each<[string, string, Partial<ThresholdDraft>, object]>([
    ['band', 'number', { direction: 'band' }, { threshold_direction: 'band', threshold_low_alert: 5, threshold_low_warn: 10, threshold_high_warn: 80, threshold_high_alert: 90 }],
    ['one-sided number', 'number', { direction: 'above' }, { threshold_direction: 'above', threshold_warn: 1, threshold_alert: 2 }],
    ['days', 'date', { direction: 'above' }, { threshold_direction: 'above', threshold_warn_days: 1, threshold_alert_days: 2 }],
    ['fixed date', 'date', { direction: 'above', basis: 'date' }, { threshold_direction: 'above', threshold_warn_date: '2027-03-01', threshold_alert_date: '2027-03-31' }],
    ['off, number', 'number', { direction: '', shape: 'band' }, {}],
    ['off, date', 'date', { direction: '', basis: 'date' }, {}],
  ])('%s sends its own values and an explicit null for every other key', (_name, type, over, values) => {
    expect(thresholdPayload(type, draft({ ...full, ...over }))).toEqual({ ...ALL_OFF, ...values })
  })

  it('round-trips a stored band and a stored fixed date', () => {
    const keys = (d: CustomFieldDefinition) => Object.fromEntries(Object.keys(ALL_OFF).map((k) => [k, d[k as keyof typeof ALL_OFF]]))
    for (const d of [band(), band({ threshold_low_alert: null }), fixed(), fixed({ threshold_direction: 'below', threshold_alert_date: null })]) {
      expect(thresholdPayload(d.field_type, thresholdDraftFrom(d))).toEqual(keys(d))
    }
  })
})

describe('ThresholdFields', () => {
  function Form({ isDate = false, initial = {}, shownOn = 'cards' as const }: { isDate?: boolean; initial?: Partial<ThresholdDraft>; shownOn?: 'cards' | 'swimlanes' }) {
    const [d, setD] = useState(draft(initial))
    return <ThresholdFields isDate={isDate} draft={d} onChange={setD} shownOn={shownOn} userDateFormat="DD/MM/YYYY" />
  }
  const radio = (name: string) => screen.getByRole('radio', { name })
  const legend = () => screen.getByTestId('threshold-legend')
  const flips = () => Array.from(legend().querySelectorAll('svg'), (s) => `${s.getAttribute('data-threshold-mark')}${s.querySelector('g')!.hasAttribute('transform') ? '<' : '>'}`)

  it('offers Low or high on numbers only, and lays the bounds out in number-line order', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<Form />)
    await user.click(radio('Low or high'))
    expect(within(screen.getByRole('group', { name: 'Low values' })).getAllByRole('spinbutton').map((e) => (e as HTMLInputElement).labels![0].textContent)).toEqual(['Alert at or below', 'Warn at or below'])
    expect(within(screen.getByRole('group', { name: 'High values' })).getAllByRole('spinbutton').map((e) => (e as HTMLInputElement).labels![0].textContent)).toEqual(['Warn at or above', 'Alert at or above'])
    expect(flips()).toEqual(['warn<', 'warn>', 'alert<', 'alert>'])
    expect(legend()).toHaveTextContent('warning, alert, shown in bold on cards. Chevrons point left for low values and right for high values.')
    unmount()
    render(<Form isDate />)
    expect(screen.queryByRole('radio', { name: 'Low or high' })).toBeNull()
  })

  it('Off keeps the layout, disabled, and gives the typed values back', async () => {
    const user = userEvent.setup()
    render(<Form initial={{ direction: 'above', warn: '80', alert: '90' }} />)
    await user.click(radio('Low or high'))
    expect(screen.getByLabelText('Warn at or above')).toHaveValue(80)
    await user.type(screen.getByLabelText('Alert at or below'), '5')
    await user.click(radio('Off'))
    expect(screen.getByLabelText('Alert at or below')).toBeDisabled()
    expect(screen.getByLabelText('Alert at or below')).toHaveValue(5)
    await user.click(radio('Below'))
    expect(screen.getByLabelText('Alert at')).toHaveValue(5)
  })

  it('switches a date field between days and fixed dates, each keeping its own text', async () => {
    const user = userEvent.setup()
    render(<Form isDate shownOn="swimlanes" />)
    const basis = () => screen.getByRole('group', { name: 'Compare with' })
    expect(basis()).toBeDisabled()
    await user.click(radio('On or after'))
    expect(radio('Days from today')).toBeChecked()
    await user.type(screen.getByLabelText('Warn at (days from today)'), '7')
    await user.click(radio('Fixed date'))
    const warn = screen.getByLabelText('Warn on or after')
    expect(warn).toHaveValue('')
    // Empty: the viewer's own format is the placeholder.
    expect(screen.getAllByText('dd/mm/yyyy')).toHaveLength(2)
    fireEvent.change(warn, { target: { value: '2027-03-01' } })
    expect(screen.getByText('01/03/2027')).toBeInTheDocument()
    expect(flips()).toEqual(['warn>', 'alert>'])
    expect(legend()).toHaveTextContent("shown in bold on swimlanes. Compares each swimlane's date with the dates set here, not with today.")
    await user.click(radio('On or before'))
    expect(screen.getByLabelText('Warn on or before')).toHaveValue('2027-03-01')
    expect(flips()).toEqual(['warn<', 'alert<'])
    await user.click(radio('Days from today'))
    expect(screen.getByLabelText('Warn at (days from today)')).toHaveValue(7)
  })

  it('clears a date and returns focus to its input; Off disables the date and hides the clear button', async () => {
    const user = userEvent.setup()
    render(<Form isDate initial={{ direction: 'above', basis: 'date', warnDate: '2027-03-01', alertDate: '2027-03-31' }} />)
    await user.click(screen.getByRole('button', { name: 'Clear alert date' }))
    expect(screen.getByLabelText('Alert on or after')).toHaveValue('')
    expect(screen.getByLabelText('Alert on or after')).toHaveFocus()
    expect(screen.queryByRole('button', { name: 'Clear alert date' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Clear warning date' })).toBeInTheDocument()
    await user.click(radio('Off'))
    expect(screen.getByLabelText('Warn on or after')).toBeDisabled()
    expect(screen.queryByRole('button', { name: 'Clear warning date' })).toBeNull()
  })

  it('does not call a year an error while it is still being typed', () => {
    render(<Form isDate initial={{ direction: 'above', basis: 'date' }} />)
    const warn = screen.getByLabelText('Warn on or after')
    act(() => warn.focus())
    fireEvent.change(warn, { target: { value: '0002-03-01' } })
    expect(screen.getByRole('alert')).toBeEmptyDOMElement()
    expect(legend()).not.toHaveClass('invisible')
    expect(warn).not.toHaveAttribute('aria-invalid')
    act(() => warn.blur())
    expect(screen.getByRole('alert')).toHaveTextContent('Enter a full date.')
    expect(warn).toHaveAttribute('aria-invalid', 'true')
  })
})

describe('the two settings tabs', () => {
  beforeEach(() => vi.restoreAllMocks())
  afterEach(() => vi.restoreAllMocks())
  const board = (o: object) => ({
    id: 1, uid: 'boarduid0001', name: 'B', columns: [], swimlanes: [], cards: [], labels: [], members: [], custom_field_sets: [],
    custom_field_definitions: [], swimlane_custom_field_definitions: [], ...o,
  }) as unknown as BoardFull

  it('Card fields opens a stored band and saves it back unchanged', async () => {
    const user = userEvent.setup()
    const update = vi.spyOn(boardsApi, 'updateCustomFieldDefinition').mockResolvedValue(band())
    render(<BoardSettingsFieldsTab board={board({ custom_field_definitions: [band()] })} isAdmin onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: 'Edit Margin' }))
    expect(screen.getByRole('radio', { name: 'Low or high' })).toBeChecked()
    expect(['Alert at or below', 'Warn at or below', 'Warn at or above', 'Alert at or above'].map((l) => (screen.getByLabelText(l) as HTMLInputElement).value)).toEqual(['5', '10', '80', '90'])
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(1, 1, expect.objectContaining({
      ...ALL_OFF, threshold_direction: 'band', threshold_low_alert: 5, threshold_low_warn: 10, threshold_high_warn: 80, threshold_high_alert: 90,
    })))
  })

  it('Swimlane fields opens a stored fixed date in the viewer\'s format and blocks a bad order', async () => {
    const user = userEvent.setup()
    const def = { ...fixed(), show_on_row: true, is_admin_only: false, band_visibility: 'band' } as unknown as SwimlaneCustomFieldDefinition
    const update = vi.spyOn(boardsApi, 'updateSwimlaneCustomFieldDefinition').mockResolvedValue(def)
    render(<BoardSettingsSwimlaneFieldsTab board={board({ swimlane_custom_field_definitions: [def] })} isAdmin userDateFormat="DD/MM/YYYY" onFieldsUpdated={vi.fn()} />)
    await user.click(screen.getByTitle('Edit Renewal'))
    expect(screen.getByRole('radio', { name: 'Fixed date' })).toBeChecked()
    expect(screen.getByText('31/03/2027')).toBeInTheDocument()
    const alert = screen.getByLabelText('Alert on or after')
    fireEvent.change(alert, { target: { value: '2027-02-01' } })
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    expect(screen.getByText('The alert date must be after the warning date.')).toBeInTheDocument()
    expect(update).not.toHaveBeenCalled()
    fireEvent.change(alert, { target: { value: '2027-04-01' } })
    await user.click(screen.getByRole('button', { name: 'Save field' }))
    await waitFor(() => expect(update).toHaveBeenCalledWith(1, 1, expect.objectContaining({
      ...ALL_OFF, threshold_direction: 'above', threshold_warn_date: '2027-03-01', threshold_alert_date: '2027-04-01',
    })))
  })

  it('the lane preview words a fixed date in the viewer\'s format', () => {
    const def = { ...fixed(), show_on_row: true, is_admin_only: false, band_visibility: 'band' } as unknown as SwimlaneCustomFieldDefinition
    const lane = { id: 20, uid: 'laneuid00020', name: 'Acme', position: 0, custom_field_order: null, custom_field_values: [{ field_definition: def.id, value: '2027-03-31' }] }
    render(<BoardSettingsSwimlaneFieldsTab board={board({ swimlanes: [lane] as unknown as BoardFull['swimlanes'], swimlane_custom_field_definitions: [def] })} isAdmin userDateFormat="DD/MM/YYYY" onFieldsUpdated={vi.fn()} />)
    expect(screen.getByTestId('swimlane-tier-preview-band')).toHaveTextContent('Alert: on or after 31/03/2027')
  })
})
