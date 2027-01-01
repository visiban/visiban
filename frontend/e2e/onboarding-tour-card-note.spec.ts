import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SITE_CONFIG, USER } from './fixtures/board'

// #3183: the onboarding tour opens a card and points at its comment box, at every card sheet placement
// (anchored beside the card, docked, full screen on a phone), and leaves no card open behind it.

async function setUp(page: Page, role: 'member' | 'viewer' = 'member') {
  await routeAuth(page)
  // Registered after routeAuth, so these win: a user who has not seen the tour yet.
  const fresh = { ...USER, has_completed_tour: false }
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fresh) }))
  const completions: unknown[] = []
  await page.route('**/api/v1/auth/me/', (route) => {
    if (route.request().method() === 'PATCH') completions.push(route.request().postDataJSON())
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...fresh, has_completed_tour: route.request().method() === 'PATCH' }) })
  })
  await routeBoard(page, { ...BOARD_FULL, current_user_role: role } as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/**`, (route) => {
    const url = new URL(route.request().url())
    if (url.pathname.includes('/timeline/')) {
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, previous: null, results: [] }) })
    }
    if (url.pathname.endsWith(`/cards/${CARD.id}/`)) return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CARD) })
    if (url.pathname.endsWith('/stage-history/')) return route.fallback()
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([]) })
  })
  return completions
}

const tooltip = (page: Page) => page.getByTestId('tour-tooltip')

/**
 * Presses Next until the "Open a card" step is up (a step whose target is hidden at this size is skipped). Each
 * press waits for the step counter to move, so a tooltip still being measured is never pressed past.
 */
async function toCardStep(page: Page) {
  const counter = tooltip(page).getByText(/^Step \d+ of \d+$/)
  for (let i = 0; i < 8; i++) {
    await expect(counter).toBeVisible()
    if (await page.getByRole('heading', { name: 'Open a card' }).isVisible()) return
    const before = await counter.textContent()
    await tooltip(page).getByRole('button', { name: 'Next' }).click()
    await expect(counter).not.toHaveText(before ?? '')
  }
  await expect(page.getByRole('heading', { name: 'Open a card' })).toBeVisible()
}

const SIZES = [
  { name: 'anchored', width: 1600, height: 900 },
  { name: 'docked', width: 1024, height: 768 },
  { name: 'phone', width: 390, height: 844 },
] as const

for (const size of SIZES) {
  test.describe(`onboarding tour — open a card and add a note, ${size.name} (#3183)`, () => {
    test.use({ viewport: { width: size.width, height: size.height } })

    test('Open card shows the comment box, Next closes the card, and the remembered tab is untouched', async ({ page }) => {
      await setUp(page)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(tooltip(page)).toBeVisible({ timeout: 10_000 })
      await toCardStep(page)

      await tooltip(page).getByRole('button', { name: 'Open card' }).click()
      const sheet = page.getByTestId('card-detail-dialog')
      await expect(sheet).toBeVisible()
      await expect(sheet.getByRole('tab', { name: /^Comments and history/ })).toHaveAttribute('aria-selected', 'true')
      await expect(page.getByRole('heading', { name: 'Add a comment' })).toBeVisible()
      // Focus comes back to the tour from the sheet's Close button.
      await expect(tooltip(page).getByRole('button', { name: 'Next' })).toBeFocused()

      // The tooltip never covers the comment box it points at.
      const box = await sheet.locator('[data-tour-step="comment-composer"]').boundingBox()
      const tip = await tooltip(page).boundingBox()
      expect(box && tip).toBeTruthy()
      const overlaps = tip!.x < box!.x + box!.width && tip!.x + tip!.width > box!.x && tip!.y < box!.y + box!.height && tip!.y + tip!.height > box!.y
      expect(overlaps).toBe(false)

      await tooltip(page).getByRole('button', { name: 'Next' }).click()
      await expect(sheet).toBeHidden()
      // #975: Filter to focus follows Add a comment, one before the last step, and the counter has no gap. On a desktop
      // this board has no empty cell, so there is no Add a card step; a phone keeps Add a card (its lane's + Add card)
      // but has no Swimlanes step. Either way, 7 steps.
      await expect(page.getByRole('heading', { name: 'Filter to focus' })).toBeVisible()
      await expect(tooltip(page).getByText(/^Step 6 of 7$/)).toBeVisible()

      // After the tour, a card opened by hand opens on the tab the user had, not on the tour's.
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('onboarding-tour')).toBeHidden()
      await page.locator(`[data-tour-step="card"][data-card-id="${CARD.id}"]`).first().click()
      await expect(page.getByTestId('card-detail-dialog').getByRole('tab', { name: 'Card' })).toHaveAttribute('aria-selected', 'true')
    })

    test('one Escape on Add a comment ends the tour and closes the card it opened', async ({ page }) => {
      const completions = await setUp(page)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      await expect(tooltip(page)).toBeVisible({ timeout: 10_000 })
      await toCardStep(page)
      await tooltip(page).getByRole('button', { name: 'Open card' }).click()
      await expect(page.getByRole('heading', { name: 'Add a comment' })).toBeVisible()
      await page.keyboard.press('Escape')
      await expect(page.getByTestId('onboarding-tour')).toBeHidden()
      await expect(page.getByTestId('card-detail-dialog')).toBeHidden()
      await expect.poll(() => completions).toEqual([{ has_completed_tour: true }])
    })
  })
}

test.describe('onboarding tour — a card link opened signed out, phone (#3676)', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true })

  test('after the first sign-in the card shows with no tour over it; closing it starts the tour', async ({ page }) => {
    const completions = await setUp(page)
    const fresh = { ...USER, has_completed_tour: false }
    let signedIn = false
    // Registered after setUp, so these win.
    await page.route('**/api/v1/auth/user/', (route) =>
      signedIn ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(fresh) }) : route.fulfill({ status: 401 }),
    )
    await page.route('**/api/v1/auth/login/', (route) => {
      signedIn = true
      return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ key: 'fake-session-key' }) })
    })

    await page.goto(`/boards/${BOARD_FULL.id}?card=${CARD.id}`)
    await page.getByLabel('Username or email', { exact: true }).fill('testuser')
    await page.getByLabel('Password', { exact: true }).fill('testpass123')
    await page.getByRole('button', { name: 'Sign in' }).click()

    const sheet = page.getByTestId('card-detail-dialog')
    await expect(sheet).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('onboarding-tour')).toHaveCount(0)

    await sheet.getByRole('button', { name: 'Close', exact: true }).tap()
    await expect(sheet).toBeHidden()
    await expect(tooltip(page)).toBeVisible()
    expect(completions).toEqual([])
  })
})

test.describe('onboarding tour — viewer (#3183)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('a viewer is told how to open a card, but nothing opens and there is no comment step', async ({ page }) => {
    await setUp(page, 'viewer')
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(tooltip(page)).toBeVisible({ timeout: 10_000 })
    await toCardStep(page)
    // #975: a viewer has no Add a card step, so the card is step 4 of 6.
    await expect(tooltip(page).getByText(/^Step 4 of 6$/)).toBeVisible()
    await tooltip(page).getByRole('button', { name: 'Next' }).click()
    await expect(page.getByRole('heading', { name: 'Filter to focus' })).toBeVisible()
    await expect(page.getByTestId('card-detail-dialog')).toBeHidden()
  })
})

test.describe('onboarding tour — a card the user opened, and the demo (#3183)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('a card opened from a link holds the tour until it is closed (#3676)', async ({ page }) => {
    const completions = await setUp(page)
    await page.goto(`/boards/${BOARD_FULL.id}?card=${CARD.id}`)
    const sheet = page.getByTestId('card-detail-dialog')
    await expect(sheet).toBeVisible({ timeout: 10_000 })
    await expect(page.getByTestId('onboarding-tour')).toHaveCount(0)
    // Escape is the card's, not the held tour's: nothing is marked as seen.
    await page.keyboard.press('Escape')
    await expect(sheet).toBeHidden()
    await expect(tooltip(page)).toBeVisible()
    await expect(tooltip(page).getByRole('button', { name: 'Next' })).toBeFocused()
    expect(completions).toEqual([])
  })

  test('on the demo, which refuses comments, the tour has no comment step and opens nothing', async ({ page }) => {
    // #975: a member on the demo still adds cards, but this board has no empty cell, so there is no Add a card step:
    // the card is step 4 of 6.
    await setUp(page)
    await page.route('**/api/v1/auth/site-config/', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...SITE_CONFIG, demo_mode: true }) }),
    )
    await page.goto(`/boards/${BOARD_FULL.id}`)
    await expect(tooltip(page)).toBeVisible({ timeout: 10_000 })
    await toCardStep(page)
    await expect(tooltip(page).getByText(/^Step 4 of 6$/)).toBeVisible()
    await expect(tooltip(page).getByText(/^After the tour, click any card/)).toBeVisible()
    await tooltip(page).getByRole('button', { name: 'Next' }).click()
    await expect(page.getByRole('heading', { name: 'Filter to focus' })).toBeVisible()
    await expect(page.getByTestId('card-detail-dialog')).toBeHidden()
  })
})
