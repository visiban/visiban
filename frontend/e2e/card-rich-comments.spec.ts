import { test, expect } from './fixtures/test'
import type { Page } from '@playwright/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD, USER } from './fixtures/board'

// Rich comments (#2896, #3268): a pasted screenshot goes inline and into Links and files once, and
// a mention typed in the rich composer is posted as `@username` in a Markdown body, which is what
// the server reads mentions from (backend boards/tests/test_comment_body_format.py covers the
// notification itself).

// 1x1 transparent PNG.
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64')
const SHOT_ID = 9301

type Comment = { id: number; body: string; body_format: 'plain' | 'markdown'; author: unknown; created_at: string; updated_at: string; imported_from_username: null }

/** Stateful mocks: an upload adds to the attachment list, a post adds to the thread. */
async function routeCard(page: Page) {
  const attachments: Record<string, unknown>[] = []
  const comments: Comment[] = []
  const uploads: string[] = []
  const posts: { body: string; body_format?: string }[] = []
  await routeAuth(page)
  // Inline images need uploads on for this user.
  for (const path of ['user', 'me']) {
    await page.route(`**/api/v1/auth/${path}/`, (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...USER, uploads_enabled: true }) }),
    )
  }
  await routeBoard(page)
  await page.route(`**/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/`, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(CARD) }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/(checklist|relations|activity|movements|blocks|references)\/(\?.*)?$/, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: '[]' }),
  )
  await page.route(/\/api\/v1\/boards\/\d+\/cards\/\d+\/timeline\//, (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, next: null, results: [] }) }),
  )
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/attachments/(\\?.*)?$`), (route) => {
    if (route.request().method() === 'POST') {
      const form = route.request().postData() ?? ''
      uploads.push(/name="source"\r\n\r\n(\w+)/.exec(form)?.[1] ?? '')
      const att = {
        id: SHOT_ID, filename: 'shot.png', size: PNG.length, url: `${new URL(route.request().url()).origin}/e2e-media/shot.png`,
        uploaded_by: BOARD_USER, uploaded_at: '2026-12-20T00:00:00Z', title: '', description: '', pinned_at: null, source: uploads.at(-1) || 'comment',
      }
      attachments.push(att)
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(att) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(attachments) })
  })
  await page.route('**/e2e-media/shot.png', (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG }))
  await page.route(new RegExp(`/api/v1/boards/${BOARD_FULL.id}/cards/${CARD.id}/comments/(\\?.*)?$`), (route) => {
    if (route.request().method() === 'POST') {
      const sent = JSON.parse(route.request().postData() ?? '{}')
      posts.push(sent)
      const c: Comment = {
        id: 700 + comments.length, body: sent.body, body_format: sent.body_format ?? 'plain', author: BOARD_USER,
        created_at: '2026-12-20T00:00:00Z', updated_at: '2026-12-20T00:00:00Z', imported_from_username: null,
      }
      comments.push(c)
      return route.fulfill({ status: 201, contentType: 'application/json', body: JSON.stringify(c) })
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(comments) })
  })
  return { uploads, posts }
}

async function openCard(page: Page) {
  await page.goto(`/boards/${BOARD_FULL.id}`)
  await page.getByText(CARD.title).first().click()
  const dialog = page.getByRole('dialog', { name: /./ })
  await expect(dialog).toBeVisible()
  return dialog
}

test.describe('rich comments (#3268)', () => {
  test.use({ viewport: { width: 1600, height: 900 } })

  test('Pasted screenshot shows inline and once under Links and files', async ({ page }) => {
    const { uploads, posts } = await routeCard(page)
    const dialog = await openCard(page)
    const box = dialog.getByRole('textbox', { name: 'Add a comment' })
    await box.click()
    await box.pressSequentially('Look ')
    // A real paste event carrying an image file, as a screenshot paste does.
    await box.evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const data = new DataTransfer()
      data.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, PNG.toString('base64'))
    await expect(dialog.locator(`[data-inline-image-editor="attachment:${SHOT_ID}"]`)).toBeVisible()
    expect(uploads).toEqual(['comment'])
    await expect(page.getByTestId('card-paste-toast').first()).toContainText('Added shot.png · also in Links and files')

    await dialog.getByRole('button', { name: 'Post' }).click()
    await expect.poll(() => posts.length).toBe(1)
    expect(posts[0].body_format).toBe('markdown')
    expect(posts[0].body).toContain(`](attachment:${SHOT_ID})`)

    // Inline in the thread, and exactly one row under Links and files.
    await dialog.getByRole('tab', { name: /Comments/ }).click()
    const inline = dialog.locator(`[data-inline-image="${SHOT_ID}"]`)
    await expect(inline).toBeVisible()
    await expect(inline.getByRole('img')).toHaveAttribute('src', /e2e-media\/shot\.png$/)
    await dialog.getByRole('tab', { name: 'Card', exact: true }).click()
    const links = dialog.getByTestId('links-and-files')
    await expect(links.getByText('shot.png', { exact: true })).toHaveCount(1)
    await expect(links.getByText(/From a comment/)).toHaveCount(1)
  })

  test('Pasted screenshot in the description edit mode goes inline with source description', async ({ page }) => {
    const { uploads } = await routeCard(page)
    const dialog = await openCard(page)
    await dialog.getByRole('button', { name: 'Edit description' }).click()
    const editor = dialog.locator('[data-paste-target="description"] .tiptap')
    await expect(editor).toBeFocused()
    await editor.evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const data = new DataTransfer()
      data.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, PNG.toString('base64'))
    await expect(dialog.locator(`[data-inline-image-editor="attachment:${SHOT_ID}"]`)).toBeVisible()
    expect(uploads).toEqual(['description'])
    await expect(page.getByTestId('card-paste-toast').first()).toContainText('Added shot.png · also in Links and files')
    // Once under Links and files, with its source named.
    const links = dialog.getByTestId('links-and-files')
    await expect(links.getByText('shot.png', { exact: true })).toHaveCount(1)
    await expect(links.getByText(/In description/)).toHaveCount(1)
    // Link and Image buttons are in the description toolbar.
    await expect(dialog.getByRole('button', { name: 'Insert link' }).first()).toBeVisible()
    await expect(dialog.getByRole('button', { name: 'Insert image' }).first()).toBeVisible()
  })

  test('Mentions still notify from rich comments', async ({ page }) => {
    const { posts } = await routeCard(page)
    const dialog = await openCard(page)
    const box = dialog.getByRole('textbox', { name: 'Add a comment' })
    await box.click()
    await box.pressSequentially(`**Heads up** @${BOARD_USER.username.slice(0, 3)}`)
    // Picked from the autocomplete, as a person would: the editor writes the mention node's Markdown.
    const list = page.getByRole('listbox', { name: 'Mention suggestions' })
    await list.getByRole('option', { name: new RegExp(BOARD_USER.username) }).click()
    await expect(list).toBeHidden()
    await box.pressSequentially('please check')
    await dialog.getByRole('button', { name: 'Post' }).click()
    await expect.poll(() => posts.length).toBe(1)
    // The server finds mentions in a Markdown body by `@username`, so this is what notifies.
    expect(posts[0].body_format).toBe('markdown')
    expect(posts[0].body).toContain(`@${BOARD_USER.username}`)
    await dialog.getByRole('tab', { name: /Comments/ }).click()
    await expect(dialog.getByText(`@${BOARD_USER.username}`, { exact: true }).last()).toHaveClass(/text-info/)
  })
})

test.describe('inline image caption at 320 px (#3268)', () => {
  test.use({ viewport: { width: 320, height: 640 } })

  test('the Rename row keeps its field, Save and Cancel inside the sheet', async ({ page }) => {
    await routeCard(page)
    const dialog = await openCard(page)
    const box = dialog.getByRole('textbox', { name: 'Add a comment' })
    await box.click()
    await box.evaluate((el, b64) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))
      const data = new DataTransfer()
      data.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
      el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }))
    }, PNG.toString('base64'))
    await expect(dialog.locator(`[data-inline-image-editor="attachment:${SHOT_ID}"]`)).toBeVisible()
    await dialog.getByRole('button', { name: 'Post' }).click()
    await dialog.getByRole('tab', { name: /Comments/ }).click()
    await dialog.getByRole('button', { name: 'Rename shot.png' }).click()
    const field = dialog.getByRole('textbox', { name: 'Name of shot.png' })
    // A long name is what overflows a row that cannot shrink.
    await field.fill('a-very-long-screenshot-name-that-needs-to-wrap-or-shrink-on-a-phone.png')
    const parts = [field, dialog.getByRole('button', { name: 'Save', exact: true }), dialog.getByRole('button', { name: 'Cancel', exact: true })]
    const sheet = await dialog.boundingBox()
    for (const part of parts) {
      const r = await part.boundingBox()
      expect(r!.x).toBeGreaterThanOrEqual(sheet!.x)
      expect(r!.x + r!.width).toBeLessThanOrEqual(sheet!.x + sheet!.width)
    }
    // The app shell is overflow-hidden, so a page-level scrollWidth cannot fail: measure the sheet's
    // nearest scrolling ancestor of the field, and the dialog itself.
    const overflow = await field.evaluate((el) => {
      let n: HTMLElement | null = el.parentElement
      const out: number[] = []
      while (n) {
        out.push(n.scrollWidth - n.clientWidth)
        if (n.getAttribute('role') === 'dialog') break
        n = n.parentElement
      }
      return Math.max(...out)
    })
    expect(overflow).toBeLessThanOrEqual(0)
  })
})
