import { test, expect } from './fixtures/test'
import { BOARD_LIST_ITEM } from './fixtures/board'
import AxeBuilder from '@axe-core/playwright'
import { routeAuth } from './helpers'

// #3035: phone drill-down, read-only view and the empty, loading, error and no-results states.

const owner = BOARD_LIST_ITEM.owner
const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString()
let nextId = 1
function grp(name: string, parent: number | null, extra: Record<string, unknown> = {}) {
  return {
    id: nextId++, name, parent, parent_name: null as string | null, owner, description: '', member_preview: [owner], member_count: 8,
    board_count: 3, subgroup_count: 0, navigation_only: false, is_starred: false, can_place_boards: false,
    health_status: null, effective_health_status: 'on_track', health_status_source: { id: 1, name: 'Acme Corp' },
    health_status_changed_at: null, health_status_changed_by: null, health_status_note: null, health_review_days: null,
    health_review_due_at: null, shared_labels: [], allowed_priorities: [], default_board_member_role: 'member',
    created_at: ago(90), current_user_role: 'member', current_user_role_source: null, ...extra,
  }
}
const acme = grp('Acme Corp', null, { health_status: 'on_track', health_status_source: null, health_status_changed_at: ago(3), can_place_boards: true, current_user_role: 'admin', member_count: 142, board_count: 4, description: 'The whole company.' })
const eng = grp('Engineering', acme.id, { can_place_boards: true, current_user_role: 'admin', current_user_role_source: null, health_status: 'on_track', health_status_source: null, health_status_changed_at: ago(20) })
const platform = grp('Platform', eng.id, { can_place_boards: true, current_user_role: 'admin', current_user_role_source: { id: eng.id, name: 'Engineering' } })
const infra = grp('Infrastructure', platform.id, { health_status: 'at_risk', effective_health_status: 'at_risk', health_status_source: null, can_place_boards: true, current_user_role: 'admin', current_user_role_source: { id: eng.id, name: 'Engineering' }, is_starred: true })
const backup = grp('Backup and recovery', infra.id, { can_place_boards: true, current_user_role: 'admin', current_user_role_source: { id: eng.id, name: 'Engineering' }, board_count: 2, member_count: 3 })
const backend = grp('Backend', eng.id, { health_status: 'off_track', effective_health_status: 'off_track', health_status_source: null, can_place_boards: true, current_user_role: 'admin', is_starred: true })
const product = grp('Product', acme.id)
const design = grp('Design', product.id, { can_place_boards: true, current_user_role: 'admin', is_starred: true, board_count: 4, member_count: 12, description: 'Product design, research ops and the shared component library.' })
const research = grp('Research', product.id, { board_count: 2, member_count: 6 })
const roadmap = grp('Roadmap and planning with a deliberately long name that has to wrap on a phone', product.id, { board_count: 0, member_count: 14 })
const north = grp('Northwind Partners', null, { navigation_only: true, member_count: 0, board_count: 0, effective_health_status: null, health_status_source: null, current_user_role: null, member_preview: [] })
const joint = grp('Joint delivery', north.id)
const oss = grp('Open source community', null, { effective_health_status: null, health_status_source: null })
const GROUPS = [acme, eng, platform, infra, backup, backend, product, design, research, roadmap, north, joint, oss]
for (const g of GROUPS) {
  g.subgroup_count = GROUPS.filter((c) => c.parent === g.id).length
  g.parent_name = GROUPS.find((p) => p.id === g.parent)?.name ?? null
}

const json = (body: unknown) => ({ status: 200, contentType: 'application/json', body: JSON.stringify(body) })

let listed: unknown[] = GROUPS
let listStatus = 200
test.beforeEach(async ({ page }) => {
  listed = GROUPS
  listStatus = 200
  await page.emulateMedia({ reducedMotion: 'reduce' })
  await routeAuth(page)
  // The page listens on the selected group's channel; answer it here so the
  // dev proxy never reaches a real backend that would reject the socket.
  await page.routeWebSocket(/\/ws\/groups\/\d+\/$/, (ws) => { ws.send(JSON.stringify({ event: 'connected', data: {} })) })
  await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, (r) => (listStatus === 200 ? r.fulfill(json({ count: listed.length, results: listed })) : r.fulfill({ status: listStatus, contentType: 'application/json', body: '{}' })))
  await page.route(/\/api\/v1\/boards\/(\?[^/]*)?$/, (r) => r.fulfill(json({ count: 1, next: null, previous: null, results: [{ ...BOARD_LIST_ITEM, id: 101, name: 'Design reviews', group: design.id, group_name: 'Design' }] })))
  await page.route(/\/api\/v1\/groups\/\d+\/boards\/$/, (r) => r.fulfill(json([
    { ...BOARD_LIST_ITEM, id: 101, name: 'Design reviews', card_count: 12 },
    { ...BOARD_LIST_ITEM, id: 102, name: 'Component backlog', card_count: 9 },
  ])))
})

const SHOTS = 'test-results/3035-shots'

// The app marks the theme as synced after the first load and then trusts the account's
// (light) value, so a second goto would drop back to light. Clearing the sentinel on every
// load keeps the local choice authoritative across navigations.
async function forceTheme(page: import('@playwright/test').Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => {
    localStorage.setItem('user:prefs:theme', t)
    localStorage.removeItem('user:prefs:theme-synced')
  }, theme)
}
async function expectTheme(page: import('@playwright/test').Page, theme: 'light' | 'dark') {
  await expect(page.locator('html')).toHaveAttribute('data-theme', theme)
}
async function settle(page: import('@playwright/test').Page) {
  await expect(page.getByText('Loading boards…')).toHaveCount(0)
}
const readOnly = GROUPS.filter((g) => g.id !== north.id && g.id !== joint.id).map((g) => ({ ...g, can_place_boards: false, current_user_role: 'member', current_user_role_source: null }))

async function noAxeViolations(page: import('@playwright/test').Page) {
  const r = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze()
  expect(r.violations.map((v) => `${v.id}: ${v.nodes.length} ${v.nodes.map((n) => n.target.join(' ') + ' ' + (n.any[0]?.message ?? '')).join(' | ')}`)).toEqual([])
}

for (const theme of ['light', 'dark'] as const) {
  for (const width of [390, 320, 768]) {
    // Touch and a coarse pointer, as the phone plan asks: the 44 px targets only apply there.
    test.describe(`touch ${width}`, () => {
    test.use({ hasTouch: true, isMobile: false })
    test(`phone drill-down and detail at ${width} (${theme})`, async ({ page }) => {
      await forceTheme(page, theme)
      await page.setViewportSize({ width, height: 844 })
      await page.goto('/groups')
      const phone = width < 640
      if (!phone) {
        await expect(page.getByRole('tree', { name: 'Groups' })).toBeVisible()
        await expectTheme(page, theme)
        await page.screenshot({ path: `${SHOTS}/768-${theme}.png` })
        await noAxeViolations(page)
        return
      }
      await expect(page.getByRole('tree')).toHaveCount(0)
      await page.getByRole('button', { name: 'Open subgroups of Acme Corp' }).click()
      await page.getByRole('button', { name: 'Open subgroups of Engineering' }).click()
      await expect(page).toHaveURL(new RegExp(`in=${eng.id}`))
      await expect(page.getByRole('heading', { level: 2, name: 'Engineering' })).toBeFocused()
      // Every control is at least 44 px; rows at least 56; nothing overflows sideways.
      for (const b of await page.getByRole('list', { name: 'Subgroups of Engineering' }).getByRole('button').all()) {
        const box = (await b.boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(44)
      }
      for (const li of await page.getByRole('list', { name: 'Subgroups of Engineering' }).getByRole('listitem').all()) {
        expect((await li.boundingBox())!.height).toBeGreaterThanOrEqual(56)
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(0)
      const bar = page.getByRole('button', { name: '+ New subgroup in Engineering' })
      const barBox = (await bar.boundingBox())!
      expect(barBox.y + barBox.height).toBeLessThanOrEqual(844)
      expect(barBox.height).toBeGreaterThanOrEqual(44)
      await expectTheme(page, theme)
      await page.screenshot({ path: `${SHOTS}/phone-drill-down-${width}-${theme}.png` })
      await noAxeViolations(page)

      await page.getByRole('list', { name: 'Subgroups of Engineering' }).getByText('Backend').click()
      await expect(page.getByRole('complementary', { name: 'Backend details' })).toBeVisible()
      for (const a of await page.getByRole('complementary').getByRole('link').all()) {
        if (await a.isVisible()) expect((await a.boundingBox())!.height, await a.innerText()).toBeGreaterThanOrEqual(43.5)
      }
      await settle(page)
      await expectTheme(page, theme)
      await page.screenshot({ path: `${SHOTS}/phone-detail-${width}-${theme}.png` })
      await noAxeViolations(page)
      await page.goBack()
      await expect(page.getByRole('complementary')).toHaveCount(0)

      // A subgroup chosen inside a detail opens at its own level; in-page Back and hardware Back agree.
      await page.goto(`/groups?in=${acme.id}&group=${eng.id}`)
      const detail = page.getByRole('complementary', { name: 'Engineering details' })
      await detail.getByRole('list', { name: 'Subgroups of Engineering' }).getByRole('button', { name: 'Backend' }).click()
      await expect(page).toHaveURL(new RegExp(`in=${eng.id}&group=${backend.id}`))
      await expect(page.getByRole('heading', { level: 2, name: 'Engineering' })).toBeVisible()
      await page.getByRole('button', { name: 'Back', exact: true }).click()
      await expect(page).toHaveURL(new RegExp(`in=${acme.id}&group=${eng.id}`))
      await detail.getByRole('list', { name: 'Subgroups of Engineering' }).getByRole('button', { name: 'Backend' }).click()
      await page.goBack()
      await expect(page).toHaveURL(new RegExp(`in=${acme.id}&group=${eng.id}`))
    })
    })
  }

  test(`read-only viewer (${theme})`, async ({ page }) => {
    listed = readOnly
    await forceTheme(page, theme)
    await page.setViewportSize({ width: 1440, height: 1000 })
    await page.goto('/groups')
    await expect(page.getByRole('note')).toContainText('needs a group admin')
    await expect(page.getByRole('button', { name: /I.m admin/ })).toHaveCount(0)
    await expect(page.getByRole('button', { name: 'New group' })).toBeVisible()
    await settle(page)
    await expectTheme(page, theme)
    await page.screenshot({ path: `${SHOTS}/non-admin-${theme}.png` })
    await noAxeViolations(page)
    await page.setViewportSize({ width: 390, height: 844 })
    await expect(page.getByRole('note')).toBeVisible()
    await settle(page)
    await page.screenshot({ path: `${SHOTS}/non-admin-390-${theme}.png` })
  })

  test(`empty, error and no results (${theme})`, async ({ page }) => {
    await forceTheme(page, theme)
    await page.setViewportSize({ width: 1440, height: 700 })
    listed = []
    await page.goto('/groups')
    await expect(page.getByText('Groups hold your boards and your people')).toBeVisible()
    await expectTheme(page, theme)
    await page.screenshot({ path: `${SHOTS}/empty-${theme}.png` })
    await noAxeViolations(page)

    listStatus = 500
    await page.goto('/groups')
    await expect(page.getByText('Couldn’t load your groups')).toBeVisible()
    await expect(page.getByText('Groups hold your boards and your people')).toHaveCount(0)
    await expectTheme(page, theme)
    await page.screenshot({ path: `${SHOTS}/error-${theme}.png` })
    await noAxeViolations(page)
    listStatus = 200
    listed = GROUPS
    await page.getByRole('button', { name: 'Retry' }).click()
    await expect(page.getByRole('tree', { name: 'Groups' })).toBeVisible()

    await page.getByRole('searchbox', { name: 'Search groups' }).fill('kubernetez')
    await expect(page.getByText('No groups match “kubernetez”')).toBeVisible()
    await settle(page)
    await expectTheme(page, theme)
    await page.screenshot({ path: `${SHOTS}/no-results-${theme}.png` })
    await noAxeViolations(page)
  })
}

for (const theme of ['light', 'dark'] as const) {
  test(`loading keeps the row grid and the chips, without counts (${theme})`, async ({ page }) => {
    await forceTheme(page, theme)
    await page.setViewportSize({ width: 1440, height: 700 })
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, async (r) => { await new Promise((x) => setTimeout(x, 3000)); await r.fulfill(json({ count: 0, results: [] })) })
    await page.goto('/groups')
    await expect(page.getByRole('status', { name: '' }).filter({ hasText: 'Loading groups' })).toBeVisible()
    await expect(page.getByRole('button', { name: 'All', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: /^All \d/ })).toHaveCount(0)
    await expectTheme(page, theme)
    await page.screenshot({ path: `${SHOTS}/loading-${theme}.png` })
    await noAxeViolations(page)
  })

  test(`phone loading renders the drill-down skeleton, and the list lands without a jump (${theme})`, async ({ page }) => {
    await forceTheme(page, theme)
    await page.setViewportSize({ width: 390, height: 844 })
    let release: () => void = () => {}
    const gate = new Promise<void>((x) => { release = x })
    await page.route(/\/api\/v1\/groups\/(\?[^/]*)?$/, async (r) => { await gate; await r.fulfill(json({ count: GROUPS.length, results: GROUPS })) })
    await page.goto('/groups')
    await expect(page.getByRole('status').filter({ hasText: 'Loading groups' })).toBeVisible()
    await expect(page.getByRole('heading', { level: 2, name: 'Groups' })).toBeVisible()
    await expect(page.getByRole('tree')).toHaveCount(0)
    await expect(page.getByRole('button', { name: /^All \d/ })).toHaveCount(0)
    const search = page.getByRole('searchbox', { name: 'Search all groups' })
    const before = (await search.boundingBox())!.y
    const skeletonRow = (await page.getByRole('status').filter({ hasText: 'Loading groups' }).locator('div[aria-hidden]').first().boundingBox())!
    expect(skeletonRow.height).toBeGreaterThanOrEqual(56)
    await expectTheme(page, theme)
    await page.screenshot({ path: `${SHOTS}/phone-loading-${theme}.png` })
    release()
    await expect(page.getByRole('list', { name: 'Groups' })).toBeVisible()
    expect((await search.boundingBox())!.y).toBe(before)
  })

  test(`phone empty, error and no results (${theme})`, async ({ page }) => {
    await forceTheme(page, theme)
    await page.setViewportSize({ width: 390, height: 844 })
    listed = []
    await page.goto('/groups')
    await expect(page.getByText('Groups hold your boards and your people')).toBeVisible()
    await noAxeViolations(page)
    listStatus = 500
    await page.goto('/groups')
    await expect(page.getByText('Couldn’t load your groups')).toBeVisible()
    await noAxeViolations(page)
    listStatus = 200
    listed = GROUPS
    await page.getByRole('button', { name: 'Retry' }).click()
    await page.getByRole('searchbox', { name: 'Search all groups' }).fill('kubernetez')
    await expect(page.getByText('No groups match “kubernetez”')).toBeVisible()
    await settle(page)
    await noAxeViolations(page)
  })
}

// #3209: a long group name wraps in "+ New subgroup in <name>", and the button grows with it rather than
// letting the lines spill out of a fixed 44px box. Group names can be 255 characters.
test.describe('touch 320, long group name', () => {
  test.use({ hasTouch: true, isMobile: false })
  test('the new-subgroup bar grows to hold a wrapped long name (#3209)', async ({ page }) => {
    const long = grp('A group name that is deliberately long enough to wrap onto several lines inside the new subgroup bar', null, { can_place_boards: true, current_user_role: 'admin' })
    expect(long.name.length).toBeGreaterThanOrEqual(100)
    listed = [...GROUPS, long]
    await page.setViewportSize({ width: 320, height: 844 })
    await page.goto(`/groups?in=${long.id}`)
    const bar = page.getByRole('button', { name: `+ New subgroup in ${long.name}` })
    await expect(bar).toBeVisible()
    const box = (await bar.boundingBox())!
    const label = (await bar.locator('span').first().boundingBox())!
    expect(box.height).toBeGreaterThanOrEqual(44)
    expect(label.height, 'the name wraps').toBeGreaterThan(40)
    expect(label.y, 'label top').toBeGreaterThanOrEqual(box.y - 0.5)
    expect(label.y + label.height, 'label bottom').toBeLessThanOrEqual(box.y + box.height + 0.5)
    expect(label.x, 'label left').toBeGreaterThanOrEqual(box.x - 0.5)
    expect(label.x + label.width, 'label right').toBeLessThanOrEqual(box.x + box.width + 0.5)
  })
})

// #3441: the Groups page's Import entry, with groups and on the empty state.
for (const width of [320, 390, 768]) {
  test.describe(`Import ${width}`, () => {
    test.use({ hasTouch: true, isMobile: false })
    for (const [state, groups] of [['list', GROUPS], ['empty', []]] as const) {
      test(`Import opens the dialog, ${state} at ${width}`, async ({ page }) => {
        listed = [...groups]
        await page.setViewportSize({ width, height: 844 })
        await page.goto('/groups')
        const button = page.getByRole('button', { name: 'Import', exact: true })
        await expect(button).toHaveCount(1)
        const box = (await button.boundingBox())!
        expect(box.height).toBeGreaterThanOrEqual(44)
        expect(box.x).toBeGreaterThanOrEqual(0)
        expect(box.x + box.width).toBeLessThanOrEqual(width)
        await page.screenshot({ path: `test-results/3441-shots/${state}-${width}.png` })
        await button.click()
        await expect(page.getByRole('dialog', { name: /Import/ })).toBeVisible()
      })
    }
  })
}
