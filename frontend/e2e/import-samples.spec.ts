import { readFileSync } from 'node:fs'
import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM } from './fixtures/board'

// "Start from a sample" gallery in the Import Board modal (#1452). Every API
// call is mocked.
// The real gallery, from the manifest the endpoint serves.
const SAMPLES = (JSON.parse(readFileSync(new URL('../../backend/boards/sample_boards/manifest.json', import.meta.url), 'utf8')) as {
  id: string; title: string; description: string; swimlane_theme: string; card_count: number; includes: string[]
  order: number; schema_version: number; date_anchor: string; bundle: { child: string } | null
}[]).map(({ id, title, description, swimlane_theme, card_count, includes, order, schema_version, date_anchor, bundle }) => ({
  id, title, description, swimlane_theme, card_count, includes, order, schema_version, date_anchor, child_sample_id: bundle?.child ?? null,
}))
const json = (body: unknown, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(body) })
const PARENT = 'Sales Territory (Overlay)'
const CHILD = 'Customer Implementation'
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']

const SAMPLE_JSON = JSON.stringify({ schema_version: 2, name: 'Sales Territory (Overlay)' })

async function routeSamples(page: Page) {
  await routeAuth(page)
  await routeBoard(page)
  await page.route('**/api/v1/boards/samples/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(SAMPLES) }),
  )
  await page.route('**/api/v1/boards/samples/*/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: SAMPLE_JSON }),
  )
  await page.route('**/api/v1/boards/samples/*/bundle/', (route) => route.fulfill(json({ bundle: 'visiban-group' })))
}

async function openImport(page: Page) {
  await page.goto('/')
  await page.getByRole('button', { name: 'Import', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Start from a sample' })).toBeVisible()
}

test.describe('import board — sample gallery', () => {
  test('on a 768px-tall laptop screen the collapsed gallery still shows the dropzone without scrolling', async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 768 })
    await routeSamples(page)
    await openImport(page)
    const dialog = page.getByRole('dialog')

    // Two of the first four cards say so, on a line they already had (#3507).
    await expect(dialog.getByText(/· 2 linked boards/)).toHaveCount(2)
    await expect(page.getByText('Show all 22 samples')).toBeVisible()
    await expect(dialog.getByRole('button', { name: /Click to select a \.json, \.csv or \.zip file/ })).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('button', { name: 'Import', exact: true })).toBeInViewport({ ratio: 1 })
    await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeInViewport({ ratio: 1 })

    // 640px wide panel that fits the viewport; the body scrolls, not the page.
    const panel = await dialog.boundingBox()
    expect(panel?.width).toBeLessThanOrEqual(640)
    expect(panel?.width).toBeGreaterThan(600)
    expect(panel!.y + panel!.height).toBeLessThanOrEqual(768)
  })

  test('shows four samples in two columns, and three in one column below 560px', async ({ page }) => {
    await routeSamples(page)
    await openImport(page)
    await expect(page.getByRole('heading', { level: 4 })).toHaveCount(4)
    const [a, b] = [
      await page.getByRole('heading', { name: 'Sales Territory (Overlay)' }).boundingBox(),
      await page.getByRole('heading', { name: 'Software Development' }).boundingBox(),
    ]
    expect(Math.abs(a!.y - b!.y)).toBeLessThan(4) // same row

    await page.setViewportSize({ width: 480, height: 800 })
    await expect(page.getByRole('heading', { level: 4 })).toHaveCount(3)
    const [c, d] = [
      await page.getByRole('heading', { name: 'Sales Territory (Overlay)' }).boundingBox(),
      await page.getByRole('heading', { name: 'Software Development' }).boundingBox(),
    ]
    expect(c!.y).toBeGreaterThan(d!.y + 20) // stacked
    // The sheet never overflows the viewport sideways.
    const dialog = await page.getByRole('dialog').boundingBox()
    expect(dialog!.x).toBeGreaterThanOrEqual(0)
    expect(dialog!.x + dialog!.width).toBeLessThanOrEqual(480)
  })

  test('a sample imports in two clicks with the date anchor', async ({ page }) => {
    await routeSamples(page)
    let importBody = ''
    await page.route('**/api/v1/boards/import/', async (route) => {
      importBody = route.request().postData() ?? ''
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({ ...BOARD_FULL, import_summary: { skipped: {}, options_applied: { shift_dates_from: '2026-03-15' } } }),
      })
    })
    await openImport(page)

    await page.getByRole('button', { name: 'Use this sample: Team Board' }).click()
    await expect(page.getByText(/From sample:/)).toBeVisible()
    await expect(page.getByRole('checkbox', { name: 'Cards' })).toBeFocused()
    await page.getByRole('dialog').getByRole('button', { name: 'Import', exact: true }).click()

    await expect(page).toHaveURL(new RegExp(`/boards/${BOARD_FULL.id}$`))
    expect(importBody).toContain('simple_kanban.json')
    expect(importBody).toContain('shift_dates_from')
    expect(importBody).toContain('2026-03-15')
  })

  test('clicking anywhere on a card selects it, not just the button', async ({ page }) => {
    await routeSamples(page)
    await openImport(page)
    // The button's ::after stretches over the card; click the description's centre like a pointer would.
    const box = await page.getByText(SAMPLES.find((s) => s.id === 'sales_pipeline')!.description).boundingBox()
    await page.mouse.click(box!.x + box!.width / 2, box!.y + box!.height / 2)
    await expect(page.getByText(/From sample:/)).toBeVisible()
    await expect(page.getByText('Sales Pipeline', { exact: true })).toBeVisible()
  })

  test('Escape cancels a slow load, keeps the modal open, and returns focus to the card', async ({ page }) => {
    await routeSamples(page)
    await page.route('**/api/v1/boards/samples/*/', async (route) => {
      await new Promise((r) => setTimeout(r, 4_000))
      await route.fulfill({ status: 200, contentType: 'application/json', body: SAMPLE_JSON }).catch(() => {})
    })
    await openImport(page)

    await page.getByRole('button', { name: 'Use this sample: Team Board' }).click()
    await expect(page.getByText('Loading sample…')).toBeVisible()
    await page.keyboard.press('Escape')

    await expect(page.getByText('Loading canceled.')).toBeAttached()
    await expect(page.getByRole('dialog')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Use this sample: Team Board' })).toBeFocused()
    await expect(page.getByText(/From sample:/)).toHaveCount(0)
  })

  test('a failed sample offers Try again and leaves uploading usable', async ({ page }) => {
    await routeSamples(page)
    await page.route('**/api/v1/boards/samples/*/', (route) => route.fulfill({ status: 500, body: 'boom' }))
    await openImport(page)

    await page.getByRole('button', { name: 'Use this sample: Team Board' }).click()
    // Scoped to the dialog: the shared toast region keeps an empty sr-only alert mounted (#2060).
    // The dialog keeps empty error slots mounted too (#3381), so read the alert that says something.
    await expect(page.getByRole('dialog').getByRole('alert').filter({ hasText: /\S/ })).toContainText('Couldn’t load this sample.')
    await expect(page.getByRole('button', { name: /Try again, Team Board sample/ })).toBeFocused()
    await expect(page.getByRole('button', { name: /Click to select a \.json, \.csv or \.zip file/ })).toBeEnabled()
  })

  test('shows a banner with Retry when the sample list is unavailable', async ({ page }) => {
    await routeSamples(page)
    await page.route('**/api/v1/boards/samples/', (route) => route.fulfill({ status: 503, body: 'down' }))
    await page.goto('/')
    await page.getByRole('button', { name: 'Import', exact: true }).click()

    await expect(page.getByText('Samples aren’t available right now.')).toBeVisible()
    await expect(page.getByRole('button', { name: 'Retry' })).toBeVisible()
    await expect(page.getByRole('button', { name: /Click to select a \.json, \.csv or \.zip file/ })).toBeEnabled()
  })
})

const GROUP = {
  id: 31, name: `Imported: ${PARENT} and ${CHILD}`, parent: null, parent_name: null, owner: { ...BOARD_LIST_ITEM.owner, id: 99 }, description: '',
  member_preview: [], member_count: 1, board_count: 2, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true,
  health_status: null, effective_health_status: null, health_status_source: null, health_status_changed_at: null, health_status_changed_by: null,
  health_status_note: null, health_review_days: null, health_review_due_at: null, shared_labels: [], allowed_priorities: [],
  default_board_member_role: 'member', created_at: '2026-10-01T00:00:00Z', current_user_role: 'admin', current_user_role_source: null, custom_direct_count: 0,
}

test.describe('import board: a sample with its child board (#3507)', () => {
  async function mock(page: Page) {
    await routeSamples(page)
    await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
    for (const [id, name] of [[31, GROUP.name], [11, 'Field sales']] as const) {
      await page.route(new RegExp(`/api/v1/groups/${id}/$`), (r) => r.fulfill(json({ ...GROUP, id, name })))
      await page.route(new RegExp(`/api/v1/groups/${id}/(subgroups|boards|members)/$`), (r) => r.fulfill(json([])))
    }
    const posts: { path: string; body: string }[] = []
    await page.route(/\/api\/v1\/(groups|boards)\/import\/$/, (r) => {
      const path = new URL(r.request().url()).pathname
      posts.push({ path, body: r.request().postData() ?? '' })
      return r.fulfill(path.includes('groups')
        ? json({
          group: GROUP, boards: [{ id: 88, name: PARENT }, { id: 89, name: CHILD }],
          import_summary: {
            skipped: { cards: 0, assignees: 395, parent_links: 0, default_child_boards: 0 }, links_imported: 16, warnings: [],
            notices: ['Members were not imported. Add people to the group to give them access to its boards.'],
            files: { imported: 0, skipped: 0, unsupported: 0, bytes: 0, references_skipped: 0 },
          },
        }, 201)
        : json({ ...BOARD_FULL, import_summary: { skipped: {}, options_applied: {} } }, 201))
    })
    return posts
  }

  async function pickParent(page: Page) {
    await page.getByRole('button', { name: `Use this sample: ${PARENT}` }).click()
    const box = page.getByRole('checkbox', { name: `Also import its child board, ${CHILD}` })
    await expect(box).toBeFocused()
    return box
  }

  test('both boards land in a new group, with nothing to report', async ({ page }) => {
    const posts = await mock(page)
    await openImport(page)
    await pickParent(page)
    const dialog = page.getByRole('dialog', { name: 'Import Group' })
    expect((await new AxeBuilder({ page }).include('[role="dialog"]').withTags(WCAG_TAGS).analyze()).violations).toEqual([])
    await dialog.getByRole('button', { name: 'Import group' }).click()
    await expect(page).toHaveURL(/\/groups\/31$/)
    await expect(page.getByRole('heading', { level: 2, name: GROUP.name })).toBeFocused()
    await expect(page.getByTestId('import-notice')).toHaveCount(0)
    expect(posts.map((p) => p.path)).toEqual(['/api/v1/groups/import/'])
  })

  test('unticked on a group page, only the parent is imported, into that group', async ({ page }) => {
    const posts = await mock(page)
    await page.goto('/groups/11')
    await page.getByRole('button', { name: /^Import/ }).first().click()
    const box = await pickParent(page)
    await page.keyboard.press('Space')
    await expect(box).not.toBeChecked()
    await expect(page.getByRole('group', { name: 'Include' })).toBeVisible()
    await page.getByRole('dialog', { name: 'Import Board' }).getByRole('button', { name: 'Import', exact: true }).click()
    await expect(page).toHaveURL(new RegExp(`/boards/${BOARD_FULL.id}$`))
    expect(posts.map((p) => p.path)).toEqual(['/api/v1/boards/import/'])
    expect(posts[0].body).toMatch(/name="group_id"\r\n\r\n11\r\n/)
    expect(posts[0].body).toContain('shift_dates_from')
  })

  for (const width of [320, 390, 768]) {
    test.describe(`touch at ${width}px`, () => {
      test.use({ viewport: { width, height: width === 768 ? 1024 : 740 }, hasTouch: true })

      test('the choice is in view, large enough and never wider than the dialog', async ({ page }) => {
        await mock(page)
        await openImport(page)
        await page.getByRole('button', { name: /^Show all/ }).click()
        await expect(page.getByRole('heading', { level: 4 })).toHaveCount(22)
        const fewer = page.getByRole('button', { name: /^Show fewer/ })
        expect((await fewer.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        await fewer.click()
        const toggle = page.getByRole('button', { name: /^Show all/ })
        await expect(toggle).toBeFocused()
        await expect(toggle).toBeInViewport({ ratio: 1 })

        const box = await pickParent(page)
        const dialog = page.getByRole('dialog', { name: 'Import Group' })
        await expect(dialog.getByText(/^From sample:/)).toBeInViewport({ ratio: 1 })
        await expect(box).toBeInViewport({ ratio: 1 })
        const label = dialog.locator('label', { hasText: 'Also import its child board' })
        expect((await label.boundingBox())!.height).toBeGreaterThanOrEqual(44)
        expect((await dialog.getByRole('button', { name: /^Change sample/ }).boundingBox())!.height).toBeGreaterThanOrEqual(44)
        const wide = await dialog.evaluate((el) => [el, ...Array.from(el.querySelectorAll('*'))]
          .filter((n) => n === el || /auto|scroll/.test(getComputedStyle(n).overflowX))
          .filter((n) => n.scrollWidth > n.clientWidth).map((n) => `${n.tagName}.${n.className}`))
        expect(wide).toEqual([])
      })
    })
  }
})
