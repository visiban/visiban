import { describe, it, expect, vi, beforeEach } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ImportBoardModal from '../components/Board/ImportBoardModal'
import { bundleAnnouncement, bundleTitle, readBundleInfo } from '../utils/groupBundleCopy'
import client from '../api/client'
import { importGroup } from '../api/groups'

// #2972: the import dialog in group mode.
vi.mock('../api/boards', () => ({ listSampleBoards: vi.fn().mockResolvedValue([]), getSampleBoardFile: vi.fn() }))
vi.mock('../api/auth', () => ({ getSiteConfig: vi.fn().mockResolvedValue({ board_import_max_bytes: 25 * 1024 * 1024 }) }))
vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))

const BUNDLE = {
  bundle: 'visiban-group', bundle_version: 1, group: { name: 'Delivery group' },
  boards: [{ name: 'Initiatives', date_anchor: '2026-01-01' }, { name: 'Delivery' }], links: [],
}
const json = (data: unknown, name = 'group.json') => new File([typeof data === 'string' ? data : JSON.stringify(data)], name, { type: 'application/json' })
const refusal = (status: number, code?: string, detail?: string, headers = {}) => ({ response: { status, headers, data: { code, detail } } })

function open() {
  const onImport = vi.fn().mockResolvedValue(undefined)
  const onImportGroup = vi.fn().mockResolvedValue(undefined)
  const onCancel = vi.fn()
  render(<ImportBoardModal onImport={onImport} onImportGroup={onImportGroup} onCancel={onCancel} onSwitchToTrello={vi.fn()} />)
  return { onImport, onImportGroup, onCancel, user: userEvent.setup() }
}
const input = () => document.querySelector('input[type="file"]') as HTMLInputElement
const choose = (file: File) => fireEvent.change(input(), { target: { files: [file] } })
const groupMode = () => screen.findByRole('dialog', { name: 'Import Group' })
const submit = () => fireEvent.click(screen.getByRole('button', { name: 'Import group' }))
const region = () => within(screen.getByRole('dialog')).getByRole('status')

async function openWithBundle(data: unknown = BUNDLE) {
  const ctx = open()
  choose(json(data))
  await groupMode()
  return ctx
}

beforeEach(() => { vi.mocked(client.post).mockReset() })

describe('Import dialog, group mode (#2972)', () => {
  it('recognizes a group export and says what importing it does', async () => {
    const { onImport, onImportGroup } = await openWithBundle()
    expect(screen.getByText('Creates a new group with every board in the file.')).toBeInTheDocument()
    expect(screen.getByText(/· Group export$/)).toBeInTheDocument()
    expect(screen.getByText('In this file')).toBeInTheDocument()
    expect(screen.getByText('Delivery group · 2 boards')).toBeInTheDocument()
    expect(screen.getByText(/^A group export holds up to/)).toHaveTextContent('20 boards, 5,000 cards on each board and 50,000 rows in all, in a 25 MB file.')
    expect(screen.getByLabelText(/^Group name/)).toHaveAttribute('placeholder', 'Leave blank for "Imported: Delivery group"')
    expect(region()).toHaveTextContent('Group export selected: Delivery group, 2 boards. It will be imported as a new group.')
    expect(screen.queryByRole('group', { name: 'Include' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: 'Dates' })).not.toBeInTheDocument()
    expect(screen.queryByText(/Coming from Trello/)).not.toBeInTheDocument()
    submit()
    await waitFor(() => expect(onImportGroup).toHaveBeenCalledWith(expect.any(File), undefined))
    expect(onImport).not.toHaveBeenCalled()
  })

  it('recognizes one by bundle_version alone, without a readable name', async () => {
    await openWithBundle({ bundle_version: 9, date_anchor: '2026-01-01' })
    expect(screen.getByText('Group export')).toBeInTheDocument()
    expect(screen.getByLabelText(/^Group name/)).toHaveAttribute('placeholder', 'Leave blank for "Imported: <name from file>"')
    expect(screen.queryByRole('group', { name: 'Dates' })).not.toBeInTheDocument()
  })

  it('waits for the read when Import is clicked at once, so the file is sent only as a group', async () => {
    const { onImport, onImportGroup } = open()
    choose(json(BUNDLE))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(onImportGroup).toHaveBeenCalledTimes(1))
    expect(onImport).not.toHaveBeenCalled()
  })

  it('holds still from the click on, while the file is still being read', async () => {
    const { onCancel } = open()
    choose(json(BUNDLE))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    const button = screen.getByRole('button', { name: 'Importing...' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled() // focus stays in the dialog
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onCancel).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument())
  })

  it('drops the submit when another file is chosen while the first is being read', async () => {
    const { onImport, onImportGroup } = open()
    choose(json(BUNDLE))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    choose(json({ name: 'Board' }, 'board.json'))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Import' })).toBeEnabled())
    expect(onImport).not.toHaveBeenCalled()
    expect(onImportGroup).not.toHaveBeenCalled()
  })

  it('keeps a typed name when the mode changes, and a board file restores board mode', async () => {
    const { user, onImport } = open()
    await user.type(screen.getByLabelText(/^Board name/), 'Mine')
    choose(json(BUNDLE))
    await groupMode()
    expect(screen.getByLabelText(/^Group name/)).toHaveValue('Mine')
    choose(json({ name: 'Board' }, 'board.json'))
    expect(await screen.findByRole('dialog', { name: 'Import Board' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Include' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(onImport).toHaveBeenCalledWith(expect.any(File), 'Mine'))
  })

  it('switches mode when only the server recognized the file, and sends nothing again by itself', async () => {
    const { onImport, onImportGroup } = open()
    onImport.mockRejectedValue(refusal(400, 'group_bundle', 'This file is a group export, not a board export.'))
    choose(json('{"bundle": "visiban-group", "x": NaN}')) // Python reads NaN, JSON.parse does not
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    await groupMode()
    expect(region()).toHaveTextContent('This file is a group export. Check the name below, then import it as a group.')
    expect(onImport).toHaveBeenCalledTimes(1)
    expect(onImportGroup).not.toHaveBeenCalled()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Import group' })).not.toHaveAttribute('aria-disabled'))
    submit()
    await waitFor(() => expect(onImportGroup).toHaveBeenCalledTimes(1))
    expect(onImport).toHaveBeenCalledTimes(1)
  })

  it('never treats a .zip as a group export, whatever the server says about it', async () => {
    const { onImport } = open()
    onImport.mockRejectedValue(refusal(400, 'group_bundle', 'This file is a group export, not a board export.'))
    choose(new File(['x'], 'board.zip', { type: 'application/zip' }))
    fireEvent.click(screen.getByRole('button', { name: 'Import' }))
    expect(await screen.findByText('This file is a group export, not a board export.')).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: 'Import Board' })).toBeInTheDocument()
  })

  it('cannot be dismissed or sent twice while it imports', async () => {
    const { onImportGroup, onCancel, user } = await openWithBundle()
    let finish!: () => void
    onImportGroup.mockReturnValue(new Promise<void>((r) => { finish = r }))
    await user.type(screen.getByLabelText(/^Group name/), 'Mine{Enter}')
    await waitFor(() => expect(region()).toHaveTextContent('Importing 2 boards. Keep this page open; a large file can take a minute.'))
    expect(screen.queryByRole('button', { name: 'Close' })).not.toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })
    const cancel = screen.getByRole('button', { name: 'Cancel' })
    expect(cancel).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(cancel)
    expect(onCancel).not.toHaveBeenCalled()
    const button = screen.getByRole('button', { name: 'Importing...' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    fireEvent.click(button)
    expect(onImportGroup).toHaveBeenCalledTimes(1)
    expect(onImportGroup).toHaveBeenCalledWith(expect.any(File), 'Mine')
    expect(input()).toBeDisabled()
    const name = screen.getByLabelText(/^Group name/)
    expect(name).toHaveFocus()
    expect(name).toHaveAttribute('readonly')
    finish()
    await waitFor(() => expect(cancel).not.toHaveAttribute('aria-disabled'))
    fireEvent.click(cancel)
    expect(onCancel).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['a board by its name', refusal(400, 'limit_exceeded', 'Board at index 1: too many cards.'), '"Delivery": too many cards.', true],
    ['a board without a name by its number', refusal(400, 'invalid_import', 'Board at index 4: bad.'), 'Board 5: bad.', true],
    ['not_a_bundle', refusal(400, 'not_a_bundle', 'Import a board export as a board.'), "This file isn't a Visiban group export.", true],
    ['unsupported_bundle_version', refusal(400, 'unsupported_bundle_version', 'It reads version 1.'), 'It reads version 1.', true],
    ['invalid_options', refusal(400, 'invalid_options', 'x'), "Couldn't import this group. Reload the page and try again.", true],
    ['no_file', refusal(400, 'no_file', 'x'), 'Choose a file to import.', true],
    ['file_too_large', refusal(400, 'file_too_large', 'x'), 'File is too large. Maximum size is 25 MB.', true],
    ['a proxy 413', refusal(413), 'File is too large. Maximum size is 25 MB.', false],
    ['a code it does not know', refusal(400, 'brand_new', 'Something new.'), 'Something new.', true],
    ['a refusal without a body', refusal(400), 'Import failed. Please check your file and try again.', false],
    ['a coded 403', refusal(403, 'permission_denied', 'Not here.'), 'Not here.', false],
    ['a coded 503', refusal(503, 'maintenance', 'Back soon.'), 'Back soon.', false],
    ['a 502', refusal(502), "Couldn't confirm the import. The group may have been created, so check your groups before trying again.", false],
    ['no answer', {}, "Couldn't confirm the import. The group may have been created, so check your groups before trying again.", false],
    ['a rate limit', refusal(429, 'throttled', 'x', { 'retry-after': '60' }), "You've reached the hourly import limit. Try again in 1 minute.", false],
    ['a rate limit with an HTTP-date header', refusal(429, 'throttled', 'x', { 'retry-after': 'Wed, 21 Oct 2026 07:28:00 GMT' }), "You've reached the hourly import limit. Try again in a little while.", false],
    ['a rate limit without a header', refusal(429, 'throttled', 'x'), "You've reached the hourly import limit. Try again in a little while.", false],
  ])('explains %s', async (_case, failure, copy, nothingImported) => {
    const { onImportGroup } = await openWithBundle()
    onImportGroup.mockRejectedValue(failure)
    submit()
    expect(within(region()).queryByText(copy) ?? await screen.findByText(copy)).toBeInTheDocument()
    expect(region()).toContainElement(screen.getByText(copy))
    expect(region()).not.toHaveTextContent('Group export selected')
    expect(screen.queryByText('Nothing was imported.') !== null).toBe(nothingImported)
  })

  it('says nothing for a signed-out session', async () => {
    const { onImportGroup } = await openWithBundle()
    onImportGroup.mockRejectedValue(refusal(401, 'not_authenticated', 'x'))
    submit()
    await waitFor(() => expect(screen.getByRole('button', { name: 'Import group' })).not.toHaveAttribute('aria-disabled'))
    expect(region()).toHaveTextContent('')
  })

  it('puts a refused name under its field and moves focus there', async () => {
    const { onImportGroup, user } = await openWithBundle()
    onImportGroup.mockRejectedValue(refusal(400, 'invalid_name', 'x'))
    submit()
    expect(await screen.findByText("This name can't be used. Try a shorter one.")).toBeInTheDocument()
    const name = screen.getByLabelText(/^Group name/)
    expect(name).toHaveFocus()
    expect(name).toBeInvalid()
    expect(name).toHaveAccessibleDescription("This name can't be used. Try a shorter one.")
    expect(screen.queryByText('Nothing was imported.')).not.toBeInTheDocument()
    await user.type(name, 'x')
    expect(name).toBeValid()
  })
})

describe('group export files and the import request (#2972)', () => {
  it('reads only text, trimmed and capped, and keeps board positions', () => {
    expect(readBundleInfo({ bundle: null, group: { name: 'g'.repeat(300) }, boards: [null, { name: 3 }, { name: ' B ' }] }))
      .toEqual({ groupName: 'g'.repeat(200), boardNames: ['', '', 'B'] })
    expect(readBundleInfo({ bundle: 1, group: 'x', boards: 'y' })).toEqual({ groupName: null, boardNames: [] })
    for (const other of [null, 'bundle', ['bundle'], { name: 'Board' }]) expect(readBundleInfo(other)).toBeNull()
  })

  it('leaves out what it does not know', () => {
    expect(bundleTitle({ groupName: 'G', boardNames: ['A'] })).toBe('G · 1 board')
    expect(bundleAnnouncement({ groupName: null, boardNames: [] })).toBe('Group export selected. It will be imported as a new group.')
    expect(bundleAnnouncement({ groupName: null, boardNames: ['A'] })).toBe('Group export selected: 1 board. It will be imported as a new group.')
  })

  it('sends the name only when there is one', async () => {
    vi.mocked(client.post).mockResolvedValue({ data: 'ok' })
    const file = json(BUNDLE)
    await importGroup(file)
    await expect(importGroup(file, 'Mine')).resolves.toBe('ok')
    const [bare, named] = vi.mocked(client.post).mock.calls.map(([url, body]) => { expect(url).toBe('/api/v1/groups/import/'); return body as FormData })
    expect([...bare.keys()]).toEqual(['file'])
    expect(named.get('name')).toBe('Mine')
  })
})
