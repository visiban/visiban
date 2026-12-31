import { test, expect } from './fixtures/test'
import type { Page, Request } from '@playwright/test'
import AxeBuilder from '@axe-core/playwright'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_TODO, SWIMLANE } from './fixtures/board'

// Fill in and move, and Move anyway (#2571 item 6): a drag onto a Block column is refused
// with the 409 `entry_requirements_unmet`; the toast's two actions recover from there.
// The phone bottom sheet (item 1) is checked on the same dialog in light and dark.
const AMOUNT = {
  id: 501, uid: 'fld0000501a', name: 'Amount', field_type: 'number', position: 0, field_set: null,
  choices: [], is_required: false,
}
const PROPOSAL = {
  ...COLUMN_TODO, id: 3, uid: 'col0000003p', name: 'Proposal', position: 1, color: '#3B82F6',
  entry_enforcement: 'block',
  entry_requirements: [
    { uid: 'req000000001', field_uid: AMOUNT.uid, field_set_uid: null, operator: 'gt', operand: '50000', position: 0 },
  ],
}
const MOVER = { ...CARD, id: 11, uid: 'card00011mv', title: 'Mover card', column: COLUMN_TODO.id, position: 0, custom_field_values: [] }
const RESIDENT = {
  ...CARD, id: 13, uid: 'card00013rs', title: 'Resident deal', column: PROPOSAL.id, position: 0,
  custom_field_values: [{ id: 1, field_definition: AMOUNT.id, value: '90000' }],
}
const BOARD = {
  ...BOARD_FULL,
  columns: [COLUMN_TODO, PROPOSAL],
  swimlanes: [SWIMLANE],
  cards: [MOVER, RESIDENT],
  custom_field_definitions: [AMOUNT],
  custom_field_sets: [],
}
const REFUSAL = {
  code: 'entry_requirements_unmet', detail: 'Entry requirements not met.', column_name: PROPOSAL.name, mode: 'block',
  unmet: [{
    requirement_uid: 'req000000001', operator: 'gt', operand: '50000', field_uid: AMOUNT.uid, field_name: AMOUNT.name,
    field_set_uid: null, field_set_name: null,
  }],
  also: [],
}

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

/** Routes the move and the card PATCH; the move is refused until Amount is saved, or always without force. */
async function routeMove(page: Page, log: Request[]) {
  let amount: string | null = null
  await page.route(`**/api/v1/boards/${BOARD.id}/cards/${MOVER.id}/move/**`, (route) => {
    log.push(route.request())
    const forced = route.request().url().includes('force=true')
    if (!forced && !(amount && Number(amount) > 50000)) {
      return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify(REFUSAL) })
    }
    const values = amount ? [{ id: 2, field_definition: AMOUNT.id, value: amount }] : []
    return route.fulfill(json({ card: { ...MOVER, column: PROPOSAL.id, custom_field_values: values } }))
  })
  await page.route(`**/api/v1/boards/${BOARD.id}/cards/${MOVER.id}/`, (route) => {
    if (route.request().method() !== 'PATCH') return route.fallback()
    log.push(route.request())
    const body = route.request().postDataJSON() as { custom_field_values?: { field_definition: number; value: string }[] }
    amount = body.custom_field_values?.find((v) => v.field_definition === AMOUNT.id)?.value ?? null
    return route.fulfill(json({ ...MOVER, custom_field_values: [{ id: 2, field_definition: AMOUNT.id, value: amount }] }))
  })
}

/** Drags the mover onto Proposal and waits for the refusal toast. */
async function dragToProposal(page: Page) {
  await page.goto(`/boards/${BOARD.id}`)
  const mover = page.locator('[data-tour-step="card"]').filter({ hasText: MOVER.title }).first()
  await expect(mover).toBeVisible({ timeout: 10_000 })
  const target = page.locator('[data-board-cell]').filter({ hasText: RESIDENT.title }).first()
  const from = (await mover.boundingBox())!
  const to = (await target.boundingBox())!
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2)
  await page.mouse.down()
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2 + 10, { steps: 3 })
  await page.mouse.move(to.x + to.width / 2, to.y + to.height / 2, { steps: 10 })
  await page.mouse.up()
  const toast = page.getByTestId('toast-region')
  await expect(toast).toContainText(`Can't move to ${PROPOSAL.name}`, { timeout: 5_000 })
  return toast
}

const moverIn = (page: Page, columnHasText: string) =>
  page.locator('[data-board-cell]').filter({ hasText: columnHasText }).filter({ hasText: MOVER.title })

/** Color contrast of the open sheet, after its open transition so axe measures the final colors. */
async function expectNoContrastViolations(page: Page) {
  await page.waitForFunction(() =>
    document
      .getAnimations()
      .every((a) => a.effect?.getComputedTiming().iterations === Infinity || a.playState !== 'running'),
  )
  const results = await new AxeBuilder({ page }).include('[role="dialog"]').withRules(['color-contrast']).analyze()
  // A rule that matched no node would pass without measuring anything.
  expect(results.passes.map((r) => r.id)).toContain('color-contrast')
  expect(results.violations.flatMap((v) => v.nodes.map((n) => `${n.target.join(' ')}: ${n.failureSummary}`))).toEqual([])
}

test.describe('entry requirements: recover from a refused move (#2571)', () => {
  test.beforeEach(async ({ page }) => {
    await routeAuth(page)
    await routeBoard(page, BOARD as unknown as typeof BOARD_FULL)
  })

  test('blocked, then Fill in and move saves the value and moves the card', async ({ page }) => {
    const log: Request[] = []
    await routeMove(page, log)
    const toast = await dragToProposal(page)
    await expect(toast).toContainText('Needs:')

    await toast.getByRole('button', { name: 'Fill in and move' }).click()
    const dialog = page.getByRole('dialog', { name: `Required to enter ${PROPOSAL.name}` })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Must be more than 50,000')
    await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).fill('90000')
    await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).blur()
    await dialog.getByRole('button', { name: 'Save and move' }).click()

    await expect(dialog).toHaveCount(0)
    // The PATCH carried the value, then the move went again without force.
    const patch = log.find((r) => r.method() === 'PATCH')!
    expect(patch.postDataJSON().custom_field_values).toContainEqual(expect.objectContaining({ field_definition: AMOUNT.id, value: '90000' }))
    const moves = log.filter((r) => r.url().includes('/move/'))
    expect(moves).toHaveLength(2)
    expect(moves[1].url()).not.toContain('force=true')
    expect(log.indexOf(patch)).toBeLessThan(log.indexOf(moves[1]))
    await expect(moverIn(page, RESIDENT.title)).toHaveCount(1)
  })

  // #3664: the card menu's Move to… is a one-card move, so it recovers from a refusal as the drag does.
  for (const way of ['right-click', 'V'] as const) {
    test(`Move to… from the card menu (${way}), then Fill in and move saves the value and moves the card`, async ({ page }) => {
      const log: Request[] = []
      await routeMove(page, log)
      await page.goto(`/boards/${BOARD.id}`)
      const face = page.locator(`[data-card-id="${MOVER.id}"]`)
      await expect(face).toBeVisible({ timeout: 10_000 })
      if (way === 'V') {
        await face.focus()
        await page.keyboard.press('v')
      } else {
        await face.click({ button: 'right' })
        await page.getByRole('menuitem', { name: /^Move to…/ }).click()
      }
      await page.getByTestId('card-context-submenu').getByRole('menuitem', { name: new RegExp(`^${PROPOSAL.name}`) }).click()

      const toast = page.getByTestId('toast-region')
      await expect(toast).toContainText(`Can't move to ${PROPOSAL.name}`)
      await expect(toast).toContainText('Needs: Amount more than 50,000.')
      await expect(toast.getByRole('button', { name: 'Move anyway (admin override)' })).toBeVisible()
      // Back in its own column, with focus still on it.
      await expect(moverIn(page, RESIDENT.title)).toHaveCount(0)
      await expect(face).toBeFocused()

      await toast.getByRole('button', { name: 'Fill in and move' }).click()
      const dialog = page.getByRole('dialog', { name: `Required to enter ${PROPOSAL.name}` })
      await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).fill('90000')
      await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).blur()
      await dialog.getByRole('button', { name: 'Save and move' }).click()
      await expect(dialog).toHaveCount(0)
      const moves = log.filter((r) => r.url().includes('/move/'))
      expect(moves).toHaveLength(2)
      expect(moves[1].url()).not.toContain('force=true')
      await expect(moverIn(page, RESIDENT.title)).toHaveCount(1)
    })
  }

  test.describe('on a phone (#3664)', () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    test('Move to… from the ⋯ menu opens the refusal sheet, and Fill in and move moves the card', async ({ page }) => {
      const log: Request[] = []
      await routeMove(page, log)
      await page.goto(`/boards/${BOARD.id}`)
      const face = page.locator(`[data-card-id="${MOVER.id}"]`)
      await expect(face).toBeVisible({ timeout: 10_000 })
      await face.getByTestId('card-more-actions').tap()
      await page.getByRole('menuitem', { name: /^Move to…/ }).tap()
      await page.getByTestId('card-context-submenu').getByRole('menuitem', { name: new RegExp(`^${PROPOSAL.name}`) }).tap()

      const sheet = page.getByRole('dialog', { name: `Can't move to ${PROPOSAL.name}` })
      await expect(sheet).toContainText('Needs: Amount more than 50,000.')
      await expect(sheet.getByRole('button', { name: 'Move anyway (admin override)' })).toBeVisible()
      // The sheet keeps focus: the card behind it never takes it back.
      expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true)
      await sheet.getByRole('button', { name: 'Fill in and move' }).tap()
      const dialog = page.getByRole('dialog', { name: `Required to enter ${PROPOSAL.name}` })
      await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).fill('90000')
      await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).blur()
      await dialog.getByRole('button', { name: 'Save and move' }).tap()
      await expect(page.getByRole('dialog')).toHaveCount(0)
      await expect.poll(() => log.filter((r) => r.url().includes('/move/')).length).toBe(2)
    })
  })

  test('Move popover, then Fill in: the dialog is above the card panel and saves and moves', async ({ page }) => {
    const log: Request[] = []
    await routeMove(page, log)
    await page.goto(`/boards/${BOARD.id}`)
    await page.getByText(MOVER.title).first().click()
    const panel = page.getByRole('dialog', { name: MOVER.title })
    await panel.getByRole('button', { name: /^Move card: in / }).click()
    const popover = panel.locator('[data-move-popover]')
    await popover.getByRole('combobox').filter({ hasText: COLUMN_TODO.name }).click()
    await page.getByRole('option', { name: PROPOSAL.name }).click()
    await popover.getByRole('button', { name: 'Move', exact: true }).click()
    // Closing the toast drops the pending move; the popover's Fill in still has its own target.
    await page.getByTestId('toast-region').getByRole('button', { name: /dismiss/i }).click()
    await popover.getByRole('button', { name: 'Fill in', exact: true }).click()

    const dialog = page.getByRole('dialog', { name: `Required to enter ${PROPOSAL.name}` })
    await expect(dialog).toBeVisible()
    // On top: the point at the middle of its Save button hits the dialog, not the card panel.
    const save = dialog.getByRole('button', { name: 'Save and move' })
    await expect.poll(() => save.evaluate((el) => {
      const box = el.getBoundingClientRect()
      return el.contains(document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2))
    })).toBe(true)
    await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).fill('90000')
    await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).blur()
    await save.click()

    await expect(dialog).toHaveCount(0)
    const moves = log.filter((r) => r.url().includes('/move/'))
    expect(moves).toHaveLength(2)
    expect(moves[1].url()).not.toContain('force=true')
    expect(moves[1].postDataJSON()).toMatchObject({ column_id: PROPOSAL.id, swimlane_id: SWIMLANE.id, position: 9999 })
  })

  test('blocked, then Move anyway asks for a reason and forces the move', async ({ page }) => {
    const log: Request[] = []
    await routeMove(page, log)
    const toast = await dragToProposal(page)

    await toast.getByRole('button', { name: 'Move anyway (admin override)' }).click()
    const dialog = page.getByRole('dialog', { name: `Move to ${PROPOSAL.name} anyway?` })
    await expect(dialog).toBeVisible()
    await expect(dialog).toContainText('Visible to everyone on this board.')
    await dialog.getByLabel('Reason (required)').fill('Signed off by finance')
    await dialog.getByRole('button', { name: 'Move anyway' }).click()

    await expect(dialog).toHaveCount(0)
    const forced = log.filter((r) => r.url().includes('force=true'))
    expect(forced).toHaveLength(1)
    expect(forced[0].postDataJSON().override_reason).toBe('Signed off by finance')
    expect(log.some((r) => r.method() === 'PATCH')).toBe(false)
    await expect(moverIn(page, RESIDENT.title)).toHaveCount(1)
  })

  for (const scheme of ['light', 'dark'] as const) {
    // Phone: no toast. The refusal opens a summary bottom sheet (PhoneMove artboard), which hands off to
    // the fill dialog. The refusal lands at desktop width (a drag), then the viewport narrows: the
    // pending refusal moves from the toast to the sheet.
    test(`a refused move opens the summary sheet on a phone, not a toast, ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme })
      await routeMove(page, [])
      const toast = await dragToProposal(page)
      await page.setViewportSize({ width: 390, height: 844 })
      const sheet = page.getByRole('dialog', { name: `Can't move to ${PROPOSAL.name}` })
      await expect(sheet).toBeVisible()
      await expect(toast.getByRole('button', { name: 'Fill in and move' })).toHaveCount(0)
      await expect(sheet).toHaveAttribute('data-placement', 'bottom')
      await expect(sheet).toContainText('Needs:')
      await expect.poll(async () => {
        const box = (await sheet.boundingBox())!
        return [Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)]
      }).toEqual([0, 390, 844])
      const fill = sheet.getByRole('button', { name: 'Fill in and move' })
      const force = sheet.getByRole('button', { name: 'Move anyway (admin override)' })
      const cancel = sheet.getByRole('button', { name: 'Cancel' })
      const [f, o, c] = [(await fill.boundingBox())!, (await force.boundingBox())!, (await cancel.boundingBox())!]
      expect(f.y).toBeLessThan(o.y)
      expect(o.y).toBeLessThan(c.y)
      expect(f.height).toBeGreaterThanOrEqual(44)
      await page.screenshot({ path: testInfo.outputPath(`phone-summary-${scheme}.png`) })
      await expectNoContrastViolations(page)

      for (let i = 0; i < 5; i += 1) {
        await page.keyboard.press('Tab')
        expect(await sheet.evaluate((el) => el.contains(document.activeElement))).toBe(true)
      }
      await fill.click()
      await expect(sheet).toHaveCount(0)
      const dialog = page.getByRole('dialog', { name: `Required to enter ${PROPOSAL.name}` })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).fill('90000')
      await dialog.getByRole('textbox', { name: /Deal value|Amount/ }).blur()
      await dialog.getByRole('button', { name: 'Save and move' }).click()
      await expect(dialog).toHaveCount(0)
      await expect(page.getByRole('dialog')).toHaveCount(0)
    })
  }

  for (const scheme of ['light', 'dark'] as const) {
    test(`the dialog is a bottom sheet on a phone, ${scheme}`, async ({ page }, testInfo) => {
      await page.emulateMedia({ colorScheme: scheme })
      await routeMove(page, [])
      const toast = await dragToProposal(page)
      await toast.getByRole('button', { name: 'Fill in and move' }).click()
      const dialog = page.getByRole('dialog', { name: `Required to enter ${PROPOSAL.name}` })
      await expect(dialog).toBeVisible()
      // The toast left as the sheet opened: the toast region sits above every modal and
      // would cover Save and move.
      await expect(toast.getByRole('button', { name: 'Fill in and move' })).toHaveCount(0)

      // Phone width with the dialog open: it docks to the bottom edge, full width.
      await page.setViewportSize({ width: 390, height: 844 })
      await expect(dialog).toHaveAttribute('data-placement', 'bottom')
      await expect.poll(async () => {
        const box = (await dialog.boundingBox())!
        return [Math.round(box.x), Math.round(box.width), Math.round(box.y + box.height)]
      }).toEqual([0, 390, 844])
      // Save and move is first and full width; Cancel below it.
      const save = dialog.getByRole('button', { name: 'Save and move' })
      const cancel = dialog.getByRole('button', { name: 'Cancel' })
      // The stacked layout follows the viewport after a render, so wait for it rather than measure once.
      // boundingBox is null while the buttons re-mount, and a throwing poll callback does not retry.
      await expect.poll(async () => {
        const [top, below] = [await save.boundingBox(), await cancel.boundingBox()]
        return top !== null && below !== null && top.y < below.y
      }).toBe(true)
      const s = (await save.boundingBox())!
      const c = (await cancel.boundingBox())!
      expect(s.height).toBeGreaterThanOrEqual(44)
      expect(Math.round(s.width)).toBe(Math.round(c.width))
      await page.screenshot({ path: testInfo.outputPath(`phone-sheet-${scheme}.png`) })
      await expectNoContrastViolations(page)

      // The focus trap keeps Tab inside the sheet.
      await save.focus()
      for (let i = 0; i < 6; i += 1) {
        await page.keyboard.press('Tab')
        expect(await dialog.evaluate((el) => el.contains(document.activeElement))).toBe(true)
      }
      // Escape closes it and focus goes back to the card, never <body>.
      await page.keyboard.press('Escape')
      await expect(dialog).toHaveCount(0)
      await expect.poll(() => page.evaluate(() => document.activeElement?.closest('[data-card-id]')?.getAttribute('data-card-id') ?? null))
        .toBe(String(MOVER.id))
    })
  }
})
