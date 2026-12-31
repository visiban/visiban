import { test, expect } from './fixtures/test'
import type { Page } from '@playwright/test'
import { routeAuth } from './helpers'
import { AUTH_PROVIDERS, SITE_CONFIG, USER } from './fixtures/board'

// The Welcome step of a first sign-in with a provider (#1318).

const LONG_EMAIL = 'maximiliana.featherstonehaugh-cholmondeley.contracting@subsidiary.example-enterprises.com'
const LONG_SSO = 'NorthwindTradersInternationalSingleSignOnPortal'
const PENDING = {
  signup_id: 'sig-a', provider: 'gitlab', name: 'Maya Reyes', username: 'maya',
  email: 'maya@example.com', email_verification: 'optional',
}

interface Reply { status: number; body?: unknown }
const json = (r: Reply) => ({ status: r.status, contentType: 'application/json', body: JSON.stringify(r.body ?? {}) })

/** Signed out, with a sign-up pending. The user read answers 200 once a submit signed the browser in. */
async function mockWelcome(page: Page, { pending = {}, get, post }: { pending?: Partial<typeof PENDING>; get?: Reply; post?: Reply } = {}) {
  const state = { signedIn: false, dropped: 0, body: null as unknown }
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill(state.signedIn ? json({ status: 200, body: USER }) : { status: 401 }))
  await page.route('**/api/v1/auth/site-config/', (route) => route.fulfill(json({ status: 200, body: SITE_CONFIG })))
  await page.route('**/api/v1/auth/providers/', (route) =>
    route.fulfill(json({ status: 200, body: { ...AUTH_PROVIDERS, oidc: true, oidc_name: LONG_SSO } })))
  await page.route('**/api/v1/auth/social-signup/', (route) => {
    const method = route.request().method()
    if (method === 'GET') return route.fulfill(json(get ?? { status: 200, body: { ...PENDING, ...pending } }))
    if (method === 'DELETE') { state.dropped += 1; return route.fulfill({ status: 204 }) }
    state.body = route.request().postDataJSON()
    const reply = post ?? { status: 201, body: { status: 'signed_in' } }
    if (reply.status === 201 && (reply.body as { status: string }).status === 'signed_in') state.signedIn = true
    return route.fulfill(json(reply))
  })
  return state
}

/** Nothing scrolls sideways, and nothing is drawn past the window's edges. */
async function expectNoOverflow(page: Page) {
  const past = await page.evaluate(() => {
    const width = document.documentElement.clientWidth
    return Array.from(document.querySelectorAll('main, main *'))
      .filter((el) => !el.closest('.sr-only'))
      .filter((el) => { const r = el.getBoundingClientRect(); return r.width > 0 && (r.left < -0.5 || r.right > width + 0.5 || el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline' && el.tagName !== 'INPUT') })
      .map((el) => `${el.tagName} ${(el.textContent ?? '').slice(0, 40)}`)
  })
  expect(past).toEqual([])
}

for (const [width, height] of [[1280, 800], [390, 844], [320, 568]] as const) {
  test.describe(`Welcome page at ${width}px`, () => {
    test.use({ viewport: { width, height } })

    test('form: the 380px card on a desktop, 48px controls on a phone', async ({ page }) => {
      await mockWelcome(page, { pending: { provider: 'oidc', email: LONG_EMAIL, email_verification: 'mandatory' } })
      await page.goto('/welcome')
      await expect(page.getByRole('heading', { level: 1, name: 'Finish creating your account' })).toBeFocused()
      await expect(page.getByText(`You're signing up with ${LONG_SSO}.`)).toBeVisible()
      await expect(page).toHaveTitle(/^Welcome/)
      await expectNoOverflow(page)
      const height = async (l: ReturnType<Page['getByRole']>) => (await l.boundingBox())!.height
      const control = width < 640 ? 48 : 36
      expect(await height(page.getByLabel('Username'))).toBe(control)
      expect(await height(page.getByRole('button', { name: 'Create account' }))).toBe(control)
      const main = (await page.locator('main').boundingBox())!
      expect(main.width).toBe(width < 640 ? width : 380)
      const field = (await page.getByLabel('Username').boundingBox())!
      if (width < 640) expect([field.x, field.width]).toEqual([16, width - 32])
    })

    test('a field error, then an account in use', async ({ page }) => {
      await mockWelcome(page, { pending: { provider: 'oidc' }, post: { status: 400, body: { email: ['User is already registered with this e-mail address.'], username: ['A user with that username already exists.'] } } })
      await page.goto('/welcome')
      await page.getByRole('button', { name: 'Create account' }).click()
      await expect(page.getByLabel('Username')).toBeFocused()
      await expect(page.getByLabel('Username')).toHaveAccessibleDescription('A user with that username already exists.')
      await expectNoOverflow(page)
      await page.getByRole('button', { name: 'Sign in to that account' }).click()
      await expect(page.getByTestId('account-exists-banner')).toContainText(`we'll connect ${LONG_SSO} for next time`)
      expect(await page.getByTestId('account-exists-banner').evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    })

    test('expired', async ({ page }) => {
      await mockWelcome(page, { get: { status: 410, body: { code: 'signup_expired', detail: 'x' } } })
      await page.goto('/welcome')
      await expect(page.getByRole('heading', { name: 'This sign-up has expired' })).toBeFocused()
      await expectNoOverflow(page)
      await page.getByRole('button', { name: 'Back to sign in' }).click()
      await expect(page.getByTestId('login-page')).toBeVisible()
    })

    test('check your email, with a long address', async ({ page }) => {
      await mockWelcome(page, { pending: { provider: 'oidc', email: LONG_EMAIL }, post: { status: 201, body: { status: 'verify_email' } } })
      await page.goto('/welcome')
      await page.getByRole('button', { name: 'Create account' }).click()
      await expect(page.getByRole('heading', { name: 'Check your email' })).toBeFocused()
      await expect(page.getByText(LONG_EMAIL)).toBeVisible()
      await expect(page.getByRole('button', { name: 'Send a new link' })).toBeVisible()
      await expectNoOverflow(page)
    })
  })
}

test('creates the account with the edited values, by keyboard, and says which username it got', async ({ page }) => {
  const state = await mockWelcome(page)
  await page.goto('/welcome')
  await expect(page.getByRole('heading', { level: 1 })).toBeFocused()
  await page.keyboard.press('Tab')
  await expect(page.getByLabel('Name', { exact: true })).toBeFocused()
  await page.keyboard.press('Tab')
  await page.keyboard.type('maya.reyes')
  await page.keyboard.press('Enter')
  await expect(page.getByTestId('signup-welcome')).toContainText(`Your username is @${USER.username}`)
  await expect(page).toHaveURL(/\/$/)
  expect(state.body).toEqual({ signup_id: 'sig-a', name: 'Maya Reyes', username: 'maya.reyes', email: 'maya@example.com' })
})

test('"Sign in instead" drops the sign-up', async ({ page }) => {
  const state = await mockWelcome(page)
  await page.goto('/welcome')
  await page.getByRole('button', { name: 'Sign in instead' }).click()
  await expect(page.getByTestId('login-page')).toBeVisible()
  expect(state.dropped).toBe(1)
})

test('a long name never cuts the username out of the toast on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 })
  await routeAuth(page)
  const username = 'maximiliana.featherstonehaugh-cholmondeley'
  const user = { ...USER, username, display_name: 'Maximiliana Alexandrina Featherstonehaugh-Cholmondeley of Northwind Traders International' }
  await page.route('**/api/v1/auth/user/', (route) => route.fulfill(json({ status: 200, body: user })))
  await page.goto('/?signed_up=1')
  const line = page.getByTestId('signup-welcome').getByText(`Your username is @${username}. You can change it in Settings.`)
  await expect(line).toBeInViewport({ ratio: 1 })
  expect(await line.evaluate((el) => el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1)).toBe(true)
})

test('a silent sign-up shows the toast and cleans the URL', async ({ page }) => {
  await routeAuth(page)
  await page.goto('/?signed_up=1')
  await expect(page.getByTestId('signup-welcome')).toContainText(`Your username is @${USER.username}`)
  await expect(page).toHaveURL(/\/$/)
})
