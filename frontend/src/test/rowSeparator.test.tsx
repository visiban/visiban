import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent } from '@testing-library/react'
import { useState } from 'react'
import RowSeparator from '../components/Board/RowSeparator'

// #1900 — write paths: click-to-insert vs drag-to-resize, and the hover overlay.
const root = (c: HTMLElement) => c.firstElementChild as HTMLElement

describe('RowSeparator', () => {
  it('admin without resize: mousedown inserts', () => {
    const onInsert = vi.fn()
    const { container } = render(<RowSeparator isAdmin onInsert={onInsert} />)
    fireEvent.mouseDown(root(container))
    expect(onInsert).toHaveBeenCalledTimes(1)
    expect(root(container).className).toContain('cursor-pointer')
  })

  it('non-admin without resize: mousedown does nothing', () => {
    const onInsert = vi.fn()
    const { container } = render(<RowSeparator isAdmin={false} onInsert={onInsert} />)
    fireEvent.mouseDown(root(container))
    expect(onInsert).not.toHaveBeenCalled()
  })

  it('a click (no movement past the threshold) inserts on mouseup for an admin', () => {
    const onInsert = vi.fn(); const setHeight = vi.fn()
    const { container } = render(<RowSeparator isAdmin onInsert={onInsert} setHeight={setHeight} currentHeight={100} />)
    fireEvent.mouseDown(root(container), { clientY: 50 })
    fireEvent.mouseMove(window, { clientY: 52 })
    fireEvent.mouseUp(window)
    expect(onInsert).toHaveBeenCalledTimes(1)
    expect(setHeight).not.toHaveBeenCalled()
  })

  it('a click does not insert for a non-admin', () => {
    const onInsert = vi.fn()
    const { container } = render(<RowSeparator isAdmin={false} onInsert={onInsert} setHeight={vi.fn()} currentHeight={100} />)
    fireEvent.mouseDown(root(container), { clientY: 50 })
    fireEvent.mouseUp(window)
    expect(onInsert).not.toHaveBeenCalled()
  })

  it('dragging resizes from the stored height and does not insert', () => {
    const onInsert = vi.fn(); const setHeight = vi.fn()
    const { container } = render(<RowSeparator isAdmin onInsert={onInsert} setHeight={setHeight} currentHeight={100} />)
    expect(root(container).className).toContain('cursor-row-resize')
    fireEvent.mouseDown(root(container), { clientY: 50 })
    fireEvent.mouseMove(window, { clientY: 60 })
    fireEvent.mouseMove(window, { clientY: 70 })
    // #3378: nothing is written to the prefs state mid-drag; one write on release.
    expect(setHeight).not.toHaveBeenCalled()
    fireEvent.mouseUp(window)
    expect(setHeight).toHaveBeenCalledTimes(1)
    expect(setHeight).toHaveBeenLastCalledWith(120)
    expect(onInsert).not.toHaveBeenCalled()
    // listeners are removed after mouseup
    fireEvent.mouseMove(window, { clientY: 200 })
    expect(setHeight).toHaveBeenCalledTimes(1)
  })

  it('paints the drag onto the lane row, not through state, and hands it back on release (#3378)', () => {
    const frames: FrameRequestCallback[] = []
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb))
    const setHeight = vi.fn()
    render(<div><div data-testid="prev"><div data-swimlane-grid="expanded" data-testid="grid" /></div><RowSeparator isAdmin onInsert={vi.fn()} setHeight={setHeight} currentHeight={100} /></div>)
    fireEvent.mouseDown(screen.getByTestId('prev').nextElementSibling as HTMLElement, { clientY: 50 })
    fireEvent.mouseMove(window, { clientY: 90 })
    frames.shift()!(0)
    expect(screen.getByTestId('grid').style.minHeight).toBe('140px')
    expect(setHeight).not.toHaveBeenCalled()
    fireEvent.mouseUp(window)
    // Nothing re-rendered (the setter is a mock), so the row keeps React's value: none.
    expect(screen.getByTestId('grid').style.minHeight).toBe('')
    expect(setHeight.mock.calls).toEqual([[140]])
  })

  it('measures the previous row when no height is stored', () => {
    const setHeight = vi.fn()
    const { container } = render(<div><div data-testid="prev" /><RowSeparator isAdmin onInsert={vi.fn()} setHeight={setHeight} /></div>)
    const prev = screen.getByTestId('prev')
    prev.getBoundingClientRect = () => ({ height: 60 }) as DOMRect
    fireEvent.mouseDown(prev.nextElementSibling as HTMLElement, { clientY: 0 })
    fireEvent.mouseMove(window, { clientY: 10 })
    fireEvent.mouseUp(window)
    expect(setHeight).toHaveBeenLastCalledWith(70)
    expect(container).toBeTruthy()
  })

  it('shows one plus per column when an admin hovers, none for a non-admin', () => {
    const { container, rerender } = render(<RowSeparator isAdmin onInsert={vi.fn()} gridTemplate="1fr 1fr 1fr" columnCount={3} />)
    expect(container.querySelectorAll('.pointer-events-none > div')).toHaveLength(0)
    fireEvent.mouseEnter(root(container))
    expect(container.querySelectorAll('.pointer-events-none > div')).toHaveLength(3)
    fireEvent.mouseLeave(root(container))
    expect(container.querySelectorAll('.pointer-events-none')).toHaveLength(0)
    rerender(<RowSeparator isAdmin={false} onInsert={vi.fn()} gridTemplate="1fr 1fr 1fr" columnCount={3} />)
    fireEvent.mouseEnter(root(container))
    expect(container.querySelectorAll('.pointer-events-none')).toHaveLength(0)
  })

  it('continues the hovered column strip through the row', () => {
    render(<RowSeparator isAdmin={false} onInsert={vi.fn()} gridTemplate="1fr 1fr" columnCount={2} hoveredSepIndex={1} />)
    expect(screen.getByTestId('row-separator-column-strip')).toBeInTheDocument()
  })

  // #2885 — the lane drop line: across the whole row, labeled, never takes the pointer.
  it('draws the labeled drop line only when given a label', () => {
    const { container, rerender } = render(<RowSeparator isAdmin onInsert={vi.fn()} gridTemplate="16px 1fr 1fr" columnCount={2} />)
    expect(screen.queryByTestId('lane-drop-line')).toBeNull()
    rerender(<RowSeparator isAdmin onInsert={vi.fn()} gridTemplate="16px 1fr 1fr" columnCount={2} dropLabel="Drop here: 2nd of 5" />)
    const line = screen.getByTestId('lane-drop-line')
    expect(root(container)).toContainElement(line)
    expect(line).toHaveAttribute('aria-hidden', 'true')
    expect(line.className).toContain('pointer-events-none')
    expect(line.className).toContain('z-[11]')
    expect(line.firstElementChild).toHaveStyle({ gridColumn: '1 / -1' })
    expect(screen.getByTestId('lane-drop-label')).toHaveTextContent('Drop here: 2nd of 5')
    expect(screen.getByTestId('lane-drop-label').className).toContain('-translate-y-1/2')
  })

  // The first slot sits under the sticky column header, which would clip a label centered on the line.
  it('keeps the first-slot label inside the separator instead of centering it on the top edge', () => {
    render(<RowSeparator isAdmin onInsert={vi.fn()} gridTemplate="16px 1fr 1fr" columnCount={2} dropLabel="Drop here: 1st of 5" dropLabelFirst />)
    const label = screen.getByTestId('lane-drop-label')
    expect(label.className).toContain('top-0')
    expect(label.className).not.toContain('-translate-y-1/2')
  })
})

// #3378 — the lane a separator resizes, rendered as BoardView does: the lane row (React owns its
// min height), an optional no-value divider (#2714), then the separator.
function Lanes({ collapsed = false, divider = false, separator = true, onSet }: { collapsed?: boolean; divider?: boolean; separator?: boolean; onSet?: (h: number) => void }) {
  const [h, setH] = useState<number | undefined>(undefined)
  return (
    <div>
      <div data-lane-row="1"><div data-testid="grid" data-swimlane-grid={collapsed ? 'collapsed' : 'expanded'} style={{ minHeight: collapsed ? undefined : h }} /></div>
      {divider && <div data-testid="lane-no-value-divider">No value</div>}
      {separator && <RowSeparator isAdmin onInsert={vi.fn()} setHeight={(v) => { onSet?.(v); setH(v) }} currentHeight={h ?? 100} />}
    </div>
  )
}

describe('RowSeparator lane height preview (#3378)', () => {
  const frames: FrameRequestCallback[] = []
  const sep = (c: HTMLElement) => c.querySelector('.cursor-row-resize') as HTMLElement
  const grid = () => screen.getByTestId('grid')
  afterEach(() => { frames.length = 0; vi.restoreAllMocks() })
  const raf = () => vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => frames.push(cb))

  it('previews the lane above when the no-value divider sits between it and the separator', () => {
    raf()
    const { container } = render(<Lanes divider />)
    fireEvent.mouseDown(sep(container), { clientY: 50 })
    fireEvent.mouseMove(window, { clientY: 90 })
    frames.shift()!(0)
    expect(grid().style.minHeight).toBe('140px')
    fireEvent.mouseUp(window)
    expect(grid().style.minHeight).toBe('140px')
  })

  it('never paints a collapsed lane\'s strip, so it is not left tall after release', () => {
    raf()
    const { container } = render(<Lanes collapsed />)
    fireEvent.mouseDown(sep(container), { clientY: 50 })
    fireEvent.mouseMove(window, { clientY: 250 })
    frames.shift()?.(0)
    fireEvent.mouseUp(window)
    expect(grid().style.minHeight).toBe('')
  })

  it('undoes the preview and commits nothing when the separator unmounts mid-drag', () => {
    raf()
    const onSet = vi.fn()
    const { container, rerender } = render(<Lanes onSet={onSet} />)
    fireEvent.mouseDown(sep(container), { clientY: 50 })
    fireEvent.mouseMove(window, { clientY: 90 })
    frames.shift()!(0)
    expect(grid().style.minHeight).toBe('140px')
    rerender(<Lanes onSet={onSet} separator={false} />)
    expect(grid().style.minHeight).toBe('')
    fireEvent.mouseUp(window)
    expect(onSet).not.toHaveBeenCalled()
  })
})
