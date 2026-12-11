/**
 * List a night that isn't on WeDance yet (RAZ-1079). Any signed-in dancer,
 * not only a page they run. The organiser and venue become unclaimed pages
 * when they aren't here already; the dancer is not put on either team.
 * commit false looks only. An exact night is never listed twice.
 */
import { and, eq, gte, lt, sql } from 'drizzle-orm'
import { TRPCError } from '@trpc/server'
import { events, profiles } from '../database/schema'
import { cityInfo } from '../trpc/routers/businessEvents'
import { findLikelyDuplicates } from './profileDupes'
import { slugify, randomSuffix } from './slug'
import { isValidHandle } from '../../shared/utils/handle'
import { parseInstagramHandle } from '../../shared/utils/instagram'
import { eventLocalDate, eventLocalTime, zonedToUtc } from '../../shared/utils/eventTime'
import { eventPath } from '../../shared/utils/eventSlug'
import { listingDateError, listingTitle, planListing, type ListedNight } from '../../shared/utils/listEvent'
import { trackServer } from './posthog'

const LIST_TYPES = ['Party', 'Workshop', 'Course', 'Concert', 'Show'] as const
export type ListEventType = (typeof LIST_TYPES)[number]

/** How many nights one person may list per day. */
const DAILY_CAP = 8

export type ListMissingInput = {
  organizer: string
  venue: string
  city: string
  date: string
  startTime: string
  endTime?: string | null
  name?: string
  type: ListEventType
  ticketUrl?: string | null
  venueAddress?: string | null
  styles: string[]
  listAnyway?: boolean
  commit: boolean
}

export type ListedCard = {
  id: string
  name: string
  path: string
  date: string
  startTime: string
  organizer: string | null
  venue: string | null
  city: string | null
}

export type ListMissingResult = {
  status: 'ready' | 'already' | 'possible' | 'listed'
  event: ListedCard | null
  possible: ListedCard[]
  listing: {
    name: string
    organizer: string
    venue: string
    city: string
    date: string
    startTime: string
    ticketUrl: string | null
    organizerPage: string
    venuePage: string
  } | null
}

type PageHit = { username: string | null; name: string; created: boolean }

function typedHandle(raw: string): string | null {
  const ig = parseInstagramHandle(raw)
  const bare = raw.trim().replace(/^@/, '').toLowerCase()
  if (ig && (raw.includes('instagram.com') || raw.trim().startsWith('@') || !/\s/.test(raw))) return ig
  if (!/\s/.test(bare) && isValidHandle(bare)) return bare
  return null
}

function pageLabel(raw: string): string {
  return raw.trim().replace(/^@/, '').slice(0, 120)
}

async function freeHandle(db: any, base: string): Promise<string> {
  let username = base.slice(0, 40).replace(/^[.-]+|[.-]+$/g, '')
  if (!isValidHandle(username)) username = `night-${randomSuffix(6)}`
  for (let i = 0; i < 5; i++) {
    const [taken] = await db.select({ id: profiles.id }).from(profiles).where(eq(profiles.username, username)).limit(1)
    if (!taken) return username
    username = `${base.slice(0, 30)}-${randomSuffix(4)}`.replace(/^[.-]+|[.-]+$/g, '')
    if (!isValidHandle(username)) username = `night-${randomSuffix(6)}`
  }
  return `night-${randomSuffix(8)}`
}

/** The page for this credit, or a description of the page a commit would add. */
async function ensurePage(db: any, opts: {
  raw: string
  type: 'organizer' | 'venue'
  city: string | null
  citySlug: string | null
  dancerId: string
  address?: string | null
  write: boolean
}): Promise<PageHit> {
  const label = pageLabel(opts.raw)
  const handle = typedHandle(opts.raw)
  if (handle) {
    const [byUser] = await db.select({ username: profiles.username, name: profiles.name }).from(profiles)
      .where(eq(profiles.username, handle)).limit(1)
    if (byUser) return { ...byUser, created: false }
  }
  const dupes = await findLikelyDuplicates(db, { name: label, handle, citySlug: opts.citySlug, type: opts.type, address: opts.address })
  const hit = dupes.find(d => d.type === opts.type) ?? dupes.find(d => d.reasons.includes('handle') || d.reasons.includes('instagram'))
  if (hit) return { username: hit.username, name: hit.name, created: false }
  if (!opts.write) return { username: null, name: label, created: true }
  const username = await freeHandle(db, handle && isValidHandle(handle) ? handle : slugify(label))
  await db.insert(profiles).values({
    username, type: opts.type, name: label, city: opts.city, citySlug: opts.citySlug,
    address: opts.type === 'venue' ? (opts.address || null) : null,
    sourceRef: { source: 'community', addedBy: opts.dancerId },
  })
  return { username, name: label, created: true }
}

function toCard(e: ListedNight, city: string | null): ListedCard {
  return {
    id: e.id,
    name: e.name ?? 'Event',
    path: eventPath({ id: e.id, name: e.name }),
    date: e.date,
    startTime: e.startTime ?? '',
    organizer: e.organizerName,
    venue: e.venueName,
    city,
  }
}

const empty = { event: null, possible: [] as ListedCard[], listing: null }

export async function listMissingEvent(ctx: { db: any; dancerId: string }, input: ListMissingInput): Promise<ListMissingResult> {
  const dateError = listingDateError(input.date)
  if (dateError) throw new TRPCError({ code: 'BAD_REQUEST', message: dateError })
  if (!/^\d{2}:\d{2}$/.test(input.startTime)) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Pick a start time.' })

  const loc = await cityInfo(ctx.db, input.city)
  const tz = loc.timezone
  const dayStart = zonedToUtc(input.date, '00:00', tz)
  const rows = await ctx.db.select({
    id: events.id, name: events.name, startDate: events.startDate, timezone: events.timezone,
    organizerUsername: events.organizerUsername, organizerName: events.organizerName,
    venueUsername: events.venueUsername, venueName: events.venueName, city: events.city,
  }).from(events).where(and(
    eq(events.published, true),
    eq(events.archived, false),
    eq(events.citySlug, loc.citySlug!),
    gte(events.startDate, new Date(dayStart.getTime() - 86_400_000)),
    lt(events.startDate, new Date(dayStart.getTime() + 2 * 86_400_000)),
  ))

  const candidates: ListedNight[] = rows
    .filter((r: any) => r.startDate && eventLocalDate(r.startDate, r.timezone || tz) === input.date)
    .map((r: any) => ({
      id: r.id,
      name: r.name,
      date: input.date,
      startTime: eventLocalTime(r.startDate, r.timezone || tz),
      organizerUsername: r.organizerUsername,
      organizerName: r.organizerName,
      venueUsername: r.venueUsername,
      venueName: r.venueName,
    }))

  // Look first. Pages are created only when this call actually lists the night.
  const lookedUp = {
    organizer: await ensurePage(ctx.db, { raw: input.organizer, type: 'organizer', city: loc.city, citySlug: loc.citySlug, dancerId: ctx.dancerId, write: false }),
    venue: await ensurePage(ctx.db, { raw: input.venue, type: 'venue', city: loc.city, citySlug: loc.citySlug, dancerId: ctx.dancerId, address: input.venueAddress, write: false }),
  }

  const plan = planListing({
    date: input.date,
    startTime: input.startTime,
    organizer: input.organizer,
    venue: input.venue,
    organizerUsername: lookedUp.organizer.username,
    venueUsername: lookedUp.venue.username,
    listAnyway: input.listAnyway,
  }, candidates)

  const track = (outcome: 'listed' | 'already' | 'possible', eventId: string | null) => {
    if (!input.commit) return
    trackServer(ctx as any, 'event_listed', {
      event_id: eventId, city: loc.citySlug, type: input.type, has_ticket: !!input.ticketUrl, outcome,
    })
  }

  if (plan.status === 'already') {
    track('already', plan.event.id)
    return { status: 'already', ...empty, event: toCard(plan.event, loc.city) }
  }
  if (plan.status === 'possible') {
    track('possible', null)
    return { status: 'possible', ...empty, possible: plan.events.map(e => toCard(e, loc.city)) }
  }

  const previewOrg = lookedUp.organizer
  const previewVenue = lookedUp.venue
  const name = listingTitle({ name: input.name, organizer: previewOrg.name })
  const listing = {
    name, organizer: previewOrg.name, venue: previewVenue.name, city: loc.city ?? input.city,
    date: input.date, startTime: input.startTime, ticketUrl: input.ticketUrl || null,
    organizerPage: previewOrg.created || !previewOrg.username ? 'new' : `@${previewOrg.username}`,
    venuePage: previewVenue.created || !previewVenue.username ? 'new' : `@${previewVenue.username}`,
  }
  if (!input.commit) return { status: 'ready', ...empty, listing }

  const organizer = await ensurePage(ctx.db, { raw: input.organizer, type: 'organizer', city: loc.city, citySlug: loc.citySlug, dancerId: ctx.dancerId, write: true })
  const venue = await ensurePage(ctx.db, { raw: input.venue, type: 'venue', city: loc.city, citySlug: loc.citySlug, dancerId: ctx.dancerId, address: input.venueAddress, write: true })

  const [used] = await ctx.db.select({ n: sql<number>`count(*)::int` }).from(events).where(and(
    eq(events.source, 'community'),
    sql`${events.sourceRef}->>'listedBy' = ${ctx.dancerId}`,
    gte(events.createdAt, new Date(Date.now() - 86_400_000)),
  ))
  if ((used?.n ?? 0) >= DAILY_CAP) {
    throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: 'You’ve listed several events today. Thanks — try again tomorrow.' })
  }

  const start = zonedToUtc(input.date, input.startTime, tz)
  let end = new Date(start.getTime() + 3 * 3600_000)
  if (input.endTime) {
    end = zonedToUtc(input.date, input.endTime, tz)
    if (end <= start) end = new Date(end.getTime() + 86_400_000)
  }
  const slug = `${slugify(name)}-${randomSuffix(5)}`
  const [ev] = await ctx.db.insert(events).values({
    name, type: input.type, isFestival: false,
    startDate: start, endDate: end, timezone: tz,
    city: loc.city, citySlug: loc.citySlug, country: loc.country,
    venueUsername: venue.username, venueName: venue.name, venueAddress: input.venueAddress || null,
    organizerUsername: organizer.username, organizerName: organizer.name,
    styles: input.styles, description: '', cover: '',
    ticketUrl: input.ticketUrl || null, link: input.ticketUrl || null, price: '',
    published: true, archived: false,
    source: 'community', sourceRef: { listedBy: ctx.dancerId },
    slug, hostProfileId: null,
  }).returning({ id: events.id })

  track('listed', ev!.id)
  return {
    status: 'listed',
    ...empty,
    event: toCard({
      id: ev!.id, name, date: input.date, startTime: input.startTime,
      organizerUsername: organizer.username, organizerName: organizer.name,
      venueUsername: venue.username, venueName: venue.name,
    }, loc.city),
  }
}
