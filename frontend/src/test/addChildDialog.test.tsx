import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AxiosError } from 'axios'
import AddChildDialog from '../components/Card/AddChildDialog'
import { addChild, getChildBoardOptions } from '../api/cards'
import { getBoardFull, patchBoard } from '../api/boards'
import type { ChildBoardOptions } from '../types'
import { findFilledAlert, filledAlert } from "./findAlert";
import { pickOption } from './pickOption'

vi.mock('../api/cards', () => ({ addChild: vi.fn(), getChildBoardOptions: vi.fn() }))
vi.mock('../api/boards', () => ({ getBoardFull: vi.fn(), patchBoard: vi.fn() }))

const BASE: ChildBoardOptions = {
  fixed_board: null,
  default: null,
  can_set_default: false,
  boards: [{ id: 7, name: 'Delivery', can_set_default: false }, { id: 8, name: 'Ops', can_set_default: false }],
}

function axiosError(status: number, data: unknown = {}) {
  const e = new AxiosError('x')
  e.response = { status, data } as never
  return e
}

function setup(options: ChildBoardOptions, props: Partial<React.ComponentProps<typeof AddChildDialog>> = {}) {
  vi.mocked(getChildBoardOptions).mockResolvedValue(options)
  const onClose = vi.fn()
  const onAdded = vi.fn()
  render(<AddChildDialog boardId={1} boardName="Pipeline" cardId={5} onClose={onClose} onAdded={onAdded} {...props} />)
  return { onClose, onAdded, user: userEvent.setup() }
}

async function choose(user: ReturnType<typeof userEvent.setup>, name: string) {
  await user.click(await screen.findByRole('combobox', { name: /Board for the child card/ }))
  await user.click(await screen.findByRole('option', { name }))
}

beforeEach(() => {
  vi.clearAllMocks()
  // clearAllMocks keeps implementations; a role read left by one test must not answer the next.
  vi.mocked(getBoardFull).mockReset()
})

describe('AddChildDialog help links (#2592)', () => {
  it('offers Which tool? at the title hint and a planned-children link under Needed', async () => {
    setup(BASE, { laterColumns: [{ id: 3, name: 'Review' }] })
    await screen.findByRole('dialog', { name: 'Add child' })
    expect(screen.getByRole('link', { name: /Which tool\? about choosing between/ })).toHaveAttribute('href', expect.stringContaining('/features/breaking-work-down/#which-tool'))
    expect(screen.getByRole('link', { name: /About planned children about planned children, opens docs/ })).toHaveAttribute('href', expect.stringContaining('/features/child-cards/#planned-child'))
    // #2278 artboard comparison: links that follow a text-xs hint match its size.
    expect(screen.getByRole('link', { name: /Which tool\? about choosing between/ })).toHaveClass('text-xs')
    expect(screen.getByRole('link', { name: /About planned children about planned children, opens docs/ })).toHaveClass('text-xs')
  })

  it('carries one child-cards link', async () => {
    setup(BASE)
    await screen.findByRole('dialog', { name: 'Add child' })
    const link = screen.getByRole('link', { name: 'Learn more about child cards, opens docs' })
    expect(link).toHaveAttribute('href', expect.stringContaining('/features/child-cards/#child-cards'))
  })

  it('keeps the child-cards link when the children board is fixed', async () => {
    setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: true } })
    await screen.findByRole('dialog', { name: 'Add child' })
    expect(screen.getAllByRole('link', { name: 'Learn more about child cards, opens docs' })).toHaveLength(1)
  })

  it('a parent whose children board is fixed (children turned off since) shows the same Which tool? link', async () => {
    setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: true } })
    await screen.findByRole('dialog', { name: 'Add child' })
    expect(screen.getByRole('link', { name: /Which tool\? about choosing between/ })).toBeInTheDocument()
  })
})

describe('AddChildDialog (#2208)', () => {
  it('member with no default: "Choose a board", Add child disabled until a board and a title are given', async () => {
    const { user, onAdded } = setup(BASE)
    const dialog = await screen.findByRole('dialog', { name: 'Add child' })
    expect(dialog).toHaveTextContent('Where should this child go?')
    expect(dialog).toHaveTextContent('Pipeline hasn\'t chosen where new child cards go.')
    expect(dialog).toHaveTextContent('A board admin can set one so this step is skipped.')
    expect(screen.getByText('Choose a board')).toBeInTheDocument()
    const primary = screen.getByRole('button', { name: 'Add child' })
    expect(primary).toBeDisabled()
    await user.type(screen.getByLabelText('Title'), 'Write the plan')
    expect(primary).toBeDisabled()
    // #2542: a static hint tells a child card from a checklist item, tied to the Title field.
    expect(screen.getByLabelText('Title')).toHaveAccessibleDescription('A child card has its own workflow on another board. For a simple to-do, use the checklist.')
    expect(screen.getByTestId('child-title-hint')).toHaveClass('text-xs', 'text-fg-muted')
    // The link follows the text-xs "A board admin can set one" hint, so it matches that size, not base.
    expect(screen.getByRole('link', { name: /child cards/i })).toHaveClass('text-xs')
    await choose(user, 'Delivery')
    const go = screen.getByRole('button', { name: 'Add to Delivery' })
    expect(go).toBeEnabled()
    vi.mocked(addChild).mockResolvedValue({} as never)
    await user.click(go)
    expect(addChild).toHaveBeenCalledWith(1, 5, { board_id: 7, title: 'Write the plan', apply_default_team: false })
    expect(patchBoard).not.toHaveBeenCalled()
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({ boardName: 'Delivery', title: 'Write the plan' }))
  })

  it('preselects the default board, so the button already reads "Add to Delivery"', async () => {
    setup({ ...BASE, default: { id: 7, name: 'Delivery' }, can_set_default: true })
    expect(await screen.findByRole('button', { name: 'Add to Delivery' })).toBeDisabled() // title still empty
    expect(screen.queryByText(/hasn't chosen where new child cards go/)).toBeNull()
    expect(screen.queryByRole('checkbox')).toBeNull()
  })

  it('an admin of both boards can make the choice the default: one follow-up PATCH', async () => {
    const { user, onAdded } = setup({
      ...BASE, can_set_default: true,
      boards: [{ id: 7, name: 'Delivery', can_set_default: true }],
    })
    await choose(user, 'Delivery')
    await user.type(screen.getByLabelText('Title'), 'Task')
    await user.click(screen.getByRole('checkbox', { name: 'Use Delivery as the default for Pipeline' }))
    vi.mocked(addChild).mockResolvedValue({} as never)
    vi.mocked(patchBoard).mockResolvedValue({} as never)
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(onAdded).toHaveBeenCalled())
    expect(patchBoard).toHaveBeenCalledWith(1, { default_child_board: 7 })
  })

  it('an admin of this board who does not administer the chosen board sees the hint, not the checkbox', async () => {
    const { user } = setup({
      ...BASE, can_set_default: true,
      boards: [{ id: 7, name: 'Delivery', can_set_default: false }],
    })
    await choose(user, 'Delivery')
    expect(screen.queryByRole('checkbox')).toBeNull()
    expect(screen.getByRole('dialog')).toHaveTextContent('A board admin can set one so this step is skipped.')
  })

  it('a refused default PATCH does not undo the add', async () => {
    const { user, onAdded } = setup({ ...BASE, can_set_default: true, boards: [{ id: 7, name: 'Delivery', can_set_default: true }] })
    await choose(user, 'Delivery')
    await user.type(screen.getByLabelText('Title'), 'Task')
    await user.click(screen.getByRole('checkbox'))
    vi.mocked(addChild).mockResolvedValue({} as never)
    vi.mocked(patchBoard).mockRejectedValue(axiosError(400))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(onAdded).toHaveBeenCalled())
  })

  it('a fixed board replaces the select', async () => {
    setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: true } })
    expect(await screen.findByText(/New children go there too/)).toHaveTextContent('Ops')
    expect(screen.queryByText('Board for the child card')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add to Ops' })).toBeDisabled()
  })

  it('a fixed board the viewer cannot add to disables Add child and says why', async () => {
    setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: false } })
    await waitFor(() => expect(filledAlert()).toHaveTextContent("you can't add cards there"))
    expect(filledAlert()).toHaveTextContent('Ops')
    expect(screen.getByRole('button', { name: 'Add to Ops' })).toBeDisabled()
    expect(screen.queryByLabelText('Title')).toBeNull()
    expect(screen.queryByText(/no longer available/)).toBeNull()
  })

  it('a fixed board that fails the child rule says why, from the unavailable list (#2719)', async () => {
    setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: false }, unavailable: [{ id: 8, name: 'Ops', reason: 'no_swimlane' }] })
    await waitFor(() => expect(filledAlert()).toHaveTextContent('add a swimlane first'))
  })

  it('a fixed board refused with no unavailable entry gets generic copy that names the swimlane (#2719)', async () => {
    setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: false }, unavailable: [] })
    const alert = await findFilledAlert()
    expect(alert).toHaveTextContent('member access')
    expect(alert).toHaveTextContent('swimlane')
  })

  it('a failed "use as default" write is reported to the caller after the child is added', async () => {
    const { user, onAdded } = setup({ ...BASE, can_set_default: true, boards: [{ id: 7, name: 'Delivery', can_set_default: true }] })
    vi.mocked(addChild).mockResolvedValue({} as never)
    vi.mocked(patchBoard).mockRejectedValue(new Error('nope'))
    await choose(user, 'Delivery')
    await user.click(screen.getByRole('checkbox'))
    await user.type(screen.getByLabelText('Title'), 'Task')
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(onAdded).toHaveBeenCalledWith({ boardName: 'Delivery', title: 'Task', defaultNotSet: true }))
  })

  it('names the child board in the title and the parent card and column in the header line (#2209)', async () => {
    setup({ ...BASE, default: { id: 7, name: 'Delivery' } }, { parentTitle: 'Acme: platform renewal', parentColumn: 'Qualify' })
    const dialog = await screen.findByRole('dialog', { name: 'Add child to Delivery' })
    expect(dialog).toHaveTextContent('Parent: Acme: platform renewal · Qualify')
    expect(dialog).not.toHaveTextContent('Where should this child go?')
  })

  it('a hidden fixed board disables Add child', async () => {
    setup({ ...BASE, fixed_board: { hidden: true } })
    await waitFor(() => expect(filledAlert()).toHaveTextContent("on a board you can't open"))
    expect(screen.getByRole('button', { name: 'Add child' })).toBeDisabled()
    expect(screen.queryByLabelText('Title')).toBeNull()
  })

  it('says so when no board can take children', async () => {
    setup({ ...BASE, boards: [] })
    expect(await screen.findByText(/No board can take new children from Pipeline/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add child' })).toBeDisabled()
  })

  it('a 404 says the board is gone and re-reads the options', async () => {
    const { user } = setup({ ...BASE, default: { id: 7, name: 'Delivery' } })
    await user.type(await screen.findByLabelText('Title'), 'Task')
    vi.mocked(addChild).mockRejectedValue(axiosError(404))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('That board is no longer available'))
    await waitFor(() => expect(getChildBoardOptions).toHaveBeenCalledTimes(2))
    expect(screen.getByRole('button', { name: 'Add to Delivery' })).toBeEnabled()
  })

  it('shows a 400 rule message, and a generic line for anything else', async () => {
    const { user } = setup({ ...BASE, default: { id: 7, name: 'Delivery' } })
    await user.type(await screen.findByLabelText('Title'), 'Task')
    // The real body of a link rule is CodedValidationError's `{code, detail}`: the detail is shown, never the code.
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(400, { code: 'children_limit', detail: 'A card can have at most 100 children.' }))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('A card can have at most 100 children.'))
    expect(filledAlert()).not.toHaveTextContent('children_limit')
    // A code with no detail maps to its copy (#2447), never the raw `parent_archived`.
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(400, { code: 'parent_archived' }))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('That card is archived. Restore it before adding children.'))
    expect(filledAlert()).not.toHaveTextContent('parent_archived')
    // A field error still shows its first message.
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(400, { title: ['This field may not be blank.'] }))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('This field may not be blank.'))
    vi.mocked(addChild).mockRejectedValueOnce(new Error('boom'))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Couldn't add the child"))
  })

  it.each([
    ['can set the default there (admin of the child board)', { ...BASE, boards: [{ id: 7, name: 'Delivery', can_set_default: true }], default: { id: 7, name: 'Delivery' } }, {}],
    ['is admin of the fixed child board', { ...BASE, fixed_board: { hidden: false as const, id: 8, name: 'Ops', can_add: true } }, { childBoard: { id: 8, role: 'admin' } }],
    ['is site admin on the fixed child board', { ...BASE, fixed_board: { hidden: false as const, id: 8, name: 'Ops', can_add: true } }, { childBoard: { id: 8, role: 'site_admin' } }],
  ])('a limit refusal points a board admin at the settings when the viewer %s (#3559)', async (_n, options, props) => {
    const { user } = setup(options, props)
    await user.type(await screen.findByLabelText('Title'), 'Child')
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(409, { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 3, wip_limit: 3 }))
    await user.click(screen.getByRole('button', { name: /^Add to / }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('Move a card out of "Doing" first, or raise the limit in Column settings.'))
  })

  it('a member of the fixed child board keeps the non-admin wording (#3559)', async () => {
    const { user } = setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: true } }, { childBoard: { id: 8, role: 'member' } })
    await user.type(await screen.findByLabelText('Title'), 'Child')
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(409, { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 3, wip_limit: 3 }))
    await user.click(screen.getByRole('button', { name: /^Add to / }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('or ask a board admin to raise the limit.'))
  })

  const LIMIT = { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 3, wip_limit: 3 }

  it.each([
    ['is admin of the target board only', () => Promise.resolve({ current_user_role: 'admin' }), 'or raise the limit in Column settings.'],
    ['is a member of the target board', () => Promise.resolve({ current_user_role: 'member' }), 'or ask a board admin to raise the limit.'],
    ['cannot be read', () => Promise.reject(new Error('nope')), 'or ask a board admin to raise the limit.'],
  ])('reads the target board role on a first-child limit refusal: the viewer %s (#3559)', async (_n, read, text) => {
    vi.mocked(getBoardFull).mockImplementation(read as never)
    const { user } = setup(BASE)
    await choose(user, 'Delivery')
    await user.type(screen.getByLabelText('Title'), 'Child')
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(409, LIMIT))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent(text))
    expect(getBoardFull).toHaveBeenCalledWith(7)
  })

  it('can be canceled while the role is read, and drops a refusal for a board no longer picked (#3559)', async () => {
    let answer!: (v: never) => void
    vi.mocked(getBoardFull).mockImplementation(() => new Promise((res) => { answer = res }))
    const { user, onClose } = setup(BASE)
    await choose(user, 'Delivery')
    await user.type(screen.getByLabelText('Title'), 'Child')
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(409, LIMIT))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    await choose(user, 'Ops')
    answer({ current_user_role: 'admin' } as never)
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add to Ops' })).toBeEnabled())
    expect(screen.queryByText(/is at its limit/)).not.toBeInTheDocument()
  })

  it('a column-limit refusal names the cause and the next step (#3231)', async () => {
    const { user } = setup({ ...BASE, default: { id: 7, name: 'Delivery' } })
    await user.type(await screen.findByLabelText('Title'), 'Task')
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(409, { code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 3, wip_limit: 3 }))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('"Doing" is at its limit of 3 cards (3 active). Move a card out of "Doing" first, or ask a board admin to raise the limit.'))
    vi.mocked(addChild).mockRejectedValueOnce(axiosError(409, { code: 'wip_hard_blocked', column_name: 'Doing', current_count: 1, wip_limit: 1 }))
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    await waitFor(() => expect(filledAlert()).toHaveTextContent('To unblock, move a card out of "Doing", or ask an admin to raise the WIP limit.'))
    expect(filledAlert()).not.toHaveTextContent("Couldn't add the child")
    expect(getChildBoardOptions).toHaveBeenCalledTimes(1)
  })

  it('an archived parent disables Add and says why, before any write (#2447)', async () => {
    setup({ ...BASE, default: { id: 7, name: 'Delivery' }, disabled_reason: 'parent_archived' })
    await waitFor(() => expect(filledAlert()).toHaveTextContent('This card is archived. Restore it before adding children.'))
    expect(screen.queryByLabelText('Title')).toBeNull()
    expect(screen.queryByLabelText('Board for the child card')).toBeNull()
    expect(screen.getByRole('button', { name: 'Add to Delivery' })).toBeDisabled()
    expect(screen.getByRole('button', { name: 'Add to Delivery' })).toHaveAccessibleDescription('This card is archived. Restore it before adding children.')
    expect(addChild).not.toHaveBeenCalled()
  })

  it('says "Showing N of M" when the server capped the boards, and preselects the default it kept (#2449)', async () => {
    setup({ ...BASE, default: { id: 8, name: 'Ops' }, boards_total: 240 })
    expect(await screen.findByTestId('child-board-options-cap')).toHaveTextContent('Showing 2 of 240 boards, by name.')
    expect(screen.getByLabelText('Board for the child card')).toHaveAccessibleDescription(/Showing 2 of 240 boards, by name\./)
    expect(screen.getByRole('button', { name: 'Add to Ops' })).toBeInTheDocument()
  })

  it('shows no cap line for a complete list or an older server (#2449)', async () => {
    setup({ ...BASE, boards_total: 2 })
    await screen.findByLabelText('Board for the child card')
    expect(screen.queryByTestId('child-board-options-cap')).toBeNull()
  })

  it('a failed options read says so', async () => {
    vi.mocked(getChildBoardOptions).mockRejectedValue(new Error('x'))
    render(<AddChildDialog boardId={1} boardName="Pipeline" cardId={5} onClose={vi.fn()} onAdded={vi.fn()} />)
    await waitFor(() => expect(filledAlert()).toHaveTextContent("Couldn't load the boards"))
  })

  it('a failed options read offers Retry, which reads again and recovers (#2448)', async () => {
    vi.mocked(getChildBoardOptions).mockRejectedValueOnce(new Error('x'))
    vi.mocked(getChildBoardOptions).mockResolvedValueOnce(BASE)
    const user = userEvent.setup()
    render(<AddChildDialog boardId={1} boardName="Pipeline" cardId={5} onClose={vi.fn()} onAdded={vi.fn()} />)
    await user.click(await screen.findByRole('button', { name: 'Retry' }))
    // Retry unmounts on click: focus goes to the dialog heading, never <body>.
    const heading = screen.getByRole('heading', { level: 2 })
    expect(heading).toHaveAttribute('tabindex', '-1')
    expect(heading).toHaveFocus()
    expect(await screen.findByLabelText('Title')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument()
    expect(document.body).not.toHaveFocus()
  })

  it('Escape and Cancel close it; the sheet is full screen on a phone', async () => {
    const { user, onClose } = setup(BASE)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.className).toContain('max-sm:inset-0')
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('Enter in the title field submits', async () => {
    const { user } = setup({ ...BASE, default: { id: 7, name: 'Delivery' } })
    vi.mocked(addChild).mockResolvedValue({} as never)
    await user.type(await screen.findByLabelText('Title'), 'Quick{Enter}')
    expect(addChild).toHaveBeenCalledWith(1, 5, { board_id: 7, title: 'Quick', apply_default_team: false })
  })
})

describe('AddChildDialog lane default team (#2211)', () => {
  const members = [
    { id: 10, role: 'member' as const, joined_at: '', user: { id: 10, username: 'mia', display_name: 'Mia Reyes', avatar_url: '' } },
    { id: 11, role: 'member' as const, joined_at: '', user: { id: 11, username: 'dan', display_name: 'Dan Kovacs', avatar_url: '' } },
  ]
  const TEAM: ChildBoardOptions = {
    ...BASE,
    default: { id: 7, name: 'Delivery' },
    boards: [{ id: 7, name: 'Delivery', can_set_default: false, default_assignee_id: 10 }, { id: 8, name: 'Ops', can_set_default: false, default_assignee_id: null }],
    default_team: { swimlane: { id: 3, name: 'Acme Corp' }, member_ids: [11, 10] },
  }

  it('shows the board\'s pre-assigned member with the Add child caption and applies the team', async () => {
    const { user } = setup(TEAM, { members })
    const group = await screen.findByRole('group', { name: 'Assignees' })
    expect(group).toHaveTextContent('Mia Reyes')
    expect(group).toHaveTextContent("From the Acme Corp default team on Pipeline, the lane the parent is in. Delivery's own lanes are not consulted. Also on the team, not assigned: Dan Kovacs.")
    await user.type(screen.getByLabelText('Title'), 'Kickoff')
    vi.mocked(addChild).mockResolvedValue({} as never)
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    expect(addChild).toHaveBeenCalledWith(1, 5, { board_id: 7, title: 'Kickoff', expected_assignee_id: 10 })
  })

  it('Unassign sends apply_default_team false', async () => {
    const { user } = setup(TEAM, { members })
    await user.click(await screen.findByRole('button', { name: 'Unassign Mia Reyes' }))
    await user.type(screen.getByLabelText('Title'), 'Kickoff')
    vi.mocked(addChild).mockResolvedValue({} as never)
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    expect(addChild).toHaveBeenCalledWith(1, 5, { board_id: 7, title: 'Kickoff', apply_default_team: false })
  })

  it('sends apply_default_team false when no chip was shown (the roster no longer lists the server\'s pick)', async () => {
    const { user } = setup(TEAM, { members: members.filter((m) => m.user.id !== 10) })
    await user.type(await screen.findByLabelText('Title'), 'Kickoff')
    expect(screen.queryByRole('group', { name: 'Assignees' })).toBeNull()
    vi.mocked(addChild).mockResolvedValue({} as never)
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    expect(addChild).toHaveBeenCalledWith(1, 5, { board_id: 7, title: 'Kickoff', apply_default_team: false })
  })

  it('Unassign keeps the caption, moves focus to "+ Add", and "+ Add" re-applies the team', async () => {
    const { user } = setup(TEAM, { members })
    await user.click(await screen.findByRole('button', { name: 'Unassign Mia Reyes' }))
    const group = screen.getByRole('group', { name: 'Assignees' })
    expect(group).toHaveAccessibleDescription(/^From the Acme Corp default team on Pipeline/)
    expect(group).toHaveTextContent('No one assigned.')
    expect(group).toHaveTextContent('From the Acme Corp default team on Pipeline')
    expect(screen.getByRole('status')).toHaveTextContent('Mia Reyes unassigned.')
    const add = screen.getByRole('button', { name: 'Add Mia Reyes' })
    expect(add).toHaveFocus()
    await user.click(add)
    expect(screen.getByRole('button', { name: 'Unassign Mia Reyes' })).toHaveFocus()
    await user.type(screen.getByLabelText('Title'), 'Kickoff')
    vi.mocked(addChild).mockResolvedValue({} as never)
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    expect(addChild).toHaveBeenCalledWith(1, 5, { board_id: 7, title: 'Kickoff', expected_assignee_id: 10 })
  })

  it('never shows a parent-board viewer as the chip or in the caption, and opts out of the team', async () => {
    // A stale pick: the server named Mia, but she is now a viewer on the parent board.
    const demoted = members.map((m) => (m.user.id === 10 ? { ...m, role: 'viewer' as const } : m))
    const { user } = setup(TEAM, { members: demoted })
    await user.type(await screen.findByLabelText('Title'), 'Kickoff')
    expect(screen.queryByRole('group', { name: 'Assignees' })).toBeNull()
    expect(screen.queryByText(/Mia Reyes/)).toBeNull()
    vi.mocked(addChild).mockResolvedValue({} as never)
    await user.click(screen.getByRole('button', { name: 'Add to Delivery' }))
    expect(addChild).toHaveBeenCalledWith(1, 5, { board_id: 7, title: 'Kickoff', apply_default_team: false })
  })

  it('drops a parent-board viewer from the "not assigned" caption names', async () => {
    const demoted = members.map((m) => (m.user.id === 11 ? { ...m, role: 'viewer' as const } : m))
    setup(TEAM, { members: demoted })
    const group = await screen.findByRole('group', { name: 'Assignees' })
    expect(group).toHaveTextContent('Mia Reyes')
    expect(group).not.toHaveTextContent('Dan Kovacs')
  })

  it('names the parent card in the header line and offers "Back to board"', async () => {
    const { onClose, user } = setup(TEAM, { members, parentTitle: 'Acme: platform renewal', parentColumn: 'Qualify' })
    const dialog = await screen.findByRole('dialog', { name: 'Add child to Delivery' })
    expect(dialog).toHaveTextContent('Parent: Acme: platform renewal · Qualify')
    expect(dialog).not.toHaveTextContent('Where should this child go?')
    await user.click(screen.getByRole('button', { name: 'Back to board' }))
    expect(onClose).toHaveBeenCalled()
  })

  it('shows no chip on a board where nobody on the team can be assigned', async () => {
    const { user } = setup(TEAM, { members })
    await screen.findByRole('group', { name: 'Assignees' })
    await choose(user, 'Ops')
    expect(screen.queryByRole('group', { name: 'Assignees' })).toBeNull()
  })

  it('shows no chip without the members list or without a team', async () => {
    setup(TEAM)
    await screen.findByRole('button', { name: 'Add to Delivery' })
    expect(screen.queryByRole('group', { name: 'Assignees' })).toBeNull()
  })
})

describe('AddChildDialog unavailable boards (#2719)', () => {
  const UNAVAILABLE: ChildBoardOptions['unavailable'] = [
    { id: 20, name: 'Archive', reason: 'first_column_closed' },
    { id: 21, name: 'Blank', reason: 'no_column' },
    { id: 22, name: 'Child Board test', reason: 'no_swimlane' },
  ]

  it('lists each board that cannot take a child as a disabled option after the selectable ones, with what to fix', async () => {
    const { user } = setup({ ...BASE, unavailable: UNAVAILABLE })
    const select = await screen.findByRole('combobox', { name: /Board for the child card/ })
    // Owner decision 2026-11-27: the boards sit inside the chooser, not in a list under it.
    expect(screen.queryByTestId('unavailable-child-boards')).toBeNull()
    await user.click(select)
    const names = screen.getAllByRole('option').map((o) => o.getAttribute('aria-disabled') === 'true' ? `${o.textContent} [disabled]` : o.textContent)
    expect(names.slice(-3)).toEqual([
      "ArchiveIts first column doesn't allow new cards [disabled]",
      'BlankAdd a column first [disabled]',
      'Child Board testAdd a swimlane first [disabled]',
    ])
    expect(screen.getByRole('option', { name: 'Delivery' })).not.toHaveAttribute('aria-disabled')
    const child = screen.getByRole('option', { name: 'Child Board test' })
    expect(child).toHaveAttribute('aria-disabled', 'true')
    expect(child).toHaveAccessibleDescription('Add a swimlane first')
    await user.click(child)
    expect(screen.getByRole('listbox')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Add child' })).toBeDisabled()
  })

  it('describes the select with the cap line, then the unavailable boards and their reasons', async () => {
    setup({ ...BASE, boards_total: 150, unavailable: UNAVAILABLE.slice(0, 1) })
    const cap = await screen.findByTestId('child-board-options-cap')
    const select = screen.getByRole('combobox', { name: /Board for the child card/ })
    const describedBy = select.getAttribute('aria-describedby')!.split(' ')
    expect(describedBy[0]).toBe(cap.id)
    expect(document.getElementById(describedBy[1])).toHaveTextContent("Unavailable: Archive (Its first column doesn't allow new cards).")
  })

  it('says more unavailable boards are not shown when the server cut that list, tied to the select (#2720)', async () => {
    setup({ ...BASE, boards_total: 150, unavailable: UNAVAILABLE.slice(0, 1), unavailable_total: 120 })
    const cap = await screen.findByTestId('child-board-options-cap')
    const more = await screen.findByTestId('unavailable-child-boards-cap-populated')
    expect(more).toHaveTextContent("Showing 1 of 120 boards that can't take children yet, by name.")
    const describedBy = screen.getByRole('combobox', { name: /Board for the child card/ }).getAttribute('aria-describedby')!.split(' ')
    expect(describedBy.slice(0, 2)).toEqual([cap.id, more.id])
  })

  it('says more are not shown under the empty-state list too, and nothing when the list is complete (#2720)', async () => {
    setup({ ...BASE, boards: [], unavailable: UNAVAILABLE.slice(2), unavailable_total: 101 })
    expect(await screen.findByTestId('unavailable-child-boards-cap-empty')).toHaveTextContent("Showing 1 of 101 boards that can't take children yet, by name.")
  })

  it('shows no cap line under the empty-state list when the total matches the list (#2720)', async () => {
    setup({ ...BASE, boards: [], unavailable: UNAVAILABLE.slice(2), unavailable_total: UNAVAILABLE.slice(2).length })
    expect(await screen.findByTestId('unavailable-child-boards')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /Board for the child card/ })).toBeNull()
    expect(screen.queryByTestId('unavailable-child-boards-cap-empty')).toBeNull()
  })

  it('shows no unavailable cap line when the total matches the list (#2720)', async () => {
    setup({ ...BASE, unavailable: UNAVAILABLE.slice(0, 1), unavailable_total: 1 })
    await screen.findByRole('combobox', { name: /Board for the child card/ })
    expect(screen.queryByTestId('unavailable-child-boards-cap-populated')).toBeNull()
  })

  it('shows no disabled option and no extra description when every board qualifies', async () => {
    const { user } = setup({ ...BASE, unavailable: [] })
    const select = await screen.findByRole('combobox', { name: /Board for the child card/ })
    expect(select).not.toHaveAttribute('aria-describedby')
    await user.click(select)
    expect(screen.getAllByRole('option').some((o) => o.getAttribute('aria-disabled') === 'true')).toBe(false)
  })

  it('explains an empty chooser when unavailable boards are the only reason it is empty', async () => {
    setup({ ...BASE, boards: [], unavailable: UNAVAILABLE.slice(2) })
    expect(await screen.findByText(/No board can take new children from Pipeline yet\. Fix one of these first, or ask a board admin to\./)).toBeInTheDocument()
    expect(screen.getByTestId('unavailable-child-boards')).toHaveTextContent('Child Board test: add a swimlane first')
    expect(screen.queryByRole('combobox', { name: /Board for the child card/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Add child' })).toBeDisabled()
  })

  it('an older server with no unavailable key keeps the plain empty state', async () => {
    setup({ ...BASE, boards: [] })
    expect(await screen.findByText(/Child cards need a board with a swimlane and a first column/)).toBeInTheDocument()
    expect(screen.queryByTestId('unavailable-child-boards')).toBeNull()
  })

  it('a fixed children board hides the list (new children must go there)', async () => {
    setup({ ...BASE, fixed_board: { hidden: false, id: 8, name: 'Ops', can_add: true }, unavailable: UNAVAILABLE })
    await screen.findByText(/New children go there too/)
    expect(screen.queryByTestId('unavailable-child-boards')).toBeNull()
  })
})

// #3471: a picked Needed column that is removed while the dialog is open counts as not picked.
it('goes back to Needed: Now when the picked column is removed, and never sends it', async () => {
  vi.mocked(getChildBoardOptions).mockResolvedValue({ ...BASE, default: BASE.boards[0] })
  vi.mocked(addChild).mockResolvedValue({} as never)
  const dialog = (laterColumns: { id: number; name: string }[]) =>
    <AddChildDialog boardId={1} boardName="Pipeline" cardId={5} onClose={vi.fn()} onAdded={vi.fn()} laterColumns={laterColumns} />
  const view = render(dialog([{ id: 3, name: 'Review' }, { id: 4, name: 'Done' }]))
  await userEvent.type(await screen.findByRole('textbox', { name: 'Title' }), 'Kid')
  const needed = screen.getByRole('combobox', { name: /Needed/ })
  pickOption(needed, 'When the parent reaches Review')
  view.rerender(dialog([{ id: 4, name: 'Done' }]))
  expect(needed).toHaveTextContent('Now')
  expect(screen.queryByTestId('needed-lead-time-hint')).toBeNull()
  await userEvent.type(screen.getByRole('textbox', { name: 'Title' }), '{Enter}')
  await waitFor(() => expect(addChild).toHaveBeenCalled())
  expect(vi.mocked(addChild).mock.calls[0][2]).not.toHaveProperty('needed_at_column')
})
