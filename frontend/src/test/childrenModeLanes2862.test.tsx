/**
 * Children-mode lane band (#2862): Focus and Copy link reachable by keyboard, the lane ⋮ for every role, and two or
 * more empty lanes collapsed into one row.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within, fireEvent, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ChildrenModeView from '../components/Board/ChildrenModeView'
import { DEFAULT_CHILDREN_OPTIONS, emptyLaneNames } from '../utils/childrenMode'
import type { ChildrenView, ChildrenViewLane } from '../types'

const getChildrenView = vi.fn()
vi.mock('../api/cards', () => ({ getChildrenView: (...a: unknown[]) => getChildrenView(...a), moveCard: vi.fn() }))

const lane = (id: number, name: string, o: Partial<ChildrenViewLane> = {}): ChildrenViewLane => ({
  id, name, position: id, parents: 1, child_boards: 1, total: 1, in_progress: 1, done: 0, doing: 1, todo: 0, blocked: 0,
  hidden: 0, folded: 0, planned_only: 0, planned: 0, last_moved_at: null, ...o,
})
const bare = (id: number, name: string) => lane(id, name, { parents: 0, child_boards: 0, total: 0, in_progress: 0, doing: 0 })
const view = (lanes: ChildrenViewLane[]): ChildrenView => ({
  board_total: { in_progress: 1, total: 1, blocked: 0, hidden: 0, planned: 0 }, lanes, rows: [], child_boards: [], next_cursor: null,
})
const LANES = [lane(1, 'Acme'), bare(2, 'Harborview'), bare(3, 'Orion'), bare(4, 'Evergreen'), bare(5, 'Globex'), bare(6, 'Initech')]
const base = { boardId: 4, laneId: null, options: DEFAULT_CHILDREN_OPTIONS, onOptionsChange: vi.fn(), onOpenParent: vi.fn() }
const section = (name: string) => screen.queryByRole('region', { name: `${name} lane` })

describe('Children lane actions (#2862)', () => {
  beforeEach(() => { getChildrenView.mockReset(); getChildrenView.mockResolvedValue(view([lane(1, 'Acme')])) })

  it('Focus and Copy link are revealed on keyboard focus, not only hover, and stay in the tab order', async () => {
    render(<ChildrenModeView {...base} onFocusLane={vi.fn()} />)
    const focus = await screen.findByRole('button', { name: 'Focus on Acme' })
    for (const el of [focus, screen.getByRole('button', { name: 'Copy link to Acme' })]) {
      expect(el.className).toMatch(/(^| )opacity-0( |$)/)
      expect(el.className).toContain('focus:opacity-100')
      expect(el.className).toContain('group-focus-within/lane:opacity-100')
      expect(el.className).toContain('[@media(hover:none)]:opacity-100')
      expect(el).not.toHaveAttribute('tabindex', '-1')
    }
    // The ⋮ is never hidden.
    expect(screen.getByRole('button', { name: 'Actions for swimlane "Acme"' }).className).not.toContain('opacity-0')
  })

  it('a pressed Focus and every phone action stay drawn at rest', async () => {
    const { unmount } = render(<ChildrenModeView {...base} focusLaneId={1} onFocusLane={vi.fn()} />)
    expect((await screen.findByRole('button', { name: 'Focus on Acme' })).className).not.toContain('opacity-0')
    unmount()
    render(<ChildrenModeView {...base} phone onFocusLane={vi.fn()} />)
    expect((await screen.findByRole('button', { name: 'Focus on Acme' })).className).not.toContain('opacity-0')
    expect(screen.getByRole('button', { name: 'Copy link to Acme' }).className).not.toContain('opacity-0')
    expect(screen.getByRole('button', { name: 'Actions for swimlane "Acme"' })).toBeInTheDocument()
  })

  it("the ⋮'s Copy link writes the lane link and the confirmation shows without hover", async () => {
    const user = userEvent.setup()
    const writeText = vi.fn().mockResolvedValue(undefined)
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true })
    render(<ChildrenModeView {...base} />)
    await user.click(await screen.findByRole('button', { name: 'Actions for swimlane "Acme"' }))
    // No focus handler, no Focus item.
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Copy link'])
    await user.click(screen.getByRole('menuitem', { name: 'Copy link' }))
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining('/boards/4?layout=children&lane=1')))
    const copied = await screen.findByRole('button', { name: 'Link copied' })
    expect(copied.className).not.toContain('opacity-0')
  })
})

describe('Children empty lanes (#2862)', () => {
  beforeEach(() => { getChildrenView.mockReset(); getChildrenView.mockResolvedValue(view(LANES)) })

  it('names the first three lanes and counts the rest', () => {
    expect(emptyLaneNames(['A', 'B'])).toBe('A, B')
    expect(emptyLaneNames(['A', 'B', 'C', 'D', 'E'])).toBe('A, B, C, +2')
  })

  it('collapses two or more empty lanes into one row, with Show and Hide announced', async () => {
    render(<ChildrenModeView {...base} />)
    const row = await screen.findByTestId('children-empty-lanes')
    expect(row).toHaveTextContent('5 empty lanes')
    expect(row).toHaveTextContent('Harborview, Orion, Evergreen, +2')
    expect(section('Acme')).not.toBeNull()
    expect(section('Harborview')).toBeNull()
    expect(screen.queryByText('No parents in this lane.')).toBeNull()

    // One disclosure button holds the chevron, the count and the Show/Hide word.
    const show = within(row).getByRole('button', { name: /5 empty lanes.*Show$/ })
    expect(show).toHaveAttribute('aria-expanded', 'false')
    expect(show.querySelector('svg')).not.toBeNull()
    expect(show.className).toContain('min-h-11')
    expect(show.className).toContain('border-dashed border-line-strong')
    fireEvent.click(show)
    expect(section('Harborview')).not.toBeNull()
    expect(section('Initech')).not.toBeNull()
    expect(screen.getByText('Showing 5 empty lanes')).toHaveAttribute('role', 'status')
    // The same button stays, so focus has somewhere to be.
    expect(within(row).getByRole('button', { name: /5 empty lanes.*Hide$/ })).toBe(show)
    expect(show).toHaveAttribute('aria-expanded', 'true')

    fireEvent.click(show)
    expect(section('Harborview')).toBeNull()
    expect(screen.getByText('5 empty lanes hidden')).toHaveAttribute('role', 'status')
  })

  it('keeps a linked empty lane drawn and out of the row', async () => {
    render(<ChildrenModeView {...base} laneId={3} />)
    const row = await screen.findByTestId('children-empty-lanes')
    expect(row).toHaveTextContent('4 empty lanes')
    expect(row).not.toHaveTextContent('Orion')
    expect(section('Orion')).not.toBeNull()
  })

  it('keeps an empty lane drawn, and its Focus button mounted, when Focus is left', async () => {
    const onFocusLane = vi.fn()
    const { rerender } = render(<ChildrenModeView {...base} focusLaneId={2} onFocusLane={onFocusLane} />)
    const button = await screen.findByRole('button', { name: 'Focus on Harborview' })
    button.focus()
    rerender(<ChildrenModeView {...base} focusLaneId={null} onFocusLane={onFocusLane} />)
    expect(screen.getByRole('button', { name: 'Focus on Harborview' })).toBe(button)
    expect(button).toHaveFocus()
    expect(screen.getByRole('button', { name: /empty lanes.*Hide$/ })).toHaveAttribute('aria-expanded', 'true')
  })

  it('leaves the empty lanes collapsed when Focus is left on a lane with work', async () => {
    const { rerender } = render(<ChildrenModeView {...base} focusLaneId={1} onFocusLane={vi.fn()} />)
    await screen.findByRole('region', { name: 'Acme lane' })
    rerender(<ChildrenModeView {...base} focusLaneId={null} onFocusLane={vi.fn()} />)
    expect(await screen.findByRole('button', { name: /empty lanes.*Show$/ })).toHaveAttribute('aria-expanded', 'false')
  })

  it('never groups a focused lane, a single empty lane, or a lane with hidden children', async () => {
    const { unmount } = render(<ChildrenModeView {...base} focusLaneId={2} />)
    await screen.findByRole('region', { name: 'Harborview lane' })
    expect(screen.queryByTestId('children-empty-lanes')).toBeNull()
    unmount()
    getChildrenView.mockResolvedValue(view([lane(1, 'Acme'), bare(2, 'Harborview'), { ...bare(3, 'Orion'), hidden: 4 }]))
    render(<ChildrenModeView {...base} />)
    await screen.findByRole('region', { name: 'Harborview lane' })
    expect(section('Orion')).not.toBeNull()
    expect(screen.queryByTestId('children-empty-lanes')).toBeNull()
  })

  it('a lane that folds into the empty row under focus hands focus to the row Show button', async () => {
    getChildrenView.mockResolvedValue(view([lane(1, 'Acme'), lane(2, 'Harborview'), bare(3, 'Orion')]))
    const { rerender } = render(<ChildrenModeView {...base} refreshKey={0} onFocusLane={vi.fn()} />)
    const focusBtn = await screen.findByRole('button', { name: 'Focus on Harborview' })
    focusBtn.focus()
    expect(focusBtn).toHaveFocus()
    // A live re-read: Harborview lost its last parent, so it and Orion fold into the empty row.
    getChildrenView.mockResolvedValue(view([lane(1, 'Acme'), bare(2, 'Harborview'), bare(3, 'Orion')]))
    rerender(<ChildrenModeView {...base} refreshKey={1} onFocusLane={vi.fn()} />)
    await waitFor(() => expect(section('Harborview')).toBeNull())
    expect(within(screen.getByTestId('children-empty-lanes')).getByRole('button')).toHaveFocus()
  })

  it('the empty row unmounting under focus hands focus to a lane band control, not body', async () => {
    getChildrenView.mockResolvedValue(view([lane(1, 'Acme'), bare(2, 'Harborview'), bare(3, 'Orion')]))
    const { rerender } = render(<ChildrenModeView {...base} refreshKey={0} onFocusLane={vi.fn()} />)
    const toggle = await within(await screen.findByTestId('children-empty-lanes')).findByRole('button')
    toggle.focus()
    expect(toggle).toHaveFocus()
    // A live re-read: Orion gained a parent, leaving one empty lane, so the row is gone.
    getChildrenView.mockResolvedValue(view([lane(1, 'Acme'), bare(2, 'Harborview'), lane(3, 'Orion')]))
    rerender(<ChildrenModeView {...base} refreshKey={1} onFocusLane={vi.fn()} />)
    await waitFor(() => expect(screen.queryByTestId('children-empty-lanes')).toBeNull())
    expect(document.body).not.toHaveFocus()
    expect(section('Harborview')).toContainElement(document.activeElement as HTMLElement)
  })
})
