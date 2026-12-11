import { test, expect } from './fixtures/test'
import { routeAuth } from './helpers'

// #3024: Home's create actions, ⌘K to their dialogs, and the empty live regions.

const modifier = process.platform === 'darwin' ? 'Meta' : 'Control'

test.beforeEach(async ({ page }) => {
  await routeAuth(page)
})

test('the empty load and action error regions add no band under the greeting', async ({ page }) => {
  await page.goto('/')
  const heading = page.getByRole('heading', { name: 'All boards' })
  await expect(heading).toBeVisible()
  const gaps = await page.getByTestId('dashboard-action-error').evaluate((actionError) => {
    const column = actionError.parentElement as HTMLElement
    const inFlow = Array.from(column.children).filter((el) => getComputedStyle(el).position !== 'absolute')
    return {
      first: inFlow[0].getBoundingClientRect().top - column.getBoundingClientRect().top,
      padding: parseFloat(getComputedStyle(column).paddingTop),
      regions: [actionError, actionError.previousElementSibling as Element].map((el) => getComputedStyle(el).position),
    }
  })
  expect(gaps.regions).toEqual(['absolute', 'absolute'])
  // The first in-flow child starts the column: nothing empty sits above it.
  expect(Math.abs(gaps.first - gaps.padding)).toBeLessThanOrEqual(1)
})

for (const [command, dialog] of [['New board', 'New Board'], ['Import board', 'Import Board'], ['New group', 'New Group']] as const) {
  test(`⌘K ${command} opens its dialog with focus inside it`, async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { name: 'All boards' })).toBeVisible()
    await page.keyboard.press(`${modifier}+k`)
    const input = page.getByRole('combobox', { name: 'Command palette search' })
    await input.fill(command)
    await expect(page.getByRole('option', { name: command, exact: true })).toBeVisible()
    await page.keyboard.press('Enter')
    const opened = page.getByRole('dialog', { name: dialog })
    await expect(opened).toBeVisible()
    await expect(input).toHaveCount(0)
    await expect.poll(() => opened.evaluate((el) => el.contains(document.activeElement))).toBe(true)
  })
}

test('the header controls fit a 320px phone with Import still there', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 700 })
  await page.goto('/')
  const banner = page.getByRole('banner')
  await expect(banner.getByRole('button', { name: 'Import' })).toBeVisible()
  await expect(banner.getByRole('button', { name: 'New board' })).toBeHidden()
  // The header does not clip, so a page scrollWidth check cannot see this: measure each control.
  const outside = await banner.evaluate((header) => Array.from(header.querySelectorAll('button, a'))
    .map((el) => ({ name: el.getAttribute('aria-label') ?? el.textContent ?? '', box: el.getBoundingClientRect() }))
    .filter(({ box }) => box.width > 0 && (box.left < -0.5 || box.right > window.innerWidth + 0.5))
    .map(({ name }) => name))
  expect(outside).toEqual([])
})
