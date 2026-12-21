import { test, expect } from './fixtures/test'
import type { Page } from '@playwright/test'
import { END_OF_LINE, routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SWIMLANE } from './fixtures/board'

// Card exits, drafts and focus (#3155, #3153) and the 320px checks of #3154.

const openBoard = async (page: Page, board = BOARD_FULL) => {
  await routeAuth(page)
  await routeBoard(page, board)
  await page.goto(`/boards/${board.id}`)
  await expect(page.getByText(CARD.title).first()).toBeVisible({ timeout: 10_000 })
}

const openDescriptionEditor = async (page: Page) => {
  await page.getByText(CARD.title).first().click()
  const dialog = page.getByRole('dialog', { name: CARD.title })
  await dialog.getByText(CARD.description).click()
  // The comment composer is a rich editor too since #3268: take the description's.
  const editor = dialog.getByRole('region', { name: 'About' }).locator('div[contenteditable="true"]')
  await editor.click()
  await page.keyboard.press(END_OF_LINE)
  await page.keyboard.type(' unsaved')
  return { dialog, editor }
}

/** Elements under `root` that poke out of it sideways, or clip their own content. */
const sidewaysOverflow = (page: Page, testId: string) =>
  page.getByTestId(testId).evaluate((root) => {
    const bounds = root.getBoundingClientRect()
    return [root, ...Array.from(root.querySelectorAll('*'))]
      .filter((el) => {
        const r = el.getBoundingClientRect()
        if (r.width <= 1 || el.closest('.sr-only')) return false
        // A row that scrolls sideways on purpose (the section jump chips) is not overflow.
        for (let p: Element | null = el; p && p !== root; p = p.parentElement) {
          if (['auto', 'scroll'].includes(getComputedStyle(p).overflowX) && p.classList.contains('overflow-x-auto')) return false
        }
        const clips = el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).overflowX !== 'visible'
          && !el.classList.contains('truncate')
        return r.left < bounds.left - 1 || r.right > bounds.right + 1 || r.right > window.innerWidth + 1 || clips
      })
      .map((el) => `${el.tagName}.${el.getAttribute('class')} ${el.textContent?.slice(0, 40)}`)
  })

test.describe('card exits (#3155, #3153)', () => {
  test('Escape on the hover peek closes it and stays on the board; the next Escape goes back', async ({ page }) => {
    await openBoard(page)
    const url = page.url()
    await page.getByText(CARD.title).first().hover()
    const peek = page.getByRole('dialog', { name: /^Card summary/ })
    await expect(peek).toBeVisible({ timeout: 3_000 })

    await page.keyboard.press('Escape')
    await expect(peek).toHaveCount(0)
    expect(page.url()).toBe(url)
    await expect(page.getByText(CARD.title).first()).toBeVisible()

    await page.keyboard.press('Escape')
    await expect.poll(() => page.url()).not.toBe(url)
  })

  test('a press on an outside control never focuses it while the discard prompt takes over', async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 })
    await openBoard(page)
    const { dialog, editor } = await openDescriptionEditor(page)
    await page.evaluate(() => {
      const seen: string[] = []
      ;(window as unknown as { seenFocus: string[] }).seenFocus = seen
      document.addEventListener('focusin', (e) => seen.push((e.target as HTMLElement).textContent?.trim() ?? ''), true)
    })

    const outside = page.getByRole('button', { name: /^Filters/ })
    await outside.click()
    const prompt = dialog.getByRole('group', { name: 'Discard' })
    await expect(prompt.getByRole('button', { name: 'Keep editing' })).toBeFocused()
    // The only focus move after the press is into the prompt.
    expect(await page.evaluate(() => (window as unknown as { seenFocus: string[] }).seenFocus)).toEqual(['Keep editing'])
    await prompt.getByRole('button', { name: 'Keep editing' }).click()
    await expect(editor).toContainText('unsaved')
  })
})

test.describe('320px checks (#3154)', () => {
  test.use({ viewport: { width: 320, height: 640 }, hasTouch: true })

  test('the discard prompt and Keep editing wrap without overflow', async ({ page }, testInfo) => {
    await openBoard(page)
    const { dialog } = await openDescriptionEditor(page)
    await dialog.getByRole('button', { name: 'Back to board' }).click()
    const prompt = dialog.getByRole('group', { name: 'Discard' })
    await expect(prompt.getByRole('button', { name: 'Keep editing' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('discard-prompt-320.png') })
    expect(await sidewaysOverflow(page, 'card-detail-dialog')).toEqual([])
  })

  test('Filter panel rows, value hits and lane-field hits wrap a long label without overflow', async ({ page }, testInfo) => {
    const long = 'Regulatory jurisdiction and escalation responsibility'
    const field = {
      id: 61, uid: 'sfuid000061', name: long, field_type: 'dropdown', choices: [`${long} value`], position: 0,
      show_on_row: false, is_admin_only: false, is_required: false, help_text: '', band_visibility: 'hidden',
      number_prefix: '', number_suffix: '', number_decimals: null, choice_colors: {}, created_at: '2026-01-01T00:00:00Z',
    }
    const unbroken = { ...field, id: 62, uid: 'sfuid000062', name: 'Antidisestablishmentarianismclassificationidentifier', choices: ['x'], position: 1 }
    await openBoard(page, {
      ...BOARD_FULL,
      swimlane_custom_field_definitions: [field, unbroken],
      swimlanes: [{ ...SWIMLANE, custom_field_values: [{ field_definition: 61, value: `${long} value` }] }],
    } as unknown as typeof BOARD_FULL)

    await page.getByRole('button', { name: /^Filters/ }).click()
    const panel = page.getByRole('dialog', { name: 'Filters' })
    const search = panel.getByRole('textbox', { name: 'Search fields and values to filter' })
    const check = async (name: string) => {
      await page.screenshot({ path: testInfo.outputPath(`${name}.png`) })
      expect(await sidewaysOverflow(page, 'filter-panel'), name).toEqual([])
    }

    await search.fill('jurisdiction')
    await expect(panel.getByRole('list', { name: 'Matching values' })).toBeVisible()
    await check('value-hits-320')
    await search.fill('identifier')
    await expect(panel.getByRole('list', { name: 'Filterable fields' })).toContainText('Antidisestablishment')
    await check('lane-field-hits-320')
    await search.fill('jurisdiction')
    await panel.getByRole('list', { name: 'Matching values' }).getByRole('button').first().click()
    // Reopened, the filter it just set is an Active row.
    await expect(search).toHaveValue('')
    await page.keyboard.press('Escape')
    await expect(panel).toHaveCount(0)
    await page.getByRole('button', { name: /^Filters/ }).click()
    await expect(panel.getByTestId('filter-panel-active')).toBeVisible()
    await check('active-row-320')
  })
})
