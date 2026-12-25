import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useEffect } from 'react'
import BoardSettingsModal from '../components/Board/BoardSettingsModal'
import type { BoardFull, User } from '../types'

const phone = vi.hoisted(() => ({ on: false }))
vi.mock('../hooks/useIsPhoneViewport', () => ({ useIsPhoneViewport: () => phone.on }))

vi.mock('../api/boards', () => ({
  // #2208 — the Rules switch's blockers and the delete confirm's impact read.
  getChildrenSettingBlockers: vi.fn().mockResolvedValue({ child_cards: 0, parent_cards: 0, default_of: [] }),
  getDefaultChildBoardOptions: vi.fn().mockResolvedValue({ boards: [] }),
  getBoardDeleteImpact: vi.fn().mockResolvedValue({ child_cards: 0, parent_boards: [], hidden_parent_boards: false, parent_cards: 0 }),
  setBoardMember: vi.fn(),
  removeBoardMember: vi.fn(),
  exportBoardCsv: vi.fn(),
  exportBoardJson: vi.fn(),
  // #3512: the Export section's links notice.
  getBoardExportFilesEstimate: vi.fn().mockResolvedValue({ file_count: 0, file_bytes: 0, max_bytes: 1, links_left_out: 0, can_export_group: null }),
  patchBoard: vi.fn(),
  patchColumn: vi.fn(),
  // #2913 — the staleness section's "Last change" line.
  getStalenessChanges: vi.fn().mockResolvedValue([]),
  recomputeBoardHealth: vi.fn(),
  deleteBoard: vi.fn(),
  enableBoardSharing: vi.fn(),
  disableBoardSharing: vi.fn(),
  getBoardExportHistory: vi.fn().mockResolvedValue({ results: [], count: 0, next: null, previous: null }),
  // #1444 — the Members tab's invite section.
  listBoardInviteLinks: vi.fn().mockResolvedValue([]),
  listBoardInviteLinksPage: vi.fn().mockResolvedValue({ links: [], total: 0, truncated: false }),
  revokeBoardInviteLink: vi.fn(),
  sendBoardInviteEmail: vi.fn(),
  // #439 — shareable invite links.
  createBoardInviteLink: vi.fn(),
}))

// #863 — the Webhooks tab loads its own status/list when it mounts.
vi.mock('../api/webhooks', () => ({
  getWebhookStatus: vi.fn().mockResolvedValue({
    enabled: true, dispatcher_last_run_at: null, dispatcher_stale: true, subscribable_event_types: ['card.moved'],
    disable_after_failures: 20, test_timeout_seconds: 10,
  }),
  listWebhooks: vi.fn().mockResolvedValue([]),
  createWebhook: vi.fn(),
  rotateWebhookSecret: vi.fn(),
}))

vi.mock('../api/auth', () => ({
  searchUsers: vi.fn(),
  getSiteConfig: vi.fn().mockResolvedValue({
    registration_open: true, registration_mode: 'open', demo_mode: false, demo_login: null,
    invite_email_available: true,
  }),
}))



const fakeUser: User = {
  id: 1,
  username: 'admin',
  email: 'admin@example.com',
  first_name: 'Admin',
  last_name: 'User',
  avatar_url: '',
  display_name: 'Admin User',
  is_site_admin: false,
  must_change_password: false, must_change_username: false,
  has_usable_password: true,
}

const fakeMember2: User = {
  id: 2,
  username: 'bob',
  email: 'bob@example.com',
  first_name: 'Bob',
  last_name: 'Smith',
  avatar_url: '',
  display_name: 'Bob Smith',
  is_site_admin: false,
  must_change_password: false, must_change_username: false,
  has_usable_password: true,
}

const fakeBoard: BoardFull = {
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null, health_auto_enabled: false, health_off_track_cards: 3, computed_health_status: null, health_computed_at: null, health_computed_counts: null, health_status_origin: null, default_preset: null,
  swimlane_rollup_field: null,
  commitment_column_uid: null,
  time_zone: null,
  cards_can_have_children: false,
  default_child_board: null,
  parent_name_singular: "",
  parent_name_plural: "",
  id: 1,
  uid: 'boarduid0001',
  archived_card_count: 0,
  name: 'Sprint Board',
  description: '',
  group: null,
  group_name: null,
  columns: [],
  swimlanes: [],
  cards: [],
  labels: [],
  members: [
    { id: 10, user: fakeUser, role: 'admin', is_moderator: false, joined_at: '' },
    { id: 11, user: fakeMember2, role: 'member', is_moderator: false, joined_at: '' },
  ],
  staleness_threshold_days: 7,
  stale_warning_pct: 50,
  allowed_priorities: [],
  enforce_wip_limits: false, enforce_wip_hard: false, enforce_weight_limits: false, show_wip_at_limit: false, show_row_chip_field_names: true, lane_details_cap: 6, export_min_role: 'viewer',
  card_density: 'comfortable',
  is_starred: false,
  created_at: '',
  updated_at: '',
  current_user_role: 'admin',
  custom_field_definitions: [],
  swimlane_custom_field_definitions: [],
  // Not a listed member: the owner's own row is locked (#1828), so fixtures that
  // exercise the editable member rows keep a distinct owner.
  owner: { ...fakeUser, id: 99, username: 'boardowner', display_name: 'Board Owner' },
  capabilities: { movement_export: false },
  share_token: null,
  share_token_expires_at: null,
  share_link_active: false,
}


// #3056: the field-set section's guard is the real one's contract (`(proceed) => boolean`); a stub arms it so the chain
// webhook -> field set -> stale-threshold prompt can be tested without building a field set draft.
const fieldSetGuard = vi.hoisted(() => ({ armed: true, asked: 0 }))
vi.mock('../components/Board/BoardSettingsFieldSetsSection', () => ({
  default: function FieldSetsStub({ registerCloseGuard }: { registerCloseGuard?: (g: ((proceed: () => void) => boolean) | null) => void }) {
    useEffect(() => {
      registerCloseGuard?.((proceed) => {
        if (!fieldSetGuard.armed) return false
        fieldSetGuard.asked += 1
        window.__proceedFieldSet = proceed
        return true
      })
      return () => registerCloseGuard?.(null)
    }, [registerCloseGuard])
    return <div data-testid="field-sets-stub" />
  },
}))
declare global { interface Window { __proceedFieldSet?: () => void } }

const PROMPT = 'Discard your unsaved stale threshold changes?'

async function dirtyThreshold(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('tab', { name: /^Rules & limits/ }))
  const input = screen.getByRole('textbox', { name: /stale card threshold/i })
  await user.clear(input)
  await user.type(input, '21')
}

describe('BoardSettingsModal close chain with an unsaved threshold (#3056)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    fieldSetGuard.armed = false
    fieldSetGuard.asked = 0
    window.__proceedFieldSet = undefined
  })

  it('Cancel on the prompt opened from Close returns focus to the Close button', async () => {
    const user = userEvent.setup()
    render(<BoardSettingsModal currentUserId={null} board={fakeBoard} isAdmin={true} onClose={vi.fn()} />)
    await dirtyThreshold(user)
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(screen.getByText(PROMPT)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
  })

  it('Escape on the prompt returns focus to the Close button too', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<BoardSettingsModal currentUserId={null} board={fakeBoard} isAdmin={true} onClose={onClose} />)
    await dirtyThreshold(user)
    await user.keyboard('{Escape}')
    expect(screen.getByText(PROMPT)).toBeInTheDocument()
    await user.keyboard('{Escape}')
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus()
  })

  it('confirming the field set prompt still shows the threshold prompt before closing', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<BoardSettingsModal currentUserId={null} board={fakeBoard} isAdmin={true} onClose={onClose} />)
    await dirtyThreshold(user)
    // The draft survives the section switch; the stub registers its guard while Field sets is showing.
    await user.click(screen.getByRole('tab', { name: 'Field sets' }))
    await screen.findByTestId('field-sets-stub')
    fieldSetGuard.armed = true
    await user.click(screen.getByRole('button', { name: 'Close' }))
    expect(fieldSetGuard.asked).toBe(1)
    expect(screen.queryByText(PROMPT)).not.toBeInTheDocument()
    fieldSetGuard.armed = false
    // The field set prompt's Confirm runs the continuation it was handed.
    window.__proceedFieldSet?.()
    await screen.findByText(PROMPT)
    expect(onClose).not.toHaveBeenCalled()
    await user.click(within(screen.getByRole('group', { name: 'Discard' })).getByRole('button', { name: 'Discard' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('Export with an unsaved threshold asks before closing', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    render(<BoardSettingsModal currentUserId={null} board={fakeBoard} isAdmin={true} onClose={onClose} />)
    await dirtyThreshold(user)
    await user.click(screen.getByRole('tab', { name: 'Export' }))
    await user.click(screen.getByRole('button', { name: 'Export JSON' }))
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByText(PROMPT)).toBeInTheDocument()
  })
})
