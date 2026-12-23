import { test, expect } from './fixtures/test'
import type { Page, Route } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD } from './fixtures/board'

/**
 * The card's Links and files list (#2890): add a link (provider recognized
 * from the URL, never fetched), pin it, Escape closes the form before the
 * sheet, and Remove waits for the undo window before any DELETE.
 */
const base = `**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}`
const json = (body: unknown, status = 200) => (route: Route) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const user = { id: 1, username: 'testuser', display_name: 'Test User', avatar_url: '' }
const sheetRef = {
  id: 31, url: 'https://docs.google.com/spreadsheets/d/abc/edit', title: 'Affected tenants',
  description: 'Who saw the outage', pinned_at: null, position: 0, created_by: user,
  created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-01T10:00:00Z', imported_from_username: null,
}

async function openCard(page: Page, references: unknown[]) {
  await routeAuth(page)
  await routeBoard(page)
  await page.route(`${base}/`, json(CARD))
  await page.route(`${base}/timeline/**`, json({ count: 0, next: null, previous: null, results: [] }))
  for (const leaf of ['movements', 'comments', 'activity', 'checklist', 'attachments', 'relations', 'blocks']) {
    await page.route(`${base}/${leaf}/`, json([]))
  }
  // Registered after routeBoard(), so it wins over the shared empty stub.
  await page.route(`${base}/references/`, (route) =>
    route.request().method() === 'GET' ? json(references)(route) : route.fallback(),
  )
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  // Links and files starts collapsed (#3175); an empty one is the Add row's Link (#3305), whose
  // form is closed again so the empty zone shows.
  const toggle = page.getByTestId('card-section-toggle-links')
  const addLink = page.getByTestId('card-add-row').getByRole('button', { name: 'Link' })
  // Decide by the stubbed list, not by which control shows first: the section header shows while the
  // list loads and is replaced by the Add row's Link once an empty list arrives (the lazy card sheet,
  // #3374, made that window wide enough to click into).
  const section = page.getByTestId('links-and-files')
  if (references.length) {
    await toggle.click({ timeout: 10_000 })
  } else {
    await addLink.click({ timeout: 10_000 })
    await section.getByRole('button', { name: 'Cancel' }).click()
  }
  await expect(section).toBeVisible({ timeout: 10_000 })
  return section
}

test.describe('card Links and files (#2890)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('adds a recognized link with the POST body the API expects', async ({ page }) => {
    const section = await openCard(page, [])
    await expect(section.getByText('Paste a link, drop a file, or choose one')).toBeVisible()
    let posted: Record<string, unknown> | null = null
    await page.route(`${base}/references/`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      posted = JSON.parse(route.request().postData() ?? '{}')
      return json({ ...sheetRef, ...posted }, 201)(route)
    })
    await section.getByRole('button', { name: 'Add link' }).click()
    const form = section.getByTestId('add-link-form')
    await form.getByLabel('Link').fill('https://docs.google.com/spreadsheets/d/abc/edit')
    await expect(form.getByTestId('add-link-recognized')).toHaveText('Recognized: Google Sheets · docs.google.com')
    await form.getByLabel('Title').fill('Affected tenants')
    await form.getByLabel(/Description/).fill('Who saw the outage')
    await form.getByRole('button', { name: 'Add link' }).click()
    await expect(section.getByRole('link', { name: 'Affected tenants' })).toBeVisible()
    expect(posted).toEqual({
      url: 'https://docs.google.com/spreadsheets/d/abc/edit', title: 'Affected tenants', description: 'Who saw the outage',
    })
    await expect(section.getByTestId('links-row').first()).toContainText('Google Sheets')
    await expect(section.getByTestId('links-files-count')).toHaveText('1')
  })

  test('Escape closes the add-link form first, and the sheet stays open', async ({ page }) => {
    const section = await openCard(page, [])
    await section.getByRole('button', { name: 'Add link' }).click()
    await expect(section.getByTestId('add-link-form')).toBeVisible()
    await page.keyboard.press('Escape')
    await expect(section.getByTestId('add-link-form')).toBeHidden()
    await expect(page.locator('[role="dialog"]').first()).toBeVisible()
  })

  test('Pin sends pinned:true; Remove sends no DELETE until the undo window ends, and Undo keeps the link', async ({ page }) => {
    const section = await openCard(page, [sheetRef])
    const methods: string[] = []
    let patched: Record<string, unknown> | null = null
    await page.route(`${base}/references/${sheetRef.id}/`, async (route) => {
      methods.push(route.request().method())
      if (route.request().method() === 'PATCH') {
        patched = JSON.parse(route.request().postData() ?? '{}')
        return json({ ...sheetRef, pinned_at: '2026-12-05T10:00:00Z' })(route)
      }
      return route.fulfill({ status: 204 })
    })
    await section.getByRole('link', { name: 'Affected tenants' }).hover()
    await section.getByRole('button', { name: 'Pin Affected tenants' }).click()
    await expect(section.getByRole('button', { name: 'Unpin Affected tenants' })).toHaveAttribute('aria-pressed', 'true')
    expect(patched).toEqual({ pinned: true })

    // Escape closes the row menu only, not the sheet behind it, and returns to the trigger.
    const more = section.getByRole('button', { name: 'More actions for Affected tenants' })
    await more.click()
    await expect(page.getByRole('menuitem', { name: 'Copy link' })).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('menu')).toHaveCount(0)
    await expect(more).toBeFocused()
    await more.click()
    await page.getByRole('menuitem', { name: 'Remove' }).click()
    await expect(section.getByTestId('links-undo-row').getByRole('button', { name: 'Undo' })).toBeFocused()
    await expect(section.getByTestId('links-undo-row')).toContainText('Removed Affected tenants')
    await expect(section.getByRole('link', { name: 'Affected tenants' })).toBeHidden()
    await section.getByTestId('links-undo-row').getByRole('button', { name: 'Undo' }).click()
    await expect(section.getByRole('link', { name: 'Affected tenants' })).toBeVisible()
    expect(methods).not.toContain('DELETE')
  })

  test('a long title wraps instead of being cut off (#2747)', async ({ page }) => {
    const long = 'Quarterly reconciliation of every affected tenant across all three regions, with the follow-up owners'
    const section = await openCard(page, [{ ...sheetRef, title: long }])
    const link = section.getByRole('link', { name: long })
    await expect(link).toBeVisible()
    const clipped = await link.evaluate((el) => {
      const p = el.parentElement as HTMLElement
      return p.scrollWidth > p.clientWidth + 1 || getComputedStyle(p).textOverflow === 'ellipsis'
    })
    expect(clipped).toBe(false)
  })
})

test.describe('collapsed section summary at 320px (#3210)', () => {
  test.use({ viewport: { width: 320, height: 800 } })

  test('long unbroken link names wrap under the label and never clip', async ({ page }) => {
    const long = (id: number, title: string) => ({ ...sheetRef, id, title, position: id })
    await openCard(page, [
      long(1, 'Q4roadmapfinalversionthreereviewedbydesignandengineeringleads'),
      long(2, 'Anotherextremelylongreferencenamewithnoreasontostopanywhere'),
      long(3, 'Third'),
    ])
    const toggle = page.getByTestId('card-section-toggle-links')
    await toggle.click()
    await expect(toggle).toHaveAttribute('aria-expanded', 'false')
    const summary = page.getByTestId('card-section-summary-links')
    await expect(summary).toBeVisible()
    const box = await toggle.boundingBox()
    expect(box).not.toBeNull()
    expect(box!.x).toBeGreaterThanOrEqual(0)
    expect(box!.x + box!.width).toBeLessThanOrEqual(320)
    const fits = await toggle.evaluate((el) => el.scrollWidth <= el.clientWidth)
    expect(fits).toBe(true)
    // Every line box of the (inline) summary stays inside the 320px viewport. scrollWidth is 0 on inline elements, so measure rects.
    const rights = await summary.evaluate((el) => Array.from(el.getClientRects()).map((r) => r.right))
    expect(rights.length).toBeGreaterThan(0)
    for (const r of rights) expect(r).toBeLessThanOrEqual(320)
  })
})
