import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, screen } from '@testing-library/react'
import MaintenanceNotice from '../components/Common/MaintenanceNotice'
import MaintenanceSchedule from '../components/Admin/MaintenanceSchedule'
import type { MaintenanceWindow } from '../types'
import { endText, fromInputParts, momentText, toInputParts, viewerTimezone } from '../utils/maintenanceWindow'

const HOUR = 3_600_000
const START = '2031-11-03T19:00:00Z' // 2:00 PM in New York
const END = '2031-11-03T21:00:00Z'
const user = { is_site_admin: false, timezone: 'America/New_York', date_format: 'MM/DD/YYYY', time_format: '12h' }
const startMs = Date.parse(START)

describe('maintenance window dates (#1128)', () => {
  it('words a moment in the viewer zone and time format', () => {
    expect(momentText(START, user)).toBe('Nov 3, 2:00 PM')
    expect(momentText(START, { ...user, time_format: '24h' })).toBe('Nov 3, 14:00')
    expect(momentText(START, { ...user, timezone: 'Asia/Tokyo' })).toBe('Nov 4, 4:00 AM')
  })

  it('adds the date to an end on another day of that zone', () => {
    expect(endText(END, START, user)).toBe('4:00 PM')
    expect(endText('2031-11-04T06:00:00Z', START, user)).toBe('Nov 4, 1:00 AM')
  })

  it('falls back to the browser zone when the preference is missing or unknown', () => {
    const browser = Intl.DateTimeFormat().resolvedOptions().timeZone
    expect(viewerTimezone(null)).toBe(browser)
    expect(viewerTimezone({ timezone: 'Not/AZone' })).toBe(browser)
  })

  it('converts input values to UTC and back, across a clock change', () => {
    expect(fromInputParts('2031-11-03', '14:00', 'America/New_York')).toBe('2031-11-03T19:00:00.000Z')
    // US clocks go back on 2 Nov 2031: 6 hours before the change, and just after it.
    expect(fromInputParts('2031-11-01', '20:00', 'America/New_York')).toBe('2031-11-02T00:00:00.000Z')
    expect(fromInputParts('2031-11-02', '03:00', 'America/New_York')).toBe('2031-11-02T08:00:00.000Z')
    expect(fromInputParts('2031-11-03', '09:15', 'Asia/Kolkata')).toBe('2031-11-03T03:45:00.000Z')
    expect(toInputParts(START, 'America/New_York')).toEqual({ date: '2031-11-03', time: '14:00' })
    expect(toInputParts('2031-11-03T05:00:00Z', 'America/New_York').time).toBe('00:00')
    expect(fromInputParts('2031-11-03', '', 'UTC')).toBeNull()
  })
})

describe('MaintenanceNotice (#1128)', () => {
  const flags = (window: MaintenanceWindow | null, mode = false) => ({
    maintenance_mode: mode, maintenance_message: mode ? 'Upgrading.' : '', maintenance_window: window,
  })
  const planned: MaintenanceWindow = { starts_at: START, expected_end_at: END }
  const banner = () => screen.queryByTestId('maintenance-scheduled-banner')
  const show = (f: ReturnType<typeof flags>) => {
    const onDismissed = vi.fn()
    const view = render(<MaintenanceNotice flags={f} user={user} onDismissed={onDismissed} />)
    return { onDismissed, ...view }
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(startMs - 48 * HOUR)
    localStorage.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
    localStorage.clear()
  })

  it('renders nothing without a window', () => {
    expect(show(flags(null)).container).toBeEmptyDOMElement()
  })

  it('announces the start and the estimate politely', () => {
    show(flags(planned))
    expect(banner()).toHaveTextContent('Maintenance starts Nov 3, 2:00 PM (your time). Changes will be paused until about 4:00 PM.')
    expect(screen.getByRole('status')).toHaveAttribute('aria-live', 'polite')
    expect(screen.getByRole('status')).toHaveAttribute('aria-atomic', 'true')
  })

  it('says an admin ends it when there is no estimate', () => {
    show(flags({ ...planned, expected_end_at: null }))
    expect(banner()).toHaveTextContent('Changes will be paused until an admin ends maintenance.')
  })

  it('dismisses per window and hands focus on', () => {
    const { onDismissed, unmount, rerender } = show(flags(planned))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss maintenance notice' }))
    expect(banner()).not.toBeInTheDocument()
    expect(onDismissed).toHaveBeenCalledTimes(1)
    expect(localStorage.getItem(`visiban.maintenance.dismissed.${START}`)).not.toBeNull()
    // A rescheduled window is a new announcement.
    rerender(<MaintenanceNotice flags={flags({ ...planned, starts_at: '2031-11-03T20:00:00Z' })} user={user} onDismissed={onDismissed} />)
    expect(banner()).toBeInTheDocument()
    unmount()
    show(flags(planned))
    expect(banner()).not.toBeInTheDocument()
  })

  it('dismisses even when storage is blocked', () => {
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked') })
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked') })
    show(flags(planned))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss maintenance notice' }))
    expect(banner()).not.toBeInTheDocument()
  })

  it('returns for the final hour with no way to dismiss it, without a fetch', () => {
    show(flags(planned))
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss maintenance notice' }))
    act(() => { vi.advanceTimersByTime(47 * HOUR - 1000) })
    expect(banner()).not.toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(1000) })
    expect(banner()).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('shows the estimate on the active notice until it passes', () => {
    vi.setSystemTime(startMs + 60_000)
    show(flags(planned, true))
    expect(screen.getByText('Maintenance mode is active.')).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Upgrading. Expected back about 4:00 PM.')
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
    act(() => { vi.advanceTimersByTime(2 * HOUR) })
    expect(screen.getByRole('status')).toHaveTextContent('Upgrading.')
    expect(screen.queryByText(/Expected back/)).not.toBeInTheDocument()
  })

  it('does not lend a later window its estimate when maintenance was turned on by hand', () => {
    show(flags(planned, true))
    expect(screen.queryByText(/Expected back/)).not.toBeInTheDocument()
  })
})

describe('MaintenanceSchedule (#1128)', () => {
  const setup = (over: Partial<Parameters<typeof MaintenanceSchedule>[0]> = {}) => {
    const onSave = vi.fn(() => Promise.resolve(true))
    const onCancelSchedule = vi.fn(() => Promise.resolve(true))
    const props = { startAt: null, endAt: null, user, busy: false, onSave, onCancelSchedule, ...over }
    const view = render(<MaintenanceSchedule {...props} />)
    return { onSave, onCancelSchedule, props, ...view }
  }
  const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } })
  const submit = () => fireEvent.click(screen.getByRole('button', { name: /^(Update )?[Ss]chedule$/ }))

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(startMs - 48 * HOUR)
  })
  afterEach(() => { vi.useRealTimers() })

  it('names the zone and saves the typed times as UTC', () => {
    const { onSave } = setup()
    expect(screen.getByText(/Times are in America\/New_York\. The time fields use your browser's clock format/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Cancel schedule' })).not.toBeInTheDocument()
    fill('Start date', '2031-11-03'); fill('Start time', '14:00')
    fill('Expected end date', '2031-11-03'); fill('Expected end time', '16:00')
    submit()
    expect(onSave).toHaveBeenCalledWith({
      maintenance_scheduled_start_at: '2031-11-03T19:00:00.000Z', maintenance_expected_end_at: '2031-11-03T21:00:00.000Z',
    })
  })

  it.each([
    ['nothing typed', {}, 'Enter a start date and time.', 'Start date'],
    ['no time', { 'Start date': '2031-11-03' }, 'Enter a start date and time.', 'Start time'],
    ['a past start', { 'Start date': '2031-10-01', 'Start time': '14:00' }, 'Start must be in the future.', 'Start date'],
    ['a start over 366 days out', { 'Start date': '2033-01-01', 'Start time': '14:00' }, 'Pick a date within 366 days from now.', 'Start date'],
    ['an end over 366 days out', { 'Start date': '2031-11-03', 'Start time': '14:00', 'Expected end date': '2033-01-01', 'Expected end time': '14:00' }, 'Pick a date within 366 days from now.', 'Expected end date'],
    ['half an end', { 'Start date': '2031-11-03', 'Start time': '14:00', 'Expected end date': '2031-11-03' }, 'Enter an end date and time, or leave both blank.', 'Expected end time'],
    ['an end before the start', { 'Start date': '2031-11-03', 'Start time': '14:00', 'Expected end date': '2031-11-03', 'Expected end time': '13:00' }, 'End must be after the start.', 'Expected end date'],
  ])('refuses %s inline and focuses the field', (_name, values, message, field) => {
    const { onSave } = setup()
    for (const [label, value] of Object.entries(values)) fill(label, value)
    submit()
    expect(onSave).not.toHaveBeenCalled()
    const bad = screen.getByLabelText(field)
    expect(bad).toHaveFocus()
    expect(bad).toHaveAttribute('aria-invalid', 'true')
    expect(bad).toHaveAccessibleDescription(message)
    fill(field, field.endsWith('date') ? '2031-11-05' : '15:00')
    expect(screen.queryByText(message)).not.toBeInTheDocument()
  })

  it('shows the saved window and keeps a started one editable', () => {
    vi.setSystemTime(startMs + 60_000)
    const { onSave } = setup({ startAt: START, endAt: END })
    expect(screen.getByTestId('maintenance-schedule-state')).toHaveTextContent('Scheduled: Nov 3, 2:00 PM to about 4:00 PM.')
    expect(screen.getByRole('button', { name: 'Update schedule' })).toBeInTheDocument()
    expect(screen.queryByText(/Stored as UTC/)).not.toBeInTheDocument()
    fill('Expected end time', '17:30')
    submit()
    expect(onSave).toHaveBeenCalledWith({
      maintenance_scheduled_start_at: START, maintenance_expected_end_at: '2031-11-03T22:30:00.000Z',
    })
  })

  it('canceling moves focus to the start field, and re-seeds from the saved window', async () => {
    const { onCancelSchedule, props, rerender } = setup({ startAt: START, endAt: END })
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel schedule' })) })
    expect(onCancelSchedule).toHaveBeenCalled()
    expect(screen.getByLabelText('Start date')).toHaveFocus()
    rerender(<MaintenanceSchedule {...props} startAt={null} endAt={null} />)
    expect(screen.getByLabelText('Start date')).toHaveValue('')
    expect(screen.getByTestId('maintenance-schedule-state')).toBeEmptyDOMElement()
  })

  it('does nothing while another save is running', () => {
    const { onSave, onCancelSchedule } = setup({ startAt: START, busy: true })
    submit()
    fireEvent.click(screen.getByRole('button', { name: 'Cancel schedule' }))
    expect(onSave).not.toHaveBeenCalled()
    expect(onCancelSchedule).not.toHaveBeenCalled()
  })
})
