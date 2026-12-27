import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from './fixtures/test'
import { openToolbarAction, routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// Classes of service (#1103): a column's limit for one class, from setting it to being refused by it. jsdom lays
// nothing out, so the limits form, the popover and the refusal are measured here at 1280, 390 and 320px.
const FIELD = {
  id: 501, uid: 'fld0000501c', name: 'Class', field_type: 'dropdown', position: 0, field_set: null, is_required: false, show_on_card: true,
  choices: ['Expedite', 'Fixed date', 'Standard'], choice_colors: { Expedite: 'violet', 'Fixed date': 'blue', Standard: 'slate' }, help_text: '',
}
const PROPOSAL = { ...COLUMN_TODO, id: 3, uid: 'col0000003p', name: 'Proposal', position: 1, color: '#3B82F6', class_wip_limits: { field: FIELD.id, limits: { Expedite: 1 } } }
const expedite = [{ field_definition: FIELD.id, value: 'Expedite' }]
const MOVER = { ...CARD, id: 11, uid: 'card00011mv', title: 'Mover card', column: COLUMN_TODO.id, position: 0, custom_field_values: expedite }
const RESIDENT = { ...CARD, id: 13, uid: 'card00013rs', title: 'Resident deal', column: PROPOSAL.id, position: 0, custom_field_values: expedite }
const BOARD = {
  ...BOARD_FULL, columns: [COLUMN_TODO, PROPOSAL], swimlanes: [SWIMLANE], cards: [MOVER, RESIDENT], custom_field_definitions: [FIELD],
  custom_field_sets: [], class_of_service_field: FIELD.id, enforce_wip_limits: true,
} as unknown as typeof BOARD_FULL
const REFUSAL = { code: 'class_wip_limit_exceeded', column_name: 'Proposal', class_name: 'Expedite', current_count: 1, wip_limit: 1 }
const REASON = '"Proposal" is at its Expedite limit of 1 card (1 active).'

async function open(page: Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD)
  await page.route(`**/api/v1/boards/${BOARD.id}/cards/${MOVER.id}/move/**`, (route) =>
    route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(REFUSAL) }))
  await page.goto(`/boards/${BOARD.id}`)
}

async function scan(page: Page, scope: string) {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  const { violations } = await new AxeBuilder({ page }).include(scope).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

/** Nothing inside `selector` ends past its right edge, and it ends inside the window. */
async function expectNoOverflow(page: Page, selector: string) {
  const past = await page.locator(selector).last().evaluate((el) => {
    const right = Math.min(el.getBoundingClientRect().right, window.innerWidth)
    return [el, ...Array.from(el.querySelectorAll<HTMLElement>('*'))]
      .filter((n) => !n.closest('.sr-only') && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().right > right + 0.5)
      .map((n) => `${n.tagName} "${(n.textContent ?? '').trim().slice(0, 30)}"`)
  })
  expect(past).toEqual([])
}

/** Sets Standard to 3 in the open limits section and saves it. */
async function setLimit(page: Page) {
  let sent: unknown
  await page.route(`**/api/v1/boards/${BOARD.id}/columns/${PROPOSAL.id}/configuration/`, (route) => {
    sent = route.request().postDataJSON()
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ column: { ...PROPOSAL, class_wip_limits: { field: FIELD.id, limits: { Expedite: 1, Standard: 3 } } }, remapped: [] }) })
  })
  const group = page.getByRole('group', { name: 'Class limits' })
  await expect(group.getByLabel('Expedite')).toHaveValue('1')
  await group.getByLabel('Standard').fill('3')
  await expectNoOverflow(page, '[role="dialog"]')
  await scan(page, '[role="dialog"]')
  await page.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(page.getByTestId('column-settings-status')).toHaveText('Saved')
  expect(sent).toEqual({
    column: { class_wip_limits: { field: FIELD.id, limits: { Expedite: 1, Standard: 3 } } },
    base: { column: { class_wip_limits: { field: FIELD.id, limits: { Expedite: 1 } } } },
  })
}

test.describe('class limits at 1280px (#1103)', () => {
  test.use({ viewport: { width: 1280, height: 800 } })

  test('the Policy popover lists the limit and leads to editing it', async ({ page }) => {
    await open(page)
    await page.getByRole('button', { name: 'Column policy for Proposal: class limits: Expedite 1/1 · At limit' }).click()
    const popover = page.getByRole('dialog', { name: 'Column policy for Proposal' })
    await expect(popover.getByRole('listitem')).toHaveText('Expedite 1/1 · At limit')
    await expectNoOverflow(page, '[role="dialog"]')
    await scan(page, '[role="dialog"]')
    await popover.getByRole('button', { name: 'Edit class limits' }).click()
    await setLimit(page)
  })

  test('a drag shows the full class, then the refusal names it', async ({ page }) => {
    await open(page)
    const mover = page.locator('[data-tour-step="card"]').filter({ hasText: MOVER.title }).first()
    await expect(mover).toBeVisible()
    const from = (await mover.boundingBox())!
    const to = (await page.locator('[data-board-cell]').filter({ hasText: RESIDENT.title }).first().boundingBox())!
    await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
    await page.mouse.down()
    await page.mouse.move(from.x + from.width / 2 + 20, from.y + from.height / 2, { steps: 4 })
    await expect(page.getByTestId('cell-drop-blocked')).toHaveText('Expedite 1/1')
    await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 12 })
    await expect(page.getByTestId('cell-drop-blocked')).toContainText('Expedite limit 1/1 · Proposal')
    await page.mouse.up()
    await expect(page.getByRole('alert').filter({ hasText: 'Class limit reached' })).toContainText(REASON)
    await expect(page.getByRole('button', { name: /Move anyway/ })).toBeVisible()
  })

  test('a class change the column has no room for says why under the field', async ({ page }) => {
    const card = { ...MOVER, id: 12, uid: 'card00012st', title: 'Standard deal', column: PROPOSAL.id, position: 1, custom_field_values: [{ field_definition: FIELD.id, value: 'Standard' }] }
    await routeAuth(page)
    await routeBoard(page, { ...BOARD, cards: [RESIDENT, card] } as unknown as typeof BOARD_FULL)
    await page.route(`**/api/v1/boards/${BOARD.id}/cards/${card.id}/`, (route) => route.request().method() === 'PATCH'
      ? route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(REFUSAL) })
      : route.fallback())
    await page.goto(`/boards/${BOARD.id}?card=${card.id}`)
    const sheet = page.getByRole('dialog').filter({ hasText: 'Custom fields' })
    const trigger = sheet.getByRole('button', { name: 'Standard, Class' })
    // Scrolled first, and the scroll's events let through: a scroll outside an open menu closes it.
    await trigger.scrollIntoViewIfNeeded()
    await page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done())) }))
    await trigger.click()
    await page.getByRole('menuitem', { name: 'Expedite' }).click()
    await expect(sheet.getByTestId('field-limit-reason')).toContainText(REASON)
    await expect(trigger).toBeVisible()
    await expectNoOverflow(page, '[data-testid="field-limit-reason"]')
  })
})

test('creating the Class field keeps keyboard focus on the select', async ({ page }) => {
  await routeAuth(page)
  await routeBoard(page, { ...BOARD, custom_field_definitions: [], class_of_service_field: null } as unknown as typeof BOARD_FULL)
  // Held, so the busy (disabled) state is painted before the request answers.
  let release = () => {}
  const held = new Promise<void>((done) => { release = done })
  await page.route(`**/api/v1/boards/${BOARD.id}/custom-fields/**`, async (route) => {
    if (route.request().method() === 'POST') await held
    await route.fulfill({ status: route.request().method() === 'POST' ? 201 : 200, contentType: 'application/json', body: JSON.stringify(FIELD) })
  })
  await page.route(`**/api/v1/boards/${BOARD.id}/`, (route) => route.request().method() === 'PATCH'
    ? route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD, class_of_service_field: FIELD.id }) })
    : route.fallback())
  await page.goto(`/boards/${BOARD.id}`)
  await openToolbarAction(page, 'Settings')
  const dialog = page.getByRole('dialog', { name: 'Board settings' })
  await dialog.getByRole('tab', { name: 'Rules & limits' }).click()
  const select = dialog.locator('#class-of-service-field-select')
  // Scrolled first, and the scroll's events let through: a scroll outside an open menu closes it.
  await select.scrollIntoViewIfNeeded()
  await select.focus()
  await page.evaluate(() => new Promise<void>((done) => { requestAnimationFrame(() => requestAnimationFrame(() => done())) }))
  await page.keyboard.press('Enter')
  await expect(page.getByRole('option', { name: /Create a Class field/ })).toBeVisible()
  await page.keyboard.press('End')
  await page.keyboard.press('Enter')
  await expect(select).toBeDisabled()
  release()
  await expect(select).toBeEnabled()
  await expect(select).toBeFocused()
})

for (const width of [390, 320]) {
  test.describe(`class limits at ${width}px (#1103)`, () => {
    test.use({ viewport: { width, height: 740 }, hasTouch: true })

    test('the popover and the limits form fit the phone', async ({ page }) => {
      await open(page)
      await page.getByRole('tab', { name: /^Proposal/ }).click()
      await page.getByTestId('phone-column-policy').click()
      const popover = page.getByRole('dialog', { name: 'Column policy for Proposal' })
      await expect(popover.getByRole('listitem')).toHaveText('Expedite 1/1 · At limit')
      await expectNoOverflow(page, '[role="dialog"]')
      await scan(page, '[role="dialog"]')
      await popover.getByRole('button', { name: 'Edit class limits' }).click()
      await setLimit(page)
    })
  })
}
