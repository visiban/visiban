import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

// Editing a card-detail extension section (#2452): every control fits the sheet at desktop and phone widths,
// saves itself, says why a save was refused, and follows somebody else's edit.

const LONG = 'Counterparty legal entity name as registered'
type Values = Record<string, string | number | null>

async function openCard(page: Page) {
  const stored: Values = { stage: 'Draft', amount: 12000, renews: '2027-03-01', party: 'Acme', owner: 'Maya R.' }
  const section = () => ({
    id: 'contracts', title: 'Contract', group: 'about', fields: [
      { key: 'stage', label: 'Stage', type: 'choice', value: stored.stage, choices: ['Draft', 'Signed', 'Lost'], editable: true },
      { key: 'amount', label: 'Amount (USD)', type: 'number', value: stored.amount, display: '$12,000', editable: true },
      { key: 'renews', label: 'Renews', type: 'date', value: stored.renews, editable: true },
      { key: 'party', label: LONG, type: 'text', value: stored.party, editable: true },
      { key: 'owner', label: 'Owner', type: 'text', value: stored.owner },
    ],
  })
  const sent: Values[] = []
  let push: (event: object) => void = () => {}
  await routeAuth(page)
  await routeBoard(page)
  await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, (ws) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
    push = (event) => ws.send(JSON.stringify(event))
  })
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/extensions\/$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ sections: [section()] }) }))
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/extensions\/contracts\/$/, (route) => {
    const { values } = route.request().postDataJSON() as { values: Values }
    sent.push(values)
    if (values.stage === 'Lost') {
      return route.fulfill({ status: 400, contentType: 'application/json', body: JSON.stringify({ values: ['This value was not accepted.'] }) })
    }
    Object.assign(stored, values)
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ section: section() }) })
  })
  await page.goto(`/boards/${BOARD_FULL.id}?card=${CARD.id}`)
  const region = page.getByRole('region', { name: 'Contract' })
  await expect(region).toBeVisible({ timeout: 10_000 })
  return { region, sent, stored, push: (event: object) => push(event) }
}

for (const width of [1280, 390, 320]) {
  test.describe(`extension fields at ${width}px`, () => {
    test.use(width < 640 ? { viewport: { width, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width, height: 900 } })

    test('edit in place, fit the sheet, and follow another edit', async ({ page }) => {
      const { region, sent, stored, push } = await openCard(page)

      // The read-only field is text; the others are controls that hold the value, not its display text.
      await expect(region.getByText('Maya R.')).toBeVisible()
      await expect(region.getByRole('textbox', { name: 'Owner' })).toHaveCount(0)
      await expect(region.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('12000')

      // Measured on the section: the page itself never scrolls sideways under the app shell.
      expect(await region.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      const box = (await region.boundingBox())!
      const controls = [
        region.getByRole('button', { name: 'Draft, Stage' }), region.getByRole('textbox', { name: 'Amount (USD)' }),
        region.getByLabel('Renews'), region.getByRole('textbox', { name: LONG }),
      ]
      for (const control of controls) {
        const b = (await control.boundingBox())!
        expect(b.x).toBeGreaterThanOrEqual(box.x - 0.5)
        expect(b.x + b.width).toBeLessThanOrEqual(box.x + box.width + 0.5)
        if (width < 640) expect(b.height, await control.getAttribute('aria-label') ?? '').toBeGreaterThanOrEqual(43.5)
      }

      const party = region.getByRole('textbox', { name: LONG })
      await party.fill('Globex')
      await expect(region.getByText('Saved')).toBeVisible()
      expect(sent).toEqual([{ party: 'Globex' }])

      await region.getByRole('button', { name: 'Draft, Stage' }).click()
      await page.getByRole('menuitem', { name: 'Signed' }).click()
      await expect(region.getByRole('button', { name: 'Signed, Stage' })).toBeVisible()
      expect(sent).toHaveLength(2)

      // Refused: the reason is under the field, inside the section.
      await region.getByRole('button', { name: 'Signed, Stage' }).click()
      await page.getByRole('menuitem', { name: 'Lost' }).click()
      const alert = region.getByRole('alert').filter({ hasText: /\S/ })
      await expect(alert).toHaveText('This value was not accepted.')
      expect(await region.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(0)
      if (process.env.EXT_SHOT_DIR) await region.screenshot({ path: `${process.env.EXT_SHOT_DIR}/2452-${width}.png` })

      // Somebody else's edit: an id-only frame, then a read.
      stored.party = 'Initech'
      push({ event: 'card.extension_changed', data: { card_id: CARD.id } })
      await expect(party).toHaveValue('Initech')
      expect(sent).toHaveLength(3)
    })

    test('Escape puts the saved text back and keeps the card open', async ({ page }) => {
      const { region, sent } = await openCard(page)
      const party = region.getByRole('textbox', { name: LONG })
      await party.fill('Globex')
      await party.press('Escape')
      await expect(party).toHaveValue('Acme')
      await expect(page.getByRole('dialog')).toBeVisible()
      expect(sent).toEqual([])
    })
  })
}
