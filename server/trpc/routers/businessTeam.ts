import { z } from 'zod'
import { eq, and, desc, gt, ilike, inArray, or, sql } from 'drizzle-orm'
import { alias } from 'drizzle-orm/pg-core'
import { TRPCError } from '@trpc/server'
import { router, publicProcedure, protectedProcedure, adminProcedure } from '../trpc'
import { profiles, profileMembers, profileClaims, profileTeamInvites, profileAccessLog, dancers } from '../../database/schema'
import { profileByHandle, membershipOf, requireOwner, keepAnOwner, grant, logAccess, assertProfileGranted } from '../../utils/profileAccess'
import { sendAccessDecisionEmail, sendInfoRequiredEmail, sendTeamInviteEmail } from '../../utils/email'
import { inviteBlockReason, inviteEmailMatches, inviteExpiry, inviteLinkRoleError, newTeamInviteToken, normalizeInviteEmail } from '../../utils/teamInvite'
import { isTeamEmail } from '../../../shared/utils/teamAdd'
import { claimNeedsAdminEmail, notifyAdmins } from '../../utils/adminNotify'
import { profileGroup, trackServer } from '../../utils/posthog'

/**
 * Business mode — teams. Who may join a profile, with which role, and who decides:
 *
 *   claim    nobody manages it          → WeDance admin   (business.decideClaim)
 *   join     ask the owners for a role  → the owners      (decideJoin here; admins too)
 *   reclaim  "it's mine, someone else has it" → WeDance admin, never the owners
 *
 * Roles: owner (edit + team) · editor (edit). A title ("Promoter") is display only.
 */

const role = z.enum(['owner', 'editor'])
const title = z.string().trim().max(60).nullable().optional()

function siteBase() {
  try { return String(useRuntimeConfig().siteUrl || 'http://localhost:3000').replace(/\/$/, '') }
  catch { return 'http://localhost:3000' }
}
const joinUrl = (token: string) => `${siteBase()}/join/${token}`

const inviteClosed = {
  revoked: 'This invitation was cancelled.',
  expired: 'This invitation has expired. Ask for a new one.',
  used: 'This invitation was already used.',
} as const

/** Pending join request is settled, because the person is on the team now. */
async function closeJoinRequest(db: any, profileId: string, dancerId: string, actorId: string) {
  await db.update(profileClaims)
    .set({ status: 'approved', decidedAt: new Date(), decidedBy: actorId })
    .where(and(
      eq(profileClaims.profileId, profileId), eq(profileClaims.dancerId, dancerId),
      eq(profileClaims.kind, 'join'), eq(profileClaims.status, 'pending'),
    ))
}

// Best-effort: a failed email (or no Nuxt runtime, in tests) never undoes a decision.
export async function notifyDecision(db: any, requesterId: string, profile: { name: string; username: string }, approved: boolean, r: 'owner' | 'editor') {
  try {
    const [d] = await db.select({ email: dancers.email, name: dancers.name }).from(dancers).where(eq(dancers.id, requesterId))
    if (!d) return
    const siteUrl = useRuntimeConfig().siteUrl || 'http://localhost:3000'
    await sendAccessDecisionEmail({
      to: d.email, name: d.name || 'there', profileName: profile.name, approved, role: r,
      link: `${siteUrl}/business/network/${profile.username}`,
    })
  } catch (e: any) {
    console.warn('access decision email not sent:', e?.message)
  }
}

// Best-effort: ask the claimant for more info. Never undoes a decision on failure.
export async function notifyInfoRequired(db: any, requesterId: string, profile: { name: string; username: string }, reviewerNote: string) {
  try {
    const [d] = await db.select({ email: dancers.email, name: dancers.name }).from(dancers).where(eq(dancers.id, requesterId))
    if (!d) return
    const siteUrl = useRuntimeConfig().siteUrl || 'http://localhost:3000'
    await sendInfoRequiredEmail({
      to: d.email, name: d.name || 'there', profileName: profile.name,
      reviewerNote, link: `${siteUrl}/business/claim?profile=${profile.username}`,
    })
  } catch (e: any) {
    console.warn('info-required email not sent:', e?.message)
  }
}

/** Pending join requests on profiles I own — for the /business home inbox. */
export async function joinRequestsForOwner(db: any, dancerId: string) {
  const owned = await db.select({ profileId: profileMembers.profileId }).from(profileMembers)
    .where(and(eq(profileMembers.dancerId, dancerId), eq(profileMembers.role, 'owner')))
  if (!owned.length) return []
  return db.select({
    id: profileClaims.id, profileId: profiles.id, profileName: profiles.name, profileUsername: profiles.username,
    dancerName: dancers.name, requestedRole: profileClaims.requestedRole, title: profileClaims.title,
  })
    .from(profileClaims)
    .innerJoin(profiles, eq(profiles.id, profileClaims.profileId))
    .innerJoin(dancers, eq(dancers.id, profileClaims.dancerId))
    .where(and(
      inArray(profileClaims.profileId, owned.map((o: any) => o.profileId)),
      eq(profileClaims.kind, 'join'), eq(profileClaims.status, 'pending'),
    ))
}

export const businessTeamRouter = router({
  // One entry point for "let me in". Unmanaged profiles always become a claim.
  requestAccess: protectedProcedure
    .input(z.object({
      username: z.string().min(1),
      kind: z.enum(['claim', 'join', 'reclaim']),
      role: role.default('editor'),
      title,
      message: z.string().trim().min(3, 'Tell us who you are and how we can check it.').max(1000),
      evidence: z.string().trim().max(2000).default(''),
      evidenceType: z.enum(['domain_email', 'social_media', 'website_link', 'documentation', 'other']).default('other'),
    }))
    .mutation(async ({ ctx, input }) => {
      const p = await profileByHandle(ctx.db, input.username)
      if (await membershipOf(ctx.db, p.id, ctx.dancerId)) {
        throw new TRPCError({ code: 'CONFLICT', message: 'You’re already on this team.' })
      }
      const [anyMember] = await ctx.db.select({ id: profileMembers.id }).from(profileMembers).where(eq(profileMembers.profileId, p.id)).limit(1)
      const kind = anyMember ? input.kind : 'claim'
      if (anyMember && kind === 'claim') {
        throw new TRPCError({ code: 'CONFLICT', message: 'Someone already manages this profile. Ask to join the team, or tell us it’s yours.' })
      }
      const requestedRole = kind === 'join' ? input.role : 'owner'
      const [prior] = await ctx.db.select({ status: profileClaims.status }).from(profileClaims)
        .where(and(eq(profileClaims.profileId, p.id), eq(profileClaims.dancerId, ctx.dancerId))).limit(1)
      const values = {
        kind, requestedRole, title: input.title ?? null, message: input.message,
        evidence: input.evidence, evidenceType: input.evidenceType,
        status: 'pending' as const, reviewerNote: '', createdAt: new Date(), decidedAt: null, decidedBy: null,
      }
      await ctx.db.insert(profileClaims)
        .values({ profileId: p.id, dancerId: ctx.dancerId, ...values })
        .onConflictDoUpdate({ target: [profileClaims.profileId, profileClaims.dancerId], set: values })
      await logAccess(ctx.db, { profileId: p.id, actorId: ctx.dancerId, subjectId: ctx.dancerId, action: 'requested', role: requestedRole, note: kind })
      trackServer(ctx, kind === 'join' ? 'team_join_requested' : 'profile_claim_requested', { profile: p.username, profile_type: p.type, kind, evidence_type: input.evidenceType, ...profileGroup(p.username) })
      if (claimNeedsAdminEmail(kind, prior?.status ?? null)) {
        const [who] = await ctx.db.select({ name: dancers.name }).from(dancers).where(eq(dancers.id, ctx.dancerId))
        const first = (who?.name ?? '').trim().split(/\s+/)[0] || 'Someone'
        const sent = await notifyAdmins(ctx.db, {
          queue: 'claim',
          kind: kind === 'reclaim' ? 'reclaim' : 'claim',
          title: p.name,
          line: `${first} asked to ${kind === 'reclaim' ? 'take back' : 'claim'} @${p.username}.`,
        }, ctx.dancerId)
        if (sent.emailed) trackServer(ctx, 'admin_notified', { queue: 'claim', emailed: sent.emailed })
      }
      return { requested: true, kind, reviewer: kind === 'join' ? 'owners' as const : 'wedance' as const }
    }),

  // The team of a profile I'm on. Owners also get pending join requests.
  team: protectedProcedure
    .input(z.object({ username: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const p = await profileByHandle(ctx.db, input.username)
      const me = await membershipOf(ctx.db, p.id, ctx.dancerId)
      if (!me && !ctx.isAdmin) throw new TRPCError({ code: 'FORBIDDEN', message: 'You don’t manage this profile.' })
      assertProfileGranted(ctx, p.id)
      const isOwner = me?.role === 'owner' || !!ctx.isAdmin
      const members = await ctx.db
        .select({ dancerId: profileMembers.dancerId, role: profileMembers.role, title: profileMembers.title, name: dancers.name, username: dancers.username, photo: dancers.photo, since: profileMembers.createdAt })
        .from(profileMembers).innerJoin(dancers, eq(dancers.id, profileMembers.dancerId))
        .where(eq(profileMembers.profileId, p.id))
        .orderBy(sql`case when ${profileMembers.role} = 'owner' then 0 else 1 end`, profileMembers.createdAt)
      const requests = isOwner
        ? await ctx.db
          .select({ id: profileClaims.id, requestedRole: profileClaims.requestedRole, title: profileClaims.title, message: profileClaims.message, createdAt: profileClaims.createdAt, name: dancers.name, username: dancers.username })
          .from(profileClaims).innerJoin(dancers, eq(dancers.id, profileClaims.dancerId))
          .where(and(eq(profileClaims.profileId, p.id), eq(profileClaims.kind, 'join'), eq(profileClaims.status, 'pending')))
          .orderBy(profileClaims.createdAt)
        : []
      return {
        profile: { username: p.username, name: p.name, type: p.type },
        myRole: (me?.role ?? (ctx.isAdmin ? 'owner' : null)) as 'owner' | 'editor' | null,
        myId: ctx.dancerId,
        members: members.map((m: any) => ({ ...m, me: m.dancerId === ctx.dancerId })),
        requests,
      }
    }),

  decideJoin: protectedProcedure
    .input(z.object({ requestId: z.string().uuid(), approve: z.boolean(), role: role.optional(), title }))
    .mutation(async ({ ctx, input }) => {
      const [r] = await ctx.db.select().from(profileClaims).where(eq(profileClaims.id, input.requestId))
      if (!r || r.kind !== 'join') throw new TRPCError({ code: 'NOT_FOUND', message: 'Request not found.' })
      if (r.status !== 'pending') throw new TRPCError({ code: 'CONFLICT', message: 'This request was already decided.' })
      const [p] = await ctx.db.select().from(profiles).where(eq(profiles.id, r.profileId))
      await requireOwner(ctx, p.username)
      const finalRole = input.role ?? r.requestedRole
      await ctx.db.update(profileClaims)
        .set({ status: input.approve ? 'approved' : 'rejected', decidedAt: new Date(), decidedBy: ctx.dancerId })
        .where(eq(profileClaims.id, r.id))
      if (input.approve) await grant(ctx.db, p.id, r.dancerId, finalRole, { title: input.title ?? r.title, by: ctx.dancerId })
      await logAccess(ctx.db, { profileId: p.id, actorId: ctx.dancerId, subjectId: r.dancerId, action: input.approve ? 'approved' : 'rejected', role: finalRole, note: 'join' })
      await notifyDecision(ctx.db, r.dancerId, p, input.approve, finalRole)
      return { status: input.approve ? 'approved' : 'rejected' }
    }),

  setRole: protectedProcedure
    .input(z.object({ username: z.string().min(1), dancerId: z.string().uuid(), role, title }))
    .mutation(async ({ ctx, input }) => {
      const p = await requireOwner(ctx, input.username)
      const m = await membershipOf(ctx.db, p.id, input.dancerId)
      if (!m) throw new TRPCError({ code: 'NOT_FOUND', message: 'They’re not on this team.' })
      if (m.role === 'owner' && input.role !== 'owner') await keepAnOwner(ctx.db, p.id, input.dancerId)
      await ctx.db.update(profileMembers)
        .set({ role: input.role, ...(input.title !== undefined ? { title: input.title } : {}) })
        .where(eq(profileMembers.id, m.id))
      if (m.role !== input.role) {
        await logAccess(ctx.db, { profileId: p.id, actorId: ctx.dancerId, subjectId: input.dancerId, action: 'role_changed', role: input.role, note: `${m.role} → ${input.role}` })
        trackServer(ctx, 'member_role_set', { profile: p.username, profile_type: p.type, from_role: m.role, role: input.role, self: input.dancerId === ctx.dancerId, ...profileGroup(p.username) })
      }
      return { saved: true }
    }),

  // Owners remove anyone; anyone may remove themselves (leave). Never the last owner.
  removeMember: protectedProcedure
    .input(z.object({ username: z.string().min(1), dancerId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const leaving = input.dancerId === ctx.dancerId
      const p = leaving ? await profileByHandle(ctx.db, input.username) : await requireOwner(ctx, input.username)
      const m = await membershipOf(ctx.db, p.id, input.dancerId)
      if (!m) throw new TRPCError({ code: 'NOT_FOUND', message: 'They’re not on this team.' })
      await keepAnOwner(ctx.db, p.id, input.dancerId)
      await ctx.db.delete(profileMembers).where(eq(profileMembers.id, m.id))
      await logAccess(ctx.db, { profileId: p.id, actorId: ctx.dancerId, subjectId: input.dancerId, action: leaving ? 'left' : 'removed', role: m.role })
      return { removed: true }
    }),

  // Admins: release the page — everyone leaves its team, so its owner (an
  // artist, a venue) can take it over from an invite link or a claim. For pages
  // a WeDance admin set up while testing or on their behalf. Each removal is
  // logged. `claimed` stays true so the v3 sync still leaves the details alone.
  release: adminProcedure
    .input(z.object({ username: z.string().min(1) }))
    .mutation(async ({ ctx, input }) => {
      const p = await profileByHandle(ctx.db, input.username)
      const members = await ctx.db.select({ id: profileMembers.id, dancerId: profileMembers.dancerId, role: profileMembers.role })
        .from(profileMembers).where(eq(profileMembers.profileId, p.id))
      for (const m of members) {
        await ctx.db.delete(profileMembers).where(eq(profileMembers.id, m.id))
        await logAccess(ctx.db, { profileId: p.id, actorId: ctx.dancerId, subjectId: m.dancerId, action: 'removed', role: m.role, note: 'Page released by WeDance for its owner to claim.' })
      }
      return { released: members.length }
    }),

  // Who got, lost or changed access, newest first. Owners and admins only.
  history: protectedProcedure
    .input(z.object({ username: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const p = await requireOwner(ctx, input.username)
      const actor = alias(dancers, 'actor')
      const subject = alias(dancers, 'subject')
      return ctx.db
        .select({ id: profileAccessLog.id, action: profileAccessLog.action, role: profileAccessLog.role, note: profileAccessLog.note, createdAt: profileAccessLog.createdAt, actorName: actor.name, subjectName: subject.name })
        .from(profileAccessLog)
        .leftJoin(actor, eq(actor.id, profileAccessLog.actorId))
        .leftJoin(subject, eq(subject.id, profileAccessLog.subjectId))
        .where(eq(profileAccessLog.profileId, p.id))
        .orderBy(desc(profileAccessLog.createdAt))
        .limit(100)
    }),

  // Owners: pending email invites and the shareable link. Emails stay off MCP
  // (this procedure is not in the scope map).
  pendingInvites: protectedProcedure
    .input(z.object({ username: z.string().min(1) }))
    .query(async ({ ctx, input }) => {
      const p = await requireOwner(ctx, input.username)
      const rows = await ctx.db.select({
        id: profileTeamInvites.id, kind: profileTeamInvites.kind, email: profileTeamInvites.email,
        role: profileTeamInvites.role, title: profileTeamInvites.title, token: profileTeamInvites.token,
        expiresAt: profileTeamInvites.expiresAt, createdAt: profileTeamInvites.createdAt,
      }).from(profileTeamInvites)
        .where(and(
          eq(profileTeamInvites.profileId, p.id), eq(profileTeamInvites.status, 'pending'),
          gt(profileTeamInvites.expiresAt, new Date()),
        ))
        .orderBy(profileTeamInvites.createdAt)
      return rows.map(({ token, ...row }: any) => ({ ...row, url: joinUrl(token) }))
    }),

  // One-time link for an email address. Sending again replaces the previous link.
  inviteByEmail: protectedProcedure
    .input(z.object({ username: z.string().min(1), email: z.string().trim().email().max(200), role: role.default('editor'), title }))
    .mutation(async ({ ctx, input }) => {
      const p = await requireOwner(ctx, input.username)
      const email = normalizeInviteEmail(input.email)
      const [person] = await ctx.db.select({ id: dancers.id, name: dancers.name }).from(dancers)
        .where(sql`lower(${dancers.email}) = ${email}`).limit(1)
      if (person && await membershipOf(ctx.db, p.id, person.id)) {
        throw new TRPCError({ code: 'CONFLICT', message: 'They’re already on this team.' })
      }
      await ctx.db.update(profileTeamInvites).set({ status: 'revoked' }).where(and(
        eq(profileTeamInvites.profileId, p.id), eq(profileTeamInvites.kind, 'email'),
        eq(profileTeamInvites.status, 'pending'), sql`lower(${profileTeamInvites.email}) = ${email}`,
      ))
      const token = newTeamInviteToken()
      const expiresAt = inviteExpiry()
      await ctx.db.insert(profileTeamInvites).values({
        profileId: p.id, kind: 'email', email, role: input.role, title: input.title ?? null,
        token, invitedBy: ctx.dancerId, expiresAt,
      })
      const [me] = await ctx.db.select({ name: dancers.name }).from(dancers).where(eq(dancers.id, ctx.dancerId))
      try {
        await sendTeamInviteEmail({
          to: email, inviterName: me?.name || 'Someone', profileName: p.name, role: input.role, link: joinUrl(token),
        })
      } catch (e: any) {
        console.warn('team invite email not sent:', e?.message)
      }
      trackServer(ctx, 'team_member_invited', {
        profile: p.username, profile_type: p.type, role: input.role, via: 'email', has_account: !!person, ...profileGroup(p.username),
      })
      return { emailed: true, hasAccount: !!person, url: joinUrl(token), expiresAt }
    }),

  // One shareable link per page. Calling again with the same role returns it;
  // a different role, title, or rotate: true replaces it.
  inviteLink: protectedProcedure
    .input(z.object({ username: z.string().min(1), role: role.default('editor'), title, rotate: z.boolean().optional() }))
    .mutation(async ({ ctx, input }) => {
      const roleError = inviteLinkRoleError(input.role)
      if (roleError) throw new TRPCError({ code: 'BAD_REQUEST', message: roleError })
      const p = await requireOwner(ctx, input.username)
      const [current] = await ctx.db.select().from(profileTeamInvites).where(and(
        eq(profileTeamInvites.profileId, p.id), eq(profileTeamInvites.kind, 'link'),
        eq(profileTeamInvites.status, 'pending'), gt(profileTeamInvites.expiresAt, new Date()),
      )).limit(1)
      const same = current && current.role === input.role && (input.title == null || current.title === input.title)
      if (current && same && !input.rotate) {
        return { url: joinUrl(current.token), role: current.role as 'owner' | 'editor', expiresAt: current.expiresAt }
      }
      if (current) {
        await ctx.db.update(profileTeamInvites).set({ status: 'revoked' }).where(eq(profileTeamInvites.id, current.id))
      }
      const token = newTeamInviteToken()
      const expiresAt = inviteExpiry()
      await ctx.db.insert(profileTeamInvites).values({
        profileId: p.id, kind: 'link', role: input.role, title: input.title ?? null,
        token, invitedBy: ctx.dancerId, expiresAt,
      })
      trackServer(ctx, 'team_member_invited', {
        profile: p.username, profile_type: p.type, role: input.role, via: 'link', ...profileGroup(p.username),
      })
      return { url: joinUrl(token), role: input.role, expiresAt }
    }),

  revokeInvite: protectedProcedure
    .input(z.object({ username: z.string().min(1), inviteId: z.string().uuid() }))
    .mutation(async ({ ctx, input }) => {
      const p = await requireOwner(ctx, input.username)
      const [row] = await ctx.db.select({ id: profileTeamInvites.id }).from(profileTeamInvites).where(and(
        eq(profileTeamInvites.id, input.inviteId), eq(profileTeamInvites.profileId, p.id),
      ))
      if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'Invitation not found.' })
      await ctx.db.update(profileTeamInvites).set({ status: 'revoked' }).where(eq(profileTeamInvites.id, row.id))
      return { revoked: true }
    }),

  // What an invitation link is, before anyone signs in. No email address.
  previewInvite: publicProcedure
    .input(z.object({ token: z.string().min(1).max(200) }))
    .query(async ({ ctx, input }) => {
      const [row] = await ctx.db.select({
        kind: profileTeamInvites.kind, role: profileTeamInvites.role, title: profileTeamInvites.title,
        status: profileTeamInvites.status, expiresAt: profileTeamInvites.expiresAt,
        profileName: profiles.name, profileUsername: profiles.username, inviterName: dancers.name,
      }).from(profileTeamInvites)
        .innerJoin(profiles, eq(profiles.id, profileTeamInvites.profileId))
        .leftJoin(dancers, eq(dancers.id, profileTeamInvites.invitedBy))
        .where(eq(profileTeamInvites.token, input.token)).limit(1)
      if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'This invitation link doesn’t work.' })
      const reason = inviteBlockReason(row)
      return {
        state: (reason ?? 'open') as 'open' | 'revoked' | 'expired' | 'used',
        kind: row.kind, role: row.role, title: row.title,
        profileName: row.profileName, profileUsername: row.profileUsername,
        inviterName: row.inviterName,
      }
    }),

  acceptInvite: protectedProcedure
    .input(z.object({ token: z.string().min(1).max(200) }))
    .mutation(async ({ ctx, input }) => {
      const [row] = await ctx.db.select().from(profileTeamInvites).where(eq(profileTeamInvites.token, input.token))
      if (!row) throw new TRPCError({ code: 'NOT_FOUND', message: 'This invitation link doesn’t work.' })
      const [p] = await ctx.db.select().from(profiles).where(eq(profiles.id, row.profileId))
      const [me] = await ctx.db.select({ email: dancers.email }).from(dancers).where(eq(dancers.id, ctx.dancerId))
      const member = await membershipOf(ctx.db, p.id, ctx.dancerId)
      const reason = inviteBlockReason(row)
      const matches = inviteEmailMatches(row.email, me?.email ?? '')
      if (reason === 'used' && matches && member) return { already: true as const, username: p.username, role: member.role }
      if (reason) throw new TRPCError({ code: 'BAD_REQUEST', message: inviteClosed[reason] })
      if (!matches) throw new TRPCError({ code: 'FORBIDDEN', message: 'This invite was sent to a different email. Sign in with that address.' })
      if (member) {
        if (row.kind === 'email') {
          await ctx.db.update(profileTeamInvites).set({ status: 'accepted', acceptedAt: new Date(), acceptedBy: ctx.dancerId }).where(eq(profileTeamInvites.id, row.id))
        }
        return { already: true as const, username: p.username, role: member.role }
      }
      await grant(ctx.db, p.id, ctx.dancerId, row.role, { title: row.title, by: row.invitedBy })
      if (row.kind === 'email') {
        await ctx.db.update(profileTeamInvites).set({ status: 'accepted', acceptedAt: new Date(), acceptedBy: ctx.dancerId }).where(eq(profileTeamInvites.id, row.id))
      }
      await closeJoinRequest(ctx.db, p.id, ctx.dancerId, ctx.dancerId)
      await logAccess(ctx.db, { profileId: p.id, actorId: ctx.dancerId, subjectId: ctx.dancerId, action: 'approved', role: row.role, note: row.kind === 'email' ? 'invite' : 'link' })
      trackServer(ctx, 'team_invite_accepted', {
        profile: p.username, profile_type: p.type, role: row.role, via: row.kind, ...profileGroup(p.username),
      })
      return { already: false as const, username: p.username, role: row.role }
    }),

  // Someone already on WeDance: an account (email or @handle) or the person
  // who runs a page, including an artist. Never returns an email address.
  lookupToAdd: protectedProcedure
    .input(z.object({ username: z.string().min(1), who: z.string().trim().min(1).max(200) }))
    .query(async ({ ctx, input }) => {
      const page = await requireOwner(ctx, input.username)
      const who = input.who.trim()
      const handle = who.replace(/^@/, '').toLowerCase()
      const looksLikeEmail = who.includes('@') && who.includes('.')
      const shape = async (dancerId: string, name: string, username: string | null, photo: string | null, via: 'account' | 'artist', theirPage: { username: string; name: string; type: string } | null) => {
        const member = await membershipOf(ctx.db, page.id, dancerId)
        return { found: true as const, dancerId, name, username, photo, already: !!member, via, page: theirPage }
      }
      if (looksLikeEmail) {
        const email = normalizeInviteEmail(who)
        const [d] = await ctx.db.select({ id: dancers.id, name: dancers.name, username: dancers.username, photo: dancers.photo }).from(dancers)
          .where(sql`lower(${dancers.email}) = ${email}`).limit(1)
        if (!d) return { found: false as const, reason: 'unknown' as const }
        return shape(d.id, d.name, d.username, d.photo, 'account', null)
      }
      const [dancer] = await ctx.db.select({ id: dancers.id, name: dancers.name, username: dancers.username, photo: dancers.photo }).from(dancers)
        .where(sql`lower(${dancers.username}) = ${handle} or ${dancers.oldUsernames} ? ${handle}`).limit(1)
      if (dancer) return shape(dancer.id, dancer.name, dancer.username, dancer.photo, 'account', null)
      const [their] = await ctx.db.select({ id: profiles.id, username: profiles.username, name: profiles.name, type: profiles.type }).from(profiles)
        .where(sql`lower(${profiles.username}) = ${handle}`).limit(1)
      if (!their) return { found: false as const, reason: 'unknown' as const }
      const [runner] = await ctx.db.select({ dancerId: profileMembers.dancerId, name: dancers.name, username: dancers.username, photo: dancers.photo })
        .from(profileMembers).innerJoin(dancers, eq(dancers.id, profileMembers.dancerId))
        .where(eq(profileMembers.profileId, their.id))
        .orderBy(sql`case when ${profileMembers.role} = 'owner' then 0 else 1 end`, profileMembers.createdAt)
        .limit(1)
      if (!runner) return { found: false as const, reason: 'unclaimed' as const, page: { username: their.username, name: their.name } }
      return shape(runner.dancerId, runner.name, runner.username, runner.photo, their.type === 'artist' ? 'artist' : 'account', { username: their.username, name: their.name, type: their.type })
    }),

  // Matches as an owner types an email or @handle. A partial email matches nothing:
  // addresses are compared only when the whole address is typed, and never returned.
  suggestToAdd: protectedProcedure
    .input(z.object({ username: z.string().min(1), q: z.string().trim().min(1).max(200) }))
    .query(async ({ ctx, input }) => {
      const page = await requireOwner(ctx, input.username)
      const raw = input.q.trim()
      const stem = raw.replace(/^@+/, '')
      const email = isTeamEmail(raw) ? normalizeInviteEmail(raw) : null
      if (stem.length < 2 && !email) return { suggestions: [] as const }
      const escaped = stem.replace(/[\\%_]/g, ch => `\\${ch}`)
      const prefix = `${escaped}%`
      const word = `% ${escaped}%`
      const people = await ctx.db.select({
        id: dancers.id, name: dancers.name, username: dancers.username, photo: dancers.photo,
      }).from(dancers).where(or(
        ...(stem.length >= 2 ? [ilike(dancers.username, prefix), ilike(dancers.name, prefix), ilike(dancers.name, word)] : []),
        ...(email ? [sql`lower(${dancers.email}) = ${email}`] : []),
      )).limit(8)
      const pages = stem.length < 2 ? [] : await ctx.db.select({
        id: profiles.id, username: profiles.username, name: profiles.name, type: profiles.type,
        dancerId: dancers.id, dancerName: dancers.name, dancerUsername: dancers.username, photo: dancers.photo,
      }).from(profiles)
        .leftJoin(profileMembers, eq(profileMembers.profileId, profiles.id))
        .leftJoin(dancers, eq(dancers.id, profileMembers.dancerId))
        .where(or(ilike(profiles.username, prefix), ilike(profiles.name, prefix), ilike(profiles.name, word)))
        .orderBy(profiles.username, sql`case when ${profileMembers.role} = 'owner' then 0 else 1 end`, profileMembers.createdAt)
        .limit(24)

      type PageHit = { username: string; name: string; type: string }
      type Suggestion =
        | { found: true; dancerId: string; name: string; username: string | null; photo: string | null; via: 'account' | 'artist'; already: boolean; page: PageHit | null }
        | { found: false; reason: 'unclaimed'; page: { username: string; name: string } }
      const suggestions: Suggestion[] = []
      const seen = new Set<string>()
      for (const d of people) {
        if (seen.has(d.id)) continue
        seen.add(d.id)
        suggestions.push({ found: true, dancerId: d.id, name: d.name, username: d.username, photo: d.photo, via: 'account', already: false, page: null })
      }
      const pageSeen = new Set<string>()
      for (const row of pages) {
        if (pageSeen.has(row.id)) continue
        pageSeen.add(row.id)
        if (!row.dancerId || !row.dancerName) {
          suggestions.push({ found: false, reason: 'unclaimed', page: { username: row.username, name: row.name } })
          continue
        }
        const pageHit: PageHit = { username: row.username, name: row.name, type: row.type }
        const existing = suggestions.find(s => s.found && s.dancerId === row.dancerId)
        if (existing && existing.found) {
          if (!existing.page) existing.page = pageHit
          if (row.type === 'artist') existing.via = 'artist'
          continue
        }
        seen.add(row.dancerId)
        suggestions.push({
          found: true, dancerId: row.dancerId, name: row.dancerName, username: row.dancerUsername, photo: row.photo,
          via: row.type === 'artist' ? 'artist' : 'account', already: false, page: pageHit,
        })
      }
      const ids = suggestions.flatMap(s => s.found ? [s.dancerId] : [])
      if (ids.length) {
        const members = await ctx.db.select({ dancerId: profileMembers.dancerId }).from(profileMembers)
          .where(and(eq(profileMembers.profileId, page.id), inArray(profileMembers.dancerId, ids)))
        const onTeam = new Set(members.map((m: { dancerId: string }) => m.dancerId))
        for (const s of suggestions) if (s.found) s.already = onTeam.has(s.dancerId)
      }
      return { suggestions: suggestions.slice(0, 8) }
    }),

  // Put someone who already has an account on the team. They are emailed; they don't ask first.
  addMember: protectedProcedure
    .input(z.object({
      username: z.string().min(1), dancerId: z.string().uuid(), role: role.default('editor'), title,
      via: z.enum(['account', 'artist']).optional(),
    }))
    .mutation(async ({ ctx, input }) => {
      const p = await requireOwner(ctx, input.username)
      const [d] = await ctx.db.select({ id: dancers.id, name: dancers.name, email: dancers.email }).from(dancers).where(eq(dancers.id, input.dancerId))
      if (!d) throw new TRPCError({ code: 'NOT_FOUND', message: 'No one on WeDance with that account.' })
      if (await membershipOf(ctx.db, p.id, d.id)) throw new TRPCError({ code: 'CONFLICT', message: 'They’re already on this team.' })
      await grant(ctx.db, p.id, d.id, input.role, { title: input.title ?? null, by: ctx.dancerId })
      await closeJoinRequest(ctx.db, p.id, d.id, ctx.dancerId)
      if (d.email) {
        await ctx.db.update(profileTeamInvites).set({ status: 'revoked' }).where(and(
          eq(profileTeamInvites.profileId, p.id), eq(profileTeamInvites.kind, 'email'),
          eq(profileTeamInvites.status, 'pending'), sql`lower(${profileTeamInvites.email}) = ${normalizeInviteEmail(d.email)}`,
        ))
      }
      await logAccess(ctx.db, { profileId: p.id, actorId: ctx.dancerId, subjectId: d.id, action: 'added', role: input.role })
      await notifyDecision(ctx.db, d.id, p, true, input.role)
      trackServer(ctx, 'team_member_added', {
        profile: p.username, profile_type: p.type, role: input.role, via: input.via ?? 'account', ...profileGroup(p.username),
      })
      return { name: d.name, role: input.role }
    }),
})
