import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import { eq, inArray } from 'drizzle-orm'
import * as schema from '../../database/schema'
import { appRouter } from '..'
import type { ProfileSite } from '../../../shared/types/profileSite'

// Website version history (0062) against a real Postgres (local only):
//   DATABASE_URL=postgresql://dev:dev@localhost:5441/wedance NEON_FETCH_ENDPOINT=http://localhost:4444/sql bunx vitest run server/trpc/routers/businessSite.db.test.ts
const DATABASE_URL = process.env.DATABASE_URL
const db: any = DATABASE_URL ? drizzle(neon(DATABASE_URL), { schema }) : null

vi.stubGlobal('useRuntimeConfig', () => ({ siteUrl: 'http://localhost:3000', resendApiKey: '' }))

const tag = `site${Date.now()}`
const ids = {} as Record<'owner' | 'stranger', string>
const pages = {} as Record<'mine' | 'other', { id: string; username: string }>
const web = (dancerId: string, extra: Record<string, unknown> = {}) => appRouter.createCaller({ db, dancerId, isAdmin: false, origin: 'https://wedance.test', ...extra } as any)

const v1: ProfileSite = { locales: ['en', 'de'], sections: [{ id: 'hero', kind: 'hero', title: { en: 'Dance with us', de: 'Tanz mit uns' } }] }
const v2: ProfileSite = { ...v1, sections: [{ id: 'hero', kind: 'hero', title: { en: 'Dance with us!', de: 'Tanz mit uns' } }, { id: 'faq', kind: 'faq', title: { en: 'Questions' } }] }

describe.skipIf(!DATABASE_URL)('website version history (DB)', () => {
  beforeAll(async () => {
    const rows = await db.insert(schema.dancers).values([
      { email: `${tag}-owner@test.local`, name: 'Owner' },
      { email: `${tag}-stranger@test.local`, name: 'Stranger' },
    ]).returning({ id: schema.dancers.id })
    ;[ids.owner, ids.stranger] = rows.map((r: any) => r.id)
    const mk = async (dancer: string, name: string) => {
      const { username } = await web(dancer).business.create({ type: 'organizer', name, city: 'Munich' })
      const [p] = await db.select({ id: schema.profiles.id }).from(schema.profiles).where(eq(schema.profiles.username, username))
      return { id: p.id, username }
    }
    pages.mine = await mk(ids.owner, `Salsa School ${tag}`)
    pages.other = await mk(ids.stranger, `Other School ${tag}`)
  })

  afterAll(async () => {
    if (!db) return
    await db.delete(schema.profiles).where(inArray(schema.profiles.id, [pages.mine?.id, pages.other?.id].filter(Boolean)))
    await db.delete(schema.dancers).where(inArray(schema.dancers.id, Object.values(ids)))
  })

  it('every save is a version with who, from where and what changed; a no-op save adds none', async () => {
    const owner = web(ids.owner)
    const first = await owner.businessSite.save({ username: pages.mine.username, site: v1 })
    expect(first.summary).toEqual(['Created the site'])
    // An AI app over MCP: same procedure, OAuth context.
    const mcp = web(ids.owner, { oauthGrantId: '00000000-0000-4000-8000-000000000001', oauthClientId: 'https://chatgpt.com/oauth/client.json', scopes: ['business:publish'], grantedProfileIds: [pages.mine.id] })
    const second = await mcp.businessSite.save({ username: pages.mine.username, site: v2 })
    expect(second.summary).toEqual(['Added Questions “Questions”', 'Changed Hero “Dance with us!”: title (en)'])
    expect((await owner.businessSite.save({ username: pages.mine.username, site: v2 })).unchanged).toBe(true)

    const h = await owner.businessSite.history({ username: pages.mine.username })
    expect(h.versions.map(v => [v.via, v.clientApp, v.by?.name, v.live, v.draft])).toEqual([['mcp', 'chatgpt', 'Owner', false, true], ['web', null, 'Owner', false, false]])
    const got = await owner.businessSite.get({ username: pages.mine.username })
    expect(got.published).toBe(false)
    expect(got.unpublishedChanges).toBe(true)
  })

  it('restore makes an old version the draft, which can be undone too', async () => {
    const owner = web(ids.owner)
    const [, oldest] = (await owner.businessSite.history({ username: pages.mine.username })).versions
    const r = await owner.businessSite.restore({ username: pages.mine.username, id: oldest!.id })
    expect(r.restoredFrom).toBe(oldest!.id)
    expect(r.summary[0]).toBe('Restored an earlier version')
    expect((await owner.businessSite.get({ username: pages.mine.username })).site).toEqual(v1)

    const h = (await owner.businessSite.history({ username: pages.mine.username })).versions
    expect(h).toHaveLength(3)
    expect(h[0]!.restoredFrom).toBe(oldest!.id)
    // Undo the restore: back to the AI app's version.
    await owner.businessSite.restore({ username: pages.mine.username, id: h[1]!.id })
    expect((await owner.businessSite.get({ username: pages.mine.username })).site).toEqual(v2)
  })

  it('publish shows the current draft; a later save stays a draft until the next publish', async () => {
    const owner = web(ids.owner)
    const pub = await owner.businessSite.publish({ username: pages.mine.username })
    expect(pub).toMatchObject({ published: true, unchanged: false, unpublishedChanges: false })
    const liveId = (await owner.businessSite.history({ username: pages.mine.username })).versions.find(v => v.live)!.id
    const v3: ProfileSite = { ...v2, sections: [...v2.sections, { id: 'cta', kind: 'cta', title: { en: 'Come' } }] }
    await owner.businessSite.save({ username: pages.mine.username, site: v3 })
    const after = await owner.businessSite.get({ username: pages.mine.username })
    expect(after.site).toEqual(v3)
    expect(after.published).toBe(true)
    expect(after.unpublishedChanges).toBe(true)
    const h = (await owner.businessSite.history({ username: pages.mine.username })).versions
    expect(h.find(v => v.live)!.id).toBe(liveId)
    expect(h[0]).toMatchObject({ draft: true, live: false })
    // Restoring the live copy changes the draft and leaves visitors on it.
    await owner.businessSite.restore({ username: pages.mine.username, id: liveId })
    const restored = await owner.businessSite.get({ username: pages.mine.username })
    expect(restored.site).toEqual(v2)
    expect(restored.published).toBe(true)
    expect(restored.unpublishedChanges).toBe(false)
    await owner.businessSite.unpublish({ username: pages.mine.username })
    expect((await owner.businessSite.get({ username: pages.mine.username })).published).toBe(false)
    await expect(web(ids.stranger).businessSite.publish({ username: pages.mine.username })).rejects.toThrow()
  })

  it('only the page’s team sees or restores its versions; another page’s version id is not found', async () => {
    const [v] = (await web(ids.owner).businessSite.history({ username: pages.mine.username })).versions
    await expect(web(ids.stranger).businessSite.history({ username: pages.mine.username })).rejects.toThrow()
    await expect(web(ids.stranger).businessSite.restore({ username: pages.mine.username, id: v!.id })).rejects.toThrow()
    await expect(web(ids.stranger).businessSite.restore({ username: pages.other.username, id: v!.id })).rejects.toMatchObject({ code: 'NOT_FOUND' })
  })
})
