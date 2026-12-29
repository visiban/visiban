import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import type { Group } from '../types'
import { resolveDrop, TOP_LEVEL_DROP_ID, HOLD_TO_DRAG_MS, HOVER_EXPAND_MS, ORGANIZE_BANNER, ghostSubgroupsCaption, movingCaption } from '../utils/groupOrganize'
import { OrganizeDnd, OrganizeDropSlot, OrganizeGrip } from '../components/Group/Browser/GroupOrganize'

const grp = (over: Partial<Group>): Group => ({
  id: 1, name: 'G', parent: null, navigation_only: false, can_place_boards: true, current_user_role: 'admin',
  ...over,
} as Group)

const root = grp({ id: 1, name: 'Acme' })
const eng = grp({ id: 2, name: 'Engineering', parent: 1 })
const team = grp({ id: 3, name: 'Team', parent: 2 })
const sub = grp({ id: 4, name: 'Sub', parent: 3 })
const other = grp({ id: 5, name: 'Other', parent: 1 })
const locked = grp({ id: 6, name: 'Locked', parent: null, can_place_boards: false })
const byId = new Map([root, eng, team, sub, other, locked].map((g) => [g.id, g]))

describe('resolveDrop (#3031)', () => {
  it('lands only on targets the rows show as valid', () => {
    expect(resolveDrop(team, String(other.id), byId, 2)).toEqual({ parent: other.id })
    expect(resolveDrop(team, String(team.id), byId, 2)).toBeNull()
    expect(resolveDrop(team, String(sub.id), byId, 2)).toBeNull()
    expect(resolveDrop(team, String(eng.id), byId, 2)).toBeNull()
    expect(resolveDrop(team, String(locked.id), byId, 2)).toBeNull()
    expect(resolveDrop(team, '999', byId, 2)).toBeNull()
    expect(resolveDrop(team, null, byId, 2)).toBeNull()
  })

  it('accepts the Top level zone unless the group is already there', () => {
    expect(resolveDrop(team, TOP_LEVEL_DROP_ID, byId, 2)).toEqual({ parent: null })
    expect(resolveDrop(root, TOP_LEVEL_DROP_ID, byId, 4)).toBeNull()
    // Only the top-level group's admins may take a group out of its tree (#3605).
    const notRootAdmin = new Map([...byId, [root.id, { ...root, can_place_boards: false }]])
    expect(resolveDrop(team, TOP_LEVEL_DROP_ID, notRootAdmin, 2)).toBeNull()
  })

  it('pins the hold and hover delays from the issue', () => {
    expect(HOLD_TO_DRAG_MS).toBe(250)
    expect(HOVER_EXPAND_MS).toBe(600)
  })
})

describe('Organize mode pieces (#3031)', () => {
  it('renders a grip only where the viewer may move, and no reasons or Top level zone before a drag', () => {
    render(
      <OrganizeDnd groups={[root, team, locked]} rows={[]} onToggle={() => {}} onDrop={() => {}}>
        <div role="treeitem" aria-selected={false}>
          <OrganizeGrip group={team} enabled />
          Team
          <OrganizeDropSlot group={team} />
        </div>
        <div role="treeitem" aria-selected={false}>
          <OrganizeGrip group={locked} enabled={false} />
          Locked
          <OrganizeDropSlot group={locked} />
        </div>
      </OrganizeDnd>,
    )
    expect(document.querySelector('[aria-label="Move Team (hold to drag)"]')).not.toBeNull()
    expect(document.querySelector('[aria-label="Move Locked (hold to drag)"]')).toBeNull()
    expect(screen.queryByTestId('top-level-drop')).toBeNull()
    expect(screen.queryByText('Not an admin here')).toBeNull()
    expect(screen.queryByText('Drop to move here')).toBeNull()
  })

  it('renders only its children when off, with no extra live region', () => {
    render(<OrganizeDnd enabled={false} groups={[team]} rows={[]} onToggle={() => {}} onDrop={() => {}}><p>tree</p></OrganizeDnd>)
    expect(screen.getByText('tree')).toBeInTheDocument()
    expect(screen.queryByRole('status')).toBeNull()
  })

  it('renders nothing for a drop slot outside Organize mode', () => {
    const { container } = render(<OrganizeDropSlot group={team} />)
    expect(container).toBeEmptyDOMElement()
  })
})

describe('Organize copy from artboard 3 (#3248)', () => {
  it('shows the Organize banner while nothing is lifted', () => {
    render(<OrganizeDnd groups={[team]} rows={[]} onToggle={() => {}} onDrop={() => {}}><p>tree</p></OrganizeDnd>)
    expect(screen.getByTestId('organize-banner')).toHaveTextContent(ORGANIZE_BANNER)
    expect(ORGANIZE_BANNER).toBe('Organize mode · you can create, move and restructure groups you administer')
  })

  it('words the moving caption and the ghost line from the levels that travel', () => {
    expect(movingCaption('Infrastructure', 3)).toBe('Moving “Infrastructure” (3 levels with its subgroups) · Esc cancels')
    expect(movingCaption('Leaf', 1)).toBe('Moving “Leaf” · Esc cancels')
    expect(ghostSubgroupsCaption(3)).toBe('+ 2 levels of subgroups')
    expect(ghostSubgroupsCaption(2)).toBe('+ 1 level of subgroups')
    expect(ghostSubgroupsCaption(1)).toBeNull()
  })
})
