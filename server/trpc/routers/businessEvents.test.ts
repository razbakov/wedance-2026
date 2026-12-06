import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import { eq, inArray } from 'drizzle-orm'
import * as schema from '../../database/schema'
import { appRouter } from '../index'
import { eventLocalDate, eventLocalTime } from '../../../shared/utils/eventTime'

// Local Postgres only (test-setup drops a remote DATABASE_URL):
//   DATABASE_URL=postgresql://dev:dev@localhost:5441/wedance \
//   NEON_FETCH_ENDPOINT=http://localhost:4444/sql bunx vitest run server/trpc/routers/businessEvents.test.ts
const DATABASE_URL = process.env.DATABASE_URL
let db: any = null
if (DATABASE_URL) db = drizzle(neon(DATABASE_URL), { schema })

const caller = (dancerId: string | null) => appRouter.createCaller({ db, dancerId, isAdmin: false } as any)

const tag = `hostev-${Date.now()}`
let owner: string
let stranger: string
let orgHandle: string
let artistHandle: string
const profileHandles: string[] = []

const baseDate = futureDate(3)

const base = {
  type: 'Party' as const,
  date: baseDate,
  startTime: '20:00',
  endTime: '01:00',
  city: 'Munich',
  venueName: 'Luma',
  venueAddress: 'Neuhauser Str. 47',
  artists: [] as string[],
  styles: ['Salsa'],
  description: '',
  price: '',
  published: true,
}

describe.skipIf(!DATABASE_URL)('businessEvents router', () => {
  beforeAll(async () => {
    const rows = await db.insert(schema.dancers).values([
      { email: `${tag}-owner@test.local`, name: 'Owner' },
      { email: `${tag}-stranger@test.local`, name: 'Stranger' },
    ]).returning({ id: schema.dancers.id })
    owner = rows[0].id
    stranger = rows[1].id
    orgHandle = (await caller(owner).business.create({ type: 'organizer', name: `${tag} Nights` })).username
    artistHandle = (await caller(owner).business.create({ type: 'artist', name: `${tag} DJ` })).username
    profileHandles.push(orgHandle, artistHandle)
  })

  afterAll(async () => {
    const hosts = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(inArray(schema.profiles.username, profileHandles))
    if (hosts.length) await db.delete(schema.events).where(inArray(schema.events.hostProfileId, hosts.map((h: any) => h.id)))
    await db.delete(schema.profiles).where(inArray(schema.profiles.username, profileHandles))
    await db.delete(schema.dancers).where(inArray(schema.dancers.id, [owner, stranger]))
  })

  it('stores local Munich times and reads them back unchanged', async () => {
    const { id } = await caller(owner).businessEvents.create({ ...base, hostUsername: orgHandle, name: `${tag} Thursday` })
    const ev = await caller(owner).businessEvents.get({ id })
    expect(ev).toMatchObject({ date: baseDate, startTime: '20:00', endTime: '01:00', endDate: null, city: 'Munich' })
    const [row] = await db.select().from(schema.events).where(eq(schema.events.id, id))
    expect(row.timezone).toBe('Europe/Berlin')
    expect(row.citySlug).toBe('munich')
    expect(eventLocalDate(row.startDate, 'Europe/Berlin')).toBe(baseDate)
    expect(eventLocalTime(row.startDate, 'Europe/Berlin')).toBe('20:00')
    // 01:00 is the next morning — endDate stores the UTC instant of the last hour.
    expect(row.endDate > row.startDate).toBe(true)
    expect(row.organizerUsername).toBe(orgHandle)
    expect(row.archived).toBe(false)
  })

  it('only lets managers of the host profile edit', async () => {
    await expect(caller(stranger).businessEvents.create({ ...base, hostUsername: orgHandle, name: 'Hijack' })).rejects.toThrow('You don’t manage this profile.')
    const { upcoming } = await caller(owner).businessEvents.list()
    const id = upcoming[0]!.id
    await expect(caller(stranger).businessEvents.get({ id })).rejects.toThrow('You don’t manage this event.')
    await expect(caller(stranger).businessEvents.update({ ...base, id, name: 'Hijack' })).rejects.toThrow('You don’t manage this event.')
    await expect(caller(stranger).businessEvents.archive({ id })).rejects.toThrow('You don’t manage this event.')
  })

  it('repeats weekly at the same local time across the clock change', async () => {
    const { upcoming } = await caller(owner).businessEvents.list({ profile: orgHandle })
    const src = upcoming.find((e: any) => e.name === `${tag} Thursday`)!
    const { created } = await caller(owner).businessEvents.duplicate({ id: src.id, weeks: 2 })
    expect(created).toHaveLength(2)
    const dates = created.map((c: any) => eventLocalDate(c.startDate, 'Europe/Berlin'))
    expect(dates).toEqual([addDays(baseDate, 7), addDays(baseDate, 14)])
    for (const c of created) expect(eventLocalTime(c.startDate, 'Europe/Berlin')).toBe('20:00')
    const [copy] = await db.select().from(schema.events).where(eq(schema.events.id, created[0].id))
    const [orig] = await db.select().from(schema.events).where(eq(schema.events.id, src.id))
    expect(copy.seriesId).toBe(orig.seriesId)
    expect(copy.seriesId).toBeTruthy()
  })

  it('shifts festival session dates when repeating', async () => {
    const { upcoming } = await caller(owner).businessEvents.list({ profile: orgHandle })
    const src = upcoming.find((e: any) => e.name === `${tag} Thursday`)!
    // Attach festival details with session dates matching the source event.
    await db.update(schema.events).set({
      festival: {
        key: `test-${tag}`,
        sessions: [
          { id: 's-1', date: baseDate, time: '19:00', duration: 60, type: 'workshop', title: 'Warm-up', artist: '', style: 'Salsa', level: 'Beginner' },
          { id: 's-2', date: baseDate, time: '21:00', duration: 120, type: 'party', title: 'Party', artist: '', style: 'Salsa', level: 'Beginner' },
        ],
      },
    }).where(eq(schema.events.id, src.id))
    const { created } = await caller(owner).businessEvents.duplicate({ id: src.id, weeks: 1 })
    expect(created).toHaveLength(1)
    const [copy] = await db.select().from(schema.events).where(eq(schema.events.id, created[0].id))
    expect(copy.festival.sessions[0].date).toBe(addDays(baseDate, 7))
    expect(copy.festival.sessions[1].date).toBe(addDays(baseDate, 7))
    // Each copy gets a unique festival key (DB has a unique index on it).
    expect(copy.festival.key).not.toBe(`test-${tag}`)
    expect(copy.festival.key).toBe(copy.slug)
  })

  it('copies an event as a draft to a new date, optionally weekly (RAZ-939)', async () => {
    const { upcoming } = await caller(owner).businessEvents.list({ profile: orgHandle })
    const src = upcoming.find((e: any) => e.name === `${tag} Thursday`)!
    const target = addDays(baseDate, 21)
    const one = await caller(owner).businessEvents.copy({ id: src.id, date: target })
    expect(one.created).toHaveLength(1)
    expect(one.seriesId).toBeNull()
    const copy = await caller(owner).businessEvents.get({ id: one.id })
    expect(copy).toMatchObject({ date: target, startTime: '20:00', published: false, name: `${tag} Thursday`, city: 'Munich' })
    const series = await caller(owner).businessEvents.copy({ id: src.id, date: addDays(baseDate, 28), repeatWeeks: 2 })
    expect(series.created.map((c: any) => c.date)).toEqual([addDays(baseDate, 28), addDays(baseDate, 35), addDays(baseDate, 42)])
    const rows = await db.select().from(schema.events).where(inArray(schema.events.id, series.created.map((c: any) => c.id)))
    for (const r of rows) {
      expect(r.published).toBe(false)
      expect(r.seriesId).toBe(series.seriesId)
    }
    await expect(caller(stranger).businessEvents.copy({ id: src.id, date: target })).rejects.toThrow('You don’t manage this event.')
  })

  it('adds an artist from an Instagram link once, then reuses them', async () => {
    const ig = `${tag.replace(/-/g, '_')}_dj`.slice(0, 30)
    const a = await caller(owner).businessEvents.addFromInstagram({ instagram: `https://www.instagram.com/${ig}/`, type: 'artist' })
    profileHandles.push(a.username)
    const b = await caller(owner).businessEvents.addFromInstagram({ instagram: `@${ig}`, type: 'artist' })
    expect(b.username).toBe(a.username)
    const [p] = await db.select().from(schema.profiles).where(eq(schema.profiles.username, a.username))
    expect(p.claimed).toBe(false)
    expect(p.socials).toEqual([{ platform: 'instagram', url: `https://instagram.com/${ig}` }])
  })

  it('inbox flags drafts and missing details, and lists line-ups I play', async () => {
    const draft = await caller(owner).businessEvents.create({
      ...base, hostUsername: orgHandle, name: `${tag} Draft`, date: futureDate(5), endTime: '23:00', published: false,
    })
    const live = await caller(owner).businessEvents.create({
      ...base, hostUsername: orgHandle, name: `${tag} Live`, date: futureDate(6), endTime: '23:00', artists: [artistHandle],
    })
    const inbox = await caller(owner).businessEvents.inbox()
    expect(inbox.needs.find((n: any) => n.to === `/business/events/${draft.id}`)?.kind).toBe('draft')
    const missing = inbox.needs.find((n: any) => n.to === `/business/events/${live.id}`)
    expect(missing?.kind).toBe('missing')
    expect(missing?.detail).toContain('cover photo')
    expect(missing?.detail).toContain(`Instagram for @${artistHandle}`)
    expect(inbox.comingUp.map((c: any) => c.id)).toEqual(expect.arrayContaining([draft.id, live.id]))
    // Filtered to another page of mine (the sidebar switcher), the organizer's events drop out.
    const other = await caller(owner).businessEvents.inbox({ profile: artistHandle })
    expect(other.comingUp.some((c: any) => c.id === draft.id)).toBe(false)
    expect(other.needs.some((n: any) => n.to === `/business/events/${draft.id}`)).toBe(false)
    expect(other.profiles.length).toBe(inbox.profiles.length)
    const same = await caller(owner).businessEvents.inbox({ profile: orgHandle })
    expect(same.comingUp.map((c: any) => c.id)).toEqual(expect.arrayContaining([draft.id, live.id]))
    expect(same.needs.find((n: any) => n.to === `/business/events/${draft.id}`)?.kind).toBe('draft')
    // The stranger sees nothing of this.
    const theirs = await caller(stranger).businessEvents.inbox()
    expect(theirs.comingUp).toHaveLength(0)
  })

  it('delete removes a draft, a past night and an archived event from every tab', async () => {
    const { id: draftId } = await caller(owner).businessEvents.create({ ...base, published: false, hostUsername: orgHandle, name: `${tag} To delete` })
    await db.insert(schema.planItems).values({ dancerId: owner, itemType: 'event', itemId: draftId })
    await expect(caller(stranger).businessEvents.delete({ ids: [draftId] })).rejects.toThrow('You don’t manage this event.')
    expect(await caller(owner).businessEvents.deletePreview({ ids: [draftId] })).toMatchObject({ signedUp: 0 })
    await caller(owner).businessEvents.delete({ ids: [draftId] })
    const [gone] = await db.select({ id: schema.events.id }).from(schema.events).where(eq(schema.events.id, draftId))
    expect(gone).toBeUndefined()
    const [plan] = await db.select({ id: schema.planItems.id }).from(schema.planItems).where(eq(schema.planItems.itemId, draftId))
    expect(plan).toBeUndefined()

    const { id: pastId } = await caller(owner).businessEvents.create({ ...base, hostUsername: orgHandle, name: `${tag} Past` })
    const yesterday = new Date(Date.now() - 2 * 86400_000)
    await db.update(schema.events).set({ startDate: yesterday, endDate: yesterday }).where(eq(schema.events.id, pastId))
    const before = await caller(owner).businessEvents.list({ profile: orgHandle })
    expect(before.past.some((e: any) => e.id === pastId)).toBe(true)
    await caller(owner).businessEvents.delete({ ids: [pastId] })

    const { id: archivedId } = await caller(owner).businessEvents.create({ ...base, published: false, hostUsername: orgHandle, name: `${tag} Archived` })
    await caller(owner).businessEvents.archive({ id: archivedId })
    await caller(owner).businessEvents.delete({ ids: [archivedId] })

    const after = await caller(owner).businessEvents.list({ profile: orgHandle })
    for (const id of [draftId, pastId, archivedId]) {
      expect(after.upcoming.some((e: any) => e.id === id)).toBe(false)
      expect(after.drafts.some((e: any) => e.id === id)).toBe(false)
      expect(after.past.some((e: any) => e.id === id)).toBe(false)
      expect(after.archived.some((e: any) => e.id === id)).toBe(false)
    }
  })

  it('delete keeps a synced event as a tombstone so the v3 sync cannot recreate it', async () => {
    const { id } = await caller(owner).businessEvents.create({ ...base, hostUsername: orgHandle, name: `${tag} Synced` })
    await db.update(schema.events).set({ source: 'wedance-v3', sourceId: `${tag}-src`, sourceRef: {} }).where(eq(schema.events.id, id))
    await caller(owner).businessEvents.delete({ ids: [id] })
    const [kept] = await db.select().from(schema.events).where(eq(schema.events.id, id))
    expect(kept.archived).toBe(true)
    expect(kept.published).toBe(false)
    expect(kept.editedAt).toBeTruthy()
    expect(kept.sourceRef.removed).toBe(true)
    const lists = await caller(owner).businessEvents.list({ profile: orgHandle })
    expect(lists.upcoming.some((e: any) => e.id === id)).toBe(false)
    expect(lists.drafts.some((e: any) => e.id === id)).toBe(false)
    expect(lists.past.some((e: any) => e.id === id)).toBe(false)
    expect(lists.archived.some((e: any) => e.id === id)).toBe(false)
    await expect(caller(owner).businessEvents.get({ id })).rejects.toThrow('Event not found.')
    await expect(caller(owner).businessEvents.restore({ id })).rejects.toThrow('This event was deleted.')
  })

  it('archive removes an event from the lists', async () => {
    const { drafts } = await caller(owner).businessEvents.list()
    const target = drafts.find((e: any) => e.name === `${tag} Draft`)!
    await caller(owner).businessEvents.archive({ id: target.id })
    const after = await caller(owner).businessEvents.list()
    expect(after.drafts.some((e: any) => e.id === target.id)).toBe(false)
    expect(after.upcoming.some((e: any) => e.id === target.id)).toBe(false)
    expect(after.archived.some((e: any) => e.id === target.id)).toBe(true)
  })
})

function futureDate(days: number) {
  return new Date(Date.now() + days * 86400_000).toISOString().slice(0, 10)
}

function addDays(dateStr: string, days: number) {
  const d = new Date(dateStr + 'T00:00:00Z')
  d.setUTCDate(d.getUTCDate() + days)
  return d.toISOString().slice(0, 10)
}
