/**
 * RAZ-1105 — /business/network on a phone. The lists are answered from a
 * fixture (long names are what used to widen the page), so nothing is read
 * from or written to the database.
 */
import { expect, type Page } from '@playwright/test'
import { Given, When, Then } from './fixtures'

const managed = [
  { username: 'montunoclub', name: 'Montuno Club Munich International', type: 'venue', city: 'Munich', photo: null, role: 'owner', influencer: false, hasSite: false, siteDomain: null },
  { username: 'salsa-open-air', name: 'Salsa Social at Pinakothek der Moderne Open Air', type: 'organizer', city: 'Munich', photo: null, role: 'owner', influencer: false, hasSite: false, siteDomain: null },
]

const net = {
  pages: managed.map(p => ({ username: p.username, name: p.name })),
  contacts: [
    {
      username: 'international-salsa-congress-teachers',
      name: 'International Salsa Congress Teachers Collective',
      type: 'artist', city: 'Berlin', photo: null, sharedEvents: 3,
      next: { href: '/events/example-night', name: 'Friday Night Social at the Pinakothek der Moderne Open Air', startDate: '2026-12-12T20:00:00.000Z' },
      last: null, added: false, via: ['montunoclub', 'salsa-open-air'],
    },
    {
      username: 'ana', name: 'Ana', type: 'organizer', city: 'Munich', photo: null, sharedEvents: 1,
      next: null, last: { href: '/events/warm-up', name: 'Warm-up', startDate: '2026-11-01T20:00:00.000Z' },
      added: true, via: ['montunoclub'],
    },
  ],
  hidden: [],
}

const me = {
  id: '00000000-0000-4000-8000-0000000000e2', name: 'Network Check', username: 'network-check',
  isAdmin: false, city: 'Munich', danceStyles: [], danceLevels: {}, role: null, intent: null,
  onboardedAt: '2026-01-01T00:00:00.000Z', bio: null, photo: null, instagram: null, youtube: null,
  website: null, profilePublic: true,
}

function dataFor(proc: string): unknown {
  if (proc === 'auth.me') return me
  if (proc === 'business.myProfiles') return { managed, claims: [] }
  if (proc === 'cityChannels.mine') return []
  if (proc === 'businessNetwork.list') return net
  if (proc === 'businessEvents.searchProfiles') return [
    { username: 'new-collective', name: 'Very Long Imported Artist Collective From Instagram', type: 'artist', city: 'Hamburg', photo: null },
  ]
  return null
}

async function mockNetwork(page: Page) {
  await page.route('**/api/trpc/**', async (route) => {
    const url = new URL(route.request().url())
    const procs = decodeURIComponent(url.pathname.split('/api/trpc/')[1] ?? '').split(',').filter(Boolean)
    const body = procs.map(p => ({ result: { data: dataFor(p) } }))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(url.searchParams.has('batch') ? body : body[0]),
    })
  })
}

async function noSidewaysScroll(page: Page) {
  const box = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }))
  expect(box.scroll, `page is ${box.scroll}px wide on a ${box.client}px screen`).toBeLessThanOrEqual(box.client + 1)
}

Given('my network has a long page name and a long contact', async ({ page }) => {
  await mockNetwork(page)
})

When('I open Network', async ({ page }) => {
  await page.goto('/business/network')
  await expect(page.getByRole('heading', { name: 'Network' })).toBeVisible()
  await expect(page.getByRole('link', { name: /International Salsa/ })).toBeVisible()
})

Then('the network page does not scroll sideways', async ({ page }) => {
  await noSidewaysScroll(page)
})

Then('the long contact\'s type sits beside the name', async ({ page }) => {
  const card = page.locator('div.group').filter({ hasText: 'International Salsa' })
  const name = card.getByRole('link', { name: /International Salsa/ })
  const badge = card.getByText('Artist', { exact: true })
  const nameBox = await name.boundingBox()
  const badgeBox = await badge.boundingBox()
  expect(nameBox).not.toBeNull()
  expect(badgeBox).not.toBeNull()
  expect(Math.abs(nameBox!.y - badgeBox!.y)).toBeLessThan(8)
  expect(badgeBox!.x).toBeGreaterThan(nameBox!.x)
  const vp = page.viewportSize()!
  expect(badgeBox!.x + badgeBox!.width).toBeLessThanOrEqual(vp.width)
})

Then('the hide button is on the screen', async ({ page }) => {
  const hide = page.getByRole('button', { name: /Hide International Salsa/ })
  await hide.scrollIntoViewIfNeeded()
  const box = await hide.boundingBox()
  const vp = page.viewportSize()!
  expect(box).not.toBeNull()
  expect(box!.x).toBeGreaterThanOrEqual(0)
  expect(box!.x + box!.width).toBeLessThanOrEqual(vp.width + 1)
  expect(box!.width).toBeGreaterThanOrEqual(24)
  expect(box!.height).toBeGreaterThanOrEqual(24)
})

When('I filter the network to artists', async ({ page }) => {
  await page.getByRole('tab', { name: /Artists/ }).click()
})

Then('the long contact is still listed', async ({ page }) => {
  await expect(page.getByRole('link', { name: /International Salsa/ })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Ana' })).toHaveCount(0)
})

When('I add someone to the network', async ({ page }) => {
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await page.getByPlaceholder('Search artists, venues, organizers…').fill('collective')
  await expect(page.getByText('Very Long Imported Artist Collective From Instagram')).toBeVisible()
})
