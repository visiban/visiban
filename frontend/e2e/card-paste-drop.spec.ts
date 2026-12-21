import { test, expect } from './fixtures/test'
import type { Page, Route } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, CARD, SITE_CONFIG, USER } from './fixtures/board'

/**
 * Paste and drop onto an open card (#2895), with a mocked clipboard and drop:
 * a pasted screenshot uploads at once and gets a name, a pasted link opens Add
 * link, dropped files upload one after another and Undo all DELETEs them, and
 * the demo sends nothing and says why.
 */
const base = `**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}`
const json = (body: unknown, status = 200) => (route: Route) =>
  route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) })
const user = { id: 1, username: 'testuser', display_name: 'Test User', avatar_url: '' }
const stored = (id: number, title: string) => ({
  id, filename: 'image.png', size: 70, url: `/media/${id}.png`, uploaded_by: user,
  uploaded_at: '2026-12-01T10:00:00Z', title, description: '', pinned_at: null, source: 'upload',
})

async function openCard(page: Page, demo = false) {
  await routeAuth(page)
  await routeBoard(page)
  // The shared fixture user has uploads off; this site has them on.
  for (const path of ['user', 'me']) await page.route(`**/api/v1/auth/${path}/`, json({ ...USER, uploads_enabled: true }))
  if (demo) {
    await page.route('**/api/v1/auth/site-config/', json({ ...SITE_CONFIG, demo_mode: true }))
  }
  await page.route(`${base}/`, json(CARD))
  await page.route(`${base}/timeline/**`, json({ count: 0, next: null, previous: null, results: [] }))
  for (const leaf of ['movements', 'comments', 'activity', 'checklist', 'attachments', 'relations', 'blocks', 'references']) {
    await page.route(`${base}/${leaf}/`, json([]))
  }
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  const dialog = page.getByTestId('card-detail-dialog')
  await expect(dialog).toBeVisible({ timeout: 10_000 })
  return dialog
}

/** Counts attachment POSTs and answers each with a stored file. */
async function routeUploads(page: Page) {
  const posts: string[] = []
  let next = 100
  await page.route(`${base}/attachments/`, async (route) => {
    if (route.request().method() !== 'POST') return route.fallback()
    const body = route.request().postData() ?? ''
    const title = /name="title"\r\n\r\n([^\r]*)/.exec(body)?.[1] ?? ''
    posts.push(title)
    return json(stored(next++, title), 201)(route)
  })
  return posts
}

/** Dispatches a paste or a drag event with real `File`s on the open card's panel. */
async function dispatch(page: Page, type: 'paste' | 'dragenter' | 'dragover' | 'drop', opts: { files?: string[]; text?: string; target?: string }) {
  await page.evaluate(({ type, files, text, target }) => {
    const dt = new DataTransfer()
    for (const name of files ?? []) dt.items.add(new File([new Uint8Array([137, 80, 78, 71])], name, { type: 'image/png' }))
    if (text) dt.setData('text/plain', text)
    const el = document.querySelector(target ?? '[data-testid="card-detail-dialog"]')!
    const event = type === 'paste'
      ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })
      : new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true })
    el.dispatchEvent(event)
  }, { type, ...opts })
}

test.describe('paste and drop onto an open card (#2895)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('a pasted screenshot uploads at once, then Enter saves its name', async ({ page }) => {
    const dialog = await openCard(page)
    const posts = await routeUploads(page)
    let patched: Record<string, unknown> | null = null
    await page.route(`${base}/attachments/100/`, async (route) => {
      patched = JSON.parse(route.request().postData() ?? '{}')
      return json({ ...stored(100, String(patched?.title ?? '')), description: patched?.description ?? '' })(route)
    })
    await dispatch(page, 'paste', { files: ['image.png'] })
    const step = dialog.getByTestId('paste-name-step')
    await expect(step).toBeVisible()
    await expect.poll(() => posts.length).toBe(1)
    expect(posts[0]).toMatch(/^Screenshot /)
    const name = step.getByLabel('Name')
    await expect(name).toBeFocused()
    await name.fill('Login bug')
    await step.getByLabel(/Describe/).fill('The red banner')
    await step.getByLabel(/Describe/).press('Enter')
    await expect(step).toBeHidden()
    await expect.poll(() => patched).toEqual({ title: 'Login bug', description: 'The red banner' })
    // Escape in the name step never closed the sheet; the sheet is still open.
    await expect(dialog).toBeVisible()
  })

  test('a pasted link opens Add link with the address filled and Title focused', async ({ page }) => {
    const dialog = await openCard(page)
    await dispatch(page, 'paste', { text: 'https://docs.google.com/document/d/abc/edit' })
    const form = dialog.getByTestId('add-link-form')
    await expect(form.getByLabel('Link')).toHaveValue('https://docs.google.com/document/d/abc/edit')
    await expect(form.getByLabel('Title')).toBeFocused()
  })

  test('dropped files show the overlay, upload one after another, and Undo all removes them', async ({ page }) => {
    const dialog = await openCard(page)
    const posts = await routeUploads(page)
    const deleted: string[] = []
    await page.route(`${base}/attachments/*/`, async (route) => {
      if (route.request().method() !== 'DELETE') return route.fallback()
      deleted.push(route.request().url())
      return route.fulfill({ status: 204 })
    })
    await dispatch(page, 'dragenter', { files: ['a.png', 'b.png'] })
    // The overlay also carries a sub-line since #3268 (drop on a comment for an inline image).
    await expect(dialog.getByTestId('card-drop-overlay').locator('p').first()).toHaveText('Drop 2 files to add them to Links and files')
    await expect(dialog.getByTestId('card-drop-overlay-sub')).toHaveText('Drop on the description or a comment to put an image there instead')
    await dispatch(page, 'drop', { files: ['a.png', 'b.png'] })
    await expect(dialog.getByTestId('card-drop-overlay')).toBeHidden()
    await expect.poll(() => posts).toEqual(['a.png', 'b.png'])
    const undoRow = dialog.getByTestId('links-add-undo-row')
    await expect(undoRow).toContainText('Added 2 files')
    await undoRow.getByRole('button', { name: 'Undo all' }).click()
    await expect.poll(() => deleted.length).toBe(2)
    await expect(undoRow).toBeHidden()
  })

  test('demo: a pasted or dropped file uploads nothing and the demo reason shows', async ({ page }) => {
    const dialog = await openCard(page, true)
    const posts = await routeUploads(page)
    await dispatch(page, 'dragenter', { files: ['a.png'] })
    await expect(dialog.getByTestId('card-drop-overlay')).toHaveCount(0)
    await dispatch(page, 'drop', { files: ['a.png'] })
    await dispatch(page, 'paste', { files: ['image.png'] })
    await expect(page.getByTestId('card-paste-toast').getByText('This is a shared demo — file uploads are off here.')).toBeVisible()
    await dispatch(page, 'paste', { text: 'https://example.com/spec' })
    await expect(page.getByTestId('card-paste-toast').getByText("This is a shared demo — links and files can't be added here.")).toBeVisible()
    await expect(dialog.getByTestId('add-link-form')).toHaveCount(0)
    expect(posts).toEqual([])
  })
})

for (const width of [390, 320]) {
test.describe(`paste and drop on a ${width} px phone (#2895)`, () => {
  test.use({ viewport: { width, height: 844 }, hasTouch: true })

  test('the Add sheet rows are 56 px tall; the upload row and the name step fit the screen', async ({ page }) => {
    const dialog = await openCard(page)
    // Hold the POST open so the in-flight upload row can be measured.
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    await page.route(`${base}/attachments/`, async (route) => {
      if (route.request().method() !== 'POST') return route.fallback()
      await gate
      return json(stored(100, 'plan.pdf'), 201)(route)
    })
    const fits = async (loc: import('@playwright/test').Locator) => {
      const box = await loc.boundingBox()
      expect(box).not.toBeNull()
      expect(box!.x).toBeGreaterThanOrEqual(0)
      expect(box!.x + box!.width).toBeLessThanOrEqual(width)
    }
    // #3305: an empty Links and files is the Add row's Link; close its form to reach the empty zone.
    const toggle = dialog.getByTestId('card-section-toggle-links')
    const addLink = dialog.getByTestId('card-add-row').getByRole('button', { name: 'Link' })
    await expect(toggle.or(addLink)).toBeVisible({ timeout: 10_000 })
    if (await toggle.isVisible()) {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.tap()
    } else {
      await addLink.tap()
      await dialog.getByTestId('links-and-files').getByRole('button', { name: 'Cancel' }).tap()
    }
    await dialog.getByTestId('links-phone-add').tap()
    const sheet = page.getByTestId('card-add-sheet')
    await expect(sheet).toBeVisible()
    for (const name of ['Take photo', 'Photo library', 'Files', 'Link']) {
      const box = await sheet.getByRole('button', { name, exact: true }).boundingBox()
      expect(box!.height).toBeGreaterThanOrEqual(56)
    }
    await sheet.getByTestId('add-sheet-files').setInputFiles({ name: 'plan.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF') })
    const row = dialog.getByTestId('links-upload-row')
    await expect(row).toBeVisible()
    await fits(row)
    await expect(row.getByRole('button', { name: /Cancel upload of plan\.pdf/ })).toBeVisible()
    release()
    await expect(dialog.getByTestId('links-add-undo-row')).toContainText('Added plan.pdf')
    await fits(dialog.getByTestId('links-add-undo-row'))
    // A pasted screenshot opens the name step at the same width.
    await dispatch(page, 'paste', { files: ['image.png'] })
    const step = dialog.getByTestId('paste-name-step')
    await expect(step).toBeVisible()
    await fits(step)
    await fits(step.getByLabel('Name'))
    await fits(step.getByLabel(/Describe/))
    // Measure the step's own content box (the app shell hides page-level overflow).
    expect(await step.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    for (const name of ['Save', 'Skip']) await fits(step.getByRole('button', { name, exact: true }))
  })
})
}

test.describe('paste and drop on a 768 px touch tablet (#2895)', () => {
  // 768 is above `sm` (640): the desktop Add controls show, the phone Add button does not.
  test.use({ viewport: { width: 768, height: 1024 }, hasTouch: true })

  test('shows Add link and Upload, not the phone Add button', async ({ page }) => {
    const dialog = await openCard(page)
    // #3305: an empty Links and files is the Add row's Link; close its form to reach the empty zone.
    const toggle = dialog.getByTestId('card-section-toggle-links')
    const addLink = dialog.getByTestId('card-add-row').getByRole('button', { name: 'Link' })
    await expect(toggle.or(addLink)).toBeVisible({ timeout: 10_000 })
    if (await toggle.isVisible()) {
      if ((await toggle.getAttribute('aria-expanded')) !== 'true') await toggle.tap()
    } else {
      await addLink.tap()
      await dialog.getByTestId('links-and-files').getByRole('button', { name: 'Cancel' }).tap()
    }
    await expect(dialog.getByTestId('links-phone-add')).toBeHidden()
    await expect(dialog.getByRole('button', { name: 'Add link' }).first()).toBeVisible()
    await expect(dialog.getByRole('button', { name: /^Upload/ }).first()).toBeVisible()
  })
})
