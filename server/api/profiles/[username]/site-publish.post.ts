import { createError, getHeader, getRouterParam, setResponseHeader } from 'h3'
import { eq } from 'drizzle-orm'
import { useDb } from '../../../utils/db'
import { profileSites, profiles } from '../../../database/schema'
import { profileByHandle } from '../../../utils/profileFeed'
import { membershipOf } from '../../../utils/profileAccess'
import { publishSite } from '../../../utils/siteVersions'
import { allowedSiteOrigin, canPublishSite } from '../../../utils/siteTeamCors'
import { webDancer } from '../../../utils/webSession'
import { profileGroup, trackServer } from '../../../utils/posthog'
import type { ProfileSite } from '../../../../shared/types/profileSite'

/**
 * Publish the working copy from the preview bar. The preview token is not
 * enough: the visitor's WeDance session has to be an owner or an editor.
 * Origin has to be the hosted site, so another site on wedance.vip cannot
 * post with the cookie.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'private, no-store')
  if (!allowedSiteOrigin(getHeader(event, 'origin'))) {
    throw createError({ statusCode: 403, statusMessage: 'Publish this from the site preview.' })
  }
  const dancer = await webDancer(event)
  if (!dancer) throw createError({ statusCode: 401, statusMessage: 'Sign in on WeDance to publish.' })
  const db = useDb()
  const profile = await profileByHandle(db, String(getRouterParam(event, 'username') ?? ''))
  if (!profile) throw createError({ statusCode: 404, statusMessage: 'Profile not found' })
  if (!dancer.isAdmin) {
    const member = await membershipOf(db, profile.id, dancer.dancerId)
    if (!canPublishSite(member?.role, false)) throw createError({ statusCode: 403, statusMessage: 'Only an owner or an editor can publish this website.' })
  }
  const r = await publishSite({ db, dancerId: dancer.dancerId }, profile.id)
  if (!r.unchanged) {
    const [row] = await db.select({ content: profileSites.content, type: profiles.type }).from(profileSites)
      .innerJoin(profiles, eq(profiles.id, profileSites.profileId))
      .where(eq(profileSites.profileId, profile.id))
    const site = row?.content as ProfileSite | undefined
    trackServer({ dancerId: dancer.dancerId }, 'site_saved', {
      profile: profile.username, profile_type: row?.type ?? null, first_save: false,
      sections: site?.sections?.length ?? 0, locales: site?.locales?.length ?? 0, restored: false,
      ...profileGroup(profile.username),
    })
  }
  return { published: true, unchanged: r.unchanged }
})
