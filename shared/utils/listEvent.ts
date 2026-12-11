/**
 * Listing a night that isn't on WeDance yet (RAZ-1079). A signed-in dancer
 * names the organiser, the venue and the doors. These rules decide whether
 * that night is already listed, might be, or can go up — before anything is
 * written.
 */

export type ListedNight = {
  id: string
  name: string | null
  date: string
  startTime: string | null
  organizerUsername: string | null
  organizerName: string | null
  venueUsername: string | null
  venueName: string | null
}

export type ListingQuery = {
  date: string
  startTime: string
  organizer: string
  venue: string
  /** Page already resolved from the name. Matches that page even when the words differ. */
  organizerUsername?: string | null
  venueUsername?: string | null
  listAnyway?: boolean
}

export type ListingPlan =
  | { status: 'already'; event: ListedNight }
  | { status: 'possible'; events: ListedNight[] }
  | { status: 'ready' }

/** Doors a few hours apart are the same night. A matinee and an evening are not. */
const SAME_NIGHT_MINUTES = 180

const fold = (s: string) => s
  .toLowerCase()
  .normalize('NFKD')
  .replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]+/g, ' ')
  .trim()

const tokens = (s: string) => fold(s).split(' ').filter(w => w.length >= 2)

/**
 * Same place or person. Equal names, or the shorter one is how the longer
 * one starts ("La Casita" / "La Casita Latin Club"). A shared word in the
 * middle ("Band" inside "Other Band") is a different name.
 */
export function placesMatch(a: string, b: string): boolean {
  const x = tokens(a)
  const y = tokens(b)
  if (!x.length || !y.length) return false
  if (x.join(' ') === y.join(' ')) return true
  const [short, long] = x.length <= y.length ? [x, y] : [y, x]
  if (short.length >= long.length) return false
  const prefix = long.slice(0, short.length).join(' ') === short.join(' ')
  if (!prefix) return false
  return short.length >= 2 || short[0]!.length >= 6
}

function minutesOf(hhmm: string | null | undefined): number | null {
  const m = /^(\d{2}):(\d{2})$/.exec(hhmm ?? '')
  if (!m) return null
  const h = Number(m[1])
  const min = Number(m[2])
  if (h > 23 || min > 59) return null
  return h * 60 + min
}

function handleOf(raw: string): string {
  return raw.trim().replace(/^@/, '').toLowerCase()
}

function creditMatch(raw: string, username: string | null, name: string | null, resolved?: string | null): boolean {
  const handle = handleOf(raw)
  if (resolved && username && resolved.toLowerCase() === username.toLowerCase()) return true
  if (username && username.toLowerCase() === handle) return true
  if (name && placesMatch(raw, name)) return true
  if (username && placesMatch(raw, username.replace(/[-_.]/g, ' '))) return true
  return false
}

function sameNight(a: string, b: string | null): boolean {
  const left = minutesOf(a)
  const right = minutesOf(b)
  if (left == null || right == null) return true
  const delta = Math.abs(left - right)
  return Math.min(delta, 24 * 60 - delta) <= SAME_NIGHT_MINUTES
}

/** What to do with a night, given the events already listed that day in the city. */
export function planListing(query: ListingQuery, candidates: ListedNight[]): ListingPlan {
  const scored = candidates.map(event => {
    const organizer = creditMatch(query.organizer, event.organizerUsername, event.organizerName, query.organizerUsername)
    const venue = creditMatch(query.venue, event.venueUsername, event.venueName, query.venueUsername)
    return { event, organizer, venue, close: sameNight(query.startTime, event.startTime) }
  })
  const exact = scored.find(s => s.organizer && s.venue && s.close)
  if (exact) return { status: 'already', event: exact.event }
  const possible = scored.filter(s => s.organizer || s.venue).map(s => s.event)
  if (possible.length && !query.listAnyway) return { status: 'possible', events: possible }
  return { status: 'ready' }
}

/** The public title: what they typed, else the organiser. */
export function listingTitle(input: { name?: string | null; organizer: string }): string {
  const name = input.name?.trim()
  if (name) return name.slice(0, 160)
  return input.organizer.trim().replace(/^@/, '').slice(0, 160)
}

const DAY = 86_400_000

/** A date a dancer may list: the last two weeks through the next year. */
export function listingDateError(date: string, now = new Date()): string | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return 'Pick a date.'
  const day = new Date(`${date}T12:00:00Z`).getTime()
  if (Number.isNaN(day)) return 'Pick a date.'
  const today = new Date(now.toISOString().slice(0, 10) + 'T12:00:00Z').getTime()
  if (day < today - 14 * DAY) return 'That night is over. List an event from the last two weeks, or a later one.'
  if (day > today + 366 * DAY) return 'Pick a date in the next year.'
  return null
}
