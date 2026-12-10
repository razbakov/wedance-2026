import { describe, expect, it } from 'vitest'
import type { ProfileSite } from '../../shared/types/profileSite'
import { contentToServe, siteAccess, sitePreviewToken } from './sitePreview'
import { signPayload } from '../oauth/crypto'

const draft = (title: string): ProfileSite => ({ locales: ['en'], sections: [{ id: 'hero', kind: 'hero', title: { en: title } }] })

describe('who sees a site', () => {
  const token = sitePreviewToken('p1')
  it('a published site: everyone, and a preview link still marks the answer as a preview', () => {
    expect(siteAccess(true, 'p1', null)).toEqual({ visible: true, preview: false })
    expect(siteAccess(true, 'p1', '')).toEqual({ visible: true, preview: false })
    expect(siteAccess(true, 'p1', token)).toEqual({ visible: true, preview: true })
  })
  it('a draft: only with this profile’s preview link', () => {
    expect(siteAccess(false, 'p1', null).visible).toBe(false)
    expect(siteAccess(false, 'p1', token)).toEqual({ visible: true, preview: true })
    expect(siteAccess(false, 'p2', token).visible).toBe(false)
  })
  it('expired, tampered or minted for something else: no', () => {
    expect(siteAccess(false, 'p1', token, Date.now() + 8 * 24 * 3600 * 1000).visible).toBe(false)
    expect(siteAccess(false, 'p1', `${token}x`).visible).toBe(false)
    expect(siteAccess(false, 'p1', signPayload('consent', { p: 'p1' }, 600)).visible).toBe(false)
  })
})

describe('which copy a request is shown', () => {
  const working = draft('Draft title')
  const live = draft('Live title')
  it('the public request gets the published copy', () => {
    expect(contentToServe(working, live, { visible: true, preview: false })).toEqual(live)
  })
  it('a preview link gets the working copy, including when a live copy exists', () => {
    expect(contentToServe(working, live, { visible: true, preview: true })).toEqual(working)
    expect(contentToServe(working, null, { visible: true, preview: true })).toEqual(working)
  })
  it('nothing, when the request may not see the site or the published copy is missing', () => {
    expect(contentToServe(working, live, { visible: false, preview: false })).toBeNull()
    expect(contentToServe(working, null, { visible: true, preview: false })).toBeNull()
  })
})
