import { test, expect } from './fixtures'
import { devices } from '@playwright/test'
import type { Page } from '@playwright/test'
import { createMap, getNodeBox } from './helpers'

// The live-whiteboard keys: every test checks the real tree (via the app's own copy
// handler), not just a node count, so a node in the wrong place fails.

type Outline = Record<string, unknown>
/** The map as "Root(A(a1),B)" so a test can assert exact shape and order */
async function shape(page: Page): Promise<string> {
  await page.keyboard.press('Escape')
  const json = await page.evaluate(() => {
    const dt = new DataTransfer()
    window.dispatchEvent(new ClipboardEvent('copy', { clipboardData: dt, cancelable: true }))
    return dt.getData('text/plain')
  })
  // A leaf is a plain string; a branch is { title: children, ...extras } with the title first
  const walk = (o: Outline | string): string => {
    if (typeof o === 'string') return o
    const key = Object.keys(o)[0]
    const kids = (o[key] ?? []) as Outline[]
    return kids.length ? `${key}(${kids.map(walk).join(',')})` : key
  }
  return walk(JSON.parse(json))
}

const editor = (page: Page) => page.locator('.diagram-canvas-root foreignObject input')
const selected = (page: Page) => page.evaluate(() =>
  Array.from(document.querySelectorAll('[data-node-id]'))
    .filter(g => g.querySelector('rect[stroke="#3b82f6"], polygon[stroke="#3b82f6"]'))
    .map(g => g.querySelector('text')?.textContent ?? ''))

async function select(page: Page, text: string) {
  const b = await getNodeBox(page, text)
  expect(b, `node "${text}" on screen`).not.toBeNull()
  await page.mouse.click(b!.x + b!.width / 2, b!.y + b!.height / 2)
  await expect.poll(() => selected(page)).toHaveLength(1)
}

const ROOT = 'Untitled(Main Topic 1,Main Topic 2,Main Topic 3,Main Topic 4,Main Topic 5)'

test.describe('Whiteboard keys (desktop)', () => {
  test.beforeEach(async ({ page }) => {
    await createMap(page)
    expect(await shape(page)).toBe(ROOT)
  })

  test('Tab adds a child that is ready to type in, Tab again nests deeper', async ({ page }) => {
    await select(page, 'Main Topic 1')
    await page.keyboard.press('Tab')
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type('Child')
    await page.keyboard.press('Tab')
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type('Grandchild')
    await page.keyboard.press('Enter')
    await expect(editor(page)).toHaveCount(0)
    expect(await shape(page)).toBe(ROOT.replace('Main Topic 1', 'Main Topic 1(Child(Grandchild))'))
  })

  test('Enter adds a sibling right after the selected node, ready to type in', async ({ page }) => {
    await select(page, 'Main Topic 2')
    await page.keyboard.press('Enter')
    await expect(editor(page)).toBeFocused()
    await page.keyboard.type('After 2')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Enter')
    await page.keyboard.type('After that')
    await page.keyboard.press('Enter')
    expect(await shape(page)).toBe(ROOT.replace('Main Topic 2', 'Main Topic 2,After 2,After that'))
  })

  test('typing on a selected node replaces its title; F2 and Space edit it', async ({ page }) => {
    await select(page, 'Main Topic 3')
    await page.keyboard.type('Renamed')
    await page.keyboard.press('Enter')
    expect(await shape(page)).toContain('Renamed,Main Topic 4')
    for (const key of ['F2', 'Space']) {
      await select(page, 'Renamed')
      await page.keyboard.press(key)
      await expect(editor(page)).toBeFocused()
      await expect(editor(page)).toHaveValue('Renamed')
      await page.keyboard.press('Escape')
    }
  })

  test('Escape while typing keeps the old title', async ({ page }) => {
    await select(page, 'Main Topic 4')
    await page.keyboard.press('F2')
    await page.keyboard.type('Nope')
    await page.keyboard.press('Escape')
    expect(await shape(page)).toBe(ROOT)
  })

  test('arrow keys move the selection between nodes', async ({ page }) => {
    await select(page, 'Main Topic 1')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Kid')
    await page.keyboard.press('Enter')
    expect(await selected(page)).toEqual(['Kid'])
    await page.keyboard.press('ArrowLeft')
    await expect.poll(() => selected(page)).toEqual(['Main Topic 1'])
    await page.keyboard.press('ArrowRight')
    await expect.poll(() => selected(page)).toEqual(['Kid'])
  })

  test('Delete removes the branch, keeps a node selected, undo and redo work', async ({ page }) => {
    await select(page, 'Main Topic 2')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Inside')
    await page.keyboard.press('Enter')
    await select(page, 'Main Topic 2')
    await page.keyboard.press('Delete')
    await expect.poll(() => selected(page)).toEqual(['Main Topic 3'])
    const gone = ROOT.replace('Main Topic 2,', '')
    expect(await shape(page)).toBe(gone)
    await page.keyboard.press('ControlOrMeta+z')
    expect(await shape(page)).toBe(ROOT.replace('Main Topic 2', 'Main Topic 2(Inside)'))
    await page.keyboard.press('ControlOrMeta+Shift+z')
    expect(await shape(page)).toBe(gone)
  })

  test('the root cannot be deleted', async ({ page }) => {
    await select(page, 'Untitled')
    await page.keyboard.press('Delete')
    expect(await shape(page)).toBe(ROOT)
  })

  test('copy a branch and paste it under another node, then undo in 1 step', async ({ page }) => {
    await select(page, 'Main Topic 1')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Leaf')
    await page.keyboard.press('Enter')
    await select(page, 'Main Topic 1')
    await page.keyboard.press('ControlOrMeta+c')
    await select(page, 'Main Topic 5')
    await page.keyboard.press('ControlOrMeta+v')
    const pasted = ROOT.replace('Main Topic 1', 'Main Topic 1(Leaf)')
      .replace('Main Topic 5)', 'Main Topic 5(Main Topic 1(Leaf)))')
    await expect.poll(() => shape(page)).toBe(pasted)
    await page.keyboard.press('ControlOrMeta+z')
    expect(await shape(page)).toBe(ROOT.replace('Main Topic 1', 'Main Topic 1(Leaf)'))
  })

  test('cut a branch and paste it somewhere else', async ({ page }) => {
    await select(page, 'Main Topic 2')
    await page.keyboard.press('ControlOrMeta+x')
    await expect.poll(() => shape(page)).toBe(ROOT.replace('Main Topic 2,', ''))
    await select(page, 'Main Topic 4')
    await page.keyboard.press('ControlOrMeta+v')
    await expect.poll(() => shape(page)).toBe(
      'Untitled(Main Topic 1,Main Topic 3,Main Topic 4(Main Topic 2),Main Topic 5)')
  })

  test('the text being typed lines up with the text shown', async ({ page }) => {
    await select(page, 'Main Topic 2')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Child')
    await page.keyboard.press('Enter')
    for (const t of ['Main Topic 2', 'Child']) {
      const shown = (await page.locator('[data-node-id]', { hasText: t }).last().locator('text').first().boundingBox())!
      await select(page, t)
      await page.keyboard.press('F2')
      await expect(editor(page)).toBeFocused()
      const typedX = await editor(page).evaluate(el => {
        const r = el.getBoundingClientRect(), pad = parseFloat(getComputedStyle(el).paddingLeft)
        return r.left + pad * (r.width / (el as HTMLElement).offsetWidth)
      })
      expect(Math.abs(typedX - shown.x), t).toBeLessThan(3)
      await page.keyboard.press('Escape')
    }
  })

  test('clicking away while typing saves the text and stops typing', async ({ page }) => {
    await select(page, 'Main Topic 2')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Kept as typed')
    // Empty map area, then another node
    await page.mouse.click(20, page.viewportSize()!.height - 20)
    await expect(editor(page)).toHaveCount(0)
    expect(await shape(page)).toContain('Main Topic 2(Kept as typed)')
    await select(page, 'Kept as typed')
    await page.keyboard.press('F2')
    await page.keyboard.press('End')
    await page.keyboard.type(' too')
    const b = (await getNodeBox(page, 'Main Topic 4'))!
    await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2)
    await expect(editor(page)).toHaveCount(0)
    expect(await shape(page)).toContain('Main Topic 2(Kept as typed too)')
    // Outside the map: the top bar
    await select(page, 'Main Topic 3')
    await page.keyboard.press('F2')
    await page.keyboard.press('End')
    await page.keyboard.type(' bar')
    await page.locator('input[aria-label="Map name"]').click()
    await expect(editor(page)).toHaveCount(0)
    await page.mouse.click(20, page.viewportSize()!.height - 20)
    expect(await shape(page)).toContain('Main Topic 3 bar')
  })

  test('wide words fit inside the box, while typing and after', async ({ page }) => {
    // The box's right edge vs the end of the text, for the node now being typed or shown
    const overflow = (t: string) => page.evaluate(title => {
      const g = Array.from(document.querySelectorAll('[data-node-id]'))
        .find(n => (n.querySelector('input') as HTMLInputElement | null)?.value === title || n.querySelector('text')?.textContent === title)!
      const box = Array.from(g.querySelectorAll('rect')).map(r => r.getBoundingClientRect())
        .sort((x, y) => y.width - x.width)[0]
      const input = g.querySelector('input')
      let end: number
      if (input) {
        const c = document.createElement('canvas').getContext('2d')!
        const cs = getComputedStyle(input)
        c.font = `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`
        const r = input.getBoundingClientRect(), k = r.width / input.offsetWidth
        end = r.left + (parseFloat(cs.paddingLeft) + c.measureText(title).width) * k
      } else end = g.querySelector('text')!.getBoundingClientRect().right
      return end - box.right
    }, t)
    const word = 'Sought Word WWMM'
    await select(page, 'Main Topic 2')
    await page.keyboard.press('Tab')
    await page.keyboard.type(word)
    expect(await overflow(word), 'while typing').toBeLessThan(-4)
    await page.keyboard.press('Enter')
    expect(await overflow(word), 'after Enter').toBeLessThan(-4)
  })

  test('renaming the root sticks, also after a reload', async ({ page }) => {
    const url = page.url()
    const r = (await getNodeBox(page, 'Untitled'))!
    await page.mouse.dblclick(r.x + r.width / 2, r.y + r.height / 2)
    await expect(editor(page)).toBeFocused()
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.type('Our Testing')
    await page.keyboard.press('Enter')
    await expect(page.locator('input[aria-label="Map name"]')).toHaveValue('Our Testing')
    await page.waitForTimeout(2500) // autosave
    await page.goto(url)
    await expect(page.locator('input[aria-label="Map name"]')).toHaveValue('Our Testing')
  })

  test('a topic placed by hand stays put when nodes are added, deleted or pasted', async ({ page }) => {
    const top = page.locator('[data-node-id]', { hasText: 'Main Topic 1' })
    const b = (await top.boundingBox())!
    await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
    await page.mouse.down()
    await page.mouse.move(b.x + b.width / 2 + 40, b.y + b.height / 2 - 150, { steps: 8 })
    await page.mouse.up()
    // Measure unselected: the selection outline widens the box
    await page.keyboard.press('Escape')
    await expect.poll(() => selected(page)).toHaveLength(0)
    const placed = (await top.boundingBox())!
    expect(b.y - placed.y).toBeGreaterThan(100)
    const same = async () => {
      const now = (await top.boundingBox())!
      expect(Math.abs(now.x - placed.x)).toBeLessThan(2)
      expect(Math.abs(now.y - placed.y)).toBeLessThan(2)
    }
    await select(page, 'Main Topic 3')
    await page.keyboard.press('Tab')
    await page.keyboard.type('Added')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await same()
    await select(page, 'Added')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Sibling')
    await page.keyboard.press('Enter')
    await page.keyboard.press('Escape')
    await same()
    await select(page, 'Sibling')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Escape')
    await same()
    await select(page, 'Main Topic 4')
    await page.keyboard.press('ControlOrMeta+c')
    await select(page, 'Main Topic 5')
    await page.keyboard.press('ControlOrMeta+v')
    await expect.poll(() => shape(page)).toContain('Main Topic 5(Main Topic 4)')
    await page.keyboard.press('Escape')
    await same()
  })

  test('a long live session: 20 adds in a row land in order', async ({ page }) => {
    await select(page, 'Main Topic 5')
    await page.keyboard.press('Tab')
    for (let i = 1; i <= 20; i++) {
      await page.keyboard.type(`Item ${i}`)
      await page.keyboard.press('Enter')
      if (i < 20) await page.keyboard.press('Enter')
    }
    const items = Array.from({ length: 20 }, (_, i) => `Item ${i + 1}`).join(',')
    expect(await shape(page)).toBe(ROOT.replace('Main Topic 5)', `Main Topic 5(${items}))`))
  })
})

const { defaultBrowserType: _browser, ...ipad } = devices['iPad Pro 11 landscape']

test.describe('iPad (view-only)', () => {
  test.use(ipad)

  test('a hardware keyboard cannot change the map', async ({ page }) => {
    await createMap(page)
    for (const key of ['Enter', 'x', 'F2', 'Space']) await page.keyboard.press(key)
    await page.keyboard.press('ControlOrMeta+a')
    await page.keyboard.press('Delete')
    await page.keyboard.press('Backspace')
    await page.keyboard.press('ControlOrMeta+x')
    // Last: Tab moves focus to a toolbar button like any web page, and must add nothing
    await page.keyboard.press('Tab')
    await expect(editor(page)).toHaveCount(0)
    expect(await shape(page)).toBe(ROOT)
  })
})
