import type { Locator, Page, Route } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM, CARD } from './fixtures/board'

// #3265: a control that reached 44px only through `max-sm:` (below 640px) stayed small on a tablet
// or a landscape phone, where the pointer is still coarse. Each such size now has a
// `[@media(pointer:coarse)]:` twin. jsdom evaluates no media query, so this runs in a real touch
// context (isMobile + hasTouch makes Chromium match `pointer: coarse`) at 768x1024 and 844x390,
// both at or above the 640px `sm` breakpoint, and once with a fine pointer at 1280 to prove the
// compact desktop size is untouched.
//
// Discrimination: the RichTextEditor and GroupDetail tests fail if their coarse-pointer twin is
// removed. The two modal-hosted tests (Fields tab pin, computed value actions) do NOT: those
// controls sit inside `ModalWrapper`, whose `MODAL_PHONE_TOUCH_TARGETS` already lifts every button
// to 44px on a coarse pointer at every width. They are regression checks of the 44px result, and
// the pairing of those two files is guarded by the vitest source pin `coarsePointerTwins3265.test.ts`.

const json = (route: Route, body: unknown, status = 200) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })

const owner = BOARD_LIST_ITEM.owner
const GROUP = {
  id: 7, name: 'Engineering', parent: null, parent_name: null, owner, description: '', member_preview: [owner], member_count: 3,
  board_count: 1, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true,
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null,
  health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  shared_labels: [], allowed_priorities: [], default_board_member_role: 'member', created_at: '2026-01-01T00:00:00Z',
  current_user_role: 'admin', current_user_role_source: null,
}

const DIMENSION = {
  id: 9, uid: 'cfuid00009', name: 'Review', field_type: 'dropdown', choices: ['Pending', 'Approved'], position: 0,
  is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {},
  created_at: '2026-01-01T00:00:00Z', is_dimension: true, show_on_card: false, choice_resolutions: {},
}
const WIDGET = {
  id: 1, uid: 'cv1', position: 0, label: 'Widget 1', aggregate: 'count', field: null, card_scope: 'all', scope_label: null,
  scope_column_ids: [], filter_mode: 'follow', placement: 'summary', group_by: 'column', group_field: null,
  show_on_share_link: false, created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
}

async function box(l: Locator) {
  await expect(l).toBeVisible({ timeout: 10_000 })
  return (await l.boundingBox())!
}
const big = (b: { width: number; height: number }) => {
  expect(b.height).toBeGreaterThanOrEqual(44)
  expect(b.width).toBeGreaterThanOrEqual(44)
}

async function openDescriptionEditor(page: Page) {
  await routeAuth(page)
  await routeBoard(page)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  const dialog = page.locator('[role="dialog"]')
  await dialog.getByText(CARD.description).click()
  // The comment composer is a rich editor too since #3268: take the description's.
  await expect(dialog.getByRole('region', { name: 'About' }).locator('div[contenteditable="true"]')).toBeVisible({ timeout: 5_000 })
  return dialog
}

async function routeGroups(page: Page) {
  await routeAuth(page)
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => json(r, { count: 1, results: [GROUP] }))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => json(r, { count: 0, next: null, previous: null, results: [] }))
  await page.route(/\/api\/v1\/groups\/\d+\/$/, (r) => json(r, GROUP))
  await page.route(/\/api\/v1\/groups\/\d+\/members\/$/, (r) => json(r, []))
  await page.route(/\/api\/v1\/groups\/\d+\/members\/paged\/(\?.*)?$/, (r) => json(r, { count: 0, offset: 0, page_size: 50, results: [] }))
  await page.route(/\/api\/v1\/groups\/\d+\/subgroups\/$/, (r) => json(r, []))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => json(r, []))
}

async function openFieldsTab(page: Page) {
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, custom_field_definitions: [DIMENSION] } as unknown as typeof BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: /^Card fields/ }).click()
}

async function openSummaryWidgets(page: Page) {
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, current_user_role: 'admin' } as unknown as typeof BOARD_FULL)
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/summary/`), (r) => json(r, { swimlanes: [], extension_panels: [] }))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/results/`), (r) => json(r, []))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/computed-values/(\\?.*)?$`), (r) => json(r, [WIDGET]))
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
  await page.keyboard.press('Control+,')
  await page.getByRole('tab', { name: /^Summary widgets/ }).click()
}

for (const vp of [{ width: 768, height: 1024 }, { width: 844, height: 390 }]) {
  test.describe(`coarse pointer ${vp.width}x${vp.height} (#3265)`, () => {
    test.use({ viewport: vp, hasTouch: true, isMobile: true })

    test('the context is a coarse pointer wider than the sm breakpoint', async ({ page }) => {
      await routeAuth(page)
      await page.goto('/')
      // Without this every assertion below could pass against a fine-pointer or phone layout.
      expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
      expect(await page.evaluate(() => matchMedia('(min-width: 640px)').matches)).toBe(true)
    })

    test('RichTextEditor toolbar buttons and the text color panel are 44px', async ({ page }) => {
      const dialog = await openDescriptionEditor(page)
      big(await box(dialog.getByRole('button', { name: 'Bold (Ctrl+B)' })))
      await dialog.getByRole('button', { name: 'Text color' }).click()
      big(await box(dialog.getByRole('button', { name: 'Text color Custom' })))
      const swatches = dialog.getByRole('button', { name: /^Text color (?!Custom$)\S/ })
      const count = await swatches.count()
      expect(count).toBeGreaterThan(1)
      const boxes: { x: number; y: number; width: number; height: number }[] = []
      for (let i = 0; i < count; i++) {
        const b = (await swatches.nth(i).boundingBox())!
        big(b)
        boxes.push(b)
      }
      boxes.push((await dialog.getByRole('button', { name: 'Text color Custom' }).boundingBox())!)
      // Wide enough for 5 swatches per row: 2 rows, not a tall column the sheet footer covers.
      const panel = swatches.first().locator('xpath=..')
      const pb = (await panel.boundingBox())!
      expect(pb.height, 'text color panel height').toBeLessThanOrEqual(130)
      expect(pb.x).toBeGreaterThanOrEqual(0)
      expect(pb.x + pb.width).toBeLessThanOrEqual(vp.width)
      const all = [...(await swatches.all()), dialog.getByRole('button', { name: 'Text color Custom' })]
      for (const [i, sw] of all.entries()) {
        await sw.scrollIntoViewIfNeeded()
        // The sheet scrolls under a sticky footer that the viewport check ignores: bring the
        // swatch into the scroll area itself, as a user's swipe would.
        const hit = await sw.evaluate((el) => {
          let sc: HTMLElement | null = el.parentElement
          while (sc && !/(auto|scroll)/.test(getComputedStyle(sc).overflowY)) sc = sc.parentElement
          if (sc) {
            const sr = sc.getBoundingClientRect()
            const er = el.getBoundingClientRect()
            sc.scrollTop += er.top + er.height / 2 - (sr.top + sr.height / 2)
          }
          const r = el.getBoundingClientRect()
          const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)
          return top === el || el.contains(top) || `${top?.tagName} y=${r.y} sc=${sc?.scrollTop}/${sc?.scrollHeight}/${sc?.clientHeight}`
        })
        expect(hit, `swatch ${i} is reachable`).toBe(true)
      }
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const a = boxes[i], c = boxes[j]
          const overlap = a.x < c.x + c.width && c.x < a.x + a.width && a.y < c.y + c.height && c.y < a.y + a.height
          expect(overlap, `swatch ${i} overlaps ${j}`).toBe(false)
        }
      }
    })

    test('GroupDetail star button is 44px', async ({ page }) => {
      await routeGroups(page)
      await page.goto(`/groups/${GROUP.id}`)
      big(await box(page.getByRole('button', { name: 'Star group' })))
    })

    test('regression: Board settings Fields tab pin button is 44px tall inside the modal (not a pairing proof)', async ({ page }) => {
      await openFieldsTab(page)
      const pin = await box(page.getByRole('button', { name: /^Pin Review to card face/ }))
      expect(pin.height).toBeGreaterThanOrEqual(44)
    })

    test('regression: computed value list actions are 44px inside the modal (not a pairing proof)', async ({ page }) => {
      await openSummaryWidgets(page)
      big(await box(page.getByRole('button', { name: 'Edit Widget 1' })))
    })
  })
}

test.describe('fine pointer 1280x800 keeps the compact size (#3265)', () => {
  test.use({ viewport: { width: 1280, height: 800 }, hasTouch: false, isMobile: false })

  test('toolbar, star and list action stay below 44px', async ({ page }) => {
    const dialog = await openDescriptionEditor(page)
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(false)
    expect((await box(dialog.getByRole('button', { name: 'Bold (Ctrl+B)' }))).height).toBeLessThan(44)
    await routeGroups(page)
    await page.goto(`/groups/${GROUP.id}`)
    expect((await box(page.getByRole('button', { name: 'Star group' }))).height).toBeLessThan(44)
    await openSummaryWidgets(page)
    expect((await box(page.getByRole('button', { name: 'Edit Widget 1' }))).height).toBeLessThan(44)
  })
})

test.describe('computed value list Add button at 390px (#3042)', () => {
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true, isMobile: true })

  test('is 44px in Summary widgets and Swimlane values', async ({ page }) => {
    await openSummaryWidgets(page)
    for (const [tab, name] of [[/^Summary widgets/, 'Add widget'], [/^Swimlane values/, 'Add value']] as const) {
      // The section is picked at the tablet width; the phone layout keeps it open.
      await page.setViewportSize({ width: 768, height: 1024 })
      await page.getByRole('tab', { name: tab }).click()
      await page.setViewportSize({ width: 390, height: 844 })
      const add = await box(page.getByRole('button', { name }))
      expect(add.height).toBeGreaterThanOrEqual(44)
      expect(add.x + add.width).toBeLessThanOrEqual(390)
    }
  })
})
