import { getCookie, getHeader, type H3Event } from 'h3'
import { and, eq, gt } from 'drizzle-orm'
import { useDb } from './db'
import { dancers, sessions } from '../database/schema'
import { ACCESS_PREFIX } from '../oauth/crypto'

/** The dancer behind this request: the session cookie, or the same Bearer token the web app sends. */
export async function webDancer(event: H3Event): Promise<{ dancerId: string; isAdmin: boolean } | null> {
  const header = getHeader(event, 'authorization')
  const token = header?.startsWith('Bearer ') ? header.slice(7) : getCookie(event, 'wedance-session')
  if (!token || token.startsWith(ACCESS_PREFIX)) return null
  const db = useDb()
  const [row] = await db
    .select({ dancerId: sessions.dancerId, isAdmin: dancers.isAdmin })
    .from(sessions)
    .innerJoin(dancers, eq(dancers.id, sessions.dancerId))
    .where(and(eq(sessions.token, token), gt(sessions.expiresAt, new Date())))
    .limit(1)
  if (!row) return null
  return { dancerId: row.dancerId, isAdmin: !!row.isAdmin }
}
