/**
 * #3701: whether a refused move is already reported comes from where the move started, never from what is on the
 * page. A drag refused while a Move form is open is shown and announced; the form's own refusal is reported once.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { act, render, renderHook, screen, waitFor } from '@testing-library/react'
import MoveBlockedToast from '../components/Board/MoveBlockedToast'
import { ToastProvider } from '../contexts/ToastContext'
import { useBoard, type MoveBlockedError } from '../hooks/useBoard'
import { getBoardFull } from '../api/boards'
import { moveCard } from '../api/cards'
import { NO_OVERRIDE } from '../utils/forceOverride'
import { reportedByMoveForm, sendFromMoveForm, takeMoveOrigin } from '../utils/refusalOrigin'

vi.mock('react-router-dom', () => ({ useParams: () => ({ id: '1' }), useNavigate: () => vi.fn() }))
vi.mock('../api/boards', async (orig) => ({ ...(await orig<object>()), getBoardFull: vi.fn() }))
vi.mock('../api/cards', async (orig) => ({ ...(await orig<object>()), moveCard: vi.fn() }))
const phone = vi.hoisted(() => ({ value: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.value }))

const wip = () => ({ code: 'wip_limit_exceeded', column_name: 'Doing', current_count: 1, wip_limit: 1 }) as MoveBlockedError
const entry = () => ({ code: 'entry_requirements_unmet', detail: 'x', column_name: 'Doing', mode: 'block', unmet: [] }) as unknown as MoveBlockedError
const fromForm = (error: MoveBlockedError, open = true) => sendFromMoveForm(() => open, takeMoveOrigin)(error)

/** Any Move form or popover on the page: what the toast used to go by. */
let form: HTMLElement
beforeEach(() => {
  phone.value = false
  vi.useFakeTimers({ shouldAdvanceTime: true })
  form = document.body.appendChild(document.createElement('div'))
  form.setAttribute('data-move-popover', '')
})
afterEach(() => { form.remove(); vi.useRealTimers() })

const show = (error: MoveBlockedError) => {
  render(<ToastProvider><MoveBlockedToast error={error} eligibility={NO_OVERRIDE} onForce={vi.fn()} onDismiss={vi.fn()} /></ToastProvider>)
  act(() => { vi.advanceTimersByTime(0) })
}
const announced = () => screen.getByTestId('toast-announcer-assertive')

describe('MoveBlockedToast with a Move form open (#3701)', () => {
  it('announces a refusal that did not come from the form', () => {
    show(wip())
    expect(screen.getByTestId('move-blocked-toast')).toBeInTheDocument()
    expect(announced()).toHaveTextContent('WIP limit reached.')
  })

  it('stays a silent mirror of the form\'s own refusal', () => {
    show(fromForm(wip()))
    expect(screen.getByTestId('move-blocked-toast')).toBeInTheDocument()
    expect(announced()).toHaveTextContent('')
  })

  it('announces the form\'s refusal when the form closed before it arrived', () => {
    show(fromForm(wip(), false))
    expect(announced()).toHaveTextContent('WIP limit reached.')
  })

  it('opens the phone sheet for a refusal that did not come from the form', () => {
    phone.value = true
    show(entry())
    expect(screen.getByTestId('move-blocked-sheet')).toBeInTheDocument()
  })

  it('opens no phone sheet over the form\'s own refusal', () => {
    phone.value = true
    show(fromForm(entry()))
    expect(screen.queryByTestId('move-blocked-sheet')).not.toBeInTheDocument()
  })
})

const column = (id: number) => ({ id, uid: `col${id}`, name: `C${id}`, position: id, color: '#000', wip_limit: null, weight_limit: null, allow_card_creation: true, is_done: false, policy: null })
const card = { id: 1, uid: 'card1', column: 10, swimlane: 20, title: 'Card', position: 0, version: 1, gates_passed: 0, weight: 1 }
const BOARD = {
  id: 1, uid: 'b1', name: 'B', archived_card_count: 0, current_user_role: 'admin', columns: [column(10), column(11)],
  swimlanes: [{ id: 20, uid: 'l20', name: 'L', position: 0, color: '#000', is_collapsed: false }],
  cards: [card], labels: [], members: [], custom_field_definitions: [], swimlane_custom_field_definitions: [],
}

describe('useBoard marks a refusal only for the move a Move form sent (#3701)', () => {
  const refused = () => Object.assign(new Error('409'), { response: { status: 409, data: wip() } })

  it.each([
    ['moveCard', (b: ReturnType<typeof useBoard>) => b.moveCard(1, 11, 20, 0)],
    ['forceMoveCardTo', (b: ReturnType<typeof useBoard>) => b.forceMoveCardTo(1, 11, 20, 0)],
  ])('%s', async (_name, send) => {
    vi.mocked(getBoardFull).mockResolvedValue(structuredClone(BOARD) as never)
    vi.mocked(moveCard).mockImplementation(() => Promise.reject(refused()))
    const { result } = renderHook(() => useBoard(), { wrapper: ToastProvider })
    await waitFor(() => expect(result.current.board).not.toBeNull())

    await act(async () => { await sendFromMoveForm(() => true, () => send(result.current)) })
    expect(reportedByMoveForm(result.current.moveError!)).toBe(true)

    // The next move is a drag: nothing of the form's origin is left over.
    await act(async () => { await send(result.current) })
    expect(reportedByMoveForm(result.current.moveError!)).toBe(false)
  })
})
