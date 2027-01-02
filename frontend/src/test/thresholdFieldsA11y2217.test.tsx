import { describe, it, expect } from 'vitest'
import { render, screen } from '@testing-library/react'
import ThresholdFields from '../components/Board/ThresholdFields'
import { EMPTY_THRESHOLD_DRAFT, type ThresholdDraft } from '../utils/customFieldValue'

// #2217: aria-invalid goes only on the input that is wrong.
const draft = (over: Partial<ThresholdDraft>): ThresholdDraft => ({ ...EMPTY_THRESHOLD_DRAFT, direction: 'above', ...over })
const show = (d: ReturnType<typeof draft>, isDate = false) =>
  render(<ThresholdFields isDate={isDate} draft={d} onChange={() => {}} shownOn="cards" userDateFormat="MM/DD/YYYY" />)
const warn = () => screen.getByLabelText(/^Warn at/)
const alert = () => screen.getByLabelText(/^Alert at/)

describe('ThresholdFields aria-invalid', () => {
  it('marks nothing when valid or off', () => {
    show(draft({ warn: '5', alert: '10' }))
    expect(warn()).not.toHaveAttribute('aria-invalid')
    expect(alert()).not.toHaveAttribute('aria-invalid')
  })
  it('marks only the side that does not parse', () => {
    show(draft({ warn: '5', alert: '1e999' }))
    expect(alert()).toHaveAttribute('aria-invalid', 'true')
    expect(warn()).not.toHaveAttribute('aria-invalid')
  })
  it('marks the alert side when it is not beyond the warning', () => {
    show(draft({ warn: '10', alert: '5' }))
    expect(alert()).toHaveAttribute('aria-invalid', 'true')
    expect(warn()).not.toHaveAttribute('aria-invalid')
  })
  it('marks the warn side when neither is set', () => {
    show(draft({}))
    expect(warn()).toHaveAttribute('aria-invalid', 'true')
    expect(alert()).not.toHaveAttribute('aria-invalid')
  })
})
