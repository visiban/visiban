import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import SingleSelectDropdown from '../components/Common/SingleSelectDropdown'

// #1444 — the optional ariaLabel prop names a trigger whose visible text is
// only the selected value; without it the trigger is unchanged.
const OPTIONS = [{ value: 'a', label: 'Alpha' }, { value: 'b', label: 'Beta' }]

describe('SingleSelectDropdown ariaLabel', () => {
  it('names the trigger "<selected>, <ariaLabel>" when passed', () => {
    render(<SingleSelectDropdown label="Pick" ariaLabel="Letter" options={OPTIONS} selected="b" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Beta, Letter' })).toBeInTheDocument()
  })

  it('uses the placeholder label when nothing is selected', () => {
    render(<SingleSelectDropdown label="Pick" ariaLabel="Letter" options={OPTIONS} selected={null} onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Pick, Letter' })).toBeInTheDocument()
  })

  it('a string triggerPrefix is visible text: the name is exactly "<prefix> <selected>" (WCAG 2.5.3)', () => {
    render(<SingleSelectDropdown label="Pick" triggerPrefix="Sort:" ariaLabel="Sort" options={OPTIONS} selected="b" onChange={vi.fn()} />)
    const trigger = screen.getByRole('button', { name: 'Sort: Beta' })
    expect(trigger).toHaveTextContent('Sort:Beta')
  })

  it('a string triggerPrefix keeps ariaLabelDetail after the visible text', () => {
    render(<SingleSelectDropdown label="Pick" triggerPrefix="Sort:" ariaLabel="Sort" ariaLabelDetail="modified" options={OPTIONS} selected="b" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Sort: Beta, modified' })).toBeInTheDocument()
  })

  it('an icon triggerPrefix does not change the name form', () => {
    render(<SingleSelectDropdown label="Pick" triggerPrefix={<span>*</span>} ariaLabel="Letter" options={OPTIONS} selected="b" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Beta, Letter' })).toBeInTheDocument()
  })

  it('a string triggerPrefix is visible text: the name is exactly "<prefix> <selected>" (WCAG 2.5.3)', () => {
    render(<SingleSelectDropdown label="Pick" triggerPrefix="Sort:" ariaLabel="Sort" options={OPTIONS} selected="b" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Sort: Beta' })).toBeInTheDocument()
  })

  it('a string triggerPrefix keeps ariaLabelDetail after the visible text', () => {
    render(<SingleSelectDropdown label="Pick" triggerPrefix="Sort:" ariaLabel="Sort" ariaLabelDetail="modified" options={OPTIONS} selected="b" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Sort: Beta, modified' })).toBeInTheDocument()
  })

  it('an icon triggerPrefix does not change the name form', () => {
    render(<SingleSelectDropdown label="Pick" triggerPrefix={<span>*</span>} ariaLabel="Letter" options={OPTIONS} selected="b" onChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Beta, Letter' })).toBeInTheDocument()
  })

  it('leaves existing callers unchanged: no aria-label, text is the name', () => {
    render(<SingleSelectDropdown label="Pick" options={OPTIONS} selected="a" onChange={vi.fn()} />)
    const trigger = screen.getByRole('button', { name: 'Alpha' })
    expect(trigger).not.toHaveAttribute('aria-label')
  })
})
