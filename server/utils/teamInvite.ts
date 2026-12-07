import { randomBytes } from 'node:crypto'

/** How long an email invite or a shareable link stays usable. */
export const TEAM_INVITE_DAYS = 14

export function normalizeInviteEmail(raw: string) {
  return raw.trim().toLowerCase()
}

/** A shareable link is not tied to an address (`null`). */
export function inviteEmailMatches(inviteEmail: string | null, dancerEmail: string) {
  if (!inviteEmail) return true
  return normalizeInviteEmail(inviteEmail) === normalizeInviteEmail(dancerEmail)
}

export function inviteExpiry(from = new Date()) {
  return new Date(from.getTime() + TEAM_INVITE_DAYS * 24 * 60 * 60 * 1000)
}

export function newTeamInviteToken() {
  return randomBytes(24).toString('base64url')
}

/** A link can be forwarded. Owner access is only for a named person. */
export function inviteLinkRoleError(role: 'owner' | 'editor') {
  if (role === 'owner') return 'A shared link can only grant editor access.'
  return null
}

export function inviteBlockReason(
  row: { kind: 'email' | 'link'; status: 'pending' | 'accepted' | 'revoked'; expiresAt: Date | string },
  now = new Date(),
): 'revoked' | 'expired' | 'used' | null {
  if (row.status === 'revoked') return 'revoked'
  if (new Date(row.expiresAt).getTime() <= now.getTime()) return 'expired'
  // An email invite works once. A link stays open for everyone until it expires or is revoked.
  if (row.kind === 'email' && row.status === 'accepted') return 'used'
  return null
}
