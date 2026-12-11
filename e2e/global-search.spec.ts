import { test, expect } from './fixtures'
import { createMap } from './helpers'

// The home search finds text inside a map, not only its name. Needs the
// `GET /api/mindmaps?search=` route deployed (local dev proxies /api to prod).
test('home search finds a map by a topic inside it', async ({ page }) => {
  await createMap(page)
  const mapId = new URL(page.url()).searchParams.get('map')
  expect(mapId).toBeTruthy()

  const topic = `Shawn ${Date.now()}`
  await page.keyboard.press('Tab')
  await page.keyboard.type(topic)
  const saved = page.waitForRequest(r => r.url().includes('/api/mindmaps') && ['POST', 'PUT'].includes(r.method())
    && (r.postData() ?? '').includes(topic))
  await page.keyboard.press('Enter')
  await saved
  await page.waitForTimeout(1000)

  await page.goto('/')
  // Lowercase on purpose: the match is case-insensitive
  await page.getByPlaceholder('Search maps…').fill(topic.toLowerCase())
  const card = page.locator(`[data-map-id="${mapId}"]`)
  await expect(card).toBeVisible({ timeout: 10_000 })
  await expect(card.getByTestId('search-snippet')).toHaveText(topic)

  await card.click()
  await expect(page).toHaveURL(new RegExp(`map=${mapId}`))
})
