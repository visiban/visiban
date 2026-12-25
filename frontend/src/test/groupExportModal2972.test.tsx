import { describe, it, expect, vi, beforeEach, afterEach, type Mock } from 'vitest'
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import GroupExportModal from '../components/Group/GroupExportModal'
import { ToastProvider } from '../contexts/ToastContext'
import client from '../api/client'
import { groupExportFallbackName } from '../utils/groupBundleCopy'

// #2972: the export dialog against the real API functions; only axios is mocked,
// so the Blob error bodies and the Content-Disposition parsing are covered too.
vi.mock('../api/client', () => ({ default: { get: vi.fn(), post: vi.fn() } }))
const get = client.get as unknown as Mock

const row = (id: number, name: string, included = true) => ({ id, name, included })
const estimate = (boards: ReturnType<typeof row>[], max_boards = 20, links_left_out = 0) => ({ data: { max_boards, boards, links_left_out } })
const LONG = 'A board name that is far too long to fit on one line of a narrow dialog, so it has to wrap'

const httpError = (status: number, body?: unknown, headers: Record<string, string> = {}) => ({
  response: { status, headers, data: body === undefined ? undefined : new Blob([typeof body === 'string' ? body : JSON.stringify(body)]) },
})

/** First GET is the estimate, the rest are exports. */
function answer(first: unknown, ...exports: unknown[]) {
  const reply = (v: unknown) => (v && typeof v === 'object' && 'response' in v ? Promise.reject(v) : v instanceof Promise ? v : Promise.resolve(v))
  for (const v of [first, ...exports]) get.mockImplementationOnce(() => reply(v))
}

function open() {
  const onClose = vi.fn()
  const view = render(<ToastProvider><GroupExportModal group={{ id: 7, name: 'Delivery Group' }} onClose={onClose} /></ToastProvider>)
  return { onClose, dialog: screen.getByRole('dialog', { name: 'Export group' }), ...view }
}

/** The dialog's own footer buttons, without the header's Close. */
const footer = (dialog: HTMLElement) =>
  within(dialog).getAllByRole('button').filter((b) => !b.hasAttribute('aria-label')).map((b) => b.textContent)
// Two regions: the links note (first) and progress or error text (last).
const statuses = (dialog: HTMLElement) => within(dialog).getAllByRole('status')
const status = (dialog: HTMLElement) => statuses(dialog)[1]
const noteRegion = (dialog: HTMLElement) => statuses(dialog)[0]
const exportButton = () => screen.findByRole('button', { name: 'Export' })

let clicked: { href: string; download: string }[]
const originals = { create: URL.createObjectURL, revoke: URL.revokeObjectURL }

beforeEach(() => {
  get.mockReset()
  clicked = []
  URL.createObjectURL = vi.fn(() => 'blob:group')
  URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
    clicked.push({ href: this.href, download: this.download })
  })
})
afterEach(() => {
  URL.createObjectURL = originals.create
  URL.revokeObjectURL = originals.revoke
  vi.restoreAllMocks()
})

describe('GroupExportModal estimate (#2972)', () => {
  it('says it is checking, with Export refused, until the estimate arrives', async () => {
    let resolve!: (v: unknown) => void
    answer(new Promise((r) => { resolve = r }))
    const { dialog } = open()
    expect(get).toHaveBeenCalledWith('/api/v1/groups/7/export/', expect.objectContaining({ params: { estimate: true } }))
    expect(within(dialog).getByText('Checking boards…')).toBeInTheDocument()
    expect(status(dialog)).toHaveTextContent('Checking boards.')
    const button = within(dialog).getByRole('button', { name: 'Export' })
    expect(button).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(button)
    expect(get).toHaveBeenCalledTimes(1)
    resolve(estimate([row(1, 'Only')]))
    expect(await screen.findByText('1 board will be saved in one JSON file.')).toBeInTheDocument()
    expect(status(dialog)).toHaveTextContent('')
    expect(button).not.toHaveAttribute('aria-disabled')
  })

  it('lists every board when all are included', async () => {
    answer(estimate([row(1, 'Initiatives'), row(2, 'Delivery')]))
    const { dialog } = open()
    expect(await screen.findByText('2 boards will be saved in one JSON file, with the parent/child links between their cards.')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Boards in this group' })).toHaveAttribute('tabindex', '0')
    expect(screen.getByText(/^Not included: boards in subgroups, files and members\./)).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /exporting a group/ })).toHaveAttribute('href', expect.stringContaining('features/export-import/#export-a-group-of-boards'))
    expect(footer(dialog)).toEqual(['Cancel', 'Export'])
  })

  it.each([
    [1, '1 parent/child link to a card on a board outside this file will be left out.'],
    [12, '12 parent/child links to cards on boards outside this file will be left out.'],
  ])('says before the download that %i link(s) will be left out, in the live region (#3512)', async (count, text) => {
    answer(estimate([row(1, 'Initiatives'), row(2, 'Delivery')], 20, count), new Promise(() => {}))
    const { dialog } = open()
    // Mounted before the estimate arrives, so the note is announced when it does.
    expect(noteRegion(dialog)).toBeEmptyDOMElement()
    const note = await screen.findByText(text)
    expect(noteRegion(dialog)).toContainElement(note)
    // Never in the region that later holds progress or error text (aria-atomic would re-read it).
    expect(status(dialog)).not.toContainElement(note)
    expect(note).not.toHaveClass('sr-only')
    // It stays while the file is prepared.
    fireEvent.click(await exportButton())
    expect(await screen.findByText(/^Preparing the file\./)).toBeInTheDocument()
    expect(note).toBeInTheDocument()
  })

  it('says nothing about links when none is left out, or when nothing can be exported (#3512)', async () => {
    answer(estimate([row(1, 'Initiatives'), row(2, 'Delivery')]))
    const first = open()
    await screen.findByText(/^2 boards will be saved/)
    expect(status(first.dialog)).toBeEmptyDOMElement()
    expect(noteRegion(first.dialog)).toBeEmptyDOMElement()
    first.unmount()
    answer(estimate([row(1, 'Initiatives', false)], 20, 3))
    const second = open()
    await waitFor(() => expect(within(second.dialog).queryByText('Checking boards…')).not.toBeInTheDocument())
    expect(second.dialog).not.toHaveTextContent('outside this file')
  })

  it('lists the boards that are left out last, with the reason', async () => {
    answer(estimate([row(1, LONG, false), row(2, 'Initiatives'), row(3, 'Delivery')]))
    open()
    expect(await screen.findByText('2 of 3 boards will be saved in one JSON file, with the parent/child links between them.')).toBeInTheDocument()
    const items = screen.getAllByRole('listitem').map((li) => li.textContent)
    expect(items).toEqual(['Initiatives', 'Delivery', `${LONG}Left out: its export restriction does not include your role`])
    expect(screen.getByText(LONG)).toHaveClass('break-words')
  })

  it.each([
    ['no board at all', estimate([]), 'This group has no boards you can export. Boards in subgroups are exported from their own group.'],
    ['none included', estimate([row(1, 'A', false)]), 'Export is restricted on every board in this group. A board admin can change this under Board settings › Export.'],
    ['more than one file holds', estimate([row(1, 'A'), row(2, 'B'), row(3, 'C')], 2), 'You can export 3 boards here, but one file holds up to 2. Export its boards one at a time from Board actions.'],
    ['a 403', httpError(403), "You can't export this group."],
    ['a 404', httpError(404), "You can't export this group."],
  ])('offers only Close for %s', async (_case, first, copy) => {
    answer(first)
    const { dialog, onClose } = open()
    expect(await screen.findByText(copy)).toBeInTheDocument()
    expect(footer(dialog)).toEqual(['Close'])
    expect(screen.queryByRole('list')).not.toBeInTheDocument()
    expect(screen.queryByText(/^Not included:/)).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByText('Close'))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('counts only the boards you can export toward the limit', async () => {
    answer(estimate([row(1, 'A'), row(2, 'B'), row(3, 'C', false)], 2))
    open()
    expect(await screen.findByText(/^2 of 3 boards will be saved/)).toBeInTheDocument()
  })

  it('tries again after a failed check and keeps focus in the dialog', async () => {
    answer(httpError(500), estimate([row(1, 'Only')]))
    const { dialog } = open()
    const again = await screen.findByRole('button', { name: 'Try again' })
    expect(screen.getByText("Couldn't check which boards can be exported.")).toBeInTheDocument()
    expect(footer(dialog)).toEqual(['Try again', 'Cancel'])
    again.focus()
    fireEvent.click(again)
    expect(dialog).toHaveFocus()
    expect(await exportButton()).toBeInTheDocument()
  })
})

describe('GroupExportModal export (#2972)', () => {
  const ready = estimate([row(1, 'Initiatives'), row(2, 'Delivery')])

  it('saves the file under the name the server gave, closes, and says where it went', async () => {
    let resolve!: (v: unknown) => void
    answer(ready, new Promise((r) => { resolve = r }))
    const { dialog, onClose } = open()
    const button = await exportButton()
    fireEvent.click(button)
    expect(button).toHaveTextContent('Exporting…')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).not.toBeDisabled()
    expect(status(dialog)).toHaveTextContent('Preparing the file. A large group can take a minute.')
    fireEvent.click(button)
    expect(get).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenLastCalledWith('/api/v1/groups/7/export/', expect.objectContaining({ responseType: 'blob' }))
    resolve({ data: new Blob(['{}']), headers: { 'content-disposition': 'attachment; filename="delivery-group-20261221-1930.json"' } })
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1))
    expect(clicked).toEqual([{ href: 'blob:group', download: 'delivery-group-20261221-1930.json' }])
    // Revoked late, so Safari and Firefox do not drop the download.
    expect(URL.revokeObjectURL).not.toHaveBeenCalled()
    await waitFor(() => expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:group'), { timeout: 3000 })
    expect(screen.getByText('Group exported')).toBeInTheDocument()
    // The visible toast and its announcement.
    expect(screen.getAllByText(/Check your downloads for delivery-group-20261221-1930\.json\./).length).toBeGreaterThan(0)
  })

  it('names the file after the group when the header cannot be read', async () => {
    answer(ready, { data: new Blob(['{}']), headers: {} })
    open()
    fireEvent.click(await exportButton())
    await waitFor(() => expect(clicked).toEqual([{ href: 'blob:group', download: 'delivery-group-export.json' }]))
  })

  it.each([
    ['nothing_to_export', httpError(400, { code: 'nothing_to_export', detail: 'x' }), /^This group has no boards you can export\./],
    ['export_restricted', httpError(403, { code: 'export_restricted', detail: 'x' }), /^Export is restricted on every board/],
    ['export_too_large', httpError(400, { code: 'export_too_large', detail: 'Too many rows.' }), 'Too many rows.'],
    ['export_not_importable', httpError(400, { code: 'export_not_importable', detail: '"B" has no column.' }), '"B" has no column.'],
    ['export_too_large without detail', httpError(400, { code: 'export_too_large' }), 'The export failed. Try again.'],
    ['a 403 without a code', httpError(403, { detail: 'x' }), "You can't export this group."],
    ['a 404', httpError(404, { detail: 'x' }), "This group isn't available anymore."],
    ['a 500 that is not JSON', httpError(500, '<html>'), 'The export failed. Try again.'],
    ['a body that is JSON null', httpError(502, 'null'), 'The export failed. Try again.'],
    ['no answer', { response: undefined }, "Couldn't reach the server. Check your connection and try again."],
  ])('explains %s and leaves Export as the retry', async (_case, failure, copy) => {
    answer(ready, failure, { data: new Blob(['{}']), headers: {} })
    const { dialog, onClose } = open()
    const button = await exportButton()
    fireEvent.click(button)
    const callout = await within(dialog).findByText(copy)
    expect(status(dialog)).toContainElement(callout)
    expect(callout.className).toContain('text-danger-on-tint')
    expect(onClose).not.toHaveBeenCalled()
    fireEvent.click(await exportButton())
    expect(within(dialog).queryByText(copy)).not.toBeInTheDocument()
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })

  it.each([
    [{ 'retry-after': '1500' }, '25 minutes'],
    [{}, 'a little while'],
  ])('gives the wait of a rate limit (%o)', async (headers, wait) => {
    answer(ready, httpError(429, { detail: 'x' }, headers as Record<string, string>))
    open()
    fireEvent.click(await exportButton())
    const callout = await screen.findByText(`You've reached the hourly export limit. Try again in ${wait}.`)
    expect(callout.className).toContain('text-warning-on-tint')
  })

  it('says nothing of its own for a signed-out session', async () => {
    answer(ready, httpError(401, { detail: 'x' }))
    const { dialog } = open()
    fireEvent.click(await exportButton())
    await waitFor(() => expect(within(dialog).getByRole('button', { name: 'Export' })).not.toHaveAttribute('aria-disabled'))
    expect(status(dialog)).toHaveTextContent('')
  })

  it('aborts the export when it is closed, and saves nothing that arrives late', async () => {
    let resolve!: (v: unknown) => void
    answer(ready, new Promise((r) => { resolve = r }))
    const { onClose, unmount } = open()
    fireEvent.click(await exportButton())
    fireEvent.click(screen.getByText('Cancel'))
    expect(onClose).toHaveBeenCalledTimes(1)
    unmount()
    const { signal } = get.mock.calls[1][1] as { signal: AbortSignal }
    expect(signal.aborted).toBe(true)
    resolve({ data: new Blob(['{}']), headers: {} })
    await Promise.resolve()
    expect(clicked).toEqual([])
  })

  it('aborts the estimate when it is closed', () => {
    answer(new Promise(() => {}))
    const { unmount } = open()
    unmount()
    expect((get.mock.calls[0][1] as { signal: AbortSignal }).signal.aborted).toBe(true)
  })
})

describe('groupExportFallbackName (#2972)', () => {
  it.each([['Delivery Group', 'delivery-group-export.json'], ['Équipe / R&D', 'equipe-rd-export.json'], ['日本', 'group-export.json']])('%s', (name, file) => {
    expect(groupExportFallbackName(name)).toBe(file)
  })
})
