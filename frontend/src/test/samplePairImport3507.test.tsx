import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { render, renderHook, screen, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ImportBoardModal from '../components/Board/ImportBoardModal'
import { getSampleBoardFile, getSampleBundleFile, listSampleBoards } from '../api/boards'
import { importGroup } from '../api/groups'
import { useGroupImport } from '../hooks/useGroupImport'
import type { SampleBoardSummary } from '../types'

// #3507: a sample and its child board, imported together from the gallery.
vi.mock('../api/auth', () => ({ getSiteConfig: vi.fn().mockResolvedValue({}) }))
vi.mock('../api/boards', () => ({ listSampleBoards: vi.fn(), getSampleBoardFile: vi.fn(), getSampleBundleFile: vi.fn() }))
vi.mock('../api/groups', () => ({ importGroup: vi.fn() }))
const navigate = vi.fn()
vi.mock('react-router-dom', () => ({ useNavigate: () => navigate }))
vi.mock('../contexts/ShellNavContext', () => ({ useShellNavData: () => ({ addGroup: vi.fn(), reloadNav: vi.fn() }) }))

const single = getSampleBoardFile as Mock
const pair = getSampleBundleFile as Mock

const SAMPLES: SampleBoardSummary[] = ([
  ['software_development', 'Software Development', 'squad', null],
  ['sales_overlay', 'Sales Territory (Overlay)', 'account', 'customer_implementation'],
  ['simple_kanban', 'Team Board', 'team', null],
  ['platform_program', 'Platform Program', 'area', 'not_listed'],
  ['customer_implementation', 'Customer Implementation', 'customer', null],
] as const).map(([id, title, theme, child], i) => ({
  id, title, description: `${title} description.`, swimlane_theme: theme, card_count: 131,
  includes: ['labels'], order: i + 1, schema_version: 2, date_anchor: '2026-03-15', child_sample_id: child,
}))
const PARENT = 'Sales Territory (Overlay)'
const CHILD = 'Customer Implementation'

const blob = () => new Blob(['{}'], { type: 'application/json' })
/** Never answers, and rejects on abort as axios does. */
const hanging = (_id: string, signal?: AbortSignal) =>
  new Promise<Blob>((_, reject) => signal?.addEventListener('abort', () => reject(new Error('canceled'))))
const refusal = (status: number, code?: string, detail?: string, headers = {}) => ({ response: { status, headers, data: { code, detail } } })

async function open(pick?: string) {
  const onImport = vi.fn().mockResolvedValue(undefined)
  const onImportGroup = vi.fn().mockResolvedValue(undefined)
  const onCancel = vi.fn()
  const user = userEvent.setup()
  const view = render(<ImportBoardModal onImport={onImport} onImportGroup={onImportGroup} onCancel={onCancel} />)
  await screen.findByText('5 samples')
  await user.click(screen.getByRole('button', { name: /^Show all/ }))
  if (pick) {
    await user.click(card(pick))
    await screen.findByText(/From sample:/)
  }
  return { user, onImport, onImportGroup, onCancel, ...view }
}
const card = (title: string) => screen.getByRole('button', { name: `Use this sample: ${title}` })
const childBox = () => screen.getByRole('checkbox', { name: `Also import its child board, ${CHILD}` })
const importButton = () => screen.getByRole('button', { name: /^Import( group|ing\.\.\.)?$/ })
const region = () => within(screen.getByRole('dialog')).getByRole('status')

beforeEach(() => {
  ;(listSampleBoards as Mock).mockReset().mockResolvedValue(SAMPLES)
  single.mockReset().mockResolvedValue(blob())
  pair.mockReset().mockResolvedValue(blob())
  navigate.mockReset()
})

describe('Sample gallery, linked pairs (#3507)', () => {
  it('marks only a parent whose child is listed, in its description and not its name', async () => {
    await open()
    expect(screen.getAllByText(/^2 linked boards/)).toHaveLength(1)
    expect(card(PARENT)).toHaveAccessibleDescription(expect.stringMatching(/^2 linked boards ?: Sales Territory \(Overlay\) and Customer Implementation$/))
    expect(card(PARENT).closest('li')).toHaveTextContent('Swimlanes by account · 2 linked boards')
    for (const other of ['Software Development', 'Platform Program', CHILD]) expect(card(other)).not.toHaveAttribute('aria-describedby')
  })

  it('scrolls the toggle back into view after Show fewer', async () => {
    const { user } = await open()
    const toggle = screen.getByRole('button', { name: /Show fewer/ })
    toggle.scrollIntoView = vi.fn()
    await user.click(toggle)
    expect(toggle.scrollIntoView).toHaveBeenCalledExactlyOnceWith({ block: 'nearest' })
  })
})

describe('Import dialog, linked pair (#3507)', () => {
  it('fetches only the pair and shows the group form with focus on the checkbox', async () => {
    await open(PARENT)
    expect(pair).toHaveBeenCalledExactlyOnceWith('sales_overlay', expect.any(AbortSignal))
    expect(single).not.toHaveBeenCalled()
    expect(childBox()).toBeChecked()
    expect(childBox()).toHaveFocus()
    expect(childBox()).toHaveAccessibleDescription('Both boards go into a new group, with their cards linked.')
    expect(screen.getByRole('dialog', { name: 'Import Group' })).toBeInTheDocument()
    expect(screen.getByText('Creates a new group with both boards.')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Group name/)).toHaveAttribute('placeholder', `Leave blank for "Imported: ${PARENT} and ${CHILD}"`)
    expect(screen.getByText('In this import').nextElementSibling).toHaveTextContent(
      `${PARENT} and ${CHILD} · 2 boardsCreates a new top-level group that you own. Existing groups and boards are not changed.` +
      'Both boards are imported whole, with dates moved to today. To choose what to include or change the dates, import only the parent board.',
    )
    expect(screen.queryByRole('group', { name: 'Include' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Dates' })).not.toBeInTheDocument()
    expect(importButton()).toHaveAccessibleDescription('Both boards go into a new group, with their cards linked.')
  })

  it('imports the pair as a sample group', async () => {
    const { user, onImport, onImportGroup } = await open(PARENT)
    let finish!: () => void
    onImportGroup.mockReturnValue(new Promise<void>((r) => { finish = r }))
    await user.click(screen.getByRole('button', { name: 'Import group' }))
    expect(onImportGroup).toHaveBeenCalledExactlyOnceWith(expect.any(File), undefined, { sample: true })
    expect(onImport).not.toHaveBeenCalled()
    expect(single).not.toHaveBeenCalled()
    expect(region()).toHaveTextContent('Importing 2 boards. Keep this page open; a large file can take a minute.')
    expect(childBox()).toBeDisabled()
    await act(async () => finish())
  })

  it('unticked, it is the single import: one fetch on Import, then the usual call', async () => {
    const { user, onImport, onImportGroup } = await open(PARENT)
    await user.click(childBox())
    expect(single).not.toHaveBeenCalled()
    expect(childBox()).toHaveFocus()
    expect(childBox()).toHaveAccessibleDescription('Only this board is imported, without its linked child cards.')
    expect(screen.getByRole('dialog', { name: 'Import Board' })).toBeInTheDocument()
    expect(screen.getByLabelText(/^Board name/)).toBeInTheDocument()
    expect(screen.queryByText('In this import')).not.toBeInTheDocument()
    onImport.mockRejectedValueOnce(refusal(400, undefined, 'No.'))
    await user.click(importButton())
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    await screen.findByText('No.')
    // The file is kept: a second try fetches nothing, and neither does going back.
    await user.click(importButton())
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(2))
    expect(onImport).toHaveBeenLastCalledWith(expect.any(File), undefined, { shift_dates_from: '2026-03-15' }, { sample: true })
    expect(single).toHaveBeenCalledExactlyOnceWith('sales_overlay', expect.any(AbortSignal))
    await user.click(childBox())
    await user.click(importButton())
    expect(onImportGroup).toHaveBeenCalledTimes(1)
    expect(pair).toHaveBeenCalledTimes(1)
  })

  it('keeps every value across the switch, and Change starts over', async () => {
    const { user } = await open(PARENT)
    await user.type(screen.getByLabelText(/^Group name/), 'Mine')
    await user.click(childBox())
    await user.click(screen.getByRole('checkbox', { name: 'Comments' }))
    await user.click(screen.getByRole('checkbox', { name: 'Move dates to today' }))
    await user.click(childBox())
    await user.click(childBox())
    expect(screen.getByLabelText(/^Board name/)).toHaveValue('Mine')
    expect(screen.getByRole('checkbox', { name: 'Comments' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: 'Move dates to today' })).not.toBeChecked()

    await user.click(screen.getByRole('button', { name: /^Change sample/ }))
    await user.click(card(PARENT))
    await waitFor(() => expect(childBox()).toBeChecked())
    expect(pair).toHaveBeenCalledTimes(2)
    await user.click(childBox())
    expect(screen.getByRole('checkbox', { name: 'Comments' })).toBeChecked()
  })

  it('announces each switch once, in the one status region', async () => {
    const { user } = await open(PARENT)
    expect(region()).toHaveTextContent('')
    await user.click(childBox())
    expect(region()).toHaveTextContent('Importing one board. Include and date options are now available.')
    await user.click(childBox())
    expect(region()).toHaveTextContent('Importing both boards as a group. Include and date options are not available.')
    expect(screen.getAllByRole('status')).toHaveLength(1)
  })

  it('says when the board alone does not load, and tries again on the next Import', async () => {
    const { user, onImport } = await open(PARENT)
    await user.click(childBox())
    single.mockRejectedValueOnce(new Error('down'))
    await user.click(importButton())
    expect(await screen.findByText("Couldn't load this sample. Try again.")).toBeInTheDocument()
    expect(region()).toHaveTextContent('Nothing was imported.')
    expect(onImport).not.toHaveBeenCalled()
    expect(importButton()).toHaveFocus()
    await user.click(importButton())
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
  })

  it('keeps focus on Import while the board alone is sent, and words a refusal for a sample', async () => {
    const { user, onImport } = await open(PARENT)
    await user.click(childBox())
    let refuse!: (e: unknown) => void
    onImport.mockReturnValueOnce(new Promise<void>((_, reject) => { refuse = reject }))
    await user.click(importButton())
    await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    // Not natively disabled: a browser would drop the focus, which jsdom does not show.
    expect(importButton()).toBeEnabled()
    expect(importButton()).toHaveAttribute('aria-disabled', 'true')
    await user.click(importButton())
    expect(onImport).toHaveBeenCalledTimes(1)
    await act(async () => refuse(refusal(400)))
    expect(region()).toHaveTextContent('Import failed. Try again.')
    expect(importButton()).toHaveFocus()
    expect(importButton()).not.toHaveAttribute('aria-disabled')
  })

  it('Escape cancels the fetch on Import: the dialog stays, focus stays, nothing is sent', async () => {
    const { user, onImport, onCancel } = await open(PARENT)
    await user.click(childBox())
    single.mockImplementationOnce(hanging)
    await user.click(importButton())
    expect(importButton()).toHaveTextContent('Importing...')
    expect(importButton()).toHaveAttribute('aria-disabled', 'true')
    expect(importButton()).toHaveFocus()
    expect(screen.getByLabelText(/^Board name/)).toHaveAttribute('readonly')
    expect(region()).toHaveTextContent(`Loading the ${PARENT} sample.`)
    await user.keyboard('{Escape}')
    await waitFor(() => expect(importButton()).toHaveTextContent(/^Import$/))
    expect(region()).toHaveTextContent('Loading canceled.')
    expect(importButton()).toHaveFocus()
    expect(onCancel).not.toHaveBeenCalled()
    expect(onImport).not.toHaveBeenCalled()
  })

  // Close and the backdrop share one switch (`dismissable`), so Close stands for both.
  it.each(['Cancel', 'Close'])('%s closes during that fetch, and a late answer sends nothing', async (button) => {
    const { user, onImport, onCancel, unmount } = await open(PARENT)
    await user.click(childBox())
    let answer!: (b: Blob) => void
    single.mockReturnValueOnce(new Promise<Blob>((r) => { answer = r }))
    await user.click(importButton())
    await user.click(screen.getByRole('button', { name: button }))
    expect(onCancel).toHaveBeenCalledTimes(1)
    unmount()
    expect((single.mock.calls[0][1] as AbortSignal).aborted).toBe(true)
    await act(async () => answer(blob()))
    expect(onImport).not.toHaveBeenCalled()
  })

  it('Try again after a failed load asks for the pair again', async () => {
    pair.mockRejectedValueOnce(new Error('down'))
    const { user } = await open()
    await user.click(card(PARENT))
    const again = await screen.findByRole('button', { name: `Try again, ${PARENT} sample` })
    expect(again).toHaveFocus()
    await user.click(again)
    await waitFor(() => expect(childBox()).toBeChecked())
    expect(pair).toHaveBeenCalledTimes(2)
    expect(single).not.toHaveBeenCalled()
  })

  it.each([CHILD, 'Software Development', 'Platform Program'])('%s imports as one board, with no checkbox', async (title) => {
    await open(title)
    expect(screen.queryByRole('checkbox', { name: /Also import/ })).not.toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: 'Cards' })).toHaveFocus()
    expect(single).toHaveBeenCalledTimes(1)
    expect(pair).not.toHaveBeenCalled()
  })

  it.each([
    [refusal(429, 'throttled', 'x', { 'retry-after': '120' }), "You've reached the hourly import limit. Try again in 2 minutes."],
    [refusal(400, 'invalid_import'), 'Import failed. Try again.Nothing was imported.'],
    [refusal(500), "Couldn't confirm the import. The group may have been created, so check your groups before trying again."],
  ])('explains a refusal, and switching clears it (%#)', async (failure, text) => {
    const { user, onImportGroup } = await open(PARENT)
    onImportGroup.mockRejectedValue(failure)
    await user.click(importButton())
    await waitFor(() => expect(region()).toHaveTextContent(text))
    expect(importButton()).toHaveFocus()
    await user.click(childBox())
    expect(region()).not.toHaveTextContent(text)
  })

  it('shows a refused name under its field, and switching clears it', async () => {
    const { user, onImportGroup } = await open(PARENT)
    onImportGroup.mockRejectedValue(refusal(400, 'invalid_name'))
    await user.click(importButton())
    expect(await screen.findByText("This name can't be used. Try a shorter one.")).toBeInTheDocument()
    expect(screen.getByLabelText(/^Group name/)).toHaveFocus()
    await user.click(childBox())
    expect(screen.queryByText("This name can't be used. Try a shorter one.")).not.toBeInTheDocument()
  })
})

describe('useGroupImport (#3507)', () => {
  const summary = { skipped: { assignees: 95, parent_links: 0 }, links_imported: 16, notices: ['Members were not imported.'], warnings: [], files: {} }

  it.each([
    [{ sample: true }, 0, []],
    [undefined, 95, ['Members were not imported.']],
  ])('leaves unmatched assignees and notices out only for a sample (%j)', async (meta, assignees, notices) => {
    vi.mocked(importGroup).mockResolvedValue({ group: { id: 31 }, boards: [{ id: 1 }, { id: 2 }], import_summary: summary } as never)
    const { result } = renderHook(() => useGroupImport(vi.fn()))
    await result.current(new File(['{}'], 'x.json'), undefined, meta)
    const [path, { state }] = navigate.mock.calls[0]
    expect(path).toBe('/groups/31')
    expect(state.groupImport.summary).toMatchObject({ skipped: { assignees }, notices, links_imported: 16 })
  })
})
