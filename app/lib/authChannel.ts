/**
 * Cross-tab sign-out. Signing out in one tab signs every other open tab out
 * too: each tab keeps the session token in memory (the tRPC plugin's
 * `authToken`), so clearing the shared cookie alone leaves the other tabs
 * sending the old Bearer token and showing the signed-in UI.
 *
 * A BroadcastChannel never delivers a message back to the tab that sent it,
 * so the sender clears its own state and the listeners clear theirs, without
 * echoing the message on.
 */

export const AUTH_CHANNEL = 'wedance-auth'

export type AuthMessage = { type: 'signed-out' }

type ChannelCtor = new (name: string) => Pick<BroadcastChannel, 'postMessage' | 'close' | 'addEventListener' | 'removeEventListener'>

function ctor(): ChannelCtor | null {
  return typeof BroadcastChannel === 'undefined' ? null : BroadcastChannel
}

/** Tell the other tabs this browser signed out. No-op where BroadcastChannel is missing (SSR, old browsers). */
export function broadcastSignOut(Channel: ChannelCtor | null = ctor()): void {
  if (!Channel) return
  try {
    const channel = new Channel(AUTH_CHANNEL)
    channel.postMessage({ type: 'signed-out' } satisfies AuthMessage)
    channel.close()
  } catch {
    // best-effort: the cookie is cleared anyway, the other tabs catch up on reload
  }
}

/** The session token in a `document.cookie` string, as useCookie wrote it. */
export function sessionTokenFromCookies(cookies: string): string | null {
  const raw = cookies.match(/(?:^|;\s*)wedance-session=([^;]*)/)?.[1]
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/**
 * Whether a tab dropping its session may also clear the browser-wide copy
 * (cookie, auth hint, cached profile): only while that copy is still the
 * session this tab used. If another tab has signed in since, the cookie holds
 * a newer, valid session and stays.
 */
export function ownsStoredSession(tabToken: string | null, storedToken: string | null): boolean {
  return !!tabToken && tabToken === storedToken
}

/** Call `fn` when another tab signs out. Returns the unsubscribe function. */
export function onSignOutElsewhere(fn: () => void, Channel: ChannelCtor | null = ctor()): () => void {
  if (!Channel) return () => {}
  let channel: InstanceType<ChannelCtor>
  try {
    channel = new Channel(AUTH_CHANNEL)
  } catch {
    return () => {}
  }
  const listener = (event: Event) => {
    if ((event as MessageEvent<AuthMessage>).data?.type === 'signed-out') fn()
  }
  channel.addEventListener('message', listener)
  return () => {
    channel.removeEventListener('message', listener)
    channel.close()
  }
}
