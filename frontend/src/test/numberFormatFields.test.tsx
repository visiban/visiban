import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import NumberFormatFields from '../components/Board/NumberFormatFields'
import { EMPTY_NUMBER_FORMAT, applyNumberStyle, numberFormatDraftFrom, numberFormatPayload, type NumberFormatDraft } from '../utils/customFieldValue'
import { filledAlert, filledAlerts } from "./findAlert";

function setup(draft: Partial<NumberFormatDraft> = {}) {
  const onChange = vi.fn()
  const full = { ...EMPTY_NUMBER_FORMAT, ...draft }
  render(<NumberFormatFields draft={full} onChange={onChange} />)
  return { onChange, full }
}

describe('NumberFormatFields (#1391)', () => {
  it('shows a preview of the sample value, formatted by the draft', () => {
    setup({ number_prefix: '$', number_suffix: 'k', number_decimals: '2' })
    expect(screen.getByText(/^Preview:/).textContent).toBe('Preview: $1,234.50k')
  })

  it('keeps the value as typed when decimals is empty', () => {
    setup()
    expect(screen.getByText(/^Preview:/).textContent).toBe('Preview: 1234.5')
  })

  it.each([
    ['Prefix', 'number_prefix', '€'],
    ['Suffix', 'number_suffix', 'h'],
    ['Decimals', 'number_decimals', '3'],
  ])('reports a %s edit with the rest of the draft preserved', (label, key, value) => {
    const { onChange, full } = setup({ number_prefix: 'x' })
    fireEvent.change(screen.getByLabelText(label), { target: { value } })
    expect(onChange).toHaveBeenCalledWith({ ...full, [key]: value })
  })

  it('flags an out-of-range decimals value and replaces the preview with the error', () => {
    setup({ number_decimals: '11' })
    const input = screen.getByLabelText('Decimals')
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(filledAlert()).toHaveTextContent('Enter 0 to 10.')
    expect(screen.queryByText(/^Preview:/)).toBeNull()
    expect(input.getAttribute('aria-describedby')).toBe(filledAlert().parentElement?.id)
  })

  it('does not flag a valid value', () => {
    setup({ number_decimals: '10' })
    expect(screen.getByLabelText('Decimals')).not.toHaveAttribute('aria-invalid')
    expect((filledAlerts()[0] ?? null)).toBeNull()
  })
})

describe('NumberFormatFields presets (#3017)', () => {
  const draft = (d: Partial<NumberFormatDraft>): NumberFormatDraft => ({ ...EMPTY_NUMBER_FORMAT, ...d })

  it('renders Number, Percent and Currency (USD) as a radio group under a Preset legend, Number checked by default', () => {
    setup()
    const group = screen.getByRole('group', { name: 'Preset' })
    expect(group.tagName).toBe('FIELDSET')
    const radios = screen.getAllByRole('radio')
    expect(radios.map((r) => r.closest('label')?.textContent)).toEqual(['Number', 'Percent', 'Currency (USD)'])
    expect(screen.getByRole('radio', { name: 'Number' })).toBeChecked()
    // The check mark sits only on the active chip (WCAG 1.4.1, #2185).
    expect(screen.getByRole('radio', { name: 'Number' }).closest('label')?.querySelector('[data-testid="active-mark"]')).not.toBeNull()
    expect(screen.getByRole('radio', { name: 'Percent' }).closest('label')?.querySelector('[data-testid="active-mark"]')).toBeNull()
  })

  it('a legacy "%"-suffix plain field opens as Number with its free inputs', () => {
    setup({ number_suffix: '%', number_style: 'plain' })
    expect(screen.getByRole('radio', { name: 'Number' })).toBeChecked()
    expect(screen.getByLabelText('Suffix')).toHaveValue('%')
  })

  it('choosing Percent fills prefix "" and suffix "%" and keeps valid decimals', () => {
    const { onChange } = setup({ number_prefix: '$', number_suffix: 'k', number_decimals: '1' })
    fireEvent.click(screen.getByRole('radio', { name: 'Percent' }))
    expect(onChange).toHaveBeenCalledWith(draft({ number_style: 'percent', number_prefix: '', number_suffix: '%', number_decimals: '1' }))
  })

  it('choosing Currency fills "$", no suffix and 2 decimals', () => {
    const { onChange } = setup({ number_suffix: 'h', number_decimals: '3' })
    fireEvent.click(screen.getByRole('radio', { name: 'Currency (USD)' }))
    expect(onChange).toHaveBeenCalledWith(draft({ number_style: 'currency', number_prefix: '$', number_suffix: '', number_decimals: '2' }))
  })

  it('Percent shows only Decimals and a preview that teaches typing the percent itself', () => {
    setup({ number_style: 'percent', number_suffix: '%' })
    expect(screen.queryByLabelText('Prefix')).toBeNull()
    expect(screen.queryByLabelText('Suffix')).toBeNull()
    expect(screen.getByLabelText('Decimals')).toBeInTheDocument()
    expect(screen.getByText(/^Preview:/).textContent).toBe('Preview: 12.5 shows as 12.5%')
  })

  it('Currency shows the Amounts choice instead of the free inputs, with a matching preview', () => {
    const { onChange } = setup({ number_style: 'currency', number_prefix: '$', number_decimals: '2' })
    expect(screen.queryByLabelText('Prefix')).toBeNull()
    expect(screen.queryByLabelText('Decimals')).toBeNull()
    expect(screen.getByRole('group', { name: 'Amounts' })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: 'Dollars and cents' })).toBeChecked()
    expect(screen.getByText(/^Preview:/).textContent).toBe('Preview: $1,234.50')
    fireEvent.click(screen.getByRole('radio', { name: 'Whole dollars' }))
    expect(onChange).toHaveBeenCalledWith(draft({ number_style: 'currency', number_prefix: '$', number_decimals: '0' }))
  })

  it('Currency with whole dollars previews the rounded amount', () => {
    setup({ number_style: 'currency', number_prefix: '$', number_decimals: '0' })
    expect(screen.getByRole('radio', { name: 'Whole dollars' })).toBeChecked()
    expect(screen.getByText(/^Preview:/).textContent).toBe('Preview: $1,235')
  })
})

describe('applyNumberStyle (#3017)', () => {
  const d = (x: Partial<NumberFormatDraft>): NumberFormatDraft => ({ ...EMPTY_NUMBER_FORMAT, ...x })

  it('to Percent drops invalid decimals', () => {
    expect(applyNumberStyle(d({ number_decimals: '12' }), 'percent')).toEqual(d({ number_style: 'percent', number_suffix: '%', number_decimals: '' }))
  })

  it('to Currency keeps 0 decimals and maps everything else to 2', () => {
    expect(applyNumberStyle(d({ number_decimals: '0' }), 'currency').number_decimals).toBe('0')
    expect(applyNumberStyle(d({ number_decimals: '' }), 'currency').number_decimals).toBe('2')
    expect(applyNumberStyle(d({ number_decimals: 'x' }), 'currency').number_decimals).toBe('2')
  })

  it('to Number keeps every option as it is', () => {
    const cur = d({ number_style: 'currency', number_prefix: '$', number_decimals: '2' })
    expect(applyNumberStyle(cur, 'plain')).toEqual({ ...cur, number_style: 'plain' })
  })
})

describe('number_style in the draft round trip (#3017)', () => {
  it('reads number_style from the definition, null or absent as plain', () => {
    const base = { number_prefix: '', number_suffix: '%', number_decimals: null }
    expect(numberFormatDraftFrom({ ...base, number_style: 'percent' }).number_style).toBe('percent')
    expect(numberFormatDraftFrom({ ...base, number_style: null }).number_style).toBe('plain')
    expect(numberFormatDraftFrom(base).number_style).toBe('plain')
  })

  it('opens a currency field with off-contract decimals on Dollars and cents', () => {
    const base = { number_prefix: '$', number_suffix: '', number_style: 'currency' as const }
    expect(numberFormatDraftFrom({ ...base, number_decimals: null }).number_decimals).toBe('2')
    expect(numberFormatDraftFrom({ ...base, number_decimals: 3 }).number_decimals).toBe('2')
    expect(numberFormatDraftFrom({ ...base, number_decimals: 0 }).number_decimals).toBe('0')
  })

  it('sends number_style with the other options on a number field only', () => {
    const draft = { ...EMPTY_NUMBER_FORMAT, number_style: 'currency' as const, number_prefix: '$', number_decimals: '0' }
    expect(numberFormatPayload(true, draft)).toEqual({ number_prefix: '$', number_suffix: '', number_decimals: 0, number_style: 'currency' })
    expect(numberFormatPayload(false, draft)).toEqual({})
  })
})
