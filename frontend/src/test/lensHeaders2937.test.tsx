import { describe, it, expect, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import LensColumnHeader from '../components/Board/Lens/LensColumnHeader'
import LensSwimlaneRow from '../components/Board/Lens/LensSwimlaneRow'
import type { LensAxis } from '../types'

// #2937 — the Lens keeps its own wrapping header and left lane panel on purpose (see board-grid.md,
// "Lens ... #2937"): a name wraps in full, so nothing is clipped and no tooltip is needed.

const axis = (label: string, key = 'k'): LensAxis => ({ key, label }) as LensAxis

describe('Lens headers (#2937)', () => {
  it('the column name wraps in full: no clip, one title', () => {
    const long = 'A very long milestone label that would not fit on a single line'
    render(<LensColumnHeader column={axis(long)} count={3} width={200} onResize={vi.fn()} />)
    const name = screen.getByText(long)
    expect(name.className).toContain('break-words')
    expect(name.className).not.toContain('truncate')
    expect(screen.getByText('3 issues')).toBeInTheDocument()
  })

  it('the lane label wraps in full in the left panel and is not a sticky one-line band', () => {
    const long = 'A very long lane label that would not fit on a single line'
    render(
      <LensSwimlaneRow
        swimlane={axis(long)} columns={[axis('Col', 'c')]} sidebarWidth={160} colWidths={new Map()} issues={[]}
        collapsed={false} onToggleCollapse={vi.fn()} isFocused={false} onFocus={vi.fn()} onExitFocus={vi.fn()} compact={false}
      />,
    )
    const label = screen.getByText(long)
    expect(label.className).toContain('break-words')
    expect(label.className).not.toContain('truncate')
    expect(screen.queryByTestId('swimlane-band')).toBeNull()
  })
})
