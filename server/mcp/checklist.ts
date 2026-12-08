import type { EventGap } from '../../shared/utils/eventChecklist'
import { countsAsFestival } from '../../shared/utils/entryWord'
import { hasArtist } from '../../shared/utils/programme'

/**
 * What an event still needs before it's worth showing, as next steps for an
 * assistant: each item names the tool that fixes it. Built from the editor's
 * own checklist (businessEvents.get → gaps) plus what only matters to a setup
 * run: the venue as a WeDance page, programme items without an artist, the
 * flyer and the description.
 */

/** `detail` carries user-written text (a venue name, item titles); it's wrapped as untrusted in tool results, so `item` stays fixed wording. */
export interface SetupItem { item: string; tool: string; hint: string; detail?: string }

export interface ChecklistEvent {
  id: string
  venueUsername?: string | null
  venueName?: string | null
  description?: string | null
  type?: string | null
  isFestival?: boolean | null
  /** Drafted when the content plan is more than the bare announcement. Festivals are asked for this instead of one flyer. */
  contentPlan?: { drafted: boolean } | null
  gaps?: EventGap[]
  flyer?: { ready: number; painting: number; kept: boolean; latestUrl?: string | null } | null
}
export interface ChecklistSession { title: string; type?: string | null; artist?: string | null; with?: string[] }

export function setupChecklist(e: ChecklistEvent, programme: ChecklistSession[], editorUrl: string): SetupItem[] {
  const gaps = new Map((e.gaps ?? []).map(g => [g.key, g]))
  const out: SetupItem[] = []

  if (!e.venueUsername) {
    out.push({
      item: e.venueName ? 'Venue is not a WeDance page' : 'No venue',
      ...(e.venueName ? { detail: e.venueName } : {}),
      tool: 'update_event venue_name / venue_address / venue_handle',
      hint: 'Pass the venue name and address (WeDance finds or adds the page), or a venue_handle.',
    })
  }
  if (gaps.has('lineup')) {
    out.push({
      item: 'No line-up',
      tool: 'update_event artists',
      hint: 'Pass artists as @handles, names, or Instagram profile links. If you find no names, ask the user who performs: don’t leave it empty silently.',
    })
  }
  // Doors open names nobody. A break is not its own type, so it is still asked when saved as something else.
  const bare = programme.filter(s => hasArtist(s.type) && !s.artist && !(s.with ?? []).length)
  if (programme.length && bare.length) {
    out.push({
      item: 'Programme items without an artist',
      detail: `${bare.map(s => `“${s.title}”`).slice(0, 6).join(', ')}${bare.length > 6 ? ` +${bare.length - 6}` : ''}`,
      tool: 'update_event programme (artist / with)',
      hint: 'Put the handle of who teaches, plays or performs on each such item; doors or breaks can stay empty. Pass the whole programme, keeping item ids.',
    })
  }
  const festival = countsAsFestival(e)
  const f = e.flyer
  if (festival && !e.contentPlan?.drafted) {
    out.push({
      item: 'No content plan yet',
      tool: 'plan_posts',
      hint: 'A festival is a series of posts — announcement, one per artist, the programme, passes — not one flyer listing every workshop. plan_posts drafts them. Paint a post with make_flyer and its post_id only when that picture is wanted.',
    })
  } else if (!festival && f && !f.kept && !f.ready) {
    out.push(f.painting
      ? { item: 'Flyer is still painting', tool: 'make_flyer', hint: 'Call make_flyer again with the batch_id, then show the flyer to the user.' }
      : { item: 'No flyer yet', tool: 'make_flyer', hint: 'Fill venue and line-up first (the flyer uses them), then make_flyer and show it to the user.' })
  }
  if (gaps.has('ticket')) {
    out.push({ item: 'No ticket or registration link', tool: 'update_event ticket_url / price', hint: 'Set ticket_url to the ticket or sign-up form link from the announcement; if it’s free, say so in price.' })
  }
  if (gaps.has('cover')) {
    out.push({
      item: 'No cover image',
      tool: 'update_event cover',
      hint: f?.latestUrl
        ? `Use the flyer as cover: ${f.latestUrl}`
        : festival
          ? 'Use an image URL from the user, or a picture from the content plan once a post is painted.'
          : 'Use the flyer image once it’s ready, or an image URL from the user.',
    })
  }
  if (!(e.description ?? '').trim()) {
    out.push({ item: 'No description', tool: 'update_event description', hint: 'A few lines from the announcement: what the night is, who it’s for, what to bring.' })
  }
  for (const key of ['artistInstagram', 'artistPhoto'] as const) {
    const g = gaps.get(key)
    if (g) out.push({ item: key === 'artistInstagram' ? 'Artists without Instagram' : 'Artists without a photo', detail: (g.handles ?? []).map(h => '@' + h).join(', '), tool: 'web editor', hint: `Add it in the editor (${editorUrl}); the flyer pictures artists that have a photo.` })
  }
  return out
}

/** The line a write returns after the checklist. */
export function setupNext(missing: SetupItem[], festival = false): string {
  const show = festival || missing.some(m => m.item === 'No content plan yet') ? 'the content plan' : 'the flyer'
  return missing.length
    ? `It is a draft. Work through "missing" in order without waiting to be asked, then show the user the event (my_events with the event id) and ${show}. Call publish_event only when the user says so.`
    : `It is a draft with everything in place. Show it to the user (my_events with the event id, ${show}) and call publish_event only when they say so.`
}
