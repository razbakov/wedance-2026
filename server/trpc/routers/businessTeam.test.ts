import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { neon } from '@neondatabase/serverless'
import { drizzle } from 'drizzle-orm/neon-http'
import { eq, inArray } from 'drizzle-orm'
import * as schema from '../../database/schema'
import { appRouter } from '../index'

// Local Postgres only (test-setup drops a remote DATABASE_URL):
//   DATABASE_URL=postgresql://dev:dev@localhost:5441/wedance \
//   NEON_FETCH_ENDPOINT=http://localhost:4444/sql bunx vitest run server/trpc/routers/businessTeam.test.ts
const DATABASE_URL = process.env.DATABASE_URL
let db: any = null
if (DATABASE_URL) db = drizzle(neon(DATABASE_URL), { schema })

const as = (dancerId: string | null, isAdmin = false) => appRouter.createCaller({ db, dancerId, isAdmin } as any)
const admin = () => as(null, true)

const tag = `team-${Date.now()}`
const ids: Record<'javier' | 'alex' | 'impostor' | 'realOwner', string> = {} as any
const handles: string[] = []
const extraDancers: string[] = []
const anon = () => appRouter.createCaller({ db, dancerId: null, isAdmin: false } as any)

describe.skipIf(!DATABASE_URL)('businessTeam router', () => {
  beforeAll(async () => {
    const rows = await db.insert(schema.dancers).values(
      (['javier', 'alex', 'impostor', 'realOwner'] as const).map(n => ({ email: `${tag}-${n}@test.local`, name: n })),
    ).returning({ id: schema.dancers.id })
    ;(['javier', 'alex', 'impostor', 'realOwner'] as const).forEach((n, i) => { ids[n] = rows[i].id })
  })

  afterAll(async () => {
    if (handles.length) await db.delete(schema.profiles).where(inArray(schema.profiles.username, handles))
    await db.delete(schema.dancers).where(inArray(schema.dancers.id, [...Object.values(ids), ...extraDancers]))
  })

  it('join: owners approve, the new editor can edit but not manage the team', async () => {
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} La Clave` })
    handles.push(username)

    const res = await as(ids.alex).businessTeam.requestAccess({ username, kind: 'join', role: 'editor', title: 'Promoter', message: 'Alösha, promo partner' })
    expect(res).toMatchObject({ kind: 'join', reviewer: 'owners' })

    // Javier sees it in his inbox and on the team page; WeDance admins don't get joins.
    const inbox = await as(ids.javier).businessEvents.inbox()
    expect(inbox.needs.some((n: any) => n.kind === 'join' && n.to === `/business/network/${username}/team`)).toBe(true)
    expect((await admin().business.listClaims()).some((c: any) => c.profileUsername === username)).toBe(false)

    const team = await as(ids.javier).businessTeam.team({ username })
    expect(team.requests).toHaveLength(1)
    // Someone who isn't an owner can't decide.
    await expect(as(ids.impostor).businessTeam.decideJoin({ requestId: team.requests[0]!.id, approve: true })).rejects.toThrow('Only owners')
    await as(ids.javier).businessTeam.decideJoin({ requestId: team.requests[0]!.id, approve: true })

    const after = await as(ids.alex).businessTeam.team({ username })
    expect(after.myRole).toBe('editor')
    expect(after.requests).toEqual([]) // editors don't see requests
    expect(after.members.find((m: any) => m.me)?.title).toBe('Promoter')
    await as(ids.alex).business.update({ username, bio: 'Thursday Latin nights' })
    await expect(as(ids.alex).businessTeam.setRole({ username, dancerId: ids.javier, role: 'editor' })).rejects.toThrow('Only owners')
  })

  it('always keeps one owner; hand over, then leave', async () => {
    const username = handles[0]!
    await expect(as(ids.javier).businessTeam.removeMember({ username, dancerId: ids.javier })).rejects.toThrow('at least one owner')
    await expect(as(ids.javier).businessTeam.setRole({ username, dancerId: ids.javier, role: 'editor' })).rejects.toThrow('at least one owner')
    await as(ids.javier).businessTeam.setRole({ username, dancerId: ids.alex, role: 'owner' })
    await as(ids.javier).businessTeam.removeMember({ username, dancerId: ids.javier })
    const team = await as(ids.alex).businessTeam.team({ username })
    expect(team.members.map((m: any) => m.name)).toEqual(['alex'])
    await expect(as(ids.javier).businessTeam.team({ username })).rejects.toThrow('don’t manage')
  })

  it('reclaim goes to WeDance, not the owners; approving can remove them', async () => {
    const { username } = await as(ids.impostor).business.create({ type: 'artist', name: `${tag} Real Artist` })
    handles.push(username)
    const res = await as(ids.realOwner).businessTeam.requestAccess({ username, kind: 'reclaim', message: 'It’s me — DM from @realartist' })
    expect(res).toMatchObject({ kind: 'reclaim', reviewer: 'wedance' })

    // The impostor can't see or decide it.
    expect((await as(ids.impostor).businessTeam.team({ username })).requests).toEqual([])
    const claim = (await admin().business.listClaims()).find((c: any) => c.profileUsername === username)!
    expect(claim.kind).toBe('reclaim')
    expect(claim.managers.map((m: any) => m.name)).toEqual(['impostor'])
    await expect(as(ids.impostor).businessTeam.decideJoin({ requestId: claim.id, approve: true })).rejects.toThrow('not found')

    await admin().business.decideClaim({ claimId: claim.id, approve: true, removeOthers: true })
    const team = await as(ids.realOwner).businessTeam.team({ username })
    expect(team.members.map((m: any) => [m.name, m.role])).toEqual([['realOwner', 'owner']])

    const history = await as(ids.realOwner).businessTeam.history({ username })
    expect(history.map((h: any) => h.action)).toEqual(expect.arrayContaining(['created', 'requested', 'removed', 'approved']))
  })

  it('an unmanaged profile always becomes a claim, whatever was asked', async () => {
    const username = `${tag}-free`
    await db.insert(schema.profiles).values({ username, type: 'venue', name: `${tag} Free Venue` })
    handles.push(username)
    const res = await as(ids.alex).businessTeam.requestAccess({ username, kind: 'join', message: 'We run this place' })
    expect(res.kind).toBe('claim')
    await expect(as(ids.alex).businessTeam.requestAccess({ username: handles[0]!, kind: 'join', message: 'again' })).rejects.toThrow('already on this team')
  })

  // --- RAZ-321: Claim verification workflow ---

  it('claim with evidence: evidence and evidenceType are stored and visible to admin', async () => {
    const username = `${tag}-ev`
    await db.insert(schema.profiles).values({ username, type: 'venue', name: `${tag} Evidence Venue` })
    handles.push(username)
    await as(ids.alex).businessTeam.requestAccess({
      username, kind: 'claim', message: 'I run this venue',
      evidence: 'https://instagram.com/evidence-venue', evidenceType: 'social_media',
    })
    const claims = await admin().business.listClaims()
    const c = claims.find((c: any) => c.profileUsername === username)!
    expect(c.evidence).toBe('https://instagram.com/evidence-venue')
    expect(c.evidenceType).toBe('social_media')
    // Clean up: approve so the claim is off the queue.
    await admin().business.decideClaim({ claimId: c.id, approve: true })
  })

  it('claim without evidence: defaults are stored', async () => {
    const username = `${tag}-noev`
    await db.insert(schema.profiles).values({ username, type: 'artist', name: `${tag} No Evidence Artist` })
    handles.push(username)
    await as(ids.javier).businessTeam.requestAccess({
      username, kind: 'claim', message: 'DM me from @noev',
    })
    const claims = await admin().business.listClaims()
    const c = claims.find((c: any) => c.profileUsername === username)!
    expect(c.evidence).toBe('')
    expect(c.evidenceType).toBe('other')
    // Clean up.
    await admin().business.decideClaim({ claimId: c.id, approve: false })
  })

  it('info_required: admin asks for more info, claimant sees it, can re-submit', async () => {
    const username = `${tag}-info`
    await db.insert(schema.profiles).values({ username, type: 'venue', name: `${tag} Info Venue` })
    handles.push(username)
    await as(ids.alex).businessTeam.requestAccess({
      username, kind: 'claim', message: 'This is my bar',
      evidence: 'https://mybar.com', evidenceType: 'website_link',
    })
    const claims = await admin().business.listClaims()
    const c = claims.find((c: any) => c.profileUsername === username)!

    // Admin requests more info.
    const result = await admin().business.decideClaim({
      claimId: c.id, approve: false, requestInfo: true,
      reviewerNote: 'Please send a DM from the venue Instagram account.',
    })
    expect(result.status).toBe('info_required')

    // info_required claims still show in the admin list.
    const afterClaims = await admin().business.listClaims()
    const afterClaim = afterClaims.find((c: any) => c.profileUsername === username)
    expect(afterClaim?.status).toBe('info_required')
    expect(afterClaim?.reviewerNote).toBe('Please send a DM from the venue Instagram account.')

    // Claimant sees it in their profiles list.
    const myProfiles = await as(ids.alex).business.myProfiles()
    const myClaim = myProfiles.claims.find((c: any) => c.username === username)
    expect(myClaim?.status).toBe('info_required')
    expect(myClaim?.reviewerNote).toBe('Please send a DM from the venue Instagram account.')

    // Claimant re-submits with better evidence.
    await as(ids.alex).businessTeam.requestAccess({
      username, kind: 'claim', message: 'Here is a DM screenshot',
      evidence: 'https://instagram.com/dm-proof', evidenceType: 'social_media',
    })
    const resubmitted = (await admin().business.listClaims()).find((c: any) => c.profileUsername === username)!
    expect(resubmitted.status).toBe('pending')
    expect(resubmitted.evidence).toBe('https://instagram.com/dm-proof')
    expect(resubmitted.reviewerNote).toBe('')

    // Now approve.
    await admin().business.decideClaim({ claimId: resubmitted.id, approve: true })
    const team = await as(ids.alex).businessTeam.team({ username })
    expect(team.myRole).toBe('owner')
  })

  it('info_required without a note is rejected', async () => {
    const username = `${tag}-nonote`
    await db.insert(schema.profiles).values({ username, type: 'artist', name: `${tag} No Note` })
    handles.push(username)
    await as(ids.javier).businessTeam.requestAccess({
      username, kind: 'claim', message: 'Claim without note',
    })
    const c = (await admin().business.listClaims()).find((c: any) => c.profileUsername === username)!
    await expect(admin().business.decideClaim({
      claimId: c.id, approve: false, requestInfo: true, reviewerNote: '',
    })).rejects.toThrow('Tell them what you need')
    // Clean up.
    await admin().business.decideClaim({ claimId: c.id, approve: false })
  })

  it('duplicate claim: re-submitting updates the existing claim', async () => {
    const username = `${tag}-dupe`
    await db.insert(schema.profiles).values({ username, type: 'venue', name: `${tag} Dupe Venue` })
    handles.push(username)
    await as(ids.alex).businessTeam.requestAccess({
      username, kind: 'claim', message: 'First attempt',
      evidence: 'https://first.com', evidenceType: 'website_link',
    })
    await as(ids.alex).businessTeam.requestAccess({
      username, kind: 'claim', message: 'Second attempt with better proof',
      evidence: 'https://better-proof.com', evidenceType: 'domain_email',
    })
    const claims = await admin().business.listClaims()
    const matching = claims.filter((c: any) => c.profileUsername === username)
    expect(matching).toHaveLength(1)
    expect(matching[0].message).toBe('Second attempt with better proof')
    expect(matching[0].evidence).toBe('https://better-proof.com')
    expect(matching[0].evidenceType).toBe('domain_email')
    await admin().business.decideClaim({ claimId: matching[0].id, approve: false })
  })

  it('non-admin cannot approve or reject claims', async () => {
    const username = `${tag}-auth`
    await db.insert(schema.profiles).values({ username, type: 'venue', name: `${tag} Auth Venue` })
    handles.push(username)
    await as(ids.javier).businessTeam.requestAccess({
      username, kind: 'claim', message: 'Normal user tries admin',
    })
    const claims = await admin().business.listClaims()
    const c = claims.find((c: any) => c.profileUsername === username)!
    await expect(as(ids.impostor).business.decideClaim({ claimId: c.id, approve: true }))
      .rejects.toThrow()
    await admin().business.decideClaim({ claimId: c.id, approve: false })
  })

  it('already-decided claim cannot be decided again', async () => {
    const username = `${tag}-double`
    await db.insert(schema.profiles).values({ username, type: 'artist', name: `${tag} Double Decide` })
    handles.push(username)
    await as(ids.javier).businessTeam.requestAccess({
      username, kind: 'claim', message: 'First round',
    })
    const c = (await admin().business.listClaims()).find((c: any) => c.profileUsername === username)!
    await admin().business.decideClaim({ claimId: c.id, approve: true })
    await expect(admin().business.decideClaim({ claimId: c.id, approve: false }))
      .rejects.toThrow('already decided')
  })

  it('approval grants profile management; rejection does not', async () => {
    const uApprove = `${tag}-grant`
    const uReject = `${tag}-deny`
    await db.insert(schema.profiles).values([
      { username: uApprove, type: 'venue', name: `${tag} Grant Venue` },
      { username: uReject, type: 'venue', name: `${tag} Deny Venue` },
    ])
    handles.push(uApprove, uReject)

    await as(ids.alex).businessTeam.requestAccess({ username: uApprove, kind: 'claim', message: 'Approve me' })
    await as(ids.alex).businessTeam.requestAccess({ username: uReject, kind: 'claim', message: 'Reject me' })

    const claims = await admin().business.listClaims()
    const cApprove = claims.find((c: any) => c.profileUsername === uApprove)!
    const cReject = claims.find((c: any) => c.profileUsername === uReject)!

    await admin().business.decideClaim({ claimId: cApprove.id, approve: true })
    await admin().business.decideClaim({ claimId: cReject.id, approve: false })

    // Approved: can manage.
    const team = await as(ids.alex).businessTeam.team({ username: uApprove })
    expect(team.myRole).toBe('owner')
    // Rejected: cannot manage.
    await expect(as(ids.alex).businessTeam.team({ username: uReject })).rejects.toThrow("don\u2019t manage")
  })

  it('reviewer note is stored on approve/reject', async () => {
    const username = `${tag}-rnote`
    await db.insert(schema.profiles).values({ username, type: 'artist', name: `${tag} Reviewer Note` })
    handles.push(username)
    await as(ids.javier).businessTeam.requestAccess({ username, kind: 'claim', message: 'Note test' })
    const c = (await admin().business.listClaims()).find((c: any) => c.profileUsername === username)!
    await admin().business.decideClaim({
      claimId: c.id, approve: false,
      reviewerNote: 'We could not verify your identity from the evidence provided.',
    })
    const [row] = await db.select({ reviewerNote: schema.profileClaims.reviewerNote })
      .from(schema.profileClaims).where(inArray(schema.profileClaims.id, [c.id]))
    expect(row.reviewerNote).toBe('We could not verify your identity from the evidence provided.')
  })

  // --- RAZ-1106: invite by email or link, and add someone who is already on WeDance ---

  it('an owner invites by email; only that address can join, and only once', async () => {
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Invite Org` })
    handles.push(username)
    const email = `${tag}-guest@test.local`

    await expect(as(ids.alex).businessTeam.inviteByEmail({ username, email, role: 'editor' })).rejects.toThrow('Only owners')

    const sent = await as(ids.javier).businessTeam.inviteByEmail({
      username, email: `  ${email.toUpperCase()} `, role: 'editor', title: 'Door',
    })
    expect(sent.emailed).toBe(true)
    expect(sent.hasAccount).toBe(false)
    expect(sent.url).toContain('/join/')
    const token = sent.url.split('/join/').pop()!

    const pending = await as(ids.javier).businessTeam.pendingInvites({ username })
    expect(pending).toEqual([expect.objectContaining({ kind: 'email', email, role: 'editor', title: 'Door' })])
    expect(anon().businessTeam.previewInvite({ token })).resolves.toMatchObject({
      state: 'open', role: 'editor', title: 'Door', profileUsername: username, kind: 'email',
    })

    await expect(as(ids.alex).businessTeam.acceptInvite({ token })).rejects.toThrow('different email')

    const [guest] = await db.insert(schema.dancers).values({ email, name: 'guest' }).returning({ id: schema.dancers.id })
    extraDancers.push(guest.id)
    const joined = await as(guest.id).businessTeam.acceptInvite({ token })
    expect(joined).toMatchObject({ already: false, username, role: 'editor' })
    const team = await as(guest.id).businessTeam.team({ username })
    expect(team.myRole).toBe('editor')
    expect(team.members.find((m: any) => m.me)?.title).toBe('Door')
    expect(await as(guest.id).businessTeam.acceptInvite({ token })).toMatchObject({ already: true, username })

    await expect(as(ids.javier).businessTeam.inviteByEmail({ username, email, role: 'editor' })).rejects.toThrow('already on this team')
  })

  it('sending the same email invite again replaces the link', async () => {
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Resend Org` })
    handles.push(username)
    const email = `${tag}-again@test.local`
    const first = await as(ids.javier).businessTeam.inviteByEmail({ username, email, role: 'editor' })
    const second = await as(ids.javier).businessTeam.inviteByEmail({ username, email, role: 'owner' })
    expect(second.url).not.toBe(first.url)
    const oldToken = first.url.split('/join/').pop()!
    await expect(anon().businessTeam.previewInvite({ token: oldToken })).resolves.toMatchObject({ state: 'revoked' })
    const pending = await as(ids.javier).businessTeam.pendingInvites({ username })
    expect(pending).toHaveLength(1)
    expect(pending[0]).toMatchObject({ email, role: 'owner' })
  })

  it('a shareable link lets several people join until the owner revokes it', async () => {
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Link Org` })
    handles.push(username)
    await expect(as(ids.alex).businessTeam.inviteLink({ username, role: 'editor' })).rejects.toThrow('Only owners')

    const link = await as(ids.javier).businessTeam.inviteLink({ username, role: 'editor', title: 'Teacher' })
    const token = link.url.split('/join/').pop()!
    expect(link.role).toBe('editor')

    expect(await as(ids.alex).businessTeam.acceptInvite({ token })).toMatchObject({ already: false, role: 'editor' })
    expect(await as(ids.realOwner).businessTeam.acceptInvite({ token })).toMatchObject({ already: false, role: 'editor' })
    const team = await as(ids.javier).businessTeam.team({ username })
    expect(team.members.map((m: any) => m.name).sort()).toEqual(['alex', 'javier', 'realOwner'])
    expect(team.members.find((m: any) => m.name === 'alex')?.title).toBe('Teacher')
    // The link is still open after two people use it.
    expect(await anon().businessTeam.previewInvite({ token })).toMatchObject({ state: 'open', kind: 'link' })

    const [row] = await as(ids.javier).businessTeam.pendingInvites({ username })
    await as(ids.javier).businessTeam.revokeInvite({ username, inviteId: row.id })
    await expect(as(ids.impostor).businessTeam.acceptInvite({ token })).rejects.toThrow('cancelled')
    expect(await as(ids.javier).businessTeam.pendingInvites({ username })).toEqual([])
  })

  it('an expired invitation cannot be accepted', async () => {
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Expired Org` })
    handles.push(username)
    const sent = await as(ids.javier).businessTeam.inviteByEmail({ username, email: `${tag}-late@test.local`, role: 'editor' })
    const token = sent.url.split('/join/').pop()!
    await db.update(schema.profileTeamInvites).set({ expiresAt: new Date(Date.now() - 1000) }).where(eq(schema.profileTeamInvites.token, token))
    await expect(as(ids.alex).businessTeam.acceptInvite({ token })).rejects.toThrow('expired')
    expect(await anon().businessTeam.previewInvite({ token })).toMatchObject({ state: 'expired' })
  })

  it('add to team puts an existing person on the team and clears their join request', async () => {
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Add Org` })
    handles.push(username)
    await as(ids.alex).businessTeam.requestAccess({ username, kind: 'join', role: 'owner', message: 'Let me in' })
    expect((await as(ids.javier).businessTeam.team({ username })).requests).toHaveLength(1)

    await expect(as(ids.alex).businessTeam.addMember({ username, dancerId: ids.realOwner, role: 'editor' })).rejects.toThrow('Only owners')
    const added = await as(ids.javier).businessTeam.addMember({ username, dancerId: ids.alex, role: 'editor', title: 'Resident DJ' })
    expect(added).toMatchObject({ name: 'alex', role: 'editor' })

    const team = await as(ids.javier).businessTeam.team({ username })
    expect(team.requests).toEqual([])
    expect(team.members.find((m: any) => m.name === 'alex')).toMatchObject({ role: 'editor', title: 'Resident DJ' })
    await expect(as(ids.javier).businessTeam.addMember({ username, dancerId: ids.alex, role: 'owner' })).rejects.toThrow('already on this team')
  })

  it('lookup finds an account or the owner of an artist page, and never returns an email', async () => {
    await db.update(schema.dancers).set({ username: `${tag}-alex` }).where(eq(schema.dancers.id, ids.alex))
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Lookup Org` })
    handles.push(username)
    const artist = await as(ids.realOwner).business.create({ type: 'artist', name: `${tag} Lookup Artist` })
    handles.push(artist.username)
    const free = `${tag}-free-artist`
    await db.insert(schema.profiles).values({ username: free, type: 'artist', name: `${tag} Unclaimed Artist` })
    handles.push(free)

    const byEmail = await as(ids.javier).businessTeam.lookupToAdd({ username, who: ` ${tag}-Alex@test.local ` })
    expect(byEmail).toMatchObject({ found: true, dancerId: ids.alex, via: 'account', already: false })
    expect(byEmail).not.toHaveProperty('email')

    const byHandle = await as(ids.javier).businessTeam.lookupToAdd({ username, who: `@${tag}-alex` })
    expect(byHandle).toMatchObject({ found: true, dancerId: ids.alex, via: 'account' })

    const byArtist = await as(ids.javier).businessTeam.lookupToAdd({ username, who: artist.username })
    expect(byArtist).toMatchObject({
      found: true, dancerId: ids.realOwner, via: 'artist',
      page: { username: artist.username, type: 'artist' },
    })
    expect(byArtist).not.toHaveProperty('email')

    expect(await as(ids.javier).businessTeam.lookupToAdd({ username, who: free })).toMatchObject({
      found: false, reason: 'unclaimed', page: { username: free },
    })
    expect(await as(ids.javier).businessTeam.lookupToAdd({ username, who: 'nobody-here-at-all' })).toEqual({ found: false, reason: 'unknown' })
    await expect(as(ids.alex).businessTeam.lookupToAdd({ username, who: `${tag}-alex@test.local` })).rejects.toThrow('Only owners')
  })

  it('a shared link cannot grant owner access', async () => {
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Editor Link` })
    handles.push(username)
    await expect(as(ids.javier).businessTeam.inviteLink({ username, role: 'owner' })).rejects.toThrow(/editor/)
    const link = await as(ids.javier).businessTeam.inviteLink({ username, role: 'editor' })
    expect(link.role).toBe('editor')
  })

  it('suggestions match a name or @handle as you type, and an email only when it is complete', async () => {
    await db.update(schema.dancers).set({ username: `${tag}-sugg`, name: 'Sugg Artist' }).where(eq(schema.dancers.id, ids.alex))
    const { username } = await as(ids.javier).business.create({ type: 'organizer', name: `${tag} Suggest Org` })
    handles.push(username)
    const artist = await as(ids.realOwner).business.create({ type: 'artist', name: `${tag} Suggest Artist` })
    handles.push(artist.username)

    const byHandle = await as(ids.javier).businessTeam.suggestToAdd({ username, q: `${tag}-sug` })
    expect(byHandle.suggestions.some((s: any) => s.dancerId === ids.alex)).toBe(true)
    expect(byHandle.suggestions.find((s: any) => s.dancerId === ids.alex)).not.toHaveProperty('email')

    const byName = await as(ids.javier).businessTeam.suggestToAdd({ username, q: 'Sugg' })
    expect(byName.suggestions.some((s: any) => s.dancerId === ids.alex || s.page?.username === artist.username)).toBe(true)

    const byPage = await as(ids.javier).businessTeam.suggestToAdd({ username, q: artist.username })
    expect(byPage.suggestions.some((s: any) => s.page?.username === artist.username && s.dancerId === ids.realOwner)).toBe(true)

    const partialEmail = `${tag}-alex@`
    const byPartial = await as(ids.javier).businessTeam.suggestToAdd({ username, q: partialEmail })
    expect(byPartial.suggestions.some((s: any) => s.dancerId === ids.alex)).toBe(false)
    expect(JSON.stringify(byPartial)).not.toContain('@test.local')

    const byEmail = await as(ids.javier).businessTeam.suggestToAdd({ username, q: ` ${tag}-Alex@test.local ` })
    expect(byEmail.suggestions).toEqual([expect.objectContaining({ dancerId: ids.alex, already: false })])
    expect(JSON.stringify(byEmail)).not.toMatch(/@test\.local/i)

    await expect(as(ids.alex).businessTeam.suggestToAdd({ username, q: 'Sugg' })).rejects.toThrow('Only owners')
  })
})
