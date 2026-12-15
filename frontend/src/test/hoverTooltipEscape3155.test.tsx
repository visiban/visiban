import { describe, it, expect, vi } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import BandFieldReveal from '../components/Card/BandFieldReveal'
import RoleInfoTooltip from '../components/Common/RoleInfoTooltip'
import { EscapeLowerHandlers } from './escapeSelectionProbe'

// #3155 — Escape on hover or focus content dismisses it and reaches no lower (page-level) handler.
describe('hover content and Escape (#3155)', () => {
  it.each([
    ['the role info tooltip', <RoleInfoTooltip key="r">help</RoleInfoTooltip>, () => screen.getByRole('button')],
    ['a band field reveal', <BandFieldReveal key="b" content="Owner: Ada" staticClip always={false} className="">Ada</BandFieldReveal>, () => screen.getByTestId('band-field')],
  ])('%s takes the first Escape only', (_name, ui, trigger) => {
    const onLower = vi.fn()
    render(<><EscapeLowerHandlers onLower={onLower} />{ui}</>)
    fireEvent.focus(trigger())
    expect(screen.getByRole('tooltip')).toBeInTheDocument()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(screen.queryByRole('tooltip')).not.toBeInTheDocument()
    expect(onLower).not.toHaveBeenCalled()
    fireEvent.keyDown(document.body, { key: 'Escape' })
    expect(onLower).toHaveBeenCalled()
  })
})
