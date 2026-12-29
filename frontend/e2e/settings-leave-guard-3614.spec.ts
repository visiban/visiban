import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM } from './fixtures/board'

// #3614 — every way to leave Settings inside the app asks before dropping unsaved work: the drawer,
// the header links, the account menu, the command palette, a notification and browser Back.

async function openDirty(page: Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD_FULL)
  await page.route('**/api/v1/notifications/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([{
      id: 1, verb: 'invited you to a board', actor: null, action_type: 'board_invite', mention_source: null, card_id: null, card_title: null,
      board_id: BOARD_LIST_ITEM.id, board_name: BOARD_LIST_ITEM.name, read: false, created_at: '2026-12-01T10:00:00Z',
    }]) }),
  )
  await page.goto('/groups')
  await expect(page.getByRole('heading', { name: 'Groups', level: 1 })).toBeVisible()
  await page.keyboard.press('[')
  await page.getByRole('dialog', { name: 'Main navigation' }).getByRole('link', { name: 'Settings' }).click()
  await page.getByLabel('Last name').fill('Changed')
}

const drawer = (page: Page) => page.getByRole('dialog', { name: 'Main navigation' })

const WAYS: Record<string, { go: (page: Page) => Promise<void>; url: RegExp }> = {
  'the drawer': {
    go: async (page) => {
      await page.getByRole('button', { name: 'Open navigation' }).click()
      await drawer(page).getByRole('link', { name: 'Home' }).click()
    },
    url: /\/$/,
  },
  'the header breadcrumb': {
    go: async (page) => { await page.getByRole('navigation', { name: 'Breadcrumb' }).getByRole('link', { name: 'Home' }).click() },
    url: /\/$/,
  },
  'the command palette': {
    go: async (page) => {
      await page.keyboard.press('ControlOrMeta+k')
      const input = page.getByRole('dialog', { name: /search|command/i }).getByRole('combobox')
      // The palette clears its query and takes focus just after it opens.
      await expect(input).toBeFocused()
      await input.fill(BOARD_LIST_ITEM.name)
      await page.getByRole('option', { name: new RegExp(BOARD_LIST_ITEM.name) }).first().click()
    },
    url: new RegExp(`/boards/${BOARD_LIST_ITEM.id}`),
  },
  'a notification': {
    go: async (page) => {
      await page.getByRole('banner').getByRole('button', { name: /^Notifications/ }).click()
      await page.getByText('invited you to a board').click()
    },
    url: new RegExp(`/boards/${BOARD_LIST_ITEM.id}`),
  },
  'browser Back': { go: async (page) => { await page.goBack() }, url: /\/groups$/ },
}

for (const [name, way] of Object.entries(WAYS)) {
  test(`${name} asks before dropping unsaved profile edits`, async ({ page }) => {
    await openDirty(page)
    await way.go(page)
    const prompt = page.getByRole('group', { name: 'Discard' })
    await expect(prompt).toContainText('Your unsaved profile changes will be discarded.')
    await expect(prompt).toBeInViewport({ ratio: 1 })
    await expect(prompt.getByRole('button', { name: 'Cancel' })).toBeFocused()
    await expect(drawer(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/settings/)

    await prompt.getByRole('button', { name: 'Cancel' }).click()
    await expect(prompt).toHaveCount(0)
    await expect(page.getByLabel('Last name')).toHaveValue('Changed')

    await way.go(page)
    await prompt.getByRole('button', { name: 'Discard' }).click()
    await expect(page).toHaveURL(way.url)
  })
}

test('on a phone the drawer closes so the prompt is on screen', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await openDirty(page)
  await WAYS['the drawer'].go(page)
  const prompt = page.getByRole('group', { name: 'Discard' })
  await expect(prompt).toBeInViewport({ ratio: 1 })
  await expect(drawer(page)).toHaveCount(0)
})
