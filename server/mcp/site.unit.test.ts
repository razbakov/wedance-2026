import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { ProfileSite } from '../../shared/types/profileSite'
import { applySitePatch, artistSite, mergeL10n, siteChanges, SitePatchError } from './site'
import { profileSiteSchema } from '../../shared/types/profileSite'
import { TOOLS } from './tools'
import { dataText, ok, quoteUntrusted } from './format'
import { SITE_PHOTO_RULE, SITE_WIDGET_URI, siteWidgetHtml } from './siteWidget'

const site = (): ProfileSite => ({
  domain: 'https://salsaschool.example',
  locales: ['en', 'de'],
  seo: { title: { en: 'Salsa School', de: 'Salsa School' } },
  sections: [
    { id: 'hero', kind: 'hero', title: { en: 'Dance with us', de: 'Tanz mit uns' }, image: 'https://img/hero.jpg', buttons: [{ label: { en: 'Join' }, url: '#signup' }] },
    { id: 'about', kind: 'text', title: { en: 'About us' }, body: { en: 'We teach.' } },
    { id: 'events', kind: 'events', title: { en: 'Classes' } },
  ],
})

describe('mergeL10n', () => {
  it('changes one language, keeps the others, "" removes one', () => {
    expect(mergeL10n({ en: 'A', de: 'B' }, { en: 'A2' })).toEqual({ en: 'A2', de: 'B' })
    expect(mergeL10n({ en: 'A', de: 'B' }, { de: '' })).toEqual({ en: 'A' })
    expect(mergeL10n({ en: 'A' }, { en: '' })).toBeUndefined()
    expect(mergeL10n({ en: 'A' }, undefined)).toEqual({ en: 'A' })
  })
})

describe('applySitePatch', () => {
  it('changes an English title and keeps the German one and the other fields', () => {
    const next = applySitePatch(site(), { sections: [{ id: 'hero', title: { en: 'Dance like a god' } }] })
    expect(next.sections[0]).toEqual({ ...site().sections[0], title: { en: 'Dance like a god', de: 'Tanz mit uns' } })
    expect(next.sections.slice(1)).toEqual(site().sections.slice(1))
  })

  it('adds a section at a position, with an id, and gives new items ids', () => {
    const next = applySitePatch(site(), { sections: [{ kind: 'faq', position: 1, title: { en: 'Questions' }, items: [{ id: '', title: { en: 'Partner needed?' }, body: { en: 'No.' } }] }] })
    expect(next.sections.map(x => x.kind)).toEqual(['hero', 'faq', 'text', 'events'])
    expect(next.sections[1]!.id).toMatch(/\w+/)
    expect(next.sections[1]!.items![0]!.id).toMatch(/\w+/)
  })

  it('removes, hides and reorders', () => {
    const next = applySitePatch(site(), { remove_sections: ['about'], sections: [{ id: 'hero', hidden: true }], order: ['events'] })
    expect(next.sections.map(x => x.id)).toEqual(['events', 'hero'])
    expect(next.sections[1]!.hidden).toBe(true)
  })

  it('"" removes an image', () => {
    expect(applySitePatch(site(), { sections: [{ id: 'hero', image: '' }] }).sections[0]).not.toHaveProperty('image')
  })

  it('turns on an optional City field with its label, and can hide the promo code (RAZ-1093)', () => {
    const base = site()
    base.sections.push({ id: 'join', kind: 'signup', title: { en: 'Join' }, promoLabel: { en: 'Code', de: 'Code' } })
    const on = applySitePatch(base, { sections: [{ id: 'join', city: { label: { en: 'Your city' } }, hidePromo: true }] })
    expect(on.sections.find(s => s.id === 'join')).toMatchObject({
      city: { label: { en: 'Your city' } }, hidePromo: true, promoLabel: { en: 'Code', de: 'Code' }, title: { en: 'Join' },
    })
    const off = applySitePatch(on, { sections: [{ id: 'join', city: null, promoLabel: { de: '' } }] })
    const join = off.sections.find(s => s.id === 'join')!
    expect(join.city).toBeUndefined()
    expect(join.promoLabel).toEqual({ en: 'Code' })
    expect(join.hidePromo).toBe(true)
  })

  it('site-wide fields: domain gets https, SEO merges per language, welcome email', () => {
    const next = applySitePatch(site(), { domain: 'salsaschool.example.org', seo: { description: { en: 'Salsa in Munich' } }, welcome: { subject: { en: 'Welcome!' } } })
    expect(next.domain).toBe('https://salsaschool.example.org')
    expect(next.seo).toEqual({ title: { en: 'Salsa School', de: 'Salsa School' }, description: { en: 'Salsa in Munich' } })
    expect(next.welcome).toEqual({ subject: { en: 'Welcome!' } })
  })

  it('starts a site that has no content yet', () => {
    const next = applySitePatch({ locales: ['en'], sections: [] }, { sections: [{ kind: 'hero', title: { en: 'Hi' } }] })
    expect(next.sections).toHaveLength(1)
  })

  it('refuses unknown ids, a new section without kind, and invalid content', () => {
    expect(() => applySitePatch(site(), { sections: [{ id: 'nope', title: { en: 'x' } }] })).toThrow(SitePatchError)
    expect(() => applySitePatch(site(), { sections: [{ title: { en: 'x' } }] })).toThrow(/kind/)
    expect(() => applySitePatch(site(), { remove_sections: ['nope'] })).toThrow(SitePatchError)
    expect(() => applySitePatch(site(), { order: ['nope'] })).toThrow(SitePatchError)
    expect(() => applySitePatch(site(), { sections: [{ id: 'hero', anchor: 'Not Valid' }] })).toThrow(/Anchors/)
  })

  it('look, legal details and publishing: only the keys passed change, "" clears one', () => {
    const s0 = { ...site(), theme: { preset: 'tropical', accent: '#e11d48' }, legal: { name: 'Salsa School', email: 'hi@salsaschool.example' }, published: false }
    const next = applySitePatch(s0, { theme: { accent: '', font: 'montserrat' }, legal: { email: '', address: ' Hauptstr. 1, 80331 München ' }, published: true })
    expect(next.theme).toEqual({ preset: 'tropical', font: 'montserrat' })
    expect(next.legal).toEqual({ name: 'Salsa School', address: 'Hauptstr. 1, 80331 München' })
    expect(next.published).toBe(true)
  })

  it('never changes the site it was given', () => {
    const s = site()
    applySitePatch(s, { sections: [{ id: 'hero', title: { en: 'X' } }], remove_sections: ['about'] })
    expect(s).toEqual(site())
  })
})

describe('artistSite', () => {
  const dora = {
    username: 'dora_cubanmusic', name: 'Dora', type: 'artist' as const, city: 'Munich',
    bio: 'Pianist and singer from Havana.', photo: 'https://img/dora.jpg', styles: ['Cuban music'],
    languages: ['en', 'de', 'xx'], roles: ['performer'], eventTypes: ['wedding'],
    socials: [{ platform: 'instagram', url: 'https://instagram.com/dora_cubanmusic' }],
    videos: [{ url: 'https://youtu.be/abc' }],
  }

  it('builds the artist page from the profile, in the profile’s languages, and invents no biography', () => {
    const site = artistSite(dora)
    expect(profileSiteSchema.safeParse(site).success).toBe(true)
    expect(site.published).toBe(false)
    expect(site.locales).toEqual(['en', 'de'])
    expect(site.theme).toEqual({ preset: 'havana-wine', font: 'playfair' })
    expect(site.sections.map(s => s.kind)).toEqual(['hero', 'events', 'text', 'video', 'cards', 'signup', 'cta'])
    expect(site.sections[0]).toMatchObject({ title: { en: 'Dora', de: 'Dora' }, image: 'https://img/dora.jpg', body: { en: 'Munich · Cuban music' } })
    expect(site.sections[0]!.buttons!.map(b => b.url)).toEqual(['https://instagram.com/dora_cubanmusic', '#signup'])
    expect(site.sections[1]).toMatchObject({ kind: 'events', title: { en: 'Concerts' } })
    expect(site.sections[2]).toMatchObject({ kind: 'text', body: { en: 'Pianist and singer from Havana.' } })
    expect(site.sections[3]).toMatchObject({ kind: 'video', video: 'https://youtu.be/abc' })
    expect(site.sections[4]!.items!.map(i => i.title!.en)).toEqual(['Wedding'])
    expect(site.sections[5]).toMatchObject({ kind: 'signup', title: { en: 'Want Dora in your city?' }, hidePromo: true })
    expect(site.sections[6]!.buttons![0]!.url).toBe('https://instagram.com/dora_cubanmusic')
  })

  it('leaves out story, video, services and contact when the profile has none', () => {
    const site = artistSite({ username: 'ada', name: 'Ada', type: 'artist' })
    expect(site.sections.map(s => s.kind)).toEqual(['hero', 'events', 'signup'])
    expect(site.sections[0]).not.toHaveProperty('body')
    expect(site.sections[0]).not.toHaveProperty('image')
    expect(site.locales).toEqual(['en'])
  })

  it('names the events block for a teacher, a venue and an organiser', () => {
    expect(artistSite({ username: 't', name: 'T', type: 'organizer', roles: ['teacher'] }).sections[1]!.title).toEqual({ en: 'Classes' })
    expect(artistSite({ username: 'v', name: 'V', type: 'venue' }).sections[1]!.title).toEqual({ en: 'What’s on' })
    expect(artistSite({ username: 'o', name: 'O', type: 'organizer' }).sections[1]!.title).toEqual({ en: 'Events' })
    expect(artistSite({ username: 'o', name: 'O', type: 'organizer' }).theme).toEqual({ preset: 'night-gold', font: 'playfair' })
  })
})

describe('siteChanges (the preview)', () => {
  it('lists what changes: field from → to, added, removed, order', () => {
    const before = site()
    const after = applySitePatch(before, { sections: [{ id: 'hero', title: { en: 'New' } }, { kind: 'cta', title: { en: 'Join WhatsApp' } }], remove_sections: ['about'], order: ['events'] })
    const c = siteChanges(before, after)
    expect(c.changed).toEqual([{ id: 'hero', kind: 'hero', title: 'New', changes: { title: { from: { en: 'Dance with us', de: 'Tanz mit uns' }, to: { en: 'New', de: 'Tanz mit uns' } } } }])
    expect(c.added.map(x => x.kind)).toEqual(['cta'])
    expect(c.removed).toEqual([{ id: 'about', kind: 'text', title: 'About us' }])
    expect(c.reordered?.map(x => x.id)).toEqual(['events', 'hero', after.sections[2]!.id])
    expect(c.site).toEqual([])
  })
})

describe('MCP site tools', () => {
  const tool = (name: string) => TOOLS.find(t => t.name === name)!
  const args = (name: string, raw: Record<string, unknown>) => z.object(tool(name).input).parse(raw)
  function fake(stored: ProfileSite | null = site(), profile?: Record<string, unknown>) {
    const saved: any[] = []
    const businessSite = {
      get: async () => ({
        profile: { username: 'salsaschool', name: 'Salsa School' },
        site: stored ?? { locales: ['en'], sections: [], published: false },
        exists: !!stored, updatedAt: null, hostedUrl: 'https://sites.wedance.vip/salsaschool',
        published: !!stored && stored.published !== false,
        unpublishedChanges: false,
      }),
      save: async (i: any) => { saved.push(i); return { updatedAt: new Date('2026-11-05T12:00:00Z'), unchanged: false, versionId: 'v1', summary: ['Saved'] } },
      previewLink: async () => ({ previewUrl: 'https://sites.wedance.vip/salsaschool?preview=tok', url: 'https://sites.wedance.vip/salsaschool' }),
    }
    const business = {
      myProfiles: async () => ({ managed: [
        { username: 'salsaschool', name: 'Salsa School', type: 'organizer', role: 'owner', hasSite: true, siteDomain: 'https://salsaschool.example' },
        { username: 'other', name: 'Other', type: 'artist', role: 'owner', hasSite: false, siteDomain: null },
      ] }),
      get: async () => ({ username: 'salsaschool', name: 'Salsa School', type: 'artist', bio: 'We teach.', city: 'Munich', photo: 'https://img/hero.jpg', styles: ['Salsa'], roles: [], languages: ['en'], socials: [{ platform: 'instagram', url: 'https://instagram.com/salsaschool' }], videos: [], eventTypes: [], ...profile }),
    }
    return { saved, t: { caller: { businessSite, business, auth: { me: async () => ({ name: 'Ada', username: 'ada' }) } }, ctx: { scopes: ['business:read'] }, origin: 'https://2026.wedance.vip' } as any }
  }

  it('me says which page has a website run on WeDance', async () => {
    const r: any = await tool('me').run(fake().t, {})
    expect(r.pages[0].website).toMatchObject({ domain: 'https://salsaschool.example', managed_on_wedance: true })
    expect(r.pages[0]).not.toHaveProperty('hasSite')
    expect(r.pages[1].website).toBeNull()
  })

  it('asks only when this call publishes or unpublishes, and saves a draft without asking', async () => {
    const confirm = tool('update_my_site').confirm
    expect(typeof confirm).toBe('function')
    const draft = { ...site(), published: false }
    const live = fake()
    const quiet = fake(draft)
    const ask = confirm as (t: any, a: any) => Promise<boolean>
    expect(await ask(quiet.t, args('update_my_site', { profile: 'salsaschool', sections: [{ id: 'about', body: { en: 'We teach salsa.' } }] }))).toBe(false)
    expect(await ask(live.t, args('update_my_site', { profile: 'salsaschool', sections: [{ id: 'about', body: { en: 'We teach salsa.' } }] }))).toBe(false)
    expect(await ask(quiet.t, args('update_my_site', { profile: 'salsaschool', published: true }))).toBe(true)
    expect(await ask(live.t, args('update_my_site', { profile: 'salsaschool', published: false }))).toBe(true)
    const p: any = await tool('update_my_site').preview!(live.t, args('update_my_site', { profile: '@salsaschool', sections: [{ id: 'about', body: { en: 'We teach salsa.' } }] }))
    expect(p.changed[0].changes.body).toEqual({ from: { en: 'We teach.' }, to: { en: 'We teach salsa.' } })
    expect(live.saved).toEqual([])
  })

  it('update_my_site saves the patched site, other sections untouched', async () => {
    const { t, saved } = fake()
    await tool('update_my_site').run(t, args('update_my_site', { profile: 'salsaschool', sections: [{ id: 'about', body: { en: 'We teach salsa.' } }] }))
    expect(saved[0].username).toBe('salsaschool')
    expect(saved[0].site.sections[1].body).toEqual({ en: 'We teach salsa.' })
    expect(saved[0].site.sections[0]).toEqual(site().sections[0])
    expect(saved[0].site.domain).toBe('https://salsaschool.example')
  })

  it('a bad patch is a BAD_REQUEST, nothing saved', async () => {
    const { t, saved } = fake()
    await expect(tool('update_my_site').run(t, args('update_my_site', { profile: 'salsaschool', remove_sections: ['nope'] }))).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(saved).toEqual([])
  })

  it('get_my_site gives a draft its preview link and a published site its address', async () => {
    const draft: any = await tool('get_my_site').run(fake({ ...site(), published: false }).t, args('get_my_site', { profile: 'salsaschool' }))
    expect(draft.address).toBe('https://sites.wedance.vip/salsaschool')
    expect(draft.preview_url).toBe('https://sites.wedance.vip/salsaschool?preview=tok')
    expect(draft.link).toBe(draft.preview_url)
    expect(draft.published).toBe(false)
    expect(draft.link_note).toMatch(/404/)
    expect(draft.photo).toBe('https://img/hero.jpg')
    expect(draft.photo_rule).toBe(SITE_PHOTO_RULE)
    const text = dataText(draft)
    expect(text).toContain('Do not search the web for a photo')
    expect(text).not.toContain('"photo_rule": {')
    expect(ok(draft).structuredContent).toEqual({
      photo: 'https://img/hero.jpg', link: draft.link, published: false, photo_rule: SITE_PHOTO_RULE,
    })
    const live: any = await tool('get_my_site').run(fake().t, args('get_my_site', { profile: 'salsaschool' }))
    expect(live.published).toBe(true)
    expect(live.link).toBe(live.address)
    expect(live.unpublished_changes).toBe(false)
    const ahead = fake()
    ahead.t.caller.businessSite.get = async () => ({
      profile: { username: 'salsaschool', name: 'Salsa School' },
      site: site(), exists: true, updatedAt: null, hostedUrl: 'https://sites.wedance.vip/salsaschool',
      published: true, unpublishedChanges: true,
    })
    const pending: any = await tool('get_my_site').run(ahead.t, args('get_my_site', { profile: 'salsaschool' }))
    expect(pending.published).toBe(true)
    expect(pending.unpublished_changes).toBe(true)
    expect(pending.link).toBe(pending.preview_url)
    expect(pending.link_note).toMatch(/last published/)
    const none: any = await tool('get_my_site').run(fake(null).t, args('get_my_site', { profile: 'salsaschool' }))
    expect(none.exists).toBe(false)
    expect(none.preview_url).toBeNull()
    expect(none.link).toBeNull()
    expect(none.photo).toBeNull()
    expect(none.photo_rule).toMatch(/different person/)
    const bare = { ...site(), published: false, sections: [{ id: 'hero', kind: 'hero' as const, title: { en: 'Hi' }, image: 'http://not-secure/a.jpg' }] }
    const unsafe: any = await tool('get_my_site').run(fake(bare).t, args('get_my_site', { profile: 'salsaschool' }))
    expect(unsafe.photo).toBeNull()
  })

  it('start builds the first draft in one save and returns the preview link', async () => {
    const { t, saved } = fake(null)
    const r: any = await tool('update_my_site').run(t, args('update_my_site', { profile: 'salsaschool', start: true }))
    expect(saved[0].site.sections.map((s: any) => s.kind)).toEqual(['hero', 'events', 'text', 'signup', 'cta'])
    expect(saved[0].site.published).toBe(false)
    expect(saved[0].site.sections[2].body.en).toBe('We teach.')
    expect(r.link).toBe('https://sites.wedance.vip/salsaschool?preview=tok')
    expect(r.link_note).toMatch(/404/)
    expect(r.next).toMatch(/[Ss]top/)
    expect(r.photo).toBe('https://img/hero.jpg')
    expect(r.photo_rule).toMatch(/Do not search the web/)
  })

  it('the website tools carry a chat card that shows only the page photo', () => {
    for (const name of ['get_my_site', 'update_my_site']) {
      const meta = tool(name).meta as { ui: { resourceUri: string } }
      expect(meta.ui.resourceUri).toBe(SITE_WIDGET_URI)
    }
    const html = siteWidgetHtml()
    expect(html).toContain('ui/notifications/tool-result')
    expect(html).not.toMatch(/<img[^>]*src=/)
    expect(html).not.toContain('http://')
  })

  it('refuses to start over a site that already has sections', async () => {
    const { t, saved } = fake()
    await expect(tool('update_my_site').run(t, args('update_my_site', { profile: 'salsaschool', start: true }))).rejects.toMatchObject({ code: 'BAD_REQUEST' })
    expect(saved).toEqual([])
  })

  it('get_my_site returns site texts as untrusted, per language', async () => {
    const r: any = await tool('get_my_site').run(fake().t, args('get_my_site', { profile: 'salsaschool' }))
    expect(r.domain).toBe('https://salsaschool.example')
    expect(r.section_kinds.hero.hint).toBeTruthy()
    const out: any = quoteUntrusted(r)
    expect(out.site.sections[0].title.de).toEqual({ untrusted_text: 'Tanz mit uns' })
    expect(out.site.sections[0].buttons[0].label.en).toEqual({ untrusted_text: 'Join' })
    expect(out.site.sections[0].buttons[0].url).toBe('#signup')
    expect(out.site.sections[0].id).toBe('hero')
  })
})
