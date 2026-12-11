/**
 * Anyone signed in can list a night that isn't on WeDance yet (RAZ-1079).
 * Local Postgres only (server/test-setup.ts drops a remote DATABASE_URL).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import { eq, inArray, sql } from 'drizzle-orm'
import * as schema from '../../database/schema'
import { appRouter } from '../index'

const DATABASE_URL = process.env.DATABASE_URL
const db: any = DATABASE_URL ? drizzle(neon(DATABASE_URL), { schema }) : null

const tag = `list${Date.now().toString(36)}`
const cityName = `Listtown ${tag}`
let dancerId: string
let strangerId: string

const as = (dancerId: string | null) => appRouter.createCaller({ db, dancerId, isAdmin: false } as any)

describe.skipIf(!DATABASE_URL)('events.listMissing', () => {
  beforeAll(async () => {
    const [d] = await db.insert(schema.dancers).values({ email: `${tag}@test.local`, name: 'Ada Lister' }).returning({ id: schema.dancers.id })
    dancerId = d.id
    const [s] = await db.insert(schema.dancers).values({ email: `${tag}-s@test.local`, name: 'Bea Other' }).returning({ id: schema.dancers.id })
    strangerId = s.id
    await db.insert(schema.cities).values({
      googlePlaceId: `gp-${tag}`, slug: cityName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, ''),
      name: cityName, countryCode: 'DE', country: 'Germany', lng: 11.5,
    }).onConflictDoNothing()
  })

  afterAll(async () => {
    if (!db) return
    const added = await db.select({ id: schema.profiles.id, username: schema.profiles.username }).from(schema.profiles)
      .where(sql`${schema.profiles.sourceRef}->>'addedBy' in (${dancerId}, ${strangerId}) or ${schema.profiles.city} = ${cityName}`)
    const ids = added.map((p: { id: string }) => p.id)
    const handles = added.map((p: { username: string }) => p.username)
    if (handles.length) {
      await db.delete(schema.events).where(sql`${schema.events.organizerUsername} in ${handles} or ${schema.events.venueUsername} in ${handles} or ${schema.events.city} = ${cityName}`)
    }
    await db.delete(schema.events).where(eq(schema.events.city, cityName))
    if (ids.length) await db.delete(schema.profiles).where(inArray(schema.profiles.id, ids))
    await db.delete(schema.cities).where(eq(schema.cities.googlePlaceId, `gp-${tag}`))
    await db.delete(schema.dancers).where(inArray(schema.dancers.id, [dancerId, strangerId]))
  })

  const night = {
    organizer: `Cumbinacion ${tag}`,
    venue: `La Casita ${tag}`,
    city: cityName,
    date: '2026-12-20',
    startTime: '20:00',
    ticketUrl: 'https://www.eventbrite.com/e/cumbinacion-live',
    name: `Cumbinacion live ${tag}`,
  }

  it('refuses a signed-out caller', async () => {
    await expect(as(null).events.listMissing({ ...night, commit: true })).rejects.toThrow(/signed in/i)
  })

  it('lists the night, then finds it again instead of adding a second one', async () => {
    const preview = await as(dancerId).events.listMissing({ ...night, commit: false })
    expect(preview.status).toBe('ready')
    expect(await db.select({ id: schema.events.id }).from(schema.events).where(eq(schema.events.city, cityName))).toEqual([])

    const listed = await as(dancerId).events.listMissing({ ...night, commit: true })
    expect(listed.status).toBe('listed')
    expect(listed.event).toMatchObject({ name: night.name, date: '2026-12-20', startTime: '20:00' })
    expect(listed.event.path).toMatch(/^\/events\//)

    const [row] = await db.select().from(schema.events).where(eq(schema.events.id, listed.event.id))
    expect(row).toMatchObject({
      published: true, archived: false, source: 'community', hostProfileId: null,
      ticketUrl: night.ticketUrl, link: night.ticketUrl, type: 'Party',
    })
    expect(row.sourceRef).toMatchObject({ listedBy: dancerId })
    expect(row.organizerUsername).toBeTruthy()
    expect(row.venueUsername).toBeTruthy()

    const members = await db.select({ id: schema.profileMembers.id }).from(schema.profileMembers)
      .where(eq(schema.profileMembers.dancerId, dancerId))
    expect(members).toEqual([])

    const again = await as(dancerId).events.listMissing({ ...night, commit: true })
    expect(again).toMatchObject({ status: 'already', event: { id: listed.event.id } })
    const rows = await db.select({ id: schema.events.id }).from(schema.events).where(eq(schema.events.city, cityName))
    expect(rows).toHaveLength(1)

    const pub = await as(null).events.byCity({ citySlug: row.citySlug })
    expect(pub.map((e: { id: string }) => e.id)).toContain(listed.event.id)
    const got = await as(null).events.get({ id: listed.event.id })
    expect(got).toMatchObject({ source: 'community', bookable: false, listedBy: 'Ada' })
  })

  it('asks before listing a second night at the same venue, then does it when told', async () => {
    const other = { ...night, organizer: `Other Band ${tag}`, name: `Other night ${tag}` }
    const asked = await as(dancerId).events.listMissing({ ...other, commit: true })
    expect(asked.status).toBe('possible')
    expect(asked.possible.length).toBeGreaterThan(0)
    const orphans = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(eq(schema.profiles.name, other.organizer))
    expect(orphans).toEqual([])

    const forced = await as(dancerId).events.listMissing({ ...other, commit: true, listAnyway: true })
    expect(forced.status).toBe('listed')
    expect(forced.event.id).not.toBe(asked.possible[0].id)
  })

  it('reuses an organiser page that is already there', async () => {
    const username = `band-${tag}`
    await db.insert(schema.profiles).values({ username, type: 'organizer', name: `Kept Band ${tag}`, city: cityName })
    const r = await as(strangerId).events.listMissing({
      ...night, organizer: `@${username}`, venue: `New Room ${tag}`, name: `Kept ${tag}`, commit: true,
    })
    expect(r.status).toBe('listed')
    const [row] = await db.select({ organizerUsername: schema.events.organizerUsername }).from(schema.events).where(eq(schema.events.id, r.event.id))
    expect(row.organizerUsername).toBe(username)
    const copies = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(eq(schema.profiles.username, username))
    expect(copies).toHaveLength(1)
  })
})
