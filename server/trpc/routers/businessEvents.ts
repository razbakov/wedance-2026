import { z } from 'zod'
import { eq, and, or, gte, lt, inArray, isNull, isNotNull, ne, desc, asc, sql } from 'drizzle-orm'
import { TRPCError } from '@trpc/server'
import { router, protectedProcedure, publicProcedure } from '../trpc'
import { events, profiles, profileMembers, profileClaims, cities, profileSuggestions, bookingInquiries, planItems, attendances, festivals, festivalSignups, dancers, eventFlyers, eventPosts, eventRsvps, follows, reviews } from '../../database/schema'
import { waitingLong } from '../../../shared/utils/bookingAccept'
import { slugify, randomSuffix } from '../../utils/slug'
import { resolveTimezone, seriesKey } from '../../utils/v3EventSync'
import { zonedToUtc, eventLocalDate, eventLocalTime, eventLocalWeekday } from '../../../shared/utils/eventTime'
import { requireMember, linksInstagram } from './business'
import { findLikelyDuplicates, notMerged } from '../../utils/profileDupes'
import { onlyGranted, type GrantCtx } from '../../utils/profileAccess'
import { assertScope } from '../scopes'
import { parseInstagramHandle, handleFromInstagram, instagramUrl } from '../../../shared/utils/instagram'
import { isValidHandle } from '../../../shared/utils/handle'
import { joinRequestsForOwner } from './businessTeam'
import { eventPath } from '../../../shared/utils/eventSlug'
import { flyerStatusFor } from '../../utils/flyer/paint'
import { asksWaitingFor } from './venueAsks'
import { SESSION_TYPES, type FestivalDetails } from '../../../shared/types/festivalDetails'
import { cleanSession, inferDurations } from '../../../shared/utils/programme'
import { seriesDates, weekdayOf, MAX_SERIES } from '../../../shared/utils/recurrence'
import { eventGaps } from '../../../shared/utils/eventChecklist'
import { cleanCoOrganizers, CO_ORGANIZERS_MAX, CO_ORGANIZER_ROLE_MAX, type CoOrganizer } from '../../../shared/utils/coOrganizers'
import { EVENT_ARTISTS_MAX, PASS_DESCRIPTION_MAX, PRACTICAL_INFO_LINE_MAX, PRACTICAL_INFO_MAX } from '../../../shared/utils/eventLimits'
import { randomUUID } from 'node:crypto'
import { profileGroup, trackServer } from '../../utils/posthog'
import { scheduleInstagramImport } from '../../utils/instagram/profileImport'
import { cancelEvent, uncancelEvent, signupsOf, backOnRecipients, CANCEL_REASON_MAX } from '../../utils/eventCancel'
import { siteUrl } from '../../utils/profileFeed'
import { wantsFlyerReminder, PULSE_MIN, type PulseNumber } from '../../../shared/utils/businessHome'
import { countsAsFestival } from '../../../shared/utils/entryWord'
import { planDrafted } from '../../../shared/utils/posts'

/**
 * Business mode — events a profile runs, and the /business home inbox.
 *
 * An event created here gets `host_profile_id`; whoever manages that profile
 * (profile_members) can edit, duplicate and archive it. Synced v3 events have
 * no host profile and stay read-only here. Organizers type local wall-clock
 * times; we store the UTC instant plus the city's IANA timezone, like the sync.
 */

/** Shift every session date inside festival details by `shiftMs` milliseconds. */
function shiftFestivalSessions(festival: FestivalDetails | null | undefined, shiftMs: number): FestivalDetails | null {
  if (!festival) return null
  if (!festival.sessions?.length) return festival
  return {
    ...festival,
    sessions: festival.sessions.map(s => ({
      ...s,
      date: eventLocalDate(new Date(new Date(`${s.date}T12:00:00Z`).getTime() + shiftMs), 'UTC'),
    })),
  }
}

const EVENT_TYPES = ['Party', 'Workshop', 'Course', 'Festival', 'Weekender', 'Congress', 'Concert', 'Show'] as const
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Pick a date.')
const hhmm = z.string().regex(/^\d{2}:\d{2}$/, 'Pick a time.')

const ymdStr = z.string().regex(/^\d{4}-\d{2}-\d{2}$/)
const text = (max: number) => z.string().trim().max(max)
const festivalInput = z.object({
  logo: z.string().url().or(z.literal('')).optional(),
  accentColor: z.string().regex(/^#[0-9a-fA-F]{6}$/).or(z.literal('')).optional(),
  socialLinks: z.array(z.object({ platform: text(20), url: z.string().url() })).max(10).default([]),
  practicalInfo: z.array(text(PRACTICAL_INFO_LINE_MAX)).max(PRACTICAL_INFO_MAX).default([]),
  passes: z.array(z.object({
    name: text(80).min(1, 'Name every pass.'),
    price: z.number().min(0).max(100000),
    days: z.array(text(12)).max(14).default([]),
    description: text(PASS_DESCRIPTION_MAX).optional(),
    soldOut: z.boolean().optional(),
    workshopCount: z.number().int().min(0).max(100).optional(),
    includesParty: z.boolean().optional(),
    couplePrice: z.number().min(0).max(200000).optional(),
    sessions: z.array(z.string().trim().min(1).max(60)).max(200).optional(),
  })).max(30).default([]),
  payAtDoor: z.boolean().optional(),
  sessions: z.array(z.object({
    id: z.string().trim().min(1).max(60),
    date: ymdStr,
    time: z.string().regex(/^\d{2}:\d{2}$/, 'Give every session a time.'),
    // Left out = worked out on save (until the next item, the event's end, or the type's default).
    duration: z.number().int().min(0).max(1440).optional(),
    type: z.enum(SESSION_TYPES),
    title: text(160).min(1, 'Give every session a title.'),
    artist: text(200).default(''),
    with: z.array(text(200)).max(6).optional(),
    style: text(40).default(''),
    // Workshops only; dropped on every other type.
    level: z.enum(['Beginner', 'Intermediate', 'Advanced']).optional(),
    room: text(60).optional(),
    venue: text(200).optional(),
    description: text(1000).optional(),
  })).max(300).default([]),
  videos: z.record(z.string(), z.string().url()).default({}),
})
export const eventInput = z.object({
  name: z.string().trim().min(1, 'Add a name.').max(160),
  type: z.enum(EVENT_TYPES),
  date: ymd,
  startTime: hhmm,
  endTime: hhmm.nullable().optional(),
  // Multi-day events (festivals, weekenders). Defaults to `date`.
  endDate: ymd.nullable().optional(),
  city: z.string().trim().max(120).nullable().optional(),
  venueUsername: z.string().max(200).nullable().optional(),
  venueName: z.string().trim().max(200).nullable().optional(),
  venueAddress: z.string().trim().max(300).nullable().optional(),
  artists: z.array(z.string().min(1).max(200)).max(EVENT_ARTISTS_MAX).default([]),
  // Other pages that run it with the organiser (#456): credit, no edit rights.
  coOrganizers: z.array(z.object({
    username: z.string().trim().min(1).max(200),
    role: z.string().trim().max(CO_ORGANIZER_ROLE_MAX).optional(),
  })).max(CO_ORGANIZERS_MAX).default([]),
  styles: z.array(z.string().min(1).max(40)).max(20).default([]),
  description: z.string().max(8000).default(''),
  cover: z.string().url().nullable().optional(),
  ticketUrl: z.string().url().nullable().optional(),
  // One price per line ("Workshops free\nFrom 21:00 · 10€").
  price: z.string().max(400).default(''),
  published: z.boolean().default(false),
  agenda: z.array(z.object({ time: z.string().trim().max(20), what: z.string().trim().max(160) })).max(20).default([]),
  // Which photo of each artist the flyer uses: a URL, or null for name only.
  flyerOptions: z.object({
    showAgenda: z.boolean().optional(),
    photos: z.record(z.string(), z.string().url().nullable()).optional(),
    // How this event names an artist (suggested to their profile until they approve).
    names: z.record(z.string(), z.string().trim().min(1).max(120)).optional(),
  }).default({}),
  // A festival's page (logo, links, passes, programme…); null for an ordinary
  // event. Its permanent key is set by the server, never by the form.
  festival: festivalInput.nullable().optional(),
})
type EventInput = z.infer<typeof eventInput>

/**
 * The programme as stored: every session gets a length (#455: until the next
 * item that day, else the event's end, else the type's default) and a level
 * only when it's a workshop. Mutates `input.festival` in place.
 */
function settleProgramme<T extends { date: string; endDate?: string | null; endTime?: string | null; festival?: any }>(
  input: T,
  bounds: { date: string; endDate?: string | null; endTime?: string | null } = input,
): T {
  if (input.festival?.sessions) {
    input.festival.sessions = inferDurations(input.festival.sessions, bounds).map(cleanSession)
  }
  return input
}

export async function profilesIManage(ctx: { db: any; dancerId: string } & GrantCtx) {
  const rows = await ctx.db
    .select({ id: profiles.id, username: profiles.username, name: profiles.name, type: profiles.type })
    .from(profileMembers)
    .innerJoin(profiles, eq(profiles.id, profileMembers.profileId))
    .where(eq(profileMembers.dancerId, ctx.dancerId))
  // A connected app sees only the profiles it was given.
  return onlyGranted(ctx, rows, (r: any) => r.id)
}

// The profile that runs an event: its host; for a synced event (no host yet),
// its organizer's profile on WeDance, else its venue's.
export async function eventHostProfile(db: any, ev: any): Promise<{ id: string; username: string; type: string; name: string } | null> {
  const cols = { id: profiles.id, username: profiles.username, type: profiles.type, name: profiles.name }
  if (ev.hostProfileId) {
    const [h] = await db.select(cols).from(profiles).where(eq(profiles.id, ev.hostProfileId))
    return h ?? null
  }
  const handles = [ev.organizerUsername, ev.venueUsername].filter(Boolean) as string[]
  if (!handles.length) return null
  const rows = await db.select(cols).from(profiles).where(inArray(profiles.username, handles))
  return rows.find((r: any) => r.username === ev.organizerUsername) ?? rows.find((r: any) => r.username === ev.venueUsername) ?? null
}

// Every event is editable. A hosted event: by its host's managers. A synced
// event: by the managers of its organizer's or venue's profile. Admins: any.
export async function requireEventManager(ctx: { db: any; dancerId: string; isAdmin?: boolean } & GrantCtx, id: string) {
  const [ev] = await ctx.db.select().from(events).where(eq(events.id, id))
  if (!ev) throw new TRPCError({ code: 'NOT_FOUND', message: 'Event not found.' })
  if (ctx.isAdmin) return ev
  const handles = [ev.organizerUsername, ev.venueUsername].filter(Boolean) as string[]
  const all: string[] = ev.hostProfileId
    ? [ev.hostProfileId]
    : handles.length
      ? (await ctx.db.select({ id: profiles.id }).from(profiles).where(inArray(profiles.username, handles))).map((p: any) => p.id)
      : []
  // A connected app may manage it only through a profile it was given.
  const candidates = onlyGranted(ctx, all, id => id)
  if (all.length && !candidates.length) {
    // On the team but not in this app's grant → reconnect helps; not on the team → it doesn't (#454).
    const [onTeam] = await ctx.db.select({ id: profileMembers.id }).from(profileMembers)
      .where(and(inArray(profileMembers.profileId, all), eq(profileMembers.dancerId, ctx.dancerId))).limit(1)
    if (!onTeam) throw new TRPCError({ code: 'FORBIDDEN', message: 'You don’t manage this event, so reconnecting won’t help. Its organizer or venue can edit it, or a WeDance admin.' })
    throw new TRPCError({ code: 'FORBIDDEN', message: 'This app wasn’t given access to the profile that runs this event. Reconnect it and tick the profile on the consent screen.' })
  }
  const [m] = candidates.length
    ? await ctx.db.select({ id: profileMembers.id }).from(profileMembers)
      .where(and(inArray(profileMembers.profileId, candidates), eq(profileMembers.dancerId, ctx.dancerId)))
    : []
  if (!m) throw new TRPCError({ code: 'FORBIDDEN', message: 'You don’t manage this event. Its organizer or venue can edit it, or a WeDance admin.' })
  return ev
}

// Canonical city → slug, country and timezone (CityCombobox saves the English name).
export async function cityInfo(db: any, name: string | null | undefined) {
  if (!name) return { city: null, citySlug: null, country: null, timezone: 'Europe/Berlin' }
  const [c] = await db.select({ name: cities.name, slug: cities.slug, country: cities.country, countryCode: cities.countryCode, lng: cities.lng })
    .from(cities).where(sql`lower(${cities.name}) = lower(${name})`).limit(1)
  return c
    ? { city: c.name, citySlug: c.slug, country: c.country, timezone: resolveTimezone(c.countryCode, c.lng) }
    : { city: name, citySlug: slugify(name), country: null, timezone: 'Europe/Berlin' }
}

// Build the DB row from the form. Times are local to the event's city.
async function toRow(db: any, host: { username: string; type: string } | null, input: EventInput, existing?: any) {
  let venue: { username: string; name: string; address: string | null; city: string | null } | null = null
  if (input.venueUsername) {
    const [v] = await db.select({ username: profiles.username, name: profiles.name, address: profiles.address, city: profiles.city })
      .from(profiles).where(eq(profiles.username, input.venueUsername))
    if (!v) throw new TRPCError({ code: 'BAD_REQUEST', message: 'That venue isn’t on WeDance.' })
    venue = v
  }
  // A synced event keeps its organizer when the editor isn't it (an admin, the venue).
  const organizerUsername = host?.type === 'organizer' ? host.username : (existing?.organizerUsername ?? null)
  let coOrganizers = cleanCoOrganizers(input.coOrganizers, [organizerUsername, host?.username])
  if (coOrganizers.length) {
    // Each must be a page on WeDance; stored under its handle as written there.
    const rows: { username: string }[] = await db.select({ username: profiles.username }).from(profiles)
      .where(inArray(sql`lower(${profiles.username})`, coOrganizers.map(c => c.username)))
    const found = new Map(rows.map(r => [r.username.toLowerCase(), r.username]))
    const unknown = coOrganizers.filter(c => !found.has(c.username)).map(c => `@${c.username}`)
    if (unknown.length) throw new TRPCError({ code: 'BAD_REQUEST', message: `Not on WeDance yet: ${unknown.join(', ')}. Add their page first (from their Instagram).` })
    coOrganizers = coOrganizers.map(c => ({ ...c, username: found.get(c.username)! }))
  }
  const loc = await cityInfo(db, input.city || venue?.city)
  const start = zonedToUtc(input.date, input.startTime, loc.timezone)
  let end: Date | null = null
  if (input.endTime || input.endDate) {
    end = zonedToUtc(input.endDate || input.date, input.endTime || input.startTime, loc.timezone)
    // "22:00–03:00" on one date means the party ends the next morning.
    if (end <= start && !input.endDate) end = new Date(end.getTime() + 86400_000)
    if (end <= start) throw new TRPCError({ code: 'BAD_REQUEST', message: 'The end must be after the start.' })
  }
  return {
    name: input.name,
    type: input.type,
    isFestival: ['Festival', 'Weekender', 'Congress'].includes(input.type),
    startDate: start,
    endDate: end ?? new Date(start.getTime() + 3 * 3600_000),
    timezone: loc.timezone,
    city: loc.city,
    citySlug: loc.citySlug,
    country: loc.country,
    venueUsername: venue?.username ?? (host?.type === 'venue' && !input.venueName ? host.username : null),
    venueName: venue?.name ?? input.venueName ?? null,
    venueAddress: venue?.address ?? input.venueAddress ?? null,
    organizerUsername,
    coOrganizers,
    artists: input.artists,
    styles: input.styles,
    description: input.description,
    cover: input.cover ?? '',
    ticketUrl: input.ticketUrl ?? null,
    price: input.price,
    published: input.published,
    agenda: input.agenda.filter(a => a.what),
    flyerOptions: input.flyerOptions,
    // The event's details (programme by day, passes, practical info; for
    // festivals also logo, colour, links), for every type: the key stays
    // (dancers' plans and picks hang on it).
    ...(input.festival !== undefined
      ? { festival: input.festival ? { ...input.festival, key: existing?.festival?.key ?? existing?.slug ?? null } : (existing?.festival ?? null) }
      : {}),
    // A hosted event keeps its archive state on save (Restore brings it back);
    // a new or synced event is live.
    archived: existing?.hostProfileId ? !!existing.archived : false,
    updatedAt: new Date(),
  }
}

// What a published event still lacks, in plain words. Shared by the list, the
// editor and the home inbox so they always agree (and, keyed, by the MCP tools).
async function gapsFor(db: any, evs: any[]) {
  const handles = [...new Set(evs.flatMap(e => (e.artists ?? []) as string[]))]
  const artistRows = handles.length
    ? await db.select({ username: profiles.username, photo: profiles.photo, photos: profiles.photos, socials: profiles.socials }).from(profiles).where(inArray(profiles.username, handles))
    : []
  const byHandle = new Map<string, any>(artistRows.map((a: any) => [a.username, a]))
  return new Map(evs.map(e => [e.id, eventGaps(e, byHandle)]))
}
// Where the event's flyers stand: any finished, any still painting, one kept.
async function flyerSummary(db: any, eventId: string) {
  const rows: { status: string; kept: boolean; url: string | null }[] = await db
    .select({ status: eventFlyers.status, kept: sql<boolean>`${eventFlyers.keptAt} is not null`, url: eventFlyers.url })
    .from(eventFlyers).where(eq(eventFlyers.eventId, eventId)).orderBy(desc(eventFlyers.createdAt)).limit(50)
  const ready = rows.filter(r => r.status === 'ready')
  return {
    ready: ready.length,
    painting: rows.filter(r => r.status === 'painting' || r.status === 'checking').length,
    kept: rows.some(r => r.kept),
    latestUrl: (rows.find(r => r.kept) ?? ready[0])?.url ?? null,
  }
}
async function checklistFor(db: any, evs: any[]) {
  const gaps = await gapsFor(db, evs)
  return new Map([...gaps].map(([id, g]) => [id, g.map(x => x.label)]))
}

const listColumns = {
  id: events.id, name: events.name, type: events.type, startDate: events.startDate, endDate: events.endDate,
  timezone: events.timezone, published: events.published, cover: events.cover, ticketUrl: events.ticketUrl,
  price: events.price, venueUsername: events.venueUsername, venueName: events.venueName, artists: events.artists,
  coOrganizers: events.coOrganizers,
  city: events.city, hostProfileId: events.hostProfileId, seriesId: events.seriesId,
  organizerName: events.organizerName, organizerUsername: events.organizerUsername, slug: events.slug,
  // What a flyer is made from (flyerStatusFor).
  venueAddress: events.venueAddress, styles: events.styles, agenda: events.agenda, flyerOptions: events.flyerOptions,
  cancelledAt: events.cancelledAt, cancelReason: events.cancelReason,
}

// A recurring series (recurring_series): the template event plus the rule.
// Festivals aren't repeated this way (each edition has its own key and page),
// but a weekly party's programme is: each date gets a copy on its own day,
// under its own key.
const seriesInput = eventInput.extend({
  hostUsername: z.string().min(1),
  every: z.enum(['week', '2weeks', 'month']),
  until: ymd.nullable().optional(),
  count: z.number().int().min(1).max(MAX_SERIES).nullable().optional(),
  skip: z.array(ymd).max(MAX_SERIES).default([]),
  monthWeek: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(-1)]).nullable().optional(),
}).refine(i => i.until || i.count, { message: 'Give an end date (until) or a number of dates (count).', path: ['until'] })
type SeriesInput = z.infer<typeof seriesInput>

function planSeries(input: SeriesInput) {
  try {
    return seriesDates({ start: input.date, every: input.every, until: input.until, count: input.count, skip: input.skip, monthWeek: input.monthWeek })
  } catch (e) {
    throw new TRPCError({ code: 'BAD_REQUEST', message: (e as Error).message })
  }
}

/** The upcoming, not archived dates of a series run on WeDance. */
async function seriesRows(db: any, seriesId: string) {
  return db.select().from(events)
    .where(and(eq(events.seriesId, seriesId), eq(events.archived, false), sql`${events.hostProfileId} IS NOT NULL`, gte(events.startDate, new Date(Date.now() - 6 * 3600_000))))
    .orderBy(asc(events.startDate)).limit(MAX_SERIES * 2)
}

/**
 * Who's coming to an event, for its team. Counts include everyone (plan adds,
 * festival sign-ups, tickets, ticket stubs not claimed yet). Names only for
 * dancers whose profile is public AND who show themselves on one of the
 * event's public lists: "who's going" (plan share), their attendance
 * visibility, or the festival's ticket roster. Nobody's email.
 */
export async function eventAttendees(db: any, ev: any) {
  const key: string | null = (ev.festival as any)?.key ?? (ev.isFestival ? ev.slug : null)
  type Row = { going: boolean; signedUp: boolean; ticket: boolean; visible: boolean }
  const by = new Map<string, Row>()
  const row = (id: string) => by.get(id) ?? (by.set(id, { going: false, signedUp: false, ticket: false, visible: false }), by.get(id)!)
  let stubTickets = 0

  const plans = await db.select({ dancerId: planItems.dancerId, shareGoing: planItems.shareGoing }).from(planItems)
    .where(or(and(eq(planItems.itemType, 'event'), eq(planItems.itemId, ev.id)), key ? and(eq(planItems.itemType, 'festival'), eq(planItems.itemId, key)) : undefined))
  for (const p of plans) { const r = row(p.dancerId); r.going = true; if (p.shareGoing) r.visible = true }

  const att = await db.select({ dancerId: attendances.dancerId, status: attendances.status, visibility: attendances.visibility }).from(attendances).where(eq(attendances.eventId, ev.id))
  for (const a of att) {
    if (!a.dancerId) { if (a.status === 'ticket_holder') stubTickets++; continue }
    const r = row(a.dancerId)
    r.going = true
    if (a.status === 'ticket_holder') r.ticket = true
    if (a.visibility !== 'hidden') r.visible = true
  }

  if (key) {
    const [f] = await db.select({ id: festivals.id }).from(festivals).where(eq(festivals.slug, key))
    if (f) {
      const signups = await db.select({ dancerId: festivalSignups.dancerId, paid: festivalSignups.paidAmount, verified: festivalSignups.verifiedTicketHolder, visibility: festivalSignups.rosterVisibility })
        .from(festivalSignups).where(eq(festivalSignups.festivalId, f.id))
      for (const s of signups) {
        const ticket = s.verified || s.paid > 0
        if (!s.dancerId) { if (ticket) stubTickets++; continue }
        const r = row(s.dancerId)
        r.signedUp = true
        if (ticket) r.ticket = true
        // The festival's public roster lists verified ticket holders who didn't hide.
        if (s.verified && s.visibility !== 'hidden') r.visible = true
      }
    }
  }

  const ids = [...by.keys()]
  const people = ids.length
    ? await db.select({ id: dancers.id, name: dancers.name, username: dancers.username, city: dancers.city, profilePublic: dancers.profilePublic }).from(dancers).where(inArray(dancers.id, ids))
    : []
  const status = (r: Row) => r.ticket ? 'ticket' : r.signedUp ? 'signed up' : 'going'
  const named = people
    .filter((p: any) => p.profilePublic !== false && by.get(p.id)!.visible)
    .map((p: any) => ({ name: p.name, handle: p.username, city: p.city, status: status(by.get(p.id)!) }))
    .sort((a: any, b: any) => ['ticket', 'signed up', 'going'].indexOf(a.status) - ['ticket', 'signed up', 'going'].indexOf(b.status) || a.name.localeCompare(b.name))
  const all = [...by.values()]
  const total = all.length + stubTickets
  return {
    counts: {
      total,
      going: all.filter(r => r.going).length,
      signedUp: all.filter(r => r.signedUp).length,
      tickets: all.filter(r => r.ticket).length + stubTickets,
      named: named.length,
      hidden: total - named.length,
    },
    attendees: named,
  }
}

const csvCell = (v: unknown) => {
  const s = String(v ?? '')
  // Quote everything; neutralise spreadsheet formulas.
  return `"${(/^[=+\-@]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`
}
export const attendeesCsv = (rows: { name: string; handle: string | null; city: string | null; status: string }[]) =>
  ['name,handle,city,status', ...rows.map(r => [r.name, r.handle ?? '', r.city, r.status].map(csvCell).join(','))].join('\n')

// A copy of an event row, moved by `shift` ms: the same wall-clock time in the
// event's zone (so a copy across the DST switch doesn't drift by an hour),
// festival session dates moved along, a fresh slug and festival key (the DB
// has a unique index on festival->>'key'). `extra` overrides fields.
function shiftedCopy(ev: any, shift: number, extra: Record<string, unknown> = {}) {
  const { id: _i, slug: _s, sourceId: _si, createdAt: _c, syncedAt: _y, editedAt: _ea, editedBy: _eb, ...copy } = ev
  const slug = `${slugify(ev.name ?? 'event')}-${randomSuffix(5)}`
  const shifted = shiftFestivalSessions(ev.festival, shift)
  const move = (d: Date | string) => zonedToUtc(eventLocalDate(new Date(new Date(d).getTime() + shift), ev.timezone), eventLocalTime(d, ev.timezone), ev.timezone)
  return {
    ...copy,
    slug,
    // A caption is written for one date; each copy writes its own.
    caption: null,
    startDate: move(ev.startDate),
    endDate: ev.endDate ? move(ev.endDate) : null,
    festival: shifted ? { ...shifted, key: slug } : null,
    updatedAt: new Date(),
    ...extra,
  }
}

const MAX_CANCEL = 50

/** A synced event that was deleted stays as a tombstone (so the v3 sync does not recreate it) and is hidden from every list. */
function notRemoved() {
  return sql`coalesce(${events.sourceRef}->>'removed', '') <> 'true'`
}

/** Plans and reviews hang off the id (and a festival's key) with no foreign key, so they go with the event. */
async function dropPlansAndReviews(db: any, evs: { id: string; festival?: { key?: string | null } | null }[]) {
  const ids = evs.map(e => e.id)
  const keys = [...new Set(evs.map(e => e.festival?.key).filter((k): k is string => !!k))]
  await db.delete(planItems).where(or(
    and(eq(planItems.itemType, 'event'), inArray(planItems.itemId, ids)),
    ...(keys.length ? [and(eq(planItems.itemType, 'festival'), inArray(planItems.itemId, keys))] : []),
    ...keys.map(k => and(eq(planItems.itemType, 'workshop'), sql`${planItems.itemId} like ${`${k}:%`}`)),
  ))
  await db.delete(reviews).where(or(
    and(sql`${reviews.targetType} = 'event'`, inArray(reviews.targetSlug, ids)),
    ...(keys.length ? [and(sql`${reviews.targetType} = 'festival'`, inArray(reviews.targetSlug, keys))] : []),
  ))
}

/** An event I manage that can be cancelled: live (published, not archived) and not over yet. */
async function cancellable(ctx: any, id: string) {
  const ev = await requireEventManager(ctx, id)
  if (ev.archived || !ev.published) throw new TRPCError({ code: 'BAD_REQUEST', message: `“${ev.name ?? 'This event'}” isn’t published, so nobody can have signed up: archive it instead.` })
  const end = ev.endDate ?? ev.startDate
  if (end && new Date(end).getTime() < Date.now()) throw new TRPCError({ code: 'BAD_REQUEST', message: `“${ev.name ?? 'This event'}” is already over.` })
  return ev
}

export const businessEventsRouter = router({
  // Events of the profiles I manage (optionally one), newest-relevant first.
  list: protectedProcedure
    .input(z.object({ profile: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const mine = await profilesIManage(ctx)
      const scope = input?.profile ? mine.filter((p: any) => p.username === input.profile) : mine
      if (!scope.length) return { upcoming: [], drafts: [], past: [], archived: [] }
      const byId = new Map(scope.map((p: any) => [p.id, p]))
      const ids = scope.map((p: any) => p.id)
      const rows = await ctx.db.select(listColumns).from(events)
        .where(and(inArray(events.hostProfileId, ids), eq(events.archived, false)))
        .orderBy(asc(events.startDate)).limit(500)
      // Archived: the latest 50, newest first; Restore brings one back as a draft.
      const gone = await ctx.db.select(listColumns).from(events)
        .where(and(inArray(events.hostProfileId, ids), eq(events.archived, true), notRemoved()))
        .orderBy(desc(events.updatedAt)).limit(50)
      const checks = await checklistFor(ctx.db, rows)
      const now = Date.now()
      const shape = (e: any) => ({ ...e, host: hostSummary(byId.get(e.hostProfileId)), missing: checks.get(e.id) ?? [], role: 'host' as const, canEdit: true, by: null as string | null, to: `/business/events/${e.id}` })
      const shaped = rows.map(shape)
      const ahead = (e: any) => new Date(e.endDate ?? e.startDate).getTime() >= now
      // Plus the events I take part in (venue, organizer, line-up), from a year back.
      const others = await eventsImIn(ctx.db, scope, gte(events.endDate, new Date(now - 365 * 86400_000)))
      const byStart = (a: any, b: any) => +new Date(a.startDate) - +new Date(b.startDate)
      const live = [...shaped.filter((e: any) => e.published), ...others].sort(byStart)
      return {
        // Upcoming and past: published. Drafts: mine, not published yet, any date.
        upcoming: live.filter(ahead),
        drafts: shaped.filter((e: any) => !e.published),
        past: live.filter((e: any) => !ahead(e)).reverse().slice(0, 30),
        archived: gone.map((e: any) => ({ ...e, host: hostSummary(byId.get(e.hostProfileId)), missing: [] as string[], role: 'host' as const, canEdit: true, by: null as string | null, to: `/business/events/${e.id}` })),
      }
    }),

  // For the public event page: may the viewer edit this event? Same rule as
  // requireEventManager (hosted events only; host's managers or an admin).
  canEdit: publicProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      if (!ctx.dancerId) return { canEdit: false }
      try {
        await requireEventManager({ ...ctx, dancerId: ctx.dancerId }, input.id)
        return { canEdit: true }
      } catch {
        return { canEdit: false }
      }
    }),

  get: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .query(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      if (ev.sourceRef?.removed) throw new TRPCError({ code: 'NOT_FOUND', message: 'Event not found.' })
      const host = await eventHostProfile(ctx.db, ev)
      const [venue] = ev.venueUsername
        ? await ctx.db.select({ name: profiles.name, address: profiles.address }).from(profiles).where(eq(profiles.username, ev.venueUsername))
        : [null]
      const tz = ev.timezone || 'Europe/Berlin'
      const end = ev.endDate ? new Date(ev.endDate) : null
      const sameDay = !end || eventLocalDate(end, tz) === eventLocalDate(ev.startDate, tz)
        // A night that ends before noon the next day reads as one date with an end time.
        || (end.getTime() - new Date(ev.startDate).getTime() < 18 * 3600_000)
      const gaps = (await gapsFor(ctx.db, [ev])).get(ev.id) ?? []
      return {
        id: ev.id,
        host: host ? { username: host.username, name: host.name, type: host.type } : null,
        // Synced from wedance.vip and not saved here yet: the first save takes it over.
        synced: !ev.hostProfileId,
        // A synced weekly date: archiving can take the whole series off.
        recurring: !ev.hostProfileId && !!seriesKey(ev.sourceId, ev.seriesId),
        archived: !!ev.archived,
        // Cancelled by its organiser (RAZ-948): still listed, marked with the reason.
        cancelledAt: (ev.cancelledAt ?? null) as Date | null,
        cancelReason: (ev.cancelReason ?? null) as string | null,
        editedAt: ev.editedAt as Date | null,
        name: ev.name ?? '',
        type: (EVENT_TYPES as readonly string[]).includes(ev.type) ? ev.type : 'Party',
        date: eventLocalDate(ev.startDate, tz),
        startTime: eventLocalTime(ev.startDate, tz),
        endTime: end ? eventLocalTime(end, tz) : null,
        endDate: end && !sameDay ? eventLocalDate(end, tz) : null,
        city: ev.city ?? '',
        venueUsername: ev.venueUsername,
        // A venue on WeDance: its current name and address, not the copy made at save.
        venueName: venue?.name || ev.venueName || '',
        venueAddress: venue?.address || ev.venueAddress || '',
        artists: ev.artists ?? [],
        coOrganizers: (ev.coOrganizers ?? []) as CoOrganizer[],
        styles: ev.styles ?? [],
        description: ev.description ?? '',
        cover: ev.cover || null,
        ticketUrl: ev.ticketUrl,
        price: ev.price ?? '',
        published: ev.published,
        agenda: (ev.agenda ?? []) as { time: string; what: string }[],
        flyerOptions: (ev.flyerOptions ?? {}) as { showAgenda?: boolean; photos?: Record<string, string | null>; names?: Record<string, string> },
        festival: (ev.festival ?? null) as import('../../../shared/types/festivalDetails').FestivalDetails | null,
        timezone: tz,
        missing: gaps.map(g => g.label),
        // The same list keyed, plus the flyer: what the MCP tools turn into next steps.
        gaps,
        flyer: await flyerSummary(ctx.db, ev.id),
        isFestival: countsAsFestival(ev),
        // A festival is promoted as this plan, not as one flyer (RAZ-986).
        contentPlan: {
          drafted: planDrafted(await ctx.db.select({ status: eventPosts.status, dueOn: eventPosts.dueOn }).from(eventPosts).where(eq(eventPosts.eventId, ev.id))),
        },
      }
    }),

  create: protectedProcedure
    .input(eventInput.extend({ hostUsername: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      settleProgramme(input)
      // A connected app publishes only with business:publish.
      if (input.published) assertScope(ctx, 'business:publish')
      const host = await requireMember(ctx, input.hostUsername)
      const row = await toRow(ctx.db, host, input)
      const slug = `${slugify(input.name)}-${randomSuffix(5)}`
      const [ev] = await ctx.db.insert(events)
        // A new festival's permanent key is its first slug.
        .values({ ...row, hostProfileId: host.id, source: 'wedance-business', slug, ...(input.festival ? { festival: { ...input.festival, key: slug } } : {}) })
        .returning({ id: events.id })
      // Every editor event carries details (its programme), so the type decides.
      const props = { event_id: ev!.id, is_festival: row.isFestival, host_type: host.type, city: input.city || null, ...profileGroup(host.username) }
      trackServer(ctx, 'event_created', { ...props, published: !!input.published })
      if (input.published) trackServer(ctx, 'event_published', props)
      return { id: ev!.id }
    }),

  update: protectedProcedure
    .input(eventInput.extend({ id: z.string().uuid(), hostUsername: z.string().min(1).optional() }))
    .mutation(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      // An update without an end keeps the stored one for the last session's length.
      const tz = ev.timezone || 'Europe/Berlin'
      settleProgramme(input, input.endTime || input.endDate || !ev.endDate
        ? input
        : { date: input.date, endDate: eventLocalDate(ev.endDate, tz), endTime: eventLocalTime(ev.endDate, tz) })
      // Publishing, or changing an event that's already live, is public.
      if (input.published || ev.published) assertScope(ctx, 'business:publish')
      let host: { id: string; username: string; type: string; name: string } | null
      let hostProfileId: string | null
      if (input.hostUsername) {
        // Switching host: the caller must manage the target profile too.
        const newHost = await requireMember(ctx, input.hostUsername)
        host = { id: newHost.id, username: newHost.username, type: newHost.type, name: newHost.name }
        hostProfileId = newHost.id
      } else {
        host = await eventHostProfile(ctx.db, ev)
        hostProfileId = ev.hostProfileId ?? host?.id ?? null
      }
      const { id: _id, hostUsername: _hu, ...fields } = input
      await ctx.db.update(events).set({
        ...(await toRow(ctx.db, host, fields, ev)),
        editedAt: new Date(),
        editedBy: ctx.dancerId,
        hostProfileId,
      }).where(eq(events.id, ev.id))
      // Draft → live is the publish conversion (re-saving a live event is not).
      if (input.published && !ev.published) trackServer(ctx, 'event_published', { event_id: ev.id, is_festival: ['Festival', 'Weekender', 'Congress'].includes(input.type), host_type: host?.type ?? null, city: input.city || null, ...profileGroup(host?.username) })
      return { saved: true }
    }),

  // Repeat an event every week (weekly socials). Copies keep the source's
  // published state and share a seriesId with it.
  duplicate: protectedProcedure
    .input(z.object({ id: z.string().uuid(), weeks: z.number().int().min(1).max(12) }))
    .mutation(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      // Copies keep the source's published state: copying a live event publishes.
      if (ev.published) assertScope(ctx, 'business:publish')
      const seriesId = ev.seriesId ?? `host-${ev.id}`
      if (!ev.seriesId) await ctx.db.update(events).set({ seriesId }).where(eq(events.id, ev.id))
      const rows = Array.from({ length: input.weeks }, (_, i) => shiftedCopy(ev, (i + 1) * 7 * 86400_000, { seriesId }))
      try {
        const created = await ctx.db.insert(events).values(rows).returning({ id: events.id, startDate: events.startDate })
        return { created }
      } catch (err) {
        console.error('[businessEvents.duplicate] insert failed for event', input.id, err)
        throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Could not repeat the event. Please try again.' })
      }
    }),

  // "Like my last event" (RAZ-939): a DRAFT copy of one of my events on a new
  // date (same local start time), plus `repeatWeeks` weekly dates after it,
  // all drafts in one series. Unlike duplicate, the copies never go live.
  copy: protectedProcedure
    .input(z.object({ id: z.string().uuid(), date: ymd, repeatWeeks: z.number().int().min(0).max(12).default(0) }))
    .mutation(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      const host = await eventHostProfile(ctx.db, ev)
      if (!host) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only events run by one of your pages can be copied.' })
      await requireMember(ctx, host.username)
      const tz = ev.timezone || 'Europe/Berlin'
      const days = Math.round((new Date(`${input.date}T12:00:00Z`).getTime() - new Date(`${eventLocalDate(ev.startDate, tz)}T12:00:00Z`).getTime()) / 86400_000)
      const firstId = randomUUID()
      const seriesId = input.repeatWeeks ? `host-${firstId}` : null
      const rows = Array.from({ length: input.repeatWeeks + 1 }, (_, i) => shiftedCopy({ ...ev, timezone: tz }, (days + i * 7) * 86400_000, {
        ...(i === 0 ? { id: firstId } : {}),
        seriesId,
        hostProfileId: host.id,
        source: 'wedance-business',
        published: false,
        archived: false,
      }))
      const created = await ctx.db.insert(events).values(rows).returning({ id: events.id, startDate: events.startDate })
      created.sort((a: any, b: any) => +new Date(a.startDate) - +new Date(b.startDate))
      trackServer(ctx, 'event_created', { event_id: firstId, is_festival: !!ev.isFestival, host_type: host.type, city: ev.city || null, published: false, copied_from: ev.id, ...(seriesId ? { series_id: seriesId, dates: created.length } : {}), ...profileGroup(host.username) })
      return {
        id: firstId,
        seriesId,
        created: created.map((e: any) => ({ id: e.id, date: eventLocalDate(e.startDate, tz) })),
      }
    }),

  // The dates a recurring series would get, without creating anything.
  seriesPreview: protectedProcedure
    .input(seriesInput)
    .query(async ({ ctx, input }) => {
      const host = await requireMember(ctx, input.hostUsername)
      const { dates, skipped } = planSeries(input)
      const loc = await cityInfo(ctx.db, input.city || null)
      return {
        host: { username: host.username, name: host.name },
        name: input.name, type: input.type, every: input.every,
        startTime: input.startTime, endTime: input.endTime ?? null, timezone: loc.timezone,
        dates: dates.map(d => ({ date: d, weekday: weekdayOf(d) })),
        skipped, published: input.published,
      }
    }),

  // Create a whole series in one go (weekly classes, a monthly social). Every
  // date is its own event sharing a seriesId (like duplicate), so exceptions
  // are ordinary edits of one date. Published straight away only with
  // business:publish for a connected app.
  createSeries: protectedProcedure
    .input(seriesInput)
    .mutation(async ({ ctx, input }) => {
      settleProgramme(input)
      if (input.published) assertScope(ctx, 'business:publish')
      const host = await requireMember(ctx, input.hostUsername)
      const { dates, skipped } = planSeries(input)
      if (!dates.length) throw new TRPCError({ code: 'BAD_REQUEST', message: 'No dates left after the skips.' })
      const { hostUsername: _h, every: _e, until: _u, count: _c, skip: _s, monthWeek: _m, ...template } = input
      const firstId = randomUUID()
      const seriesId = `host-${firstId}`
      const rows = []
      for (const [i, date] of dates.entries()) {
        const row = await toRow(ctx.db, host, { ...template, date, festival: undefined } as EventInput)
        const slug = `${slugify(input.name)}-${randomSuffix(5)}`
        const shift = new Date(`${date}T12:00:00Z`).getTime() - new Date(`${input.date}T12:00:00Z`).getTime()
        const festival = input.festival ? { ...shiftFestivalSessions({ ...input.festival, key: slug } as FestivalDetails /* durations settled above */, shift)!, key: slug } : null
        rows.push({ ...row, ...(i === 0 ? { id: firstId } : {}), hostProfileId: host.id, source: 'wedance-business', seriesId, slug, ...(festival ? { festival } : {}) })
      }
      const created = await ctx.db.insert(events).values(rows).returning({ id: events.id, startDate: events.startDate, timezone: events.timezone })
      created.sort((a: any, b: any) => +new Date(a.startDate) - +new Date(b.startDate))
      const props = { event_id: firstId, series_id: seriesId, dates: created.length, is_festival: false, host_type: host.type, city: input.city || null, ...profileGroup(host.username) }
      trackServer(ctx, 'event_created', { ...props, published: !!input.published })
      if (input.published) trackServer(ctx, 'event_published', props)
      return {
        seriesId,
        published: input.published,
        skipped,
        created: created.map((e: any) => ({ id: e.id, date: eventLocalDate(e.startDate, e.timezone), startTime: eventLocalTime(e.startDate, e.timezone) })),
      }
    }),

  // The dates still to come of a series (for publish_series and exceptions).
  series: protectedProcedure
    .input(z.object({ seriesId: z.string().min(1).max(80) }))
    .query(async ({ ctx, input }) => {
      const rows = await seriesRows(ctx.db, input.seriesId)
      if (!rows.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'No upcoming dates in that series.' })
      await requireEventManager(ctx, rows[0].id)
      return {
        seriesId: input.seriesId, name: rows[0].name,
        dates: rows.map((e: any) => ({ id: e.id, date: eventLocalDate(e.startDate, e.timezone), weekday: eventLocalWeekday(e.startDate, e.timezone), startTime: eventLocalTime(e.startDate, e.timezone), published: e.published })),
      }
    }),

  // Publish (or take back to draft) every date still to come of a series.
  publishSeries: protectedProcedure
    .input(z.object({ seriesId: z.string().min(1).max(80), published: z.boolean().default(true) }))
    .mutation(async ({ ctx, input }) => {
      assertScope(ctx, 'business:publish')
      const rows = await seriesRows(ctx.db, input.seriesId)
      if (!rows.length) throw new TRPCError({ code: 'NOT_FOUND', message: 'No upcoming dates in that series.' })
      // One host for the whole series; check every distinct one anyway.
      for (const hostId of new Set(rows.map((r: any) => r.hostProfileId))) await requireEventManager(ctx, rows.find((r: any) => r.hostProfileId === hostId)!.id)
      const ids = rows.filter((r: any) => r.published !== input.published).map((r: any) => r.id)
      if (ids.length) await ctx.db.update(events).set({ published: input.published, updatedAt: new Date(), editedAt: new Date(), editedBy: ctx.dancerId }).where(inArray(events.id, ids))
      if (input.published && ids.length) trackServer(ctx, 'event_published', { event_id: ids[0], series_id: input.seriesId, dates: ids.length, is_festival: false })
      return { changed: ids.length, published: input.published, dates: rows.length }
    }),

  // Who's coming (plan adds, sign-ups, tickets): counts always, names only
  // where the dancer made their going public. Optional CSV of the named list.
  attendees: protectedProcedure
    .input(z.object({ id: z.string().uuid(), csv: z.boolean().default(false) }))
    .query(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      const r = await eventAttendees(ctx.db, ev)
      return {
        event: { id: ev.id, name: ev.name, date: ev.startDate ? eventLocalDate(ev.startDate, ev.timezone || 'Europe/Berlin') : null },
        ...r,
        summary: r.counts.hidden ? `${r.counts.hidden} of ${r.counts.total} aren’t named: they keep their plans private (or haven’t claimed their ticket yet).` : null,
        csv: input.csv ? attendeesCsv(r.attendees) : null,
      }
    }),

  // Back from the archive, as a draft: publish it again when it's ready.
  restore: protectedProcedure
    .input(z.object({ id: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      if (!ev.hostProfileId) throw new TRPCError({ code: 'BAD_REQUEST', message: 'Only events run on WeDance can be restored here.' })
      if (ev.sourceRef?.removed) throw new TRPCError({ code: 'BAD_REQUEST', message: 'This event was deleted.' })
      await ctx.db.update(events).set({ archived: false, published: false, updatedAt: new Date() }).where(eq(events.id, ev.id))
      return { restored: true }
    }),

  // A person's decision: editedAt marks it, so the v3 sync never brings it back.
  // `series` (synced recurring events) also archives the dates still to come and
  // keeps new ones out (sourceRef.dismissed = 'series', read by selectRows).
  archive: protectedProcedure
    .input(z.object({ id: z.string().uuid(), series: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      const now = new Date()
      const stamp = { archived: true, published: false, updatedAt: now, editedAt: now, editedBy: ctx.dancerId }
      const key = !ev.hostProfileId && ev.source ? seriesKey(ev.sourceId, ev.seriesId) : null
      if (!input.series || !key) {
        await ctx.db.update(events).set(stamp).where(eq(events.id, ev.id))
        return { archived: 1 }
      }
      const siblings = await ctx.db.select({ id: events.id, sourceId: events.sourceId, seriesId: events.seriesId, sourceRef: events.sourceRef }).from(events)
        .where(and(eq(events.source, ev.source), isNull(events.hostProfileId), or(eq(events.id, ev.id), gte(events.startDate, now))))
      const dates = siblings.filter((s: any) => s.id === ev.id || seriesKey(s.sourceId, s.seriesId) === key)
      for (const s of dates) {
        await ctx.db.update(events).set({ ...stamp, sourceRef: { ...(s.sourceRef ?? {}), dismissed: 'series' } }).where(eq(events.id, s.id))
      }
      return { archived: dates.length }
    }),

  // Delete: gone from Upcoming, Drafts, Past and Archived. Nobody is emailed —
  // that's Cancel. An event created here is removed. One mirrored from
  // wedance.vip stays as a tombstone (archived, edited, sourceRef.removed) so
  // the daily sync does not publish it again. Web only (not in PROCEDURE_SCOPES).
  deletePreview: protectedProcedure
    .input(z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_CANCEL) }))
    .query(async ({ ctx, input }) => {
      let signedUp = 0
      for (const id of [...new Set(input.ids)]) {
        const ev = await requireEventManager(ctx, id)
        signedUp += (await signupsOf(ctx.db, ev, ctx.dancerId)).length
      }
      return { count: new Set(input.ids).size, signedUp }
    }),

  delete: protectedProcedure
    .input(z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_CANCEL) }))
    .mutation(async ({ ctx, input }) => {
      const evs = []
      for (const id of [...new Set(input.ids)]) {
        const ev = await requireEventManager(ctx, id)
        // Taking a live event off the public pages is a publish-level change.
        if (ev.published && !ev.archived) assertScope(ctx, 'business:publish')
        evs.push(ev)
      }
      await dropPlansAndReviews(ctx.db, evs)
      const now = new Date()
      const hard = evs.filter(e => !e.sourceId)
      const soft = evs.filter(e => e.sourceId)
      if (hard.length) await ctx.db.delete(events).where(inArray(events.id, hard.map(e => e.id)))
      for (const ev of soft) {
        await ctx.db.update(events).set({
          archived: true,
          published: false,
          updatedAt: now,
          editedAt: now,
          editedBy: ctx.dancerId,
          sourceRef: { ...(ev.sourceRef ?? {}), removed: true },
        }).where(eq(events.id, ev.id))
      }
      for (const ev of evs) {
        const host = await eventHostProfile(ctx.db, ev)
        trackServer(ctx, 'event_deleted', {
          event_id: ev.id, bulk: evs.length > 1, synced: !!ev.sourceId,
          is_festival: !!ev.isFestival, host_type: host?.type ?? null, ...profileGroup(host?.username),
        })
      }
      return { deleted: evs.length }
    }),

  // Cancel (RAZ-948): the event stays published and listed, marked "Cancelled"
  // with the reason, and everyone who signed up (plan, poll "yes", tickets) is
  // emailed once. Several at once for a host page (the Tanzverbot case).
  // cancelPreview counts who would be told, without changing anything.
  cancelPreview: protectedProcedure
    .input(z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_CANCEL) }))
    .query(async ({ ctx, input }) => {
      const out = []
      for (const id of input.ids) {
        const ev = await cancellable(ctx, id)
        const people = await signupsOf(ctx.db, ev, ctx.dancerId)
        const tz = ev.timezone || 'Europe/Berlin'
        out.push({
          id: ev.id, name: ev.name ?? '', date: eventLocalDate(ev.startDate, tz), startTime: eventLocalTime(ev.startDate, tz),
          alreadyCancelled: !!ev.cancelledAt, toNotify: ev.cancelledAt ? 0 : people.length, ticketHolders: ev.cancelledAt ? 0 : people.filter(p => p.ticket).length,
        })
      }
      return { events: out, toNotify: out.reduce((n, e) => n + e.toNotify, 0) }
    }),

  cancel: protectedProcedure
    .input(z.object({
      ids: z.array(z.string().uuid()).min(1).max(MAX_CANCEL),
      reason: z.string().trim().max(CANCEL_REASON_MAX).nullable().optional(),
      surface: z.enum(['web', 'mcp']).default('web'),
    }))
    .mutation(async ({ ctx, input }) => {
      const results = []
      for (const id of input.ids) {
        const ev = await cancellable(ctx, id)
        const host = await eventHostProfile(ctx.db, ev)
        const r = await cancelEvent(ctx, ev, input.reason ?? null, { siteUrl: siteUrl(), organizer: host?.name || ev.organizerName || null })
        if (!r.alreadyCancelled) {
          trackServer(ctx, 'event_cancelled', {
            event_id: ev.id, notified: r.notified, has_reason: !!input.reason?.trim(), bulk: input.ids.length > 1,
            is_festival: !!ev.isFestival, host_type: host?.type ?? null, ...profileGroup(host?.username),
          })
        }
        results.push(r)
      }
      return { events: results, notified: results.reduce((n, r) => n + r.notified, 0) }
    }),

  // Back on (RAZ-969): the "Cancelled" mark goes. uncancelPreview counts who
  // got the cancellation email and would hear "Good news, it's on again";
  // uncancel emails them only with notify (the organiser's choice).
  uncancelPreview: protectedProcedure
    .input(z.object({ ids: z.array(z.string().uuid()).min(1).max(MAX_CANCEL) }))
    .query(async ({ ctx, input }) => {
      const out = []
      for (const id of input.ids) {
        const ev = await requireEventManager(ctx, id)
        const people = await backOnRecipients(ctx.db, ev, ctx.dancerId)
        const tz = ev.timezone || 'Europe/Berlin'
        out.push({
          id: ev.id, name: ev.name ?? '', date: ev.startDate ? eventLocalDate(ev.startDate, tz) : null, startTime: ev.startDate ? eventLocalTime(ev.startDate, tz) : null,
          cancelled: !!ev.cancelledAt, toNotify: people.length, ticketHolders: people.filter(p => p.ticket).length,
        })
      }
      return { events: out, toNotify: out.reduce((n, e) => n + e.toNotify, 0) }
    }),

  uncancel: protectedProcedure
    .input(z.object({ id: z.string().uuid(), notify: z.boolean().default(false) }))
    .mutation(async ({ ctx, input }) => {
      const ev = await requireEventManager(ctx, input.id)
      if (!ev.cancelledAt) return { uncancelled: false, notified: 0 }
      const host = await eventHostProfile(ctx.db, ev)
      const r = await uncancelEvent(ctx, ev, { siteUrl: siteUrl(), organizer: host?.name || ev.organizerName || null, notify: input.notify })
      trackServer(ctx, 'event_uncancelled', {
        event_id: ev.id, notified: r.notified, notify: input.notify,
        hours_cancelled: Math.round((Date.now() - new Date(ev.cancelledAt).getTime()) / 3600_000),
        is_festival: !!ev.isFestival, host_type: host?.type ?? null, ...profileGroup(host?.username),
      })
      return r
    }),

  // The line-up's names and photos, for picking each artist's flyer photo.
  lineupPhotos: protectedProcedure
    .input(z.object({ handles: z.array(z.string().min(1).max(200)).max(EVENT_ARTISTS_MAX) }))
    .query(async ({ ctx, input }) => {
      if (!input.handles.length) return []
      const rows = await ctx.db.select({ username: profiles.username, name: profiles.name, photo: profiles.photo, photos: profiles.photos, styles: profiles.styles })
        .from(profiles).where(inArray(profiles.username, input.handles))
      return rows.map((r: any) => ({
        username: r.username,
        name: r.name,
        styles: (r.styles ?? []) as string[],
        // Main photo first, then the gallery, no duplicates.
        photos: [...new Set([r.photo, ...((r.photos ?? []) as { url: string }[]).map(p => p.url)].filter(Boolean))] as string[],
      }))
    }),

  // Profile picker for venue and line-up fields.
  // Venues to consider for a date, from what WeDance knows: who hosts nights
  // (and which music) in the city over the past year, whether they're free those
  // days, if they host on that weekday, if someone runs their page here, and
  // their bookable spaces. Busy venues stay listed, marked, after the free ones.
  venueIdeas: protectedProcedure
    .input(z.object({
      city: text(120).min(1),
      from: ymdStr,
      to: ymdStr.optional(),
      styles: z.array(text(60)).max(20).default([]),
      exceptId: z.string().uuid().optional(),
      limit: z.number().int().min(1).max(40).default(8),
    }))
    .query(async ({ ctx, input }) => {
      const loc = await cityInfo(ctx.db, input.city)
      const last = input.to && input.to >= input.from ? input.to : input.from
      const tz = loc.timezone
      // Local days → weekday names (Thursday…), for "hosts on Thursdays".
      const weekdays: string[] = []
      for (let d = new Date(`${input.from}T12:00:00Z`); d <= new Date(`${last}T12:00:00Z`) && weekdays.length < 7; d = new Date(d.getTime() + 86400_000))
        weekdays.push(d.toLocaleDateString('en-GB', { weekday: 'long', timeZone: 'UTC' }))
      const styles = JSON.stringify(input.styles)
      const res: any = await ctx.db.execute(sql`
        with ev as (
          select e.id, e.name, e.type, e.styles, e.start_date, coalesce(e.end_date, e.start_date) as end_date, e.venue_username,
                 -- Stored as UTC without a zone: read it as UTC, then the city's wall clock.
                 trim(to_char(e.start_date at time zone 'UTC' at time zone ${tz}, 'Day')) as weekday,
                 (e.start_date at time zone 'UTC' at time zone ${tz})::date as day,
                 e.type in ('Course', 'Workshop') as is_class
          from events e
          where e.city_slug = ${loc.citySlug} and e.venue_username is not null and e.published and not e.archived
            and e.start_date > now() - interval '12 months' and e.start_date < now() + interval '9 months'
            ${input.exceptId ? sql`and e.id <> ${input.exceptId}` : sql``}
        ),
        stats as (
          select venue_username,
            count(*) filter (where type not in ('Course', 'Workshop')) as nights,
            count(*) filter (where type in ('Course', 'Workshop')) as classes,
            count(*) filter (where type not in ('Course', 'Workshop') and styles::jsonb ?| array(select jsonb_array_elements_text(${styles}::jsonb))) as style_nights,
            count(*) filter (where type not in ('Course', 'Workshop') and weekday in (select jsonb_array_elements_text(${JSON.stringify(weekdays)}::jsonb))) as weekday_nights,
            (select jsonb_agg(x) from (select distinct jsonb_array_elements_text(s2.styles::jsonb) x from ev s2 where s2.venue_username = ev.venue_username and s2.type not in ('Course', 'Workshop')) t) as night_styles,
            -- Taken: a night there on those days. Classes don't take the evening, they're counted.
            jsonb_agg(jsonb_build_object('name', name, 'type', type, 'start', to_char(start_date, 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) order by start_date)
              filter (where not is_class and day between ${input.from}::date and ${last}::date) as busy,
            count(*) filter (where is_class and day between ${input.from}::date and ${last}::date) as classes_then
          from ev group by venue_username
        )
        select p.username, p.name, p.photo, p.address, p.floor_type as "floorType", p.claimed, p.booking_model as "bookingModel",
          p.capacity, p.venue_type as "venueType", p.amenities,
          coalesce(st.nights, 0)::int as nights, coalesce(st.classes, 0)::int as classes,
          coalesce(st.style_nights, 0)::int as "styleNights", coalesce(st.weekday_nights, 0)::int as "weekdayNights",
          coalesce(st.night_styles, '[]'::jsonb) as "nightStyles", coalesce(st.busy, '[]'::jsonb) as busy,
          coalesce(st.classes_then, 0)::int as "classesThen",
          exists (select 1 from profile_members m where m.profile_id = p.id) as managed,
          (select jsonb_agg(jsonb_build_object('name', b.name, 'capacity', b.capacity, 'priceInfo', b.price_info) order by b.sort_order) from bookable_spaces b where b.profile_id = p.id) as spaces
        from profiles p
        left join stats st on st.venue_username = p.username
        -- In the city by its page or by its events (many synced pages have no city).
        where p.type = 'venue' and p.status = 'visible' and p.venue_type is distinct from 'Closed'
          and (st.venue_username is not null or (p.city_slug = ${loc.citySlug} and ( exists (select 1 from profile_members m where m.profile_id = p.id) or exists (select 1 from bookable_spaces b where b.profile_id = p.id))))
      `)
      const rows: any[] = res.rows ?? res
      const score = (v: any) => (v.busy.length ? -1000 : 0) + v.styleNights * 3 + v.weekdayNights * 2 + v.nights + (v.managed ? 8 : 0) + (v.spaces?.length ? 8 : 0) + Math.min(v.classes, 10) * 0.2
      rows.sort((a, b) => score(b) - score(a) || a.name.localeCompare(b.name))
      return {
        city: loc.city,
        weekdays: [...new Set(weekdays)],
        total: rows.length,
        venues: rows.slice(0, input.limit).map(v => ({
          ...v,
          busy: (v.busy as any[]).map(b => ({ name: b.name, type: b.type, time: eventLocalTime(new Date(b.start), tz), day: eventLocalDate(new Date(b.start), tz) })),
          nightStyles: (v.nightStyles as string[]).slice(0, 6),
          spaces: v.spaces ?? [],
        })),
      }
    }),

  searchProfiles: protectedProcedure
    .input(z.object({ q: z.string().trim().min(2).max(80), type: z.enum(['artist', 'venue', 'organizer']).optional() }))
    .query(async ({ ctx, input }) => {
      const like = `%${input.q.replace(/^@/, '')}%`
      return ctx.db
        .select({ username: profiles.username, name: profiles.name, type: profiles.type, city: profiles.city, photo: profiles.photo })
        .from(profiles)
        .where(and(
          eq(profiles.status, 'visible'),
          input.type ? eq(profiles.type, input.type) : undefined,
          or(sql`${profiles.name} ILIKE ${like}`, sql`${profiles.username} ILIKE ${like}`),
        ))
        .orderBy(asc(profiles.name))
        .limit(10)
    }),

  // "Paste their Instagram" — add an artist or venue who isn't on WeDance yet.
  // Creates an unclaimed profile they can claim later; reuses one that already
  // links the same Instagram account.
  addFromInstagram: protectedProcedure
    .input(z.object({
      instagram: z.string().trim().min(2).max(300),
      type: z.enum(['artist', 'venue', 'organizer']),
      name: z.string().trim().max(120).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const handle = parseInstagramHandle(input.instagram)
      if (!handle) throw new TRPCError({ code: 'BAD_REQUEST', message: 'That doesn’t look like an Instagram handle.' })
      const url = instagramUrl(handle)
      // Same Instagram account only — a matching WeDance handle is not proof it's the same person.
      const [existing] = await ctx.db.select({ id: profiles.id, username: profiles.username, name: profiles.name, type: profiles.type, city: profiles.city, photo: profiles.photo })
        .from(profiles)
        .where(linksInstagram(handle))
        .limit(1)
      if (existing) {
        const { id, ...page } = existing
        // Still a bare handle (added before #452, or the import failed): try again.
        if (!page.photo) scheduleInstagramImport(ctx, [{ profileId: id, handle }])
        return page
      }
      let username = handleFromInstagram(handle)
      const [taken] = await ctx.db.select({ id: profiles.id }).from(profiles).where(eq(profiles.username, username))
      if (taken || !isValidHandle(username)) username = `${username}-${randomSuffix(4)}`
      const [p] = await ctx.db.insert(profiles)
        .values({ username, type: input.type, name: input.name || handle, socials: [{ platform: 'instagram', url }], sourceRef: { source: 'wedance-business', addedBy: ctx.dancerId } })
        .returning({ id: profiles.id, username: profiles.username, name: profiles.name, type: profiles.type, city: profiles.city, photo: profiles.photo })
      const { id, ...page } = p!
      // Name, photo, bio, website and city from Instagram, after the response (#452).
      scheduleInstagramImport(ctx, [{ profileId: id, handle }])
      return page
    }),

  // A venue that isn't on WeDance yet, from its name and address (and Instagram
  // when known): an unclaimed venue page, like addFromInstagram. Returns the page
  // that already links that Instagram, or a venue of the same name in that city.
  addVenue: protectedProcedure
    .input(z.object({
      name: z.string().trim().min(2).max(120),
      address: z.string().trim().min(3).max(300),
      city: z.string().trim().min(1).max(120),
      instagram: z.string().trim().min(2).max(300).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const ig = input.instagram ? parseInstagramHandle(input.instagram) : null
      if (input.instagram && !ig) throw new TRPCError({ code: 'BAD_REQUEST', message: 'That doesn’t look like an Instagram handle.' })
      const cols = { username: profiles.username, name: profiles.name, type: profiles.type, city: profiles.city, address: profiles.address }
      if (ig) {
        const [byIg] = await ctx.db.select({ ...cols, id: profiles.id, photo: profiles.photo }).from(profiles).where(linksInstagram(ig)).limit(1)
        if (byIg) {
          const { id, photo, ...page } = byIg
          if (!photo) scheduleInstagramImport(ctx, [{ profileId: id, handle: ig }])
          return { ...page, created: false }
        }
      }
      const loc = await cityInfo(ctx.db, input.city)
      // A venue in that city with a similar name or the same address (#458).
      const same = loc.citySlug
        ? (await findLikelyDuplicates(ctx.db, { name: input.name, address: input.address, citySlug: loc.citySlug, type: 'venue' })).find(d => d.type === 'venue')
        : (await ctx.db.select(cols).from(profiles)
            .where(and(eq(profiles.type, 'venue'), sql`lower(${profiles.name}) = ${input.name.toLowerCase()}`, notMerged)).limit(1))[0]
      if (same) return { username: same.username, name: same.name, type: same.type, city: same.city, address: same.address, created: false }
      let username = ig ? handleFromInstagram(ig) : (slugify(input.name) || `venue-${randomSuffix(6)}`)
      const [taken] = await ctx.db.select({ id: profiles.id }).from(profiles).where(eq(profiles.username, username))
      if (taken || !isValidHandle(username)) username = `${username}-${randomSuffix(4)}`
      const [p] = await ctx.db.insert(profiles)
        .values({
          username, type: 'venue', name: input.name, address: input.address, city: loc.city, citySlug: loc.citySlug,
          socials: ig ? [{ platform: 'instagram', url: instagramUrl(ig) }] : [],
          sourceRef: { source: 'wedance-business', addedBy: ctx.dancerId },
        })
        .returning({ ...cols, id: profiles.id })
      const { id, ...page } = p!
      // Photo, bio, website (and the name/city when missing) from its Instagram (#452).
      if (ig) scheduleInstagramImport(ctx, [{ profileId: id, handle: ig }])
      return { ...page, created: true }
    }),

  // /business home: what needs me + the next 14 days, across every profile I manage.
  // `profile`: the sidebar switcher's page (same as list); every page I manage when absent.
  inbox: protectedProcedure
    .input(z.object({ profile: z.string().optional() }).optional())
    .query(async ({ ctx, input }) => {
      const all = await profilesIManage(ctx)
      const mine = input?.profile ? all.filter((p: any) => p.username === input.profile) : all
      const now = new Date()
      const in14 = new Date(now.getTime() + 14 * 86400_000)
      const in60 = new Date(now.getTime() + 60 * 86400_000)
      type Item = { kind: string; tone: 'warning' | 'info' | 'danger' | 'neutral'; title: string; detail?: string; to: string }
      const needs: Item[] = []

      const claims = ctx.grantedProfileIds && !ctx.isAdmin ? [] : await ctx.db
        .select({ status: profileClaims.status, name: profiles.name, username: profiles.username })
        .from(profileClaims).innerJoin(profiles, eq(profiles.id, profileClaims.profileId))
        .where(and(eq(profileClaims.dancerId, ctx.dancerId), inArray(profileClaims.status, ['pending', 'rejected'])))
      for (const c of claims.filter((c: any) => !input?.profile || c.username === input.profile)) {
        needs.push(c.status === 'pending'
          ? { kind: 'claim', tone: 'neutral', title: `Claim for ${c.name} is waiting for review`, detail: 'We check every claim by hand.', to: '/business/network' }
          : { kind: 'claim', tone: 'danger', title: `Claim for ${c.name} wasn’t approved`, detail: 'Send a new request with proof we can check.', to: `/business/claim?profile=${c.username}` })
      }

      // Organizers' suggestions waiting on an artist page I manage.
      if (mine.length) {
        const sugg = await ctx.db.select({ username: profiles.username, name: profiles.name, n: sql<number>`count(*)::int` })
          .from(profileSuggestions).innerJoin(profiles, eq(profiles.id, profileSuggestions.profileId))
          .leftJoin(events, eq(events.id, profileSuggestions.eventId))
          .where(and(inArray(profileSuggestions.profileId, mine.map((p: any) => p.id)), eq(profileSuggestions.status, 'pending'), sql`${events.archived} is not true`))
          .groupBy(profiles.username, profiles.name)
        for (const g of sugg) {
          needs.push({ kind: 'suggestions', tone: 'info', title: `${g.n} ${g.n === 1 ? 'change' : 'changes'} suggested for ${g.name}`, detail: 'An organizer added photos, a video or your name for their event. Approve or turn them down.', to: `/confirm/@${g.username}` })
        }
      }

      // People asking to book a page I manage (from its page or its /book link).
      if (mine.length) {
        const asks = await ctx.db.select({ username: profiles.username, name: profiles.name, n: sql<number>`count(*)::int`, first: sql<string>`min(${bookingInquiries.name})` })
          .from(bookingInquiries).innerJoin(profiles, eq(profiles.id, bookingInquiries.profileId))
          .where(and(inArray(bookingInquiries.profileId, mine.map((p: any) => p.id)), eq(bookingInquiries.status, 'new')))
          .groupBy(profiles.username, profiles.name)
        for (const g of asks) {
          needs.push({ kind: 'booking', tone: 'info', title: g.n === 1 ? `${g.first} wants to book ${g.name}` : `${g.n} people want to book ${g.name}`, detail: 'Say yes to book them, or decline.', to: `/business/network/${g.username}/bookings` })
        }
      }

      // Requests this person sent that are still unanswered (RAZ-1089).
      {
        const pageIds = mine.map((p: any) => p.id)
        const asPage = pageIds.length ? inArray(bookingInquiries.askerProfileId, pageIds) : sql`false`
        const asDancer = !input?.profile
          ? and(eq(bookingInquiries.requesterId, ctx.dancerId), isNull(bookingInquiries.askerProfileId))
          : sql`false`
        const waits = await ctx.db.select({
          artist: profiles.username, artistName: profiles.name, what: bookingInquiries.what, createdAt: bookingInquiries.createdAt,
        }).from(bookingInquiries).innerJoin(profiles, eq(profiles.id, bookingInquiries.profileId))
          .where(and(eq(bookingInquiries.status, 'new'), or(asPage, asDancer)))
          .orderBy(asc(bookingInquiries.createdAt)).limit(20)
        for (const w of waits) {
          const sent = new Date(w.createdAt).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })
          needs.push({
            kind: 'booking-wait', tone: waitingLong(w.createdAt) ? 'warning' : 'info',
            title: `Waiting on ${w.artistName}`, detail: `Sent ${sent} · ${w.what}`, to: `/@${w.artist}`,
          })
        }
      }

      // Organizers waiting on a page I manage: a venue asked to host their event,
      // an artist asked to confirm they're in the line-up.
      for (const a of await asksWaitingFor(ctx.db, mine.map((p: any) => p.id))) {
        const tz = a.timezone || 'Europe/Berlin'
        const when = a.startDate ? `${eventLocalWeekday(a.startDate, tz).slice(0, 3)} ${eventLocalDate(a.startDate, tz)} · ` : ''
        needs.push(a.kind === 'venue'
          ? { kind: 'venue-ask', tone: 'info', title: `${a.eventName}: can ${a.profileName} host it?`, detail: `${when}say yes, suggest another date, or no, with your terms.`, to: `/confirm/${a.token}` }
          : { kind: 'lineup-ask', tone: 'info', title: `${a.eventName}: is ${a.profileName} in?`, detail: `${when}you’re in their line-up. Confirm, check your programme and the posts about you.`, to: `/confirm/${a.token}` })
      }

      const mineIds = new Set(mine.map((p: any) => p.id))
      for (const j of (await joinRequestsForOwner(ctx.db, ctx.dancerId)).filter((j: any) => mineIds.has(j.profileId))) {
        needs.push({ kind: 'join', tone: 'info', title: `${j.dancerName} wants to join ${j.profileName}`, detail: `As ${j.requestedRole}${j.title ? ` · ${j.title}` : ''}. Approve or decline.`, to: `/business/network/${j.profileUsername}/team` })
      }

      const hosted = mine.length
        ? await ctx.db.select(listColumns).from(events)
          .where(and(inArray(events.hostProfileId, mine.map((p: any) => p.id)), eq(events.archived, false), gte(events.endDate, now), lt(events.startDate, in60)))
          .orderBy(asc(events.startDate))
        : []
      const checks = await checklistFor(ctx.db, hosted)
      const fmtDay = (e: any) => {
        const tz = e.timezone || 'Europe/Berlin'
        const d = eventLocalDate(e.startDate, tz)
        return `${eventLocalWeekday(e.startDate, tz).slice(0, 3)} ${Number(d.slice(8))}.${Number(d.slice(5, 7))}.`
      }
      // One item per weekly series (not one per date), pointing at the next date.
      const groups = new Map<string, { kind: 'draft' | 'missing'; first: any; count: number; missing: Set<string> }>()
      for (const e of hosted) {
        const gaps = checks.get(e.id) ?? []
        const kind = !e.published ? 'draft' : (gaps.length && new Date(e.startDate) < new Date(now.getTime() + 30 * 86400_000) ? 'missing' : null)
        if (!kind) continue
        const key = `${kind}:${e.seriesId ?? e.id}`
        const g = groups.get(key) ?? { kind, first: e, count: 0, missing: new Set<string>() }
        g.count++
        gaps.forEach(m => g.missing.add(m))
        groups.set(key, g)
      }
      for (const g of groups.values()) {
        const more = g.count > 1 ? ` (and ${g.count - 1} more ${g.count === 2 ? 'date' : 'dates'})` : ''
        needs.push(g.kind === 'draft'
          ? { kind: 'draft', tone: 'warning', title: `${g.first.name} is a draft`, detail: `${fmtDay(g.first)}${more} · dancers can’t see it until you publish it.`, to: `/business/events/${g.first.id}` }
          : { kind: 'missing', tone: 'warning', title: `${g.first.name} is missing details`, detail: `${fmtDay(g.first)}${more} · add ${[...g.missing].join(', ')}.`, to: `/business/events/${g.first.id}` })
      }

      // Flyers: published events in the next 14 days without one, or whose flyer
      // no longer matches the details. One per series, like the items above.
      const soon = hosted.filter((e: any) => e.published && new Date(e.startDate) < in14)
      const flyers = await flyerStatusFor(ctx.db, soon)
      const seenSeries = new Set<string>()
      for (const e of soon) {
        const st = flyers.get(e.id)!
        const key = e.seriesId ?? e.id
        if (seenSeries.has(key)) continue
        // No reminder for an event within 24 h or a weekly class (RAZ-973).
        if (!wantsFlyerReminder(e, now)) continue
        if (!st.kept) { seenSeries.add(key); needs.push({ kind: 'flyer', tone: 'info', title: `${e.name} has no flyer yet`, detail: `${fmtDay(e)} · check the details, then make it in about a minute.`, to: `/business/events/${e.id}?flyer=1` }) }
        else if (st.changes.length) { seenSeries.add(key); needs.push({ kind: 'flyer', tone: 'warning', title: `${e.name}: the flyer is out of date`, detail: `${fmtDay(e)} · you changed the details after it was made.`, to: `/business/events/${e.id}` }) }
      }

      // Events run by someone else that my pages take part in (venue, organizer, line-up).
      const othersGigs = await eventsImIn(ctx.db, mine, and(gte(events.endDate, now), lt(events.startDate, in60)))

      const comingUp = [
        ...hosted.map((e: any) => ({ id: e.id, name: e.name, startDate: e.startDate, timezone: e.timezone, published: e.published, role: 'host' as const, to: `/business/events/${e.id}`, publicPath: e.published ? eventPath(e) : null, missing: checks.get(e.id) ?? [] })),
        ...othersGigs.map((g: any) => ({ id: g.id, name: g.name, startDate: g.startDate, timezone: g.timezone, published: true, role: g.role, to: g.to, publicPath: eventPath(g) as string | null, missing: [] as string[] })),
      ]
        .filter(e => new Date(e.startDate) < in14)
        .sort((a, b) => +new Date(a.startDate) - +new Date(b.startDate))

      // ── Home (RAZ-973): tonight with faces, the last 7 days, new followers, an idea ──
      const signups = await signupFaces(ctx.db, comingUp.filter(e => e.published).map(e => e.id))
      const isToday = (e: { startDate: any; timezone: string | null }) => {
        const tz = e.timezone || 'Europe/Berlin'
        return eventLocalDate(e.startDate, tz) === eventLocalDate(now, tz)
      }
      const cancelled = new Set([...hosted, ...othersGigs].filter((e: any) => e.cancelledAt).map((e: any) => e.id))
      const today = comingUp
        .filter(e => e.published && !cancelled.has(e.id) && isToday(e))
        .map(e => ({ ...e, going: signups.get(e.id)?.count ?? 0, faces: signups.get(e.id)?.faces ?? [] }))
      const best = comingUp
        .filter(e => e.published && !cancelled.has(e.id))
        .map(e => ({ e, n: signups.get(e.id)?.count ?? 0 }))
        .sort((a, b) => b.n - a.n)[0]
      const highlight = best && best.n >= PULSE_MIN
        ? { eventId: best.e.id, name: best.e.name, going: best.n, today: isToday(best.e), to: best.e.to }
        : null

      const pulse = await pulseFor(ctx.db, mine.map((p: any) => p.id), now)
      const followers = mine.length
        ? await ctx.db.select({ name: dancers.name, photo: dancers.photo, at: follows.createdAt })
          .from(follows).innerJoin(dancers, eq(dancers.id, follows.dancerId))
          .where(and(inArray(follows.profileId, mine.map((p: any) => p.id)), gte(follows.createdAt, new Date(now.getTime() - 7 * 86400_000))))
          .orderBy(desc(follows.createdAt)).limit(50)
        : []
      const newFollowers = followers.length
        ? { count: followers.length, names: followers.slice(0, 2).map((f: any) => f.name), faces: followers.slice(0, 3).map((f: any) => ({ name: f.name, photo: f.photo })), profile: mine.length === 1 ? mine[0].name : null }
        : null

      // An empty week: nothing of mine published in the next 7 days, but I've run events before.
      const in7 = new Date(now.getTime() + 7 * 86400_000)
      let idea: { lastName: string; to: string } | null = null
      if (mine.length && !hosted.some((e: any) => e.published && new Date(e.startDate) < in7)) {
        const [last] = await ctx.db.select({ id: events.id, name: events.name }).from(events)
          .where(and(inArray(events.hostProfileId, mine.map((p: any) => p.id)), lt(events.startDate, now)))
          .orderBy(desc(events.startDate)).limit(1)
        if (last?.name) idea = { lastName: last.name, to: '/business/events/new' }
      }

      return { profiles: all, needs, comingUp, lineupCount: othersGigs.length, today, highlight, pulse, newFollowers, idea }
    }),
})

// Who signed up for each event (Going!, a "coming" poll answer, a ticket), with up to five faces —
// the organiser's view, like rsvp.people (names only, no contact details).
async function signupFaces(db: any, ids: string[]) {
  const out = new Map<string, { count: number; faces: { name: string | null; photo: string | null }[] }>()
  if (!ids.length) return out
  const [plans, polls, att] = await Promise.all([
    db.select({ eventId: planItems.itemId, dancerId: planItems.dancerId }).from(planItems)
      .where(and(eq(planItems.itemType, 'event'), inArray(planItems.itemId, ids))),
    db.select({ eventId: eventRsvps.eventId, dancerId: eventRsvps.dancerId }).from(eventRsvps)
      .where(and(inArray(eventRsvps.eventId, ids), isNotNull(eventRsvps.dancerId), ne(eventRsvps.answer, 'next'))),
    db.select({ eventId: attendances.eventId, dancerId: attendances.dancerId }).from(attendances)
      .where(and(inArray(attendances.eventId, ids), isNotNull(attendances.dancerId), inArray(attendances.status, ['going', 'ticket_holder']))),
  ])
  const byEvent = new Map<string, string[]>()
  for (const r of [...plans, ...polls, ...att]) {
    const list = byEvent.get(r.eventId) ?? []
    if (!list.includes(r.dancerId)) list.push(r.dancerId)
    byEvent.set(r.eventId, list)
  }
  const faceIds = [...new Set([...byEvent.values()].flatMap(l => l.slice(0, 5)))]
  const people = faceIds.length
    ? new Map<string, any>((await db.select({ id: dancers.id, name: dancers.name, photo: dancers.photo }).from(dancers).where(inArray(dancers.id, faceIds))).map((d: any) => [d.id, d]))
    : new Map<string, any>()
  for (const [id, list] of byEvent) {
    out.set(id, { count: list.length, faces: list.slice(0, 5).map(d => people.get(d)).filter(Boolean).map((d: any) => ({ name: d.name, photo: d.photo })) })
  }
  return out
}

// The last 7 days vs. the 7 before, for the pages I manage: Going! on their events, new
// followers, poll answers ("coming" ones). Database only; clicks live in PostHog.
async function pulseFor(db: any, profileIds: string[], now: Date): Promise<PulseNumber[]> {
  if (!profileIds.length) return []
  const d7 = new Date(now.getTime() - 7 * 86400_000)
  const d14 = new Date(now.getTime() - 14 * 86400_000)
  const ids = sql.join(profileIds.map(id => sql`${id}::uuid`), sql`, `)
  const hostedIds = sql`(select id from events where host_profile_id in (${ids}))`
  const split = (col: any) => ({
    cur: sql<number>`count(*) filter (where ${col} >= ${d7})::int`,
    prev: sql<number>`count(*) filter (where ${col} < ${d7})::int`,
  })
  const [[plans], [fol], [ans]] = await Promise.all([
    db.select(split(planItems.createdAt)).from(planItems)
      .where(and(eq(planItems.itemType, 'event'), sql`${planItems.itemId} in (select id::text from events where host_profile_id in (${ids}))`, gte(planItems.createdAt, d14))),
    db.select(split(follows.createdAt)).from(follows)
      .where(and(inArray(follows.profileId, profileIds), gte(follows.createdAt, d14))),
    db.select(split(eventRsvps.createdAt)).from(eventRsvps)
      .where(and(sql`${eventRsvps.eventId} in ${hostedIds}`, ne(eventRsvps.answer, 'next'), gte(eventRsvps.createdAt, d14))),
  ])
  const n = (r: any) => ({ value: r?.cur ?? 0, delta: (r?.cur ?? 0) - (r?.prev ?? 0) })
  return [
    { id: 'plans', label: 'Put your events in their plan', ...n(plans) },
    { id: 'followers', label: 'New followers', ...n(fol) },
    { id: 'answers', label: 'Said they’re coming in your poll', ...n(ans) },
  ]
}

// Published events run by someone else that my pages take part in: at my
// venue, organised by my organizer page (events synced from wedance.vip carry
// these), or with my artist page in the line-up. `canEdit`: a synced event
// (no host yet) is managed by its venue or organizer (requireEventManager).
export async function eventsImIn(db: any, mine: { id: string; username: string; type: string }[], window: any) {
  if (!mine.length) return []
  const handles = mine.map(p => p.username)
  const artists = mine.filter(p => p.type === 'artist').map(p => p.username)
  const rows = await db.select(listColumns).from(events)
    .where(and(
      eq(events.published, true), eq(events.archived, false), window,
      or(
        inArray(events.venueUsername, handles),
        inArray(events.organizerUsername, handles),
        ...handles.map(h => sql`${events.coOrganizers} @> ${JSON.stringify([{ username: h }])}::jsonb`),
        ...artists.map(h => sql`${events.artists} @> ${JSON.stringify([h])}::jsonb`),
      ),
      sql`(${events.hostProfileId} is null or ${events.hostProfileId} not in (${sql.join(mine.map(p => sql`${p.id}::uuid`), sql`, `)}))`,
    ))
    .orderBy(asc(events.startDate)).limit(300)
  const set = new Set(handles)
  return rows.map((e: any) => {
    const role = e.venueUsername && set.has(e.venueUsername) ? 'venue' as const
      : e.organizerUsername && set.has(e.organizerUsername) ? 'organizer' as const
      // Co-organisers are credited, not editors (#456).
      : (e.coOrganizers ?? []).some((c: CoOrganizer) => set.has(c.username)) ? 'coorganizer' as const : 'lineup' as const
    const canEdit = !e.hostProfileId && (role === 'venue' || role === 'organizer')
    return { ...e, role, canEdit, host: null, missing: [] as string[], by: e.organizerName || e.venueName || null, to: canEdit ? `/business/events/${e.id}` : eventPath(e) }
  })
}

// The host block every list row carries (name for display, handle for links).
function hostSummary(p: any) {
  return p ? { username: p.username, name: p.name, type: p.type } : null
}
