import { test, expect } from './fixtures'
import { createMap } from './helpers'

// Reopen the just-created map deterministically via its own ?map=<id> URL instead
// of clicking an ambiguous "Untitled" card (there can be many). Going through goto
// also exercises the deep-link / refresh load path.
async function reopen(page: import('@playwright/test').Page, mapUrl: string) {
  await page.goto(mapUrl)
  await page.waitForSelector('.diagram-canvas-root', { timeout: 10_000 })
  await page.waitForTimeout(800)
}

// Remove the map this test created so the suite can run repeatedly without piling
// up throwaway maps in the backing store.
async function cleanup(page: import('@playwright/test').Page, mapUrl: string) {
  const id = new URL(mapUrl).searchParams.get('map')
  if (!id) return
  await page.evaluate(async (mapId) => {
    const uid = JSON.parse(localStorage.getItem('mindmaps:user') ?? 'null')?.userId
    await fetch(`/api/mindmaps?id=${mapId}&purge=1${uid ? `&user_id=${uid}` : ''}`, { method: 'DELETE' }).catch(() => {})
  }, id)
}

test.describe('Save & Persist', () => {
  test('added node persists after back and reopen', async ({ page }) => {
    await createMap(page)
    const mapUrl = page.url()
    expect(mapUrl).toContain('?map=')

    const beforeCount = await page.locator('.diagram-canvas-root svg text').count()

    // Add a child node via Tab
    await page.keyboard.press('Tab')
    await page.keyboard.press('Escape') // the new node opens for typing; leave it as is
    await page.waitForTimeout(800)
    const afterAdd = await page.locator('.diagram-canvas-root svg text').count()
    expect(afterAdd).toBeGreaterThan(beforeCount)

    await page.waitForTimeout(600) // let auto-save flush

    await reopen(page, mapUrl)
    const reopenCount = await page.locator('.diagram-canvas-root svg text').count()
    expect(reopenCount).toBe(afterAdd)

    await cleanup(page, mapUrl)
  })

  test('Cmd+S saves and shows toast', async ({ page }) => {
    await createMap(page)
    const mapUrl = page.url()

    // Mid-typing in a new node: Cmd+S must save the map (with that text), not the page
    let downloaded = false
    page.on('download', () => { downloaded = true })
    await page.keyboard.press('Tab')
    await page.keyboard.type('Saved mid-typing')
    const saved = page.waitForRequest(r => r.url().includes('/api/mindmaps') && ['POST', 'PUT'].includes(r.method())
      && (r.postData() ?? '').includes('Saved mid-typing'))
    await page.keyboard.press('ControlOrMeta+s')
    await saved
    await expect(page.getByRole('status', { name: 'Saved' })).toBeVisible()
    await expect(page.locator('.diagram-canvas-root foreignObject input')).toHaveCount(0)
    expect(downloaded).toBe(false)

    await reopen(page, mapUrl)
    await expect(page.locator('.diagram-canvas-root svg text', { hasText: 'Saved mid-typing' })).toHaveCount(1)

    await cleanup(page, mapUrl)
  })

  test('node edit persists after back and reopen', async ({ page }) => {
    await createMap(page)
    const mapUrl = page.url()

    // Double-click "Main Topic 1" to edit
    const box = await page.evaluate(() => {
      const svg = document.querySelector('.diagram-canvas-root svg')
      if (!svg) return null
      const texts = svg.querySelectorAll('text')
      for (const t of texts) {
        if (t.textContent?.includes('Main Topic 1')) {
          const g = t.closest('g')
          if (g) { const r = g.getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: r.height } }
        }
      }
      return null
    })
    if (!box) return

    await page.mouse.dblclick(box.x + box.width / 2, box.y + box.height / 2)
    const input = page.locator('.diagram-canvas-root input')
    await input.waitFor({ timeout: 3_000 })
    await input.fill('Persisted Title')
    await input.press('Enter')
    await page.waitForTimeout(1000)

    await reopen(page, mapUrl)
    const hasTitle = await page.evaluate(() => {
      const texts = document.querySelectorAll('.diagram-canvas-root svg text')
      return Array.from(texts).some(t => t.textContent?.includes('Persisted Title'))
    })
    expect(hasTitle).toBe(true)

    await cleanup(page, mapUrl)
  })
})

test('a tab left open on an old copy never writes over the newer map', async ({ page, context }) => {
  await createMap(page)
  await page.waitForTimeout(2500) // the new map reaches the server
  const mapUrl = page.url()
  const stale = await context.newPage()
  await reopen(stale, mapUrl)

  // Tab 1 renames a topic and saves
  const rename = async (p: typeof page, from: string, to: string) => {
    await p.locator('[data-node-id]', { hasText: from }).first().dblclick()
    await p.keyboard.press('ControlOrMeta+a')
    await p.keyboard.type(to)
    await p.keyboard.press('Enter')
    await p.keyboard.press('ControlOrMeta+s')
  }
  await rename(page, 'Main Topic 1', 'Newest')
  await page.waitForTimeout(2000)

  // Tab 2 still shows the old copy, edits it and saves
  await rename(stale, 'Main Topic 2', 'Stale edit')
  await expect(stale.getByText(/copy from another tab/)).toBeVisible({ timeout: 8000 })
  // Tab 2 now shows the newer map, and a reload of it still has tab 1's edit
  await expect(stale.locator('[data-node-id]', { hasText: 'Newest' })).toHaveCount(1)
  await reopen(page, mapUrl)
  await expect(page.locator('[data-node-id]', { hasText: 'Newest' })).toHaveCount(1)
  await stale.close()
})
