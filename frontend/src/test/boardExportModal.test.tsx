import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, act, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import BoardExportModal from '../components/Board/BoardExportModal'
import { EXPORT_FORMAT_HELP } from '../components/Board/exportFormatHelp'

vi.mock('../api/boards', () => ({
  exportBoardJson: vi.fn(),
  exportBoardCsv: vi.fn(),
  exportBoardZip: vi.fn(),
  getBoardExportFilesEstimate: vi.fn(),
}))

import { exportBoardJson, exportBoardCsv, exportBoardZip, getBoardExportFilesEstimate } from '../api/boards'

const mockExportBoardJson = exportBoardJson as ReturnType<typeof vi.fn>
const mockExportBoardCsv = exportBoardCsv as ReturnType<typeof vi.fn>

describe('BoardExportModal', () => {
  const defaultProps = { boardId: 42, onClose: vi.fn() }

  beforeEach(() => {
    vi.clearAllMocks()
    // Default: export functions succeed silently (they call window.open, return void)
    mockExportBoardJson.mockImplementation(() => undefined)
    mockExportBoardCsv.mockImplementation(() => undefined)
    // #2897: no files on the board by default, so the files option stays hidden.
    ;(getBoardExportFilesEstimate as ReturnType<typeof vi.fn>).mockResolvedValue({
      file_count: 0, file_bytes: 0, max_bytes: 268435456, links_left_out: 0, can_export_group: null,
    })
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  // --- Rendering ---

  it('renders with the "Export Board" title', () => {
    render(<BoardExportModal {...defaultProps} />)
    expect(screen.getByText('Export Board')).toBeInTheDocument()
  })

  it('renders JSON and CSV radio options', () => {
    render(<BoardExportModal {...defaultProps} />)
    expect(screen.getByRole('radio', { name: /^json/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /csv/i })).toBeInTheDocument()
  })

  it('CSV option says it carries per-card movement history but no deleted-card history (#2414)', () => {
    render(<BoardExportModal {...defaultProps} />)
    expect(
      screen.getByText(EXPORT_FORMAT_HELP.csv),
    ).toBeInTheDocument()
    expect(screen.getByText(EXPORT_FORMAT_HELP.json)).toHaveClass('text-fg-tertiary') // #3586
    expect(screen.queryByText('Card data only, no history')).not.toBeInTheDocument()
    // Literal, so dropping the notice from the shared constant fails here (#3670).
    expect(screen.getByText(/does not restore/)).toHaveTextContent(
      /the done column, limits, sub-columns, blocked status or column order\. Use JSON/,
    )
  })

  it('JSON radio is selected by default', () => {
    render(<BoardExportModal {...defaultProps} />)
    expect(screen.getByRole('radio', { name: /^json/i })).toBeChecked()
    expect(screen.getByRole('radio', { name: /csv/i })).not.toBeChecked()
  })

  it('export button label reads "Export JSON" when JSON is selected by default', () => {
    render(<BoardExportModal {...defaultProps} />)
    expect(screen.getByRole('button', { name: 'Export JSON' })).toBeInTheDocument()
  })

  it('always renders the status line container (prevents layout shift)', () => {
    render(<BoardExportModal {...defaultProps} />)
    // The <p className="text-xs h-4"> is always present — text is empty when idle
    const statusContainer = document.querySelector('p.text-xs.h-4')
    expect(statusContainer).toBeInTheDocument()
    expect(statusContainer?.textContent).toBe('')
  })

  // --- Format selection ---

  it('selecting CSV changes the button label to "Export CSV"', async () => {
    const user = userEvent.setup()
    render(<BoardExportModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /csv/i }))

    expect(screen.getByRole('button', { name: 'Export CSV' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Export JSON' })).not.toBeInTheDocument()
  })

  it('selecting CSV checks the CSV radio and unchecks JSON', async () => {
    const user = userEvent.setup()
    render(<BoardExportModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /csv/i }))

    expect(screen.getByRole('radio', { name: /csv/i })).toBeChecked()
    expect(screen.getByRole('radio', { name: /^json/i })).not.toBeChecked()
  })

  // --- Export actions ---

  it('clicking export with JSON selected calls exportBoardJson with the correct boardId', async () => {
    const user = userEvent.setup()
    render(<BoardExportModal {...defaultProps} />)

    await user.click(screen.getByRole('button', { name: 'Export JSON' }))

    expect(mockExportBoardJson).toHaveBeenCalledOnce()
    expect(mockExportBoardJson).toHaveBeenCalledWith(42)
    expect(mockExportBoardCsv).not.toHaveBeenCalled()
  })

  it('clicking export with CSV selected calls exportBoardCsv with the correct boardId', async () => {
    const user = userEvent.setup()
    render(<BoardExportModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /csv/i }))
    await user.click(screen.getByRole('button', { name: 'Export CSV' }))

    expect(mockExportBoardCsv).toHaveBeenCalledOnce()
    expect(mockExportBoardCsv).toHaveBeenCalledWith(42)
    expect(mockExportBoardJson).not.toHaveBeenCalled()
  })

  // --- Success state ---
  // handleExport is synchronous (window.open + setState), so we use fireEvent + act
  // per the project convention for fake-timer tests (see boardView.test.tsx line 505,
  // settingsPage.test.tsx line 182): await act(async () => { vi.advanceTimersByTime(n) })
  // flushes React state updates triggered by the timer, then assert synchronously.

  it('"Download started" appears in green after a successful export', () => {
    vi.useFakeTimers()
    render(<BoardExportModal {...defaultProps} />)

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }))
    })

    const span = screen.getByText('Download started')
    expect(span).toBeInTheDocument()
    expect(span.className).toContain('text-success')
  })

  it('"Download started" disappears after 3 seconds', async () => {
    vi.useFakeTimers()
    render(<BoardExportModal {...defaultProps} />)

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }))
    })

    expect(screen.getByText('Download started')).toBeInTheDocument()

    await act(async () => { vi.advanceTimersByTime(3000) })

    expect(screen.queryByText('Download started')).not.toBeInTheDocument()
  })

  it('status line is empty again after the 3-second timer clears', async () => {
    vi.useFakeTimers()
    render(<BoardExportModal {...defaultProps} />)

    act(() => {
      fireEvent.click(screen.getByRole('button', { name: 'Export JSON' }))
    })

    await act(async () => { vi.advanceTimersByTime(3000) })

    const statusContainer = document.querySelector('p.text-xs.h-4')
    expect(statusContainer?.textContent).toBe('')
  })

  // --- Error state ---

  it('error message appears in red when exportBoardJson throws', async () => {
    mockExportBoardJson.mockImplementation(() => { throw new Error('network error') })
    const user = userEvent.setup()
    render(<BoardExportModal {...defaultProps} />)

    await user.click(screen.getByRole('button', { name: 'Export JSON' }))

    const errorSpan = screen.getByText('Export failed — please try again')
    expect(errorSpan).toBeInTheDocument()
    expect(errorSpan.className).toContain('text-danger')
  })

  it('error message appears when exportBoardCsv throws', async () => {
    mockExportBoardCsv.mockImplementation(() => { throw new Error('network error') })
    const user = userEvent.setup()
    render(<BoardExportModal {...defaultProps} />)

    await user.click(screen.getByRole('radio', { name: /csv/i }))
    await user.click(screen.getByRole('button', { name: 'Export CSV' }))

    expect(screen.getByText('Export failed — please try again')).toBeInTheDocument()
  })

  // --- onClose behaviour ---

  it('onClose is NOT called automatically after a successful export', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<BoardExportModal boardId={42} onClose={onClose} />)

    await user.click(screen.getByRole('button', { name: 'Export JSON' }))

    expect(onClose).not.toHaveBeenCalled()
  })

  it('onClose is called when the close button (aria-label="Close") is clicked', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<BoardExportModal boardId={42} onClose={onClose} />)

    await user.click(screen.getByRole('button', { name: 'Close' }))

    expect(onClose).toHaveBeenCalledOnce()
  })

  // --- Accessibility ---

  it('export format options are grouped in a fieldset', () => {
    render(<BoardExportModal {...defaultProps} />)
    expect(document.querySelector('fieldset')).toBeInTheDocument()
  })

  it('radio inputs are keyboard-reachable by role', () => {
    render(<BoardExportModal {...defaultProps} />)
    // Both radios must be findable via accessible role — sr-only inputs are still in the
    // accessibility tree and reachable by arrow keys
    expect(screen.getByRole('radio', { name: /^json/i })).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /csv/i })).toBeInTheDocument()
  })

  describe('Include files (zip), #2897', () => {
    const estimate = getBoardExportFilesEstimate as ReturnType<typeof vi.fn>

    it('shows the option with the size estimate and downloads a zip when checked', async () => {
      estimate.mockResolvedValue({ file_count: 3, file_bytes: 2 * 1024 * 1024, max_bytes: 268435456, links_left_out: 0, can_export_group: null })
      render(<BoardExportModal {...defaultProps} />)
      const box = await screen.findByRole('checkbox', { name: 'Include files (zip)' })
      expect(screen.getByText('About 2.0 MB for 3 files')).toBeInTheDocument()
      await userEvent.click(box)
      await userEvent.click(screen.getByRole('button', { name: 'Export ZIP' }))
      expect(exportBoardZip).toHaveBeenCalledWith(42)
      expect(mockExportBoardJson).not.toHaveBeenCalled()
    })

    it('disables the option when the files are over the cap', async () => {
      estimate.mockResolvedValue({ file_count: 1, file_bytes: 300, max_bytes: 200, links_left_out: 0, can_export_group: null })
      render(<BoardExportModal {...defaultProps} />)
      const box = await screen.findByRole('checkbox', { name: 'Include files (zip)' })
      expect(box).toBeDisabled()
      expect(screen.getByText(/over the 200 B an export with files may hold/)).toBeInTheDocument()
      await userEvent.click(screen.getByRole('button', { name: 'Export JSON' }))
      expect(mockExportBoardJson).toHaveBeenCalledWith(42)
    })

    it('hides the option when the estimate fails or the board has no files', async () => {
      estimate.mockRejectedValue(new Error('403'))
      render(<BoardExportModal {...defaultProps} />)
      await act(async () => {})
      expect(screen.queryByRole('checkbox', { name: 'Include files (zip)' })).not.toBeInTheDocument()
    })

    it('hides the option for CSV', async () => {
      estimate.mockResolvedValue({ file_count: 2, file_bytes: 10, max_bytes: 200, links_left_out: 0, can_export_group: null })
      render(<BoardExportModal {...defaultProps} />)
      await screen.findByRole('checkbox', { name: 'Include files (zip)' })
      await userEvent.click(screen.getByText('CSV'))
      expect(screen.queryByRole('checkbox', { name: 'Include files (zip)' })).not.toBeInTheDocument()
    })
  })

  describe('Links left out, #3512', () => {
    const estimate = getBoardExportFilesEstimate as ReturnType<typeof vi.fn>
    const files = { file_count: 0, file_bytes: 0, max_bytes: 200 }

    it.each([
      [true, "This board has parent/child links to cards on other boards. They won't be in the file. To keep them, use Export group on the group's page. It keeps a link only when both boards are directly in that group."],
      [null, "This board has parent/child links to cards on other boards. They won't be in the file. To keep them, both boards need to be directly in the same group first. Then use Export group on the group's page."],
      [false, "This board has parent/child links to cards on other boards. They won't be in the file."],
    ])('says so for every format when can_export_group is %s', async (can_export_group, text) => {
      estimate.mockResolvedValue({ ...files, links_left_out: 3, can_export_group })
      render(<BoardExportModal {...defaultProps} />)
      // Mounted before its text, so the text is announced.
      const region = screen.getByRole('status')
      expect(region).toBeEmptyDOMElement()
      await screen.findByText(text)
      expect(region).toHaveTextContent(text)
      await userEvent.click(screen.getByText('CSV'))
      expect(region).toHaveTextContent(text)
      await userEvent.click(screen.getByRole('button', { name: 'Export CSV' }))
      expect(mockExportBoardCsv).toHaveBeenCalledWith(42)
    })

    it('says nothing for a board that loses no link', async () => {
      estimate.mockResolvedValue({ ...files, links_left_out: 0, can_export_group: true })
      render(<BoardExportModal {...defaultProps} />)
      await act(async () => {})
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
    })

    it('says nothing and still exports when the estimate fails', async () => {
      estimate.mockRejectedValue(new Error('403'))
      render(<BoardExportModal {...defaultProps} />)
      await act(async () => {})
      expect(screen.getByRole('status')).toBeEmptyDOMElement()
      await userEvent.click(screen.getByRole('button', { name: 'Export JSON' }))
      expect(mockExportBoardJson).toHaveBeenCalledWith(42)
    })
  })
})
