import { test, expect } from './fixtures'
import { createMap } from './helpers'

const topic = (page: import('@playwright/test').Page, t: string) => page.locator('[data-node-id]', { hasText: t })

async function openFile(page: import('@playwright/test').Page) {
  await page.click('[title="Format"]')
  await page.getByRole('button', { name: 'Share', exact: true }).click()
}

test('version history brings back an earlier copy of the map', async ({ page }) => {
  await createMap(page)
  await page.waitForTimeout(2500) // the new map reaches the server
  await topic(page, 'Main Topic 1').dblclick()
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.type('Changed')
  await page.keyboard.press('Enter')
  await page.keyboard.press('ControlOrMeta+s')
  await page.waitForTimeout(2000)

  await openFile(page)
  await page.locator('[title="Version history"]').click()
  const row = page.getByTestId('recover-row').first()
  await expect(row).toContainText('6 topics', { timeout: 8000 })
  await row.getByRole('button', { name: /Restore/ }).click()
  await expect(topic(page, 'Main Topic 1')).toHaveCount(1)
  await expect(topic(page, 'Changed')).toHaveCount(0)

  // Still restored after a reload
  await page.reload()
  await page.waitForSelector('.diagram-canvas-root')
  await expect(topic(page, 'Main Topic 1')).toHaveCount(1)
})

test('a deleted map goes to the Trash and comes back from it', async ({ page }) => {
  await createMap(page)
  await page.waitForTimeout(2500)
  const id = new URL(page.url()).searchParams.get('map')!
  await openFile(page)
  await page.locator('[title="Delete map"]').click()
  const modal = page.locator('div', { has: page.getByRole('heading', { name: 'Delete map?' }) }).last()
  await expect(modal).toContainText('Trash')
  await modal.getByRole('button', { name: 'Delete', exact: true }).click()
  await expect(page.locator('.home-grid')).toBeVisible({ timeout: 10_000 })
  await expect(page.locator(`[data-map-id="${id}"]`)).toHaveCount(0)

  await page.getByLabel('Account menu').click()
  await page.getByRole('button', { name: 'Trash' }).click()
  const row = page.locator(`[data-recover-id="${id}"]`)
  await expect(row).toBeVisible({ timeout: 8000 })
  await row.getByRole('button', { name: /Restore/ }).click()
  await page.waitForSelector('.diagram-canvas-root', { timeout: 10_000 })
  expect(new URL(page.url()).searchParams.get('map')).toBe(id)
  await expect(topic(page, 'Main Topic 1')).toHaveCount(1)
})
