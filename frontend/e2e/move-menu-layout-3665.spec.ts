import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, COLUMN_DONE, COLUMN_TODO } from './fixtures/board'

// #3665: a Move to… row whose column would refuse the card shows the whole column name, its rules and the warning on
// normal wrapped lines. The warning used to sit beside the name and squeeze it to zero width, a letter a line. The
// page never scrolls (the shell clips), so the row, its lines and the menu are measured, not the page.
const FIELDS = ['Design review sign-off', 'Security questionnaire answered', 'Estimate agreed with the customer', 'Release notes draft'].map((name, i) => ({
  id: 600 + i, uid: `fld00006${i}aa`, name, field_type: 'text', position: i, field_set: null, choices: [], is_required: false,
}))
const requirement = (i: number) => ({ uid: `req00000006${i}`, field_uid: FIELDS[i].uid, field_set_uid: null, operator: 'filled', operand: null, position: i })
const ONE = {
  ...COLUMN_TODO, id: 31, uid: 'col0000031o', name: 'Review', position: 1, entry_enforcement: 'block', entry_requirements: [requirement(0)],
}
const LONG = {
  ...COLUMN_TODO, id: 32, uid: 'col0000032l', name: 'Waiting for the external security review board to answer', position: 2, wip_limit: 5,
  entry_enforcement: 'block', entry_requirements: FIELDS.map((_, i) => requirement(i)),
}
const WORD = {
  ...COLUMN_TODO, id: 33, uid: 'col0000033w', name: 'Donaudampfschifffahrtsgesellschaftsvorstand', position: 3, entry_enforcement: 'hard', entry_requirements: [requirement(0)],
}
const BOARD = {
  ...BOARD_FULL,
  columns: [COLUMN_TODO, ONE, LONG, WORD, { ...COLUMN_DONE, position: 4 }],
  cards: [CARD],
  custom_field_definitions: FIELDS,
  custom_field_sets: [],
} as unknown as typeof BOARD_FULL

/** Opens Move to… from the card's menu. */
async function openMoveMenu(page: Page) {
  await page.goto(`/boards/${BOARD.id}`)
  const face = page.locator(`[data-card-id="${CARD.id}"]`)
  await expect(face).toBeVisible({ timeout: 10_000 })
  await face.focus()
  await page.keyboard.press('Shift+F10')
  await page.getByRole('menuitem', { name: /^Move to…/ }).click()
  const menu = page.getByTestId('card-context-submenu')
  await expect(menu).toBeVisible()
  return menu
}

for (const width of [320, 390, 768, 1440]) {
  test(`Move to… rows that would refuse the card are readable at ${width}px`, async ({ page }, testInfo) => {
    await page.setViewportSize({ width, height: 900 })
    await routeAuth(page)
    await routeBoard(page, BOARD)
    const menu = await openMoveMenu(page)

    const box = (await menu.boundingBox())!
    expect(box.x).toBeGreaterThanOrEqual(0)
    expect(box.x + box.width).toBeLessThanOrEqual(width)
    // Nothing is cut off sideways inside the menu.
    expect(await menu.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0)

    for (const column of [ONE, LONG, WORD]) {
      const row = menu.getByRole('menuitem', { name: new RegExp(`^${column.name}`) })
      await row.scrollIntoViewIfNeeded()
      const measured = await row.evaluate((el, name) => {
        const line = (node: Element) => {
          const range = document.createRange()
          range.selectNodeContents(node)
          const text = range.getBoundingClientRect()
          const own = node.getBoundingClientRect()
          const outer = el.getBoundingClientRect()
          return {
            text: node.textContent, width: own.width, top: own.top, bottom: own.bottom,
            lines: Math.round(own.height / parseFloat(getComputedStyle(node).lineHeight)),
            inside: text.left >= outer.left - 1 && text.right <= outer.right + 1 && text.bottom <= outer.bottom + 1,
            clipped: node.scrollWidth > node.clientWidth + 1,
          }
        }
        const label = Array.from(el.querySelectorAll('span')).find((s) => s.childElementCount === 0 && s.textContent === name)!
        return {
          height: el.getBoundingClientRect().height,
          dot: el.querySelector('span.rounded-full')!.getBoundingClientRect().bottom,
          name: line(label),
          rules: line(el.querySelector('[data-testid="move-rules"]')!),
          warning: line(el.querySelector('[data-testid="move-refusal"]')!),
        }
      }, column.name)
      const { name, rules, warning, height, dot } = measured
      for (const part of [name, rules, warning]) {
        expect(part, column.name).toMatchObject({ inside: true, clipped: false })
        // Wrapped by words, not a letter a line: about 20 characters or more to a line.
        expect(part.lines, `${column.name}: ${part.text}`).toBeLessThanOrEqual(Math.ceil(part.text!.length / 20) + 1)
      }
      expect(name.width).toBeGreaterThan(80)
      // The color dot belongs to the name, so it sits beside its first line.
      expect(dot).toBeLessThan(name.top + 20)
      expect(rules.top).toBeGreaterThanOrEqual(name.bottom - 1)
      expect(warning.top).toBeGreaterThanOrEqual(rules.bottom - 1)
      // It was 496px for a one-word name and one rule.
      if (column === ONE) expect(height).toBeLessThan(130)
    }
    // Rows with no warning are as before.
    await expect(menu.getByRole('menuitem', { name: /^Done/ }).getByTestId('move-refusal')).toHaveCount(0)
    await page.screenshot({ path: testInfo.outputPath(`move-menu-${width}.png`) })
  })
}
