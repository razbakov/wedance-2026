import { readFileSync } from 'node:fs'
import { expect } from '@playwright/test'
import { Given, When, Then } from './fixtures'
import pg from 'pg'
import { FirebaseScrypt } from 'firebase-scrypt'

// Playwright does not load .env. The dev server does, and login checks the hash
// against those keys, so the seed has to use the same ones.
function ensureFirebaseEnv() {
  if (process.env.FIREBASE_SIGNER_KEY && process.env.FIREBASE_SALT_SEPARATOR) return
  const text = readFileSync(new URL('../../.env', import.meta.url), 'utf8')
  for (const line of text.split('\n')) {
    const i = line.indexOf('=')
    if (i < 1 || line.startsWith('#')) continue
    const key = line.slice(0, i)
    if (!process.env[key]) process.env[key] = line.slice(i + 1).replace(/^["']|["']$/g, '')
  }
}

/**
 * RAZ-1106. Seeds two accounts against the local test database, then walks
 * the team page and the invitation link. Not @smoke: it writes rows.
 */

const store = {
  ownerEmail: '',
  ownerPassword: 'TeamPass88!',
  ownerName: 'Team Owner',
  artistName: 'Team Artist',
  page: '',
  pageName: '',
  artistPage: '',
  guestEmail: '',
  guestName: 'Team Guest',
}

function dbUrl() {
  const url = process.env.DATABASE_URL
  if (!url) throw new Error('DATABASE_URL is not set — cannot run E2E tests')
  return url
}

function scrypt() {
  ensureFirebaseEnv()
  return new FirebaseScrypt({
    memCost: 14,
    rounds: 8,
    saltSeparator: String(process.env.FIREBASE_SALT_SEPARATOR),
    signerKey: String(process.env.FIREBASE_SIGNER_KEY),
  })
}

async function seedDancer(client: pg.Client, name: string, email: string, password: string) {
  const salt = Buffer.from(String(Math.random()).slice(7)).toString('base64')
  const hash = await scrypt().hash(password, salt)
  const username = email.split('@')[0]!.replace(/[^a-z0-9-]/gi, '').slice(0, 24)
  await client.query(
    `INSERT INTO dancers (name, email, username, salt, hash) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (email) DO UPDATE SET name = $1, salt = $4, hash = $5`,
    [name, email, username, salt, hash],
  )
}

Given('an organiser and an artist each run a page', async () => {
  const stamp = `${Date.now()}`
  store.ownerEmail = `team-owner-${stamp}@test.wedance.vip`
  store.page = `team-org-${stamp}`
  store.pageName = `Team Org ${stamp}`
  store.artistPage = `team-art-${stamp}`
  store.guestEmail = `team-guest-${stamp}@test.wedance.vip`
  const artistEmail = `team-artist-${stamp}@test.wedance.vip`
  const client = new pg.Client({ connectionString: dbUrl() })
  await client.connect()
  try {
    await seedDancer(client, store.ownerName, store.ownerEmail, store.ownerPassword)
    await seedDancer(client, store.artistName, artistEmail, store.ownerPassword)
    await client.query(
      `INSERT INTO profiles (username, type, name, city, status) VALUES ($1, 'organizer', $2, 'Munich', 'visible')
       ON CONFLICT (username) DO NOTHING`,
      [store.page, store.pageName],
    )
    await client.query(
      `INSERT INTO profiles (username, type, name, city, status) VALUES ($1, 'artist', $2, 'Munich', 'visible')
       ON CONFLICT (username) DO NOTHING`,
      [store.artistPage, store.artistName],
    )
    await client.query(
      `INSERT INTO profile_members (profile_id, dancer_id, role)
       SELECT p.id, d.id, 'owner' FROM profiles p, dancers d
       WHERE p.username = $1 AND d.email = $2
       ON CONFLICT DO NOTHING`,
      [store.page, store.ownerEmail],
    )
    await client.query(
      `INSERT INTO profile_members (profile_id, dancer_id, role)
       SELECT p.id, d.id, 'owner' FROM profiles p, dancers d
       WHERE p.username = $1 AND d.email = $2
       ON CONFLICT DO NOTHING`,
      [store.artistPage, artistEmail],
    )
  } finally {
    await client.end()
  }
})

When('I sign in as that organiser', async ({ page }) => {
  await page.goto('/')
  await page.waitForLoadState('networkidle')
  const signIn = page.locator('header').getByRole('button', { name: 'Sign in' })
  await signIn.click()
  await expect(page.getByRole('dialog')).toBeVisible()
  const dialog = page.getByRole('dialog')
  await dialog.getByRole('tab', { name: 'Sign in' }).click()
  await dialog.getByLabel('Email').fill(store.ownerEmail)
  await dialog.getByLabel('Password', { exact: true }).fill(store.ownerPassword)
  await dialog.locator('form').getByRole('button', { name: /^Sign in$/ }).click()
  await expect(dialog).not.toBeVisible()
})

When("I open that page's team", async ({ page }) => {
  await page.goto(`/business/network/${store.page}/team`)
  await expect(page.getByRole('heading', { name: 'Team', exact: true })).toBeVisible()
  await expect(page.getByLabel('Email or @handle')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Copy link' })).toBeVisible()
  const header = page.locator('header').filter({ has: page.getByRole('heading', { name: 'Team', exact: true }) })
  await expect(header.getByText(store.pageName, { exact: true })).toHaveCount(1)
})

When('I send a team invite by email', async ({ page }) => {
  await page.getByLabel('Email or @handle').fill(store.guestEmail)
  const send = page.getByRole('button', { name: 'Send invite' })
  await expect(send).toBeEnabled()
  await send.click()
})

Then('the pending invite is listed', async ({ page }) => {
  await expect(page.getByText('Invite sent')).toBeVisible()
  await expect(page.getByText(store.guestEmail)).toBeVisible()
})

When('I add the artist to the team', async ({ page }) => {
  const who = page.getByLabel('Email or @handle')
  await who.fill(store.artistPage)
  const add = page.getByRole('button', { name: 'Add to team' })
  await expect(add).toBeEnabled()
  await add.click()
})

Then('the artist is on the team', async ({ page }) => {
  await expect(page.getByText(`${store.artistName} is on the team`)).toBeVisible()
  await expect(page.locator('section').filter({ has: page.getByRole('heading', { name: 'Members', exact: true }) }).getByText(store.artistName)).toBeVisible()
})

function artistRow(page: import('@playwright/test').Page) {
  return page.locator('section').filter({ has: page.getByRole('heading', { name: 'Members', exact: true }) }).locator('.rounded-2xl').filter({ hasText: store.artistName })
}

When("I set the artist's title", async ({ page }) => {
  const title = artistRow(page).getByLabel('Title')
  await title.fill('Promoter')
  await title.blur()
  await expect(title).toHaveValue('Promoter')
})

When('I copy the invitation link', async ({ page }) => {
  await page.getByRole('button', { name: 'Copy link' }).click()
})

Then('the invitation link is shown', async ({ page }) => {
  await expect(page.getByRole('button', { name: 'Cancel link' })).toBeVisible()
  await expect(page.getByText(/Editor · until /)).toBeVisible()
  await expect(page.locator('a[href*="/join/"]')).toBeVisible()
})

When('I cancel the invitation link', async ({ page }) => {
  await page.getByRole('button', { name: 'Cancel link' }).click()
})

Then('the invitation link is gone', async ({ page }) => {
  await expect(page.getByText('Invitation link cancelled.')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Cancel link' })).toHaveCount(0)
})

When('the invited person joins from the email link', async ({ page }) => {
  const client = new pg.Client({ connectionString: dbUrl() })
  await client.connect()
  let token = ''
  try {
    const res = await client.query(
      `SELECT i.token FROM profile_team_invites i
       JOIN profiles p ON p.id = i.profile_id
       WHERE p.username = $1 AND i.email = $2 AND i.status = 'pending'`,
      [store.page, store.guestEmail],
    )
    token = res.rows[0]?.token
  } finally {
    await client.end()
  }
  if (!token) throw new Error('No pending team invite for the guest')
  await page.context().clearCookies()
  await page.goto(`/join/${token}`)
  await expect(page.getByRole('button', { name: 'Sign in to join' })).toBeVisible()
  await page.getByRole('button', { name: 'Sign in to join' }).click()
  await page.locator('[role="dialog"]').getByRole('tab', { name: 'Join' }).click()
  await page.locator('[role="dialog"]').getByLabel('Name').fill(store.guestName)
  await page.locator('[role="dialog"]').getByLabel('Email').fill(store.guestEmail)
  await page.locator('[role="dialog"]').getByLabel('Password', { exact: true }).fill(store.ownerPassword)
  await page.locator('[role="dialog"] form').getByRole('button', { name: 'Create account' }).click()
  await expect(page).toHaveURL(new RegExp(`/join/${token}`))
  await page.getByRole('button', { name: 'Join the team' }).click()
})

Then('they are an editor on the team', async ({ page }) => {
  await expect(page).toHaveURL(new RegExp(`/business/network/${store.page}/team`))
  const me = page.getByText(`${store.guestName} (you)`)
  await expect(me).toBeVisible()
  await expect(me.locator('xpath=ancestor::div[contains(@class,"rounded-2xl")]').getByText('editor')).toBeVisible()
})
