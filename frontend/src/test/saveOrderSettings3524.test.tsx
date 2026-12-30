import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import BoardSettingsModal from '../components/Board/BoardSettingsModal'
import HealthOffTrackInput from '../components/Common/HealthOffTrackInput'
import HealthReviewDaysInput from '../components/Common/HealthReviewDaysInput'
import HealthStatusControl from '../components/Common/HealthStatusControl'
import { ThemeProvider, useTheme } from '../context/ThemeContext'
import { ThemeServerSync } from '../context/ThemeServerSync'
import { useBoard } from '../hooks/useBoard'
import { patchBoard } from '../api/boards'
import { updateGroup } from '../api/groups'
import { ChangedElsewhereError } from '../utils/fieldSaveFailure'
import type { BoardFull, User } from '../types'

/** Two quick changes of one setting (#3524), through the real API layer and a stand-in server. */
vi.mock('react-router-dom', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router-dom')>()),
  useParams: () => ({ id: '1' }), useNavigate: () => vi.fn(),
}))
type Body = Record<string, unknown>
let server: Body
let requests: { method: string; url: string; body: Body; config?: unknown; land: () => void; refuse: () => void }[] = []
let reads: string[] = []
vi.mock('../api/client', () => {
  const write = (method: string) => (url: string, body: Body, config?: unknown) => new Promise((resolve, reject) => {
    requests.push({
      method, url, body, config,
      land: () => { server = { ...server, ...body }; resolve({ data: { ...server } }) },
      refuse: () => reject(new Error('offline')),
    })
  })
  return {
    default: {
      get: (url: string) => {
        reads.push(url)
        return /\/(boards|groups)\/1\/(full\/)?$|\/auth\/user\/$/.test(url) ? Promise.resolve({ data: { ...server } }) : new Promise(() => {})
      },
      patch: write('patch'), post: write('post'), put: write('put'), delete: write('delete'),
    },
  }
})

const person = (id: number, name: string) => ({ id, username: name.toLowerCase(), display_name: name, avatar_url: '' })
const ADMIN = person(1, 'Admin')
const board = (over: Partial<BoardFull> = {}) => ({
  id: 1, uid: 'board1', name: 'Board', columns: [], swimlanes: [], cards: [], labels: [], archived_card_count: 0,
  members: [2, 3].map((id) => ({ id: id + 10, user: person(id, `Person ${id}`), role: 'member', is_moderator: false, joined_at: '' })),
  owner: person(99, 'Owner'), current_user_role: 'admin', staleness_threshold_days: 7, stale_warning_pct: 50, export_min_role: 'viewer',
  allowed_priorities: [], custom_field_definitions: [], swimlane_custom_field_definitions: [], capabilities: { movement_export: false },
  health_review_days: null, health_off_track_cards: 3, health_auto_enabled: false, card_density: 'comfortable', ...over,
}) as unknown as BoardFull

const sent = (field: string) => requests.filter((r) => field in r.body).map((r) => r.body[field])
const land = (i: number) => act(async () => { requests[i].land() })
const refuse = (i: number) => act(async () => { requests[i].refuse() })
const hide = () => act(() => {
  Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true })
  window.dispatchEvent(new Event('pagehide'))
})

beforeEach(() => { server = board() as unknown as Body; requests = []; reads = []; localStorage.clear() })
afterEach(async () => {
  Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
  for (let i = 0; i < requests.length; i += 1) await land(i)
  await act(() => new Promise<void>((done) => { setTimeout(done, 0) }))
})

const openSettings = (tab: 'export' | 'rules' | 'members') =>
  render(<BoardSettingsModal currentUserId={1} board={board()} isAdmin onClose={vi.fn()} initialTab={tab} />)

describe('export permission (#3524)', () => {
  const control = () => screen.getByRole('combobox', { name: /, Who can export$/ })
  const pick = async (name: string) => {
    fireEvent.click(control())
    fireEvent.click(await screen.findByRole('option', { name }))
  }
  const ERROR = 'Failed to update export permission. Please try again.'

  it('sends the second of two quick picks only once the first is done, so the last one is stored', async () => {
    openSettings('export')
    await pick('Collaborators and above')
    await pick('Admins only')
    expect(sent('export_min_role')).toEqual(['collaborator'])
    await land(0)
    expect(sent('export_min_role')).toEqual(['collaborator', 'admin'])
    await land(1)
    expect(server.export_min_role).toBe('admin')
    expect(control()).toHaveTextContent('Admins only')
  })

  it('goes back to the stored choice when both picks are refused, not to the first pick', async () => {
    openSettings('export')
    await pick('Admins only')
    await pick('Members and above')
    await refuse(0)
    // The first refusal is about a choice already replaced.
    expect(control()).toHaveTextContent('Members and above')
    expect(screen.queryByText(ERROR)).toBeNull()
    await refuse(1)
    expect(control()).toHaveTextContent('Anyone with read access (default)')
    expect(screen.getByText(ERROR)).toBeInTheDocument()
  })

  it('goes back to the first pick when only the second is refused', async () => {
    openSettings('export')
    await pick('Admins only')
    await pick('Members and above')
    await land(0)
    await refuse(1)
    expect(control()).toHaveTextContent('Admins only')
    expect(server.export_min_role).toBe('admin')
  })

  it('shows a first pick that lands after the second was refused', async () => {
    openSettings('export')
    await pick('Admins only')
    await pick('Members and above')
    hide()
    await refuse(1)
    await land(0)
    expect(server.export_min_role).toBe('admin')
    await waitFor(() => expect(control()).toHaveTextContent('Admins only'))
  })

  it("follows another admin's change, but not over a pick still being saved", async () => {
    const view = openSettings('export')
    const theirs = (export_min_role: 'viewer' | 'member') =>
      view.rerender(<BoardSettingsModal currentUserId={1} board={board({ export_min_role })} isAdmin onClose={vi.fn()} initialTab="export" />)
    await pick('Admins only')
    await land(0)
    theirs('member')
    expect(control()).toHaveTextContent('Members and above')
    await pick('Admins only')
    theirs('viewer')
    expect(control()).toHaveTextContent('Admins only')
    await refuse(1)
    expect(control()).toHaveTextContent('Anyone with read access (default)')
  })
})

describe('stale warning percentage (#3524)', () => {
  const input = () => screen.getByRole('spinbutton', { name: /heatmap warning percentage/i })
  const enter = (value: string) => { fireEvent.change(input(), { target: { value } }); fireEvent.blur(input()) }

  it('sends the saved number when it is put back while another is being saved', async () => {
    openSettings('rules')
    enter('25')
    enter('50')
    await land(0)
    expect(sent('stale_warning_pct')).toEqual([25, 50])
    await land(1)
    expect(server.stale_warning_pct).toBe(50)
    expect(input()).toHaveValue(50)
  })

  it('sends nothing for the number already on its way, and shows the stored one after two refusals', async () => {
    openSettings('rules')
    enter('25')
    fireEvent.blur(input())
    expect(requests).toHaveLength(1)
    enter('30')
    await refuse(0)
    await refuse(1)
    expect(input()).toHaveValue(50)
  })

  it("passing through the field does not undo another admin's change; a number being typed stays", async () => {
    const view = openSettings('rules')
    const theirs = (stale_warning_pct: number) =>
      view.rerender(<BoardSettingsModal currentUserId={1} board={board({ stale_warning_pct })} isAdmin onClose={vi.fn()} initialTab="rules" />)
    theirs(70)
    expect(input()).toHaveValue(70)
    fireEvent.focus(input())
    theirs(80)
    fireEvent.blur(input())
    expect(requests).toHaveLength(0)
    expect(input()).toHaveValue(80)
    fireEvent.change(input(), { target: { value: '30' } })
    theirs(90)
    expect(input()).toHaveValue(30)
    fireEvent.blur(input())
    expect(sent('stale_warning_pct')).toEqual([30])
  })
})

describe('member roles (#3524)', () => {
  it('keeps a row locked until its own save is over, whatever another row does', async () => {
    openSettings('members')
    const boxes = () => screen.getAllByRole('combobox').filter((el) => /Member|Viewer|Admin|Collaborator/.test(el.textContent ?? ''))
    const [first, second] = boxes()
    fireEvent.click(first)
    fireEvent.click(await screen.findByRole('option', { name: /^Viewer/ }))
    fireEvent.click(second)
    fireEvent.click(await screen.findByRole('option', { name: /^Viewer/ }))
    expect(requests).toHaveLength(2)
    expect(boxes()[0]).toBeDisabled()
    await land(1)
    expect(boxes()[0]).toBeDisabled()
  })
})

describe('theme (#3524)', () => {
  const user = { ...ADMIN, theme: 'system' } as unknown as User
  function Pick() {
    const { setPreference } = useTheme()
    return <>{(['dark', 'light'] as const).map((t) => <button key={t} onClick={() => setPreference(t)}>{t}</button>)}</>
  }

  it('sends the second of two quick themes once the first is done, so the last one is stored', async () => {
    localStorage.setItem('user:prefs:theme', 'system')
    localStorage.setItem('user:prefs:theme-synced', '1')
    Object.defineProperty(window, 'matchMedia', { writable: true, value: () => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() }) })
    const onUserUpdated = vi.fn()
    render(<ThemeProvider><ThemeServerSync user={user} onUserUpdated={onUserUpdated} /><Pick /></ThemeProvider>)
    fireEvent.click(screen.getByText('dark'))
    fireEvent.click(screen.getByText('light'))
    expect(sent('theme')).toEqual(['dark'])
    await land(0)
    await land(1)
    expect(sent('theme')).toEqual(['dark', 'light'])
    expect(onUserUpdated.mock.lastCall![0].theme).toBe('light')
  })
})

describe('board settings kept by useBoard (#3524)', () => {
  const open = async () => {
    const hook = renderHook(() => useBoard())
    await waitFor(() => expect(hook.result.current.board).not.toBeNull())
    reads = []
    return hook.result
  }

  it('a refused change that was replaced says nothing and does not bring the older value back', async () => {
    const result = await open()
    let first!: Promise<unknown>
    let second!: Promise<unknown>
    act(() => { first = result.current.updateBoardSettings({ card_density: 'compact' }) })
    act(() => { second = result.current.updateBoardSettings({ card_density: 'detailed' }) })
    await refuse(0)
    expect(await first).toBeNull()
    expect(reads).toEqual([])
    expect(result.current.board!.card_density).toBe('detailed')
    await refuse(1)
    expect(await second).toBeInstanceOf(Error)
    await waitFor(() => expect(result.current.board!.card_density).toBe('comfortable'))
  })

  it('a refused card section still reloads when another section was changed after it', async () => {
    const result = await open()
    let first!: Promise<unknown>
    act(() => { first = result.current.updateBoardSettings({ card_sections: { weight: false } }) })
    act(() => { void result.current.updateBoardSettings({ card_sections: { labels: false } }) })
    await refuse(0)
    expect(await first).toBeInstanceOf(Error)
    expect(reads).toContain('/api/v1/boards/1/full/')
  })
})

describe('patchSettings (#3524)', () => {
  const quiet = <T,>(save: Promise<T>) => { save.catch(() => {}); return save }

  it('does not hold back another field, another board, or a group', () => {
    void patchBoard(1, { stale_warning_pct: 10 })
    void patchBoard(1, { card_density: 'compact' })
    void patchBoard(2, { stale_warning_pct: 10 })
    void updateGroup(1, { name: 'x' })
    expect(requests).toHaveLength(4)
  })

  it('sends the last choice again when the page was hidden and the older one landed after it', async () => {
    void quiet(patchBoard(1, { export_min_role: 'viewer' }))
    const last = quiet(patchBoard(1, { export_min_role: 'admin' }))
    hide()
    await land(1)
    await land(0)
    expect(sent('export_min_role')).toEqual(['viewer', 'admin', 'admin'])
    await land(2)
    expect((await last).export_min_role).toBe('admin')
  })

  it('compares a partial map by the keys it sent', async () => {
    server = { ...server, card_sections: { weight: true, labels: true } }
    void quiet(patchBoard(1, { card_sections: { weight: true, labels: true } }))
    const last = quiet(patchBoard(1, { card_sections: { weight: false } }))
    hide()
    await act(async () => { requests[0].land(); requests[1].land(); server = { ...server, card_sections: { weight: false, labels: false } } })
    expect((await last).id).toBe(1)
    expect(requests).toHaveLength(2)
  })

  it('fails when someone else changed the setting since', async () => {
    void quiet(patchBoard(1, { stale_warning_pct: 10 }))
    const last = quiet(patchBoard(1, { stale_warning_pct: 20 }))
    hide()
    await land(1)
    await act(async () => { requests[0].land(); server = { ...server, stale_warning_pct: 90 } })
    await expect(last).rejects.toBeInstanceOf(ChangedElsewhereError)
  })
})

describe.each([
  ['HealthReviewDaysInput', (value: number, onSave: (n: number | null) => Promise<void>) => <HealthReviewDaysInput entityKind="board" value={value} onSave={onSave} />],
  ['HealthOffTrackInput', (value: number, onSave: (n: number) => Promise<void>) => <HealthOffTrackInput value={value} onSave={onSave} />],
])('%s (#3524)', (_, input) => {
  const box = () => screen.getByRole('spinbutton')
  const enter = (value: string) => { fireEvent.focus(box()); fireEvent.change(box(), { target: { value } }); fireEvent.blur(box()) }
  function harness() {
    const saves: { value: number | null; resolve: () => void; reject: () => void }[] = []
    const onSave = (value: number | null) => new Promise<void>((resolve, reject) => { saves.push({ value, resolve, reject: () => reject(new Error('no')) }) })
    const view = render(input(7, onSave))
    return { saves, stored: (value: number) => view.rerender(input(value, onSave)) }
  }

  it('sends the stored number when it is put back while another is being saved, and keeps showing it', async () => {
    const { saves, stored } = harness()
    enter('30')
    enter('7')
    expect(saves.map((s) => s.value)).toEqual([30, 7])
    await act(async () => { saves[0].resolve(); stored(30) })
    expect(box()).toHaveValue(7)
    await act(async () => { saves[1].resolve(); stored(7) })
    expect(box()).toHaveValue(7)
    expect(screen.getByRole('status')).toHaveTextContent('Saved')
  })

  it('goes back to the last number the server took', async () => {
    const { saves, stored } = harness()
    enter('30')
    enter('40')
    await act(async () => { saves[0].resolve(); stored(30) })
    await act(async () => { saves[1].reject() })
    expect(box()).toHaveValue(30)
    expect(screen.getByRole('alert')).toHaveTextContent('Failed to save')
  })
})

describe('health status (#3524)', () => {
  it('stays open while a status is being saved, so a second one cannot be sent beside it', async () => {
    let finish!: () => void
    const onSave = vi.fn(() => new Promise<{ effective_health_status: 'at_risk' }>((resolve) => { finish = () => resolve({ effective_health_status: 'at_risk' }) }))
    render(
      <HealthStatusControl
        entityKind="swimlane" scope="lane" entityName="Lane A" parentName={null} canEdit onSave={onSave} trigger="icon"
        health_status={null} effective_health_status={null} health_status_source={null}
      />,
    )
    const trigger = screen.getByRole('button', { name: 'Set health status for lane Lane A' })
    fireEvent.click(trigger)
    fireEvent.click(screen.getByRole('radio', { name: /At risk/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSave).toHaveBeenCalledTimes(1)
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await act(async () => { finish() })
    expect(screen.queryByRole('dialog')).toBeNull()
    fireEvent.click(trigger)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
  })

  it('the phone sheet cannot be closed while a status is being saved, so a refusal is still shown', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }))
    let refuseSave!: () => void
    render(
      <HealthStatusControl
        entityKind="swimlane" scope="lane" entityName="Lane A" parentName={null} canEdit trigger="icon" phoneSheet
        onSave={() => new Promise((_, reject) => { refuseSave = () => reject(new Error('offline')) })}
        health_status={null} effective_health_status={null} health_status_source={null}
      />,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Set health status for lane Lane A' }))
    fireEvent.click(screen.getByRole('radio', { name: /At risk/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    const close = screen.getByRole('button', { name: 'Close' })
    fireEvent.click(close)
    expect(screen.getByRole('dialog')).toBeInTheDocument()
    await act(async () => { refuseSave() })
    fireEvent.click(close)
    expect(screen.queryByRole('dialog')).toBeNull()
    vi.unstubAllGlobals()
  })
})
