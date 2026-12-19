---
paths:
  - "app/pages/events/**"
  - "app/components/ListMissingEvent*"
  - "server/utils/listMissing.ts"
  - "shared/utils/listEvent.ts"
  - "app/pages/business/events/**"
  - "app/components/festival/**"
  - "server/trpc/routers/{rsvp,events,businessEvents,eventCancel,review,festival,festivalSignup}*.ts"
  - "server/api/cron/**"
  - "**/{eventSignup,EventSignup,eventSteps,BusinessEventSteps,BusinessEventForm,eventStart,venueInfo,BusinessEventVenueHints,BusinessVenueHints,eventCancel,BusinessCancelEvents,BusinessUncancelEvent,EventUncancel,EventCancelled,eventReview,reviewAsk,useEventReviewAsk,EventHowWasIt,EventWhosComing,EventFacts,EventGoodToKnow,rsvp}*"
---

# Events: creating, venue hints, signing up, cancelling, reviews

## New event: one question, then steps (RAZ-939)

`/business/events/new` asks "Where are you starting from?": **I have a post** (Instagram link →
`eventImport.fromInstagram`), **Like my last event** (one of my events + a new date, optionally N more weeks →
`businessEvents.copy`: drafts only, same local start time, one series when repeated) or **From scratch** (Run by,
type, music, date, start time; city from the host; name suggested by `shared/utils/eventStart.ts`
`suggestEventName`, e.g. "Salsa Party · Thursday", editable). Each makes a draft ("Publish it now" stays) and
opens the editor on **Details**. The editor's tabs are Details, **Check-in** (Who's coming,
and the door list from that card) and Content plan. **Publish** is the save bar's Published
checkbox: tick it and save. Line-up and entry show what the host's other events suggest
(`pastEventHints`: artists booked before, last time's price). Same order as MCP
`create_event`.

**Back and the unfinished form (RAZ-1024):** choosing a path puts `?start=post|copy|scratch` on the URL
(`router.push`), so the browser's Back and Forward move between the choice and that path, and a Back
button on the path does the same. What was typed is kept in this browser (`localStorage`,
`wedance-new-event`, `app/lib/newEventDraft.ts`) and filled in again when that path is opened. It is
cleared once a draft is created. A link that already says what to make (`?type=` / `?artist=`) still
opens From scratch, and leaves a different unfinished draft in place until the organiser types in it.

## Anyone can list a missing night (RAZ-1079)

A signed-in dancer, not only a page they run, can put a night on the city page: **Add a missing event**
on `/cities/[city]` and the same form at `/events/add`. MCP `list_event` is on every signed-in connection
(no business page, no `business:publish`). The first call previews; `confirm_token` publishes. An exact
match that night (same organiser and venue, doors within three hours) is returned instead of a second
copy. The same venue or organiser with a different name asks first (`list_anyway` / "It's a different
event"). The organiser and venue become unclaimed pages when they aren't here (`source: community` on
the page); the dancer is not added to either team. The event is published with `host_profile_id` null,
`source: community`, `source_ref.listedBy` the dancer, and the ticket link on `ticket_url` and `link`.
The event page says "Added by <first name>". Eight listings per dancer per day. Dates: the last two
weeks through the next year. `events.listMissing` (`server/utils/listMissing.ts`); matching in
`shared/utils/listEvent.ts`.

## The venue's own hints (RAZ-1012)

What is true about a venue for every event there — nearest stop (line badge + colour, stop, how to get from it), parking
(text + detail), indoor dance shoes only, cloakroom (yes / no / not said; only "no" shows, struck through) — lives on the
venue's page: `profiles.venue_info` (0074, `shared/types/venueInfo.ts`: `cleanVenueInfo`, `venueHints`). The old
`CoatCheck` amenity moved into `cloakroom` (one place only). Shown in the event hero's venue row (`FestivalHero`, both
`festivalView` and `events.get` → `venueInfo`) as an Airbnb-style card: OpenStreetMap embed (no key) when the venue has
coordinates, Directions, one row per hint, then "About the venue". No hints = no chevron, the address links to
directions. The event's own practical info is not in the venue card: it's on Overview → "Good to know" (`EventGoodToKnow`). Edited by the venue's team and admins (Business → the venue
→ "Getting there & house rules", `business.update` `venueInfo`), by the organiser of an event at an UNCLAIMED venue (the
event editor's Where step, `BusinessEventVenueHints` → `listedProfiles.venueInfo` / `saveVenueInfo`, same rule as
`requireListedEditor`). A connected app does not edit these hints. Only the parts given change; null clears a part. The v3 sync never writes it.


## Signing up for a class (RAZ-995)

Dated events (`/events/[id]`, plain or with `events.festival` passes) have one button in the hero, `EventSignup`, which
opens the steps in place: ① how you come (the poll answers; "with my partner" = two people) ② pass — only with more
than one priced pass ③ pay now (Stripe `festivalSignup.ticketCheckout`, `people` 1|2) or at the door (organiser switch
`festival.payAtDoor`, Business → event → Entry and tickets) ④ contact — signed out: name, email, phone; signed in: a
review card asking only for a missing phone. Phone is required for classes / courses (`CLASS_EVENT_TYPES`) and anything
paid, optional for a party night. A pass's `couplePrice` is what two pay (else 2 ×). Rules: `shared/utils/eventSignup.ts`;
server `rsvp.signUp` (event_rsvps `name/phone/partner_name/pass/pay/keep_in_touch`, `dancers.phone` — 0073). Signed out
it is saved unconfirmed with the guest token, the magic link (`do` + `guest`) folds it into the account (`rsvp.answer`),
replaces only an email-derived placeholder name, and "Pay now" returns with `?pay=now` to continue to checkout.
`EventWhosComing` sits under the hero: counts to visitors, faces to signed-in dancers, pairing with waves. A class or
course hides per-session Save and the passes section; festivals keep both. A party, class or anything
that isn't a festival calls them tickets — the editor says "Tickets" and "Add a ticket", the sign-up "Pick your
ticket" — and a festival (Festival, Weekender, Congress, or `is_festival`) keeps "Passes" (RAZ-1029). Sketch: `/sketches/class-signup`.
**Festivals book the same way**: every event gets the steps (`pollable: true`); a festival keeps its Passes
tab and its year plan (`plan-as="festival"`; booking also adds `plan_items` `festival`/`<key>`). Passes sold per role are
read from their names (`passFor`: couple / leader / follower, else for anyone) and `passesFor(passes, answer)` offers only
the ones that fit how you come; a couple pass is priced once for both (`passTotal`), and when a role has none left the
pass step says so (`noPassForRole`). The server checks the pass against the answer (`chosenPass(…, answer)`).
The pass step suggests ("Fits your plan", preselected) the pass covering the workshops picked on the Schedule — the same
`recommendFor` as the Passes tab's "Best value for your plan", among the passes for that way of coming (`recommend` prop);
the Passes tab's buttons open the steps on that pass. Unset `workshopCount` / `includesParty` are read from the pass's
words (`passCoverage`: "Party only", "no workshops", masterclass), else a party pass looked like it covered every workshop.
Not yet: Stripe without an account, a 1,000-person Who's coming with search for festivals.
**Nobody to book with (RAZ-1007, RAZ-1016):** an event takes bookings only when the page they go to (host, else organiser —
`contactPageFor`) has a team (`bookableSql` in `server/utils/eventBookable.ts`, used by `events.get` → `bookable`).
Otherwise "Book my spot" opens `EventImportedNotice` instead of the steps: "Imported by WeDance" (v3 sync) / "Added by
WeDance", where from (`events.link`), last checked (`synced_at`), and a "Book on <site>" link. `rsvp.signUp` and
`rsvp.answer` refuse the same events with `PRECONDITION_FAILED` and that link (`Book elsewhere`). MCP does not call them.
**One layout (RAZ-1007):** every `events` row renders through `FestivalView` (`events.festival` serves plain events too —
`festivalView` keys them by `eventSlug`); a plain event adds `EventFacts` (type, styles, price, website, agenda), the
"Checked by" badge, the archived note and "More dancing in <city>" via the `event` prop. Booking requests and a single
programme session (`f~key~id`, read from the parent event) still use the session template in `events/[id].vue`.
There is no mock-event fallback: an unknown address is 404. City weeks and festivals are real events — create one
in Business → Events.
**Back (RAZ-1020):** the sticky bar on `FestivalView` (and the old template, under the header) starts with a back
link. It returns to the in-app page the dancer opened the event from — My plan, the city, a profile — and ignores
`?tab=` (a tab change stays on this page). Opened directly, it goes to the event's city (`/cities/<slug>`), or
`/cities` when the event has none.
**Tell your story (RAZ-1010):** the booked card (and a pass, when the page has no poll) shows one button,
"Tell your story", to My plan's week story or, for a later festival, the year story. Not before booking, not for a
class, and not the old "Coming with friends?" link in Going together — that section is lifts, rooms and dinners.
The share popup is gone. See `.claude/rules/my-plan.md`.

## The flyer's draft (RAZ-1033)

The flyer page (`/business/events/<id>/flyer`) remembers where the organiser was.
The step, the uploaded photos and flyers, the look it read, and the sitting
(`batch`) are a draft on the post (`event_posts.flyer_draft`, 0078). It is saved
as they go and again when they leave — there is no save button — and the step
and batch are in the URL, so a reload reopens the same place. Coming back from
the event (to fix the title) restores it. Painted versions were already rows in
`event_flyers`; the result then offers "Refresh the flyer" when the event's
lines have changed, including a version that was never kept (`refresh` with
`fromFlyerId`). Keeping a flyer clears the draft. "Continue your flyer" on the
editor's panel is that same return.

**Dropping flyers (RAZ-1034):** "Add flyers you've made" on the flyer page and "Add 2–5 flyers you've posted" on Flyer styles take a drop as well as the file picker (`createFlyerDrop` in `app/lib/flyerDrop.ts`). Images only, five at most, with the same highlight as the logo upload (`ImageUpload`).

## Door check-in (RAZ-928)

Business → event → **Check-in** (`?tab=check-in`): Who's coming, with “N checked in” and a link to the door list (`/business/events/[id]/door`), built for a phone: search by name, then one tap. The list is who is actually coming — an RSVP other than “next time” (a signed-out guest keeps the name they typed), Going!, a ticket, and a festival pass when the event is that festival. `attendance.checkIn` writes `attendances.checked_in_at` (a signed-out RSVP is `event_rsvps.checked_in_at` until the magic link confirms it, then the tick moves onto the attendance). Doing it again changes nothing; Undo clears the tick and leaves the ticket or Going! row. A connected app does not check people in. Emails and phones stay in Contacts.

## Cancelling an event (RAZ-948)

Business → event → **Cancel** (or Business → Events: tick events → cancel them at once), MCP
`publish_event` with `cancel` (preview with how many people will be emailed → `confirm_token`; `undo` takes it back). `businessEvents.cancel`
sets `events.cancelled_at` / `cancel_reason` / `cancelled_by` (0068); the event stays published and listed, crossed
out with the reason on `/events/[id]`, the city page and `/@handle`, and in the profile feed
(`/api/profiles/<u>/site` and `/events`: `cancelled`, `cancelReason` — contract `SiteEvent` in
`shared/types/profileSite.ts`, mirrored by wedance-site-kit `WeDanceEvent`). Everyone who signed up is emailed once
(`server/utils/eventCancel.ts` `signupsOf`: plan items, confirmed poll answers other than "next", attendances incl.
ticket stubs, festival sign-ups / TicketTailor buyers, and guests' unconfirmed answers other than "next" when they left an
email — `auth.requestMagicLink` with `guest` keeps it on that browser's `event_rsvps.guest_email` (0069), from the poll and
the weekend page; one email per address, never the canceller). Ticket holders
are told to contact the organiser — refunds stay manual.
Only published, not-yet-over events can be cancelled.

**Delete** (Business → Events, every tab — Upcoming, Drafts, Past, Archived — and the editor): `businessEvents.delete`. The event leaves those lists and the public pages, and nobody is emailed (cancel if they should be told). An event created on WeDance is removed, along with plans and reviews that point at it. One mirrored from wedance.vip stays as a tombstone (`archived`, `editedAt`, `sourceRef.removed`) so the daily sync does not publish it again, and it is hidden from Archived too. Web only — not in `PROCEDURE_SCOPES`, so a connected app cannot delete. Taking a live event down needs `business:publish`.

**It's on again (RAZ-969):** the editor's "It's on again" (`BusinessUncancelEvent`) first asks
`businessEvents.uncancelPreview` how many people got the cancellation email, then offers "On again + email N people"
or "Just remove the mark" → `businessEvents.uncancel({ notify })`. MCP `publish_event` with `undo` previews the same
count (`email_people`, default true). Recipients = `backOnRecipients`: `signupsOf` now, minus the canceller and the
person undoing it; nobody once the event is over. Email: `sendEventBackOnEmail` ("Good news, it's on again"; ticket
holders are asked to check with the organiser if they already asked for a refund). Nobody is emailed without the
organiser's choice.

## Event reviews: only people who went, after the night (RAZ-1011)

The rating sits under the hero picture; the stars open the page's Reviews tab (plain events: Overview / Reviews in
`events/[id].vue`; an event with a programme: FestivalView's fifth tab, reviewed as the event; real festivals
(`is_festival`): the same tab, festival reviews, still open to anyone signed in). An **event** is reviewed only
by someone who signed up — `wentTo` in `server/utils/eventCancel.ts`, the same sources as `signupsOf` (plan, confirmed
poll answer other than "next", attendances / tickets, matched by id or email) — and only once the night is over
(`shared/utils/eventReview.ts` `reviewOpen`: its end, else start + 3 h). Enforced in `review.create`; such reviews carry
`reviews.went` (0075) and show "Went". **How was it?** (`EventHowWasIt`, state in `useEventReviewAsk`, shared by
`events/[id].vue` and `FestivalView` with `planAs: 'event'`) replaces the sign-up in the hero for a dancer
who went (`review.eventAsk`): tap a star, an optional line, post → Reviews tab. Before the night the tab says you can
review it the day after. **Morning-after email**: a daily Vercel cron (`vercel.json` → `/api/cron/review-asks`, 09:00
UTC, `Authorization: Bearer $CRON_SECRET` — unset = 503, nothing sent) emails everyone who went to nights over 4–30 h
ago (`server/utils/reviewAsk.ts`; events with a programme too; not festivals, cancelled, archived or drafts): "How was Thursday at <host>?", five
star links (`/events/<slug>?rate=N`) and "Didn't make it?" (`?review=missed&t=<token>` → a "Don't ask me again" tap →
`review.missed`; a GET never changes anything). Once per event per address: `event_review_asks` (unique event + email,
inserted before sending). Not yet: tips to the organiser after a good review (RAZ-1013, needs a Stripe payout decision).

