import { test as base, expect } from '@playwright/test'

// Extend Playwright's test with two always-on fixtures:
//   _consoleCheck — fails a test if it logged console errors/warnings
//   _mapCleanup   — deletes any maps the test created so runs don't pile up
//                   throwaway maps in the backing store (tests proxy to the real API)
export const test = base.extend<{ _consoleCheck: void; _mapCleanup: void; _seedViewMode: void }>({
  // The home library defaults to LIST view (persisted in localStorage). These specs
  // assert on the grid (.home-grid cards), so deterministically seed grid view before
  // every navigation instead of relying on whatever viewMode a prior context left behind.
  _seedViewMode: [async ({ page }, use) => {
    await page.addInitScript(() => {
      try { localStorage.setItem('mindmaps:viewMode', 'grid') } catch { /* no storage */ }
    })
    await use()
  }, { auto: true }],

  _mapCleanup: [async ({ page }, use) => {
    const createdIds = new Set<string>()
    // The whole context, so a 2nd tab's saves (a conflict copy) are cleaned up too
    page.context().on('request', req => {
      if (req.method() !== 'POST' || !req.url().includes('/api/mindmaps')) return
      try {
        const id = JSON.parse(req.postData() ?? '{}')?.id
        if (id) createdIds.add(id)
      } catch { /* ignore non-JSON bodies */ }
    })
    await use()
    // Let the debounced autosave land first, or the delete races it and the map comes
    // back. The global teardown (e2e/global-teardown.ts) catches anything that slips.
    await page.waitForTimeout(1500).catch(() => {})
    // Close the tabs first: closing saves once more (save on tab hide), which would
    // bring a map back after its delete
    const ctx = page.context()
    for (const p of ctx.pages()) await p.close({ runBeforeUnload: true }).catch(() => {})
    await new Promise(r => setTimeout(r, 1000))
    for (const id of createdIds) {
      await ctx.request.delete(`/api/mindmaps?id=${id}&purge=1`).catch(() => {})
    }
  }, { auto: true }],

  _consoleCheck: [async ({ page }, use) => {
    const errors: string[] = []
    page.on('console', msg => {
      if (msg.type() === 'error' || msg.type() === 'warning') {
        const text = msg.text()
        // Ignore known browser/infra noise
        const lower = text.toLowerCase()
        if (lower.includes('react devtools')) return
        if (lower.includes('third-party cookie')) return
        if (lower.includes('favicon')) return
        if (lower.includes('websocket')) return
        if (lower.includes('failed to fetch')) return
        if (lower.includes('http authentication')) return
        if (lower.includes('no valid credentials')) return
        if (lower.includes('net::err_')) return
        if (lower.includes('failed to load resource')) return
        errors.push(`[${msg.type()}] ${text}`)
      }
    })
    page.on('pageerror', err => {
      errors.push(`[pageerror] ${err.message}`)
    })
    await use()
    // After each test, assert zero console errors/warnings
    expect(errors, `Console errors/warnings detected:\n${errors.join('\n')}`).toEqual([])
  }, { auto: true }],
})

export { expect }
