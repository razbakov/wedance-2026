/**
 * Business → event → Check-in. The list and the event are fixtures, so
 * nothing is read from or written to the database.
 */
import { expect, type Page } from '@playwright/test'
import { Given, When, Then } from './fixtures'

const EVENT_ID = '00000000-0000-4000-8000-0000000000c1'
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

function event() {
  return {
    id: EVENT_ID,
    host: { username: 'montunoclub', name: 'Montuno Club', type: 'organizer' },
    synced: false,
    recurring: false,
    archived: false,
    cancelledAt: null,
    cancelReason: null,
    editedAt: null,
    name: EVENT_NAME,
    type: 'Party',
    date: '2026-12-20',
    startTime: '20:00',
    endTime: '23:00',
    endDate: null,
    city: 'Munich',
    venueUsername: null,
    venueName: 'LUMA',
    venueAddress: '',
    artists: [],
    coOrganizers: [],
    styles: ['Salsa'],
    description: '',
    cover: null,
    ticketUrl: null,
    price: '',
    published: true,
    agenda: [],
    flyerOptions: {},
    festival: null,
    timezone: 'Europe/Berlin',
    missing: [],
    gaps: [],
    flyer: { ready: 0, kept: false },
  }
}

function dataFor(proc: string): unknown {
  switch (proc) {
    case 'auth.me': return me
    case 'business.myProfiles': return { managed, claims: [] }
    case 'cityChannels.mine': return []
    case 'businessEvents.get': return event()
    case 'businessEvents.list': return { upcoming: [], drafts: [], past: [], archived: [] }
    case 'businessPosts.list': return []
    case 'businessFlyers.state': return { kept: null, changes: [], lines: [EVENT_NAME], pictured: [], looks: [], draft: null, latestBatch: null }
    case 'businessFlyers.caption': return { saved: null, stale: false }
    case 'rsvp.summary': return {
      coming: 1,
      counts: { partner: 0, needLeader: 1, needFollower: 0, yes: 0, next: 0 },
      unconfirmed: 0,
      partner: true,
      festival: false,
      line: '1 coming',
    }
    case 'rsvp.people': return [{
      key: 'ada', name: 'Ada', username: 'ada', photo: null, answer: 'needLeader',
      dancerId: '00000000-0000-4000-8000-0000000000a1', ticket: false, checkedIn: false, confirmed: true,
    }]
    case 'rsvp.night': return null
    case 'attendance.door': return { eventName: EVENT_NAME, guests: [], checkedIn: 0 }
    default: return null
  }
}

async function mockEvent(page: Page) {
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

Given('I manage the published event {string}', async ({ page }, name: string) => {
  expect(name).toBe(EVENT_NAME)
  await mockEvent(page)
})

When('I open that event in Business', async ({ page }) => {
  await page.goto(`/business/events/${EVENT_ID}`)
  await expect(page.getByRole('heading', { name: EVENT_NAME })).toBeVisible()
})

Then('the editor has no setup steps', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Steps' })).toHaveCount(0)
  await expect(page.locator('[data-event-steps]')).toHaveCount(0)
})

Then('the header has no Door button', async ({ page }) => {
  await expect(page.getByRole('link', { name: 'Door', exact: true })).toHaveCount(0)
})

When('I open Check-in', async ({ page }) => {
  await page.getByRole('tab', { name: 'Check-in' }).click()
})

Then('I see who\'s coming', async ({ page }) => {
  await expect(page.getByRole('heading', { name: 'Who’s coming' })).toBeVisible()
  await expect(page.getByText('1 coming')).toBeVisible()
  await expect(page.getByRole('link', { name: 'Ada' })).toBeVisible()
  await page.setViewportSize({ width: 1280, height: 800 })
  await page.screenshot({ path: 'e2e/check-in-walkthrough/desktop.png' })
  await page.setViewportSize({ width: 375, height: 812 })
  await page.screenshot({ path: 'e2e/check-in-walkthrough/mobile.png' })
})

Then('I can open the door list', async ({ page }) => {
  const link = page.getByRole('link', { name: 'Door list' })
  await expect(link).toBeVisible()
  await expect(link).toHaveAttribute('href', `/business/events/${EVENT_ID}/door`)
})
