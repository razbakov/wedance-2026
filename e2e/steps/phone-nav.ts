/**
 * Phone tab bar: My plan, your city, Explore, Me. A plan opens on Today.
 * auth.me, the plan feeds and the city list are answered from a fixture, so
 * nothing is read from or written to the database.
 */
import { expect, type Page } from '@playwright/test'
import { Given, When, Then } from './fixtures'
import { eventLocalDate, zonedToUtc } from '../../shared/utils/eventTime'

const PHONE = { width: 390, height: 844 }
const TZ = 'Europe/Berlin'
const baseUrl = () => (process.env.BASE_URL || 'http://localhost:3000').replace(/\/$/, '')

const me = {
  id: '00000000-0000-4000-8000-0000000000a1',
  name: 'Ada',
  username: 'ada',
  isAdmin: false,
  city: 'Munich',
  danceStyles: ['Salsa'],
  danceLevels: {},
  role: 'both',
  intent: 'social',
  onboardedAt: '2026-01-01T00:00:00.000Z',
  bio: null,
  photo: null,
  instagram: null,
  youtube: null,
  website: null,
  profilePublic: true,
}

function night() {
  const day = eventLocalDate(new Date(), TZ)
  const start = zonedToUtc(day, '20:00', TZ)
  return {
    id: 'phone-nav-night',
    planItemId: 'phone-nav-night',
    name: 'Sunday Social',
    type: 'Party',
    styles: ['Salsa'],
    startDate: start.toISOString(),
    endDate: new Date(start.getTime() + 4 * 3600_000).toISOString(),
    timezone: TZ,
    venueName: 'Milla',
    city: 'Munich',
    friendsGoing: 0,
    signedUp: false,
    takesSignup: false,
    price: null,
    night: null,
    isClass: false,
  }
}

function dataFor(proc: string, withNight: boolean): unknown {
  switch (proc) {
    case 'auth.me': return me
    case 'plan.list':
    case 'plan.listDetailed':
    case 'plan.myPlan':
    case 'events.byCity':
    case 'booking.upcomingByCity':
    case 'cityVideo.listApproved':
    case 'giveaway.listActive':
    case 'festivalSignup.myTickets':
      return []
    case 'plan.myCourses': return { courses: [] }
    case 'plan.weekSocials': return { socials: withNight ? [night()] : [], citySlug: 'munich' }
    case 'plan.discover': return { cards: [], nudges: [] }
    case 'plan.meetMatches': return { matches: [] }
    case 'plan.notices': return { notices: [] }
    case 'plan.counts': return { total: withNight ? 1 : 0, week: withNight ? 1 : 0, festivals: 0 }
    case 'hangouts.listTonight': return []
    default: return null
  }
}

async function mockSignedIn(page: Page, withNight: boolean) {
  await page.context().addCookies([
    { name: 'wedance-session', value: 'phone-nav-session', url: baseUrl() },
    {
      name: 'wedance-auth-hint',
      value: encodeURIComponent(JSON.stringify({ name: 'Ada', username: 'ada', photo: null })),
      url: baseUrl(),
    },
  ])
  await page.route('**/api/city-options**', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify([{
      name: 'Munich', slug: 'munich', country: 'Germany', altNames: ['München'],
      communities: 10, source: 'catalogue',
    }]),
  }))
  await page.route('**/api/trpc/**', async (route) => {
    const url = new URL(route.request().url())
    const procs = decodeURIComponent(url.pathname.split('/api/trpc/')[1] ?? '').split(',').filter(Boolean)
    const body = procs.map(p => ({ result: { data: dataFor(p, withNight) } }))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(url.searchParams.has('batch') ? body : body[0]),
    })
  })
}

function tabs(page: Page) {
  return page.getByRole('navigation', { name: 'Tabs' })
}

Given('I am on a phone, signed in, and my city is Munich', async ({ page }) => {
  await page.setViewportSize(PHONE)
  await mockSignedIn(page, false)
})

Given('I have a night in my plan this week', async ({ page }) => {
  await page.unroute('**/api/trpc/**')
  await page.route('**/api/trpc/**', async (route) => {
    const url = new URL(route.request().url())
    const procs = decodeURIComponent(url.pathname.split('/api/trpc/')[1] ?? '').split(',').filter(Boolean)
    const body = procs.map(p => ({ result: { data: dataFor(p, true) } }))
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(url.searchParams.has('batch') ? body : body[0]),
    })
  })
})

When('I open the site', async ({ page }) => {
  await page.goto('/')
  await expect(tabs(page).getByRole('link', { name: 'Munich' })).toBeVisible()
})

Then('the phone tab bar is My plan, Munich, Explore and Me', async ({ page }) => {
  const labels = (await tabs(page).locator('a, button').allInnerTexts()).map(t => t.replace(/\s+/g, ' ').trim())
  expect(labels).toEqual(['My plan', 'Munich', 'Explore', 'Me'])
})

Then('the header does not repeat My plan', async ({ page }) => {
  await expect(page.locator('header').getByRole('link', { name: 'My plan' })).toBeHidden()
})

When('I tap Munich in the phone tab bar', async ({ page }) => {
  await tabs(page).getByRole('link', { name: 'Munich' }).click()
})

Then('I am on the Munich city page', async ({ page }) => {
  await expect(page).toHaveURL(/\/cities\/munich\/?$/)
  await expect(page.getByRole('heading', { name: 'Munich', level: 1 })).toBeVisible()
  // The week's events arrive after the heading. Wait them out so a bad payload
  // cannot tear the page down between this step and the All cities tap.
  await page.waitForResponse(r => r.url().includes('upcomingByCity'), { timeout: 5000 }).catch(() => {})
  await expect(page.getByRole('link', { name: 'All cities' })).toBeVisible()
})

When('I tap All cities', async ({ page }) => {
  await page.getByRole('link', { name: 'All cities' }).click()
})

Then('I am on the cities directory', async ({ page }) => {
  await expect(page).toHaveURL(/\/cities\/?$/)
  await expect(page.getByRole('heading', { name: /every city/i })).toBeVisible()
})

Then('My plan opens on Today', async ({ page }) => {
  await expect(page).toHaveURL(/\/my-plan/)
  await expect(page.getByRole('tab', { name: 'Today' })).toHaveAttribute('aria-selected', 'true')
  const today = page.locator('#plan-panel-today')
  await expect(today.getByRole('heading', { name: 'Tonight' })).toBeVisible()
  await expect(today.getByText('Sunday Social')).toBeVisible()
  await expect(page.getByText("You haven't picked anything yet.")).toHaveCount(0)
})

When('I tap Week', async ({ page }) => {
  await page.getByRole('tab', { name: 'Week' }).click()
})

Then('I see this week', async ({ page }) => {
  await expect(page.getByRole('tab', { name: 'Week' })).toHaveAttribute('aria-selected', 'true')
  const week = page.locator('#plan-panel-week')
  await expect(week.getByRole('heading', { name: 'This week' })).toBeVisible()
  await expect(week.getByText('Sunday Social')).toBeVisible()
})
