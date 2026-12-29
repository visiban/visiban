/**
 * Marketing product screenshots (#1039) — opt-in, never part of the regular E2E run.
 *
 * Regenerates eleven deterministic product views as retina PNGs for the marketing
 * site, docs, and pitch deck. Run it with its own config:
 *
 *   npm run dev                      # in another terminal
 *   npm run shots:marketing
 *
 * See e2e/marketing/README.md for the full procedure, env overrides, and how to
 * add a shot.
 *
 * Determinism: every API call is answered from fixtures.ts (no backend, no dev DB),
 * the wall-clock is pinned to CLOCK, and animations are disabled, so two runs on
 * different days or machines produce the same content.
 */
import { test, expect, type Locator, type Page, type Route } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import type { BoardAttentionCounts, BoardFlows } from '../../src/types'
import {
  ADMIN_INVITE_LINKS,
  ADMIN_USERS,
  BOARDS,
  BOARD_FULL,
  BOARD_ID,
  CARDS,
  CHECKLIST,
  CLOCK,
  COMMENTS,
  CURRENT_USER,
  DETAIL_CARD,
  EMAIL_SETTINGS,
  FLOW_OVERVIEW,
  FLOW_PARENTS,
  GROUPS,
  OPPORTUNITIES,
  PIPELINE_CHILDREN_VIEW,
  PIPELINE_FULL,
  PIPELINE_ID,
  GROUP_MEMBERS,
  PUBLIC_BOARD,
  SHARE_TOKEN,
  SITE_CONFIG,
  SITE_SETTINGS,
  TIMELINE,
} from './fixtures'

/** Where PNGs land. MARKETING_SHOTS_DIR exists so verification runs can avoid ~/Downloads. */
const OUT_DIR = process.env.MARKETING_SHOTS_DIR || path.join(os.homedir(), 'Downloads')

test.use({
  viewport: { width: 1440, height: 900 },
  deviceScaleFactor: 2,
  // Pinned so date and number formatting never depends on the machine running the shots.
  locale: 'en-US',
  timezoneId: 'UTC',
  colorScheme: 'light',
  // Belt and braces with `animations: 'disabled'` below: also honors the app's
  // prefers-reduced-motion branches.
  contextOptions: { reducedMotion: 'reduce' },
})

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

/** Empty fallback; logs under MARKETING_DEBUG so a page that starts calling an unmocked endpoint is visible. */
function emptyFallback(route: Route): Promise<void> {
  if (process.env.MARKETING_DEBUG) console.log(`[marketing-shots] unmocked GET ${new URL(route.request().url()).pathname}`)
  return json(route, [])
}

const page_ = <T,>(results: T[]) => ({ count: results.length, next: null, previous: null, results })

/**
 * Answer every /api/ request from fixtures. One dispatcher instead of a route per
 * endpoint: it is order-independent (Playwright runs the last-registered matching
 * route first, which makes stacked per-endpoint routes easy to get wrong) and it
 * gives one place to see which endpoints a shot touches.
 *
 * Set MARKETING_DEBUG=1 to log requests that fell through to the empty default —
 * a new page that starts calling an unmocked endpoint shows up there.
 */
async function mockApi(page: Page): Promise<void> {
  // Match on the path prefix, not a `**/api/**` glob: that glob would also swallow the
  // dev server's own module requests (/src/api/boards.ts) and blank the whole app.
  await page.route((url) => url.pathname.startsWith('/api/'), (route) => {
    const req = route.request()
    const url = new URL(req.url())
    const p = url.pathname
    const q = url.searchParams

    // Writes are never needed to take a screenshot; refuse them so a stray click
    // can't pretend to succeed.
    if (req.method() !== 'GET') return json(route, { detail: 'read-only marketing fixture' }, 405)

    // Auth / instance
    if (p === '/api/v1/auth/user/' || p === '/api/v1/auth/me/') return json(route, CURRENT_USER)
    if (p === '/api/v1/auth/site-config/') return json(route, SITE_CONFIG)
    if (p === '/api/v1/auth/providers/') {
      return json(route, { google: false, github: false, gitlab: false, oidc: false, oidc_name: null })
    }
    if (p === '/api/v1/version/') return json(route, { version: '1.3.0' })
    if (p === '/api/v1/notifications/unread-count/') return json(route, { count: 0 })
    if (p === '/api/v1/notifications/') return json(route, [])

    // Public share page (anonymous endpoint, not under /api/v1/)
    if (p === `/api/share/${SHARE_TOKEN}/`) return json(route, PUBLIC_BOARD)

    // Boards
    if (p === '/api/v1/boards/') {
      return json(route, page_(q.get('starred') === 'true' ? BOARDS.filter((b) => b.is_starred) : BOARDS))
    }
    // Home's stale/blocked chips (#3186) and the board-to-board flow links (#2643). The onboarding
    // board's counts match its attention list (one blocked card, one stale); the others are plausible.
    if (p === '/api/v1/boards/attention-counts/') {
      const counts: Record<number, { stale: number; blocked: number }> = {
        [BOARD_ID]: { stale: 1, blocked: 1 },
        [PIPELINE_ID]: { stale: 2, blocked: 1 },
        102: { stale: 3, blocked: 0 },
        103: { stale: 1, blocked: 2 },
        104: { stale: 0, blocked: 1 },
        105: { stale: 2, blocked: 0 },
        106: { stale: 1, blocked: 0 },
      }
      const body: BoardAttentionCounts = {
        computed_at: CLOCK.toISOString(),
        results: (q.get('ids') ?? '').split(',').map(Number).filter((id) => counts[id]).map((id) => ({ board: id, ...counts[id] })),
      }
      return json(route, body)
    }
    if (p === '/api/v1/boards/flows/') {
      const body: BoardFlows = { links: [{ upstream: PIPELINE_ID, downstream: BOARD_ID }] }
      return json(route, body)
    }
    // My view (#2705): none. The empty default would draw the My view load error on every board shot.
    if (/^\/api\/v1\/boards\/\d+\/lane-view\/$/.test(p)) return json(route, { view: null, board_order_change: null })
    if (p === `/api/v1/boards/${BOARD_ID}/full/`) return json(route, BOARD_FULL)
    if (p === `/api/v1/boards/${BOARD_ID}/`) return json(route, BOARDS[0])
    if (p === `/api/v1/boards/${BOARD_ID}/saved-filters/`) return json(route, [])
    if (p === `/api/v1/boards/${BOARD_ID}/cards/`) return json(route, CARDS)
    if (p === `/api/v1/boards/${BOARD_ID}/labels/`) return json(route, BOARD_FULL.labels)

    // Analytics on the onboarding board: one overview request feeds every chart (#2426).
    if (p === `/api/v1/boards/${BOARD_ID}/metrics/overview/`) return json(route, FLOW_OVERVIEW)
    if (p === `/api/v1/boards/${BOARD_ID}/metrics/parents/`) return json(route, FLOW_PARENTS)

    // The account pipeline: opportunities whose execution is on the onboarding board.
    if (p === `/api/v1/boards/${PIPELINE_ID}/full/`) return json(route, PIPELINE_FULL)
    if (p === `/api/v1/boards/${PIPELINE_ID}/`) return json(route, BOARDS.find((b) => b.id === PIPELINE_ID))
    if (p === `/api/v1/boards/${PIPELINE_ID}/saved-filters/`) return json(route, [])
    if (p === `/api/v1/boards/${PIPELINE_ID}/cards/`) return json(route, OPPORTUNITIES)
    if (p === `/api/v1/boards/${PIPELINE_ID}/labels/`) return json(route, PIPELINE_FULL.labels)
    if (p === `/api/v1/boards/${PIPELINE_ID}/children-view/`) {
      // A lane link asks for one lane's rows; the lane totals are the whole board's either way.
      const laneId = q.get('lane')
      const rows = laneId ? PIPELINE_CHILDREN_VIEW.rows.filter((r) => r.swimlane_id === Number(laneId)) : PIPELINE_CHILDREN_VIEW.rows
      return json(route, { ...PIPELINE_CHILDREN_VIEW, rows })
    }

    // Card detail drawer
    const card = new RegExp(`^/api/v1/boards/${BOARD_ID}/cards/${DETAIL_CARD.id}/([\\w-]+)/$`).exec(p)
    if (card) {
      switch (card[1]) {
        case 'timeline': {
          // The drawer asks for moves only by default (event_types=move); honor the
          // filter so the shot shows the column-to-column history.
          const types = q.get('event_types')?.split(',')
          const results = types ? TIMELINE.filter((e) => types.includes(e.kind === 'move' ? 'move' : e.event_type)) : TIMELINE
          return json(route, { count: results.length, next: null, previous: null, results })
        }
        case 'stage-history':
          return json(route, { segments: [], blocked_spans: [] })
        case 'comments':
          return json(route, COMMENTS)
        case 'checklist':
          return json(route, CHECKLIST)
        default:
          return emptyFallback(route)
      }
    }

    // Groups
    if (p === '/api/v1/groups/') {
      return json(route, page_(q.get('starred') === 'true' ? GROUPS.filter((g) => g.is_starred) : GROUPS))
    }
    const group = /^\/api\/v1\/groups\/(\d+)\/(\w[\w-]*)?(?:\/paged)?\/?$/.exec(p)
    if (group) {
      const g = GROUPS.find((x) => x.id === Number(group[1]))
      if (!g) return json(route, { detail: 'Not found.' }, 404)
      switch (group[2]) {
        case undefined:
          return json(route, g)
        case 'members':
          return json(route, GROUP_MEMBERS)
        case 'subgroups':
          return json(route, GROUPS.filter((x) => x.parent === g.id))
        case 'boards':
          return json(route, BOARDS.filter((b) => b.group === g.id))
        case 'descendant-boards': {
          const rows = BOARDS.filter((b) => b.group !== null)
          return json(route, { count: rows.length, offset: 0, page_size: 50, results: rows })
        }
        case 'labels':
          return json(route, g.shared_labels)
        default:
          return emptyFallback(route)
      }
    }

    // Admin
    if (p === '/api/v1/admin/settings/') return json(route, SITE_SETTINGS)
    if (p === '/api/v1/admin/users/') {
      return json(route, { count: ADMIN_USERS.length, offset: 0, page_size: 50, results: ADMIN_USERS })
    }
    if (p === '/api/v1/admin/invite-links/') return json(route, ADMIN_INVITE_LINKS)
    if (p === '/api/v1/admin/email-settings/') return json(route, EMAIL_SETTINGS)
    if (p === '/api/v1/admin/board-invite-links/') {
      return json(route, { count: 0, offset: 0, page_size: 50, results: [] })
    }

    return emptyFallback(route)
  })

  // Boards open a WebSocket; answer the handshake so the board never shows "disconnected".
  await page.routeWebSocket('**/ws/**', (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
  })
}

async function setup(page: Page): Promise<void> {
  // Pin the wall-clock before any navigation so relative copy ("2 days ago"), due-date
  // chips, and staleness all resolve identically on every run. setFixedTime keeps
  // timers running, so the app still settles normally.
  await page.clock.setFixedTime(CLOCK)
  await mockApi(page)
}

/** Take the shot at `OUT_DIR/visiban-<name>.png`, with animations frozen. */
async function shoot(page: Page, name: string): Promise<void> {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  // Let web fonts and layout finish before freezing the frame.
  await page.evaluate(() => document.fonts.ready)
  await page.screenshot({
    path: path.join(OUT_DIR, `visiban-${name}.png`),
    fullPage: false,
    animations: 'disabled',
    caret: 'hide',
  })
}

/**
 * Was: collapse the sidebar so wide views show every column. Since #2473
 * there is no sidebar (navigation is an on-demand drawer), so this is a no-op
 * kept for the call sites.
 */
async function collapseSidebar(_page: Page): Promise<void> {}

test.describe('Marketing snapshots', () => {
  test.beforeEach(async ({ page }) => {
    await setup(page)
  })

  test('01 — Dashboard', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'Your groups' })).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('Partner Launch Tracker').first()).toBeVisible()
    await shoot(page, '01-dashboard')
  })

  test('02 — Board', async ({ page }) => {
    await collapseSidebar(page)
    await page.goto(`/boards/${BOARD_ID}`)
    await expect(page.getByText('SSO and SCIM provisioning').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('Fabrikam Health').first()).toBeVisible()
    await shoot(page, '02-board')
  })

  test('03 — Card detail with activity', async ({ page }) => {
    // ?card=<id> is the notification deep link: BoardView opens the drawer for it.
    await page.goto(`/boards/${BOARD_ID}?card=${DETAIL_CARD.id}`)
    await expect(page.getByRole('tab', { name: /^comments and history/i })).toBeVisible({ timeout: 15_000 })
    await page.getByRole('tab', { name: /^comments and history/i }).click()
    await expect(page.getByText('Created in Intake')).toBeVisible({ timeout: 10_000 })
    await shoot(page, '03-card-detail')
  })

  test('04 — Group settings', async ({ page }) => {
    await page.goto('/groups/1?tab=settings')
    await expect(page.getByRole('heading', { name: 'Client Delivery' }).first()).toBeVisible({ timeout: 15_000 })
    // Group settings shows one section per view (#2478); with no `section` it opens Members.
    await expect(page.getByText('Manage who has access to this group and their roles.')).toBeVisible()
    await shoot(page, '04-group-settings')
  })

  test('05 — Share board page', async ({ page }) => {
    // The anonymous, read-only page a customer sees from a share link.
    await page.goto(`/share/${SHARE_TOKEN}`)
    await expect(page.getByTestId('share-board-page')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('Northwind Traders').first()).toBeVisible()
    await shoot(page, '05-share-board')
  })

  test('06 — Admin', async ({ page }) => {
    await page.goto('/admin')
    await page.getByRole('button', { name: /^Users/ }).click()
    await expect(page.getByText('elena.sokolova@meridiancloud.example')).toBeVisible({ timeout: 15_000 })
    await shoot(page, '06-admin')
  })

  test('07 — Account pipeline: opportunities by account, with execution progress', async ({ page }) => {
    await page.goto(`/boards/${PIPELINE_ID}`)
    await expect(page.getByText('Patient platform modernization').first()).toBeVisible({ timeout: 15_000 })
    await expect(page.getByText('Adventure Works').first()).toBeVisible()
    await shoot(page, '07-account-pipeline')
  })

  test('08 — Account pipeline in Children mode: execution work under each opportunity', async ({ page }) => {
    await page.goto(`/boards/${PIPELINE_ID}?layout=children`)
    const mode = page.getByTestId('children-mode')
    await expect(mode).toBeVisible({ timeout: 15_000 })
    await expect(mode.getByText('Warehouse data migration').first()).toBeVisible()
    await shoot(page, '08-opportunity-execution')
  })

  /** The onboarding board's Analytics tab, its scroll box scrolled so `target` is at the top. */
  async function analyticsAt(page: Page, target: ((p: Page) => Locator) | null): Promise<void> {
    await page.goto(`/boards/${BOARD_ID}?view=analytics`)
    await expect(page.getByTestId('analytics-bottleneck')).toBeVisible({ timeout: 15_000 })
    await expect(page.getByTestId('flow-wip-age')).toBeVisible()
    if (target) {
      // Scroll only the nearest scroll box: scrollIntoView would also shift the overflow-hidden
      // app shell and leave an empty band at the bottom of the shot.
      await target(page).evaluate((el) => {
        let box = el.parentElement
        while (box && !(box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))) {
          box = box.parentElement
        }
        if (box) box.scrollTop += el.getBoundingClientRect().top - box.getBoundingClientRect().top - 16
      })
    }
  }

  test('09 — Analytics: bottleneck and headline numbers', async ({ page }) => {
    await analyticsAt(page, null)
    await shoot(page, '09-analytics-overview')
  })

  test('10 — Analytics: how work flows, where it queues', async ({ page }) => {
    await analyticsAt(page, (p) => p.getByRole('heading', { name: 'Where is work stuck?', level: 2 }))
    await shoot(page, '10-analytics-flow')
  })

  test('11 — Analytics: aging work and blocked work', async ({ page }) => {
    await analyticsAt(page, (p) => p.getByTestId('flow-wip-age'))
    await shoot(page, '11-analytics-aging-blocked')
  })
})
