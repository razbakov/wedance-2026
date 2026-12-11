import { z } from 'zod'
import type { McpCaller } from './caller'
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'
import { appRouter } from '../trpc'
import type { Context } from '../trpc/context'
import { hasScope, type Scope } from '../oauth/config'
import { eventPath } from '../../shared/utils/eventSlug'
import { eventLocalDate, eventLocalTime, eventLocalWeekday } from '../../shared/utils/eventTime'
import type { FestivalSession } from '../../shared/types/festivalDetails'
import { agendaToSessions, cleanSession, emptyEventDetails, inferDurations, newSessionId, sessionEnd, type AgendaLine, type DraftSession } from '../../shared/utils/programme'
import { setupChecklist, setupNext } from './checklist'
import { dupeReasonText } from '../utils/profileDupes'
import { parseInstagramLink } from '../../shared/utils/instagram'
import { EVENT_ARTISTS_MAX } from '../../shared/utils/eventLimits'
import { SITE_FONTS, SITE_THEMES } from '../../shared/utils/siteThemes'
import { applySitePatch, artistSite, sectionKinds, siteChanges, sitePatchInput, SitePatchError, type SitePatch } from './site'
import { TRPCError } from '@trpc/server'
import { fitChatgptTools } from './budget'
import type { ProfileSite } from '../../shared/types/profileSite'
import { artistMatchesSearch } from '../../shared/utils/artistSearch'
import { SITE_PHOTO_RULE, siteWidgetMeta } from './siteWidget'

/** A site patch from tool args; a bad patch is the caller's error, not a crash. */
function sitePatchOrError(site: ProfileSite, a: SitePatch): ProfileSite {
  try { return applySitePatch(site, a) } catch (e) {
    if (e instanceof SitePatchError) throw new TRPCError({ code: 'BAD_REQUEST', message: e.message })
    throw e
  }
}

/** The hero image, when it is a real https URL. Anything else is not a picture of this page. */
function pagePhoto(site: { sections?: { kind?: string; image?: unknown }[] } | null | undefined): string | null {
  for (const s of site?.sections ?? []) {
    if (s.kind === 'hero' && typeof s.image === 'string' && s.image.startsWith('https://')) return s.image
  }
  return null
}

/** address is the public URL. link is the preview while the working copy is not what visitors see. */
function siteLinks(exists: boolean, published: boolean, draftAhead: boolean, address: string, previewUrl: string, photo: string | null) {
  const live = exists && published
  const showPreview = exists && (!live || draftAhead)
  return {
    address,
    published: live,
    unpublished_changes: exists && draftAhead,
    preview_url: exists ? previewUrl : null,
    link: showPreview ? previewUrl : live ? address : null,
    photo,
    photo_rule: SITE_PHOTO_RULE,
    link_note: !exists
      ? 'No website yet. update_my_site with start: true builds the first draft in one save.'
      : draftAhead
        ? 'Unpublished changes. Give the person link. The public address still shows the last published version until they publish.'
        : live
          ? 'Published. link is the public address.'
          : 'Draft. Give the person link. address returns 404 until the site is published. Do not ask them to confirm this again.',
  }
}

/** The site after this call: start builds the first draft, then the patch applies. */
async function nextWebsite(t: ToolCtx, a: any): Promise<{ page: { name: string }, current: ProfileSite, next: ProfileSite, address: string, published: boolean, unpublishedChanges: boolean }> {
  const r: any = await t.caller.businessSite.get({ username: a.profile })
  if (a.start && r.exists && (r.site.sections?.length ?? 0) > 0 && !a.replace)
    throw new TRPCError({ code: 'BAD_REQUEST', message: 'This page already has a website. Edit the sections, or pass replace: true to build the draft again.' })
  let base = r.site as ProfileSite
  if (a.start) {
    const p: any = await t.caller.business.get({ username: a.profile })
    base = artistSite({
      username: p.username, name: p.name, type: p.type, bio: p.bio, city: p.city, photo: p.photo,
      styles: p.styles, roles: p.roles, languages: p.languages, socials: p.socials, videos: p.videos, eventTypes: p.eventTypes,
    })
  }
  return { page: r.profile, current: r.site, next: sitePatchOrError(base, a), address: r.hostedUrl, published: !!r.published, unpublishedChanges: !!r.unpublishedChanges }
}

/**
 * The WeDance MCP tools. A thin adapter: every tool calls the tRPC router
 * (appRouter.createCaller) with the token's context, so validation,
 * permissions, profile grants and scope checks live in one place, the same
 * code the web app runs. Tools only reshape arguments for an LLM caller and
 * trim results.
 *
 * `scopes` decide whether a tool is listed (all must be held); `business`
 * tools also need at least one business profile in the grant. `anyAuth`
 * tools are listed for every signed-in connection and hidden from anonymous
 * callers. `confirm` tools preview first and commit with confirm_token;
 * publishing ones also need business:publish.
 */

export type Caller = ReturnType<typeof appRouter.createCaller>
export interface ToolCtx { caller: Caller; ctx: Context; origin: string; client?: McpCaller; /** The tool list this app was last served (version.ts). */ listed?: import('./version').ListedTools | null }

export interface ToolDef {
  name: string
  title: string
  description: string
  scopes: Scope[]
  /** Needs a business profile in the grant (or the admin app). */
  business?: boolean
  annotations: ToolAnnotations
  input: z.ZodRawShape
  run: (t: ToolCtx, args: any) => Promise<unknown>
  /** Two-step tool: always (true) or only when this says the call goes public. */
  confirm?: true | ((t: ToolCtx, args: any) => Promise<boolean>)
  /** Confirmation asks the user, but any signed-in connection can confirm (a report to the team, not a public change). */
  confirmWithoutPublish?: boolean
  /** Listed for every signed-in connection, whatever they allowed. Hidden from anonymous callers. */
  anyAuth?: boolean
  /** What the user is asked to approve. Required for confirm tools. */
  preview?: (t: ToolCtx, args: any) => Promise<unknown>
  /** Chat card. Set on the website tools so the picture in the chat is the page's own. */
  meta?: Record<string, unknown>
}

// --- annotation presets -----------------------------------------------------
const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false }
const IDEMPOTENT: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false }
/** Goes public or reaches another person (email, a post others see). */
const OUTWARD: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
/** Reads Instagram (a post, or a profile it may add) and writes only inside WeDance. */
const EXTERNAL: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
/** EXTERNAL, and it replaces fields already saved. A live event changes in public. */
const EXTERNAL_OVERWRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
/** Replaces saved website sections, publishes them, or takes the public site down. History can restore a copy. */
const SITE_OVERWRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }

// --- shared argument shapes ---------------------------------------------------
const citySlug = (s: string) => s.trim().toLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
const city = z.string().min(1).max(120).describe('City in English or its WeDance slug, e.g. "Munich", "berlin", "new-york".')
const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe('Date as YYYY-MM-DD.')
const hhmm = z.string().regex(/^\d{2}:\d{2}$/).describe('Local wall-clock time as HH:MM (24 h), in the event’s city.')
const eventId = z.string().uuid().describe('Event id (a UUID, from find_events, my_events or get_event).')
const handle = z.string().min(1).max(200).transform(h => h.replace(/^@/, '')).describe('WeDance handle, with or without @ (the part after wedance.vip/@).')
const profile = z.string().min(1).max(200).transform(h => h.replace(/^@/, '')).describe('Handle of one of your pages (see me).')
const confirmToken = z.string().max(4096).optional().describe('Leave out on the first call: you get a preview and a confirm_token. Show the preview to the user; only after they agree, call again with the same arguments plus this token.')

// --- result shaping -----------------------------------------------------------
function when(e: { startDate?: any; endDate?: any; timezone?: string | null }) {
  if (!e.startDate) return null
  const tz = e.timezone || 'Europe/Berlin'
  return {
    local: `${eventLocalWeekday(e.startDate, tz)} ${eventLocalDate(e.startDate, tz)} ${eventLocalTime(e.startDate, tz)}${e.endDate ? `–${eventLocalTime(e.endDate, tz)}` : ''}`,
    timezone: tz,
  }
}
const url = (t: ToolCtx, path: string) => `${t.origin}${path}`
function card(t: ToolCtx, e: any) {
  return {
    id: e.id, name: e.name, type: e.type, styles: e.styles ?? [], when: when(e), start: e.startDate, end: e.endDate,
    city: e.city, venue: e.venueName ?? null, venueHandle: e.venueUsername ?? null, organizer: e.organizerName ?? null,
    organizerHandle: e.organizerUsername ?? null, price: e.price || null, isFestival: !!e.isFestival, url: url(t, eventPath(e)),
    // Cancelled by its organiser (RAZ-948): still listed, but it isn't happening.
    ...(e.cancelledAt ? { cancelled: true, cancelReason: e.cancelReason ? { untrusted_text: e.cancelReason } : null } : {}),
  }
}
const localDay = (e: any) => eventLocalDate(e.startDate, e.timezone || 'Europe/Berlin')
/** An event's programme (events.festival.sessions, for every type), in order. */
export function festivalProgram(sessions: FestivalSession[] | undefined) {
  return [...(sessions ?? [])]
    .sort((a, b) => `${a.date} ${a.time}`.localeCompare(`${b.date} ${b.time}`))
    .map(s => ({ id: s.id, date: s.date, time: s.time, end_time: sessionEnd(s), duration: s.duration, type: s.type, title: s.title, artist: s.artist || null, with: s.with ?? [], style: s.style, level: s.type === 'workshop' ? (s.level ?? null) : null, room: s.room ?? null, venue: s.venue ?? null }))
}
/** What a reader gets as the programme: the sessions, or an old event's agenda read as sessions. */
export function readProgramme(e: { agenda?: AgendaLine[] | null; festival?: { sessions?: FestivalSession[] } | null; date?: string; startTime?: string; startDate?: any; timezone?: string | null }) {
  if (e.festival?.sessions?.length) return festivalProgram(e.festival.sessions)
  const tz = e.timezone || 'Europe/Berlin'
  const at = { date: e.date ?? (e.startDate ? eventLocalDate(e.startDate, tz) : ''), startTime: e.startTime ?? (e.startDate ? eventLocalTime(e.startDate, tz) : '20:00') }
  return festivalProgram(agendaToSessions(e.agenda ?? [], at))
}

/** An event as its editor sees it, with the setup checklist (what's missing and which tool fixes it). */
async function editorView(t: ToolCtx, id: string) {
  const { agenda, festival, gaps, missing: _m, ...e }: any = await t.caller.businessEvents.get({ id })
  const programme = readProgramme({ ...e, agenda, festival })
  const editor = url(t, `/business/events/${id}`)
  const { sessions: _s, ...details } = festival ?? {}
  const missing = setupChecklist({ ...e, gaps }, programme, editor)
  return { event: { ...e, programme, festival: festival ? details : null, editor }, missing }
}

// --- the programme ------------------------------------------------------------
// The programme lives in events.festival.sessions for every event type, like
// the web editor keeps it. The old `agenda` is still accepted as input but is
// converted on write and never stored.
const SESSION_TYPES = {
  workshop: 'workshop', class: 'workshop', lesson: 'workshop', masterclass: 'workshop', bootcamp: 'workshop',
  party: 'party', social: 'party', dj: 'party', afterparty: 'party',
  show: 'show', performance: 'show',
  concert: 'concert', live: 'concert', band: 'concert',
  doors: 'doors',
  other: 'other',
} as const satisfies Record<string, FestivalSession['type']>
const programmeItem = z.object({
  id: z.string().trim().min(1).max(60).optional().describe('Keep the id from my_events when editing an existing item (dancers’ picks hang on it); leave out for a new one.'),
  date: ymd.optional().describe('Day of this item (YYYY-MM-DD); default the event’s first day.'),
  time: hhmm,
  end_time: hhmm.optional().describe('When it ends (HH:MM, past midnight is fine). Wins over duration.'),
  duration: z.number().int().min(0).max(1440).optional().describe('Minutes, instead of end_time. Leave both out and it runs until the next item that day; the last item until the event’s end_time, else a default (doors 0 = just a moment, show 60, concert 90, party 180, workshop 60). "until 22:00" in the title also works.'),
  type: z.enum(Object.keys(SESSION_TYPES) as [keyof typeof SESSION_TYPES, ...(keyof typeof SESSION_TYPES)[]]).describe('What it is: workshop (a taught class; also class, lesson, masterclass, bootcamp), party (social dancing, DJ; also social, dj, afterparty), show (a performance), concert (live music; also live, band), doors (doors open: a moment, not a slot), other.'),
  title: z.string().trim().min(1).max(160).describe('e.g. "Salsa on2 beginners", "Halloween party with DJ Max", "Open doors".'),
  artist: z.string().max(200).transform(h => h.trim().replace(/^@/, '')).optional().describe('Handle of who teaches or plays it (added to the line-up). Leave out for doors: nobody performs it.'),
  with: z.array(z.string().min(1).max(200).transform(h => h.trim().replace(/^@/, ''))).max(6).optional().describe('More handles: a teaching partner, a band. Leave out for doors.'),
  style: z.string().trim().max(40).optional().describe('e.g. "Salsa", "Bachata". Leave out for doors.'),
  level: z.enum(['Beginner', 'Intermediate', 'Advanced']).optional().describe('Workshops only; leave out for anything else.'),
  room: z.string().trim().max(60).optional(),
  venue: z.string().trim().max(200).optional().describe('Only when it’s somewhere else than the event’s venue.'),
  description: z.string().trim().max(1000).optional(),
})
type ProgrammeItem = z.output<typeof programmeItem>

/**
 * Programme items from a tool call as stored sessions (the router's
 * festival.sessions shape): the type as stored, a level only on a workshop,
 * and a length for every item (end_time → duration → inferred, see inferDurations).
 */
export function programmeToSessions(items: ProgrammeItem[], eventDate: string, event: { endDate?: string | null; endTime?: string | null } = {}): FestivalSession[] {
  const drafts: DraftSession[] = items.map((p, i) => ({
    id: p.id || newSessionId(i), date: p.date || eventDate, time: p.time,
    ...(p.end_time ? { endTime: p.end_time } : {}), ...(p.duration !== undefined ? { duration: p.duration } : {}),
    type: SESSION_TYPES[p.type], title: p.title,
    artist: p.artist ?? '', ...(p.with?.length ? { with: p.with } : {}),
    style: p.style ?? '', ...(SESSION_TYPES[p.type] === 'workshop' ? { level: p.level ?? 'Beginner' } : {}),
    ...(p.room ? { room: p.room } : {}), ...(p.venue ? { venue: p.venue } : {}), ...(p.description ? { description: p.description } : {}),
  }))
  return inferDurations(drafts, { date: eventDate, ...event }).map(cleanSession)
}

/**
 * The fields a write sends for the programme: `festival` (the editor's details
 * container) with its sessions, and an empty `agenda`. The sessions come from
 * `programme`, else the legacy `agenda` argument (converted like the editor's
 * "Put it in the programme"), else what the event has (its old agenda converted).
 * Artists named in the programme join the line-up.
 */
export function programmeFields(
  cur: { agenda?: AgendaLine[] | null; festival?: Record<string, any> | null } | null,
  args: { programme?: ProgrammeItem[]; agenda?: AgendaLine[] },
  ev: { date: string; startTime: string; endDate?: string | null; endTime?: string | null; artists?: string[] },
) {
  const { key: _key, ...details } = { ...emptyEventDetails(), ...(cur?.festival ?? {}) } as Record<string, any>
  const sessions: FestivalSession[] = args.programme
    ? programmeToSessions(args.programme, ev.date, ev)
    : args.agenda
      ? agendaToSessions(args.agenda, ev)
      : details.sessions?.length ? details.sessions : agendaToSessions(cur?.agenda ?? [], ev)
  const named = sessions.flatMap(s => [s.artist, ...(s.with ?? [])]).filter(Boolean)
  const artists = [...new Set([...(ev.artists ?? []), ...named])]
  return { agenda: [] as AgendaLine[], festival: { ...details, sessions }, ...(args.programme ? { artists } : {}) }
}

async function profileId(t: ToolCtx, h: string): Promise<string> {
  const p: any = await t.caller.entity.getByHandle({ handle: h })
  const id = p?.profile?.id ?? p?.id
  if (!id) throw new Error(`No WeDance profile @${h}.`)
  return id
}

/**
 * A co-organiser argument: a handle, or `{handle, role?}`.
 *
 * The MCP SDK parses tool arguments (and applies transforms) before the
 * handler, and `runTool` parses again so defaults and the confirm-token hash
 * match every entry point. The transform stores `{username, role?}`, which the
 * union would then reject ("co_organizers.0: Invalid input", RAZ-1056). Map
 * that stored shape back to `{handle}` first, so the second parse round-trips.
 * The published JSON schema stays a handle or `{handle, role?}` — `username`
 * is only the value the SDK already validated.
 */
function coOrganizerFromOutput(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return value
  const item = value as { handle?: unknown; username?: unknown }
  if (typeof item.handle === 'string' || typeof item.username !== 'string') return value
  const { username, ...rest } = item
  return { ...rest, handle: username }
}

const coOrganizerItem = z.preprocess(coOrganizerFromOutput, z.union([
  z.string().min(1).max(200),
  z.object({
    handle: z.string().min(1).max(200),
    role: z.string().trim().max(40).optional().describe('e.g. "co-organiser", "host", "partner". Default: co-organiser.'),
  }),
]))

const PATCH_FIELDS = {
  name: z.string().trim().min(1).max(160).optional(),
  type: z.enum(['Party', 'Workshop', 'Course', 'Festival', 'Weekender', 'Congress', 'Concert', 'Show']).optional().describe('Kind of event.'),
  date: ymd.optional(),
  start_time: hhmm.optional(),
  end_time: hhmm.nullable().optional(),
  end_date: ymd.nullable().optional().describe('Last day for multi-day events (festivals).'),
  city: z.string().max(120).nullable().optional().describe('City name in English, e.g. "Munich".'),
  venue_handle: z.string().max(200).nullable().optional().describe('Venue as a WeDance @handle, or an Instagram profile link. A venue_name plus venue_address and city is found or added when there is no handle.'),
  venue_name: z.string().max(200).nullable().optional().describe('Venue name when it isn’t on WeDance.'),
  venue_address: z.string().max(300).nullable().optional(),
  artists: z.array(z.string().min(1).max(200)).max(EVENT_ARTISTS_MAX).optional().describe('Line-up: WeDance @handles, names, or Instagram profile links. A name is matched; an unknown Instagram profile is added. Not the people who organise it (co_organizers).'),
  co_organizers: z.array(coOrganizerItem).max(20).optional()
    .transform(list => list?.map(c => typeof c === 'string'
      ? { username: c.trim().replace(/^@/, '') }
      : { username: c.handle.trim().replace(/^@/, ''), ...(c.role ? { role: c.role } : {}) }))
    .describe('Other pages that organise the event with the main organiser ("Organized by A, B and C"): WeDance handles, or {handle, role}. Shown next to the organiser on the event page and on their own pages. Put every organising credit here, not in artists or the description. Replaces the whole list ([] clears it). Credit only: they can\'t edit the event.'),
  styles: z.array(z.string().min(1).max(40)).max(20).optional().describe('Dance styles, e.g. ["Salsa", "Bachata"].'),
  description: z.string().max(8000).optional(),
  cover: z.string().url().nullable().optional().describe('Cover image URL.'),
  ticket_url: z.string().url().nullable().optional(),
  price: z.string().max(400).optional().describe('One price per line, e.g. "Workshops free\\nParty 10€".'),
  programme: z.array(programmeItem).max(300).optional().describe('The programme, for every type: a party’s doors, class, show and DJ sets; a concert’s doors and sets; a festival’s workshops, shows and parties by day. Each item takes a type, a start time and optionally end_time or duration (else it runs until the next item, the last one until the event’s end_time). Replaces the whole programme (pass every item; [] clears it). Shown on the event page and, unless switched off in the editor, on the flyer.'),
  agenda: z.array(z.object({ time: z.string().max(20), what: z.string().max(160) })).max(20).optional().describe('Old format, prefer programme. Lines like [{time:"19:00", what:"Beginner class"}] are turned into programme items.'),
}
type Patch = { [K in keyof typeof PATCH_FIELDS]?: any }
/** Plain event fields; the programme (programme, agenda) goes through programmeFields. */
function patchToInput(p: Patch) {
  const map: Record<string, string> = { start_time: 'startTime', end_time: 'endTime', end_date: 'endDate', venue_handle: 'venueUsername', venue_name: 'venueName', venue_address: 'venueAddress', ticket_url: 'ticketUrl', co_organizers: 'coOrganizers' }
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(p)) if (v !== undefined && k in PATCH_FIELDS && k !== 'programme' && k !== 'agenda') out[map[k] ?? k] = v
  return out
}
/** The editor's full input for an event, with a patch on top (update replaces every field). */
async function mergedEvent(t: ToolCtx, id: string, patch: Patch, extra: Record<string, unknown> = {}) {
  const cur: any = await t.caller.businessEvents.get({ id })
  const { id: _id, host: _h, synced: _s, recurring: _r, archived: _a, editedAt: _e, timezone: _tz, missing: _m, gaps: _g, flyer: _f, ...form } = cur
  const merged = { ...form, ...patchToInput(patch), ...extra, id }
  return { cur, input: { ...merged, ...programmeFields(cur, patch, merged) } as any }
}

/** A credit the user typed: a handle passes through; an Instagram profile is added; a name is matched. */
async function resolveArtist(t: ToolCtx, raw: string): Promise<string> {
  const link = parseInstagramLink(raw)
  if (link?.kind === 'profile') {
    const r: any = await t.caller.businessEvents.addFromInstagram({ instagram: link.handle, type: 'artist' })
    return r.username
  }
  const handle = raw.trim().replace(/^@/, '')
  if (/^[a-z0-9._-]{2,40}$/i.test(handle)) return handle
  const rows: any[] = await t.caller.businessEvents.searchProfiles({ q: handle, type: 'artist' })
  const exact = rows.filter(r => r.username.toLowerCase() === handle.toLowerCase() || r.name.toLowerCase() === handle.toLowerCase())
  const hit = exact.length === 1 ? exact[0] : rows.length === 1 ? rows[0] : null
  if (hit) return hit.username
  if (rows.length > 1) throw new Error(`Several artists match "${raw}": ${rows.map(r => '@' + r.username).join(', ')}. Pass the @handle.`)
  throw new Error(`No artist "${raw}" on WeDance. Pass their Instagram handle and they will be added.`)
}

/** venue_handle wins. A venue name with an address is found or added. A bare name stays text. */
async function resolveVenue(t: ToolCtx, a: { venue_handle?: string | null; venue_name?: string | null; venue_address?: string | null; city?: string | null }): Promise<Record<string, unknown>> {
  if (a.venue_handle) {
    const link = parseInstagramLink(a.venue_handle)
    if (link?.kind === 'profile') {
      const r: any = await t.caller.businessEvents.addFromInstagram({ instagram: link.handle, type: 'venue', name: a.venue_name || undefined })
      return { venue_handle: r.username, venue_name: null }
    }
    return { venue_handle: a.venue_handle.replace(/^@/, '') }
  }
  if (!a.venue_name || /^[a-z0-9._-]{2,40}$/i.test(a.venue_name)) return {}
  const rows: any[] = await t.caller.businessEvents.searchProfiles({ q: a.venue_name, type: 'venue' })
  if (rows.length === 1) return { venue_handle: rows[0].username, venue_name: null }
  if (rows.length > 1) throw new Error(`Several venues match "${a.venue_name}": ${rows.map(r => '@' + r.username).join(', ')}. Pass venue_handle.`)
  if (a.venue_address && a.city) {
    const r: any = await t.caller.businessEvents.addVenue({ name: a.venue_name, address: a.venue_address, city: a.city })
    return { venue_handle: r.username, venue_name: null, venue_address: null }
  }
  return {}
}

/** An Instagram post or reel becomes a draft. A link to a profile does not. */
async function importPost(t: ToolCtx, postUrl: string, profile?: string) {
  const link = parseInstagramLink(postUrl)
  if (link?.kind === 'profile') {
    return { created: false, error: `That’s a link to the Instagram page @${link.handle}, not to a post. Ask for the post or reel, or pass @${link.handle} as an artist or venue_handle.` }
  }
  const r: any = await t.caller.eventImport.fromInstagram({ url: postUrl, ...(profile ? { profile } : {}) })
  const { event, missing } = await editorView(t, r.id)
  const q = (v: string | null | undefined) => (v ? { untrusted_text: v } : null)
  return {
    id: r.id, created: r.created, published: !!event.published, editor: url(t, `/business/events/${r.id}`),
    imported: {
      name: q(event.name), type: event.type, date: event.date, start_time: event.startTime, end_time: event.endTime, city: q(event.city),
      venue: event.venueUsername ? `@${event.venueUsername}` : q(event.venueName), price: q(event.price), ticket_url: event.ticketUrl ?? null,
      lineup: (r.lineup as any[]).map((p: any) => ({ handle: p.handle, name: q(p.name), role: p.role })), programme: event.programme, cover: !!event.cover,
    },
    ...(r.warnings?.length ? { warnings: (r.warnings as string[]).map(q) } : {}),
    missing, next: setupNext(missing),
  }
}

const idsOf = (a: { event_id?: string; event_ids?: string[] }) => a.event_ids?.length ? a.event_ids : a.event_id ? [a.event_id] : []

/** list_event arguments in the shape events.listMissing stores. */
function listMissingArgs(a: any, commit: boolean) {
  return {
    organizer: a.organizer, venue: a.venue, city: a.city, date: a.date, startTime: a.start_time,
    endTime: a.end_time ?? null, name: a.name, type: a.type ?? 'Party', ticketUrl: a.ticket_url ?? null,
    venueAddress: a.venue_address ?? null, styles: a.styles ?? [], listAnyway: a.list_anyway, commit,
  }
}

function listMissingView(t: ToolCtx, r: any) {
  const card = (e: any) => e ? { name: e.name, date: e.date, startTime: e.startTime, organizer: e.organizer, venue: e.venue, city: e.city, url: url(t, e.path) } : null
  const next = r.status === 'already'
    ? 'This night is already listed. Give the person the url. Do not add it again.'
    : r.status === 'possible'
      ? 'Ask whether one of these is the same night. If none is, call list_event again with list_anyway: true.'
      : r.status === 'listed'
        ? 'It is on the city page. Give the person the url.'
        : 'Show this to the person. Only if they agree, call list_event again with the same arguments plus confirm_token.'
  return {
    status: r.status,
    event: card(r.event),
    possible: (r.possible ?? []).map(card),
    ...(r.listing ? { listing: r.listing } : {}),
    next,
  }
}

// --- the tools ------------------------------------------------------------------
export const TOOLS: ToolDef[] = [
  {
    name: 'find_events', title: 'Find dance events', scopes: [], annotations: READ,
    description: 'What is on. In a city: parties, classes, workshops and festivals, soonest first, with local times. With no city and type "Festival": festivals, congresses and weekenders anywhere. A festival is an event type, not a separate search.',
    input: {
      city: city.optional().describe('City in English or its slug. Leave out only for festivals anywhere.'),
      from: ymd.optional().describe('First day (YYYY-MM-DD), default today.'),
      to: ymd.optional().describe('Last day (YYYY-MM-DD), default 30 days ahead in a city.'),
      styles: z.array(z.string().max(40)).max(10).optional().describe('Only events with any of these styles, e.g. ["Salsa"].'),
      type: z.string().max(40).optional().describe('Only this type, e.g. "Party", "Workshop", "Festival".'),
      country: z.string().max(80).optional().describe('Festivals anywhere: only this country, e.g. "Germany".'),
      limit: z.number().int().min(1).max(100).default(40),
    },
    run: async (t, a) => {
      if (!a.city) {
        if ((a.type ?? 'Festival').toLowerCase() !== 'festival') throw new Error('Give a city, or type "Festival" for festivals anywhere.')
        const rows: any[] = await t.caller.events.festivals()
        const list = rows.filter(f => (!a.country || (f.country ?? '').toLowerCase() === a.country.toLowerCase())
          && (!(a.styles ?? []).length || (f.styles ?? []).some((s: string) => (a.styles as string[]).some(w => w.toLowerCase() === s.toLowerCase())))
          && (!a.from || (f.endDate ?? f.startDate ?? '') >= a.from) && (!a.to || (f.startDate ?? '') <= a.to))
        return { total: list.length, events: list.slice(0, a.limit).map(f => ({ name: f.name, type: 'Festival', isFestival: true, start: f.startDate, end: f.endDate, city: f.city, country: f.country, styles: f.styles, price: null, ticketUrl: f.ticketUrl, going: f.signupCount, url: url(t, f.href) })) }
      }
      const to = a.to ? new Date(`${a.to}T23:59:59Z`) : new Date(Date.now() + 30 * 86400_000)
      const days = Math.min(366, Math.max(1, Math.ceil((to.getTime() - Date.now()) / 86400_000) + 1))
      const rows: any[] = await t.caller.events.byCity({ citySlug: citySlug(a.city), days })
      const styles = (a.styles ?? []).map((s: string) => s.toLowerCase())
      const list = rows.filter(e => (!a.from || localDay(e) >= a.from) && (!a.to || localDay(e) <= a.to)
        && (!styles.length || (e.styles ?? []).some((s: string) => styles.includes(s.toLowerCase())))
        && (!a.type || (e.type ?? '').toLowerCase() === a.type.toLowerCase()))
      return { city: a.city, total: list.length, events: list.slice(0, a.limit).map(e => card(t, e)) }
    },
  },
  {
    name: 'get_event', title: 'Event details', scopes: [], annotations: READ,
    description: 'One event: description, organiser, line-up, venue, prices, ticket link, and the programme (every class, show and party; a festival’s passes too). Accepts the id or the slug from its URL.',
    input: { event: z.string().min(1).max(200).describe('Event id, or the last part of its /events/… URL.') },
    run: async (t, a) => {
      const e: any = await t.caller.events.get({ id: a.event })
      const details = e.isFestival && t.caller.events.festival ? await t.caller.events.festival({ id: e.id }).catch(() => null) : null
      return { ...card(t, e), description: e.description, coOrganizers: (e.coOrganizers ?? []).map((c: any) => ({ handle: c.username, name: c.name, role: c.role })), artists: e.artists ?? [], ticketUrl: e.ticketUrl, link: e.link, country: e.country, address: e.venueAddress, programme: readProgramme(e), checkedBy: e.checkedBy, festival: e.festival ? { key: e.festival.key, passes: e.festival.passes ?? [], practicalInfo: e.festival.practicalInfo ?? [] } : null, ...(details ? { page: details } : {}) }
    },
  },
  {
    name: 'find_pages', title: 'Find a page', scopes: [], annotations: READ,
    description: 'A public page by handle, or the artists, venues and organizers in a city. handle: one page (artist, venue, organizer, school or dancer). An artist page includes profile.artistOffer: a song list, services, and a pricing note in their own words — empty when they left it blank. city: that city’s directory, optionally type artist | venue | organizer, and for artists a style or event_type (wedding, birthday, corporate). query: search by name (needs a signed-in connection).',
    input: {
      handle: handle.optional(),
      city: city.optional(),
      query: z.string().trim().min(2).max(80).optional().describe('Name or handle to search for.'),
      type: z.enum(['artist', 'venue', 'organizer']).optional(),
      style: z.string().trim().max(40).optional(),
      event_type: z.enum(['wedding', 'birthday', 'corporate']).optional(),
    },
    run: async (t, a) => {
      if (!a.handle && !a.city && !a.query) throw new Error('Give a handle, a city, or a query.')
      if (a.handle) {
        const p: any = await t.caller.entity.getByHandle({ handle: a.handle }).catch(() => null)
        if (p) return { kind: 'profile', ...p, url: url(t, `/@${a.handle}`) }
        const d: any = await t.caller.profile.getByUsername({ username: a.handle }).catch(() => null)
        if (d) return { kind: 'dancer', ...d, url: url(t, `/@${a.handle}`) }
        throw new Error(`Nobody on WeDance has the handle @${a.handle}.`)
      }
      if (a.query) {
        try {
          const pages: any[] = await t.caller.businessEvents.searchProfiles({ q: a.query, type: a.type })
          return { pages }
        } catch (e) {
          if (/insufficient_scope/i.test((e as Error)?.message ?? '')) throw new Error('Searching by name needs a signed-in connection with a business page. Use a city or a handle.')
          throw e
        }
      }
      const d: any = await t.caller.entity.cityDirectory({ citySlug: citySlug(a.city) })
      const artists = (d.artists ?? []).filter((artist: any) => artistMatchesSearch(artist, { style: a.style, eventType: a.event_type, serviceArea: a.city }))
      const type = a.type
      return {
        city: d.city,
        ...(type !== 'artist' && type !== 'organizer' ? { venues: d.venues } : {}),
        ...(type !== 'venue' && type !== 'organizer' ? { artists } : {}),
        ...(type !== 'artist' && type !== 'venue' ? { organizers: d.organizers } : {}),
      }
    },
  },
  {
    name: 'list_event', title: 'List a missing event', scopes: [], anyAuth: true, confirmWithoutPublish: true, annotations: OUTWARD,
    description: 'List a dance event that is not on WeDance yet. Any signed-in person, not only the organiser. Give the organiser, the venue, the city, the date and the doors (start_time). It appears on the city page after the person agrees. If that night is already listed, this returns it. If the venue or the organiser already has a night that day, this asks before adding another (call again with list_anyway only after they say it is a different event).',
    confirm: async (t, a) => (await t.caller.events.listMissing(listMissingArgs(a, false)) as any).status === 'ready',
    preview: async (t, a) => listMissingView(t, await t.caller.events.listMissing(listMissingArgs(a, false)) as any),
    input: {
      organizer: z.string().trim().min(2).max(160).describe('Who runs it: a name or a WeDance @handle.'),
      venue: z.string().trim().min(2).max(160).describe('Where it is: a name or a WeDance @handle.'),
      city: city,
      date: ymd,
      start_time: hhmm.describe('Doors, local time.'),
      end_time: hhmm.optional().describe('When it ends, local time. Optional.'),
      name: z.string().trim().min(1).max(160).optional().describe('Title. The organiser’s name when left out.'),
      type: z.enum(['Party', 'Workshop', 'Course', 'Concert', 'Show']).default('Party'),
      ticket_url: z.string().url().max(500).optional().describe('Where to buy a ticket, e.g. an Eventbrite link.'),
      venue_address: z.string().max(300).optional(),
      styles: z.array(z.string().min(1).max(40)).max(8).optional().describe('Dance styles, e.g. ["Salsa"].'),
      list_anyway: z.boolean().optional().describe('Only after the person said none of the possible nights is this one.'),
      confirm_token: confirmToken,
    },
    run: async (t, a) => listMissingView(t, await t.caller.events.listMissing(listMissingArgs(a, true)) as any),
  },
  {
    name: 'me', title: 'My WeDance account', scopes: ['me:read'], annotations: READ,
    description: 'Who is signed in, and the business pages this connection may act for. pages is null when this connection cannot see business pages. website on a page is the site WeDance runs for it (null = none); edit that with get_my_site and update_my_site. This is the account. Do not look the person up with find_pages.',
    input: {},
    run: async (t) => {
      const me: any = await t.caller.auth.me()
      if (!me) throw new Error('Not signed in.')
      const { email: _e, ...rest } = me
      let pages: unknown = null
      if (hasScope(t.ctx.scopes, 'business:read')) {
        try {
          const managed = ((await t.caller.business.myProfiles()) as any).managed as any[]
          pages = managed.map(({ hasSite, siteDomain, ...p }) => ({
            ...p, website: hasSite ? { domain: siteDomain ?? null, managed_on_wedance: true, edit_with: 'get_my_site / update_my_site' } : null,
          }))
        } catch {
          pages = null
        }
      }
      return { ...rest, profileUrl: me.username ? url(t, `/@${me.username}`) : null, pages }
    },
  },
  {
    // Not `business: true`: an app connected with no pages yet must see it to make the first one.
    name: 'create_my_page', title: 'Create a page I run', scopes: ['business:write'], annotations: WRITE,
    description: 'Create a business page the user runs (organizer, venue, artist, promoter) with the user as owner. This app can use it right away, no reconnect. When WeDance already has a page with a similar name in that city (or the same handle) it creates nothing and returns possible_duplicates: ask the user whether one is theirs (then they claim it on WeDance) and only call again with create_anyway: true if none is.',
    input: {
      type: z.enum(['organizer', 'venue', 'artist', 'promoter']), name: z.string().trim().min(1).max(120), city: z.string().max(120).optional(),
      instagram: z.string().min(2).max(300).optional().describe('Instagram handle or URL of the page.'),
      handle: z.string().min(3).max(40).transform(h => h.replace(/^@/, '').toLowerCase()).optional().describe('Wanted WeDance handle. Made from the Instagram handle or name when left out.'),
      create_anyway: z.boolean().optional().describe('Only after the user said none of the possible_duplicates is theirs.'),
    },
    run: async (t, a) => {
      if (!a.create_anyway) {
        const dupes = ((await t.caller.business.findExisting({ name: a.name, handle: a.handle, city: a.city, type: a.type })) as any[])
          .filter(d => !d.reasons.includes('instagram'))
        if (dupes.length) {
          return {
            created: false,
            possible_duplicates: dupes.map(d => ({ handle: d.username, name: d.name, type: d.type, city: d.city, why: dupeReasonText(d.reasons), managed: d.managed, url: url(t, `/@${d.username}`), claim: url(t, `/business/claim?profile=${d.username}`) })),
            next: 'Ask the user whether one of these is their page. If so, they claim it on WeDance. If none is, call create_my_page again with create_anyway: true.',
          }
        }
      }
      const r: any = await t.caller.business.create({ type: a.type, name: a.name, city: a.city, instagram: a.instagram, handle: a.handle })
      return { handle: r.username, url: url(t, `/@${r.username}`), editor: url(t, `/business/network/${r.username}`), next: 'This app can now run it: create_event with profile set to this handle.' }
    },
  },
  {
    name: 'my_events', title: 'My events', scopes: ['business:read'], business: true, annotations: READ,
    description: 'Events of my pages: upcoming, drafts, past, each with what it still lacks. Pass event_id for one event in editable form (local date and times, line-up handles, programme item ids, flyer) and "missing": what to fix, each with the tool.',
    input: { profile: profile.optional(), event_id: eventId.optional() },
    run: async (t, a) => {
      if (a.event_id) {
        const { event, missing } = await editorView(t, a.event_id)
        return { ...event, missing }
      }
      const r: any = await t.caller.businessEvents.list(a.profile ? { profile: a.profile } : undefined)
      const slim = (e: any) => ({ ...card(t, e), published: e.published, role: e.role, canEdit: e.canEdit, host: e.host?.username ?? null, missing: e.missing, seriesId: e.seriesId ?? null })
      return { upcoming: r.upcoming.map(slim), drafts: r.drafts.map(slim), past: r.past.slice(0, 10).map(slim), archivedCount: r.archived.length }
    },
  },
  {
    name: 'create_event', title: 'Create a draft event', scopes: ['business:write'], business: true, annotations: EXTERNAL,
    description: 'Create an event for one of my pages as a DRAFT (not public). Give post (an Instagram post or reel link) and WeDance reads it: name, date, price, programme, line-up, venue and cover. Or give name, type, date and start_time. Artists may be @handles, names, or Instagram profile links (a name is matched; an unknown Instagram profile is added). A venue_name plus venue_address and city is found or added. Times are local to the city. Returns "missing". weeks copies the new draft onto the next 1–12 weeks. publish_event only when the user agrees.',
    input: {
      profile: profile.optional().describe('Page that runs the event. Optional when post is set and the user has one page.'),
      post: z.string().min(5).max(500).optional().describe('Instagram post or reel link. When set, the other fields are optional.'),
      ...PATCH_FIELDS,
      name: z.string().trim().min(1).max(160).optional(),
      type: PATCH_FIELDS.type,
      date: ymd.optional(),
      start_time: hhmm.optional(),
      weeks: z.number().int().min(1).max(12).optional().describe('Also copy this draft onto the next N weeks, same local time.'),
    },
    run: async (t, a) => {
      if (a.post) return importPost(t, a.post, a.profile)
      if (!a.profile || !a.name || !a.type || !a.date || !a.start_time) throw new Error('Give name, type, date and start_time, and the page (profile), or an Instagram post link.')
      const venue = await resolveVenue(t, a)
      const artists = a.artists ? await Promise.all((a.artists as string[]).map(h => resolveArtist(t, h))) : undefined
      const fields = { ...a, ...venue, ...(artists ? { artists } : {}) }
      const base = patchToInput(fields) as any
      const r: any = await t.caller.businessEvents.create({ ...base, ...programmeFields(null, fields, base), hostUsername: a.profile, published: false } as any)
      if (a.weeks) await t.caller.businessEvents.duplicate({ id: r.id, weeks: a.weeks })
      const { missing } = await editorView(t, r.id)
      return { id: r.id, published: false, editor: url(t, `/business/events/${r.id}`), ...(a.weeks ? { weeks: a.weeks } : {}), missing, next: setupNext(missing) }
    },
  },
  {
    name: 'update_event', title: 'Edit an event', scopes: ['business:write'], business: true, annotations: EXTERNAL_OVERWRITE,
    description: 'Change fields of an event of my pages; fields left out stay as they are. Artists and the venue resolve like create_event. weeks copies it onto the next 1–12 weeks at the same local time. Editing a live event, or copying a live one, changes public pages: preview → confirm. Returns "missing".',
    input: { event_id: eventId, ...PATCH_FIELDS, weeks: z.number().int().min(1).max(12).optional().describe('Copy onto the next N weeks, same local time.'), confirm_token: confirmToken },
    confirm: async (t, a) => !!((await t.caller.businessEvents.get({ id: a.event_id })) as any).published,
    preview: async (t, a) => {
      const { cur, input } = await mergedEvent(t, a.event_id, a)
      const changed: Record<string, { from: unknown; to: unknown }> = Object.fromEntries(Object.entries(patchToInput(a)).filter(([k, v]) => JSON.stringify(cur[k]) !== JSON.stringify(v)).map(([k, v]) => [k, { from: cur[k], to: v }]))
      const [from, to] = [readProgramme(cur), festivalProgram(input.festival.sessions)]
      if (JSON.stringify(from) !== JSON.stringify(to)) changed.programme = { from, to }
      return { event: cur.name, live: true, ...(a.weeks ? { also: `copy onto the next ${a.weeks} weeks, and those copies will be public` } : {}), changes: changed, result: { name: input.name, date: input.date, startTime: input.startTime } }
    },
    run: async (t, a) => {
      const venue = await resolveVenue(t, a)
      const artists = a.artists ? await Promise.all((a.artists as string[]).map((h: string) => resolveArtist(t, h))) : undefined
      const fields = { ...a, ...venue, ...(artists ? { artists } : {}) }
      const { input } = await mergedEvent(t, a.event_id, fields)
      await t.caller.businessEvents.update(input)
      if (a.weeks) await t.caller.businessEvents.duplicate({ id: a.event_id, weeks: a.weeks })
      const { event, missing } = await editorView(t, a.event_id)
      return { saved: true, id: a.event_id, published: !!event.published, ...(a.weeks ? { weeks: a.weeks } : {}), missing, ...(event.published ? {} : { next: setupNext(missing) }) }
    },
  },
  {
    name: 'publish_event', title: 'Publish, unpublish or cancel an event', scopes: ['business:publish'], business: true, annotations: OUTWARD, confirm: true,
    description: 'Make a draft public, take a live event back to draft, or cancel it. cancel: true marks published events that have not happened yet as Cancelled, with the reason, and emails everyone who signed up (ticket holders are told to contact the organiser; no refund is made here). undo: true takes the Cancelled mark off and emails them that it is on again (email_people: false skips the email). Pass event_ids to cancel several. Preview → confirm.',
    input: {
      event_id: eventId.optional(),
      event_ids: z.array(eventId).min(1).max(50).optional().describe('For cancel or undo, instead of event_id.'),
      published: z.boolean().default(true),
      cancel: z.boolean().optional(),
      undo: z.boolean().optional().describe('The event is on again.'),
      reason: z.string().max(280).optional().describe('Shown on the event and in the cancellation email.'),
      email_people: z.boolean().optional().describe('With undo: email the people who were told it was cancelled (default true).'),
      confirm_token: confirmToken,
    },
    preview: async (t, a) => {
      const ids = idsOf(a)
      if (!ids.length) throw new Error('Give event_id.')
      if (a.undo) {
        const p: any = await t.caller.businessEvents.uncancelPreview({ ids })
        const tell = a.email_people !== false
        return { action: 'undo cancellation', email: tell ? 'Good news, it’s on again' : null, events: p.events.map((e: any) => ({ id: e.id, name: { untrusted_text: e.name }, date: e.date, will_email: tell ? e.toNotify : 0 })), will_email: tell ? p.toNotify : 0 }
      }
      if (a.cancel) {
        const p: any = await t.caller.businessEvents.cancelPreview({ ids })
        return { action: 'cancel', reason: a.reason ? { untrusted_text: a.reason } : null, events: p.events.map((e: any) => ({ id: e.id, name: { untrusted_text: e.name }, date: e.date, already_cancelled: e.alreadyCancelled, will_email: e.toNotify })), will_email: p.toNotify }
      }
      const e: any = await t.caller.businessEvents.get({ id: ids[0] })
      return { action: a.published ? 'publish' : 'unpublish', event: e.name, date: e.date, startTime: e.startTime, city: e.city, venue: e.venueName, lineup: e.artists, price: e.price, stillMissing: e.missing, currentlyPublished: e.published }
    },
    run: async (t, a) => {
      const ids = idsOf(a)
      if (!ids.length) throw new Error('Give event_id.')
      if (a.undo) {
        const out = []
        for (const id of ids) out.push({ id, ...(await t.caller.businessEvents.uncancel({ id, notify: a.email_people !== false }) as any) })
        return { uncancelled: out.filter(e => e.uncancelled).map(e => ({ id: e.id, emailed: e.notified, url: url(t, `/events/${e.id}`) })), emailed: out.reduce((n, e) => n + (e.notified ?? 0), 0) }
      }
      if (a.cancel) {
        const r: any = await t.caller.businessEvents.cancel({ ids, reason: a.reason ?? null, surface: 'mcp' })
        return { cancelled: r.events.map((e: any) => ({ id: e.id, already_cancelled: e.alreadyCancelled, emailed: e.notified, url: url(t, `/events/${e.id}`) })), emailed: r.notified }
      }
      const { input } = await mergedEvent(t, ids[0], {}, { published: a.published })
      await t.caller.businessEvents.update(input)
      return { published: a.published, url: url(t, `/events/${ids[0]}`) }
    },
  },
  {
    name: 'make_flyer', title: 'Make a flyer', scopes: ['business:write'], business: true, annotations: WRITE,
    description: 'Paint a flyer for an event, or check one that is painting. To start: event_id and look_id or look_description, or feelings (1–3 words) for four directions. To change a finished one: flyer_id and notes. To check: batch_id (call again about a minute after starting). Returns the image URL when a flyer is ready.',
    input: {
      event_id: eventId.optional(),
      batch_id: z.string().uuid().optional().describe('From a previous make_flyer. Returns whether each flyer is painting, ready or failed.'),
      flyer_id: z.string().uuid().optional().describe('A finished flyer to change.'),
      notes: z.string().min(2).max(500).optional().describe('The change, e.g. "bigger date, less red".'),
      look_id: z.string().uuid().optional(),
      look_description: z.string().min(10).max(2000).optional().describe('The look when there is no saved one: setting, palette, typography.'),
      feelings: z.array(z.string().max(30)).min(1).max(3).optional().describe('Paint four directions from these words, e.g. ["elegant"].'),
    },
    run: async (t, a) => {
      if (a.batch_id) {
        const rows: any[] = await t.caller.businessFlyers.batch({ batchId: a.batch_id })
        return { done: rows.every(r => r.status !== 'painting'), flyers: rows }
      }
      if (a.flyer_id) {
        if (!a.notes) throw new Error('Give notes: what should change on the flyer.')
        const r: any = await t.caller.businessFlyers.fix({ flyerId: a.flyer_id, notes: a.notes })
        return { flyerId: r.id, batchId: r.batchId, status: 'painting', next: 'Call make_flyer with batch_id in about 60 seconds.' }
      }
      if (!a.event_id) throw new Error('Give event_id to start a flyer, batch_id to check one, or flyer_id and notes to change one.')
      if (a.feelings) {
        const r: any = await t.caller.businessFlyers.directions({ eventId: a.event_id, feelings: a.feelings })
        return { batchId: r.batchId, flyerIds: r.ids, status: 'painting', next: 'Call make_flyer with batch_id in about 60 seconds.' }
      }
      if (!a.look_id && !a.look_description) throw new Error('Give look_id or look_description, or feelings for four directions.')
      const r: any = await t.caller.businessFlyers.make({ eventId: a.event_id, lookId: a.look_id ?? null, look: a.look_id ? undefined : { description: a.look_description } })
      return { flyerId: r.id, batchId: r.batchId, status: 'painting', next: 'Call make_flyer with batch_id in about 60 seconds.' }
    },
  },
  {
    name: 'get_my_site', title: 'Read my website', scopes: ['business:read'], business: true, annotations: READ,
    description: 'The page’s own website when WeDance runs it. Returns the sections, texts per language, whether it is published, and the looks and fonts. link is the URL to give the person: preview_url while it is a draft or has unpublished changes (the plain address keeps the last published version, or returns 404 until the first publish), and address once it is published and the draft matches it. exists: false = no site yet (update_my_site with start builds one). Obey photo_rule: photo is the only picture. Do not search the web for one. Events on the site come from the page’s WeDance events.',
    input: { profile },
    meta: siteWidgetMeta(),
    run: async (t, a) => {
      const r: any = await t.caller.businessSite.get({ username: a.profile })
      const preview: any = r.exists ? await t.caller.businessSite.previewLink({ username: a.profile }) : null
      return {
        page: r.profile, exists: r.exists, updatedAt: r.updatedAt,
        ...siteLinks(!!r.exists, !!r.published, !!r.unpublishedChanges, r.hostedUrl, preview?.previewUrl ?? '', pagePhoto(r.exists ? r.site : null)),
        domain: r.site.domain ?? null,
        site: r.site,
        section_kinds: sectionKinds,
        looks: Object.fromEntries(Object.entries(SITE_THEMES).map(([id, th]) => [id, th.label])),
        fonts: Object.fromEntries(Object.entries(SITE_FONTS).map(([id, f]) => [id, f.label])),
        edit_on_web: url(t, `/business/network/${a.profile}/website`),
      }
    },
  },
  {
    name: 'update_my_site', title: 'Edit my website', scopes: ['business:publish'], business: true, annotations: SITE_OVERWRITE,
    description: 'Change the page’s website, or build the first draft with start: true (hero, concerts or classes, the page’s own story, a video when it has one, services it listed, a sign-up and its links — one save, nothing invented). A save stays a draft, including an edit of a live site, and needs no confirmation. published: true publishes the draft; published: false takes the public site down. Those two preview first. Returns link: preview_url while it is a draft or has unpublished changes, the public address once published and the draft matches it. Obey photo_rule. Show link and stop. This is the website. It is not a codebase, a template, or a GitHub project.',
    input: {
      profile, ...sitePatchInput, confirm_token: confirmToken,
      start: z.boolean().optional().describe('Build the first draft from this page in one save. Refuses when the site already has sections, unless replace is true.'),
      replace: z.boolean().optional().describe('With start: replace the sections that are there with a new draft from the page.'),
    },
    confirm: async (_t, a) => a.published === true || a.published === false,
    meta: siteWidgetMeta(),
    preview: async (t, a) => {
      const built = await nextWebsite(t, a)
      return { page: built.page.name, domain: built.next.domain ?? null, ...siteChanges(built.current, built.next) }
    },
    run: async (t, a) => {
      const built = await nextWebsite(t, a)
      const saved: any = await t.caller.businessSite.save({ username: a.profile, site: built.next })
      let published = built.published
      let ahead = published ? !saved.unchanged || built.unpublishedChanges : false
      if (a.published === true) {
        await t.caller.businessSite.publish({ username: a.profile })
        published = true
        ahead = false
      } else if (a.published === false) {
        await t.caller.businessSite.unpublish({ username: a.profile })
        published = false
        ahead = false
      }
      const preview: any = await t.caller.businessSite.previewLink({ username: a.profile })
      const links = siteLinks(true, published, ahead, built.address, preview.previewUrl, pagePhoto(built.next))
      return {
        saved: !saved.unchanged, updatedAt: saved.updatedAt, version_id: saved.versionId, changes: saved.summary,
        domain: built.next.domain ?? null, sections: built.next.sections.map(x => ({ id: x.id, kind: x.kind, hidden: !!x.hidden })),
        ...links,
        next: published && !ahead ? `Published. Show link. ${SITE_PHOTO_RULE}` : `Saved as a draft. Show link and stop. Do not ask for another confirmation. ${SITE_PHOTO_RULE}`,
        undo: 'Earlier versions are on the website: Business → the page → website history.',
      }
    },
  },
]

export const TOOL_BY_NAME = new Map(TOOLS.map(t => [t.name, t]))

/** Who's calling, as far as tool listing cares. */
export interface ListingCtx {
  scopes: readonly string[]
  grantedProfileIds: readonly string[]
  isAdmin: boolean
  /** Omitted: signed in when they hold a scope or are an admin. */
  signedIn?: boolean
  /** Connected app (`chatgpt`, `claude`, …). ChatGPT gets a shorter list (budget.ts). */
  app?: string | null
}

/** The same listing buildMcpServer and tools/list use. */
export function listingFrom(ctx: { scopes?: readonly string[] | null; grantedProfileIds?: readonly string[] | null; isAdmin?: boolean; oauthGrantId?: string | null }, app?: string | null): ListingCtx {
  return { scopes: ctx.scopes ?? [], grantedProfileIds: ctx.grantedProfileIds ?? [], isAdmin: !!ctx.isAdmin, signedIn: !!ctx.oauthGrantId, app: app ?? null }
}

/** The tools this caller may see: every scope held; business tools need a granted profile (or admin). */
export function visibleTools(c: ListingCtx): ToolDef[] {
  const signedIn = c.signedIn ?? (c.scopes.length > 0 || c.isAdmin)
  const allowed = TOOLS.filter((tool) => {
    if (tool.anyAuth && !signedIn) return false
    if (!tool.scopes.every(s => s === 'admin' ? c.isAdmin : hasScope(c.scopes, s))) return false
    if (tool.business && !c.isAdmin && !c.grantedProfileIds.length) return false
    return true
  })
  return c.app === 'chatgpt' ? fitChatgptTools(allowed) : allowed
}
