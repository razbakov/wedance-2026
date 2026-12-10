/**
 * Saving a profile's website with its version history (RAZ-412, 0062). Every
 * save — the web editor, an AI app (MCP update_my_site), a restore — goes
 * through writeSite: it replaces the working copy and keeps the new content
 * as a version with who saved it, from where and what changed. Visitors keep
 * seeing published_version_id until publishSite points that at the working copy.
 */
import { and, desc, eq, notInArray } from 'drizzle-orm'
import { TRPCError } from '@trpc/server'
import { profileSites, profileSiteVersions } from '../database/schema'
import type { ProfileSite } from '../../shared/types/profileSite'
import { siteChangeSummary, stableJson, workingCopyDiffers } from '../../shared/utils/siteDiff'
import { mcpApp } from '../mcp/caller'

/** Versions kept per site; older ones are dropped on save. */
export const MAX_SITE_VERSIONS = 100

type Ctx = { db: any; dancerId: string | null; oauthGrantId?: string | null; oauthClientId?: string | null }

/** Where a save came from: the web editor, or an AI app over MCP (and which). */
export function saveSource(ctx: Pick<Ctx, 'oauthGrantId' | 'oauthClientId'>): { via: 'web' | 'mcp'; clientApp: string | null } {
  if (!ctx.oauthGrantId) return { via: 'web', clientApp: null }
  return { via: 'mcp', clientApp: ctx.oauthClientId ? mcpApp(null, ctx.oauthClientId) : null }
}

/**
 * Replace the working copy and keep it as a version. Visitors keep seeing
 * the published version. A save that changes nothing writes nothing.
 */
export async function writeSite(ctx: Ctx, profileId: string, site: ProfileSite, opts: { restoredFrom?: string } = {}) {
  const [row] = await ctx.db.select({ content: profileSites.content, updatedAt: profileSites.updatedAt }).from(profileSites).where(eq(profileSites.profileId, profileId))
  const before = (row?.content as ProfileSite | undefined) ?? null
  if (before && stableJson(before) === stableJson(site)) {
    return { updatedAt: row.updatedAt as Date, unchanged: true, firstSave: false, versionId: null as string | null, summary: [] as string[] }
  }
  const now = new Date()
  await ctx.db.insert(profileSites).values({ profileId, content: site, updatedAt: now, updatedBy: ctx.dancerId })
    .onConflictDoUpdate({ target: profileSites.profileId, set: { content: site, updatedAt: now, updatedBy: ctx.dancerId } })
  const summary = siteChangeSummary(before, site)
  if (opts.restoredFrom) summary.unshift('Restored an earlier version')
  const { via, clientApp } = saveSource(ctx)
  const [v] = await ctx.db.insert(profileSiteVersions).values({
    profileId, content: site, savedAt: now, savedBy: ctx.dancerId, via, clientApp, summary, restoredFrom: opts.restoredFrom ?? null,
  }).returning({ id: profileSiteVersions.id })
  await pruneVersions(ctx.db, profileId)
  return { updatedAt: now, unchanged: false, firstSave: !before, versionId: v?.id ?? null, summary }
}

async function pruneVersions(db: any, profileId: string) {
  const [site] = await db.select({ publishedVersionId: profileSites.publishedVersionId }).from(profileSites).where(eq(profileSites.profileId, profileId))
  const keep = await db.select({ id: profileSiteVersions.id }).from(profileSiteVersions)
    .where(eq(profileSiteVersions.profileId, profileId)).orderBy(desc(profileSiteVersions.savedAt)).limit(MAX_SITE_VERSIONS)
  if (keep.length < MAX_SITE_VERSIONS) return
  const ids = keep.map((k: any) => k.id as string)
  // The live copy can be older than the last 100 saves. Dropping it would take the site offline.
  if (site?.publishedVersionId && !ids.includes(site.publishedVersionId)) ids.push(site.publishedVersionId)
  await db.delete(profileSiteVersions).where(and(
    eq(profileSiteVersions.profileId, profileId),
    notInArray(profileSiteVersions.id, ids),
  ))
}

/** Whether visitors have a copy, and whether the working copy is ahead of it. */
export async function sitePublishState(db: any, profileId: string) {
  const [row] = await db.select({ content: profileSites.content, publishedVersionId: profileSites.publishedVersionId }).from(profileSites).where(eq(profileSites.profileId, profileId))
  if (!row) return { exists: false, published: false, unpublishedChanges: false, publishedVersionId: null as string | null }
  const published = row.publishedVersionId ? await siteVersion(db, profileId, row.publishedVersionId) : null
  const live = !!published
  return {
    exists: true,
    published: live,
    unpublishedChanges: workingCopyDiffers(row.content as ProfileSite, live ? published.content as ProfileSite : null),
    publishedVersionId: live ? row.publishedVersionId as string : null,
  }
}

/** The newest history row whose content is this working copy, or null. */
async function versionMatching(db: any, profileId: string, site: ProfileSite) {
  const [latest] = await db.select({ id: profileSiteVersions.id, content: profileSiteVersions.content }).from(profileSiteVersions)
    .where(eq(profileSiteVersions.profileId, profileId)).orderBy(desc(profileSiteVersions.savedAt)).limit(1)
  if (latest && stableJson(latest.content) === stableJson(site)) return latest.id as string
  return null
}

/** Point visitors at the current working copy. Saves it first when it is not a version yet. */
export async function publishSite(ctx: Ctx, profileId: string) {
  const [row] = await ctx.db.select().from(profileSites).where(eq(profileSites.profileId, profileId))
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'This profile has no website yet.' })
  const site = row.content as ProfileSite
  let versionId = await versionMatching(ctx.db, profileId, site)
  if (!versionId) {
    const wrote = await writeSite(ctx, profileId, site)
    versionId = wrote.versionId
  }
  // The working copy was already stored and no history row matches it.
  if (!versionId) {
    const now = new Date()
    const { via, clientApp } = saveSource(ctx)
    const [v] = await ctx.db.insert(profileSiteVersions).values({
      profileId, content: site, savedAt: now, savedBy: ctx.dancerId, via, clientApp, summary: ['Published'],
    }).returning({ id: profileSiteVersions.id })
    versionId = v?.id ?? null
  }
  if (!versionId) throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Couldn’t publish this website.' })
  if (row.publishedVersionId === versionId) return { published: true, unchanged: true, versionId, unpublishedChanges: false }
  await ctx.db.update(profileSites).set({ publishedVersionId: versionId }).where(eq(profileSites.profileId, profileId))
  return { published: true, unchanged: false, versionId, unpublishedChanges: false }
}

/** Take the public site offline. The working copy stays, so a preview link still shows it. */
export async function unpublishSite(ctx: Ctx, profileId: string) {
  const [row] = await ctx.db.select({ publishedVersionId: profileSites.publishedVersionId }).from(profileSites).where(eq(profileSites.profileId, profileId))
  if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'This profile has no website yet.' })
  if (!row.publishedVersionId) return { published: false, unchanged: true, unpublishedChanges: true }
  await ctx.db.update(profileSites).set({ publishedVersionId: null }).where(eq(profileSites.profileId, profileId))
  return { published: false, unchanged: false, unpublishedChanges: true }
}

/** One version of this profile's site (null when it isn't theirs). */
export async function siteVersion(db: any, profileId: string, id: string) {
  const [v] = await db.select().from(profileSiteVersions).where(and(eq(profileSiteVersions.id, id), eq(profileSiteVersions.profileId, profileId)))
  return v ?? null
}
