import { describe, it, expect, vi } from 'vitest'
import { broadcastSignOut, onSignOutElsewhere, AUTH_CHANNEL, sessionTokenFromCookies, ownsStoredSession } from './authChannel'

const tick = () => new Promise(r => setTimeout(r, 20))

describe('cross-tab sign-out', () => {
  it('tells a listening tab that another tab signed out', async () => {
    const fn = vi.fn()
    const stop = onSignOutElsewhere(fn)
    broadcastSignOut()
    await tick()
    expect(fn).toHaveBeenCalledOnce()
    stop()
  })

  it('ignores other messages on the channel', async () => {
    const fn = vi.fn()
    const stop = onSignOutElsewhere(fn)
    const other = new BroadcastChannel(AUTH_CHANNEL)
    other.postMessage({ type: 'something-else' })
    other.postMessage('signed-out')
    await tick()
    other.close()
    expect(fn).not.toHaveBeenCalled()
    stop()
  })

  it('stops listening after unsubscribe', async () => {
    const fn = vi.fn()
    onSignOutElsewhere(fn)()
    broadcastSignOut()
    await tick()
    expect(fn).not.toHaveBeenCalled()
  })

  it('does nothing where BroadcastChannel is missing', () => {
    expect(() => broadcastSignOut(null)).not.toThrow()
    expect(onSignOutElsewhere(vi.fn(), null)).toBeTypeOf('function')
  })
})

describe('which session a tab may clear', () => {
  const token = '6f1c2a9e-1b2d-4c3e-8f4a-5b6c7d8e9f00'

  it('reads the session token from document.cookie', () => {
    expect(sessionTokenFromCookies(`wd_via=abc; wedance-session=${token}; other=1`)).toBe(token)
    expect(sessionTokenFromCookies(`wedance-session=${encodeURIComponent(token)}`)).toBe(token)
    expect(sessionTokenFromCookies('wedance-session-old=x; wedance-auth-hint=y')).toBeNull()
    expect(sessionTokenFromCookies('')).toBeNull()
  })

  it('clears the shared cookie only while it still holds this tab\'s session', () => {
    expect(ownsStoredSession(token, token)).toBe(true)
    // another tab signed in since: the cookie holds a newer session
    expect(ownsStoredSession(token, 'newer-session')).toBe(false)
    // another tab already signed out
    expect(ownsStoredSession(token, null)).toBe(false)
    expect(ownsStoredSession(null, null)).toBe(false)
  })
})
