import { eq } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { profileSites, profiles } from '../../../database/schema'
import { profileByHandle, profileFeedEvents, siteUrl } from '../../../utils/profileFeed'
import { resolveSite, type ProfileSite } from '../../../../shared/types/profileSite'
import { resolveTheme } from '../../../../shared/utils/siteThemes'
import { contentToServe, siteAccess } from '../../../utils/sitePreview'
import { siteVersion } from '../../../utils/siteVersions'
import { workingCopyDiffers } from '../../../../shared/utils/siteDiff'
import { absoluteSiteAssets } from '../../../../shared/utils/siteAssets'
import { sizedImage, IMG } from '../../../../shared/utils/image'
import { schedulePeople } from '../../../../shared/utils/scheduleColumn'

/**
 * A profile's website in one language (RAZ-412): its sections and words as
 * edited on WeDance (/business/network/<username>/website), plus the upcoming
 * events the page's "events" sections list. Visitors get the published
 * version. A preview link gets the working copy.
 *
 * Query: ?lang=de (falls back to the site's first language).
 */
export default defineEventHandler(async (event) => {
  const db = useDb()
  const profile = await profileByHandle(db, String(getRouterParam(event, 'username') ?? ''))
  if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  const [row] = await db.select({
    content: profileSites.content, updatedAt: profileSites.updatedAt, publishedVersionId: profileSites.publishedVersionId,
  }).from(profileSites).where(eq(profileSites.profileId, profile.id))
  if (!row) throw createError({ statusCode: 404, statusMessage: 'This profile has no website on WeDance yet' })
  // A draft shows only with a preview link from its team (businessSite.previewLink).
  // The link shows the working copy. Everyone else gets the published history row.
  const access = siteAccess(!!row.publishedVersionId, profile.id, String(getQuery(event).preview || ''))
  if (!access.visible) throw createError({ statusCode: 404, statusMessage: 'This website isn’t published yet' })
  const publishedRow = row.publishedVersionId ? await siteVersion(db, profile.id, row.publishedVersionId) : null
  const content = contentToServe(row.content as ProfileSite, (publishedRow?.content as ProfileSite | undefined) ?? null, access)
  if (!content) throw createError({ statusCode: 404, statusMessage: 'This website isn’t published yet' })
  const updatedAt = access.preview || !publishedRow ? row.updatedAt : publishedRow.savedAt

  // The site's own files (/images/x.jpg) as full URLs on its domain, so a hosted copy shows them too.
  const site = absoluteSiteAssets(resolveSite(content, String(getQuery(event).lang || '')), content.domain)
  // For the site's header and footer, and for the schedule's people column (RAZ-1094).
  const [extra] = await db.select({
    city: profiles.city, photo: profiles.photo, socials: profiles.socials, type: profiles.type, roles: profiles.roles,
  }).from(profiles).where(eq(profiles.id, profile.id))
  const days = Math.max(35, ...site.sections.filter(s => s.kind === 'events').map(s => s.days ?? 35))
  setResponseHeaders(event, {
    'access-control-allow-origin': '*',
    // Short, so an edit shows within a minute; the CDN serves it in between. A preview is never cached.
    'cache-control': access.preview ? 'private, no-store' : 'public, max-age=60, s-maxage=60, stale-while-revalidate=600',
  })
  return {
    profile: {
      username: profile.username,
      name: profile.name,
      url: `${siteUrl()}/@${profile.username}`,
      city: extra?.city ?? null,
      photo: sizedImage(extra?.photo, IMG.card) ?? null,
      socials: ((extra?.socials ?? []) as { platform: string; url: string }[]).filter(x => /^https?:\/\//i.test(x?.url ?? '')),
      /** venue | artist | organizer | promoter. The schedule table picks its people column from this (RAZ-1094). */
      type: extra?.type ?? null,
      roles: extra?.roles ?? [],
      /** teacher (a school), artist (an artist, band or orchestra), or with (anything else). */
      schedulePeople: schedulePeople({ type: extra?.type, roles: extra?.roles }),
    },
    ...site,
    updatedAt,
    events: await profileFeedEvents(db, profile, days),
    /** The look of a WeDance-hosted site; absent for hand-built ones (they keep their own). */
    theme: resolveTheme(content.theme),
    published: !!row.publishedVersionId,
    /** This answer is a preview of the working copy (don't index it). */
    preview: access.preview || undefined,
    /**
     * The working copy is ahead of the live version. Only on a preview, so the
     * public page doesn't advertise a draft. Anyone with the link can see the
     * draft itself.
     */
    unpublishedChanges: access.preview
      ? workingCopyDiffers(row.content as ProfileSite, (publishedRow?.content as ProfileSite | undefined) ?? null)
      : undefined,
    /** Where the site's sign-up form posts. */
    contactsUrl: `${siteUrl()}/api/profiles/${profile.username}/contacts`,
  }
})
