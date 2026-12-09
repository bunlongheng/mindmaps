import { test, expect } from './fixtures'
import { createMap } from './helpers'

test('the top topic dragged higher stays where it is dropped, its child with it', async ({ page }) => {
  await createMap(page)
  const top = page.locator('[data-node-id]', { hasText: 'Main Topic 1' })
  // Give it a child so we can see the branch follow
  await top.click()
  await page.keyboard.press('Tab')
  await page.keyboard.press('Escape')
  const kid = page.locator('[data-node-id]', { hasText: 'New Node' })
  await expect(kid).toBeVisible()
  const b = (await top.boundingBox())!
  const k = (await kid.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2 - 150, { steps: 8 })
  await page.mouse.up()
  await page.waitForTimeout(400)
  const b2 = (await top.boundingBox())!
  const k2 = (await kid.boundingBox())!
  expect(b.y - b2.y).toBeGreaterThan(100)
  expect(k.y - k2.y).toBeGreaterThan(100)
})

test('logic chart: a topic pulled back past its parent shows red and returns on drop', async ({ page }) => {
  await createMap(page)
  const top = page.locator('[data-node-id]', { hasText: 'Main Topic 3' })
  const b = (await top.boundingBox())!
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2 - 450, b.y + b.height / 2 + 30, { steps: 10 })
  await expect(page.getByTestId('drop-blocked')).toBeVisible()
  // Back to the right of the parent: no longer red
  await page.mouse.move(b.x + b.width / 2 + 40, b.y + b.height / 2 + 30, { steps: 6 })
  await expect(page.getByTestId('drop-blocked')).toHaveCount(0)
  await page.mouse.move(b.x + b.width / 2 - 450, b.y + b.height / 2 + 30, { steps: 6 })
  await page.mouse.up()
  await expect(page.getByTestId('drop-blocked')).toHaveCount(0)
  await page.keyboard.press('Escape') // the selection outline widens the box
  // It glides back into place
  await expect.poll(async () => {
    const a = (await top.boundingBox())!
    return Math.max(Math.abs(a.x - b.x), Math.abs(a.y - b.y))
  }).toBeLessThan(2)
})

test('logic chart: a topic dropped on top of a sibling goes back into its slot', async ({ page }) => {
  await createMap(page)
  const t5 = page.locator('[data-node-id]', { hasText: 'Main Topic 5' })
  const b = (await t5.boundingBox())!
  // Partly over Main Topic 4, shifted right, still below its middle so the order stays
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2)
  await page.mouse.down()
  await page.mouse.move(b.x + b.width / 2 + 60, b.y + b.height / 2 - 30, { steps: 8 })
  await page.mouse.up()
  await page.keyboard.press('Escape')
  await page.waitForTimeout(400) // the glide into place
  const a5 = (await t5.boundingBox())!
  const a4 = (await page.locator('[data-node-id]', { hasText: 'Main Topic 4' }).boundingBox())!
  const overlap = a5.x < a4.x + a4.width && a5.x + a5.width > a4.x && a5.y < a4.y + a4.height && a5.y + a5.height > a4.y
  expect(overlap).toBe(false)
})
