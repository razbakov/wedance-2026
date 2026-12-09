import { appRouter } from '../trpc'
import type { Context } from '../trpc/context'
import { hasScope } from '../oauth/config'
import { isPublished, type ProfileSite } from '../../shared/types/profileSite'
import { hostedSiteUrl } from '../../shared/utils/hostedSite'
import { SITE_PHOTO_RULE } from './siteWidget'

/**
 * Who this connection is, written into the MCP instructions when the app
 * connects. ChatGPT reads those instructions once and does not call `me`
 * on its own, so the account has to be here already.
 */
export type SessionSite = {
  published: boolean
  address: string
  domain: string | null
  /** The page has a site, but reading it failed. */
  unreadable?: boolean
}

export type SessionPage = {
  name: string
  handle: string
  type: string
  /** null = this page has no website on WeDance yet. */
  site: SessionSite | null
}

export type SessionAccount = {
  name: string
  handle: string | null
  /** False when this connection is not allowed to see business pages. */
  pagesKnown: boolean
  pages: SessionPage[]
}

type SessionReader = {
  auth: { me: () => Promise<{ name: string; username: string | null } | null> }
  business: { myProfiles: () => Promise<{ managed: { username: string; name: string; type: string; hasSite?: boolean; siteDomain?: string | null }[] }> }
  businessSite: { get: (input: { username: string }) => Promise<{ exists: boolean; site: Pick<ProfileSite, 'published' | 'domain'>; hostedUrl: string }> }
}

const plain = (value: string, max = 120) => value.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max)

function websiteOf(page: SessionPage): string {
  const handle = plain(page.handle, 40)
  if (!page.site) return `@${handle}: none yet`
  if (page.site.unreadable) return `@${handle}: could not be read`
  const address = plain(page.site.address, 200)
  const domain = page.site.domain ? plain(page.site.domain, 200) : ''
  if (!page.site.published) return `@${handle}: draft. Its public address returns 404. get_my_site returns preview_url`
  return domain ? `@${handle}: published at ${domain} (also ${address})` : `@${handle}: published at ${address}`
}

/** Four lines. Names are the dancer's own words, so a line break in one cannot become a fifth line. */
export function sessionCard(account: SessionAccount, opts: { canEditSite: boolean }): string {
  const name = plain(account.name)
  const handle = account.handle ? plain(account.handle, 40) : ''
  const who = handle ? `${name} (@${handle})` : name
  const pages = !account.pagesKnown
    ? 'Pages: not included in this connection.'
    : account.pages.length
      ? `Pages: ${account.pages.map(p => `${plain(p.name)} (@${plain(p.handle, 40)}, ${plain(p.type, 40)})`).join('; ')}.`
      : 'Pages: none on this connection.'
  const website = !account.pagesKnown
    ? 'Website: not included in this connection.'
    : account.pages.length
      ? `Website: ${account.pages.map(websiteOf).join('; ')}.`
      : 'Website: none on this connection.'
  const how = opts.canEditSite
    ? `A website is sections on that page (texts, images, look), edited with get_my_site and update_my_site. update_my_site with start builds the first draft in one save. A draft opens at preview_url from get_my_site. ${SITE_PHOTO_RULE} It is not a codebase, a template, or a GitHub project.`
    : `A website is sections on that page (texts, images, look). ${SITE_PHOTO_RULE} It is not a codebase, a template, or a GitHub project. This connection cannot edit it. Send them to the page editor on WeDance.`
  return [
    `Signed in as ${who}. This is the account; do not look them up with find_pages.`,
    pages,
    website,
    how,
  ].join('\n')
}

/** The dancer and the pages this connection may act for. Null when the account cannot be read — the connection still works. */
export async function loadSessionAccount(ctx: Context, reader?: SessionReader): Promise<SessionAccount | null> {
  if (!ctx.dancerId) return null
  const api = reader ?? (appRouter.createCaller(ctx) as unknown as SessionReader)
  let me: { name: string; username: string | null } | null
  try {
    me = await api.auth.me()
  } catch (e) {
    console.warn('[mcp] session card skipped', (e as Error)?.message)
    return null
  }
  if (!me?.name) return null

  const account: SessionAccount = { name: me.name, handle: me.username ?? null, pagesKnown: hasScope(ctx.scopes, 'business:read'), pages: [] }
  if (!account.pagesKnown) return account
  try {
    const managed = (await api.business.myProfiles()).managed ?? []
    for (const p of managed) {
      let site: SessionSite | null = null
      if (p.hasSite) {
        try {
          const got = await api.businessSite.get({ username: p.username })
          if (got.exists) {
            site = {
              published: isPublished(got.site),
              address: got.hostedUrl || hostedSiteUrl(p.username),
              domain: got.site.domain || p.siteDomain || null,
            }
          }
        } catch (e) {
          console.warn('[mcp] session card site skipped', p.username, (e as Error)?.message)
          site = { published: false, address: hostedSiteUrl(p.username), domain: p.siteDomain || null, unreadable: true }
        }
      }
      account.pages.push({ name: p.name, handle: p.username, type: p.type, site })
    }
  } catch (e) {
    console.warn('[mcp] session card pages skipped', (e as Error)?.message)
    account.pagesKnown = false
    account.pages = []
  }
  return account
}
