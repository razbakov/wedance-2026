/**
 * Who sees a profile's website on the public site API: everyone when a
 * version is published; while nothing is published, only someone with a
 * preview link signed for this profile (businessSite.previewLink, valid 7
 * days). A valid preview link shows the working copy, even when a version
 * is already live.
 */
import type { ProfileSite } from '../../shared/types/profileSite'
import { SITE_PREVIEW_PURPOSE, SITE_PREVIEW_TTL_S } from '../../shared/utils/hostedSite'
import { signPayload, verifyPayload } from '../oauth/crypto'

export function sitePreviewToken(profileId: string, now = Date.now()) {
  return signPayload(SITE_PREVIEW_PURPOSE, { p: profileId }, SITE_PREVIEW_TTL_S, now)
}

/** visible: answer with the site; preview: it's a valid preview link (never cache, don't index). */
export function siteAccess(published: boolean, profileId: string, token: string | null | undefined, now = Date.now()) {
  const preview = !!token && verifyPayload<{ p: string }>(SITE_PREVIEW_PURPOSE, token, now)?.p === profileId
  return { visible: published || preview, preview }
}

/** The copy this request renders. A preview is the working copy; everyone else gets the published one. */
export function contentToServe(draft: ProfileSite, published: ProfileSite | null, access: { visible: boolean; preview: boolean }): ProfileSite | null {
  if (!access.visible) return null
  if (access.preview) return draft
  return published
}
