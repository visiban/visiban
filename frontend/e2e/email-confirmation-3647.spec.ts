import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Locator, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { AUTH_PROVIDERS, BOARD_USER, SITE_CONFIG } from './fixtures/board'

// #3647: the email confirmation card in Site admin and the signed-out confirmation screens, measured
// in a real browser because jsdom has no layout (sideways overflow, 44px targets, contrast).

// 60 characters with no place to break, the longest that has to wrap inside every surface.
const LONG = 'bartholomew.featheringstonehaugh.worthington@meridian.example'.slice(-60)

const SETTINGS = {
  registration_mode: 'open', uploads_enabled: true, maintenance_mode: false, maintenance_message: '',
  maintenance_scheduled_start_at: null, maintenance_expected_end_at: null,
  pat_max_lifetime_days: null, pat_default_lifetime_days: null, docs_base_url: null,
  require_email_confirmation: false, email_confirmation_mode: 'optional', email_confirmation_source: 'default',
}
const STATUS = {
  own_email_confirmed: false, mail_available: true, link_requested: true, unconfirmed_active_users: 12,
  unconfirmed_site_admins: 2, active_users_without_email: 1, blocked_reason: 'own_email_unconfirmed' as string | null,
}
const READY = { ...STATUS, own_email_confirmed: true, link_requested: false, blocked_reason: null }

async function openAdminCard(page: Page, status: typeof STATUS): Promise<Locator> {
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ json: { ...BOARD_USER, email: LONG, is_site_admin: true } }))
  await page.route('**/api/v1/admin/**', (route) => route.fulfill({ json: { count: 0, offset: 0, page_size: 50, results: [] } }))
  await page.route('**/api/v1/admin/settings/', (route) => route.fulfill({ json: SETTINGS }))
  await page.route('**/api/v1/admin/settings/email-confirmation/', (route) => route.fulfill({ json: status }))
  await page.goto('/admin?tab=general')
  const card = page.getByRole('region', { name: 'Email confirmation' })
  await expect(card.getByRole('switch', { name: 'Require email confirmation' })).toBeVisible()
  await card.scrollIntoViewIfNeeded()
  return card
}

async function routeSignedOut(page: Page) {
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill({ status: 401 }))
  await page.route('**/api/v1/auth/site-config/', (route) => route.fulfill({ json: { ...SITE_CONFIG, registration_open: true, registration_mode: 'open' } }))
  await page.route('**/api/v1/auth/providers/', (route) => route.fulfill({ json: AUTH_PROVIDERS }))
  await page.route('**/api/v1/version/', (route) => route.fulfill({ json: { version: '1.3.0' } }))
}

/** Nothing inside `box` is wider than it, and it stays inside the viewport. */
async function expectNoSideways(page: Page, box: Locator) {
  const width = page.viewportSize()!.width
  const outside = await box.evaluate((root, vw) => {
    const edge = root.getBoundingClientRect()
    return [root, ...Array.from(root.querySelectorAll('*'))]
      .filter((el) => !el.closest('.sr-only'))
      .filter((el) => { const b = el.getBoundingClientRect(); return b.width > 1 && (b.right > Math.min(edge.right, vw) + 0.5 || b.left < Math.max(edge.left, 0) - 0.5) })
      .map((el) => `${el.tagName}: ${el.textContent?.slice(0, 40)}`)
  }, width)
  expect(outside).toEqual([])
}

async function expectTouchTargets(box: Locator) {
  const controls = box.locator('button, input')
  for (const control of await controls.all()) {
    const b = (await control.boundingBox())!
    expect(b.height, await control.innerText()).toBeGreaterThanOrEqual(44)
    expect(b.width, await control.innerText()).toBeGreaterThanOrEqual(44)
  }
}

async function expectAxeClean(page: Page, selector: string) {
  const { violations } = await new AxeBuilder({ page })
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']).include(selector).analyze()
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

const SIZES = [
  { width: 320, height: 640, touch: false },
  { width: 390, height: 844, touch: true },
  { width: 768, height: 1024, touch: false },
  { width: 1280, height: 900, touch: false },
]

for (const { width, height, touch } of SIZES) {
  for (const theme of ['light', 'dark'] as const) {
    test.describe(`${width}px${touch ? ' touch' : ''}, ${theme}`, () => {
      test.use({ viewport: { width, height }, hasTouch: touch, isMobile: touch })
      test.beforeEach(async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
      })
      const small = width < 640

      test('the Site admin card fits a long address', async ({ page }, testInfo) => {
        const card = await openAdminCard(page, STATUS)
        await expect(card).toContainText(`We sent a link to ${LONG}. Opening it turns this on.`)
        await expect(card.getByRole('switch')).toHaveAttribute('aria-disabled', 'true')
        await expectNoSideways(page, card)
        if (small) await expectTouchTargets(card)
        await expectAxeClean(page, 'section:has(#require-email-confirmation-switch)')
        await testInfo.attach('card', { body: await card.screenshot(), contentType: 'image/png' })
      })

      test('the open confirm fits and both answers can be reached', async ({ page }, testInfo) => {
        const card = await openAdminCard(page, READY)
        await card.getByRole('switch').click()
        const confirm = card.getByRole('group', { name: 'Turn on confirmation' })
        await expect(confirm).toContainText("12 active people haven't confirmed yet.")
        await expect(confirm.getByRole('button', { name: 'Cancel' })).toBeFocused()
        await expectNoSideways(page, card)
        if (small) await expectTouchTargets(card)
        for (const name of ['Cancel', 'Turn on confirmation']) {
          const button = confirm.getByRole('button', { name })
          await button.scrollIntoViewIfNeeded()
          await expect(button).toBeInViewport({ ratio: 1 })
          await button.click({ trial: true })
        }
        await expectAxeClean(page, 'section:has(#require-email-confirmation-switch)')
        await testInfo.attach('confirm', { body: await card.screenshot(), contentType: 'image/png' })
        await page.keyboard.press('Escape')
        await expect(confirm).toHaveCount(0)
        await expect(card.getByRole('switch')).toBeFocused()
      })

      test('Check your email fits a long address', async ({ page }, testInfo) => {
        await routeSignedOut(page)
        await page.route('**/api/v1/auth/registration/', (route) =>
          route.fulfill({ status: 201, json: { detail: 'Verification e-mail sent.', code: 'email_unverified' } }))
        await page.goto('/')
        await page.getByRole('button', { name: 'Create account' }).click()
        await page.getByLabel('Email address').fill(LONG)
        await page.getByLabel('Password', { exact: true }).fill('Sup3rS3cr3t!xyz')
        await page.getByLabel('Confirm password').fill('Sup3rS3cr3t!xyz')
        await page.getByRole('button', { name: 'Create account' }).click()
        await expect(page.getByRole('heading', { name: 'Check your email' })).toBeFocused()
        const card = page.getByTestId('check-email-card')
        await expect(card).toContainText(LONG)
        await expectNoSideways(page, card)
        if (small) await expectTouchTargets(card)
        await expectAxeClean(page, '[data-testid="login-page"]')
        await testInfo.attach('check-email', { body: await page.screenshot(), contentType: 'image/png' })
      })

      test('an expired link sends a new one from the page', async ({ page }, testInfo) => {
        await routeSignedOut(page)
        await page.route('**/api/v1/auth/registration/verify-email/', (route) => route.fulfill({ status: 404, json: { detail: 'Not found.' } }))
        await page.route('**/api/v1/auth/registration/resend-email/', (route) => route.fulfill({ json: { detail: 'ok' } }))
        await page.goto('/confirm-email/Mg:1uABcd-spent')
        await expect(page.getByRole('heading', { name: 'Link expired or invalid' })).toBeFocused()
        const frame = page.getByTestId('confirm-email-page')
        await expectNoSideways(page, frame)
        if (small) await expectTouchTargets(frame)
        await expectAxeClean(page, '[data-testid="confirm-email-page"]')
        await page.getByLabel('Email address').fill(LONG)
        await page.getByRole('button', { name: 'Send a new link' }).click()
        await expect(frame.getByRole('status')).toHaveText('If that address is waiting to be confirmed, a new link is on its way.')
        await expect(page.getByRole('button', { name: 'Send a new link' })).toBeFocused()
        await expectNoSideways(page, frame)
        await expectAxeClean(page, '[data-testid="confirm-email-page"]')
        await testInfo.attach('expired', { body: await page.screenshot(), contentType: 'image/png' })
      })
    })
  }
}
