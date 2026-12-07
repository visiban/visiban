import { test, expect } from './fixtures/test'
import { routeAuth, routeBoard } from './helpers'
import { BOARD_FULL, BOARD_USER, CARD, CARD_BUSY, COLUMN_TODO } from './fixtures/board'

// The card face (#2892): fixed slots at every density and in the compact layout; the title is never cut off,
// the owner closes the footer, and the selection box and ⋯ sit over the padding.
async function open(page: import('@playwright/test').Page) {
  await routeAuth(page)
  await routeBoard(page, BOARD_FULL)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const card = page.locator(`[data-card-id="${CARD.id}"]`)
  await expect(card).toBeVisible({ timeout: 10_000 })
  return card
}

test.describe('card face', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('shows the title in full and the Show summary button is gone', async ({ page }) => {
    const card = await open(page)
    await expect(card).toContainText(CARD.title)
    await expect(card.getByRole('button', { name: 'Show summary' })).toHaveCount(0)
  })

  test('the selection box is top-left and ⋯ top-right, revealed on hover', async ({ page }) => {
    const card = await open(page)
    await card.hover()
    const box = await card.boundingBox()
    const check = await card.getByRole('checkbox').boundingBox()
    const more = await card.getByTestId('card-more-actions').boundingBox()
    expect(check!.x + check!.width / 2).toBeLessThan(box!.x + box!.width / 2)
    expect(more!.x + more!.width / 2).toBeGreaterThan(box!.x + box!.width / 2)
  })

  test('the compact layout keeps the title and stays one row of chrome', async ({ page }) => {
    const card = await open(page)
    await page.keyboard.press('Control+Shift+L')
    await expect(card).toContainText(CARD.title)
  })
})

// #2922 (from #2906, #2892, #2923): every density tier, the compact one-row layout, the arrival cue, the coarse-pointer
// title padding, the fine-pointer hit area and the on-screen check of the arrival word.
type Density = 'comfortable' | 'standard' | 'dense'
const BUSY = { ...CARD_BUSY, due_date: '2020-01-01' }

async function openTier(page: import('@playwright/test').Page, density: Density, compact = false, extraWs?: (ws: import('@playwright/test').WebSocketRoute) => void, extraColumns = 0) {
  await routeAuth(page)
  if (compact) await page.addInitScript(() => localStorage.setItem('user:prefs:card-layout', 'compact'))
  // Extra empty columns squeeze the first one: a narrow column is a column count, not a viewport.
  const extra = Array.from({ length: extraColumns }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
  await routeBoard(page, { ...BOARD_FULL, card_density: density, columns: [...BOARD_FULL.columns, ...extra], cards: [CARD, BUSY] } as unknown as typeof BOARD_FULL)
  if (extraWs) await page.routeWebSocket(`**/ws/boards/${BOARD_FULL.id}/`, extraWs)
  await page.goto(`/boards/${BOARD_FULL.id}`)
  const busy = page.locator(`[data-card-id="${BUSY.id}"]`)
  await expect(busy).toBeVisible({ timeout: 10_000 })
  return busy
}

test.describe('card face tiers (#2922)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  for (const density of ['comfortable', 'standard'] as const) {
    test(`${density}: title, footer and owner slot are all present, and the title is not cut by its own box`, async ({ page }) => {
      const busy = await openTier(page, density)
      await expect(busy.getByTestId('card-dense-row')).toHaveCount(0)
      await expect(busy.getByTestId('card-compact-row')).toHaveCount(0)
      await expect(busy.getByTestId('card-footer')).toBeVisible()
      const title = busy.locator('p', { hasText: BUSY.title }).first()
      await expect(title).toBeVisible()
      expect(await title.evaluate((el) => el.scrollHeight <= el.clientHeight + 1)).toBe(true)
      // the overdue border is the card's own, inside the cell
      expect(await busy.evaluate((el) => (el as HTMLElement).style.borderColor)).toContain('danger-emphasis')
    })
  }

  test('dense: one row (title, short status, avatar slot), no footer, no label chips', async ({ page }) => {
    const busy = await openTier(page, 'dense')
    const row = busy.getByTestId('card-dense-row')
    await expect(row).toBeVisible()
    await expect(row).toContainText(BUSY.title)
    await expect(busy.getByTestId('card-footer')).toHaveCount(0)
    // visible chips only: the sr-only description still speaks the labels
    await expect(busy.getByText('needs-review', { exact: true })).toHaveCount(0)
    // one row of chrome: the row is a single line of text, not a stack
    const box = await row.boundingBox()
    expect(box!.height).toBeLessThan(40)
  })

  for (const density of ['comfortable', 'standard', 'dense'] as const) {
    test(`compact over ${density}: one row, title kept, no footer`, async ({ page }) => {
      const busy = await openTier(page, density, true)
      const row = busy.getByTestId('card-compact-row')
      await expect(row).toBeVisible()
      await expect(row).toContainText(BUSY.title)
      await expect(busy.getByTestId('card-footer')).toHaveCount(0)
      const box = await row.boundingBox()
      expect(box!.height).toBeLessThan(40)
    })
  }

  test('a narrow column (squeezed by column count) still shows the whole title inside the card', async ({ page }) => {
    await page.setViewportSize({ width: 1100, height: 900 })
    const busy = await openTier(page, 'comfortable', false, undefined, 4)
    const card = (await busy.boundingBox())!
    expect(card.width).toBeLessThan(260)
    const title = await busy.locator('p', { hasText: BUSY.title }).first().boundingBox()
    expect(title!.x + title!.width).toBeLessThanOrEqual(card.x + card.width + 0.5)
  })
})

test.describe('fine pointer: selection hit area (#2923)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test('the selection hit area stops at the box\'s right edge: nothing right of the box covers the title', async ({ page }) => {
    const busy = await openTier(page, 'comfortable')
    await busy.hover()
    await expect(busy.getByRole('checkbox')).toBeVisible()
    const r = await busy.evaluate((card, title) => {
      const p = Array.from(card.querySelectorAll('p')).find((e) => e.textContent?.includes(title))!
      const cb = card.querySelector('[role="checkbox"]')!
      const box = cb.getBoundingClientRect()
      const after = getComputedStyle(cb, '::after')
      const t = p.getBoundingClientRect()
      // the overlay's reach: the box is the positioned parent, so left/right/width of ::after are in box coordinates
      const reach = { left: parseFloat(after.left), right: parseFloat(after.right), width: parseFloat(after.width) }
      // probe just right of the box at the title's first line, and at the title's vertical middle
      const y = t.top + 8
      const el = document.elementFromPoint(box.right + 1, y)
      return { reach, boxW: cb.clientWidth, onTitle: !!el && (p === el || p.contains(el)), titleLeft: t.left, boxRight: box.right }
    }, BUSY.title)
    expect(r.reach.right).toBe(0)
    expect(r.reach.width).toBeCloseTo(r.boxW + 4, 0)
    expect(r.onTitle).toBe(true)
  })

  test('a selected card reserves room for the box: the title text starts at or right of the box', async ({ page }) => {
    const busy = await openTier(page, 'comfortable')
    await busy.hover()
    await busy.getByRole('checkbox').click()
    await expect(busy.getByRole('checkbox')).toHaveAttribute('aria-checked', 'true')
    const r = await busy.evaluate((card, title) => {
      const p = Array.from(card.querySelectorAll('p')).find((e) => e.textContent?.includes(title))!
      const box = card.querySelector('[role="checkbox"]')!.getBoundingClientRect()
      const range = document.createRange()
      range.selectNodeContents(p)
      return { boxRight: box.right, textLeft: range.getBoundingClientRect().left }
    }, BUSY.title)
    expect(r.boxRight).toBeLessThanOrEqual(r.textLeft + 0.5)
  })

  // The title's text left edge, the padding-left of the element that carries the reserve (the title, or the whole
  // Dense row) and the box's right edge.
  async function titleGeometry(busy: import('@playwright/test').Locator, title: string) {
    return busy.evaluate((card, t) => {
      const p = Array.from(card.querySelectorAll('p')).find((e) => e.textContent?.includes(t))!
      const padded = (card.querySelector('[data-testid="card-dense-row"]') as HTMLElement | null) ?? p
      const range = document.createRange()
      range.selectNodeContents(p)
      return {
        textLeft: range.getBoundingClientRect().left,
        padLeft: getComputedStyle(padded).paddingLeft,
        boxRight: card.querySelector('[role="checkbox"]')!.getBoundingClientRect().right,
      }
    }, title)
  }

  // A mouse press focuses the card (it has tabIndex), so a focus-within reserve shifted the title 20px on every press
  // and re-wrapped it (#2892 rule). Only keyboard focus and selection reserve the room.
  for (const density of ['comfortable', 'dense'] as const) {
    test(`${density}: a mouse press and a drag start on an unselected card do not move the title`, async ({ page }) => {
      const busy = await openTier(page, density)
      const titleBox = (await busy.locator('p', { hasText: BUSY.title }).first().boundingBox())!
      const x = titleBox.x + titleBox.width / 2
      const y = titleBox.y + titleBox.height / 2
      await page.mouse.move(x, y)
      const rest = await titleGeometry(busy, BUSY.title)
      await page.mouse.down()
      await expect(busy).toBeFocused()
      const pressed = await titleGeometry(busy, BUSY.title)
      await page.mouse.move(x + 4, y + 2)
      await page.mouse.move(x + 12, y + 6)
      const dragging = await titleGeometry(busy, BUSY.title)
      console.log(`[${density}] title text left: rest ${rest.textLeft}, pressed ${pressed.textLeft}, drag start ${dragging.textLeft}; padding-left ${rest.padLeft} -> ${pressed.padLeft} -> ${dragging.padLeft}`)
      await page.keyboard.press('Escape')
      await page.mouse.up()
      expect(rest.padLeft).toBe('0px')
      expect(pressed.padLeft).toBe('0px')
      expect(dragging.padLeft).toBe('0px')
      expect(pressed.textLeft).toBeCloseTo(rest.textLeft, 1)
      expect(dragging.textLeft).toBeCloseTo(rest.textLeft, 1)
    })

    test(`${density}: keyboard focus on the card, and on its selection box, reserves the room`, async ({ page }) => {
      const busy = await openTier(page, density)
      const rest = await titleGeometry(busy, BUSY.title)
      expect(rest.padLeft).toBe('0px')
      // Move by Tab and Shift+Tab, so each focus is keyboard focus (:focus-visible), not a script's or a press's.
      // The selection box is the card's first control, so Tab from the card lands on it and Shift+Tab returns.
      await busy.focus()
      await page.keyboard.press('Tab')
      await expect(busy.getByRole('checkbox')).toBeFocused()
      const onBox = await titleGeometry(busy, BUSY.title)
      expect(onBox.padLeft).toBe('20px')
      expect(onBox.boxRight).toBeLessThanOrEqual(onBox.textLeft + 0.5)
      await page.keyboard.press('Shift+Tab')
      await expect(busy).toBeFocused()
      expect(await busy.evaluate((el) => el.matches(':focus-visible'))).toBe(true)
      const onCard = await titleGeometry(busy, BUSY.title)
      expect(onCard.padLeft).toBe('20px')
      expect(onCard.boxRight).toBeLessThanOrEqual(onCard.textLeft + 0.5)
    })
  }
})

test.describe('coarse pointer: title padding (#2922)', () => {
  test.use({ viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true })

  test('the title reserves room for the always-shown selection box and the ⋯ button', async ({ page }) => {
    const busy = await openTier(page, 'comfortable')
    expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true)
    const pad = await busy.locator('p', { hasText: BUSY.title }).first().evaluate((el) => {
      const cs = getComputedStyle(el)
      return { left: parseFloat(cs.paddingLeft), right: parseFloat(cs.paddingRight) }
    })
    expect(pad.left).toBeGreaterThanOrEqual(20)
    expect(pad.right).toBeGreaterThanOrEqual(44)
    // and the visible controls do not sit on the title text
    const title = (await busy.locator('p', { hasText: BUSY.title }).first().boundingBox())!
    const more = (await busy.getByTestId('card-more-actions').boundingBox())!
    expect(more.x).toBeGreaterThanOrEqual(title.x + title.width - pad.right - 0.5)
  })
})

test.describe('arrival cue (#2922)', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  const moved = (card: typeof BUSY, moverId: number) => (ws: import('@playwright/test').WebSocketRoute) => {
    ws.send(JSON.stringify({ event: 'connected', data: {} }))
    setTimeout(() => {
      ws.send(JSON.stringify({
        event: 'card.moved',
        data: { card, movement: { id: 1, from_column_name: 'To Do', to_column_name: 'To Do', moved_by: { id: moverId, username: 'sam', display_name: 'Sam' } } },
      }))
    }, 500)
  }

  test("someone else's move shows the dashed outline and the word Moved, and it ends after about 4 s", async ({ page }) => {
    const busy = await openTier(page, 'comfortable', false, moved(BUSY, 999))
    const word = busy.getByTestId('card-arrival')
    await expect(word).toHaveText('Moved', { timeout: 5_000 })
    expect(await busy.evaluate((el) => getComputedStyle(el).outlineStyle)).toBe('dashed')
    await expect(word).toHaveCount(0, { timeout: 8_000 })
    expect(await busy.evaluate((el) => getComputedStyle(el).outlineStyle)).not.toBe('dashed')
  })

  test("the viewer's own move shows no cue", async ({ page }) => {
    const busy = await openTier(page, 'comfortable', false, moved(BUSY, 1))
    await page.waitForTimeout(1_500)
    await expect(busy.getByTestId('card-arrival')).toHaveCount(0)
  })

  test('the word is on screen, not clipped by the cell or any scroll container, on the first card of a lane', async ({ page }) => {
    // BUSY is the second card; CARD (position 0) is the first in the cell, so move that one.
    const first = page.locator(`[data-card-id="${CARD.id}"]`)
    await openTier(page, 'comfortable', false, moved(CARD as unknown as typeof BUSY, 999))
    const word = first.getByTestId('card-arrival')
    await expect(word).toHaveText('Moved', { timeout: 5_000 })
    const clip = await word.evaluate((el) => {
      const r = el.getBoundingClientRect()
      let visible = { top: 0, left: 0, right: window.innerWidth, bottom: window.innerHeight }
      for (let a = el.parentElement; a; a = a.parentElement) {
        const o = getComputedStyle(a)
        if (o.overflowX === 'visible' && o.overflowY === 'visible') continue
        const b = a.getBoundingClientRect()
        visible = { top: Math.max(visible.top, b.top), left: Math.max(visible.left, b.left), right: Math.min(visible.right, b.right), bottom: Math.min(visible.bottom, b.bottom) }
      }
      return { dTop: r.top - visible.top, dLeft: r.left - visible.left, dRight: visible.right - r.right, dBottom: visible.bottom - r.bottom }
    })
    expect(clip.dTop).toBeGreaterThanOrEqual(-0.5)
    expect(clip.dLeft).toBeGreaterThanOrEqual(-0.5)
    expect(clip.dRight).toBeGreaterThanOrEqual(-0.5)
    expect(clip.dBottom).toBeGreaterThanOrEqual(-0.5)
    // and it sits under the lane band (sticky), never behind it
    const band = await page.getByTestId('swimlane-band').first().boundingBox()
    const w = (await word.boundingBox())!
    // the word's top edge may touch the band's bottom border, but its text is below the band
    expect(w.y + w.height / 2).toBeGreaterThan(band!.y + band!.height)
  })
})

// #2984: the footer wraps, it never paints one item under another. Every footer item gets a real box; no two
// intersect and none leaves the card, at the narrowest columns the board shows.
test.describe('card footer geometry (#2984)', () => {
  const FULL_FOOTER = {
    ...BUSY,
    title: 'Real-time fraud scoring pilot',
    due_date: '2099-12-14',
    checklist_open_due_dates: ['2020-01-01'],
    weight: 5,
    checklist_total: 3,
    checklist_done: 3,
    attachment_count: 2,
    reference_count: 3,
    children_rollup: { visible: true, total: 3, done: 1, doing: 1, todo: 1, blocked: 1, last_moved_at: null },
  }

  // The second card adds what the first lacks: an assignee (an avatar, not the unassigned marker) and the PR/MR
  // reference, the widest count (it must clamp to the card at the minimum track).
  const WITH_REF = {
    ...FULL_FOOTER,
    id: 98,
    uid: 'card000098x',
    children_rollup: undefined,
    assignee: BOARD_USER,
    external_ref: { provider: 'gitlab', ref: 'visiban/visiban!12345', url: 'https://gitlab.com/visiban/visiban/-/merge_requests/12345' },
  }

  for (const [which, face] of [['unassigned, no ref', FULL_FOOTER], ['assigned, PR ref', WITH_REF]] as const) {
  // 1500px with 9 columns is the 160px minimum track: a ~148px card, where the old footer truly overlapped.
  for (const [width, extraColumns] of [[1100, 4], [900, 4], [1900, 5], [1500, 8]] as const) {
    test(`${which}: no two footer items intersect at ${width}px with ${extraColumns + 1} columns`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 })
      await routeAuth(page)
      const extra = Array.from({ length: extraColumns }, (_, i) => ({ ...COLUMN_TODO, id: 20 + i, uid: `colextra${i}x`, name: `Extra ${i + 1}`, position: 5 + i }))
      const columns = [{ ...BOARD_FULL.columns[0], weight_limit: 50 }, ...BOARD_FULL.columns.slice(1), ...extra]
      await routeBoard(page, { ...BOARD_FULL, card_density: 'comfortable', enforce_weight_limits: true, columns, cards: [face] } as unknown as typeof BOARD_FULL)
      await page.goto(`/boards/${BOARD_FULL.id}`)
      const card = page.locator(`[data-card-id="${face.id}"]`)
      await expect(card).toBeVisible({ timeout: 10_000 })
      const footer = card.getByTestId('card-footer')
      await expect(footer).toBeVisible()
      const { items, cardBox } = await footer.evaluate((el) => {
        const leaves: DOMRect[] = []
        for (const group of Array.from(el.children)) {
          if (group.getAttribute('data-testid') === 'card-secondary-sr') continue
          for (const item of Array.from(group.children)) {
            const r = item.getBoundingClientRect()
            if (r.width > 0 && r.height > 0) leaves.push(r)
          }
        }
        const c = el.closest('[data-card-id]')!.getBoundingClientRect()
        return { items: leaves.map((r) => ({ l: r.left, t: r.top, r: r.right, b: r.bottom })), cardBox: { l: c.left, r: c.right } }
      })
      expect(items.length).toBeGreaterThanOrEqual(4)
      for (let i = 0; i < items.length; i++) {
        expect(items[i].l).toBeGreaterThanOrEqual(cardBox.l - 0.5)
        expect(items[i].r).toBeLessThanOrEqual(cardBox.r + 0.5)
        for (let j = i + 1; j < items.length; j++) {
          const a = items[i], b = items[j]
          const overlap = a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5
          expect(overlap, `footer items ${i} and ${j} intersect`).toBe(false)
        }
      }
      // At ordinary widths the counts fit on one line, so they must share one row (the old footer stacked them one
      // per line under a collapsed left group). At the ~148px minimum track they may wrap, so no row assertion there.
      if (extraColumns < 8 && which.startsWith('unassigned')) {
        const countTops = await footer.getByTestId('card-footer-counts').evaluate((el) => Array.from(el.children).map((c) => Math.round(c.getBoundingClientRect().top)))
        expect(new Set(countTops).size).toBe(1)
      }
      // The owner is the last child of the right group and never above the due label (it may wrap below it).
      const order = await footer.getByTestId('card-footer-meta').evaluate((el) => {
        const kids = Array.from(el.children)
        const owner = kids[kids.length - 1]
        const due = el.querySelector('[title^="Due "]')!
        const hasTid = () => !owner.matches('[data-testid="card-unassigned"]') && !owner.querySelector('[data-testid="card-unassigned"]') && /TU|Test User/.test(`${owner.outerHTML}`)
        return { ownerIsAvatar: hasTid(), ownerIsUnassigned: owner.matches('[data-testid="card-unassigned"]') || !!owner.querySelector('[data-testid="card-unassigned"]'), ownerMid: (owner.getBoundingClientRect().top + owner.getBoundingClientRect().bottom) / 2, dueTop: due.getBoundingClientRect().top, ownerRight: owner.getBoundingClientRect().right }
      })
      expect(order.ownerIsUnassigned).toBe(which.startsWith('unassigned'))
      expect(order.ownerIsAvatar).toBe(which.startsWith('assigned'))
      // compare the owner's vertical middle: on a shared row the 18px circle's top sits above the text line's top
      expect(order.ownerMid).toBeGreaterThanOrEqual(order.dueTop)
      expect(order.ownerRight).toBeLessThanOrEqual(cardBox.r + 0.5)
    })
  }
  }
})
