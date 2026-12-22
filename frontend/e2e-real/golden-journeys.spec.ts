import { expect, test } from '@playwright/test'
import {
  cardFace, cell, comment, moveCard, openBoardAs, openCard, openCardMenu, secondBrowser, seed, watchBoardSocket,
} from './journeys'

// #1422: browser -> real HTTP/WebSocket -> Django -> Postgres -> serializer ->
// browser. No page.route() anywhere in this directory.

test('persist: a created and moved card is still there after reload', async ({ page }) => {
  const data = seed()
  await openBoardAs(page, data, 'member')
  const title = 'Created through the browser'

  await page.getByRole('button', { name: `Add card to To do in ${data.lane.name}` }).click()
  await page.getByPlaceholder('Card title…').fill(title)
  await page.keyboard.press('Enter')
  await expect(cardFace(cell(page, data, 'To do'), title)).toBeVisible()

  await moveCard(page, title, 'Doing')
  await page.reload()
  await expect(cardFace(cell(page, data, 'Doing'), title)).toBeVisible()
  await expect(cardFace(cell(page, data, 'To do'), title)).toHaveCount(0)
})

test('collaboration: another user\'s comment shows with their name', async ({ page, browser }) => {
  const data = seed()
  await openBoardAs(page, data, 'admin')
  const other = await secondBrowser(browser, data, 'member')
  const text = 'Looks good from the second browser'
  await comment(await openCard(other.page, data.card.title), text)
  await other.context.close()

  await page.reload()
  const dialog = await openCard(page, data.card.title)
  await dialog.getByRole('tab', { name: /Comments/ }).click()
  await expect(dialog.getByText(text)).toBeVisible()
  await expect(dialog.getByText(data.users.member.display_name).first()).toBeVisible()
})

test('roles: viewer cannot edit, collaborator comments but cannot move, member moves', async ({ page, browser }) => {
  const data = seed()
  const { card } = data

  await openBoardAs(page, data, 'viewer')
  await expect(page.getByRole('button', { name: `Add card to To do in ${data.lane.name}` })).toHaveCount(0)
  const viewerDialog = await openCard(page, card.title)
  await expect(viewerDialog.getByRole('textbox', { name: 'Add a comment' })).toHaveCount(0)
  await expect(viewerDialog.getByRole('textbox', { name: 'Card title' })).not.toBeEditable()
  await page.keyboard.press('Escape')
  await expect(viewerDialog).toHaveCount(0)
  const viewerMenu = await openCardMenu(page, card.title)
  await expect(viewerMenu.getByRole('menuitem', { name: /Move to/ })).toBeDisabled()

  const collaborator = await secondBrowser(browser, data, 'collaborator')
  const menu = await openCardMenu(collaborator.page, card.title)
  // A role that cannot move keeps the item, unavailable with the reason (#3236).
  await expect(menu.getByRole('menuitem', { name: /Move to/ })).toBeDisabled()
  // One Escape closes the menu; a second would leave the board.
  await collaborator.page.keyboard.press('Escape')
  await expect(menu).toHaveCount(0)
  await comment(await openCard(collaborator.page, card.title), 'Collaborators can comment')
  await collaborator.context.close()

  const member = await secondBrowser(browser, data, 'member')
  await moveCard(member.page, card.title, 'Done')
  await member.page.reload()
  await expect(cardFace(cell(member.page, data, 'Done'), card.title)).toBeVisible()
  await member.context.close()
})

test('realtime: a move in one browser appears in another without reload', async ({ page, browser }) => {
  const data = seed()
  await watchBoardSocket(page)
  await openBoardAs(page, data, 'admin')
  // The server joins the board group before it accepts, so "open" means this
  // browser will receive the move.
  await page.waitForFunction(() => document.documentElement.dataset.boardSocket === 'open')

  const other = await secondBrowser(browser, data, 'member')
  await moveCard(other.page, data.card.title, 'Doing')
  await expect(cardFace(cell(page, data, 'Doing'), data.card.title)).toBeVisible()
  await other.context.close()
})

test('archive: an archived card is gone after reload', async ({ page }) => {
  const data = seed()
  await openBoardAs(page, data, 'admin')
  const menu = await openCardMenu(page, data.card.title)
  const saved = page.waitForResponse((r) => r.url().includes('/archive') && r.request().method() === 'POST')
  await menu.getByRole('menuitem', { name: /Archive/ }).click()
  expect((await saved).ok()).toBe(true)
  await page.reload()
  await expect(cell(page, data, 'To do')).toBeVisible()
  await expect(cardFace(page, data.card.title)).toHaveCount(0)
})
