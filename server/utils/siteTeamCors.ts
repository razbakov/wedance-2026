import { defineEventHandler, getHeader, handleCors } from 'h3'

/**
 * The preview bar on sites.wedance.vip asks, with the visitor's WeDance
 * session cookie, whether they can publish. That cookie is same-site
 * (*.wedance.vip) and SameSite=Lax, so the browser sends it on this request.
 * Credentials need a specific origin, not *.
 */
export const SITE_TEAM_PATH = /^\/api\/profiles\/[^/]+\/site-(editor|publish)(\?|$)/

/** The hosted site, and a local copy of it. */
export function allowedSiteOrigin(origin: string | undefined | null): boolean {
  if (!origin) return false
  if (origin === 'https://sites.wedance.vip') return true
  return /^http:\/\/(localhost|127\.0\.0\.1):\d+$/.test(origin)
}

/** Owner or editor. A moderator runs the door, not the website. Admins too. */
export function canPublishSite(role: string | null | undefined, isAdmin: boolean): boolean {
  return isAdmin || role === 'owner' || role === 'editor'
}

export const siteTeamCors = defineEventHandler((event) => {
  if (!SITE_TEAM_PATH.test(event.path)) return
  if (handleCors(event, {
    origin: (origin) => allowedSiteOrigin(origin),
    methods: ['GET', 'POST', 'OPTIONS'],
    credentials: true,
  })) return null
})
