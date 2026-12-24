import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, COLUMN_TODO } from './fixtures/board'

// Column settings' one Save (#3116): every edited section, the stage included, goes in one all-or-nothing
// `PUT .../configuration/`. jsdom lays nothing out, so the footer's Save label and status line are measured here at
// the widths the issue's canvas names (desktop, 768 tablet, 390 and 320 phones).

const SUBS = [{ id: 901, uid: 's901', position: 0, name: 'Doing' }, { id: 902, uid: 's902', position: 1, name: 'Ready' }]
const STAGED = { ...COLUMN_TODO, sub_columns: SUBS, tracks: [] }
const BOARD = { ...BOARD_FULL, columns: BOARD_FULL.columns.map((c) => (c.id === COLUMN_TODO.id ? STAGED : c)) } as unknown as typeof BOARD_FULL
const COUNTS_URL = `**/api/v1/boards/${BOARD.id}/columns/${COLUMN_TODO.id}/stage-card-counts/`
const SAVE_URL = `**/api/v1/boards/${BOARD.id}/columns/${COLUMN_TODO.id}/configuration/`

async function openDialog(page: Page, phone: boolean) {
  await routeAuth(page)
  await routeBoard(page, BOARD)
  // Ready holds two active cards and one archived card; removing the sub-columns moves all three.
  await page.route(COUNTS_URL, (route) => route.fulfill({
    status: 200, contentType: 'application/json',
    body: JSON.stringify({ sub_columns: [{ id: 901, cards: 0, archived_cards: 0 }, { id: 902, cards: 2, archived_cards: 1 }] }),
  }))
  await page.goto(`/boards/${BOARD.id}`)
  if (phone) {
    await page.getByTestId('phone-column-actions-toggle').click()
    await page.getByTestId('phone-column-actions').click()
  } else {
    await page.getByText(COLUMN_TODO.name).first().dblclick()
  }
  const dialog = page.getByRole('dialog', { name: 'Column settings' })
  await expect(dialog).toBeVisible()
  return dialog
}

async function insideViewport(page: Page, testId: string, width: number) {
  const box = (await page.getByTestId(testId).boundingBox())!
  expect(box.x).toBeGreaterThanOrEqual(-0.5)
  expect(box.x + box.width).toBeLessThanOrEqual(width + 0.5)
  // On a phone the status has its own row (#3116 ux-review): never squeezed beside the buttons.
  if (width < 640) expect(box.width).toBeGreaterThanOrEqual(width - 40)
}

for (const [width, phone] of [[1440, false], [768, false], [390, true], [320, true]] as const) {
  test.describe(`Column settings one Save at ${width}px (#3116)`, () => {
    test.use({ viewport: { width, height: phone ? 740 : 800 }, hasTouch: phone })

    test('a name and a stage edit save in one request; the footer reports the moved cards and the dialog stays open', async ({ page }) => {
      const bodies: unknown[] = []
      await page.route(SAVE_URL, async (route) => {
        bodies.push(route.request().postDataJSON())
        await route.fulfill({
          status: 200, contentType: 'application/json',
          body: JSON.stringify({
            column: { ...STAGED, name: 'Backlog', sub_columns: [] },
            remapped: [
              { id: 1, gates_passed: 0, version: 2, moved: true },
              { id: 2, gates_passed: 0, version: 2, moved: true },
              { id: 3, gates_passed: 0, version: 2, archived: true, moved: true },
            ],
          }),
        })
      })
      const dialog = await openDialog(page, phone)
      await dialog.getByRole('tab', { name: /^General/ }).click()
      await dialog.getByLabel('Name *').fill('Backlog')
      if (phone) await dialog.getByRole('button', { name: 'Sections' }).click()
      await dialog.getByRole('tab', { name: /^Sub-columns & checks/ }).click()
      await dialog.getByRole('button', { name: 'Remove all sub-columns' }).click()
      await expect(dialog.getByTestId('stage-consequences')).toHaveText('2 cards and 1 archived card will move from Ready back to the plain To Do column.')
      const save = dialog.getByRole('button', { name: 'Save and move 3 cards' })
      await expect(save).toBeVisible()
      await insideViewport(page, 'column-settings-status', width)
      await save.click()
      const status = dialog.getByTestId('column-settings-status')
      await expect(status).toHaveText('Saved · 2 cards and 1 archived card moved to Backlog')
      await expect(dialog).toBeVisible()
      await insideViewport(page, 'column-settings-status', width)
      expect(bodies).toHaveLength(1)
      expect(bodies[0]).toEqual({
        column: { name: 'Backlog' },
        stage: { sub_columns: [], tracks: [], not_applicable: [] },
        base: { column: { name: 'To Do' }, stage: { sub_columns: [{ id: 901, name: 'Doing' }, { id: 902, name: 'Ready' }], tracks: [], not_applicable: [] } },
      })
      await expect(dialog.getByRole('button', { name: 'Save', exact: true })).toBeVisible()
    })

    test('a 409 keeps the draft, names both values and offers Save again', async ({ page }) => {
      await page.route(SAVE_URL, (route) => route.fulfill({
        status: 409, contentType: 'application/json',
        body: JSON.stringify({
          code: 'configuration_conflict', detail: 'Nothing was saved: someone else changed the same setting.',
          conflicts: { column: { name: { current: 'Theirs', base: 'To Do' } } },
        }),
      }))
      const dialog = await openDialog(page, phone)
      await dialog.getByRole('tab', { name: /^General/ }).click()
      await dialog.getByLabel('Name *').fill('Mine')
      await dialog.getByRole('button', { name: 'Save', exact: true }).click()
      const status = dialog.getByTestId('column-settings-status')
      await expect(status).toHaveText('Nothing was saved: someone else changed the same setting. Name: theirs Theirs, yours Mine. Your edits are kept.')
      await expect(dialog.getByRole('button', { name: 'Save again' })).toBeVisible()
      await expect(dialog.getByLabel('Name *')).toHaveValue('Mine')
      if (phone) await dialog.getByRole('button', { name: 'Sections' }).click()
      await expect(dialog.getByTestId('column-settings-not-saved-general')).toHaveText('Not saved')
      await insideViewport(page, 'column-settings-status', width)
    })
  })
}
