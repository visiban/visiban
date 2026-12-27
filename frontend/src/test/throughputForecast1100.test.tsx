import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import ThroughputForecast from '../components/Board/flowMetrics/ThroughputForecast'
import { flowForecast, howManyForecast, thinForecast } from './flowMetricsStubs'

vi.mock('../api/flowMetrics', async () => (await import('./flowMetricsStubs')).flowMetricsStub())

import { getFlowForecast } from '../api/flowMetrics'

const ask = vi.mocked(getFlowForecast)
const props = {
  boardId: 9, filters: { days: 90, swimlaneId: null, labelId: null } as Parameters<typeof getFlowForecast>[1],
  swimlanes: [{ id: 1, name: 'Growth' }], labels: [{ id: 4, name: 'Urgent' }],
  timeZone: 'UTC', refreshToken: 0, paused: false, onParentRejected: vi.fn(),
}
const refusal = (status: number, data: object, headers = {}) => Object.assign(new Error('refused'), { response: { status, data, headers } })
const HEADLINE = 'In most runs, the next 10 cards to finish were done by Jan 18, 2027.'
const WORKING = 'Working out the forecast…'

const panel = () => screen.getByTestId('throughput-forecast')
const submitButton = (name: string | RegExp = 'Show dates') => within(panel()).getByRole('button', { name })
const status = () => within(panel()).getByRole('status')
const alerts = () => within(panel()).getAllByRole('alert').map((el) => el.textContent).filter(Boolean)
const signalOf = (call: number) => (ask.mock.calls[call][3] as { signal: AbortSignal }).signal
/** A request the test settles by hand. */
function pending() {
  let settle!: { resolve: (value: ReturnType<typeof flowForecast>) => void; reject: (error: unknown) => void }
  ask.mockImplementationOnce(() => new Promise((resolve, reject) => { settle = { resolve, reject } }))
  return () => settle
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-26T12:00:00Z') })
  ask.mockReset()
  ask.mockResolvedValue(flowForecast())
  props.onParentRejected.mockReset()
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

describe('the forecast asks only on submit (#1100)', () => {
  it('sends nothing on load, typing, switching the question or a filter change', async () => {
    const user = userEvent.setup()
    const view = render(<ThroughputForecast {...props} />)
    expect(within(panel()).getByRole('heading', { level: 2, name: 'Throughput forecast' })).toBeInTheDocument()
    expect(screen.queryByTestId('forecast-result')).toBeNull()
    await user.type(screen.getByLabelText('Number of cards'), '5')
    await user.click(screen.getByRole('radio', { name: 'How many by a date?' }))
    view.rerender(<ThroughputForecast {...props} filters={{ ...props.filters, swimlaneId: 1 }} refreshToken={1} />)
    expect(ask).not.toHaveBeenCalled()
    expect(screen.getByText(/^Uses cards finished in the last 90 days: the Growth swimlane\./)).toBeInTheDocument()
    // Nothing was cleared, so nothing says so.
    expect(status()).toBeEmptyDOMElement()
  })

  it('answers when: the headline, three rows, the basis and the spread', async () => {
    const user = userEvent.setup()
    render(<ThroughputForecast {...props} />)
    await user.type(screen.getByLabelText('Number of cards'), '{Enter}')
    expect(await screen.findByTestId('forecast-headline')).toHaveTextContent(HEADLINE)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(ask).toHaveBeenCalledWith(9, props.filters, { cards: 10 }, { signal: expect.any(AbortSignal) })
    expect(within(screen.getByRole('list', { name: 'Results by share of runs' })).getAllByRole('listitem')).toHaveLength(3)
    expect(screen.getByText(/^As of Dec 26, 2026\. Based on 41 cards/)).toBeInTheDocument()
    expect(status()).toHaveTextContent(HEADLINE)
    expect(screen.queryByText('Provisional')).toBeNull()
    const spread = screen.getByRole('region', { name: 'Spread of runs' })
    expect(spread.className).not.toContain('border')
    expect(within(spread).getAllByTestId('forecast-bar')).toHaveLength(5)
    for (const share of [50, 85, 95]) expect(within(spread).getByTestId(`forecast-line-${share}`)).toHaveTextContent(`${share}%`)
  })

  it('answers how many, keeps each question its own value, and keeps the table choice', async () => {
    const user = userEvent.setup()
    ask.mockResolvedValueOnce(howManyForecast({ history: 'limited', sample: { ...flowForecast().sample, finish_days: 8 } }))
    render(<ThroughputForecast {...props} />)
    await user.clear(screen.getByLabelText('Number of cards'))
    await user.type(screen.getByLabelText('Number of cards'), '7')
    await user.click(screen.getByRole('radio', { name: 'How many by a date?' }))
    const date = screen.getByLabelText('Finished by')
    expect(date).toHaveValue('2027-01-23')
    expect(date).toHaveAttribute('min', '2026-12-27')
    expect(date).toHaveAttribute('max', '2027-12-26')
    await user.click(submitButton('Show card counts'))
    expect(await screen.findByTestId('forecast-headline')).toHaveTextContent('In most runs, at least 9 cards were finished by Jan 23, 2027.')
    expect(ask).toHaveBeenCalledWith(9, props.filters, { byDate: '2027-01-23' }, expect.anything())
    expect(screen.getByText('Provisional')).toBeInTheDocument()
    expect(screen.getByText(/^Cards finished on only 8 days/)).toBeInTheDocument()
    expect(status()).toHaveTextContent('Provisional. In most runs, at least 9 cards')

    await user.click(screen.getByRole('button', { name: 'table' }))
    const table = within(screen.getByRole('region', { name: 'Runs per result' }))
    expect(table.getByRole('columnheader', { name: 'Cards finished' })).toBeInTheDocument()
    expect(table.getByRole('cell', { name: '9–11' })).toBeInTheDocument()

    await user.click(screen.getByRole('radio', { name: 'When will cards finish?' }))
    expect(screen.getByLabelText('Number of cards')).toHaveValue('7')
    await user.click(submitButton())
    expect(await screen.findByRole('columnheader', { name: 'Finished' })).toBeInTheDocument()
  })

  it('shows runs past a year: a note, a last table row, and no line for a missing percentile', async () => {
    const user = userEvent.setup()
    ask.mockResolvedValueOnce(flowForecast({
      finish_dates: { p50: '2027-10-01', p85: null, p95: null }, histogram: [{ start: 200, end: 300, runs: 3000 }, { start: 301, end: 401, runs: 0 }], runs_beyond_horizon: 2000,
    }))
    render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    expect(await screen.findByText('2,000 of 5,000 runs took more than 365 days and are not drawn.')).toBeInTheDocument()
    expect(screen.getByTestId('forecast-line-50')).toBeInTheDocument()
    expect(screen.queryByTestId('forecast-line-85')).toBeNull()
    expect(screen.getAllByTestId('forecast-bar')).toHaveLength(1)
    await user.click(screen.getByRole('button', { name: 'table' }))
    const rows = screen.getAllByRole('row')
    expect(rows[rows.length - 1]).toHaveTextContent('More than 365 days2,000')
    expect(rows[2]).toHaveTextContent('—')
  })

  it('draws no chart when every run passed a year', async () => {
    const user = userEvent.setup()
    ask.mockResolvedValueOnce(flowForecast({ finish_dates: { p50: null, p85: null, p95: null }, histogram: [], runs_beyond_horizon: 5000 }))
    render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    expect(await screen.findByText('No run finished 10 cards within 365 days, so there is no spread to draw.')).toBeInTheDocument()
    expect(screen.queryByTestId('forecast-spread')).toBeNull()
  })
})

describe('checking the input (#1100)', () => {
  it('explains a bad number on submit, keeps focus, and typing clears it', async () => {
    const user = userEvent.setup()
    render(<ThroughputForecast {...props} />)
    const input = screen.getByLabelText('Number of cards')
    await user.clear(input)
    await user.click(submitButton())
    expect(alerts()).toEqual(['Enter a number of cards.'])
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription(/Counts whichever cards finish next.*Enter a number of cards\./)
    await user.type(input, '0{Enter}')
    expect(alerts()).toEqual(['Enter a whole number from 1 to 10,000.'])
    expect(input).toHaveFocus()
    await user.type(input, '3')
    expect(alerts()).toEqual([])
    expect(input).not.toHaveAttribute('aria-invalid')
    expect(ask).not.toHaveBeenCalled()
  })

  it('says why a paste was refused, and typing clears it', async () => {
    const user = userEvent.setup()
    render(<ThroughputForecast {...props} />)
    const input = screen.getByLabelText('Number of cards')
    await user.click(input)
    await user.paste('1,5')
    expect(alerts()).toHaveLength(1)
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveValue('10')
    await user.type(input, '2')
    expect(alerts()).toEqual([])
  })

  it('explains a bad date', async () => {
    const user = userEvent.setup()
    render(<ThroughputForecast {...props} />)
    await user.click(screen.getByRole('radio', { name: 'How many by a date?' }))
    const input = screen.getByLabelText('Finished by')
    for (const [value, message] of [['', 'Enter a date.'], ['2026-12-26', 'Pick a date after today.'], ['2028-01-01', 'Pick a date no later than Dec 26, 2027.']]) {
      fireEvent.change(input, { target: { value } })
      await user.click(submitButton('Show card counts'))
      expect(alerts()).toEqual([message])
    }
    expect(ask).not.toHaveBeenCalled()
  })

  it('shows the field message when the server refuses the value', async () => {
    const user = userEvent.setup()
    const bad = refusal(400, { detail: 'by_date: Must be from tomorrow to 365 days from today.', code: 'invalid_query_param' })
    ask.mockRejectedValueOnce(bad).mockRejectedValueOnce(bad)
    render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    await waitFor(() => expect(alerts()).toEqual(['Enter a whole number from 1 to 10,000.']))
    await user.click(screen.getByRole('radio', { name: 'How many by a date?' }))
    expect(alerts()).toEqual([])
    await user.click(submitButton('Show card counts'))
    await waitFor(() => expect(alerts()).toEqual(['Pick a date after today.']))
  })
})

describe('waiting (#1100)', () => {
  it('holds a submit until the page\'s own requests settle, then sends it once', async () => {
    const user = userEvent.setup()
    const view = render(<ThroughputForecast {...props} paused />)
    await user.click(submitButton())
    expect(ask).not.toHaveBeenCalled()
    expect(within(screen.getByTestId('forecast-result')).getByText(WORKING)).toBeInTheDocument()
    view.rerender(<ThroughputForecast {...props} />)
    expect(await screen.findByTestId('forecast-headline')).toBeInTheDocument()
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('keeps focus on the button, ignores a second press, and a page load does not abort it', async () => {
    const user = userEvent.setup()
    const request = pending()
    const view = render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    const button = submitButton('Working…')
    expect(button).toHaveAttribute('aria-disabled', 'true')
    expect(button).toHaveFocus()
    expect(status()).toHaveTextContent('Working out the forecast')
    await user.click(button)
    view.rerender(<ThroughputForecast {...props} paused />)
    expect(ask).toHaveBeenCalledTimes(1)
    expect(signalOf(0).aborted).toBe(false)
    await act(async () => { request().resolve(flowForecast()) })
    expect(submitButton()).toHaveFocus()
    expect(screen.getByTestId('forecast-headline')).toBeInTheDocument()
  })

  it('says it is waiting for a busy server, then tries once more', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00Z') })
    const busy = refusal(503, { code: 'analytics_busy' }, { 'retry-after': '10' })
    ask.mockRejectedValueOnce(busy)
    render(<ThroughputForecast {...props} />)
    await act(async () => { fireEvent.click(submitButton()) })
    expect(within(screen.getByTestId('forecast-result')).getByText('Analytics is busy. Trying once more in a moment…')).toBeInTheDocument()
    expect(status()).toHaveTextContent('Analytics is busy. Trying once more in a moment…')
    ask.mockRejectedValueOnce(busy)
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })
    expect(ask).toHaveBeenCalledTimes(2)
    expect(alerts()).toEqual(['Analytics is busy right now. Try again in a moment.'])
    expect(screen.queryByTestId('forecast-result')).toBeNull()
  })

  it('a filter change during the busy wait cancels the second try', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-26T12:00:00Z') })
    ask.mockRejectedValueOnce(refusal(503, { code: 'analytics_busy' }, { 'retry-after': '10' }))
    const view = render(<ThroughputForecast {...props} />)
    await act(async () => { fireEvent.click(submitButton()) })
    view.rerender(<ThroughputForecast {...props} filters={{ ...props.filters, days: 30 }} />)
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000) })
    expect(ask).toHaveBeenCalledTimes(1)
    expect(within(screen.getByTestId('forecast-result')).getByText(/^The page's filters or numbers changed\./)).toBeInTheDocument()
  })

  it('gives long card ranges room on the axis', async () => {
    const user = userEvent.setup()
    const histogram = Array.from({ length: 20 }, (_, i) => ({ start: 1000 + 50 * i, end: 1049 + 50 * i, runs: 250 }))
    ask.mockResolvedValueOnce(howManyForecast({ histogram, card_counts: { p50: 1500, p85: 1150, p95: 1050 } }))
    render(<ThroughputForecast {...props} />)
    await user.click(screen.getByRole('radio', { name: 'How many by a date?' }))
    await user.click(submitButton('Show card counts'))
    const spread = await screen.findByTestId('forecast-spread')
    const at = Array.from(spread.querySelectorAll('text')).filter((el) => /^1,\d{3}–/.test(el.textContent ?? '')).map((el) => Number(el.getAttribute('x')))
    expect(at.length).toBeGreaterThan(1)
    // Eleven 12px characters are about 77px wide.
    for (let i = 1; i < at.length; i++) expect(at[i] - at[i - 1]).toBeGreaterThanOrEqual(77)
  })

  it('moves focus off the field on touch, so the keyboard closes', async () => {
    vi.stubGlobal('matchMedia', vi.fn((query: string) => ({ matches: query === '(pointer: coarse)', addEventListener: vi.fn(), removeEventListener: vi.fn() })))
    const user = userEvent.setup()
    render(<ThroughputForecast {...props} />)
    await user.type(screen.getByLabelText('Number of cards'), '{Enter}')
    await screen.findByTestId('forecast-headline')
    expect(submitButton()).toHaveFocus()
  })
})

describe('an answer never outlives its question (#1100)', () => {
  const answered = async () => {
    const user = userEvent.setup()
    const view = render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    await screen.findByTestId('forecast-headline')
    return { user, view }
  }
  const PAGE = "The page's filters or numbers changed. Select Show dates for a new forecast."

  it.each([
    ['the date range', { filters: { ...props.filters, days: 30 } }],
    ['a custom window', { filters: { ...props.filters, fromDate: '2026-09-28', toDate: '2026-12-26' } }],
    ['the swimlane', { filters: { ...props.filters, swimlaneId: 1 } }],
    ['the label', { filters: { ...props.filters, labelId: 4 } }],
    ['the parent', { filters: { ...props.filters, parentId: 7 } }],
    ['the zone', { timeZone: 'America/New_York' }],
    ['Refresh', { refreshToken: 1 }],
  ])('clears when %s changes', async (_, change) => {
    const { view } = await answered()
    view.rerender(<ThroughputForecast {...props} {...change} />)
    expect(screen.queryByTestId('forecast-headline')).toBeNull()
    expect(within(screen.getByTestId('forecast-result')).getByText(PAGE)).toBeInTheDocument()
    expect(status()).toHaveTextContent(PAGE)
    expect(ask).toHaveBeenCalledTimes(1)
  })

  it('does not clear for Exclude external blocks, which changes nothing here', async () => {
    const { view } = await answered()
    view.rerender(<ThroughputForecast {...props} filters={{ ...props.filters, excludeExternalBlocks: true }} />)
    expect(screen.getByTestId('forecast-headline')).toBeInTheDocument()
  })

  it('clears when the number or the question changes, naming the button of the question on screen', async () => {
    const { user } = await answered()
    await user.type(screen.getByLabelText('Number of cards'), '5')
    expect(within(screen.getByTestId('forecast-result')).getByText('The question changed. Select Show dates for a new forecast.')).toBeInTheDocument()
    await user.click(screen.getByRole('radio', { name: 'How many by a date?' }))
    expect(status()).toHaveTextContent('The question changed. Select Show card counts for a new forecast.')
  })

  it('aborts a running request, and its late answer is dropped', async () => {
    const user = userEvent.setup()
    const request = pending()
    const view = render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    view.rerender(<ThroughputForecast {...props} refreshToken={1} />)
    expect(signalOf(0).aborted).toBe(true)
    await act(async () => { request().resolve(flowForecast()) })
    expect(screen.queryByTestId('forecast-headline')).toBeNull()

    const second = pending()
    await user.click(submitButton())
    await user.type(screen.getByLabelText('Number of cards'), '1')
    expect(signalOf(1).aborted).toBe(true)
    await act(async () => { second().reject(new Error('late')) })
    expect(alerts()).toEqual([])
  })

  it('aborts when the page is left', async () => {
    const user = userEvent.setup()
    pending()
    const view = render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    view.unmount()
    expect(signalOf(0).aborted).toBe(true)
  })
})

describe('refusals and thin history (#1100)', () => {
  it.each([
    ['a timeout', refusal(503, { code: 'analytics_timeout' }), 'This took longer than the server allows. Try a shorter period, or ask your administrator.'],
    ['too much history', refusal(422, { code: 'analytics_too_large' }), 'This board has more history than this server is set up to analyze. Try a shorter period, or ask your administrator.'],
    ['anything else', new Error('network'), 'Could not work out a forecast. Try again.'],
  ])('says so for %s, with no result and no Retry button', async (_, error, message) => {
    const user = userEvent.setup()
    ask.mockRejectedValueOnce(error)
    const view = render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    await waitFor(() => expect(alerts()).toEqual([message]))
    expect(screen.queryByTestId('forecast-result')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    // The failure belonged to the old filters.
    view.rerender(<ThroughputForecast {...props} refreshToken={1} />)
    expect(alerts()).toEqual([])
    expect(status()).toBeEmptyDOMElement()
  })

  it('hands a refused parent to the page', async () => {
    const user = userEvent.setup()
    ask.mockRejectedValueOnce(refusal(400, { detail: 'parent_id: Not a parent on this board.', code: 'invalid_query_param' }))
    render(<ThroughputForecast {...props} filters={{ ...props.filters, parentId: 7 }} parentTitle="Launch" />)
    expect(screen.getByText(/cards under Launch, on this board only/)).toBeInTheDocument()
    await user.click(submitButton())
    await waitFor(() => expect(props.onParentRejected).toHaveBeenCalledWith(7))
    expect(alerts()).toEqual([])
  })

  it('shows what is missing and no numbers', async () => {
    const user = userEvent.setup()
    ask.mockResolvedValueOnce(thinForecast())
    render(<ThroughputForecast {...props} />)
    await user.click(submitButton())
    const result = within(await screen.findByTestId('forecast-result'))
    expect(await result.findByText('Not enough history to forecast yet')).toBeInTheDocument()
    expect(result.getByText(/This view has 8 days, with cards finished on 3\. Try again after more cards have finished\.$/)).toBeInTheDocument()
    expect(result.getByText('As of Dec 26, 2026: the whole board.')).toBeInTheDocument()
    expect(result.queryByRole('list')).toBeNull()
    expect(screen.queryByTestId('forecast-spread')).toBeNull()
    expect(status()).toHaveTextContent('Not enough history to forecast yet')
  })
})
