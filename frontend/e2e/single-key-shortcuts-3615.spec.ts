import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_LIST_ITEM } from './fixtures/board'

// #3615 (WCAG 2.1.4) — with "Single-key shortcuts" off, no plain key runs a command on any page and no
// control advertises one; modifier chords, Enter and Escape still work.

async function turnOff(page: Page) {
  await page.goto('/settings?tab=behavior')
  const toggle = page.getByRole('switch', { name: 'Single-key shortcuts' })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
}

/** Every single key named by a control on screen: `aria-keyshortcuts` tokens and `<kbd>` text of one character. */
const advertised = (page: Page) => page.evaluate(() => [
  ...Array.from(document.querySelectorAll('[aria-keyshortcuts]')).flatMap((el) => el.getAttribute('aria-keyshortcuts')!.split(' ')),
  ...Array.from(document.querySelectorAll('kbd')).map((el) => el.textContent!.trim()),
].filter((k) => k.length === 1 && !/[↑↓←→↵⏎]/.test(k)))

const GROUP = {
  id: 7, name: 'Design', parent: null, parent_name: null, owner: BOARD_LIST_ITEM.owner, description: '', member_preview: [BOARD_LIST_ITEM.owner], member_count: 1,
  board_count: 0, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: true, health_status: null, effective_health_status: null,
  health_status_source: null, health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null, health_review_due_at: null,
  shared_labels: [], allowed_priorities: [], default_board_member_role: 'member', created_at: '2026-10-01T00:00:00Z', current_user_role: 'admin', current_user_role_source: null,
}

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page)
})

test('on a board: keys do nothing, hints are gone, chords and menus still work', async ({ page }) => {
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByTestId('board-toolbar')).toBeVisible()
  // On by default: the hints are there and a key works.
  expect(await advertised(page)).not.toEqual([])
  await page.keyboard.press('?')
  await expect(page.getByRole('dialog', { name: 'Keyboard shortcuts' })).toBeVisible()

  await turnOff(page)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await expect(page.getByTestId('board-toolbar')).toBeVisible()
  const url = page.url()
  const before = await page.locator('#root').ariaSnapshot()
  for (const key of ['s', 'h', 'a', 'e', 'f', '/', '.', 'y', 'm', 'j', 'k', 'c', '[', 'g', 'u', '?']) await page.keyboard.press(key)
  expect(page.url()).toBe(url)
  expect(await page.locator('#root').ariaSnapshot()).toBe(before)
  expect(await advertised(page)).toEqual([])

  // Menus that listed a key.
  await page.getByRole('button', { name: /^Board actions/ }).click()
  await expect(page.getByRole('menuitem', { name: /^Full history/ })).toBeVisible()
  expect(await advertised(page)).toEqual([])
  await page.keyboard.press('Escape')
  for (const menu of ['view-menu', 'lanes-menu']) {
    await page.getByTestId(`${menu}-trigger`).click()
    await expect(page.getByTestId(`${menu}-trigger`)).toHaveAttribute('aria-expanded', 'true')
    expect(await advertised(page), menu).toEqual([])
    await page.keyboard.press('Escape')
  }

  await page.keyboard.press('ControlOrMeta+k')
  const palette = page.getByRole('dialog', { name: /search|command/i })
  await expect(palette.getByRole('combobox')).toBeFocused()
  await palette.getByRole('combobox').fill('keyboard shortcuts')
  await expect(palette.getByRole('option', { name: /Show keyboard shortcuts/ })).toBeVisible()
  expect(await advertised(page)).toEqual([])
})

test('on the Groups page and in the drawer', async ({ page }) => {
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 1, results: [GROUP] }) }))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '[]' }))
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  const writes: string[] = []
  page.on('request', (r) => { if (r.method() !== 'GET' && r.url().includes('/groups/')) writes.push(r.url()) })
  await turnOff(page)
  await page.goto('/groups')
  await expect(page.getByRole('searchbox', { name: 'Search groups' })).toBeVisible()
  await page.keyboard.press('/')
  await expect(page.getByRole('searchbox', { name: 'Search groups' })).not.toBeFocused()
  // On a selected, focused group: no star, no new subgroup, no Move dialog.
  await page.getByRole('treeitem', { name: /^Design/ }).click()
  for (const key of ['s', 'n', 'm']) await page.keyboard.press(key)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByRole('treeitem')).toHaveCount(1)
  expect(writes).toEqual([])
  expect(await advertised(page)).toEqual([])
  await page.keyboard.press('[')
  await expect(page.getByRole('dialog', { name: 'Main navigation' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Open navigation' }).click()
  await expect(page.getByRole('dialog', { name: 'Main navigation' })).toBeVisible()
  await expect(page.getByText('to toggle this drawer')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: /Account menu/ }).click()
  await expect(page.getByRole('menuitem', { name: 'Keyboard shortcuts' })).toBeVisible()
  expect(await advertised(page)).toEqual([])
})
