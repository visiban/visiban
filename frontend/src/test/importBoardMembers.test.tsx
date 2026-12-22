import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ImportBoardModal from '../components/Board/ImportBoardModal'
import { importBoard } from '../api/boards'
import { importNotices, memberNotices } from '../utils/importSummary'
import type { ImportOptions, ImportSummary } from '../types'

// #1441: the "Include board members" option. Only the HTTP client is mocked so
// the real `importBoard` builder decides whether `import_members` is sent.
vi.mock('../api/client', () => ({
  default: { get: vi.fn(), post: vi.fn() },
}))

import client from '../api/client'

const mockGet = client.get as ReturnType<typeof vi.fn>
const mockPost = client.post as ReturnType<typeof vi.fn>

const withMembers = (members: unknown) =>
  new File([JSON.stringify({ schema_version: 2, name: 'B', members })], 'b.json', { type: 'application/json' })

const onImport = (file: File, name?: string, options?: ImportOptions) =>
  (options ? importBoard(file, name, undefined, options) : importBoard(file, name)).then(() => undefined)

function sentOptions(): Record<string, unknown> | null {
  const raw = (mockPost.mock.calls[0][1] as FormData).get('options')
  return raw === null ? null : JSON.parse(raw as string)
}

async function upload(file: File) {
  const user = userEvent.setup()
  render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={vi.fn()} />)
  await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, file)
  await screen.findByRole('group', { name: 'Include' })
  return user
}

beforeEach(() => {
  mockGet.mockReset().mockResolvedValue({ data: [] })
  mockPost.mockReset().mockResolvedValue({ data: { id: 1, import_summary: {} } })
})

describe('ImportBoardModal member option (#1441)', () => {
  it('is hidden when the file has no members list', async () => {
    await upload(withMembers(undefined))
    expect(screen.queryByRole('checkbox', { name: 'Include board members' })).toBeNull()
    await upload(withMembers([]))
    expect(screen.queryByRole('checkbox', { name: 'Include board members' })).toBeNull()
  })

  it('is off by default and a default import sends no options', async () => {
    const user = await upload(withMembers([{ username: 'ann', role: 'member' }]))
    const box = await screen.findByRole('checkbox', { name: 'Include board members' })
    expect(box).not.toBeChecked()
    expect(screen.getByText(/matched by username among people you can already see/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(mockPost).toHaveBeenCalled())
    expect(sentOptions()).toBeNull()
  })

  it('splits the helper: the hint is two sentences, the warnings are a visible note', async () => {
    await upload(withMembers([{ username: 'ann', role: 'member' }]))
    const box = await screen.findByRole('checkbox', { name: 'Include board members' })
    const hint = document.getElementById('import-members-hint')!
    expect(box).toHaveAttribute('aria-describedby', 'import-members-hint')
    expect(hint.textContent).toMatch(/^The file lists 1 member\. They are matched by username .* skipped\.$/)
    expect(hint.textContent).not.toMatch(/notified/)
    const note = screen.getByTestId('import-members-note')
    expect(note).toHaveClass('text-fg-secondary')
    expect(note).toHaveTextContent('People who are admins on the source board join as members.')
    expect(note).toHaveTextContent(/notified/)
    expect(note).toHaveTextContent(/check who was added/)
  })

  it('sends import_members true only when ticked', async () => {
    const user = await upload(withMembers([{ username: 'ann', role: 'member' }, { username: 'bo', role: 'admin' }]))
    await user.click(await screen.findByRole('checkbox', { name: 'Include board members' }))
    await user.click(screen.getByRole('button', { name: 'Import' }))
    await waitFor(() => expect(mockPost).toHaveBeenCalled())
    expect(sentOptions()).toEqual({ import_members: true })
  })

  it('is not offered for a CSV file', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={vi.fn()} />)
    await user.upload(
      document.querySelector('input[type="file"]') as HTMLInputElement,
      new File(['a,b'], 'b.csv', { type: 'text/csv' }),
    )
    await screen.findByRole('group', { name: 'Include' })
    expect(screen.queryByRole('checkbox', { name: 'Include board members' })).toBeNull()
  })
})

const summary = (members?: ImportSummary['members']): ImportSummary =>
  ({ options_applied: {}, skipped: {}, members }) as unknown as ImportSummary

describe('member import result notes (#1441)', () => {
  it('reports nothing without a members summary', () => {
    expect(memberNotices(summary())).toEqual([])
  })

  it('lists who was added and the counts the API returns, nothing finer', () => {
    const notes = importNotices(
      summary({
        in_file: 6, added: 2, unmatched: 2, role_capped: 1, skipped: 2,
        added_members: [{ username: 'ann', role: 'member' }, { username: 'bo', role: 'viewer' }],
      }),
    )
    expect(notes).toEqual([
      'Members: 2 of 6 added: ann (member), bo (viewer).',
      '2 could not be matched to someone you can see and were skipped.',
      '1 named as admin joined as a member.',
      '2 skipped: repeated, already on the board, or not valid.',
    ])
  })

  it('says so when nobody was added and caps a long list', () => {
    expect(memberNotices(summary({ in_file: 3, added: 0, unmatched: 3, role_capped: 0, skipped: 0, added_members: [] }))[0])
      .toBe('Members: none of the 3 listed were added.')
    const many = Array.from({ length: 25 }, (_, i) => ({ username: `u${i}`, role: 'member' }))
    const first = memberNotices(summary({ in_file: 25, added: 25, unmatched: 0, role_capped: 0, skipped: 0, added_members: many }))[0]
    expect(first).toContain('and 5 more.')
  })
})
