import { getRouterParam, setResponseHeader } from 'h3'
import { useDb } from '../../../utils/db'
import { profileByHandle } from '../../../utils/profileFeed'
import { membershipOf } from '../../../utils/profileAccess'
import { sitePublishState } from '../../../utils/siteVersions'
import { canPublishSite } from '../../../utils/siteTeamCors'
import { webDancer } from '../../../utils/webSession'

/**
 * Whether the visitor may publish this website from the preview bar.
 * Same answer for a stranger, a signed-out visitor and a moderator, so the
 * publish button stays hidden. The preview line itself is for everyone.
 * Never cached: it depends on the session cookie.
 */
export default defineEventHandler(async (event) => {
  setResponseHeader(event, 'cache-control', 'private, no-store')
  const dancer = await webDancer(event)
  if (!dancer) return { canPublish: false }
  const db = useDb()
  const profile = await profileByHandle(db, String(getRouterParam(event, 'username') ?? ''))
  if (!profile) return { canPublish: false }
  if (!dancer.isAdmin) {
    const member = await membershipOf(db, profile.id, dancer.dancerId)
    if (!canPublishSite(member?.role, false)) return { canPublish: false }
  }
  const state = await sitePublishState(db, profile.id)
  return {
    canPublish: true,
    published: state.published,
    unpublishedChanges: state.exists && state.unpublishedChanges,
  }
})
