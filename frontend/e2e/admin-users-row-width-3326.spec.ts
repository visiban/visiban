import { test, expect, type Page } from './fixtures/test'
import { routeAuth } from './helpers'
import { BOARD_USER } from './fixtures/board'

// #3326 — Site admin → Users: beside the settings nav the row is much narrower than the viewport,
// so the email column (flex-basis 0) collapsed to one character per line at 1285px and 1440px.
// jsdom has no layout, so the widths are measured here. The shell is overflow-hidden, so the rows and
// the list well are measured rather than the page.

const ELENA = 'elena.sokolova@meridiancloud.example'
const LONG = 'bartholomew.featheringstonehaugh@meridiancloud-emea.example'

const base = {
  display_name: '', first_name: '', last_name: '', avatar_url: '', is_active: true, is_site_admin: false,
  can_access_all_content: false, is_superuser: false, must_change_password: false, has_completed_tour: true,
  date_joined: '2024-01-01T00:00:00Z', last_login: '2026-09-30T00:00:00Z' as string | null, owned_boards: [],
}
const rows = [
  { ...base, id: BOARD_USER.id, username: BOARD_USER.username, display_name: BOARD_USER.display_name, email: 'test@example.com', is_site_admin: true },
  { ...base, id: 2, username: 'demo1', display_name: 'Demo One', email: 'demo1@visiban.example' },
  { ...base, id: 3, username: 'elena', display_name: 'Elena Sokolova', email: ELENA },
  { ...base, id: 4, username: 'bart', display_name: 'Bartholomew', email: LONG },
  { ...base, id: 5, username: 'maximiliana', display_name: 'Maximiliana Alexandrovna Featheringstonehaugh-Worthington', email: 'max@visiban.example', last_login: null },
  { ...base, id: 6, username: 'badges', display_name: 'All Badges', email: 'badges@visiban.example', is_site_admin: true, can_access_all_content: true, must_change_password: true },
  { ...base, id: 7, username: 'gone', display_name: 'Gone Person', email: 'gone@visiban.example', is_active: false },
  // The viewer is not a superuser, so this row carries the superuser-only note.
  { ...base, id: 8, username: 'root', display_name: 'Root Account', email: 'root@visiban.example', is_superuser: true, is_site_admin: true },
]

async function openUsers(page: Page, width: number) {
  await page.setViewportSize({ width, height: 900 })
  await routeAuth(page)
  await page.route('**/api/v1/auth/user/', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...BOARD_USER, is_site_admin: true, is_superuser: false }) }),
  )
  await page.route('**/api/v1/admin/**', (route) =>
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ count: 0, offset: 0, page_size: 50, results: [] }) }),
  )
  await page.route('**/api/v1/admin/users/**', (route) =>
    route.fulfill({
      status: 200, contentType: 'application/json',
      body: JSON.stringify({
        count: rows.length, offset: 0, page_size: 50, results: rows,
        counts: { all: 8, active: 7, deactivated: 1, admins: 3, inactive: 0 },
        activity: { active_7d: 6, active_30d: 6, active_90d: 6, never_signed_in: 1 },
      }),
    }),
  )
  await page.goto('/admin?tab=users')
  await expect(page.getByRole('checkbox', { name: 'Select Gone Person' })).toBeVisible()
}

/** Boxes of each row's parts, in CSS px. */
async function measure(page: Page) {
  return page.getByRole('list', { name: 'Users' }).evaluate((list) => {
    const box = (el: Element) => el.getBoundingClientRect()
    return {
      wellOverflow: list.scrollWidth - list.clientWidth,
      rows: Array.from(list.querySelectorAll(':scope > li')).map((li) => {
        const row = li.firstElementChild as HTMLElement
        const email = row.querySelector('span[title*="@"]') as HTMLElement
        const dates = Array.from(row.querySelectorAll('span')).find((s) => s.firstElementChild?.textContent?.startsWith('Joined '))!
        const pill = row.querySelector('[data-tone]')!
        const rowBox = box(row)
        const outside = Array.from(row.querySelectorAll('*')).filter((el) => {
          const b = box(el)
          return b.width > 1 && (b.right > rowBox.right + 0.5 || b.left < rowBox.left - 0.5)
        }).length
        return {
          email: email.title,
          emailWidth: box(email).width,
          emailLines: Math.round(box(email).height / parseFloat(getComputedStyle(email).lineHeight)),
          rowHeight: rowBox.height,
          rowWidth: rowBox.width,
          rowOverflow: row.scrollWidth - row.clientWidth,
          outside,
          datesX: box(dates).x,
          pillX: box(pill).x,
        }
      }),
    }
  })
}

const spread = (xs: number[]) => Math.max(...xs) - Math.min(...xs)

for (const width of [640, 768, 1024, 1285, 1440, 1920]) {
  test(`Users rows keep the email readable at ${width}px (#3326)`, async ({ page }) => {
    await openUsers(page, width)
    const m = await measure(page)
    await expect(page.locator('[id^="superuser-row-note-"]')).toBeVisible()
    // Quiet row actions stay on one line each.
    for (const name of [/^Deactivate /, /^Demote admin /, /^Reactivate /, /^Make admin /]) {
      expect((await page.getByRole('button', { name }).first().boundingBox())!.height).toBeLessThanOrEqual(36)
    }
    expect(m.wellOverflow).toBeLessThanOrEqual(0)
    for (const r of m.rows) {
      // A normal address sits on one line; a very long one wraps in full-width chunks.
      expect(r.emailLines, r.email).toBeLessThanOrEqual(r.email === LONG ? 2 : 1)
      expect(r.emailWidth, r.email).toBeGreaterThan(90)
      expect(r.rowHeight, r.email).toBeLessThanOrEqual(190)
      expect(r.rowOverflow, r.email).toBeLessThanOrEqual(0)
      expect(r.outside, r.email).toBe(0)
    }
    // The dates and the status pill line up down the list, the You row included.
    expect(spread(m.rows.map((r) => r.datesX))).toBeLessThanOrEqual(1)
    expect(spread(m.rows.map((r) => r.pillX))).toBeLessThanOrEqual(1)
  })
}

for (const width of [390, 320]) {
  test(`Users rows stay inside the list at ${width}px (#3326)`, async ({ page }) => {
    await openUsers(page, width)
    const m = await measure(page)
    // On phones the superuser-only note moves under the identity, and the ⋯ button is described by it.
    await expect(page.locator('#superuser-row-note-8')).toBeVisible()
    await expect(page.getByRole('button', { name: 'More actions for Root Account' })).toHaveAccessibleDescription(/Only a superuser/)
    expect(m.wellOverflow).toBeLessThanOrEqual(0)
    for (const r of m.rows) {
      expect(r.rowOverflow, r.email).toBeLessThanOrEqual(0)
      expect(r.outside, r.email).toBe(0)
      // The pill sits under the identity, so the email keeps a column it can be read in.
      expect(r.emailWidth, r.email).toBeGreaterThanOrEqual(90)
    }
  })
}

// #3482 — the two cosmetic leftovers: the wrapped pill's alignment and the section header on phones.
test('the wrapped status pill lines up with the identity text at 768px (#3482)', async ({ page }) => {
  await openUsers(page, 768)
  const items = page.getByRole('list', { name: 'Users' }).locator(':scope > li')
  for (const li of await items.all()) {
    const email = (await li.locator('span[title*="@"]').boundingBox())!
    const pill = (await li.locator('[data-tone]').boundingBox())!
    // The row has wrapped (the pill is below the email), and the two share a left edge.
    expect(pill.y).toBeGreaterThanOrEqual(email.y + email.height)
    expect(Math.abs(pill.x - email.x)).toBeLessThanOrEqual(1)
  }
})

test('the Users header buttons drop below the description at 320px (#3482)', async ({ page }) => {
  await openUsers(page, 320)
  const description = (await page.getByText('Add people, change roles, and deactivate accounts.').boundingBox())!
  for (const name of ['Add user', 'Invite people']) {
    const button = (await page.getByRole('button', { name }).boundingBox())!
    expect(button.y, name).toBeGreaterThanOrEqual(description.y + description.height)
  }
  expect(description.width).toBeGreaterThanOrEqual(192)
})
