import AxeBuilder from '@axe-core/playwright'
import { test, expect, type Page } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, COLUMN_TODO } from './fixtures/board'

// Column settings on a phone (#3115): a full-screen sheet with the section list first, then one section at a time,
// with 44px targets. jsdom evaluates no media query and lays nothing out, so the sheet is measured here, at the two
// phone widths the issue names (390 and 320).

const POLICY = { v: 1, entry: ['Has an owner'], done: ['Reviewed'], mode: 'advisory' }
const BOARD = { ...BOARD_FULL, columns: BOARD_FULL.columns.map((c) => (c.id === COLUMN_TODO.id ? { ...c, policy: POLICY, wip_limit: 4 } : c)) } as unknown as typeof BOARD_FULL
const SECTIONS = ['General', 'Limits & aging', 'Entering this column', 'Completion', 'Sub-columns & checks']

// The same WCAG tags a11y.spec.ts scans with, limited to the sheet. The entrance fade is waited out first, since
// axe would otherwise measure contrast on half-opaque text.
async function scan(page: Page): Promise<void> {
  await page.waitForFunction(() => document.getAnimations().every((a) => a.playState !== 'running'))
  const { violations } = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(' ')).join(', ')}`)).toEqual([])
}

// Controls under 44px in their smaller dimension inside the dialog. A native checkbox or radio is measured by its
// <label> row, which is the touch target (frontend/CLAUDE.md § Phone layout).
async function smallControls(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = []
    const root = document.querySelector('[role="dialog"]')
    root?.querySelectorAll('button, a, [role="tab"], input, textarea, select, [role="combobox"]').forEach((el) => {
      const isCheck = el instanceof HTMLInputElement && (el.type === 'checkbox' || el.type === 'radio')
      const r = ((isCheck && el.closest('label')) || el as HTMLElement).getBoundingClientRect()
      if (r.width === 0 && r.height === 0) return
      if (Math.min(r.width, r.height) < 43.5) out.push(`${el.tagName} ${(el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30)} ${Math.round(r.width)}x${Math.round(r.height)}`)
    })
    return Array.from(new Set(out))
  })
}

for (const width of [390, 320]) {
  test.describe(`Column settings phone sheet at ${width}px (#3115)`, () => {
    test.use({ viewport: { width, height: 740 }, hasTouch: true })

    test.beforeEach(async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, BOARD)
      await page.goto(`/boards/${BOARD.id}`)
      await page.getByTestId('phone-column-actions-toggle').click()
    })

    test('opens full screen on the section list, then one section at a time, with 44px targets and no sideways scroll', async ({ page }) => {
      await page.getByTestId('phone-column-actions').click()
      const dialog = page.getByRole('dialog', { name: 'Column settings' })
      await expect(dialog).toBeVisible()
      const box = (await dialog.boundingBox())!
      expect(box.x).toBeLessThanOrEqual(0.5)
      expect(box.width).toBeGreaterThanOrEqual(width - 1)

      // The section list comes first, every entry with its current value.
      const tabs = dialog.getByRole('tab')
      await expect(tabs).toHaveCount(SECTIONS.length)
      for (const [i, name] of SECTIONS.entries()) await expect(tabs.nth(i)).toHaveAccessibleName(new RegExp(`^${name}`))
      await expect(tabs.nth(1)).toHaveAccessibleName(/WIP 4/)
      expect(await smallControls(page)).toEqual([])

      for (const name of SECTIONS) {
        await dialog.getByRole('tab', { name }).click()
        // One section at a time: the list is gone and the section is a named region.
        await expect(dialog.getByRole('region', { name })).toBeVisible()
        await expect(dialog.getByRole('tab')).toHaveCount(0)
        // Nothing pokes out past the sheet's right edge (sr-only text is clipped to 1px on purpose and skipped).
        const overflow = await dialog.evaluate((el) => {
          const right = el.getBoundingClientRect().right
          return Array.from(el.querySelectorAll<HTMLElement>('*'))
            .filter((n) => !n.closest('.sr-only') && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().right > right + 0.5)
            .map((n) => `${n.tagName} "${(n.textContent || n.getAttribute('aria-label') || '').trim().slice(0, 30)}" right=${Math.round(n.getBoundingClientRect().right)}`)
        })
        expect(overflow, `${name}: past the sheet's right edge`).toEqual([])
        expect(await smallControls(page), `${name}: controls under 44px`).toEqual([])
        await dialog.getByRole('button', { name: 'Sections' }).click()
        await expect(dialog.getByRole('tab', { name })).toBeVisible()
      }
    })

    for (const theme of ['light', 'dark'] as const) {
      test(`the sheet has no axe violations, ${theme}`, async ({ page }) => {
        await page.addInitScript((t) => localStorage.setItem('user:prefs:theme', t), theme)
        await page.reload()
        await page.getByTestId('phone-column-actions-toggle').click()
        await page.getByTestId('phone-column-actions').click()
        const dialog = page.getByRole('dialog', { name: 'Column settings' })
        await scan(page)
        for (const name of SECTIONS) {
          await dialog.getByRole('tab', { name }).click()
          await expect(dialog.getByRole('region', { name })).toBeVisible()
          await scan(page)
          await dialog.getByRole('button', { name: 'Sections' }).click()
        }
      })
    }

    test('Column actions keep a 44px Delete column…, since the dialog has none', async ({ page }) => {
      const del = page.getByTestId('phone-column-delete')
      await expect(del).toHaveText('Delete column…')
      expect((await del.boundingBox())!.height).toBeGreaterThanOrEqual(43.5)
      await page.getByTestId('phone-column-actions').click()
      const dialog = page.getByRole('dialog', { name: 'Column settings' })
      for (const name of SECTIONS) {
        await dialog.getByRole('tab', { name }).click()
        await expect(dialog.getByRole('button', { name: /delete/i })).toHaveCount(0)
        await dialog.getByRole('button', { name: 'Sections' }).click()
      }
    })
  })
}

// Desktop and tablet (#3115, AC10): the two-pane dialog stays inside the viewport and no section scrolls sideways.
for (const width of [1440, 1280, 768]) {
  test.describe(`Column settings dialog at ${width}px (#3115)`, () => {
    test.use({ viewport: { width, height: 800 } })

    test('fits the viewport on every section with no sideways overflow', async ({ page }) => {
      await routeAuth(page)
      await routeBoard(page, BOARD)
      await page.goto(`/boards/${BOARD.id}`)
      await page.getByText(COLUMN_TODO.name).first().dblclick()
      const dialog = page.getByRole('dialog', { name: 'Column settings' })
      await expect(dialog).toBeVisible()
      for (const name of SECTIONS) {
        await dialog.getByRole('tab', { name }).click()
        await expect(dialog.getByRole('tabpanel', { name })).toBeVisible()
        // Polled: the dialog scales in, so an early box is smaller and offset.
        await expect.poll(async () => {
          const box = (await dialog.boundingBox())!
          return box.x >= 0 && box.y >= 0 && box.x + box.width <= width + 0.5 && box.y + box.height <= 800.5
        }, { message: `${name}: dialog inside the viewport` }).toBe(true)
        const overflow = await dialog.evaluate((el) => {
          const right = el.getBoundingClientRect().right
          return Array.from(el.querySelectorAll<HTMLElement>('*'))
            .filter((n) => !n.closest('.sr-only') && n.getBoundingClientRect().width > 0 && n.getBoundingClientRect().right > right + 0.5)
            .map((n) => `${n.tagName} "${(n.textContent || n.getAttribute('aria-label') || '').trim().slice(0, 30)}"`)
        })
        expect(overflow, `${name}: past the dialog's right edge`).toEqual([])
        const sideways = await dialog.getByRole('tabpanel', { name }).evaluate((el) => el.scrollWidth - el.clientWidth)
        expect(sideways, `${name}: the section scrolls sideways`).toBeLessThanOrEqual(0)
      }
    })
  })
}
