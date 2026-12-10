import { describe, expect, it } from 'vitest'
import { createApp, defineEventHandler, toWebHandler } from 'h3'
import { allowedSiteOrigin, canPublishSite, siteTeamCors } from './siteTeamCors'

function app() {
  const a = createApp()
  a.use(siteTeamCors)
  a.use(defineEventHandler(() => ({ ok: true })))
  return toWebHandler(a)
}

const call = (path: string, origin: string, method = 'GET') =>
  app()(new Request(`http://localhost${path}`, {
    method,
    headers: { origin, ...(method === 'OPTIONS' ? { 'access-control-request-method': 'POST' } : {}) },
  }))

describe('who may publish from the preview', () => {
  it('an owner, an editor or an admin', () => {
    expect(canPublishSite('owner', false)).toBe(true)
    expect(canPublishSite('editor', false)).toBe(true)
    expect(canPublishSite('moderator', false)).toBe(false)
    expect(canPublishSite(null, false)).toBe(false)
    expect(canPublishSite('moderator', true)).toBe(true)
  })
  it('only the hosted site, and a local copy of it', () => {
    expect(allowedSiteOrigin('https://sites.wedance.vip')).toBe(true)
    expect(allowedSiteOrigin('http://localhost:3000')).toBe(true)
    expect(allowedSiteOrigin('http://127.0.0.1:3001')).toBe(true)
    expect(allowedSiteOrigin('https://2026.wedance.vip')).toBe(false)
    expect(allowedSiteOrigin('https://evil.example')).toBe(false)
    expect(allowedSiteOrigin(null)).toBe(false)
  })
})

describe('preview bar CORS', () => {
  it('allows the hosted site to send the session cookie', async () => {
    const res = await call('/api/profiles/dora/site-editor', 'https://sites.wedance.vip')
    expect(res.status).toBe(200)
    expect(res.headers.get('access-control-allow-origin')).toBe('https://sites.wedance.vip')
    expect(res.headers.get('access-control-allow-credentials')).toBe('true')
  })
  it('refuses a different site', async () => {
    const res = await call('/api/profiles/dora/site-editor', 'https://evil.example')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
  it('answers the preflight', async () => {
    const res = await call('/api/profiles/dora/site-publish', 'http://localhost:3000', 'OPTIONS')
    expect(res.status).toBe(204)
    expect(res.headers.get('access-control-allow-origin')).toBe('http://localhost:3000')
    expect(res.headers.get('access-control-allow-methods')).toContain('POST')
  })
  it('leaves the public site route alone', async () => {
    const res = await call('/api/profiles/dora/site', 'https://sites.wedance.vip')
    expect(res.headers.get('access-control-allow-origin')).toBeNull()
  })
})
