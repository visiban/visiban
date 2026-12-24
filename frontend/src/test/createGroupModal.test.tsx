import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import CreateGroupModal from '../components/Group/CreateGroupModal'
import type { Group } from '../types'

vi.mock('../api/groups', () => ({
  createGroup: vi.fn(),
}))

import { createGroup } from '../api/groups'

const mockCreateGroup = createGroup as ReturnType<typeof vi.fn>

function makeGroup(overrides: Partial<Group> = {}): Group {
  return {
    health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
    id: 1,
    name: 'Engineering',
    description: '',
    owner: { id: 1, username: 'admin', display_name: 'Admin', avatar_url: '' },
    parent: null,
    parent_name: null,
    member_count: 1,
    board_count: 0,
    subgroup_count: 0,
    created_at: '2026-01-01T00:00:00Z',
    default_board_member_role: 'member',
    allowed_priorities: [],
    shared_labels: [],
    is_starred: false,
    navigation_only: false,
    can_place_boards: false,
    ...overrides,
  }
}

describe('CreateGroupModal', () => {
  const onCreated = vi.fn()
  const onClose = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
  })

  // ----------------------------------------------------------------
  // Rendering
  // ----------------------------------------------------------------

  it('renders with title "New group" when no parent is provided', () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    expect(screen.getByRole('heading', { name: 'New group' })).toBeInTheDocument()
  })

  it('renders title reflecting the parent group name when parentGroup is provided', () => {
    const parent = makeGroup({ name: 'Engineering' , can_place_boards: true })
    render(<CreateGroupModal parentGroup={parent} onCreated={onCreated} onClose={onClose} />)
    expect(screen.getByRole('heading', { name: 'New group' })).toBeInTheDocument()
    expect(screen.getByText(/Will be created at/).parentElement).toHaveTextContent('Engineering')
  })

  it('renders Name input and Create button', () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    expect(screen.getByPlaceholderText('e.g. Engineering')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /create/i })).toBeInTheDocument()
  })

  // ----------------------------------------------------------------
  // Disabled state — empty name
  // ----------------------------------------------------------------

  it('disables the Create button when the name field is empty', () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    expect(screen.getByRole('button', { name: /create/i })).toBeDisabled()
  })

  it('enables the Create button once a non-whitespace name is entered', async () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    await userEvent.setup().type(screen.getByPlaceholderText('e.g. Engineering'), 'Infra')
    expect(screen.getByRole('button', { name: /create/i })).not.toBeDisabled()
  })

  // ----------------------------------------------------------------
  // Enter key — happy path
  // ----------------------------------------------------------------

  it('calls createGroup with trimmed name when Enter is pressed on the Name input', async () => {
    const created = makeGroup({ name: 'Infra' })
    mockCreateGroup.mockResolvedValue(created)

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()
    const input = screen.getByPlaceholderText('e.g. Engineering')

    await user.type(input, 'Infra')
    await user.keyboard('{Enter}')

    expect(mockCreateGroup).toHaveBeenCalledOnce()
    expect(mockCreateGroup).toHaveBeenCalledWith({ name: 'Infra', parent: null })
  })

  it('calls onCreated with the returned group after Enter-key submit', async () => {
    const created = makeGroup({ name: 'Infra' })
    mockCreateGroup.mockResolvedValue(created)

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Infra')
    await user.keyboard('{Enter}')

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
  })

  it('passes the parent group id when Enter is pressed in a subgroup modal', async () => {
    const parent = makeGroup({ id: 7, name: 'Engineering' , can_place_boards: true })
    const created = makeGroup({ id: 99, name: 'Frontend', parent: 7 })
    mockCreateGroup.mockResolvedValue(created)

    render(<CreateGroupModal parentGroup={parent} onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    // When parentGroup is set the placeholder reflects the context ("e.g. Backend" not "e.g. Engineering")
    await user.type(screen.getByPlaceholderText('e.g. Backend'), 'Frontend')
    await user.keyboard('{Enter}')

    expect(mockCreateGroup).toHaveBeenCalledWith({ name: 'Frontend', parent: 7 })
  })

  // ----------------------------------------------------------------
  // Enter key — empty name must NOT submit
  // ----------------------------------------------------------------

  it('does NOT call createGroup when Enter is pressed with an empty name', async () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    // Focus the input without typing, then press Enter
    await user.click(screen.getByPlaceholderText('e.g. Engineering'))
    await user.keyboard('{Enter}')

    expect(mockCreateGroup).not.toHaveBeenCalled()
  })

  it('does NOT call createGroup when Enter is pressed with a whitespace-only name', async () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), '   ')
    await user.keyboard('{Enter}')

    expect(mockCreateGroup).not.toHaveBeenCalled()
  })

  // ----------------------------------------------------------------
  // Button-click submit (sanity parity)
  // ----------------------------------------------------------------

  it('calls createGroup when the Create button is clicked with a valid name', async () => {
    const created = makeGroup({ name: 'Design' })
    mockCreateGroup.mockResolvedValue(created)

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Design')
    await user.click(screen.getByRole('button', { name: /create/i }))

    expect(mockCreateGroup).toHaveBeenCalledOnce()
  })

  // ----------------------------------------------------------------
  // Loading state
  // ----------------------------------------------------------------

  it('shows "Creating…" on the button while the API call is in flight', async () => {
    // Never resolve so the saving state remains visible
    mockCreateGroup.mockReturnValue(new Promise(() => {}))

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Ops')
    await user.keyboard('{Enter}')

    expect(await screen.findByText('Creating…')).toBeInTheDocument()
  })

  // ----------------------------------------------------------------
  // Success feedback
  // ----------------------------------------------------------------

  it('transitions to post-creation state after a successful save', async () => {
    const created = makeGroup({ name: 'Ops' })
    mockCreateGroup.mockResolvedValue(created)

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Ops')
    await user.keyboard('{Enter}')

    // Modal transitions to post-creation phase: title shows "Ops created" and
    // the original name input is replaced by the subgroup input
    await waitFor(() =>
      expect(screen.getByText(/Ops created/)).toBeInTheDocument()
    )
    expect(screen.getByPlaceholderText('Subgroup name')).toBeInTheDocument()
    expect(screen.queryByPlaceholderText('e.g. Engineering')).not.toBeInTheDocument()
  })

  it('hides the breadcrumb "/" dividers from assistive tech in the post-creation state (#2012)', async () => {
    const parent = makeGroup({ id: 5, name: 'Engineering' , can_place_boards: true })
    mockCreateGroup.mockResolvedValue(makeGroup({ id: 6, name: 'Ops' }))
    render(<CreateGroupModal parentGroup={parent} onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()
    await user.type(screen.getByPlaceholderText('e.g. Backend'), 'Ops')
    await user.keyboard('{Enter}')
    const nav = await screen.findByRole('navigation', { name: 'Group breadcrumb' })
    expect(within(nav).getByText('/')).toHaveAttribute('aria-hidden', 'true')
  })

  it('shows a Done button (not Cancel) in the post-creation state', async () => {
    const created = makeGroup({ name: 'Ops' })
    mockCreateGroup.mockResolvedValue(created)

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Ops')
    await user.keyboard('{Enter}')

    // Post-creation phase uses "Done" (not "Cancel") since the group already exists
    await waitFor(() => expect(screen.getByText("Done")).toBeInTheDocument())
    expect(screen.queryByText("Cancel")).not.toBeInTheDocument()
  })

  // ----------------------------------------------------------------
  // Error state
  // ----------------------------------------------------------------

  it('shows a server-provided error message when createGroup rejects with a detail error', async () => {
    mockCreateGroup.mockRejectedValue({
      response: { data: { detail: 'A group with this name already exists.' } },
    })

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Duplicate')
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(screen.getByText('A group with this name already exists.')).toBeInTheDocument()
    )
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('shows a server-provided error message when createGroup rejects with a name field error', async () => {
    mockCreateGroup.mockRejectedValue({
      response: { data: { name: ['This field may not be blank.'] } },
    })

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Bad')
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(screen.getByText('This field may not be blank.')).toBeInTheDocument()
    )
  })

  it('shows the server message when createGroup rejects with a parent field error', async () => {
    mockCreateGroup.mockRejectedValue({
      response: { data: { parent: ['Select a parent group you administer.'] } },
    })

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Sub')
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(screen.getByText('Select a parent group you administer.')).toBeInTheDocument()
    )
    expect(onCreated).not.toHaveBeenCalled()
  })

  it('shows the server message when a subgroup create rejects with a parent field error', async () => {
    const parentCreated = makeGroup({ id: 5, name: 'Infra' })
    mockCreateGroup.mockResolvedValueOnce(parentCreated)

    render(<CreateGroupModal parentGroup={makeGroup({ id: 2, name: 'Platform' , can_place_boards: true })} onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Backend'), 'Infra')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByPlaceholderText('Subgroup name')).toBeInTheDocument())

    mockCreateGroup.mockRejectedValueOnce({
      response: { data: { parent: ['Select a parent group you administer.'] } },
    })
    await user.type(screen.getByPlaceholderText('Subgroup name'), 'Child')
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(screen.getByText('Select a parent group you administer.')).toBeInTheDocument()
    )
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(onCreated).toHaveBeenCalledWith(parentCreated)
  })

  it('shows a fallback error message when the API rejects with no structured body', async () => {
    mockCreateGroup.mockRejectedValue(new Error('Network Error'))

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Oops')
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(screen.getByText('Failed to create group.')).toBeInTheDocument()
    )
  })

  // ----------------------------------------------------------------
  // Subgroup Enter-key submit — rejection path (#1375)
  // ----------------------------------------------------------------

  it('shows a subgroup error when Enter is pressed in the subgroup input and createGroup rejects', async () => {
    const parentCreated = makeGroup({ id: 5, name: 'Infra' })
    mockCreateGroup.mockResolvedValueOnce(parentCreated)

    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    // Create the parent group first to reach the post-creation phase.
    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Infra')
    await user.keyboard('{Enter}')
    await waitFor(() => expect(screen.getByPlaceholderText('Subgroup name')).toBeInTheDocument())

    mockCreateGroup.mockRejectedValueOnce({
      response: { data: { detail: 'A group with this name already exists.' } },
    })

    await user.type(screen.getByPlaceholderText('Subgroup name'), 'Duplicate')
    await user.keyboard('{Enter}')

    await waitFor(() =>
      expect(screen.getByText('A group with this name already exists.')).toBeInTheDocument()
    )
    // Only the parent creation reached onCreated — the failed subgroup never did.
    expect(onCreated).toHaveBeenCalledTimes(1)
    expect(onCreated).toHaveBeenCalledWith(parentCreated)
  })

  // ----------------------------------------------------------------
  // Description character counter
  // ----------------------------------------------------------------

  it('disables Create when description exceeds 500 characters', async () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const user = userEvent.setup()

    await user.type(screen.getByPlaceholderText('e.g. Engineering'), 'Valid Name')
    // Use fireEvent.change for the large string — userEvent.type fires one event
    // per character and is too slow for 500+ chars in CI's default 5 s timeout.
    fireEvent.change(screen.getByPlaceholderText('What is this group for?'), {
      target: { value: 'x'.repeat(501) },
    })

    expect(screen.getByRole('button', { name: /create/i })).toBeDisabled()
  })

  // ----------------------------------------------------------------
  // Cancel / close
  // ----------------------------------------------------------------

  it('calls onClose when the Cancel button is clicked', async () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    await userEvent.setup().click(screen.getByRole('button', { name: /cancel/i }))
    expect(onClose).toHaveBeenCalledOnce()
  })

  // ----------------------------------------------------------------
  // Accessibility
  // ----------------------------------------------------------------

  it('Name input is focusable and reachable by placeholder text', () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    const input = screen.getByPlaceholderText('e.g. Engineering')
    expect(input).toBeInTheDocument()
    expect(input.tagName).toBe('INPUT')
  })

  it('Create button is reachable by role', () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    expect(screen.getByRole('button', { name: /create/i })).toBeInTheDocument()
  })

  // #3454: below 640px the dialog is the shared bottom sheet, in both steps. The placement classes
  // are max-sm only, so jsdom asserts the marker and classes; the geometry is in Playwright.
  it('is a phone bottom sheet whose body scrolls between a header and footer', () => {
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    expect(screen.getByRole('dialog')).toHaveAttribute('data-placement', 'bottom')
    const body = screen.getByLabelText('Name').closest('.overflow-y-auto')
    expect(body).toHaveClass('min-h-0')
    expect(screen.getByRole('dialog').className).toContain('max-h-[calc(100dvh-2rem')
    expect(body).not.toContainElement(screen.getByRole('button', { name: 'Create group' }))
  })

  it('stays a bottom sheet after creating, with Done below the scrolling body', async () => {
    mockCreateGroup.mockResolvedValue(makeGroup({ name: 'Infra' }))
    render(<CreateGroupModal onCreated={onCreated} onClose={onClose} />)
    await userEvent.setup().type(screen.getByLabelText('Name'), 'Infra{Enter}')
    const done = await screen.findByRole('button', { name: 'Done' })
    expect(screen.getByRole('dialog', { name: 'Infra created' })).toHaveAttribute('data-placement', 'bottom')
    const body = screen.getByRole('textbox', { name: 'Add Subgroups' }).closest('.overflow-y-auto')
    expect(body).toHaveClass('min-h-0')
    expect(body).not.toContainElement(done)
  })
})

// #3460
describe('CreateGroupModal short screens and focus (#3460)', () => {
  it('keeps focus in the labeled, read-only subgroup input while "+ Add" saves, and submits once', async () => {
    const user = userEvent.setup()
    let finish: (g: unknown) => void = () => {}
    vi.mocked(createGroup)
      .mockReset()
      .mockResolvedValueOnce({ id: 1, name: 'Parent', parent: null } as never)
      .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }) as never)
    render(<CreateGroupModal onCreated={() => {}} onClose={() => {}} />)
    await user.type(screen.getByLabelText('Name'), 'Parent{Enter}')
    const sub = await screen.findByRole('textbox', { name: 'Add Subgroups' })
    await user.type(sub, 'Child')
    await user.click(screen.getByRole('button', { name: '+ Add' }))
    expect(sub).toHaveFocus()
    expect(sub).toHaveAttribute('readonly')
    await user.keyboard('{Enter}')
    expect(createGroup).toHaveBeenCalledTimes(2)
    finish({ id: 2, name: 'Child', parent: 1 })
    await waitFor(() => expect(sub).toHaveValue(''))
    expect(sub).toHaveFocus()
  })
})
