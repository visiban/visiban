import type { Page, Route } from '@playwright/test'
import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// #3509: two quick saves of one field go out in turn, and a choice still waiting is sent when the page is left.

const LEGAL = {
  id: 9, uid: 'cfuid00009', name: 'Legal', field_type: 'dropdown', choices: ['Pending', 'Approved'], position: 0,
  show_on_card: true, is_required: false, help_text: '', number_prefix: '', number_suffix: '', number_decimals: null,
  choice_colors: {}, created_at: '2026-01-01T00:00:00Z', is_dimension: true, choice_resolutions: { Approved: 'satisfied' },
}

/** Opens the card's Legal block. Its saves stay on their way until `land`. */
async function open(page: Page) {
  const held: Route[] = []
  let card = { ...CARD, custom_field_values: [] as { field_definition: number; value: string }[], dimension_plans: [], dimension_states: [] }
  const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })
  await routeAuth(page)
  await routeBoard(page, { ...BOARD_FULL, custom_field_definitions: [LEGAL], cards: [card] } as unknown as typeof BOARD_FULL)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/**`, (route) => {
    const url = route.request().url()
    if (route.request().method() === 'PATCH') { held.push(route); return undefined }
    if (url.includes('/timeline/')) return route.fulfill(json({ count: 0, next: null, previous: null, results: [] }))
    if (url.includes('/stage-history/')) return route.fulfill(json({ segments: [], blocked_spans: [] }))
    if (url.includes('/extensions/')) return route.fulfill(json({ sections: [] }))
    return route.fulfill(json(url.endsWith(`/cards/${CARD.id}/`) ? card : []))
  })
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  const block = page.getByTestId('dimension-block-9')
  const picker = block.getByRole('combobox', { name: /Value of Legal$/ })
  const land = async (i: number) => {
    card = { ...card, version: card.version + 1, custom_field_values: held[i].request().postDataJSON().custom_field_values }
    await held[i].fulfill(json(card))
  }
  const pick = async (name: string) => {
    await picker.scrollIntoViewIfNeeded()
    await picker.click()
    await page.getByRole('option', { name }).click()
    await expect(picker).toHaveAccessibleName(`${name}, Value of Legal`)
  }
  const sent = () => held.map((route) => route.request().postDataJSON().custom_field_values[0].value)
  return { block, picker, pick, land, sent }
}

test('the second of two quick picks waits for the first, then wins', async ({ page }) => {
  const { block, picker, pick, land, sent } = await open(page)
  await pick('Pending')
  await pick('Approved')
  expect(sent()).toEqual(['Pending'])
  await land(0)
  await expect.poll(sent).toEqual(['Pending', 'Approved'])
  await expect(picker).toHaveAccessibleName('Approved, Value of Legal')
  await land(1)
  await expect(block.getByText('Value saved')).toBeVisible()
  await expect(block.getByTestId('dimension-chip-9')).toHaveText('Done')
})

test('a pick still waiting is sent when the page is left', async ({ page }) => {
  // Noted in the page as it is sent: on a busy machine Playwright misses some requests of a page that is going away,
  // which a real server does receive.
  await page.addInitScript(() => {
    const send = window.fetch
    window.fetch = (input, init) => {
      const { method, url, keepalive } = new Request(input instanceof Request ? input.clone() : input, init)
      if (method === 'PATCH') sessionStorage.setItem('left', `${sessionStorage.getItem('left') ?? ''}${new URL(url).pathname} keepalive=${keepalive};`)
      return send(input, init)
    }
  })
  await page.route('**/elsewhere', (route) => route.fulfill({ contentType: 'text/html', body: 'Elsewhere' }))
  const { pick, sent } = await open(page)
  await pick('Pending')
  await pick('Approved')
  expect(sent()).toEqual(['Pending'])
  const left = () => page.evaluate(() => sessionStorage.getItem('left'))
  expect(await left()).toBeNull()
  await page.goto('/elsewhere')
  expect(await left()).toBe(`/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/ keepalive=true;`)
})
