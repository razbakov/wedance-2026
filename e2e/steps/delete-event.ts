/**
 * Business → Events: tick an event and delete it. The list is a fixture, so
 * nothing is read from or written to the database.
 */
import { expect, type Page } from '@playwright/test'
import { Given, When, Then } from './fixtures'

const EVENT_ID = '00000000-0000-4000-8000-0000000000d1'
const EVENT_NAME = 'Friday Social'

const managed = [
  { username: 'montunoclub', name: 'Montuno Club', type: 'organizer', city: 'Munich', photo: null, role: 'owner', influencer: false, hasSite: false, siteDomain: null },
]

const me = {
  id: '00000000-0000-4000-8000-0000000000e2', name: 'Event Check', username: 'event-check',
  isAdmin: false, city: 'Munich', danceStyles: [], danceLevels: {}, role: null, intent: null,
  onboardedAt: '2026-01-01T00:00:00.000Z', bio: null, photo: null, instagram: null, youtube: null,
  website: null, profilePublic: true,
}

function eventRow() {
  return {
    id: EVENT_ID,
    name: EVENT_NAME,
    startDate: '2026-12-20T19:00:00.000Z',
    endDate: '2026-12-20T23:00:00.000Z',
    timezone: 'Europe/Berlin',
    published: true,
    archived: false,
    cancelledAt: null,
    cancelReason: null,
    host: { username: 'montunoclub', name: 'Montuno Club', type: 'organizer' },
    venueName: 'LUMA',
    city: 'Munich',
    missing: [] as string[],
    role: 'host',
    canEdit: true,
    by: null,
    seriesId: null,
    to: `/business/events/${EVENT_ID}`,
  }
}

let deleted = false
let barBefore: { y: number, height: number } | null = null

function lists() {
  const row = deleted ? [] : [eventRow()]
  return { upcoming: row, drafts: [], past: [], archived: [] }
}

function dataFor(proc: string): unknown {
  if (proc === 'auth.me') return me
  if (proc === 'business.myProfiles') return { managed, claims: [] }
  if (proc === 'cityChannels.mine') return []
  if (proc === 'businessEvents.list') return lists()
  if (proc === 'businessEvents.deletePreview') return { count: 1, signedUp: 0 }
  if (proc === 'businessEvents.delete') {
    deleted = true
    return { deleted: 1 }
  }
  return null
}

async function mockEvents(page: Page) {
  deleted = false
  barBefore = null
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

Given('I manage one upcoming event', async ({ page }) => {
  await mockEvents(page)
})

When('I open Events', async ({ page }) => {
  await page.goto('/business/events')
  await expect(page.getByRole('heading', { name: 'Events' })).toBeVisible()
  await expect(page.getByRole('checkbox', { name: `Select ${EVENT_NAME}` })).toBeVisible()
})

Then('the bar says {string}', async ({ page }, label: string) => {
  await expect(page.getByRole('toolbar', { name: 'Selected events' })).toContainText(label)
})

When('I select the event {string}', async ({ page }, name: string) => {
  const bar = page.getByRole('toolbar', { name: 'Selected events' })
  const box = await bar.boundingBox()
  barBefore = box ? { y: box.y, height: box.height } : null
  await page.getByRole('checkbox', { name: `Select ${name}` }).click()
})

Then('the bar says {string} and stays the same height', async ({ page }, label: string) => {
  const bar = page.getByRole('toolbar', { name: 'Selected events' })
  await expect(bar).toContainText(label)
  const box = await bar.boundingBox()
  expect(barBefore).not.toBeNull()
  expect(box).not.toBeNull()
  expect(box!.height).toBe(barBefore!.height)
  expect(box!.y).toBe(barBefore!.y)
  await page.screenshot({ path: '/tmp/pr-729-delete-desktop.png' })
  const saved = page.viewportSize()
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: '/tmp/pr-729-delete-mobile.png' })
  if (saved) await page.setViewportSize(saved)
})

When('I click "Delete selected"', async ({ page }) => {
  await page.getByRole('button', { name: 'Delete selected' }).click()
})

Then('I am told the event is removed and nobody is emailed', async ({ page }) => {
  const dialog = page.getByRole('dialog')
  await expect(dialog.getByRole('heading', { name: `Delete “${EVENT_NAME}”?` })).toBeVisible()
  await expect(dialog).toContainText('Nobody is emailed')
})

When('I click "Yes, delete it"', async ({ page }) => {
  await page.getByRole('button', { name: 'Yes, delete it' }).click()
})

Then('{string} is gone from the list', async ({ page }, name: string) => {
  await expect(page.getByText('1 event deleted. Nobody was emailed.')).toBeVisible()
  await expect(page.getByRole('checkbox', { name: `Select ${name}` })).toHaveCount(0)
})
