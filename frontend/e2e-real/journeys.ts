import { execFileSync } from 'node:child_process'
import { expect, type Browser, type Locator, type Page } from '@playwright/test'

export type Who = 'admin' | 'member' | 'collaborator' | 'viewer'

export interface Seed {
  password: string
  users: Record<Who, { username: string; display_name: string }>
  boardId: number
  columns: Record<'To do' | 'Doing' | 'Done', number>
  lane: { id: number; name: string }
  card: { id: number; title: string }
}

/** Fresh users and board in the suite's database (seed.py). */
export function seed(): Seed {
  const out = execFileSync(
    process.env.E2E_PYTHON || 'python',
    ['manage.py', 'shell', '-c', "exec(open('../frontend/e2e-real/seed.py').read())"],
    { cwd: '../backend', encoding: 'utf8' },
  )
  const line = out.split('\n').find((l) => l.startsWith('SEED='))
  if (!line) throw new Error('seed.py printed no SEED= line')
  return JSON.parse(line.slice('SEED='.length)) as Seed
}

/** Sign in through the real login form. */
export async function signIn(page: Page, data: Seed, who: Who) {
  await page.goto('/')
  await page.getByLabel('Username or email').fill(data.users[who].username)
  await page.getByLabel('Password', { exact: true }).fill(data.password)
  await page.getByRole('button', { name: 'Sign in', exact: true }).click()
  // The button reads "Please wait…" while the request is in flight, so wait for
  // the whole form to go: navigating earlier would cancel the sign-in.
  await expect(page.getByRole('heading', { name: 'Sign in to Visiban' })).toHaveCount(0, { timeout: 30_000 })
}

/** Sign in and open the seeded board. */
export async function openBoardAs(page: Page, data: Seed, who: Who) {
  await signIn(page, data, who)
  await page.goto(`/boards/${data.boardId}`)
  await expect(cardFace(page, data.card.title)).toBeVisible()
}

/**
 * Records on <html> that the board's real WebSocket opened. Nothing is faked:
 * the socket is the browser's own, with one extra listener. Without this the
 * only visible frame is the server's ping, 30 seconds after connecting.
 */
export async function watchBoardSocket(page: Page) {
  await page.addInitScript(() => {
    window.WebSocket = class extends WebSocket {
      constructor(url: string | URL, protocols?: string | string[]) {
        super(url, protocols)
        if (String(url).includes('/boards/')) {
          this.addEventListener('open', () => { document.documentElement.dataset.boardSocket = 'open' })
        }
      }
    }
  })
}

/** A second signed-in browser, sharing no cookies with the first. */
export async function secondBrowser(browser: Browser, data: Seed, who: Who) {
  const context = await browser.newContext()
  const page = await context.newPage()
  await openBoardAs(page, data, who)
  return { context, page }
}

export function cell(page: Page, data: Seed, column: keyof Seed['columns']): Locator {
  return page.locator(
    `[data-board-cell][data-column-id="${data.columns[column]}"][data-swimlane-id="${data.lane.id}"]`,
  )
}

export function cardFace(scope: Page | Locator, title: string): Locator {
  return scope.locator('[data-card-id]').filter({ hasText: title })
}

export async function openCardMenu(page: Page, title: string): Promise<Locator> {
  await cardFace(page, title).click({ button: 'right' })
  const menu = page.getByRole('menu', { name: `Card actions: ${title}` })
  await expect(menu).toBeVisible()
  return menu
}

export async function moveCard(page: Page, title: string, column: keyof Seed['columns']) {
  const menu = await openCardMenu(page, title)
  await menu.getByRole('menuitem', { name: /Move to/ }).click()
  const saved = page.waitForResponse((r) => r.url().includes('/move/') && r.request().method() !== 'OPTIONS')
  await page.getByRole('menu', { name: /Move/ }).getByRole('menuitem', { name: column }).click()
  expect((await saved).status()).toBe(200)
}

export async function openCard(page: Page, title: string): Promise<Locator> {
  await cardFace(page, title).click()
  const dialog = page.getByRole('dialog').first()
  await expect(dialog).toBeVisible()
  return dialog
}

export async function comment(dialog: Locator, text: string) {
  await dialog.getByRole('textbox', { name: 'Add a comment' }).fill(text)
  await dialog.getByRole('button', { name: 'Post' }).click()
  await expect(dialog.getByText(text)).toBeVisible()
}

/**
 * Connect the stub OIDC provider from Settings, signed in, with the API on
 * another origin than the web app (#3146, #3579). `app` is the web app's origin.
 */
export async function connectProvider(page: Page, data: Seed, api: string, app: string) {
  const idp = `http://localhost:${Number(process.env.E2E_IDP_PORT) || 8112}`
  const connectPath = '/api/v1/auth/me/connected-accounts/oidc/connect/'

  const document = await page.goto('/settings?tab=security')
  expect((await document!.allHeaders())['referrer-policy']).toBe('same-origin')
  expect(new URL(page.url()).origin).not.toBe(api)

  const row = page.getByTestId('connected-account-oidc')
  await expect(row.getByText('Not connected')).toBeVisible()

  // Every top-level visit to the provider, in order.
  const providerVisits: string[] = []
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.url().startsWith(`${idp}/authorize?`)) {
      providerVisits.push(request.url())
    }
  })

  const started = page.waitForResponse((r) => r.url() === `${api}${connectPath}` && r.request().method() === 'POST')
  await page.getByTestId('connect-oidc').click()
  const response = await started
  const sent = await response.request().allHeaders()
  expect(sent.origin).toBe(app)
  expect(sent['x-csrftoken']).toBeTruthy()
  expect(response.status()).toBe(200)
  expect(response.headers()['access-control-allow-origin']).toBe(app)
  expect(response.headers()['access-control-allow-credentials']).toBe('true')

  // An account with a password confirms it first (#1710): the backend's own
  // pages, then a second trip through the provider with no second Connect.
  await page.waitForURL((url) => url.origin === api && url.pathname === '/accounts/reauthenticate/')
  expect(providerVisits).toHaveLength(1)
  expect(new URL(providerVisits[0]).searchParams.get('redirect_uri')).toBe(`${api}/accounts/oidc/oidc/login/callback/`)
  await page.locator('input[name="password"]').fill(data.password)
  await page.getByRole('button', { name: 'Confirm' }).click()
  await page.getByRole('button', { name: 'Continue' }).click()

  await page.waitForURL(`${app}/settings?tab=security`)
  expect(providerVisits).toHaveLength(2)
  await expect(row.getByText('Connected', { exact: true })).toBeVisible()
  await expect(row.getByText('Connected.', { exact: true })).toBeVisible()
  await expect(row.getByText(/^stub-[0-9a-f]+@example\.com$/)).toBeVisible()

  await page.reload()
  await expect(row.getByText('Connected', { exact: true })).toBeVisible()
  await expect(row.getByText(/^stub-[0-9a-f]+@example\.com$/)).toBeVisible()
}

/**
 * Start a provider sign-in from the login page, signed out (#3655): the button
 * goes to the provider with no page of the backend's in between.
 */
export async function startProviderSignIn(page: Page, api: string, app: string) {
  const idp = `http://localhost:${Number(process.env.E2E_IDP_PORT) || 8112}`
  const visits: string[] = []
  page.on('request', (request) => {
    if (request.isNavigationRequest() && request.frame() === page.mainFrame()) visits.push(request.url())
  })
  await page.goto('/')
  const button = page.getByRole('button', { name: /^Continue with / })
  await expect(button).toBeVisible()
  visits.length = 0

  const started = page.waitForResponse(
    (r) => r.url() === `${api}/api/v1/auth/providers/oidc/login/` && r.request().method() === 'POST',
  )
  await button.click()
  const response = await started
  const sent = await response.request().allHeaders()
  expect(sent.origin).toBe(app)
  expect(sent['x-csrftoken']).toBeTruthy()
  expect(response.status()).toBe(200)

  // A new identity signs up, and the browser ends on the web app, signed in.
  await page.waitForURL((url) => url.origin === app)
  await expect(page.getByRole('heading', { name: 'Sign in to Visiban' })).toHaveCount(0)
  expect(visits[0]).toContain(`${idp}/authorize?`)
  expect(visits[1]).toContain(`${api}/accounts/oidc/oidc/login/callback/?`)
}
