import { TRPCError } from '@trpc/server'
import { hasScope, type Scope } from '../oauth/config'

/**
 * Which OAuth scope each procedure needs when it's called with a connected
 * app's token (MCP). Web sessions carry no scopes (`ctx.scopes == null`) and
 * skip this entirely.
 *
 * Default deny: a procedure missing from this map can't be called with a
 * token at all, so a new procedure is never exposed to assistants by
 * accident. `null` = no scope needed (public data; the procedure's own guard
 * still applies).
 */
export const PROCEDURE_SCOPES: Record<string, Scope | null> = {
  // Public reads.
  'events.byCity': null,
  // Anyone signed in lists a missing night (RAZ-1079). The procedure requires a dancer.
  'events.listMissing': null,
  'events.get': null,
  'events.festival': null,
  'events.festivals': null,
  'events.byProfile': null,
  'entity.getByHandle': null,
  'entity.cityDirectory': null,
  'entity.promoterRoster': null,
  'profile.getByUsername': null,
  'plan.goingList': null,
  'plan.sharedPlan': null,
  'askLocals.listByCity': null,
  'festivalSignup.publicRoster': null,
  'festivalSignup.status': null,
  'rideShare.list': null,
  'roommate.list': null,
  'dinner.list': null,
  'hangouts.listTonight': null,
  'hangouts.listByEvent': null,
  'giveaway.listActive': null,
  'cityVideo.cityLeaderboard': null,
  'cityVideo.getPair': null,
  'gigs.list': null,
  'gigs.getById': null,
  // report_bug: any signed-in connection, no extra permission. The procedure still requires a dancer.
  'feedback.reportBug': null,
  'review.list': null,
  'booking.availabilityForProfile': null,

  // me:read — the dancer's own data.
  'auth.me': 'me:read',
  'auth.myEmail': 'me:read',
  'plan.myPlan': 'me:read',
  'plan.list': 'me:read',
  'festivalSignup.myTickets': 'me:read',
  'follow.myFollows': 'me:read',
  'referral.myReferrals': 'me:read',
  'gigs.myApplications': 'me:read',

  // plan:write
  'plan.add': 'plan:write',
  'plan.remove': 'plan:write',
  'plan.setShareGoing': 'plan:write',
  'festivalSignup.join': 'plan:write',
  'festivalSignup.ticketCheckout': 'plan:write',
  'rideShare.create': 'plan:write',
  'roommate.toggle': 'plan:write',

  // social:write
  'askLocals.ask': 'social:write',
  'askLocals.recommend': 'social:write',
  'hangouts.toggleRsvp': 'social:write',
  'dinner.join': 'social:write',
  'follow.toggle': 'social:write',
  'follow.isFollowing': 'social:write',
  'review.create': 'social:write',
  'inquiries.send': 'social:write',
  'giveaway.enter': 'social:write',
  'cityVideo.vote': 'social:write',
  'profile.update': 'social:write',
  'profile.myPage': 'social:write',
  'profile.setPage': 'social:write',
  // Applying shares the dancer's message and email with the gig's poster, like inquiries.send.
  'gigs.applyTo': 'social:write',

  // business:read — only for the profiles the grant names (profile checks in the routers).
  'business.myProfiles': 'business:read',
  'business.spaces': 'business:read',
  'business.get': 'business:read',
  // The page's own website, WeDance as its CMS (RAZ-412).
  'businessSite.get': 'business:read',
  'businessSite.history': 'business:read',
  'businessSite.version': 'business:read',
  'businessSite.previewLink': 'business:read',
  // Duplicate check before create_my_page (#458).
  'business.findExisting': 'business:read',
  'businessEvents.list': 'business:read',
  'businessEvents.get': 'business:read',
  'businessEvents.inbox': 'business:read',
  'businessEvents.venueIdeas': 'business:read',
  'businessEvents.searchProfiles': 'business:read',
  'businessFlyers.state': 'business:read',
  'businessFlyers.batch': 'business:read',
  'businessPosts.list': 'business:read',
  'inquiries.forProfile': 'business:read',
  'businessTeam.team': 'business:read',
  // Who an owner is about to add. Returns a name and handle, never an email.
  'businessTeam.lookupToAdd': 'business:read',
  // The same lookup, as a short list while they type. Still never an email.
  'businessTeam.suggestToAdd': 'business:read',
  'festivalInsights.myFestivals': 'business:read',
  'festivalInsights.styleLevelMix': 'business:read',
  'artistInvites.get': 'business:read',
  'businessEvents.seriesPreview': 'business:read',
  'businessEvents.series': 'business:read',
  'businessEvents.attendees': 'business:read',
  // Door list: names of who's expected, never email or phone.
  'attendance.door': 'business:read',
  'businessEvents.cancelPreview': 'business:read',
  'businessEvents.uncancelPreview': 'business:read',
  'gigs.applications': 'business:read',
  // Tracked links: the link is made on first use (no visible change, idempotent).
  'referral.myLink': 'business:read',
  'referral.myResults': 'business:read',
  'referral.promoterDashboard': 'business:read',
  'referral.eventLinkResults': 'business:read',
  // Read-only-ish: may paint the event's first flyer / write a caption (drafts nobody sees).
  'referral.promoKit': 'business:read',
  'giveaway.proposals': 'business:read',

  // business:write — drafts. Publishing through these needs business:publish
  // too (businessEvents.create/update/duplicate check it themselves).
  // Door check-in records who arrived. It doesn't email anyone or change the public page.
  'attendance.checkIn': 'business:write',
  'businessEvents.create': 'business:write',
  'businessEvents.update': 'business:write',
  'businessEvents.duplicate': 'business:write',
  'businessEvents.archive': 'business:write',
  'businessEvents.addFromInstagram': 'business:write',
  // A new page the dancer runs; it joins the app's grant (server/oauth/grants.ts).
  'business.create': 'business:write',
  'businessEvents.addVenue': 'business:write',
  // A draft from an Instagram post (#453); its pages and the event go through the procedures above.
  'eventImport.fromInstagram': 'business:write',
  // Completing an unclaimed page the dancer added or has on their events (#454); no grant needed.
  'listedProfiles.update': 'business:write',
  'businessFlyers.make': 'business:write',
  'businessFlyers.directions': 'business:write',
  'businessFlyers.fix': 'business:write',
  // The flyer page's work in progress (uploads, step, the look it read). Nothing is published.
  'businessFlyers.saveDraft': 'business:write',
  'businessPosts.writeCaptions': 'business:write',
  'businessPosts.propose': 'business:write',
  'inquiries.setStatus': 'business:write',
  'inquiries.addToEvent': 'business:write',
  'booking.setAvailability': 'business:write',
  // Publishing the dates needs business:publish too (checked inside).
  'businessEvents.createSeries': 'business:write',
  // A request the event's team decides on; nothing goes public by it.
  'giveaway.propose': 'business:write',

  // business:publish — goes public or reaches another person.
  'business.update': 'business:publish',
  // update_my_site saves a draft. It does not change what visitors see.
  'businessSite.save': 'business:publish',
  // Restoring an earlier version makes it the draft again.
  'businessSite.restore': 'business:publish',
  // The working copy becomes what visitors see, or the public site comes down.
  'businessSite.publish': 'business:publish',
  'businessSite.unpublish': 'business:publish',
  // merge_profiles (#458): moves a page's events, followers and team — publish, behind confirm.
  'business.merge': 'business:publish',
  'artistInvites.link': 'business:publish',
  'artistInvites.notify': 'business:publish',
  'artistInvites.respond': 'business:publish',
  'artistInvites.claim': 'business:publish',
  'businessTeam.decideJoin': 'business:publish',
  'businessTeam.setRole': 'business:publish',
  // Email a one-time team link, or mint the shareable one. Web-only reads of
  // pending addresses (pendingInvites) and accepting a link stay off this map.
  'businessTeam.inviteByEmail': 'business:publish',
  'businessTeam.inviteLink': 'business:publish',
  'businessTeam.revokeInvite': 'business:publish',
  'businessTeam.addMember': 'business:publish',
  'gigs.create': 'business:publish',
  'businessEvents.publishSeries': 'business:publish',
  // Cancelling emails everyone who signed up; undoing it changes a public page.
  'businessEvents.cancel': 'business:publish',
  'businessEvents.uncancel': 'business:publish',
  'gigs.decideApplication': 'business:publish',
  'giveaway.decideProposal': 'business:publish',
  // Yes emails the asker and, when they have a page, drafts their event.
  'inquiries.book': 'business:publish',

  // admin — adminProcedure also requires ctx.isAdmin, which a token only
  // carries for an admin on an allowlisted app.
  'business.listClaims': 'admin',
  'cityVideo.pendingList': 'admin',
}

export interface ScopedCtx {
  scopes?: readonly string[] | null
}

/** Throws unless a token-authenticated caller holds `scope`. Web sessions always pass. */
export function assertScope(ctx: ScopedCtx, scope: Scope) {
  if (ctx.scopes == null) return
  if (!hasScope(ctx.scopes, scope)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: `insufficient_scope: this needs the "${scope}" permission. Reconnect the app and allow it.` })
  }
}

/** The check the base procedure runs for every call: default deny for tokens. */
export function checkProcedureScope(ctx: ScopedCtx, path: string) {
  if (ctx.scopes == null) return
  if (!(path in PROCEDURE_SCOPES)) {
    throw new TRPCError({ code: 'FORBIDDEN', message: `${path} isn’t available to connected apps.` })
  }
  const needed = PROCEDURE_SCOPES[path]
  if (needed) assertScope(ctx, needed)
}
