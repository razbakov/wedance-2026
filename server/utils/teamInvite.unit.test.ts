import { describe, expect, it } from 'vitest'
import { inviteBlockReason, inviteEmailMatches, inviteExpiry, inviteLinkRoleError, normalizeInviteEmail, TEAM_INVITE_DAYS } from './teamInvite'

describe('team invite rules', () => {
  it('compares emails ignoring case and surrounding space', () => {
    expect(normalizeInviteEmail('  Alex@WeDance.vip ')).toBe('alex@wedance.vip')
    expect(inviteEmailMatches('Alex@WeDance.vip', '  alex@wedance.vip')).toBe(true)
    expect(inviteEmailMatches('alex@wedance.vip', 'other@wedance.vip')).toBe(false)
    // A shareable link is not tied to an address.
    expect(inviteEmailMatches(null, 'anyone@wedance.vip')).toBe(true)
  })

  it('stays open for 14 days, then expires; a revoked or used email invite is closed', () => {
    const now = new Date('2026-12-07T12:00:00Z')
    const expiresAt = inviteExpiry(now)
    expect(expiresAt.getTime() - now.getTime()).toBe(TEAM_INVITE_DAYS * 24 * 60 * 60 * 1000)

    const open = { kind: 'email' as const, status: 'pending' as const, expiresAt }
    expect(inviteBlockReason(open, now)).toBeNull()
    expect(inviteBlockReason({ ...open, status: 'revoked' }, now)).toBe('revoked')
    expect(inviteBlockReason({ ...open, status: 'accepted' }, now)).toBe('used')
    expect(inviteBlockReason({ ...open, expiresAt: now }, now)).toBe('expired')
    // A link can be used by many people until it is revoked or expires.
    expect(inviteBlockReason({ kind: 'link', status: 'pending', expiresAt }, now)).toBeNull()
    expect(inviteBlockReason({ kind: 'link', status: 'accepted', expiresAt }, now)).toBeNull()
  })

  it('a shared link can only grant editor access', () => {
    expect(inviteLinkRoleError('owner')).toMatch(/editor/)
    expect(inviteLinkRoleError('editor')).toBeNull()
  })
})