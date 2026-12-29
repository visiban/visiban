import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import { filledAlert } from './findAlert'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import CreateBoardModal from '../components/Board/CreateBoardModal'
import ImportBoardModal from '../components/Board/ImportBoardModal'
import MoveBoardModal from '../components/Board/MoveBoardModal'
import CreateGroupModal from '../components/Group/CreateGroupModal'
import AddColumnModal from '../components/Board/AddColumnModal'
import ColumnSettingsDialog from '../components/Board/ColumnSettingsDialog'
import EditSwimlaneModal from '../components/Board/EditSwimlaneModal'
import AddSwimlaneModal from '../components/Swimlane/AddSwimlaneModal'
import ForceChangePasswordModal from '../components/Auth/ForceChangePasswordModal'
import type { User, Board, Column, Swimlane } from '../types'

// Mock APIs
vi.mock('../api/boards', () => ({
  // The import modal fetches the sample list on open (#1452); empty = gallery unavailable.
  listSampleBoards: vi.fn().mockResolvedValue([]),
  getSampleBoardFile: vi.fn(),
  listAllGroups: vi.fn().mockResolvedValue([]),
  moveBoardToGroup: vi.fn(),
  createColumn: vi.fn(),
  updateColumn: vi.fn(),
  saveColumnConfiguration: vi.fn(),
  updateSwimlane: vi.fn(),
  deleteSwimlane: vi.fn(),
  createSwimlane: vi.fn(),
  listBoardTemplates: vi.fn().mockResolvedValue([
    {
      id: '1', name: 'Simple Kanban', slug: 'simple_kanban',
      description: 'General task tracking for any team',
      icon: 'columns', lane_label: 'Team', lane_placeholder: 'e.g. Engineering',
      columns_json: [
        { name: 'Backlog', color: '#6B7280', position: 0 },
        { name: 'To Do', color: '#3B82F6', position: 1 },
        { name: 'In Progress', color: '#F59E0B', position: 2 },
        { name: 'In Review', color: '#8B5CF6', position: 3 },
        { name: 'Done', color: '#10B981', position: 4 },
      ],
      sort_order: 40,
    },
    {
      id: '2', name: 'Sales Pipeline', slug: 'sales_pipeline',
      description: 'Track deals per account from lead to close',
      icon: 'chart-up', lane_label: 'Account', lane_placeholder: 'e.g. Acme Corp',
      columns_json: [
        { name: 'Lead', color: '#6B7280', position: 0 },
        { name: 'Qualified', color: '#3B82F6', position: 1 },
        { name: 'Proposal Sent', color: '#F59E0B', position: 2 },
        { name: 'Negotiation', color: '#F97316', position: 3 },
        { name: 'Closed Won', color: '#10B981', position: 4 },
        { name: 'Closed Lost', color: '#9CA3AF', position: 5 },
      ],
      sort_order: 10,
    },
    {
      id: '7', name: 'Blank Board', slug: 'blank',
      description: 'Start empty and add columns and swimlanes yourself',
      icon: 'blank', lane_label: '', lane_placeholder: 'e.g. General',
      columns_json: [],
      sort_order: 70,
    },
  ]),
}))

vi.mock('../api/groups', () => ({
  listAllGroups: vi.fn().mockResolvedValue([]),
  createGroup: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  changePassword: vi.fn(),
  // ImportBoardModal reads the server's import limit (#3166).
  getSiteConfig: vi.fn().mockResolvedValue({}),
}))

import { createGroup, listAllGroups } from '../api/groups'
import { changePassword } from '../api/auth'
import { createColumn, moveBoardToGroup, createSwimlane, saveColumnConfiguration } from '../api/boards'

const mockCreateGroup = createGroup as ReturnType<typeof vi.fn>
const mockChangePassword = changePassword as ReturnType<typeof vi.fn>
const mockListGroups = listAllGroups as ReturnType<typeof vi.fn>
const mockCreateColumn = createColumn as ReturnType<typeof vi.fn>
const mockMoveBoardToGroup = moveBoardToGroup as ReturnType<typeof vi.fn>

const fakeUser: User = {
  id: 1, username: 'jdoe', email: 'j@example.com', first_name: 'Jane',
  last_name: 'Doe', avatar_url: '', display_name: 'Jane Doe',
  is_site_admin: false, must_change_password: true, must_change_username: false,
}

const fakeBoard: Board = {
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
  swimlane_rollup_field: null,
  commitment_column_uid: null,
  time_zone: null,
  cards_can_have_children: false,
  default_child_board: null,
  parent_name_singular: "",
  parent_name_plural: "",
  id: 1, uid: 'boarduid0001', name: 'Test Board', description: '', owner: fakeUser,
  archived_card_count: 0,
  group: null, group_name: null, member_count: 1, card_count: 0,
  staleness_threshold_days: 7, stale_warning_pct: 50, allowed_priorities: [], enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer',
  card_density: 'comfortable',
  is_starred: false, created_at: '', updated_at: '',
}

const fakeColumn: Column = {
  id: 10, uid: 'coluid000001', name: 'To Do', position: 0, color: '#3B82F6',
  wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null,
}

const fakeSwimlane: Swimlane = {
  id: 20, uid: 'laneuid00001', name: 'Lane A', contact_email: '', notes: '', position: 0,
  color: '#6B7280', is_collapsed: false, created_at: '2026-01-01', wip_limit: null, weight_limit: null, limit_enforcement: null, limit_column_ids: null, health_status: null, effective_health_status: null, health_status_origin: null, computed_health_status: null, health_computed_at: null, health_computed_counts: null,
}

describe('CreateBoardModal', () => {
  it('renders modal with template picker after loading', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByText('New Board')).toBeInTheDocument()
    expect(screen.getByText('Create Board')).toBeInTheDocument()
    // Templates are fetched asynchronously
    await waitFor(() => expect(screen.getByText('Simple Kanban')).toBeInTheDocument())
    expect(screen.getByText('Sales Pipeline')).toBeInTheDocument()
    expect(screen.getByText('Blank Board')).toBeInTheDocument()
  })

  it('disables create button when name is empty', () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByText('Create Board')).toBeDisabled()
  })

  it('calls onCancel when cancel is clicked', async () => {
    const onCancel = vi.fn()
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={onCancel} />)
    await userEvent.setup().click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledOnce()
  })

  // #1973: ModalWrapper's useEscapeStack (priority 40) owns Escape; the inputs must not also call onCancel.
  it('Escape in the board name input calls onCancel exactly once (#1973)', async () => {
    const onCancel = vi.fn()
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={onCancel} />)
    const nameInput = screen.getByPlaceholderText(/Q3 Pipeline/)
    nameInput.focus()
    await userEvent.setup().keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('Escape in the swimlane input calls onCancel exactly once (#1973)', async () => {
    const onCancel = vi.fn()
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={onCancel} />)
    await waitFor(() => expect(screen.getByText('Simple Kanban')).toBeInTheDocument())
    const laneInput = screen.getByText(/First Team \(swimlane\)/i).closest('div')!.querySelector('input') as HTMLInputElement
    laneInput.focus()
    expect(laneInput).toHaveFocus()
    await userEvent.setup().keyboard('{Escape}')
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it('shows swimlane prompt with template lane_label after template load', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Simple Kanban')).toBeInTheDocument())
    // Simple Kanban has lane_label "Team"
    expect(screen.getByText(/First Team \(swimlane\)/i)).toBeInTheDocument()
  })

  it('shows default-board checkbox', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    await waitFor(() => expect(screen.getByLabelText('Set as my default board')).toBeInTheDocument())
  })

  it('shows default board tip when user has no default', async () => {
    const userWithNoDefault = { ...fakeUser, default_board_id: null }
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} user={userWithNoDefault} />)
    await waitFor(() => expect(screen.getByText(/Tip: Set a default to skip/i)).toBeInTheDocument())
  })

  it('does not show tip when user already has a default', async () => {
    const userWithDefault = { ...fakeUser, default_board_id: 5 }
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} user={userWithDefault} />)
    await waitFor(() => screen.getByLabelText('Set as my default board'))
    expect(screen.queryByText(/Tip: Set a default to skip/i)).not.toBeInTheDocument()
  })

  it('passes setAsDefault=true when checkbox is checked', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    render(<CreateBoardModal onConfirm={onConfirm} onCancel={vi.fn()} />)
    const user = userEvent.setup()
    // Wait for templates to load
    await waitFor(() => expect(screen.getByLabelText('Set as my default board')).toBeInTheDocument())
    const nameInput = screen.getByPlaceholderText(/e.g. Q3 Pipeline/i)
    await user.type(nameInput, 'My Board')
    await user.click(screen.getByLabelText('Set as my default board'))
    await user.click(screen.getByText('Create Board'))
    expect(onConfirm).toHaveBeenCalledWith('My Board', 'simple_kanban', '', true, false)
  })

  it('passes setAsDefault=false by default', async () => {
    const onConfirm = vi.fn().mockResolvedValue(undefined)
    render(<CreateBoardModal onConfirm={onConfirm} onCancel={vi.fn()} />)
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByLabelText('Set as my default board')).toBeInTheDocument())
    const nameInput = screen.getByPlaceholderText(/e.g. Q3 Pipeline/i)
    await user.type(nameInput, 'My Board')
    await user.click(screen.getByText('Create Board'))
    expect(onConfirm).toHaveBeenCalledWith('My Board', 'simple_kanban', '', false, false)
  })

  describe('example cards (#970)', () => {
    const HINT = 'They show how to move, open, and archive a card. You can clear them in one click.'
    const BLANK_HINT = 'Pick a template with columns to add example cards.'
    const LANE_HELP = "Example cards need a swimlane. If you leave this blank, we'll add one named General."
    const openModal = async (props: { hasNoBoards?: boolean } = {}) => {
      const onConfirm = vi.fn().mockResolvedValue(undefined)
      render(<CreateBoardModal onConfirm={onConfirm} onCancel={vi.fn()} {...props} />)
      await screen.findByText('Sales Pipeline')
      return { onConfirm, user: userEvent.setup(), box: screen.getByRole('checkbox', { name: 'Add three example cards' }) }
    }

    it('starts unchecked, and checked for someone with no boards; the hint describes it', async () => {
      const { box } = await openModal()
      expect(box).not.toBeChecked()
      expect(box).toHaveAccessibleDescription(HINT)
      expect(screen.queryByText(LANE_HELP)).not.toBeInTheDocument()
    })

    it('sends the choice, and says what a blank swimlane name does', async () => {
      const { box, user, onConfirm } = await openModal({ hasNoBoards: true })
      expect(box).toBeChecked()
      expect(screen.getByText(LANE_HELP)).toBeInTheDocument()
      const lane = screen.getByPlaceholderText('e.g. Engineering')
      await user.type(lane, 'Team A')
      expect(screen.queryByText(LANE_HELP)).not.toBeInTheDocument()
      await user.type(screen.getByPlaceholderText(/e.g. Q3 Pipeline/i), 'My Board')
      await user.click(screen.getByText('Create Board'))
      expect(onConfirm).toHaveBeenCalledWith('My Board', 'simple_kanban', 'Team A', false, true)
    })

    it('a blank template turns it off and sends false; switching back restores the choice', async () => {
      const { box, user, onConfirm } = await openModal({ hasNoBoards: true })
      await user.click(screen.getByText('Blank Board').closest('label')!)
      expect(box).toBeDisabled()
      expect(box).not.toBeChecked()
      expect(box).toHaveAccessibleDescription(BLANK_HINT)
      expect(screen.queryByText(LANE_HELP)).not.toBeInTheDocument()
      await user.type(screen.getByPlaceholderText(/e.g. Q3 Pipeline/i), 'My Board')
      await user.click(screen.getByText('Create Board'))
      expect(onConfirm).toHaveBeenLastCalledWith('My Board', 'blank', '', false, false)
      await user.click(screen.getByText('Sales Pipeline').closest('label')!)
      expect(box).toBeEnabled()
      expect(box).toBeChecked()
      await user.click(box)
      expect(box).not.toBeChecked()
    })
  })

  it('shows submission error when onConfirm rejects (#486)', async () => {
    const onConfirm = vi.fn().mockRejectedValue({
      response: { data: { detail: 'A board with this name already exists.' } },
    })
    render(<CreateBoardModal onConfirm={onConfirm} onCancel={vi.fn()} />)
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByLabelText('Set as my default board')).toBeInTheDocument())
    await user.type(screen.getByPlaceholderText(/e.g. Q3 Pipeline/i), 'My Board')
    await user.click(screen.getByText('Create Board'))
    expect(await screen.findByText('A board with this name already exists.')).toBeInTheDocument()
  })

  it('clears submission error when name input changes (#486)', async () => {
    const onConfirm = vi.fn().mockRejectedValue({ response: { data: { detail: 'Server error.' } } })
    render(<CreateBoardModal onConfirm={onConfirm} onCancel={vi.fn()} />)
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByLabelText('Set as my default board')).toBeInTheDocument())
    const nameInput = screen.getByPlaceholderText(/e.g. Q3 Pipeline/i)
    await user.type(nameInput, 'My Board')
    await user.click(screen.getByText('Create Board'))
    await screen.findByText('Server error.')
    await user.type(nameInput, '!')
    expect(screen.queryByText('Server error.')).not.toBeInTheDocument()
  })

  it('template options are radio inputs with correct name attribute (#482)', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Simple Kanban')).toBeInTheDocument())
    const radios = screen.getAllByRole('radio')
    expect(radios.length).toBeGreaterThan(0)
    radios.forEach((r) => expect(r).toHaveAttribute('name', 'template'))
  })

  it('template picker is wrapped in a fieldset with a legend (#482)', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Simple Kanban')).toBeInTheDocument())
    expect(screen.getByRole('group', { name: /template/i })).toBeInTheDocument()
  })

  it('selecting a template checks its radio input (#482)', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByText('Sales Pipeline')).toBeInTheDocument())
    const salesLabel = screen.getByText('Sales Pipeline').closest('label')!
    await user.click(salesLabel)
    const salesRadio = salesLabel.querySelector('input[type="radio"]') as HTMLInputElement
    expect(salesRadio.checked).toBe(true)
  })

  it('marks only the selected template with a check mark, not color alone (#2171)', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    const user = userEvent.setup()
    await waitFor(() => expect(screen.getByText('Sales Pipeline')).toBeInTheDocument())
    const salesLabel = screen.getByText('Sales Pipeline').closest('label')!
    await user.click(salesLabel)
    expect(within(salesLabel).getByTestId('template-selected-mark')).toBeInTheDocument()
    expect(screen.getAllByTestId('template-selected-mark')).toHaveLength(1)
    expect(screen.getByText('No preset columns')).toHaveClass('text-fg-tertiary') // #3586
    const blankLabel = screen.getByText('No preset columns').closest('label')!
    await user.click(blankLabel)
    expect(within(blankLabel).getByTestId('template-selected-mark')).toBeInTheDocument()
    expect(within(salesLabel).queryByTestId('template-selected-mark')).not.toBeInTheDocument()
  })

  it('reserves the check slot on an unselected template card so selecting never rewraps the name (#2171)', async () => {
    render(<CreateBoardModal onConfirm={vi.fn()} onCancel={vi.fn()} />)
    await waitFor(() => expect(screen.getByText('Sales Pipeline')).toBeInTheDocument())
    const salesLabel = screen.getByText('Sales Pipeline').closest('label')!
    expect(within(salesLabel).queryByTestId('template-selected-mark')).not.toBeInTheDocument()
    const slot = salesLabel.querySelector('span[aria-hidden="true"].shrink-0.w-3\\.5.h-3\\.5')
    expect(slot).not.toBeNull()
    expect(slot!.children).toHaveLength(0)
  })
})

describe('ImportBoardModal', () => {
  it('renders modal with file input', () => {
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={vi.fn()} onCancel={vi.fn()} />)
    expect(screen.getByText('Import Board')).toBeInTheDocument()
    expect(screen.getByText('Click to select a .json, .csv or .zip file')).toBeInTheDocument()
    expect(screen.getByText('Import')).toBeDisabled()
  })

  it('calls onCancel when cancel is clicked', async () => {
    const onCancel = vi.fn()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={vi.fn()} onCancel={onCancel} />)
    await userEvent.setup().click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledOnce()
  })
})

describe('MoveBoardModal', () => {
  it('renders modal with board name', () => {
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Move board')).toBeInTheDocument()
    expect(screen.getByText(/Test Board/)).toBeInTheDocument()
  })

  it('disables move button when selection unchanged', () => {
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Move')).toBeDisabled()
  })

  it('shows Personal (no group) option after loading', async () => {
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('Personal (no group)')).toBeInTheDocument()
  })

  it('shows cancel button', () => {
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Cancel')).toBeInTheDocument()
  })

  it('calls onClose when cancel is clicked', async () => {
    const onClose = vi.fn()
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={onClose} />)
    await userEvent.setup().click(screen.getByText('Cancel'))
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('shows loading state initially', () => {
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Loading groups…')).toBeInTheDocument()
  })

  it('enables move button when different selection is made', async () => {
    const boardInGroup: Board = { ...fakeBoard, group: 5 }
    render(<MoveBoardModal board={boardInGroup} onMoved={vi.fn()} onClose={vi.fn()} />)
    // Wait for groups to load
    const personalOption = await screen.findByText('Personal (no group)')
    await userEvent.setup().click(personalOption)
    expect(screen.getByText('Move')).not.toBeDisabled()
  })

  // #1373 — the listAllGroups() call used to be a floating promise: a rejection
  // left `groups` empty and `loading` false, rendering the same "No groups
  // available" message as a board with genuinely zero groups.
  it('shows a load error distinct from the empty state when listAllGroups fails', async () => {
    mockListGroups.mockRejectedValueOnce(new Error('network error'))
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByText('Could not load groups. Please try again.')).toBeInTheDocument()
    expect(screen.queryByText('No groups available.')).not.toBeInTheDocument()
  })

  const teamGroup = { id: 7, name: 'Team Group', parent: null, can_place_boards: true } as never
  const httpError = (status: number) =>
    new AxiosError('failed', 'ERR_BAD_REQUEST', undefined, undefined, { status } as never)

  it.each([403, 404])('shows the group-specific message when a group move is refused with %i', async (status) => {
    mockMoveBoardToGroup.mockRejectedValueOnce(httpError(status))
    const onMoved = vi.fn()
    const onClose = vi.fn()
    mockListGroups.mockResolvedValueOnce([teamGroup])
    render(<MoveBoardModal board={fakeBoard} onMoved={onMoved} onClose={onClose} />)
    const user = userEvent.setup()
    await user.click(await screen.findByText('Team Group'))
    await user.click(screen.getByText('Move'))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Could not move this board to that group'))
    expect(onMoved).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText('Move')).not.toBeDisabled()
    await waitFor(() => expect(screen.getByText('Move')).toHaveFocus())
  })

  it('says only an admin of the current group can move the board out when a move to personal is refused', async () => {
    mockMoveBoardToGroup.mockRejectedValueOnce(httpError(403))
    const boardInGroup: Board = { ...fakeBoard, group: 5 }
    render(<MoveBoardModal board={boardInGroup} onMoved={vi.fn()} onClose={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(await screen.findByText('Personal (no group)'))
    await user.click(screen.getByText('Move'))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Only an admin of that group (for a subgroup, of its top-level group) can move it.'))
  })

  it('shows a generic message when a move to personal fails', async () => {
    mockMoveBoardToGroup.mockRejectedValueOnce(httpError(500))
    const boardInGroup: Board = { ...fakeBoard, group: 5 }
    render(<MoveBoardModal board={boardInGroup} onMoved={vi.fn()} onClose={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(await screen.findByText('Personal (no group)'))
    await user.click(screen.getByText('Move'))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Could not move this board. Try again.'))
  })

  it('shows a generic message for a server error on a group move', async () => {
    mockMoveBoardToGroup.mockRejectedValueOnce(httpError(500))
    mockListGroups.mockResolvedValueOnce([teamGroup])
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    const user = userEvent.setup()
    await user.click(await screen.findByText('Team Group'))
    await user.click(screen.getByText('Move'))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Could not move this board. Try again.'))
  })
})

// #1692 — groups the caller cannot place boards into are blocked with a reason.
describe('MoveBoardModal group placement rights', () => {
  const lockedParent = { id: 10, name: 'Locked Parent', parent: null, can_place_boards: false } as never
  const openChild = { id: 11, name: 'Open Child', parent: 10, can_place_boards: true } as never
  const lockedLeaf = { id: 12, name: 'Locked Leaf', parent: null, can_place_boards: false } as never
  const lockedChild = { id: 13, name: 'Locked Child', parent: 10, can_place_boards: false } as never
  const rowFor = async (name: string) => (await screen.findByText(name)).closest('button')!

  beforeEach(() => { mockMoveBoardToGroup.mockClear() })

  it('blocks a group the caller cannot place into, with the reason as its description', async () => {
    mockListGroups.mockResolvedValueOnce([lockedLeaf, openChild])
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    const row = await rowFor('Locked Leaf')
    expect(row).toHaveAttribute('aria-disabled', 'true')
    expect(row).toHaveAccessibleDescription('Group admins only')
    expect(row).not.toHaveAttribute('title')
    expect(screen.getByText('Locked Leaf')).toHaveAttribute('title', 'Locked Leaf')
    expect(row).toHaveAttribute('aria-checked', 'false')
    // Clicking it does not change the selection.
    const personal = screen.getByText('Personal (no group)').closest('button')!
    expect(personal).toHaveAttribute('aria-checked', 'true')
    expect(personal).toHaveAttribute('role', 'radio')
    expect(within(personal).getByTestId('move-board-selected-mark')).toBeInTheDocument()
    expect(within(row).queryByTestId('move-board-selected-mark')).not.toBeInTheDocument()
    expect(screen.getByRole('radiogroup', { name: 'Destination group' })).toContainElement(personal)
    await userEvent.setup().click(row)
    expect(row).toHaveAttribute('aria-checked', 'false')
    expect(personal).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Move')).toBeDisabled()
    expect(mockMoveBoardToGroup).not.toHaveBeenCalled()
    expect(screen.queryByText(/only place boards in groups where you are an admin/)).not.toBeInTheDocument()
  })

  it('keeps the current group selectable and labelled when the caller cannot place into it', async () => {
    mockListGroups.mockResolvedValueOnce([lockedLeaf])
    const boardInLocked: Board = { ...fakeBoard, group: 12 }
    const onClose = vi.fn()
    render(<MoveBoardModal board={boardInLocked} onMoved={vi.fn()} onClose={onClose} />)
    const row = await rowFor('Locked Leaf')
    expect(row).not.toHaveAttribute('aria-disabled')
    expect(row).toHaveAttribute('aria-checked', 'true')
    expect(row).toHaveAccessibleDescription('Current group')
    expect(screen.queryByText('Group admins only')).not.toBeInTheDocument()
    const user = userEvent.setup()
    // Leaving a group needs admin standing on it, so Personal is blocked with
    // the reason; choosing the current group again stays possible.
    const personal = screen.getByRole('radio', { name: /Personal \(no group\)/ })
    expect(personal).toHaveAttribute('aria-disabled', 'true')
    expect(personal).toHaveAccessibleDescription('Current group admins only')
    await user.click(personal)
    expect(personal).toHaveAttribute('aria-checked', 'false')
    expect(screen.getByText('Move')).toBeDisabled()
    await user.click(row)
    expect(row).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByText('Move')).toBeDisabled()
    expect(mockMoveBoardToGroup).not.toHaveBeenCalled()
    expect(screen.getByText("Only an admin of this board's current group can move it out of that group.")).toBeInTheDocument()
  })

  it('opens a blocked parent with a placeable child and moves into the child', async () => {
    mockMoveBoardToGroup.mockResolvedValueOnce({ ...fakeBoard, group: 11 })
    mockListGroups.mockResolvedValueOnce([lockedParent, openChild])
    const onMoved = vi.fn()
    render(<MoveBoardModal board={fakeBoard} onMoved={onMoved} onClose={vi.fn()} />)
    const user = userEvent.setup()
    const toggle = await screen.findByRole('button', { name: 'Collapse Locked Parent' })
    expect(toggle).toHaveAttribute('aria-expanded', 'true')
    const childRow = await rowFor('Open Child')
    expect(childRow).not.toHaveAttribute('aria-disabled')
    expect(childRow).not.toHaveAttribute('aria-describedby')
    await user.click(childRow)
    await user.click(screen.getByText('Move'))
    await waitFor(() => expect(onMoved).toHaveBeenCalled())
    expect(mockMoveBoardToGroup).toHaveBeenCalledWith(fakeBoard.id, 11)
    // The toggle collapses and re-expands.
    await user.click(toggle)
    expect(screen.getByRole('button', { name: 'Expand Locked Parent' })).toHaveAttribute('aria-expanded', 'false')
  })

  it('starts collapsed when nothing below is choosable, and leaf rows have no toggle', async () => {
    mockListGroups.mockResolvedValueOnce([lockedParent, lockedChild])
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    const toggle = await screen.findByRole('button', { name: 'Expand Locked Parent' })
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('Locked Child')).not.toBeInTheDocument()
    await userEvent.setup().click(toggle)
    expect(await screen.findByText('Locked Child')).toBeInTheDocument()
    // Only the parent has a toggle; the leaf gets a non-focusable spacer.
    expect(screen.getAllByRole('button', { name: /^(Expand|Collapse) / })).toHaveLength(1)
  })

  it('starts open when the selected group is below a blocked parent', async () => {
    mockListGroups.mockResolvedValueOnce([lockedParent, lockedChild])
    const boardInChild: Board = { ...fakeBoard, group: 13 }
    render(<MoveBoardModal board={boardInChild} onMoved={vi.fn()} onClose={vi.fn()} />)
    expect(await screen.findByRole('button', { name: 'Collapse Locked Parent' })).toHaveAttribute('aria-expanded', 'true')
    expect(await rowFor('Locked Child')).toHaveAttribute('aria-checked', 'true')
  })
})

describe('CreateGroupModal', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('renders modal for top-level group', () => {
    render(<CreateGroupModal onCreated={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'New group' })).toBeInTheDocument()
  })

  it('renders modal for subgroup', () => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture reuses fakeBoard's shape loosely to stand in for a group parent
    const parent = { ...fakeBoard, name: 'Engineering', parent: null, can_place_boards: true } as any
    render(<CreateGroupModal parentGroup={parent} onCreated={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByRole('heading', { name: 'New group' })).toBeInTheDocument()
    expect(screen.getByText(/Will be created at/).parentElement).toHaveTextContent('Engineering')
  })

  it('disables create when name is empty', () => {
    render(<CreateGroupModal onCreated={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Create group')).toBeDisabled()
  })

  it('calls createGroup and transitions to post-creation state', async () => {
    const group = { id: 1, name: 'Engineering' }
    mockCreateGroup.mockResolvedValue(group)
    const onCreated = vi.fn()
    const onClose = vi.fn()

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Engineering')
    await user.click(screen.getByText('Create group'))

    expect(mockCreateGroup).toHaveBeenCalledWith({ name: 'Engineering', parent: null })
    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(group)
    })
    // Should show post-creation state with success title and subgroup input
    expect(screen.getByText(/Engineering created/)).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Subgroup name')).toBeInTheDocument()
    expect(screen.getByText('Done')).toBeInTheDocument()
  })

  it('transitions to post-creation state when creating a subgroup', async () => {
    const subgroup = { id: 2, name: 'Backend', parent: 1 }
    mockCreateGroup.mockResolvedValue(subgroup)
    const onCreated = vi.fn()
    const onClose = vi.fn()
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture reuses fakeBoard's shape loosely to stand in for a group parent
    const parent = { ...fakeBoard, id: 1, name: 'Engineering', parent: null, can_place_boards: true } as any

    render(<CreateGroupModal parentGroup={parent} onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. Backend'), 'Backend')
    await user.click(screen.getByText('Create group'))

    await waitFor(() => {
      expect(onCreated).toHaveBeenCalledWith(subgroup)
    })
    // Should show post-creation state for adding sub-subgroups
    expect(screen.getByText(/Backend created/)).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Subgroup name')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('adds subgroups in post-creation state', async () => {
    const group = { id: 1, name: 'Engineering' }
    const sub1 = { id: 2, name: 'Frontend', parent: 1 }
    const sub2 = { id: 3, name: 'Backend', parent: 1 }
    mockCreateGroup
      .mockResolvedValueOnce(group)
      .mockResolvedValueOnce(sub1)
      .mockResolvedValueOnce(sub2)
    const onCreated = vi.fn()

    render(<CreateGroupModal onCreated={onCreated} onClose={vi.fn()} />)
    const user = userEvent.setup()

    // Create the parent group
    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Engineering')
    await user.click(screen.getByText('Create group'))
    await waitFor(() => expect(screen.getByPlaceholderText('Subgroup name')).toBeInTheDocument())

    // Add first subgroup
    await user.type(screen.getByPlaceholderText('Subgroup name'), 'Frontend')
    await user.click(screen.getByText('+ Add'))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sub1))
    expect(screen.getByText('Frontend')).toBeInTheDocument()

    // Add second subgroup
    await user.type(screen.getByPlaceholderText('Subgroup name'), 'Backend')
    await user.click(screen.getByText('+ Add'))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(sub2))
    expect(screen.getByText('Backend')).toBeInTheDocument()

    // onCreated called 3 times total (parent + 2 subgroups)
    expect(onCreated).toHaveBeenCalledTimes(3)
  })

  it('shows ancestor breadcrumb in post-creation state for subgroups', async () => {
    const subgroup = { id: 5, name: 'Platform', parent: 3 }
    mockCreateGroup.mockResolvedValue(subgroup)
    const parent = {
      ...fakeBoard, id: 3, name: 'Engineering', parent: 1, can_place_boards: true,
      ancestors: [{ id: 1, name: 'Acme Corp' }],
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- test fixture reuses fakeBoard's shape loosely to stand in for a group parent
    } as any

    render(<CreateGroupModal parentGroup={parent} onCreated={vi.fn()} onClose={vi.fn()} />)
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. Backend'), 'Platform')
    await user.click(screen.getByText('Create group'))

    await waitFor(() => {
      // Breadcrumb should show: Acme Corp / Engineering / Platform
      expect(screen.getByText('Acme Corp')).toBeInTheDocument()
      expect(screen.getByText('Engineering')).toBeInTheDocument()
      expect(screen.getByText('Platform')).toBeInTheDocument()
    })
    expect(screen.getByLabelText('Group breadcrumb')).toBeInTheDocument()
  })

  it('does not show breadcrumb for top-level group', async () => {
    const group = { id: 1, name: 'Engineering' }
    mockCreateGroup.mockResolvedValue(group)

    render(<CreateGroupModal onCreated={vi.fn()} onClose={vi.fn()} />)
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Engineering')
    await user.click(screen.getByText('Create group'))

    await waitFor(() => expect(screen.getByText(/Engineering created/)).toBeInTheDocument())
    // Top-level group has only one breadcrumb part — breadcrumb nav should not render
    expect(screen.queryByLabelText('Group breadcrumb')).not.toBeInTheDocument()
  })

  it('Done button closes the modal', async () => {
    const group = { id: 1, name: 'Engineering' }
    mockCreateGroup.mockResolvedValue(group)
    const onClose = vi.fn()

    render(<CreateGroupModal onCreated={vi.fn()} onClose={onClose} />)
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Engineering')
    await user.click(screen.getByText('Create group'))
    await waitFor(() => expect(screen.getByText('Done')).toBeInTheDocument())

    await user.click(screen.getByText('Done'))
    expect(onClose).toHaveBeenCalled()
  })
})

describe('AddColumnModal', () => {
  it('offers a custom color after the presets (#2095)', () => {
    render(<AddColumnModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByRole('button', { name: 'Choose custom color' })).toBeInTheDocument()
  })

  it('renders modal', () => {
    render(<AddColumnModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Add Column', { selector: 'h2' })).toBeInTheDocument()
    expect(screen.getByPlaceholderText('e.g. In Progress')).toBeInTheDocument()
  })

  it('color swatch buttons have aria-label and aria-pressed', () => {
    render(<AddColumnModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /Select color/ })).toHaveLength(6)
    expect(screen.getByRole('button', { name: 'Select color Blue' })).toBeInTheDocument()
  })

  // #1373 — handleSave's createColumn() call used to be a floating promise:
  // pressing Enter on a failed save left the modal open with no error and no
  // indication the add had failed.
  it('shows an error and keeps the modal open when createColumn fails (Enter key)', async () => {
    mockCreateColumn.mockRejectedValueOnce(new Error('network error'))
    const onAdded = vi.fn()
    const onClose = vi.fn()
    render(<AddColumnModal boardId={1} onAdded={onAdded} onClose={onClose} />)
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. In Progress'), 'Review{Enter}')

    expect(await screen.findByText('Failed to add column. Please try again.')).toBeInTheDocument()
    expect(onAdded).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('ColumnSettingsDialog (was EditColumnModal)', () => {
  const renderDialog = (over: Partial<React.ComponentProps<typeof ColumnSettingsDialog>> = {}) => render(
    <ColumnSettingsDialog
      boardId={1}
      column={fakeColumn}
      onUpdated={vi.fn()}
      onClose={vi.fn()}
      {...over}
    />
  )

  it('renders the dialog with column data', () => {
    renderDialog()
    expect(screen.getByRole('dialog', { name: 'Column settings' })).toBeInTheDocument()
    expect(screen.getByDisplayValue('To Do')).toBeInTheDocument()
  })

  // #3115: the dialog's own Delete conflicted with the column menu's Delete column…, which is now the only one.
  it.each(['general', 'limits', 'entering', 'completion', 'stage'] as const)('has no Delete button in the %s section (#3115)', (section) => {
    renderDialog({ initialSection: section })
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument()
    expect(screen.queryByText(/Cannot delete/)).not.toBeInTheDocument()
  })

  it('has no Delete button in the read-only member form either (#3115)', () => {
    renderDialog({ readOnly: true })
    expect(screen.getByRole('dialog', { name: 'Column details' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /delete/i })).not.toBeInTheDocument()
  })

  // #1373 — handleSave's save call used to be a floating promise:
  // pressing Enter on a failed save left the modal open with no error and no
  // indication the save had failed.
  it('shows an error and keeps the modal open when the save fails (Enter key)', async () => {
    vi.mocked(saveColumnConfiguration).mockRejectedValueOnce(new Error('network error'))
    const onUpdated = vi.fn()
    const onClose = vi.fn()
    render(
      <ColumnSettingsDialog
        boardId={1}
        column={fakeColumn}
        onUpdated={onUpdated}
        onClose={onClose}
      />
    )
    const user = userEvent.setup()
    const nameInput = screen.getByDisplayValue('To Do')
    await user.clear(nameInput)
    await user.type(nameInput, 'Doing{Enter}')

    expect(await screen.findByText('Nothing was saved. Check your connection and try again. Your edits are kept.')).toBeInTheDocument()
    expect(onUpdated).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('EditSwimlaneModal', () => {
  it('renders modal with swimlane data', () => {
    render(
      <EditSwimlaneModal
        boardId={1}
        swimlane={fakeSwimlane}
        cardCount={0}
        onUpdated={vi.fn()}
        onDeleted={vi.fn()}
        onClose={vi.fn()}
      />
    )
    expect(screen.getByText('Edit Swimlane')).toBeInTheDocument()
    expect(screen.getByDisplayValue('Lane A')).toBeInTheDocument()
    expect(screen.getByText('Delete swimlane')).toBeInTheDocument()
  })

  it('shows delete confirmation when delete is clicked', async () => {
    render(
      <EditSwimlaneModal
        boardId={1}
        swimlane={fakeSwimlane}
        cardCount={0}
        onUpdated={vi.fn()}
        onDeleted={vi.fn()}
        onClose={vi.fn()}
      />
    )
    await userEvent.setup().click(screen.getByText('Delete swimlane'))
    expect(screen.getByText('Delete swimlane?')).toBeInTheDocument()
  })

  it('shows cannot delete when cards exist', async () => {
    render(
      <EditSwimlaneModal
        boardId={1}
        swimlane={fakeSwimlane}
        cardCount={5}
        onUpdated={vi.fn()}
        onDeleted={vi.fn()}
        onClose={vi.fn()}
      />
    )
    await userEvent.setup().click(screen.getByText('Delete swimlane'))
    expect(screen.getByText('Cannot delete swimlane')).toBeInTheDocument()
  })
})

describe('AddSwimlaneModal', () => {
  it('renders modal', () => {
    render(<AddSwimlaneModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getByText('Add Swimlane', { selector: 'h2' })).toBeInTheDocument()
    expect(screen.getByPlaceholderText('Swimlane name')).toBeInTheDocument()
    expect(screen.getByPlaceholderText('email@example.com')).toBeInTheDocument()
  })

  it('color swatch buttons have aria-label and aria-pressed', () => {
    render(<AddSwimlaneModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />)
    expect(screen.getAllByRole('button', { name: /Select color/ })).toHaveLength(8)
  })
})

describe('ForceChangePasswordModal', () => {
  beforeEach(() => { vi.clearAllMocks() })

  it('renders password change form', () => {
    render(<ForceChangePasswordModal user={fakeUser} onChanged={vi.fn()} />)
    expect(screen.getByText('Change your password')).toBeInTheDocument()
    expect(screen.getByText('Set new password')).toBeInTheDocument()
  })

  it('shows mismatch error', async () => {
    const { container } = render(<ForceChangePasswordModal user={fakeUser} onChanged={vi.fn()} />)
    const user = userEvent.setup()

    const passwordInputs = container.querySelectorAll('input[type="password"]')
    await user.type(passwordInputs[0] as HTMLElement, 'oldpassword')
    await user.type(passwordInputs[1] as HTMLElement, 'newpassword123')
    await user.type(passwordInputs[2] as HTMLElement, 'differentpassword')
    await user.click(screen.getByText('Set new password'))

    expect(screen.getByText('Passwords do not match.')).toBeInTheDocument()
  })

  it('shows short password error', async () => {
    const { container } = render(<ForceChangePasswordModal user={fakeUser} onChanged={vi.fn()} />)
    const user = userEvent.setup()
    const passwordInputs = container.querySelectorAll('input[type="password"]')
    await user.type(passwordInputs[0] as HTMLElement, 'oldpw')
    await user.type(passwordInputs[1] as HTMLElement, 'short')
    await user.type(passwordInputs[2] as HTMLElement, 'short')
    await user.click(screen.getByText('Set new password'))

    expect(screen.getByText('New password must be at least 12 characters.')).toBeInTheDocument()
  })

  it('calls changePassword on valid submit', async () => {
    mockChangePassword.mockResolvedValue({ detail: 'ok' })
    const onChanged = vi.fn()
    const { container } = render(<ForceChangePasswordModal user={fakeUser} onChanged={onChanged} />)
    const user = userEvent.setup()
    const passwordInputs = container.querySelectorAll('input[type="password"]')
    await user.type(passwordInputs[0] as HTMLElement, 'oldpassword1')
    await user.type(passwordInputs[1] as HTMLElement, 'newpassword1234')
    await user.type(passwordInputs[2] as HTMLElement, 'newpassword1234')
    await user.click(screen.getByText('Set new password'))

    expect(mockChangePassword).toHaveBeenCalledWith('oldpassword1', 'newpassword1234')
  })
})

// IME composition (#2167): a composing Enter confirms the candidate and must not submit.
describe('Enter during IME composition does not submit (#2167)', () => {
  const cases: Array<[string, () => void, string, () => unknown]> = [
    ['AddColumnModal', () => render(<AddColumnModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />), 'e.g. In Progress', () => mockCreateColumn],
    ['AddSwimlaneModal', () => render(<AddSwimlaneModal boardId={1} onAdded={vi.fn()} onClose={vi.fn()} />), 'Swimlane name', () => createSwimlane],
  ]
  it.each(cases)('%s', async (_name, renderIt, placeholder, getMock) => {
    const mock = getMock() as ReturnType<typeof vi.fn>
    mock.mockClear()
    mock.mockRejectedValue(new Error('boom'))
    renderIt()
    const input = screen.getByPlaceholderText(placeholder)
    fireEvent.change(input, { target: { value: 'ボード' } })
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(mock).not.toHaveBeenCalled()
    fireEvent.keyDown(input, { key: 'Enter' })
    await waitFor(() => expect(mock).toHaveBeenCalledOnce())
  })
})

describe('MoveBoardModal selected row token (#1353)', () => {
  it('fills the selected row with bg-primary-emphasis/20', async () => {
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    const row = (await screen.findByText('Personal (no group)')).closest('button')!
    expect(row).toHaveClass('bg-primary-emphasis/20')
    expect(row.className).not.toContain('bg-info/20')
  })
})

// #2184 — the destination list is a WAI-ARIA radio group: one Tab stop, arrow keys move focus and selection.
describe('MoveBoardModal radio-group keyboard (#2184)', () => {
  const g1 = { id: 21, name: 'Alpha', parent: null, can_place_boards: true } as never
  const g2 = { id: 22, name: 'Beta', parent: null, can_place_boards: true } as never
  const blocked = { id: 23, name: 'Locked', parent: null, can_place_boards: false } as never
  const radios = () => screen.getAllByRole('radio')
  const tabStops = () => radios().filter((r) => r.tabIndex === 0)

  async function open(groups: unknown[]) {
    mockListGroups.mockResolvedValueOnce(groups as never)
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    await screen.findByText('Alpha')
    return userEvent.setup()
  }

  it('has exactly one radio Tab stop, the checked row, and none of the other radios tabbable', async () => {
    await open([g1, g2])
    expect(tabStops()).toEqual([radios()[0]])
    expect(radios()[0]).toHaveAttribute('aria-checked', 'true')
    expect(radios().slice(1).every((r) => r.tabIndex === -1)).toBe(true)
  })

  it('moves the Tab stop to the first row when the checked row is hidden in a collapsed subtree', async () => {
    const parent = { id: 30, name: 'Parent', parent: null, can_place_boards: true } as never
    const child = { id: 31, name: 'Child', parent: 30, can_place_boards: true } as never
    mockListGroups.mockResolvedValueOnce([parent, child])
    render(<MoveBoardModal board={{ ...fakeBoard, group: 31 }} onMoved={vi.fn()} onClose={vi.fn()} />)
    const user = userEvent.setup()
    await screen.findByText('Child')
    expect(tabStops()).toHaveLength(1)
    expect(tabStops()[0]).toHaveAttribute('aria-checked', 'true')
    await user.click(screen.getByRole('button', { name: 'Collapse Parent' }))
    expect(tabStops()).toHaveLength(1)
    expect(tabStops()[0]).toHaveAccessibleName(/Personal/)
  })

  it('ArrowDown/ArrowRight select and focus the next row, wrapping at the end', async () => {
    const user = await open([g1, g2])
    radios()[0].focus()
    await user.keyboard('{ArrowDown}')
    expect(radios()[1]).toHaveFocus()
    expect(radios()[1]).toHaveAttribute('aria-checked', 'true')
    expect(radios()[0]).toHaveAttribute('aria-checked', 'false')
    expect(tabStops()).toEqual([radios()[1]])
    await user.keyboard('{ArrowRight}')
    expect(radios()[2]).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(radios()[0]).toHaveFocus()
    expect(radios()[0]).toHaveAttribute('aria-checked', 'true')
  })

  it('ArrowUp/ArrowLeft select and focus the previous row, wrapping at the start', async () => {
    const user = await open([g1, g2])
    radios()[0].focus()
    await user.keyboard('{ArrowUp}')
    expect(radios()[2]).toHaveFocus()
    expect(radios()[2]).toHaveAttribute('aria-checked', 'true')
    await user.keyboard('{ArrowLeft}')
    expect(radios()[1]).toHaveFocus()
    expect(radios()[1]).toHaveAttribute('aria-checked', 'true')
  })

  it('Home and End jump to the first and last row', async () => {
    const user = await open([g1, g2])
    radios()[0].focus()
    await user.keyboard('{End}')
    expect(radios()[2]).toHaveFocus()
    expect(radios()[2]).toHaveAttribute('aria-checked', 'true')
    await user.keyboard('{Home}')
    expect(radios()[0]).toHaveFocus()
    expect(radios()[0]).toHaveAttribute('aria-checked', 'true')
  })

  it('arrows traverse a blocked row without selecting it, and the checked row stays the Tab stop', async () => {
    const user = await open([g1, blocked, g2])
    const [personal, alpha, locked, beta] = radios()
    expect(locked).toHaveAttribute('aria-disabled', 'true')
    expect(locked.tabIndex).toBe(-1)
    await user.click(alpha) // selects Alpha
    expect(alpha).toHaveAttribute('aria-checked', 'true')
    await user.keyboard('{ArrowDown}') // lands on Locked, no selection
    expect(locked).toHaveFocus()
    expect(locked).toHaveAttribute('aria-checked', 'false')
    expect(alpha).toHaveAttribute('aria-checked', 'true')
    expect(tabStops()).toEqual([alpha])
    await user.keyboard('{ArrowDown}')
    expect(beta).toHaveFocus()
    expect(beta).toHaveAttribute('aria-checked', 'true')
    expect(personal).toHaveAttribute('aria-checked', 'false')
  })

  it('Home and End focus a blocked first/last row without selecting it', async () => {
    const user = await open([blocked, g1])
    const rows = radios()
    rows[1].focus()
    await user.keyboard('{End}')
    expect(rows[2]).toHaveAttribute('aria-checked', 'true')
    await user.keyboard('{ArrowUp}{ArrowUp}')
    expect(rows[0]).toHaveFocus() // Personal, selected
    expect(rows[0]).toHaveAttribute('aria-checked', 'true')
  })

  it('Space and Enter on a blocked row do not select it', async () => {
    const user = await open([g1, blocked, g2])
    const locked = radios()[2]
    locked.focus()
    await user.keyboard(' ')
    await user.keyboard('{Enter}')
    expect(locked).toHaveAttribute('aria-checked', 'false')
    expect(radios()[0]).toHaveAttribute('aria-checked', 'true')
  })

  it('arrow keys after clicking a blocked row go to its neighbor (ArrowDown to Beta, ArrowUp to Alpha)', async () => {
    const user = await open([g1, blocked, g2])
    const [, alpha, locked, beta] = radios()
    await user.click(locked)
    expect(locked).toHaveFocus()
    await user.keyboard('{ArrowDown}')
    expect(beta).toHaveFocus()
    await user.click(locked)
    await user.keyboard('{ArrowUp}')
    expect(alpha).toHaveFocus()
  })

  it('falls back to DOM order when the focused radio is not in the row list', async () => {
    const user = await open([g1, blocked, g2])
    const [, alpha, locked, beta] = radios()
    // Focus is on a row that has just left the list: simulate by a detached-index lookup via a clone-free path.
    locked.focus()
    const spy = vi.spyOn(Array.prototype, 'indexOf').mockImplementationOnce(() => -1)
    await user.keyboard('{ArrowDown}')
    spy.mockRestore()
    expect(beta).toHaveFocus()
    expect(alpha).toBeDefined()
  })

  it('keeps the expand/collapse toggle as its own Tab stop alongside the single radio stop', async () => {
    const parent = { id: 30, name: 'Parent', parent: null, can_place_boards: true } as never
    const child = { id: 31, name: 'Child', parent: 30, can_place_boards: true } as never
    mockListGroups.mockResolvedValueOnce([parent, child])
    render(<MoveBoardModal board={fakeBoard} onMoved={vi.fn()} onClose={vi.fn()} />)
    await screen.findByText('Parent')
    expect(screen.getByRole('button', { name: /Collapse Parent|Expand Parent/ }).tabIndex).toBe(0)
    expect(tabStops()).toHaveLength(1)
  })

  it('prevents the default of handled keys and ignores others', async () => {
    await open([g1])
    radios()[0].focus()
    expect(fireEvent.keyDown(radios()[0], { key: 'ArrowDown' })).toBe(false)
    expect(fireEvent.keyDown(radios()[0], { key: 'a' })).toBe(true)
    expect(fireEvent.keyDown(radios()[0], { key: 'ArrowDown', ctrlKey: true })).toBe(true)
  })
})
