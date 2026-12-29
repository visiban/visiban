import type { Locator } from '@playwright/test'

/** WCAG relative luminance of an sRGB `rgb()`/`rgba()` string. */
function luminance([r, g, b]: number[]): number {
  const c = [r, g, b].map((v) => {
    const s = v / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]
}

export function parseRgb(css: string): number[] {
  const m = css.match(/rgba?\(([^)]+)\)/)
  if (m) return m[1].split(/[ ,/]+/).filter(Boolean).slice(0, 3).map(Number)
  // Chromium serializes color-mix / oklab results as `color(srgb r g b)`.
  const s = css.match(/color\(srgb ([^)]+)\)/)
  if (s) return s[1].split(/[ /]+/).slice(0, 3).map((v) => Math.round(Number(v) * 255))
  throw new Error(`unparseable color: ${css}`)
}

export function contrastRatio(a: string, b: string): number {
  const [la, lb] = [luminance(parseRgb(a)), luminance(parseRgb(b))]
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05)
}

/** First non-transparent background walking up from the element (the surface it sits on). */
export function surfaceColor(el: Locator): Promise<string> {
  return el.evaluate((node) => {
    let cur: Element | null = node
    while (cur) {
      const bg = getComputedStyle(cur).backgroundColor
      if (bg && !/rgba?\(.*,\s*0\)$|transparent/.test(bg)) return bg
      cur = cur.parentElement
    }
    return 'rgb(255, 255, 255)'
  })
}

export const textColor = (el: Locator) => el.evaluate((n) => getComputedStyle(n).color)
export const borderColor = (el: Locator) => el.evaluate((n) => getComputedStyle(n).borderTopColor)
export const fillColor = (el: Locator) => el.evaluate((n) => getComputedStyle(n).backgroundColor)

/**
 * The background the element actually sits on: every ancestor's background composited
 * (alpha-blended) from the root down, so a `bg-x/10` tint is measured as the color seen.
 */
export function effectiveBackground(el: Locator): Promise<string> {
  return el.evaluate((node) => {
    const layers: number[][] = []
    for (let cur: Element | null = node; cur; cur = cur.parentElement) {
      const m = getComputedStyle(cur).backgroundColor.match(/rgba?\(([^)]+)\)/)
      if (!m) continue
      const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number)
      layers.push([p[0], p[1], p[2], p.length > 3 ? p[3] : 1])
    }
    let out = [255, 255, 255]
    for (const [r, g, b, a] of layers.reverse()) out = [r * a + out[0] * (1 - a), g * a + out[1] * (1 - a), b * a + out[2] * (1 - a)]
    return `rgb(${out.map(Math.round).join(', ')})`
  })
}

/**
 * WCAG ratio as painted: screenshots the element, takes the most common pixel as its fill and the
 * pixel furthest from it as the glyph color. Use where `opacity` stacks and computed colors lie.
 */
export async function renderedContrast(el: Locator): Promise<number> {
  const png = (await el.screenshot({ animations: 'disabled' })).toString('base64')
  const colors = await el.page().evaluate(async (data) => {
    const img = new Image()
    img.src = `data:image/png;base64,${data}`
    await img.decode()
    const canvas = document.createElement('canvas')
    canvas.width = img.width
    canvas.height = img.height
    const ctx = canvas.getContext('2d')!
    ctx.drawImage(img, 0, 0)
    const px = ctx.getImageData(0, 0, img.width, img.height).data
    const counts: Record<string, number> = {}
    // Skip a 2px rim: rounded corners let the surface behind show through.
    for (let y = 2; y < img.height - 2; y++) {
      for (let x = 2; x < img.width - 2; x++) {
        const i = (y * img.width + x) * 4
        const key = `rgb(${px[i]}, ${px[i + 1]}, ${px[i + 2]})`
        counts[key] = (counts[key] ?? 0) + 1
      }
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).map(([c]) => c)
  }, png)
  return Math.max(...colors.map((c) => contrastRatio(colors[0], c)))
}
