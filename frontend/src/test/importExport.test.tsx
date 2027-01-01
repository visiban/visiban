import { describe, it, expect, vi, beforeEach, type Mock } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ImportBoardModal from '../components/Board/ImportBoardModal'
import ImportSkippedToast from '../components/Board/ImportSkippedToast'
import { ToastProvider } from '../contexts/ToastContext'
import { countImportWarnings, forSampleImport, formatImportSkipped, hasImportSkips, importNotices, skippedFiles, importWarnings, IMPORT_SKIPPED_TOAST_MS } from '../utils/importSummary'
import { getSiteConfig } from '../api/auth'
import type { ImportOptions, ImportSkippedCounts, ImportSummary, SiteConfig } from '../types'

// The modal fetches the sample list on open (#1452). Keep the rest of the real
// module: the export tests below import it dynamically.
vi.mock('../api/boards', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/boards')>()),
  listSampleBoards: vi.fn().mockResolvedValue([]),
  getSampleBoardFile: vi.fn(),
}))

// The dialog reads the server's import limit from site-config (#3166).
vi.mock('../api/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../api/auth')>()),
  getSiteConfig: vi.fn(),
}))

const MB = 1024 * 1024

describe('ImportBoardModal', () => {
  let onImport: Mock<(file: File, name?: string) => Promise<void>>
  let onCancel: Mock<() => void>

  beforeEach(() => {
    onImport = vi.fn<(file: File, name?: string) => Promise<void>>().mockResolvedValue(undefined)
    onCancel = vi.fn<() => void>()
    vi.mocked(getSiteConfig).mockReset().mockResolvedValue({ board_import_max_bytes: 25 * MB } as SiteConfig)
  })

  it('renders with a file input and Import button', () => {
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    expect(screen.getByText('Import Board')).toBeInTheDocument()
    expect(screen.getByText('Click to select a .json, .csv or .zip file')).toBeInTheDocument()
    expect(screen.getByText(/Imports are limited to/).closest('div')?.parentElement?.querySelector('[data-status-icon="info"]')).not.toBeNull()
    expect(screen.getByText('Import')).toBeInTheDocument()
    expect(screen.getByText('Cancel')).toBeInTheDocument()
  })

  it('states the import limits the server enforces (#3164)', async () => {
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const notice = screen.getByText(/Imports are limited to/)
    await waitFor(() => expect(getSiteConfig).toHaveBeenCalled())
    expect(notice).toHaveTextContent(
      'Imports are limited to 5,000 cards, 50 columns, 100 swimlanes, and a 25 MB file. '
      + 'A board with a long history can reach the 50,000-row limit (about 2,850 cards) or the file size limit first. '
      + 'For larger boards, split into smaller boards before importing.',
    )
    expect(within(notice).getByText('5,000 cards').tagName).toBe('STRONG')
    expect(within(notice).getByText('25 MB').tagName).toBe('STRONG')
    expect(notice).not.toHaveTextContent('500 cards,')
  })

  describe('file size limit from site-config (#3166)', () => {
    const sized = (bytes: number) => Object.defineProperty(
      new File(['{}'], 'board.json', { type: 'application/json' }),
      'size',
      { value: bytes },
    )

    async function submit(bytes: number) {
      const user = userEvent.setup()
      const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
      await user.upload(fileInput, sized(bytes))
      await user.click(screen.getByText('Import'))
    }

    it('shows and enforces a raised server limit', async () => {
      vi.mocked(getSiteConfig).mockResolvedValue({ board_import_max_bytes: 50 * MB } as SiteConfig)
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      const notice = screen.getByText(/Imports are limited to/)
      await waitFor(() => expect(within(notice).getByText('50 MB').tagName).toBe('STRONG'))

      // Over the old 10 MB and the 25 MB default, under the server's 50 MB: uploaded.
      await submit(30 * MB)
      await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
    })

    it('leaves a .zip export with files to the server limit (#2897)', async () => {
      vi.mocked(getSiteConfig).mockResolvedValue({ board_import_max_bytes: 25 * MB } as SiteConfig)
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      await waitFor(() => expect(screen.getByText('25 MB')).toBeInTheDocument())
      const user = userEvent.setup()
      const zip = Object.defineProperty(new File(['PK'], 'board.zip', { type: 'application/zip' }), 'size', { value: 200 * MB })
      await user.upload(document.querySelector('input[type="file"]') as HTMLInputElement, zip)
      expect(screen.getByText(/ZIP/)).toBeInTheDocument()
      await user.click(screen.getByText('Import'))
      await waitFor(() => expect(onImport).toHaveBeenCalledTimes(1))
      expect(vi.mocked(onImport).mock.calls[0][0]).toBe(zip)
      expect(screen.queryByText(/File is too large/)).toBeNull()
    })

    it('detects a .zip by its type when the name has no extension (#2897)', async () => {
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      const user = userEvent.setup({ applyAccept: false })
      await user.upload(
        document.querySelector('input[type="file"]') as HTMLInputElement,
        new File(['PK'], 'export', { type: 'application/x-zip-compressed' }),
      )
      expect(screen.getByText(/ZIP/)).toBeInTheDocument()
    })

    it('refuses a file over a raised limit and names that limit', async () => {
      vi.mocked(getSiteConfig).mockResolvedValue({ board_import_max_bytes: 50 * MB } as SiteConfig)
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      await waitFor(() => expect(screen.getByText('50 MB')).toBeInTheDocument())

      await submit(50 * MB + 1)
      expect(await screen.findByText('File is too large. Maximum size is 50 MB.')).toBeInTheDocument()
      expect(onImport).not.toHaveBeenCalled()
    })

    it('follows a lowered limit that is not whole megabytes', async () => {
      vi.mocked(getSiteConfig).mockResolvedValue({ board_import_max_bytes: 1.5 * MB } as SiteConfig)
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      await waitFor(() => expect(screen.getByText('1.5 MB')).toBeInTheDocument())

      await submit(2 * MB)
      expect(await screen.findByText('File is too large. Maximum size is 1.5 MB.')).toBeInTheDocument()
      expect(onImport).not.toHaveBeenCalled()
    })

    it('formats a limit under 1 MB in KB', async () => {
      vi.mocked(getSiteConfig).mockResolvedValue({ board_import_max_bytes: 512 * 1024 } as SiteConfig)
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      await waitFor(() => expect(screen.getByText('512.0 KB')).toBeInTheDocument())
    })

    it.each([
      [1310720, '1.3 MB'],
      [1280, '1.3 KB'],
    ])('rounds a half-tenth limit of %i bytes up to %s', async (bytes, label) => {
      vi.mocked(getSiteConfig).mockResolvedValue({ board_import_max_bytes: bytes } as SiteConfig)
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      await waitFor(() => expect(screen.getByText(label)).toBeInTheDocument())
    })

    it.each([
      ['the fetch fails', () => vi.mocked(getSiteConfig).mockRejectedValue(new Error('offline'))],
      ['the server predates the field', () => vi.mocked(getSiteConfig).mockResolvedValue({} as SiteConfig)],
      ['the value is not a positive number', () => vi.mocked(getSiteConfig).mockResolvedValue({ board_import_max_bytes: 0 } as SiteConfig)],
    ])('keeps the 25 MB default when %s', async (_label, arrange) => {
      arrange()
      render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
      await waitFor(() => expect(getSiteConfig).toHaveBeenCalled())
      expect(screen.getByText('25 MB')).toBeInTheDocument()

      await submit(25 * MB + 1)
      expect(await screen.findByText('File is too large. Maximum size is 25 MB.')).toBeInTheDocument()
      expect(onImport).not.toHaveBeenCalled()
    })
  })

  it('shows the Trello link only when onSwitchToTrello is provided', async () => {
    const user = userEvent.setup()
    const { unmount } = render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
    expect(screen.queryByRole('button', { name: 'Import a Trello export' })).not.toBeInTheDocument()
    unmount()

    const onSwitch = vi.fn()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} onSwitchToTrello={onSwitch} />)
    await user.click(screen.getByRole('button', { name: 'Import a Trello export' }))
    expect(onSwitch).toHaveBeenCalledTimes(1)
  })

  it('has a hidden file input that accepts .json, .csv and .zip', () => {
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    expect(fileInput).toBeTruthy()
    expect(fileInput.accept).toBe('.json,.csv,.zip')
  })

  it('Import button is disabled when no file is selected', () => {
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const importBtn = screen.getByText('Import')
    expect(importBtn).toBeDisabled()
  })

  it('shows file name and size after selecting a valid file', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const file = new File(['{"name":"Test Board"}'], 'board.json', { type: 'application/json' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(fileInput, file)

    await waitFor(() => {
      expect(screen.getByText('board.json')).toBeInTheDocument()
    })
  })

  it('validates file type and shows error for unsupported formats', async () => {
    const user = userEvent.setup({ applyAccept: false })
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    // Select a .txt file (unsupported) — applyAccept: false lets us bypass the HTML accept filter
    const file = new File(['hello world'], 'data.txt', { type: 'text/plain' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(fileInput, file)

    // Click Import to trigger validation
    const importBtn = screen.getByText('Import')
    await user.click(importBtn)

    await waitFor(() => {
      expect(screen.getByText('Unsupported file format. Please upload a .json, .csv or .zip file.')).toBeInTheDocument()
    })

    expect(onImport).not.toHaveBeenCalled()
  })

  it('associates the File and Board name labels with their controls (#1440)', () => {
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const picker = screen.getByLabelText('File', { exact: false, selector: 'button' })
    expect(picker.tagName).toBe('BUTTON')
    expect(picker).toHaveAccessibleName(/^File\s+Click to select a \.json, \.csv or \.zip file$/)

    const nameInput = screen.getByLabelText(/Board name/)
    expect(nameInput.tagName).toBe('INPUT')
    expect(nameInput).toHaveAttribute('placeholder', expect.stringContaining('Imported'))
  })

  it('keeps the chosen file in the picker accessible name (#1440)', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(fileInput, new File(['{}'], 'board.json', { type: 'application/json' }))
    expect(screen.getByRole('button', { name: /^File\s+board\.json/ })).toBeInTheDocument()
  })

  it('accepts a .csv file without error', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const file = new File(['col1,col2\nval1,val2'], 'export.csv', { type: 'text/csv' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(fileInput, file)

    await waitFor(() => {
      expect(screen.getByText('export.csv')).toBeInTheDocument()
    })

    await user.click(screen.getByText('Import'))

    await waitFor(() => {
      expect(onImport).toHaveBeenCalledWith(file, undefined)
    })
  })

  it('shows error when file exceeds the 25 MB default limit', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    // Use a tiny file with a mocked size property — avoids allocating 26 MB in CI
    const file = Object.defineProperty(
      new File(['x'], 'huge.json', { type: 'application/json' }),
      'size',
      { value: 26 * 1024 * 1024 },
    )
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(fileInput, file)
    await user.click(screen.getByText('Import'))

    await waitFor(() => {
      expect(screen.getByText('File is too large. Maximum size is 25 MB.')).toBeInTheDocument()
    })

    expect(onImport).not.toHaveBeenCalled()
  })

  it('passes optional board name override to onImport', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const file = new File(['{}'], 'board.json', { type: 'application/json' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(fileInput, file)

    // Type a custom board name
    const nameInput = screen.getByPlaceholderText('Leave blank for "Imported: <name from file>"')
    await user.type(nameInput, 'My Custom Board')

    await user.click(screen.getByText('Import'))

    await waitFor(() => {
      expect(onImport).toHaveBeenCalledWith(file, 'My Custom Board')
    })
  })

  it('calls onCancel when Cancel button is clicked', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    await user.click(screen.getByText('Cancel'))
    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('calls onCancel when clicking the backdrop', async () => {
    const user = userEvent.setup()
    const { container } = render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    // The outer div is the backdrop
    const backdrop = container.firstChild as HTMLElement
    await user.click(backdrop)

    expect(onCancel).toHaveBeenCalledOnce()
  })

  it('shows import error from failed API call', async () => {
    const user = userEvent.setup()
    onImport.mockRejectedValue({ response: { data: { detail: 'Invalid board format' } } })

    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const file = new File(['{}'], 'board.json', { type: 'application/json' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement

    await user.upload(fileInput, file)
    await user.click(screen.getByText('Import'))

    await waitFor(() => {
      expect(screen.getByText('Invalid board format')).toBeInTheDocument()
    })
  })

  // #1373 — handleSubmit's floating-promise call site is the board-name
  // input's Enter key (not the Import button, which is a plain function
  // reference and was never flagged). Exercise that exact site.
  it('shows import error when submitting via Enter on the board name field', async () => {
    const user = userEvent.setup()
    onImport.mockRejectedValue({ response: { data: { detail: 'Invalid board format' } } })

    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={onCancel} />)

    const file = new File(['{}'], 'board.json', { type: 'application/json' })
    const fileInput = document.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(fileInput, file)

    const nameInput = screen.getByPlaceholderText('Leave blank for "Imported: <name from file>"')
    await user.type(nameInput, 'My Board{Enter}')

    expect(await screen.findByText('Invalid board format')).toBeInTheDocument()
    expect(onImport).toHaveBeenCalledTimes(1)
  })
})

describe('Export dropdown (BoardView)', () => {
  // The export dropdown is embedded in BoardView which requires extensive context.
  // We test the export API functions and the dropdown behavior conceptually via
  // unit tests of the export functions.

  it('exportBoardCsv opens correct URL', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    // Import after setting up the mock
    const { exportBoardCsv } = await import('../api/boards')
    exportBoardCsv(42)

    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/boards/42/export/'),
      '_blank'
    )
    openSpy.mockRestore()
  })

  it('exportBoardJson opens correct URL with format=json', async () => {
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)

    const { exportBoardJson } = await import('../api/boards')
    exportBoardJson(42)

    expect(openSpy).toHaveBeenCalledWith(
      expect.stringContaining('/api/v1/boards/42/export/?format=json'),
      '_blank'
    )
    openSpy.mockRestore()
  })
})

describe('ImportBoardModal — keyboard (#1376)', () => {
  it('the file dropzone is a real button that opens the file chooser on Enter and Space', async () => {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={vi.fn()} onCancel={vi.fn()} />)
    const zone = screen.getByRole('button', { name: /click to select a \.json, \.csv or \.zip file/i })
    expect(zone).toHaveAttribute('type', 'button')
    const clickSpy = vi.spyOn(HTMLInputElement.prototype, 'click')
    zone.focus()
    await user.keyboard('{Enter}')
    await user.keyboard(' ')
    expect(clickSpy).toHaveBeenCalledTimes(2)
    clickSpy.mockRestore()
  })
})

// #119 — selective import: the "Include" options.
describe('ImportBoardModal — Include options (#119)', () => {
  type OnImport = (file: File, name?: string, options?: ImportOptions) => Promise<void>
  let onImport: Mock<OnImport>

  beforeEach(() => {
    onImport = vi.fn<OnImport>().mockResolvedValue(undefined)
  })

  const jsonFile = () => new File(['{}'], 'board.json', { type: 'application/json' })
  const csvFile = () => new File(['Title,Column,Swimlane'], 'board.csv', { type: 'text/csv' })

  async function setup(file: File = jsonFile()) {
    const user = userEvent.setup()
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={vi.fn()} />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(input, file)
    return { user, input, file }
  }

  const box = (name: string) => screen.getByRole('checkbox', { name })
  const summary = () => document.getElementById('import-summary')

  it('shows no Include options before a file is chosen', () => {
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={vi.fn()} />)
    expect(screen.queryByRole('group', { name: 'Include' })).not.toBeInTheDocument()
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
    expect(summary()).toBeNull()
  })

  it('shows no Include options for an unsupported file', async () => {
    const user = userEvent.setup({ applyAccept: false })
    render(<ImportBoardModal onImportGroup={vi.fn()} onImport={onImport} onCancel={vi.fn()} />)
    const input = document.querySelector('input[type="file"]') as HTMLInputElement
    await user.upload(input, new File(['x'], 'data.txt', { type: 'text/plain' }))
    expect(screen.queryAllByRole('checkbox')).toHaveLength(0)
  })

  it('shows five rows, all checked, for a JSON file in order', async () => {
    await setup()
    const group = screen.getByRole('group', { name: 'Include' })
    const names = within(group).getAllByRole('checkbox').map((c) => c.closest('label')?.textContent)
    expect(names).toEqual(['Cards', 'Comments', 'Checklist items', 'Card history', 'Labels'])
    within(group).getAllByRole('checkbox').forEach((c) => expect(c).toBeChecked())
    expect(group).toHaveAccessibleDescription(
      'Board structure (name, columns, swimlanes, custom fields) is always imported.',
    )
  })

  it('shows only Cards and Labels for a CSV file', async () => {
    await setup(csvFile())
    // CSV import does not restore custom field definitions (#1449).
    expect(screen.getByRole('group', { name: 'Include' })).toHaveAccessibleDescription(
      'Board structure (name, columns, swimlanes) is always imported.',
    )
    const names = screen.getAllByRole('checkbox').map((c) => c.closest('label')?.textContent)
    expect(names).toEqual(['Cards', 'Labels'])
    expect(summary()).toHaveTextContent(/^Importing: everything$/)
  })

  it('calls onImport with two arguments when everything is included', async () => {
    const { user, file } = await setup()
    await user.click(screen.getByText('Import'))
    await waitFor(() => expect(onImport).toHaveBeenCalled())
    expect(onImport.mock.calls[0]).toEqual([file, undefined])
  })

  it('unchecking Labels shows its consequence, wired by aria-describedby', async () => {
    const { user, file } = await setup()
    const labels = box('Labels')
    expect(labels).toHaveAccessibleDescription('Label definitions and the labels on cards.')
    await user.click(labels)
    expect(labels).toHaveAccessibleDescription('Card labels are skipped')
    await user.click(screen.getByText('Import'))
    await waitFor(() =>
      expect(onImport).toHaveBeenCalledWith(file, undefined, {
        labels: false, cards: true, comments: true, checklist: true, history: true,
      }),
    )
  })

  it('unchecking Cards unchecks and disables its dependents and sends all four false', async () => {
    const { user, file } = await setup()
    await user.click(box('Cards'))
    for (const name of ['Comments', 'Checklist items', 'Card history']) {
      expect(box(name)).not.toBeChecked()
      expect(box(name)).toBeDisabled()
      expect(box(name)).toHaveAccessibleDescription('Requires Cards')
    }
    expect(box('Cards')).toHaveAccessibleDescription('Cards and everything on them are skipped')
    // Only the label text dims; the native disabled control dims itself.
    const historyLabel = box('Card history').closest('label') as HTMLElement
    expect(historyLabel.className).not.toMatch(/opacity-/)
    expect(within(historyLabel).getByText('Card history')).toHaveClass('text-fg-muted')
    expect(box('Labels')).toBeEnabled()
    await user.click(screen.getByText('Import'))
    await waitFor(() =>
      expect(onImport).toHaveBeenCalledWith(file, undefined, {
        labels: true, cards: false, comments: false, checklist: false, history: false,
      }),
    )
  })

  it('re-checking Cards restores a deliberate uncheck of Card history', async () => {
    const { user } = await setup()
    await user.click(box('Card history'))
    expect(box('Card history')).toHaveAccessibleDescription('Movements and activity are skipped')
    await user.click(box('Cards'))
    await user.click(box('Cards'))
    expect(box('Comments')).toBeChecked()
    expect(box('Checklist items')).toBeChecked()
    expect(box('Card history')).not.toBeChecked()
    expect(box('Card history')).toBeEnabled()
  })

  it('a disabled dependent is not reachable by Tab', async () => {
    const { user } = await setup()
    await user.click(box('Cards'))
    box('Cards').focus()
    await user.tab()
    expect(document.activeElement).toBe(box('Labels'))
  })

  it('summary line lists only what is selected', async () => {
    const { user } = await setup()
    expect(summary()).toHaveTextContent(/^Importing: everything$/)
    await user.click(box('Comments'))
    expect(summary()).toHaveTextContent('Importing: structure, cards, labels, checklist items, history')
    await user.click(box('Cards'))
    expect(summary()).toHaveTextContent(/^Importing: structure, labels$/)
    await user.click(box('Labels'))
    expect(summary()).toHaveTextContent(/^Importing: structure only$/)
    expect(screen.getByRole('button', { name: 'Import' })).toHaveAccessibleDescription('Importing: structure only')
  })

  it('has one status region that announces only the Cards cascade', async () => {
    const { user } = await setup()
    const regions = screen.getAllByRole('status')
    expect(regions).toHaveLength(1)
    expect(regions[0]).toHaveAttribute('aria-live', 'polite')
    expect(regions[0]).toHaveTextContent('')
    await user.click(box('Labels'))
    expect(regions[0]).toHaveTextContent('')
    await user.click(box('Cards'))
    expect(regions[0]).toHaveTextContent(
      'Comments, checklist items, and card history are unavailable while Cards is unchecked',
    )
    await user.click(box('Cards'))
    expect(regions[0]).toHaveTextContent('Comments, checklist items, and card history are available again')
  })

  it('disables every checkbox while submitting', async () => {
    let resolve: () => void = () => {}
    onImport.mockImplementation(() => new Promise<void>((r) => { resolve = r }))
    const { user } = await setup()
    await user.click(screen.getByText('Import'))
    await waitFor(() => expect(screen.getByText('Importing...')).toBeInTheDocument())
    screen.getAllByRole('checkbox').forEach((c) => expect(c).toBeDisabled())
    expect(screen.getByRole('button', { name: 'Importing...' })).not.toHaveAttribute('aria-describedby')
    resolve()
    await waitFor(() => expect(box('Labels')).toBeEnabled())
  })

  it('choosing a new file resets the selections', async () => {
    const { user, input } = await setup()
    await user.click(box('Cards'))
    await user.click(box('Labels'))
    await user.upload(input, new File(['{}'], 'other.json', { type: 'application/json' }))
    screen.getAllByRole('checkbox').forEach((c) => {
      expect(c).toBeChecked()
      expect(c).toBeEnabled()
    })
    expect(screen.getAllByRole('status')[0]).toHaveTextContent('')
  })

  it('Cards copy names assignees and due dates for both JSON and CSV', async () => {
    const { user, input } = await setup()
    expect(box('Cards')).toHaveAccessibleDescription('Includes assignees and due dates.')
    await user.upload(input, csvFile())
    expect(box('Cards')).toHaveAccessibleDescription('Includes assignees and due dates.')
  })

  it('a CSV import does not announce a cascade for rows it does not show', async () => {
    const { user } = await setup(csvFile())
    const region = screen.getByRole('status')
    await user.click(box('Cards'))
    expect(region).toHaveTextContent('')
    await user.click(box('Cards'))
    expect(region).toHaveTextContent('')
  })

  it('a CSV import sends only cards and labels', async () => {
    const { user, file } = await setup(csvFile())
    await user.click(box('Cards'))
    expect(summary()).toHaveTextContent(/^Importing: structure, labels$/)
    await user.click(screen.getByText('Import'))
    await waitFor(() => expect(onImport).toHaveBeenCalledWith(file, undefined, { cards: false, labels: true }))
  })
})

describe('formatImportSkipped (#119)', () => {
  const zero: ImportSkippedCounts = {
    cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0,
  }
  const summaryOf = (skipped: Partial<ImportSkippedCounts>): ImportSummary => ({
    options_applied: { labels: true, cards: true, comments: true, checklist: true, history: true },
    skipped: { ...zero, ...skipped },
  })

  it('returns null when nothing was skipped', () => {
    expect(formatImportSkipped(summaryOf({}))).toBeNull()
    expect(formatImportSkipped(undefined)).toBeNull()
  })

  it('lists only non-zero counts, singular for one', () => {
    expect(formatImportSkipped(summaryOf({ cards: 12, comments: 30, label_refs: 4 }))).toBe(
      'Board imported. Skipped: 12 cards, 30 comments, 4 card labels.',
    )
    expect(formatImportSkipped(summaryOf({ cards: 1, checklist_items: 1, label_refs: 1 }))).toBe(
      'Board imported. Skipped: 1 card, 1 checklist item, 1 card label.',
    )
  })

  it('sums movements and activities into history entries', () => {
    expect(formatImportSkipped(summaryOf({ movements: 5, activities: 6 }))).toBe(
      'Board imported. Skipped: 11 history entries.',
    )
    expect(formatImportSkipped(summaryOf({ activities: 1 }))).toBe(
      'Board imported. Skipped: 1 history entry.',
    )
  })

  it('counts block and gate history as history entries and lists card relations (#2413, #1448)', () => {
    expect(formatImportSkipped(summaryOf({ movements: 2, blocks: 3, gate_transitions: 1 }))).toBe(
      'Board imported. Skipped: 6 history entries.',
    )
    expect(formatImportSkipped(summaryOf({ relations: 1 }))).toBe(
      'Board imported. Skipped: 1 card relation.',
    )
    expect(formatImportSkipped(summaryOf({ cards: 4, relations: 2 }))).toBe(
      'Board imported. Skipped: 4 cards, 2 card relations.',
    )
  })

  it('lists unmatched default team members and unresolved board settings (#2761)', () => {
    expect(formatImportSkipped(summaryOf({ team_members: 1 }))).toBe(
      'Board imported. Skipped: 1 default team member.',
    )
    expect(formatImportSkipped(summaryOf({ team_members: 2, board_settings: 1 }))).toBe(
      'Board imported. Skipped: 2 default team members, 1 board setting.',
    )
  })

  it('caps at three items then "and N more"', () => {
    expect(formatImportSkipped(summaryOf({ cards: 2, comments: 3, checklist_items: 4, label_refs: 1, movements: 5 }))).toBe(
      'Board imported. Skipped: 2 cards, 3 comments, 4 checklist items, and 2 more.',
    )
  })

  it('reports files and links an import could not keep in their own sentences (#2897)', () => {
    const files = (skipped: number, references_skipped: number): ImportSummary => ({
      ...summaryOf({ cards: 2 }),
      files: { imported: 0, skipped, bytes: 0, references_skipped },
    })
    expect(formatImportSkipped(files(1, 0))).toBe(
      'Board imported. 1 file was not in this export; its place shows \u201cFile not included\u201d. Skipped: 2 cards.',
    )
    expect(formatImportSkipped(files(3, 2))).toBe(
      'Board imported. 3 files were not in this export; their places show \u201cFile not included\u201d. '
        + '2 links were left out. Skipped: 2 cards.',
    )
    expect(formatImportSkipped({ ...summaryOf({}), files: { imported: 0, skipped: 0, bytes: 0, references_skipped: 1 } })).toBe(
      'Board imported. 1 link was left out.',
    )
    expect(formatImportSkipped({ ...summaryOf({}), files: { imported: 5, skipped: 0, bytes: 9, references_skipped: 0 } })).toBeNull()
    expect(hasImportSkips({ ...summaryOf({}), files: { imported: 0, skipped: 2, bytes: 0, references_skipped: 0 } })).toBe(true)
  })

  it('reports files of a type that cannot be imported in a sentence of their own (#2897)', () => {
    const files = (skipped: number, unsupported: number): ImportSummary => ({
      ...summaryOf({}),
      files: { imported: 1, skipped, unsupported, bytes: 9, references_skipped: 0 },
    })
    expect(formatImportSkipped(files(0, 1))).toBe(
      'Board imported. 1 file had a type that cannot be imported; its place shows \u201cFile not included\u201d.',
    )
    // Never folded into the not-in-this-export sentence: the fix for each differs.
    expect(formatImportSkipped(files(3, 2))).toBe(
      'Board imported. 3 files were not in this export; their places show \u201cFile not included\u201d. '
        + '2 files had a type that cannot be imported; their places show \u201cFile not included\u201d.',
    )
    expect(hasImportSkips(files(0, 2))).toBe(true)
    expect(skippedFiles(files(4, 2))).toEqual({ files: 4, unsupported: 2, references: 0 })
    // Servers from before the count was added send no `unsupported`.
    expect(skippedFiles({ ...summaryOf({}), files: { imported: 0, skipped: 1, bytes: 0, references_skipped: 0 } }))
      .toEqual({ files: 1, unsupported: 0, references: 0 })
  })

  it('says files were left out because file uploads are turned off on the site', () => {
    const off = (skipped: number) => ({
      ...summaryOf({}),
      files: { imported: 0, skipped, unsupported: 0, bytes: 0, references_skipped: 0, uploads_disabled: true },
    })
    expect(formatImportSkipped(off(1))).toBe(
      'Board imported. 1 file was not imported because file uploads are turned off on this site; its place shows \u201cFile not included\u201d.',
    )
    expect(formatImportSkipped(off(3))).toBe(
      'Board imported. 3 files were not imported because file uploads are turned off on this site; their places show \u201cFile not included\u201d.',
    )
  })

  it('reports unmatched assignees in their own sentence, ahead of the skipped list (#2198)', () => {
    expect(formatImportSkipped(summaryOf({ assignees: 1 }))).toBe(
      "Board imported. 1 assignee didn't match a user and was left unassigned.",
    )
    expect(formatImportSkipped(summaryOf({ assignees: 3, cards: 2, comments: 3, checklist_items: 4, label_refs: 1 }))).toBe(
      "Board imported. 3 assignees didn't match a user and were left unassigned. "
        + 'Skipped: 2 cards, 3 comments, 4 checklist items, and 1 more.',
    )
  })

  it('a sample import shows no assignee sentence; a user file still does (#2198)', () => {
    const summary = summaryOf({ assignees: 96 })
    expect(formatImportSkipped(forSampleImport(summary))).toBeNull()
    expect(formatImportSkipped(summary)).toBe(
      "Board imported. 96 assignees didn't match a user and were left unassigned.",
    )
    // Other skips on a sample still show; only the assignee count is dropped.
    expect(formatImportSkipped(forSampleImport(summaryOf({ assignees: 96, cards: 2 })))).toBe(
      'Board imported. Skipped: 2 cards.',
    )
    expect(forSampleImport(summaryOf({ cards: 2 }))).toEqual(summaryOf({ cards: 2 }))
  })

  it('a linked pair drops assignees and notices but keeps its dropped links (#3507)', () => {
    const group = {
      ...summaryOf({ assignees: 96 }), notices: ['Members were not imported.'], links_imported: 15,
      skipped: { ...summaryOf({ assignees: 96 }).skipped, parent_links: 1, default_child_boards: 0 },
    }
    const shown = forSampleImport(group)
    expect(shown.links_imported).toBe(15)
    expect(shown.skipped).toMatchObject({ assignees: 0, parent_links: 1 })
    expect(shown.notices).toEqual([])
    expect(hasImportSkips(shown)).toBe(true)
    expect(hasImportSkips({ ...shown, skipped: { ...shown.skipped, parent_links: 0 } })).toBe(false)
    expect(group.skipped.assignees).toBe(96)
  })

  it('treats a missing assignees count (older server) as zero', () => {
    // `zero` has no `assignees` key, as a pre-#2198 server sends.
    expect('assignees' in zero).toBe(false)
    expect(formatImportSkipped(summaryOf({}))).toBeNull()
  })
})

// The notice renders in the shared toast region (#2060).
const renderNotice = (ui: React.ReactNode) => render(<ToastProvider>{ui}</ToastProvider>)

describe('ImportSkippedToast (#119)', () => {
  const summary: ImportSummary = {
    options_applied: { labels: false, cards: true, comments: true, checklist: true, history: true },
    skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 1, movements: 0, activities: 0 },
  }

  it('fills the shared polite region a tick later, and auto-dismisses after 8 seconds', () => {
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(<ImportSkippedToast summary={summary} onDismiss={onDismiss} />)
      const status = screen.getByRole('status')
      const notice = screen.getByTestId('import-notice')
      expect(status).toHaveTextContent('')
      expect(notice).toHaveAttribute('data-variant', 'info')
      // The shared region carries the explicit width (#1439, #2060).
      const region = screen.getByRole('region', { name: 'Notifications' })
      expect(region.className).toContain('w-max')
      expect(region.className).toContain('max-w-[min(24rem,calc(100%-2rem))]')
      act(() => { vi.advanceTimersByTime(0) })
      expect(status).toHaveTextContent('Board imported. Skipped: 1 card label.')
      act(() => { vi.advanceTimersByTime(7999) })
      expect(onDismiss).not.toHaveBeenCalled()
      act(() => { vi.advanceTimersByTime(1) })
      expect(onDismiss).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('pauses the auto-dismiss while hovered or focused', () => {
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(<ImportSkippedToast summary={summary} onDismiss={onDismiss} />)
      act(() => { vi.advanceTimersByTime(0) })
      const region = screen.getByRole('region', { name: 'Notifications' })
      fireEvent.pointerEnter(region, { pointerType: 'mouse' })
      act(() => { vi.advanceTimersByTime(20000) })
      expect(onDismiss).not.toHaveBeenCalled()
      fireEvent.pointerLeave(region, { pointerType: 'mouse' })
      const close = within(screen.getByTestId('import-notice')).getByRole('button', { name: 'Dismiss notification' })
      act(() => { close.focus() })
      act(() => { vi.advanceTimersByTime(20000) })
      expect(onDismiss).not.toHaveBeenCalled()
      act(() => { close.blur() })
      act(() => { vi.advanceTimersByTime(8000) })
      expect(onDismiss).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('announces unmatched assignees and stays until dismissed (#2198)', () => {
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(
        <ImportSkippedToast summary={{ ...summary, skipped: { ...summary.skipped, label_refs: 0, assignees: 2 } }} onDismiss={onDismiss} />,
      )
      act(() => { vi.advanceTimersByTime(0) })
      const text = "Board imported. 2 assignees didn't match a user and were left unassigned."
      expect(screen.getByRole('status')).toHaveTextContent(text)
      expect(screen.getByTestId('import-notice')).toHaveTextContent(text)
      act(() => { vi.advanceTimersByTime(60000) })
      expect(onDismiss).not.toHaveBeenCalled()
      expect(screen.getByTestId('import-notice')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('reports files the export did not carry, and stays until dismissed (#2897)', () => {
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(
        <ImportSkippedToast
          summary={{
            ...summary,
            skipped: { ...summary.skipped, label_refs: 0 },
            files: { imported: 0, skipped: 3, bytes: 0, references_skipped: 0 },
          }}
          onDismiss={onDismiss}
        />,
      )
      act(() => { vi.advanceTimersByTime(0) })
      const text = 'Board imported. 3 files were not in this export; their places show \u201cFile not included\u201d.'
      expect(screen.getByRole('status')).toHaveTextContent(text)
      expect(screen.getByTestId('import-notice')).toHaveTextContent(text)
      act(() => { vi.advanceTimersByTime(60000) })
      expect(onDismiss).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a file of a type that cannot be imported alone also keeps the notice up (#2897)', () => {
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(
        <ImportSkippedToast
          summary={{
            ...summary,
            skipped: { ...summary.skipped, label_refs: 0 },
            files: { imported: 1, skipped: 0, unsupported: 1, bytes: 9, references_skipped: 0 },
          }}
          onDismiss={onDismiss}
        />,
      )
      act(() => { vi.advanceTimersByTime(0) })
      expect(screen.getByTestId('import-notice')).toHaveTextContent(
        'Board imported. 1 file had a type that cannot be imported; its place shows \u201cFile not included\u201d.',
      )
      act(() => { vi.advanceTimersByTime(60000) })
      expect(onDismiss).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a skipped link alone also keeps the notice up (#2897)', () => {
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(
        <ImportSkippedToast
          summary={{
            ...summary,
            skipped: { ...summary.skipped, label_refs: 0 },
            files: { imported: 2, skipped: 0, bytes: 10, references_skipped: 1 },
          }}
          onDismiss={onDismiss}
        />,
      )
      act(() => { vi.advanceTimersByTime(60000) })
      expect(onDismiss).not.toHaveBeenCalled()
      expect(screen.getByTestId('import-notice')).toHaveTextContent('1 link was left out')
    } finally {
      vi.useRealTimers()
    }
  })

  it('an archive that kept every file raises nothing', () => {
    renderNotice(
      <ImportSkippedToast
        summary={{
          ...summary,
          skipped: { ...summary.skipped, label_refs: 0 },
          files: { imported: 4, skipped: 0, bytes: 100, references_skipped: 0 },
        }}
        onDismiss={vi.fn()}
      />,
    )
    expect(screen.queryByTestId('import-notice')).toBeNull()
  })

  it('raises nothing when nothing was skipped', () => {
    renderNotice(
      <ImportSkippedToast summary={{ ...summary, skipped: { ...summary.skipped, label_refs: 0 } }} onDismiss={vi.fn()} />,
    )
    expect(screen.queryByTestId('import-notice')).toBeNull()
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull()
  })
})

describe('CSV import warnings (#1526)', () => {
  const base: ImportSummary = {
    options_applied: { labels: true, cards: true, comments: true, checklist: true, history: true },
    skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0 },
  }
  const warned: ImportSummary = {
    ...base,
    warnings: ["Skipped column 'X': the field name is empty.", '\u2026and 3 more'],
  }

  it('importWarnings and hasImportSkips treat warnings as a reason to show the notice', () => {
    expect(importWarnings(undefined)).toEqual([])
    expect(importWarnings(base)).toEqual([])
    expect(importWarnings({ ...base, warnings: ['', '  '] })).toEqual([])
    expect(importWarnings(warned)).toHaveLength(2)
    expect(hasImportSkips(base)).toBe(false)
    expect(hasImportSkips({ ...base, warnings: [] })).toBe(false)
    expect(hasImportSkips(warned)).toBe(true)
  })

  it('shows the export-restriction reset notice, persists, and drops it for a sample (#2973)', () => {
    const notice = 'The export restriction was reset to the default (anyone with read access can export). Set it again under Board settings > Export.'
    const noticed: ImportSummary = { ...base, notices: [notice] }
    expect(importNotices(undefined)).toEqual([])
    expect(importNotices(base)).toEqual([])
    expect(hasImportSkips(noticed)).toBe(true)
    expect(hasImportSkips(forSampleImport(noticed))).toBe(false)
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(<ImportSkippedToast summary={noticed} onDismiss={onDismiss} />)
      act(() => { vi.advanceTimersByTime(0) })
      expect(screen.getByText('Board imported.')).toBeInTheDocument()
      expect(screen.getByLabelText('Import notes')).toBeInTheDocument()
      expect(screen.getByText(notice)).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(IMPORT_SKIPPED_TOAST_MS + 1000) })
      expect(onDismiss).not.toHaveBeenCalled()
    } finally {
      vi.useRealTimers()
    }
  })

  it('a notice-only toast persists, announces a count never the text, and keeps its own list (#2973)', () => {
    vi.useFakeTimers()
    try {
      const notice = 'The export restriction was reset to the default (anyone with read access can export). Set it again under Board settings > Export.'
      const onDismiss = vi.fn()
      renderNotice(<ImportSkippedToast summary={{ ...base, notices: [notice] }} onDismiss={onDismiss} />)
      const status = screen.getByRole('status')
      act(() => { vi.advanceTimersByTime(0) })
      expect(status).toHaveTextContent('Board imported. 1 import note.')
      expect(status).not.toHaveTextContent('export restriction')
      act(() => { vi.advanceTimersByTime(10 * 60 * 1000) })
      expect(onDismiss).not.toHaveBeenCalled()
      expect(screen.getByTestId('import-notice')).toBeInTheDocument()
    } finally {
      vi.useRealTimers()
    }
  })

  it('renders warnings and notices as two separately labeled lists (#2973)', () => {
    renderNotice(<ImportSkippedToast summary={{ ...warned, notices: ['A note.'] }} onDismiss={vi.fn()} />)
    return screen.findByLabelText('Import notes').then((notes) => {
      const warnings = screen.getByLabelText('Import warnings')
      expect(within(notes).getByText('A note.')).toBeInTheDocument()
      expect(within(warnings).queryByText('A note.')).toBeNull()
    })
  })

  it('lists the warnings in a focusable labelled list and persists until dismissed', () => {
    vi.useFakeTimers()
    try {
      const onDismiss = vi.fn()
      renderNotice(<ImportSkippedToast summary={warned} onDismiss={onDismiss} />)
      act(() => { vi.advanceTimersByTime(0) })
      expect(screen.getByText('Board imported, with import warnings:')).toBeInTheDocument()
      const list = screen.getByLabelText('Import warnings')
      expect(list).toHaveAttribute('tabindex', '0')
      expect(list.className).toContain('focus:ring-2')
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
      expect(screen.getByText("Skipped column 'X': the field name is empty.")).toBeInTheDocument()
      act(() => { vi.advanceTimersByTime(10 * 60 * 1000) })
      expect(onDismiss).not.toHaveBeenCalled()
      expect(screen.getByLabelText('Import warnings')).toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Dismiss notification' }))
      expect(onDismiss).toHaveBeenCalledTimes(1)
    } finally {
      vi.useRealTimers()
    }
  })

  // #2107: the toast's own controls are reachable from the keyboard, in visual order.
  it('reaches the warnings list and then the dismiss button by Tab, and Escape dismisses', async () => {
    const user = userEvent.setup()
    const onDismiss = vi.fn()
    renderNotice(<ImportSkippedToast summary={warned} onDismiss={onDismiss} />)
    await user.tab()
    expect(screen.getByLabelText('Import warnings')).toHaveFocus()
    await user.tab()
    expect(screen.getByRole('button', { name: 'Dismiss notification' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onDismiss).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('import-notice')).not.toBeInTheDocument()
  })

  it('announces the headline and a count, never the list', () => {
    vi.useFakeTimers()
    try {
      renderNotice(<ImportSkippedToast summary={warned} onDismiss={vi.fn()} />)
      const status = screen.getByRole('status')
      expect(status).toHaveTextContent('')
      act(() => { vi.advanceTimersByTime(0) })
      // 1 listed warning plus "...and 3 more" = 4 values.
      expect(status).toHaveTextContent('Board imported. 4 import warnings.')
      expect(status).not.toHaveTextContent('Skipped column')
      expect(status.className).toContain('sr-only')
    } finally {
      vi.useRealTimers()
    }
  })

  it('shows warnings under the skipped message when both are present', () => {
    renderNotice(
      <ImportSkippedToast
        summary={{ ...warned, skipped: { ...warned.skipped, label_refs: 1 } }}
        onDismiss={vi.fn()}
      />,
    )
    return screen.findAllByText('Board imported. Skipped: 1 card label.').then(() => {
      expect(screen.getAllByRole('listitem')).toHaveLength(2)
    })
  })

  it('looks unchanged when there are no warnings', () => {
    renderNotice(<ImportSkippedToast summary={{ ...base, skipped: { ...base.skipped, label_refs: 1 }, warnings: [] }} onDismiss={vi.fn()} />)
    return screen.findAllByText('Board imported. Skipped: 1 card label.').then(() => {
      expect(screen.queryByRole('list')).toBeNull()
    })
  })
})

describe('countImportWarnings (#1526)', () => {
  it('counts a single warning as 1 and announces it in the singular', () => {
    expect(countImportWarnings(['Skipped column: empty.'])).toBe(1)
    renderNotice(
      <ImportSkippedToast
        summary={{
          skipped: { cards: 0, comments: 0, checklist_items: 0, label_refs: 0, movements: 0, activities: 0 },
          warnings: ['Skipped column: empty.'],
        }}
        onDismiss={vi.fn()}
      />,
    )
    return screen.findByText('Board imported. 1 import warning.')
  })

  it('counts the capped shape (20 listed + "...and N more") as 20 + N', () => {
    const listed = Array.from({ length: 20 }, (_, i) => `Dropped value ${i}`)
    expect(countImportWarnings([...listed, '\u2026and 7 more'])).toBe(27)
  })

  it('does not mistake a lookalike for the cap entry', () => {
    expect(countImportWarnings(["Skipped column 'and 5 more'"])).toBe(1)
    expect(countImportWarnings(['\u2026and 5 more of these were dropped'])).toBe(1)
    expect(countImportWarnings(['and 5 more'])).toBe(1)
  })

  it('returns 0 for an empty list and ignores nothing it was handed', () => {
    expect(countImportWarnings([])).toBe(0)
    // importWarnings filters blanks before they reach the counter.
    expect(countImportWarnings(importWarnings({ warnings: ['', '  '] } as ImportSummary))).toBe(0)
  })
})
