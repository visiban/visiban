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
