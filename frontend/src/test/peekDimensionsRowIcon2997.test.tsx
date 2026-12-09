import { render, screen } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import PeekDimensionsRow from '../components/Card/PeekDimensionsRow'

describe('PeekDimensionsRow attention icon (#2997)', () => {
  it('draws the shared WarningIcon on each attention line', () => {
    render(<PeekDimensionsRow data={{ summary: '1 of 2 done', attention: ['Plan: target date passed'] } as never} />)
    const row = screen.getByTestId('card-peek-dimensions')
    expect(row.querySelectorAll('li [data-status-icon="warning"]')).toHaveLength(1)
  })
})
