import type { Route } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3523: two quick picks of one checklist item's assignee go out in turn, so the last one wins.

test('the second of two quick assignee picks waits for the first, then wins', async ({ page }) => {
  const held: Route[] = []
  const members = BOARD_FULL.members.map((m) => m.user)
  let item = { id: 5, text: 'Step one', is_checked: false, position: 0, assignee: null as unknown, due_date: null, created_by: members[0] }
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  await routeAuth(page)
  await routeBoard(page, BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/**`, (route) => {
    const url = route.request().url()
    if (route.request().method() === 'PATCH') { held.push(route); return undefined }
    if (url.includes('/checklist/')) return route.fulfill(json([item]))
    if (url.includes('/timeline/')) return route.fulfill(json({ count: 0, next: null, previous: null, results: [] }))
    if (url.includes('/stage-history/')) return route.fulfill(json({ segments: [], blocked_spans: [] }))
    if (url.includes('/extensions/')) return route.fulfill(json({ sections: [] }))
    return route.fulfill(json(url.endsWith(`/cards/${CARD.id}/`) ? CARD : []))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  await page.getByRole('button', { name: 'Progress (0/1)' }).click()

  const sent = () => held.map((route) => route.request().postDataJSON().assignee_id as number | null)
  const land = async (i: number) => {
    const id = sent()[i]
    item = { ...item, assignee: members.find((m) => m.id === id) ?? null }
    await held[i].fulfill(json(item))
  }
  const button = page.getByRole('button', { name: /(Assign Step one|Change assignee for Step one)/ })
  const options = page.getByRole('list', { name: 'Assignee for Step one' })
  const pick = async (index: number) => {
    await button.click()
    await options.getByRole('button').nth(index).click()
  }

  // Option 0 is Unassigned, so these are the first member, then Unassigned again.
  await pick(1)
  await pick(0)
  expect(sent()).toEqual([members[0].id])
  await land(0)
  await expect.poll(sent).toEqual([members[0].id, null])
  await land(1)
  await expect(button).toHaveAccessibleName('Assign Step one')
})
