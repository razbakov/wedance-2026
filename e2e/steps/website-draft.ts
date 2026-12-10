/**
 * Business → Website: a save stays a draft, history says so, and Publish
 * is what visitors start seeing. The page is a fixture, so nothing is written
 * to the database.
 */
import { expect, type Page } from '@playwright/test'
import { Given, When, Then } from './fixtures'

const HANDLE = 'draftschool'

const me = {
  id: '00000000-0000-4000-8000-0000000000e3', name: 'Site Editor', username: 'site-editor',
  isAdmin: false, city: 'Munich', danceStyles: [], danceLevels: {}, role: null, intent: null,
  onboardedAt: '2026-01-01T00:00:00.000Z', bio: null, photo: null, instagram: null, youtube: null,
  website: null, profilePublic: true,
}

const managed = [
  { username: HANDLE, name: 'Draft School', type: 'organizer', city: 'Munich', photo: null, role: 'owner', influencer: false, hasSite: true, siteDomain: null },
]

const site = {
  locales: ['en'],
  sections: [{ id: 'hero', kind: 'hero', title: { en: 'Dance with us' } }],
}

let published = false

function siteGet() {
  return {
    profile: { username: HANDLE, name: 'Draft School' },
    site,
    exists: true,
    published,
    unpublishedChanges: !published,
    updatedAt: '2026-12-10T12:00:00.000Z',
    hostedUrl: `https://sites.wedance.vip/${HANDLE}`,
    legalHints: { name: 'Draft School', address: '', email: '', phone: '' },
  }
}

function history() {
  return {
    profile: { username: HANDLE, name: 'Draft School' },
    versions: [{
      id: '00000000-0000-4000-8000-0000000000a1',
      savedAt: '2026-12-10T12:00:00.000Z',
      via: 'web',
      clientApp: null,
      summary: ['Saved the hero'],
      restoredFrom: null,
      by: { id: me.id, name: me.name },
      working: true,
      live: published,
      draft: !published,
    }],
  }
}

function dataFor(proc: string): unknown {
  if (proc === 'auth.me') return me
  if (proc === 'business.myProfiles') return { managed, claims: [] }
  if (proc === 'cityChannels.mine') return []
  if (proc === 'businessSite.get') return siteGet()
  if (proc === 'businessSite.history') return history()
  if (proc === 'businessSite.publish') {
    published = true
    return { published: true, unchanged: false, versionId: '00000000-0000-4000-8000-0000000000a1', unpublishedChanges: false }
  }
  return null
}

async function mockSite(page: Page) {
  published = false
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

Given('I own a page whose website is a draft', async ({ page }) => {
  await mockSite(page)
})

When('I open Website', async ({ page }) => {
  await page.goto(`/business/network/${HANDLE}/website`)
  await expect(page.getByRole('region', { name: 'Where your website lives' })).toBeVisible()
})

Then('I see the website is a draft', async ({ page }) => {
  await expect(page.getByRole('region', { name: 'Where your website lives' })).toContainText('Draft')
  await expect(page.getByRole('region', { name: 'Where your website lives' })).toContainText('Only you see it, through Preview.')
})

When('I click History', async ({ page }) => {
  await page.getByRole('link', { name: 'History' }).click()
  await expect(page.getByRole('heading', { name: 'Draft School' })).toBeVisible()
})

Then('I see the newest version is a draft', async ({ page }) => {
  await expect(page.getByText('Draft', { exact: true })).toBeVisible()
  await expect(page.getByText('Saved the hero')).toBeVisible()
  await expect(page.getByText('The live site stays until you publish.')).toBeVisible()
})

When('I click Edit website', async ({ page }) => {
  await page.getByRole('link', { name: 'Edit website' }).click()
  await expect(page.getByRole('region', { name: 'Where your website lives' })).toBeVisible()
})

When('I click Publish', async ({ page }) => {
  await page.getByRole('button', { name: 'Publish' }).click()
})

Then('I see the website is live', async ({ page }) => {
  const status = page.getByRole('region', { name: 'Where your website lives' })
  await expect(status).toContainText('Live')
  await expect(status).toContainText('Anyone can open it.')
})
