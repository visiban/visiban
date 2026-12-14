import { docsUrl } from '../help/docsUrl'
import { describe, it, expect, vi } from 'vitest'
import { act, render, screen, waitFor, within, fireEvent } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import HealthStatusPill, { HealthListingPill } from '../components/Common/HealthStatusPill'
import HealthStatusControl from '../components/Common/HealthStatusControl'
import { InstanceFlagsContext, DEFAULT_INSTANCE_FLAGS } from '../contexts/InstanceFlagsContext'
import {
  HEALTH_STATUS_STYLES, HEALTH_STATUS_VALUES, HEALTH_STATUS_LABELS, NO_STATUS_LABEL,
} from '../constants/healthStatus'
import {
  getHealthDisplay, healthReviewCue, healthStatusAnnouncement, healthStatusErrorMessage, healthTitle, mergeHealthSource,
} from '../utils/healthStatus'
import type { HealthStatus, HealthStatusSource } from '../types'

const ENG: HealthStatusSource = { id: 7, name: 'Engineering', changed_at: null }

type Fields = {
  health_status: HealthStatus | null
  effective_health_status: HealthStatus | null
  health_status_source: HealthStatusSource | null
}
const own = (v: HealthStatus): Fields => ({ health_status: v, effective_health_status: v, health_status_source: null })
const inherited = (v: HealthStatus, src = ENG): Fields => ({ health_status: null, effective_health_status: v, health_status_source: src })
const none: Fields = { health_status: null, effective_health_status: null, health_status_source: null }

describe('health status helpers (#1133)', () => {
  it('derives value, label and inheritance from the three fields', () => {
    expect(getHealthDisplay(own('at_risk'))).toEqual({ value: 'at_risk', label: 'At risk', inheritedFrom: null, origin: 'manual' })
    expect(getHealthDisplay(inherited('off_track'))).toEqual({ value: 'off_track', label: 'Off track', inheritedFrom: 'Engineering', origin: 'inherited' })
    expect(getHealthDisplay(none)).toEqual({ value: 'none', label: NO_STATUS_LABEL, inheritedFrom: null, origin: null })
  })

  it('writes the documented titles', () => {
    expect(healthTitle(getHealthDisplay(own('on_track')), 'interactive')).toBe('Health status: On track. Click to change.')
    expect(healthTitle(getHealthDisplay(inherited('at_risk')), 'interactive'))
      .toBe('Health status: At risk (inherited from Engineering). Click to change.')
    expect(healthTitle(getHealthDisplay(none), 'interactive')).toBe('No status set. Click to set one.')
    expect(healthTitle(getHealthDisplay(inherited('at_risk')), 'static')).toBe('Health status: At risk (inherited from Engineering).')
    expect(healthTitle(getHealthDisplay(none), 'static')).toBe('No status set.')
    expect(healthTitle(getHealthDisplay(own('off_track')), 'demo'))
      .toBe("Health status: Off track. This is a shared demo — health status can't be changed here.")
  })

  it('maps save failures to messages', () => {
    expect(healthStatusErrorMessage({ response: { status: 403 } })).toBe('Only admins can change health status.')
    expect(healthStatusErrorMessage({ response: { status: 400, data: { detail: 'Nope.' } } })).toBe('Nope.')
    expect(healthStatusErrorMessage({ response: { status: 400, data: { health_status: ['bad'] } } }))
      .toBe('Could not save health status. Try again.')
    expect(healthStatusErrorMessage(new Error('network'))).toBe('Could not save health status. Try again.')
  })

  it('announces set, follow and clear', () => {
    expect(healthStatusAnnouncement('at_risk', 'at_risk', 'Eng')).toBe('Health status set to At risk.')
    expect(healthStatusAnnouncement(null, 'off_track', 'Eng')).toBe('Health status now follows Eng: Off track.')
    expect(healthStatusAnnouncement(null, null, 'Eng')).toBe('Health status now follows Eng: No status.')
    expect(healthStatusAnnouncement(null, null, null)).toBe('Health status cleared.')
  })
})

describe('HealthStatusPill (#1133)', () => {
  it.each([...HEALTH_STATUS_VALUES, 'none' as const])('%s renders its tint, its own shape and its word', (value) => {
    const { container } = render(<HealthStatusPill value={value} />)
    const pill = container.querySelector('[data-health-status]') as HTMLElement
    for (const cls of HEALTH_STATUS_STYLES[value].split(' ')) expect(pill).toHaveClass(cls)
    expect(pill.querySelector(`svg[data-health-shape="${value}"]`)).toHaveAttribute('aria-hidden', 'true')
    const word = value === 'none' ? NO_STATUS_LABEL : HEALTH_STATUS_LABELS[value]
    expect(pill).toHaveTextContent(`Health status: ${word}`)
    expect(pill).not.toHaveClass('border-dashed')
    expect(pill.tagName).toBe('SPAN')
  })

  it('an inherited pill is dashed and names its source for assistive tech', () => {
    const { container } = render(<HealthStatusPill value="at_risk" inheritedFrom="Engineering" />)
    const pill = container.querySelector('[data-health-status]') as HTMLElement
    expect(pill).toHaveClass('border-dashed')
    expect(pill).toHaveTextContent('Health status: At risk, inherited from Engineering')
  })

  it('collapseLabel keeps the word in the accessible name but hides it below md', () => {
    render(<HealthStatusPill value="off_track" collapseLabel onClick={() => {}} />)
    const btn = screen.getByRole('button', { name: 'Health status: Off track' })
    expect(within(btn).getByText('Off track')).toHaveClass('sr-only', 'md:not-sr-only')
    expect(btn).toHaveAttribute('aria-haspopup', 'dialog')
    expect(btn).toHaveAttribute('aria-expanded', 'false')
  })

  it('a collapsed pill keeps its own description with the Tooltip hidden and shown (#3068, #2245)', async () => {
    const user = userEvent.setup()
    render(<HealthStatusPill value="off_track" collapseLabel title="Lane health status: Off track." description="Computed 3h ago" onClick={() => {}} />)
    const btn = screen.getByRole('button', { name: 'Health status: Off track' })
    expect(btn).toHaveAccessibleDescription(/Computed 3h ago/)
    await user.hover(btn)
    await screen.findByRole('tooltip')
    expect(btn).toHaveAccessibleDescription(/Computed 3h ago/)
    expect(btn).toHaveAccessibleDescription(/Lane health status: Off track\./)
  })

  it('a collapsed pill shows the shared Tooltip on hover and focus, and has no native title (#3068)', async () => {
    const user = userEvent.setup()
    render(<HealthStatusPill value="off_track" collapseLabel title="Lane health status: Off track." onClick={() => {}} />)
    const btn = screen.getByRole('button', { name: 'Health status: Off track' })
    expect(btn).not.toHaveAttribute('title')
    await user.tab()
    expect(btn).toHaveFocus()
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Lane health status: Off track.')
    expect(btn).toHaveAccessibleName('Health status: Off track')
    await user.tab()
    await waitFor(() => expect(screen.queryByRole('tooltip')).not.toBeInTheDocument())
    await user.hover(btn)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Lane health status: Off track.')
  })

  it('the tooltip shows the full sentence while the word is visible, and is not added to the description (#3113, #3114)', async () => {
    const user = userEvent.setup()
    const title = 'Health status: Off track. Set 3d ago by Priya. Click to change.'
    render(<HealthStatusPill value="off_track" collapseLabel title={title} onClick={() => {}} />)
    const btn = screen.getByRole('button', { name: 'Health status: Off track' })
    await user.hover(btn)
    const tip = await screen.findByRole('tooltip')
    expect(tip.textContent).toBe(title)
    expect(tip).toHaveClass('whitespace-normal')
    expect(btn.getAttribute('aria-describedby')!.split(' ')).not.toContain(tip.id)
    expect(btn).toHaveAccessibleDescription(title)
  })

  it('below md the word is hidden, so the tooltip is the short name (#3113)', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: false, media: query, addEventListener: () => {}, removeEventListener: () => {} }))
    try {
      const user = userEvent.setup()
      render(<HealthStatusPill value="off_track" collapseLabel title="Health status: Off track. Set 3d ago by Priya." onClick={() => {}} />)
      await user.hover(screen.getByRole('button'))
      expect((await screen.findByRole('tooltip')).textContent).toBe('Health status: Off track')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('a static collapsed pill is focusable and shows its tooltip on focus (#3114)', async () => {
    const user = userEvent.setup()
    const { container } = render(<HealthStatusPill value="at_risk" collapseLabel title="Health status: At risk. Set 3d ago by Priya." />)
    await user.tab()
    const pill = container.querySelector('[data-health-status]') as HTMLElement
    expect(pill).toHaveFocus()
    const tip = await screen.findByRole('tooltip')
    expect(tip).toHaveTextContent('Set 3d ago by Priya.')
    expect(pill.getAttribute('aria-describedby')!.split(' ')).not.toContain(tip.id)
  })

  it('an uncollapsed static pill is not a tab stop (#3114)', () => {
    const { container } = render(<HealthStatusPill value="at_risk" title="Health status: At risk." />)
    expect(container.querySelector('[data-health-status]')).not.toHaveAttribute('tabindex')
  })

  it('a shape-only or static collapsed pill also uses the Tooltip; an uncollapsed pill keeps its native title (#3068)', async () => {
    const user = userEvent.setup()
    const { container, rerender } = render(<HealthStatusPill value="at_risk" shapeOnly title="Lane health status: At risk." />)
    const pill = container.querySelector('[data-health-status]') as HTMLElement
    expect(pill).not.toHaveAttribute('title')
    await user.hover(pill)
    expect(await screen.findByRole('tooltip')).toHaveTextContent('Health status: At risk')
    rerender(<HealthStatusPill value="at_risk" title="Health status: At risk." />)
    expect(container.querySelector('[data-health-status]')).toHaveAttribute('title', 'Health status: At risk.')
  })

  it('listing pill renders only when a status applies and never for a navigation-only group', () => {
    const { container, rerender } = render(<HealthListingPill fields={none} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<HealthListingPill fields={{ ...inherited('at_risk'), navigation_only: true }} />)
    expect(container).toBeEmptyDOMElement()
    rerender(<HealthListingPill fields={inherited('at_risk')} />)
    const pill = container.querySelector('[data-health-status="at_risk"]') as HTMLElement
    expect(pill.tagName).toBe('SPAN')
    expect(pill).toHaveAttribute('title', 'Health status: At risk (inherited from Engineering).')
  })
})

function renderControl(props: Partial<React.ComponentProps<typeof HealthStatusControl>> & { demo?: boolean } = {}) {
  const { demo, ...rest } = props
  const onSave = rest.onSave ?? vi.fn().mockResolvedValue({ effective_health_status: 'at_risk' })
  const utils = render(
    <InstanceFlagsContext.Provider value={{ ...DEFAULT_INSTANCE_FLAGS, demo_mode: !!demo }}>
      <button type="button">before</button>
      <HealthStatusControl
        entityKind="board"
        entityName="Roadmap"
        parentName="Engineering"
        canEdit
        {...none}
        {...rest}
        onSave={onSave}
      />
      <button type="button">after</button>
    </InstanceFlagsContext.Provider>,
  )
  return { ...utils, onSave }
}

const trigger = () => screen.getByRole('button', { name: /^Health status:/ })

describe('board header health menu attached to its trigger (#3122)', () => {
  it('opens 8px below the pill, left-aligned, with a notch; without attachedMenu it keeps the 4px gap and no notch', () => {
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(200)
    const { unmount } = renderControl({ attachedMenu: true })
    trigger().getBoundingClientRect = () => ({ top: 10, bottom: 34, left: 200, right: 280, width: 80, height: 24, x: 200, y: 10, toJSON: () => ({}) }) as DOMRect
    fireEvent.click(trigger())
    const dialog = screen.getByRole('dialog', { name: 'Health status for Roadmap' })
    expect(dialog.style.top).toBe('42px')
    expect(dialog.style.left).toBe('200px')
    expect(screen.getByTestId('menu-notch').style.left).toBe('211px')
    unmount()
    renderControl()
    trigger().getBoundingClientRect = () => ({ top: 10, bottom: 34, left: 200, right: 280, width: 80, height: 24, x: 200, y: 10, toJSON: () => ({}) }) as DOMRect
    fireEvent.click(trigger())
    expect(screen.getByRole('dialog', { name: 'Health status for Roadmap' }).style.top).toBe('38px')
    expect(screen.queryByTestId('menu-notch')).toBeNull()
    vi.restoreAllMocks()
  })
})

describe('HealthStatusControl (#1133)', () => {
  it('renders nothing for a non-admin when no status applies', () => {
    renderControl({ canEdit: false })
    expect(screen.queryByText(NO_STATUS_LABEL)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Health status/ })).not.toBeInTheDocument()
  })

  it('shows the No status pill to a non-admin when the header opts in (#2450)', () => {
    renderControl({ canEdit: false, showUnsetToReaders: true })
    expect(screen.getByText(NO_STATUS_LABEL)).toBeInTheDocument()
  })

  it('keeps the reader No status pill static even with a history loader (#2450)', () => {
    renderControl({ canEdit: false, showUnsetToReaders: true, fetchHistory: vi.fn().mockResolvedValue({ results: [] }) })
    expect(screen.getByText(NO_STATUS_LABEL)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Health status/ })).not.toBeInTheDocument()
  })

  it('shows a plain pill to a non-admin when a status applies', () => {
    renderControl({ canEdit: false, ...inherited('off_track') })
    expect(screen.queryByRole('button', { name: /Health status/ })).not.toBeInTheDocument()
    expect(screen.getByTitle('Health status: Off track (inherited from Engineering).')).toBeInTheDocument()
  })

  it('shows the hollow No status trigger to an admin', () => {
    renderControl()
    expect(trigger()).toHaveAttribute('data-health-status', 'none')
    expect(trigger()).toHaveAttribute('title', 'No status set. Click to set one.')
  })

  it('shows the inherited caption only when asked to', () => {
    const { unmount } = renderControl({ ...inherited('at_risk'), showCaption: true })
    expect(screen.getByText('Inherited from Engineering')).toBeInTheDocument()
    unmount()
    renderControl({ ...own('at_risk'), showCaption: true })
    expect(screen.queryByText(/Inherited from/)).not.toBeInTheDocument()
  })

  it('opens a dialog with the checked radio focused and the state line', async () => {
    const user = userEvent.setup()
    renderControl(inherited('at_risk'))
    await user.click(trigger())
    const dialog = await screen.findByRole('dialog', { name: 'Health status for Roadmap' })
    expect(trigger()).toHaveAttribute('aria-expanded', 'true')
    expect(within(dialog).getByText('Inherited from Engineering.')).toBeInTheDocument()
    const reset = within(dialog).getByRole('radio', { name: /Inherit from Engineering/ })
    await waitFor(() => expect(reset).toHaveFocus())
    expect(reset).toBeChecked()
  })

  it('arrow keys move the draft without a request; Enter saves it', async () => {
    const user = userEvent.setup()
    const { onSave } = renderControl(own('on_track'))
    await user.click(trigger())
    const dialog = await screen.findByRole('dialog')
    const onTrack = within(dialog).getByRole('radio', { name: /On track/ })
    await waitFor(() => expect(onTrack).toHaveFocus())
    await user.keyboard('{ArrowDown}')
    const atRisk = within(dialog).getByRole('radio', { name: /At risk/ })
    expect(atRisk).toBeChecked()
    expect(onSave).not.toHaveBeenCalled()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(onSave).toHaveBeenCalledWith('at_risk', null))
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(trigger()).toHaveFocus()
    expect(screen.getByText('Health status set to At risk.')).toBeInTheDocument()
  })

  it('Enter on an unchanged draft closes with no request and refocuses the trigger', async () => {
    const user = userEvent.setup()
    const { onSave } = renderControl(own('off_track'))
    await user.click(trigger())
    const radio = await screen.findByRole('radio', { name: /Off track/ })
    await waitFor(() => expect(radio).toHaveFocus())
    expect(screen.getByRole('button', { name: 'Save' })).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Enter}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
    expect(trigger()).toHaveFocus()
  })

  it('choosing Inherit saves null and announces what now applies', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({ effective_health_status: 'off_track' })
    renderControl({ ...own('on_track'), onSave })
    await user.click(trigger())
    await user.click(await screen.findByRole('radio', { name: /Inherit from Engineering/ }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(onSave).toHaveBeenCalledWith(null, null))
    expect(await screen.findByText('Health status now follows Engineering: Off track.')).toBeInTheDocument()
  })

  it('at the root the reset option is No status and clears', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({ effective_health_status: null })
    renderControl({ ...own('at_risk'), parentName: null, entityKind: 'group', onSave })
    await user.click(trigger())
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText('Set on this group.')).toBeInTheDocument()
    expect(within(dialog).getByText("Boards and subgroups that don't set their own status follow this one.")).toBeInTheDocument()
    await user.click(within(dialog).getByRole('radio', { name: /No status/ }))
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Health status cleared.')).toBeInTheDocument()
  })

  it('Cancel and Escape close without a write and return focus to the trigger', async () => {
    const user = userEvent.setup()
    const { onSave } = renderControl(own('on_track'))
    await user.click(trigger())
    await user.click(await screen.findByRole('radio', { name: /Off track/ }))
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()

    await user.click(trigger())
    await screen.findByRole('dialog')
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()
    expect(onSave).not.toHaveBeenCalled()
  })

  it('a failed save keeps the popover open with the draft and a message', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockRejectedValue({ response: { status: 403 } })
    renderControl({ ...own('on_track'), onSave })
    await user.click(trigger())
    await user.click(await screen.findByRole('radio', { name: /Off track/ }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    expect(await screen.findByText('Only admins can change health status.')).toBeInTheDocument()
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    expect(screen.getByRole('radio', { name: /Off track/ })).toBeChecked()
  })

  it('shows Saving… while the request is in flight and swallows Escape', async () => {
    const user = userEvent.setup()
    let resolve: (v: { effective_health_status: HealthStatus | null }) => void = () => {}
    const onSave = vi.fn().mockReturnValue(new Promise((r) => { resolve = r }))
    renderControl({ ...own('on_track'), onSave })
    await user.click(trigger())
    await user.click(await screen.findByRole('radio', { name: /At risk/ }))
    await user.click(screen.getByRole('button', { name: 'Save' }))
    const saving = await screen.findByRole('button', { name: 'Saving…' })
    expect(saving).toHaveAttribute('aria-disabled', 'true')
    await user.keyboard('{Escape}')
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    resolve({ effective_health_status: 'at_risk' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
  })

  it('closes when focus leaves the popover', async () => {
    const user = userEvent.setup()
    renderControl(own('on_track'))
    await user.click(trigger())
    await screen.findByRole('dialog')
    await user.click(screen.getByRole('button', { name: 'after' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('a resize while focus is in the popover closes it and returns focus to the trigger', async () => {
    const user = userEvent.setup()
    renderControl(own('on_track'))
    await user.click(trigger())
    const radio = await screen.findByRole('radio', { name: /On track/ })
    await waitFor(() => expect(radio).toHaveFocus())
    act(() => { window.dispatchEvent(new Event('resize')) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()
  })

  it('an outside scroll closes; it refocuses the trigger only when focus was inside the panel', async () => {
    const user = userEvent.setup()
    renderControl(own('on_track'))
    await user.click(trigger())
    const radio = await screen.findByRole('radio', { name: /On track/ })
    await waitFor(() => expect(radio).toHaveFocus())
    // Blur fires no focusin, so the panel stays open with focus on <body>.
    act(() => { radio.blur() })
    act(() => { document.dispatchEvent(new Event('scroll')) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger()).not.toHaveFocus()

    await user.click(trigger())
    await waitFor(() => expect(screen.getByRole('radio', { name: /On track/ })).toHaveFocus())
    act(() => { document.dispatchEvent(new Event('scroll')) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger()).toHaveFocus()
  })

  it('the admin trigger shows a pointer and a hover ring; the demo trigger does not advertise a popup', () => {
    const { unmount } = renderControl(own('at_risk'))
    expect(trigger()).toHaveClass('cursor-pointer', 'hover:ring-1', 'hover:ring-line-strong')
    unmount()
    renderControl({ ...own('at_risk'), demo: true })
    expect(trigger()).not.toHaveClass('cursor-pointer')
    expect(trigger()).not.toHaveAttribute('aria-haspopup')
    expect(trigger()).not.toHaveAttribute('aria-expanded')
  })

  it('a remote change while open updates the state line but never the draft', async () => {
    const user = userEvent.setup()
    const onSave = vi.fn().mockResolvedValue({ effective_health_status: 'at_risk' })
    const { rerender } = renderControl({ ...own('on_track'), onSave })
    await user.click(trigger())
    await user.click(await screen.findByRole('radio', { name: /Off track/ }))
    rerender(
      <InstanceFlagsContext.Provider value={DEFAULT_INSTANCE_FLAGS}>
        <button type="button">before</button>
        <HealthStatusControl
          entityKind="board" entityName="Roadmap" parentName="Engineering" canEdit
          {...inherited('at_risk')} onSave={onSave}
        />
        <button type="button">after</button>
      </InstanceFlagsContext.Provider>,
    )
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByText('Inherited from Engineering.')).toBeInTheDocument()
    expect(within(dialog).getByRole('radio', { name: /Off track/ })).toBeChecked()
    expect(trigger()).toHaveAttribute('data-health-status', 'at_risk')
  })

  it('in the hosted demo the trigger is aria-disabled and never opens', async () => {
    const user = userEvent.setup()
    const { onSave } = renderControl({ ...own('at_risk'), demo: true })
    const btn = trigger()
    expect(btn).toHaveAttribute('aria-disabled', 'true')
    expect(btn).toHaveClass('opacity-40', 'cursor-not-allowed')
    expect(btn.title).toBe("Health status: At risk. This is a shared demo — health status can't be changed here.")
    await user.click(btn)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(onSave).not.toHaveBeenCalled()
  })
})

describe('health review cue (#2244)', () => {
  const DAY = 24 * 60 * 60 * 1000
  const now = Date.UTC(2026, 10, 15, 12)
  const iso = (ms: number) => new Date(ms).toISOString()

  it('is null while within the window, when off, unset or never recorded', () => {
    const changed = iso(now - 3 * DAY)
    expect(healthReviewCue({ ...own('at_risk'), health_status_changed_at: changed, health_review_due_at: iso(now + DAY) }, now)).toBeNull()
    expect(healthReviewCue({ ...own('at_risk'), health_status_changed_at: changed, health_review_due_at: null }, now)).toBeNull()
    expect(healthReviewCue({ ...none, health_review_due_at: iso(now - DAY) }, now)).toBeNull()
    expect(healthReviewCue({ ...own('at_risk'), health_status_changed_at: null, health_review_due_at: iso(now - DAY) }, now)).toBeNull()
    expect(healthReviewCue({ ...own('at_risk'), health_status_changed_at: changed, health_review_due_at: 'not a date' }, now)).toBeNull()
  })

  it('counts whole days from the own change once past due', () => {
    const cue = healthReviewCue({
      ...own('on_track'), health_status_changed_at: iso(now - 18 * DAY - 5000), health_review_due_at: iso(now - 4 * DAY),
    }, now)
    expect(cue).toEqual({ days: 18, text: 'Not reviewed in 18 days' })
    expect(healthReviewCue({
      ...own('on_track'), health_status_changed_at: iso(now - DAY), health_review_due_at: iso(now - 1),
    }, now)?.text).toBe('Not reviewed in 1 day')
  })

  it('uses the source group age for an inherited value', () => {
    const src = { ...ENG, changed_at: iso(now - 10 * DAY) }
    const cue = healthReviewCue({
      ...inherited('at_risk', src), health_status_changed_at: iso(now - 40 * DAY), health_review_due_at: iso(now - DAY),
    }, now)
    expect(cue?.days).toBe(10)
  })

  it('shows on listing pills (full and compact) and in the header control', async () => {
    const fields = {
      ...own('at_risk'), health_status_changed_at: new Date(Date.now() - 18 * DAY).toISOString(),
      health_review_due_at: new Date(Date.now() - DAY).toISOString(),
    }
    const { unmount } = render(<HealthListingPill fields={fields} className="ml-auto" />)
    // Inside a row button, so not a tab stop.
    expect(document.querySelector('[data-health-review-cue]')).not.toHaveAttribute('tabindex')
    expect(screen.getByText('Not reviewed in 18 days')).toBeInTheDocument()
    expect(document.querySelector('[data-health-review-cue]')?.querySelector('svg')).not.toBeNull()
    expect(document.querySelector('.ml-auto')).toContainElement(screen.getByText('Not reviewed in 18 days'))
    unmount()
    const compact = render(<HealthListingPill fields={fields} compactCue />)
    expect(screen.getByText('18d')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByText('Not reviewed in 18 days')).toHaveClass('sr-only')
    compact.unmount()
    const readOnly = renderControl({ canEdit: false, ...fields })
    expect(screen.getByText('Not reviewed in 18 days')).toBeInTheDocument()
    // #3074: the shared Tooltip, no native title. Non-admins cannot act, so no "Confirm or change" hint.
    const readerCue = document.querySelector('[data-health-review-cue]') as HTMLElement
    expect(readerCue).not.toHaveAttribute('title')
    expect(readerCue).not.toHaveAttribute('aria-describedby')
    fireEvent.focus(readerCue)
    expect((await screen.findByRole('tooltip')).textContent).toBe('Not reviewed in 18 days')
    expect(readerCue).not.toHaveAttribute('aria-describedby')
    readOnly.unmount()
    renderControl({ ...fields, collapseLabel: true })
    const cue = document.querySelector('[data-health-review-cue]') as HTMLElement
    expect(cue).not.toHaveAttribute('title')
    expect(cue).toHaveAttribute('tabindex', '0')
    expect(cue).toHaveAccessibleDescription('Confirm or change the status to clear this.')
    fireEvent.focus(cue)
    expect((await screen.findByRole('tooltip')).textContent).toBe('Not reviewed in 18 days. Confirm or change the status to clear this.')
    expect(within(cue).getByText('18d')).toHaveClass('md:hidden')
    expect(within(cue).getByText('Not reviewed in 18 days')).toHaveClass('sr-only', 'md:not-sr-only')
  })

  it('is absent from the control within the window; a lane pin past due shows it (#2248)', () => {
    const fields = {
      ...own('at_risk'), health_status_changed_at: new Date(Date.now() - 18 * DAY).toISOString(),
      health_review_due_at: new Date(Date.now() - DAY).toISOString(),
    }
    const lane = renderControl({ ...fields, entityKind: 'swimlane' })
    expect(document.querySelector('[data-health-review-cue]')).not.toBeNull()
    lane.unmount()
    // A lane always gets the compact form, expanded (collapseLabel) or not:
    // "18d" at every width, the sentence for screen readers only.
    for (const extra of [{ collapseLabel: true }, { shapeOnly: true }, {}]) {
      const view = renderControl({ ...fields, entityKind: 'swimlane', ...extra })
      const cue = document.querySelector('[data-health-review-cue]') as HTMLElement
      expect(within(cue).getByText('18d')).not.toHaveClass('md:hidden')
      expect(within(cue).getByText('Not reviewed in 18 days')).toHaveClass('sr-only')
      expect(within(cue).getByText('Not reviewed in 18 days')).not.toHaveClass('md:not-sr-only')
      view.unmount()
    }
    renderControl({ ...fields, health_review_due_at: new Date(Date.now() + 3 * DAY).toISOString() })
    expect(screen.queryByText(/Not reviewed/)).not.toBeInTheDocument()
    expect(document.querySelector('[data-health-review-cue]')).toBeNull()
  })

  it('puts the full cue text and the confirm hint in the popover, reachable on touch (#2310)', async () => {
    const user = userEvent.setup()
    const fields = {
      ...own('at_risk'), health_status_changed_at: new Date(Date.now() - 18 * DAY).toISOString(),
      health_review_due_at: new Date(Date.now() - DAY).toISOString(),
    }
    const admin = renderControl({ ...fields, collapseLabel: true, onConfirm: vi.fn().mockResolvedValue({}) })
    await user.click(trigger())
    const dialog = screen.getByRole('dialog')
    expect(within(dialog).getByTestId('health-review-cue-text')).toHaveTextContent(
      'Not reviewed in 18 days. Confirm or change the status to clear this.',
    )
    // #3053: the cue and the hint are separate sentences in the dialog's accessible description.
    expect(dialog).toHaveAccessibleDescription('Not reviewed in 18 days. Confirm or change the status to clear this.')
    admin.unmount()
    // A non-admin sees the sentence but no hint they cannot act on.
    renderControl({ canEdit: false, ...fields, fetchHistory: vi.fn().mockResolvedValue({ results: [] }) })
    await user.click(trigger())
    const text = within(screen.getByRole('dialog')).getByTestId('health-review-cue-text')
    expect(text).toHaveTextContent('Not reviewed in 18 days')
    expect(text).not.toHaveTextContent('Confirm or change')
    expect(screen.getByRole('dialog')).toHaveAccessibleDescription('Not reviewed in 18 days.')
  })

  it('shows no cue line in the popover within the review window (#2310)', async () => {
    const user = userEvent.setup()
    renderControl({
      ...own('at_risk'), health_status_changed_at: new Date(Date.now() - DAY).toISOString(),
      health_review_due_at: new Date(Date.now() + 3 * DAY).toISOString(),
    })
    await user.click(trigger())
    expect(screen.queryByTestId('health-review-cue-text')).not.toBeInTheDocument()
  })
})

describe('HealthStatusPopover docs link (#2593)', () => {
  it('links the health status docs inside the popover, not on the header pill', async () => {
    const user = userEvent.setup()
    renderControl(own('on_track'))
    expect(screen.queryByRole('link', { name: /health status/i })).not.toBeInTheDocument()
    await user.click(trigger())
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('link', { name: 'Learn more about health status, opens docs' })).toHaveAttribute('href', docsUrl('health.status'))
  })
})

describe('mergeHealthSource (#2250)', () => {
  const setter = { id: 9, username: 'priya', display_name: 'Priya', avatar_url: '' }
  const held: HealthStatusSource = { id: 4, name: 'Eng', changed_at: '2026-12-01T00:00:00Z', changed_by: setter, note: 'n' }
  const bare: HealthStatusSource = { ...held, changed_by: null, note: null }

  it('keeps held detail for the same source id and changed_at', () => {
    expect(mergeHealthSource(held, bare)).toEqual(held)
  })
  it('takes the incoming value for another source, a newer set, or no source', () => {
    expect(mergeHealthSource(held, { ...bare, id: 5 })).toEqual({ ...bare, id: 5 })
    expect(mergeHealthSource(held, { ...bare, changed_at: '2026-12-02T00:00:00Z' })).toEqual({ ...bare, changed_at: '2026-12-02T00:00:00Z' })
    expect(mergeHealthSource(held, null)).toBeNull()
    expect(mergeHealthSource(null, bare)).toEqual(bare)
    expect(mergeHealthSource(undefined, bare)).toEqual(bare)
  })
  it('incoming detail (an HTTP response) always wins', () => {
    const fresh = { ...held, note: 'newer note' }
    expect(mergeHealthSource(held, fresh)).toEqual(fresh)
  })
  it('a held source without detail stays null, never undefined', () => {
    const { changed_by: _b, note: _n, ...noKeys } = held
    expect(mergeHealthSource(noKeys, bare)).toEqual(bare)
  })
})
