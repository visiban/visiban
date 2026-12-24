import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { render, screen, waitFor, within, act } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import MyChecksSection, { MY_CHECKS_EMPTY_COPY, MY_CHECKS_ERROR_COPY } from '../components/Dashboard/MyChecksSection'
import { setInstanceTimezone } from '../utils/instanceTimezone'
import type { MyCheckRow, MyChecksPage } from '../types'

vi.mock('../api/cards', () => ({ listMyChecks: vi.fn() }))
import { listMyChecks } from '../api/cards'

function row(over: Partial<MyCheckRow> = {}): MyCheckRow {
  return {
    field: { id: 3, name: 'Security' }, value: 'In review', next_action: 'Chase legal', target_date: '2099-03-04',
    card: { id: 11, uid: 'c11', title: 'Ship the importer' },
    board: { id: 4, uid: 'b4', name: 'Design System' }, column: { id: 9, name: 'Doing' },
    ...over,
  }
}

const many = (n: number) => Array.from({ length: n }, (_, i) => row({ card: { id: i + 1, uid: `c${i}`, title: `Card ${i + 1}` } }))
const page = (results: MyCheckRow[], count = results.length): MyChecksPage => ({ count, results })

function renderSection(cap = 5, dateFormat = 'MM/DD/YYYY') {
  return render(<MemoryRouter><MyChecksSection dateFormat={dateFormat} cap={cap} /></MemoryRouter>)
}

/** Nothing on screen: the section keeps only its empty alert, mounted so a later failure is announced. */
function expectHidden() {
  const section = screen.getByTestId('home-mychecks')
  expect(section).toHaveClass('sr-only')
  expect(section).not.toHaveAttribute('aria-labelledby')
  expect(section).toHaveTextContent(/^$/)
  expect(within(section).getByRole('alert')).toBeInTheDocument()
  expect(screen.queryByRole('region', { name: 'My checks' })).not.toBeInTheDocument()
}

describe('MyChecksSection (#3497)', () => {
  // Braces: a returned mock would be run as a cleanup, and one that never settles would hang it.
  beforeEach(() => { vi.mocked(listMyChecks).mockReset() })
  afterEach(() => {
    vi.useRealTimers()
    setInstanceTimezone('UTC')
  })

  it('shows nothing while loading, then the section', async () => {
    let resolve: (p: MyChecksPage) => void = () => {}
    vi.mocked(listMyChecks).mockImplementation(() => new Promise((r) => { resolve = r }))
    renderSection()
    expectHidden()
    await act(async () => resolve(page([row()])))
    const section = screen.getByRole('region', { name: 'My checks' })
    expect(section).not.toHaveClass('sr-only')
    expect(within(section).getByText('1 open')).toBeInTheDocument()
    expect(within(section).getByText('Open checks you own on any card, soonest target date first')).toBeInTheDocument()
  })

  it('stays hidden when you own no open checks', async () => {
    vi.mocked(listMyChecks).mockResolvedValue(page([]))
    renderSection()
    await act(async () => {})
    expect(listMyChecks).toHaveBeenCalledTimes(1)
    expectHidden()
    expect(screen.queryByTestId('mychecks-empty')).not.toBeInTheDocument()
  })

  it('leads with the check, says where it is, and opens the card on its board', async () => {
    vi.mocked(listMyChecks).mockResolvedValue(page([row()]))
    renderSection()
    const link = await screen.findByRole('link')
    expect(link).toHaveAttribute('href', '/boards/4?card=11')
    // Every part is separated by a comma for a screen reader, not by the decorative dots.
    expect(link).toHaveAccessibleName(
      /^Security\s*:\s*In review\s*,\s*Target 03\/04\/2099\s*,\s*Chase legal\s*,\s*Ship the importer\s*,\s*Design System\s*,\s*Doing$/,
    )
    expect(within(link).getByText(/Ship the importer/)).toHaveTextContent('Ship the importer · , Design System · , Doing')
  })

  it('says Not set and No next action, and leaves out a missing date', async () => {
    vi.mocked(listMyChecks).mockResolvedValue(page([row({ value: null, next_action: '', target_date: null })]))
    renderSection()
    const link = await screen.findByRole('link')
    expect(within(link).getByText('Not set')).toHaveClass('text-fg-secondary')
    expect(within(link).getByText('No next action')).toBeInTheDocument()
    expect(link).not.toHaveTextContent('Target')
  })

  it('marks a target date as passed by the instance day, not the browser or UTC day', async () => {
    // 03:00 UTC on Mar 5 is still Mar 4 in New York, so a Mar 4 target has not passed there.
    vi.useFakeTimers({ now: new Date('2027-03-05T03:00:00Z'), toFake: ['Date'] })
    setInstanceTimezone('America/New_York')
    vi.mocked(listMyChecks).mockResolvedValue(page([
      row({ target_date: '2027-03-03', card: { id: 1, uid: 'a', title: 'Yesterday' } }),
      row({ target_date: '2027-03-04', card: { id: 2, uid: 'b', title: 'Today' } }),
    ]))
    renderSection(5, 'YYYY-MM-DD')
    const passed = await screen.findByRole('link', { name: /Yesterday/ })
    expect(within(passed).getByText('Target passed')).toHaveClass('text-danger')
    expect(passed.querySelector('[data-testid="urgency-glyph-overdue"]')).not.toBeNull()
    expect(within(passed).getByText('Target 2027-03-03')).toHaveClass('text-danger')
    // Plain danger is under 4.5:1 on the row's hover fill (#2311).
    expect(passed).toHaveClass('group')
    expect(within(passed).getByText('Target passed')).toHaveClass('group-hover:text-danger-on-tint')
    expect(within(passed).getByText('Target 2027-03-03')).toHaveClass('group-hover:text-danger-on-tint')
    const today = screen.getByRole('link', { name: /Today/ })
    expect(within(today).queryByText('Target passed')).not.toBeInTheDocument()
    expect(within(today).getByText('Target 2027-03-04')).not.toHaveClass('text-danger')
  })

  it('lists two checks on one card as two rows', async () => {
    vi.mocked(listMyChecks).mockResolvedValue(page([row(), row({ field: { id: 4, name: 'Legal' } })]))
    renderSection()
    expect(await screen.findByRole('link', { name: /^Security/ })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: /^Legal/ })).toBeInTheDocument()
  })

  it.each([5, 3])('caps the list at %i and expands it in place', async (cap) => {
    vi.mocked(listMyChecks).mockResolvedValue(page(many(7)))
    renderSection(cap)
    expect(await screen.findAllByTestId('mychecks-row')).toHaveLength(cap)
    await userEvent.click(screen.getByRole('button', { name: 'Show all 7' }))
    expect(screen.getAllByTestId('mychecks-row')).toHaveLength(7)
    expect(screen.queryByTestId('mychecks-truncated')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(screen.getAllByTestId('mychecks-row')).toHaveLength(cap)
  })

  it('has no Show all when the list fits', async () => {
    vi.mocked(listMyChecks).mockResolvedValue(page([row()]))
    renderSection()
    await screen.findByRole('link')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('says when more checks exist than the list holds, expanded or not', async () => {
    vi.mocked(listMyChecks).mockResolvedValue(page(many(50), 62))
    renderSection()
    expect(await screen.findByText('62 open')).toBeInTheDocument()
    expect(screen.getByTestId('mychecks-truncated')).toHaveTextContent('Showing 50 of 62, soonest target date first.')
    await userEvent.click(screen.getByRole('button', { name: 'Show all 50' }))
    expect(screen.getByTestId('mychecks-truncated')).toHaveTextContent('Showing 50 of 62, soonest target date first.')
  })

  it('reports a failed load, and announces a repeat failure again', async () => {
    let rejectRetry: (e: Error) => void = () => {}
    vi.mocked(listMyChecks)
      .mockRejectedValueOnce(new Error('boom'))
      .mockImplementationOnce(() => new Promise((_, reject) => { rejectRetry = reject }))
    renderSection()
    expect(await screen.findByText(MY_CHECKS_ERROR_COPY)).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('region', { name: 'My checks' })).toBeInTheDocument()
    const retry = screen.getByRole('button', { name: 'Retry' })
    await userEvent.click(retry)
    expect(retry).toHaveTextContent('Retrying…')
    expect(retry).toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('alert')).toHaveTextContent('')
    // A second click while retrying does not send another request.
    await userEvent.click(retry)
    expect(listMyChecks).toHaveBeenCalledTimes(2)
    await act(async () => rejectRetry(new Error('again')))
    expect(screen.getByRole('alert')).toHaveTextContent(MY_CHECKS_ERROR_COPY)
    expect(retry).toHaveFocus()
    expect(retry).toHaveTextContent('Retry')
  })

  it.each([
    ['rows', [row()]],
    ['no rows', []],
  ])('moves focus from Retry to the section when it comes back with %s', async (_, results) => {
    vi.mocked(listMyChecks).mockRejectedValueOnce(new Error('boom')).mockResolvedValueOnce(page(results))
    renderSection()
    await userEvent.click(await screen.findByRole('button', { name: 'Retry' }))
    const section = screen.getByRole('region', { name: 'My checks' })
    await waitFor(() => expect(section).toHaveFocus())
    expect(screen.queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument()
    if (results.length === 0) {
      // Still visible, so the focus it just took is not on something hidden.
      expect(screen.getByTestId('mychecks-empty')).toHaveTextContent(MY_CHECKS_EMPTY_COPY)
      expect(screen.queryByText(/\d open/)).not.toBeInTheDocument()
    } else {
      expect(screen.queryByTestId('mychecks-empty')).not.toBeInTheDocument()
    }
  })

  it('leaves focus alone when Retry no longer has it', async () => {
    let resolveRetry: (p: MyChecksPage) => void = () => {}
    vi.mocked(listMyChecks)
      .mockRejectedValueOnce(new Error('boom'))
      .mockImplementationOnce(() => new Promise((r) => { resolveRetry = r }))
    renderSection()
    const retry = await screen.findByRole('button', { name: 'Retry' })
    // Activated without taking focus, as Safari does with a mouse click.
    act(() => retry.click())
    await act(async () => resolveRetry(page([row()])))
    expect(screen.getByRole('link')).toBeInTheDocument()
    expect(document.body).toHaveFocus()
  })
})
