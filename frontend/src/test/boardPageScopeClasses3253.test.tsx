import { describe, it, expect, vi } from 'vitest'
import { render } from '@testing-library/react'
import InlineBoardName from '../components/Board/InlineBoardName'
import { BoardSkeleton } from '../components/Board/BoardStates'

// #3253: a board page goes phone below 600px (header, toolbar and PhoneBoard together). Parts drawn only on a board
// page pair their phone classes with that width (`max-[599px]:` / `min-[600px]:`), never Tailwind's `sm` (640px),
// so at 600-639px none of them is drawn for a phone while the rest of the page is not.
const SM = /(^|[\s"`])(max-)?sm:/

describe('board-page parts use the board phone width (#3253)', () => {
  it('the header rename editor (InlineBoardName), read-only and editable', () => {
    const ro = render(<InlineBoardName name="Roadmap" canEdit={false} onSave={vi.fn()} />)
    expect(ro.container.innerHTML).toMatch(/max-\[599px\]:truncate/)
    expect(ro.container.innerHTML).not.toMatch(SM)
    ro.unmount()
    const rw = render(<InlineBoardName name="Roadmap" canEdit onSave={vi.fn()} />)
    expect(rw.container.innerHTML).toMatch(/max-\[599px\]:hidden/)
    expect(rw.container.innerHTML).not.toMatch(SM)
  })

  it('the board loading skeleton', () => {
    const { container } = render(<BoardSkeleton />)
    expect(container.innerHTML).toMatch(/min-\[600px\]:grid-cols-4/)
    expect(container.innerHTML).not.toMatch(SM)
  })
})
