/**
 * Where to send the browser when a route's JavaScript failed to load
 * ("Failed to fetch dynamically imported module") — usually a phone still
 * running the previous deploy, asking for a chunk that deploy replaced.
 *
 * Prefer the route the navigation was opening. Falling back to the page
 * already on screen would reload the event they just left instead of Network.
 */
export function chunkReloadPath(baseURL: string, pendingFullPath: string | null, currentFullPath: string): string {
  const full = pendingFullPath || currentFullPath || '/'
  const path = full.startsWith('/') ? full : `/${full}`
  const base = (baseURL || '/').replace(/\/$/, '')
  return base ? `${base}${path}` : path
}
